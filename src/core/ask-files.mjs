import { createHash } from 'node:crypto';
import { constants as fsc, createReadStream } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';

import { ASK_LIMITS } from '../shared/forms/catalog.mjs';
import { pathInside } from './fs-scope.mjs';
import { writeFileAtomic } from './fs-atomic.mjs';
import { inRealFolder } from './real-folder.mjs';
import { copyRegularFile, readRegularBytes, readRegularText } from './regular-file.mjs';

export const ASK_FILE_MIMES = Object.freeze({
  'image/png':       { ext: '.png',  trust: 'inline' },
  'image/jpeg':      { ext: '.jpg',  trust: 'inline' },
  'image/gif':       { ext: '.gif',  trust: 'inline' },
  'image/webp':      { ext: '.webp', trust: 'inline' },
  'image/avif':      { ext: '.avif', trust: 'inline' },
  'image/svg+xml':   { ext: '.svg',  trust: 'inert'  },
  'text/plain':      { ext: '.txt',  trust: 'text'   },
  'application/json':{ ext: '.json', trust: 'text'   },
  'text/x-diff':     { ext: '.diff', trust: 'text'   },
  'application/pdf': { ext: '.pdf',  trust: 'viewer' },
  'video/mp4':       { ext: '.mp4',  trust: 'media'  },
  'video/webm':      { ext: '.webm', trust: 'media'  },
  'audio/mpeg':      { ext: '.mp3',  trust: 'media'  },
  'audio/wav':       { ext: '.wav',  trust: 'media'  },
  'audio/ogg':       { ext: '.ogg',  trust: 'media'  },
});

const STORED_RE = /^\d{1,2}\.[a-z0-9]{1,5}$/;

const PDF_HEADER_WINDOW = 1024;
const SNIFF_HEAD = 4096;
const TEXT_SNIFF_MAX = 1024 * 1024;
const TEXT_TOO_BIG = Symbol('text-too-big');

const WIN_DEVICE_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const WIN_RESERVED_CHARS_RE = /[<>:"|?*]/;
const MP4_BRANDS = new Set(['isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42', 'mp71', 'avc1', 'dash', 'M4V ']);

export function refusePathShape(rel) {
  if (typeof rel !== 'string' || !rel.trim()) return 'a file value must be a non-empty path';
  for (let i = 0; i < rel.length; i++) {
    const k = rel.charCodeAt(i);
    if (k < 32 || k === 127) return `${JSON.stringify(rel)} contains a control character`;
  }
  if (rel.length > 1024) return 'a file path may not exceed 1024 characters';
  if (rel.startsWith('/') || rel.startsWith('\\')) return `"${rel}" is absolute; file values are run-relative`;
  if (/^[A-Za-z]:/.test(rel)) return `"${rel}" names a drive; file values are run-relative`;
  const parts = rel.split(/[\\/]+/);
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') return `"${rel}" escapes the run with ".."`;
    if (WIN_DEVICE_RE.test(part)) return `"${rel}" uses the reserved Windows device name "${part}"`;
    if (WIN_RESERVED_CHARS_RE.test(part)) return `"${rel}" uses a character Windows forbids in a path`;
    if (part.endsWith('.') || part.endsWith(' ')) return `"${rel}" has a segment ending in a dot or a space`;
  }
  return null;
}

export function mimeMatchesAccept(mime, accept) {
  const list = Array.isArray(accept) ? accept.filter((a) => typeof a === 'string' && a.trim()) : [];
  if (!list.length) return true;
  const [type] = String(mime).split('/');
  return list.some((raw) => {
    const pattern = raw.trim().toLowerCase();
    if (pattern === '*/*' || pattern === '*') return true;
    if (pattern.endsWith('/*')) return type === pattern.slice(0, -2);
    if (pattern === mime) return true;
    return mime === 'text/plain' && pattern.startsWith('text/');
  });
}

