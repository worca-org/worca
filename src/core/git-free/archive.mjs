import { lstatSync, mkdirSync, symlinkSync, unlinkSync } from 'node:fs';
import { join, posix } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { extract, Parser } from 'tar';

export const ARCHIVE_LIMITS = Object.freeze({ downloadBytes: 512 * 2 ** 20, extractBytes: 1024 * 2 ** 20, entries: 200_000, fileBytes: 512 * 2 ** 20 });

export class ArchiveError extends Error {
  constructor(limit) {
    super(`archive too large (${limit})`);
    this.name = 'ArchiveError';
    this.code = 'TOO_LARGE';
    this.limit = limit;
  }
}

export function isSafeRelPath(p) {
  if (typeof p !== 'string' || p === '') return false;
  if (p.includes('\\') || p.includes('\0')) return false;
  if (/^[A-Za-z]:/.test(p)) return false;
  return p.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
}

const META = new Set(['GlobalExtendedHeader', 'ExtendedHeader', 'OldExtendedHeader', 'NextFileHasLongPath', 'NextFileHasLongLinkpath']);
const FILES = new Set(['File', 'OldFile', 'ContiguousFile']);

function linkEscapes(from, target) {
  const t = String(target ?? '').replaceAll('\\', '/');
  if (t === '' || t.includes('\0') || t.startsWith('/') || /^[A-Za-z]:/.test(t)) return true;
  const r = posix.normalize(posix.join(posix.dirname(from), t));
  return r === '..' || r.startsWith('../');
}

const throughLink = () => Object.assign(new Error('TAR_SYMLINK_ERROR: Cannot extract through symbolic link'), { code: 'TAR_SYMLINK_ERROR' });

function makeLink(dest, out, linkpath) {
  const parts = out.split('/');
  for (let i = 1; i < parts.length; i += 1) {
    let st;
    try { st = lstatSync(join(dest, ...parts.slice(0, i))); } catch (e) { if (e?.code === 'ENOENT') break; throw e; }
    if (st.isSymbolicLink()) throw throughLink();
  }
  if (parts.length > 1) mkdirSync(join(dest, ...parts.slice(0, -1)), { recursive: true });
  const at = join(dest, ...parts);
  let st = null;
  try { st = lstatSync(at); } catch (e) { if (e?.code !== 'ENOENT') throw e; }
  if (st?.isDirectory()) throw throughLink();
  if (st) unlinkSync(at);
  symlinkSync(linkpath, at);
}

const GZIP = (b) => b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b;
const KEEP = 4096;
const RATIO = 1000;

function toReadable(source) {
  if (Buffer.isBuffer(source)) return Readable.from([source]);
  if (source && typeof source.getReader === 'function') return Readable.fromWeb(source);
  return source;
}