export function sniffMime(buf) {
  if (!Buffer.isBuffer(buf) || !buf.length) return null;
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
    && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return 'image/png';
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff && buf[3] >= 0xc0) return 'image/jpeg';
  if (buf.length >= 6) {
    const head6 = buf.toString('latin1', 0, 6);
    if (head6 === 'GIF87a' || head6 === 'GIF89a') return 'image/gif';
  }
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (buf.length >= 12 && buf.toString('latin1', 4, 8) === 'ftyp') {
    const brand = buf.toString('latin1', 8, 12);
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
    return MP4_BRANDS.has(brand) ? 'video/mp4' : null;
  }
  if (buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'video/webm';
  if (buf.length >= 4 && buf.toString('latin1', 0, 4) === 'OggS') return 'audio/ogg';
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WAVE') return 'audio/wav';
  if (buf.length >= 3 && (buf.toString('latin1', 0, 3) === 'ID3'
    || (buf[0] === 0xff && (buf[1] & 0xe6) === 0xe2 && (buf[2] & 0xf0) !== 0xf0 && (buf[2] & 0x0c) !== 0x0c))) return 'audio/mpeg';
  if (buf.length >= 5) {
    const at = buf.toString('latin1', 0, Math.min(buf.length, PDF_HEADER_WINDOW + 5)).indexOf('%PDF-');
    if (at !== -1 && at <= PDF_HEADER_WINDOW) return 'application/pdf';
  }
  return sniffText(buf);
}

function afterXmlPrelude(head) {
  let s = head;
  if (s.startsWith('<?xml')) {
    const end = s.indexOf('?>');
    if (end === -1) return null;
    s = s.slice(end + 2);
  }
  for (;;) {
    s = s.trimStart();
    if (s.startsWith('<!--')) {
      const end = s.indexOf('-->', 4);
      if (end === -1) return null;
      s = s.slice(end + 3);
      continue;
    }
    const doctype = /^<!doctype\s+([^\s>\[]+)(?![^\s>\[])[^>\[]*(?:\[[\s\S]*?\]\s*)?>/i.exec(s);
    if (doctype) {
      if (doctype[1].toLowerCase() !== 'svg') return null;
      s = s.slice(doctype[0].length);
      continue;
    }
    return s;
  }
}

function sniffMarkup(head) {
  const rest = afterXmlPrelude(head);
  if (!rest) return null;
  const root = /^<(?:[A-Za-z_][\w.-]*:)?([A-Za-z_][\w.-]*)/.exec(rest);
  if (root) return root[1].toLowerCase() === 'svg' ? 'image/svg+xml' : null;
  return rest.startsWith('<') ? null : 'text/plain';
}

export function decodePlainText(buf) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return null;
  }
  for (let i = 0; i < text.length; i++) {
    const k = text.charCodeAt(i);
    if (k < 32 && k !== 9 && k !== 10 && k !== 13) return null;
  }
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function sniffText(buf) {
  const text = decodePlainText(buf);
  if (text == null) return null;
  const head = text.trimStart();
  if (!head) return null;
  if (head.startsWith('<')) return sniffMarkup(head);
  if (head.startsWith('{') || head.startsWith('[')) {
    try { JSON.parse(text); return 'application/json'; } catch {}
  }
  if (/^diff --git /m.test(head) || (/^--- /m.test(head) && /^\+\+\+ /m.test(head))) return 'text/x-diff';
  return 'text/plain';
}

// Why: An agent can swap the file for a link or a pipe after the check: never follow it, never wait on it.
const READ_FILE = fsc.O_RDONLY | (fsc.O_NOFOLLOW ?? 0) | (fsc.O_NONBLOCK ?? 0);

async function sniffFile(abs, size) {
  const fh = await open(abs, READ_FILE);
  try {
    const head = Buffer.alloc(Math.min(SNIFF_HEAD, Math.max(size, 1)));
    const { bytesRead } = await fh.read(head, 0, head.length, 0);
    const binary = sniffBinaryOnly(head.subarray(0, bytesRead));
    if (binary) return binary;
  } finally {
    await fh.close();
  }
  if (size > TEXT_SNIFF_MAX) return TEXT_TOO_BIG;
  return sniffText(await readRegularBytes(abs));
}

function sniffBinaryOnly(head) {
  const mime = sniffMime(head);
  return mime && ASK_FILE_MIMES[mime].trust !== 'text' && mime !== 'image/svg+xml' ? mime : null;
}

export { pathInside as isInside };

function hashFile(abs) {
  return new Promise((res, rej) => {
    const h = createHash('sha256');
    const s = createReadStream(abs, { flags: READ_FILE });
    s.on('error', rej);
    s.on('data', (c) => h.update(c));
    s.on('end', () => res(h.digest('hex')));
  });
}

export async function snapshotAskFiles({ refs, roots, destDir, platform = process.platform }) {
  const files = [];
  const errors = [];
  const list = Array.isArray(refs) ? refs : [];
  if (list.length > ASK_LIMITS.filesPerAsk) {
    errors.push({ path: 'data', code: 'too-many',
      message: `an ask may reference at most ${ASK_LIMITS.filesPerAsk} files (got ${list.length})` });
    return { files, errors };
  }
  const realRoots = [];
  for (const r of roots || []) {
    if (!r) continue;
    try { realRoots.push(await realpath(r)); } catch {}
  }
  const fold = platform === 'win32' || platform === 'darwin';
  const inAskDir = (fn) => inRealFolder(dirname(dirname(destDir)), destDir, fn);
  let total = 0;
  for (let index = 0; index < list.length; index++) {
    const ref = list[index] || {};
    const at = typeof ref.path === 'string' && ref.path ? ref.path : 'data';
    const rel = typeof ref.rel === 'string' ? ref.rel : '';
    const fail = (code, message) => errors.push({ path: at, code, message });

    const shape = refusePathShape(rel);
    if (shape) { fail('file-path', shape); continue; }
    const segments = rel.split(/[\\/]+/).filter(Boolean);

    let abs = null;
    let top = null;
    for (const root of realRoots) {
      let candidate;
      try { candidate = await realpath(resolve(root, ...segments)); } catch { continue; }
      if (!pathInside(root, candidate, { fold })) continue;
      abs = candidate;
      top = root;
      break;
    }
    if (!abs) { fail('file-path', `"${rel}" is not inside the node working tree or the pipeline dir`); continue; }

    const st = await lstat(abs).catch(() => null);
    if (!st || !st.isFile()) { fail('file-path', `"${rel}" is not a regular file`); continue; }
    if (st.size > ASK_LIMITS.fileBytes) {
      fail('too-big', `"${rel}" is ${st.size} bytes; the limit is ${ASK_LIMITS.fileBytes}`);
      continue;
    }
    if (total + st.size > ASK_LIMITS.askBytes) {
      fail('too-big', `one ask may carry at most ${ASK_LIMITS.askBytes} bytes of files`);
      continue;
    }

    const mime = await sniffFile(abs, st.size);
    if (mime === TEXT_TOO_BIG) {
      fail('too-big', `"${rel}" is ${st.size} bytes with no recognized file signature; a text preview may not exceed ${TEXT_SNIFF_MAX} bytes`);
      continue;
    }
    if (!mime || !ASK_FILE_MIMES[mime]) {
      fail('type', `"${rel}" is not a file type worca can display`);
      continue;
    }
    if (!mimeMatchesAccept(mime, ref.accept)) {
      fail('type', `"${rel}" is ${mime}; this field accepts ${(ref.accept || []).join(', ')}`);
      continue;
    }

    const stored = `${index}${ASK_FILE_MIMES[mime].ext}`;
    let sha256;
    // Why: Without `root`, an agent could swap a folder for a link after the check above and leak a file.
    try { await inAskDir(async (dir) => { await copyRegularFile(abs, dir.at(stored), { root: top }); sha256 = await hashFile(dir.at(stored)); }); }
    catch (err) {
      if (err?.code !== 'EOUTSIDE') throw err;
      fail('file-path', `"${rel}" is not inside the node working tree or the pipeline dir`);
      continue;
    }
    files.push({
      index, rel, name: segments[segments.length - 1] || rel, mime,
      bytes: st.size, sha256, stored,
    });
    total += st.size;
  }
  if (files.length && !errors.length) {
    await inAskDir((dir) => writeFileAtomic(dir.at('manifest.json'), `${JSON.stringify({ version: 1, files }, null, 2)}\n`));
  }
  return { files, errors };
}

export async function readAskFileEntry(dir, index) {
  let manifest;
  try {
    manifest = JSON.parse(await readRegularText(join(dir, 'manifest.json')));
  } catch {
    return null;
  }
  const hit = (Array.isArray(manifest?.files) ? manifest.files : []).find((f) => f && f.index === index);
  if (!hit || typeof hit.stored !== 'string' || !STORED_RE.test(hit.stored)) return null;
  if (!hit.mime || !ASK_FILE_MIMES[hit.mime]) return null;
  return {
    index, stored: hit.stored, mime: hit.mime,
    name: typeof hit.name === 'string' ? hit.name : hit.stored,
    bytes: Number(hit.bytes) || 0, sha256: typeof hit.sha256 === 'string' ? hit.sha256 : '',
  };
}