export async function extractTarGz(source, dest, { include = () => true, stripPrefix = '', links = true, limits = ARCHIVE_LIMITS, platform = process.platform } = {}) {
  const input = toReadable(source);
  let seen = 0;
  try { mkdirSync(dest, { recursive: true }); } catch (e) { input.destroy?.(); throw e; }
  let top = null;
  let entries = 0;
  let files = 0;
  let bytes = 0;
  const skipped = [];
  const pending = new Map();
  const filter = (path, entry) => {
    if (META.has(entry.type)) return false;
    const first = path.split('/')[0];
    if (top === null) top = isSafeRelPath(first) ? first : '/';
    if (first !== top) { skipped.push({ path, why: 'unsafe' }); return false; }
    const rel = path.slice(first.length + 1).replace(/\/$/, '');
    if (rel === '') return false;
    if (!isSafeRelPath(rel.replace(/^[A-Za-z]:/, '_'))) { skipped.push({ path, why: 'unsafe' }); return false; }
    if (stripPrefix && !(rel === stripPrefix || rel.startsWith(`${stripPrefix}/`))) return false;
    if (!include(rel)) return false;
    const out = stripPrefix ? rel.slice(stripPrefix.length + 1) : rel;
    if (out !== '' && !isSafeRelPath(out)) { skipped.push({ path, why: 'unsafe' }); return false; }
    if (entry.type === 'SymbolicLink') {
      if (!links) { skipped.push({ path, why: 'type' }); return false; }
      if (platform === 'win32') { skipped.push({ path, why: 'windows-link' }); return false; }
      if (linkEscapes(out, entry.linkpath)) { skipped.push({ path, why: 'escaping-link' }); return false; }
    } else if (!FILES.has(entry.type) && entry.type !== 'Directory') {
      skipped.push({ path, why: 'type' });
      return false;
    }
    entries += 1;
    if (entries > limits.entries) throw new ArchiveError('entries');
    pending.delete(out);
    if (entry.type === 'SymbolicLink') {
      if (out !== '') pending.set(out, entry.linkpath);
      return false;
    }
    if (FILES.has(entry.type)) {
      const size = entry.size || 0;
      if (size > limits.fileBytes) throw new ArchiveError('fileBytes');
      bytes += size;
      if (bytes > limits.extractBytes) throw new ArchiveError('extractBytes');
      files += 1;
    }
    return true;
  };
  const marks = new Parser();
  let ended = false;
  let damaged = false;
  let plain = 0;
  let prev = Buffer.alloc(0);
  let checked = -1;
  let marker = false;
  const track = (chunk) => {
    const start = plain;
    plain += chunk.length;
    if (plain > seen * RATIO + 2 ** 20) throw Object.assign(new Error('TAR_ABORT: the archive expands too far'), { code: 'TAR_ABORT' });
    if (marker || damaged) return;
    if (!ended) {
      try { marks.push(chunk); for (let ev; (ev = marks.next());) ended ||= ev.type === 'end'; } catch { damaged = true; return; }
    }
    const at = marks.position;
    if (at !== checked && at + 1024 <= plain) {
      checked = at;
      marker = true;
      for (let o = at; o < at + 1024 && marker; o += 1) {
        const byte = o >= start ? chunk[o - start] : prev[o - start + prev.length];
        if (byte !== 0) marker = false;
      }
    }
    prev = Buffer.concat([prev.subarray(-KEEP), chunk.subarray(-KEEP)]).subarray(-KEEP);
  };
  async function* counted() {
    for await (const chunk of input) {
      seen += chunk.length;
      if (seen > limits.downloadBytes) throw new ArchiveError('downloadBytes');
      yield chunk;
    }
  }
  async function* tarBytes() {
    const download = counted();
    let head = Buffer.alloc(0);
    while (head.length < 2) {
      const next = await download.next();
      if (next.done) break;
      head = Buffer.concat([head, next.value]);
    }
    if (head.length === 0) return;
    let bytes = (async function* whole() { yield head; yield* download; })();
    if (GZIP(head)) {
      const gunzip = createGunzip();
      pipeline(bytes, gunzip).catch(() => {});
      bytes = gunzip;
    }
    for await (const chunk of bytes) { track(chunk); yield chunk; }
  }
  const plainBytes = tarBytes();
  const once = { [Symbol.asyncIterator]: () => ({ next: () => plainBytes.next(), return: async () => ({ done: true, value: undefined }) }) };
  try {
    await extract({ input: once, cwd: dest, strip: 1 + (stripPrefix ? stripPrefix.split('/').length : 0), preserveOwner: false, strict: true, filter });
    while (!(await plainBytes.next()).done);
  } finally { await plainBytes.return().catch(() => {}); input.destroy?.(); }
  if (!marker) throw Object.assign(new Error('archive truncated (no end-of-archive marker)'), { code: 'TAR_BAD_ARCHIVE' });
  for (const [out, linkpath] of pending) makeLink(dest, out, linkpath);
  return { files, bytes, skipped };
}
