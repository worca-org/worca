import { attachRefusal } from './ask-engine.mjs';

export const ATTACH_TEXT_EXT = Object.freeze(['.md', '.markdown', '.txt', '.json', '.csv', '.log', '.html', '.htm', '.xml']);
export const ATTACH_BINARY = Object.freeze({
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.pdf': 'application/pdf',
});
export const ATTACH_MAX_TEXT_BYTES = 100 * 1024 * 1024;
export const ATTACH_MAX_BINARY_BYTES = 100 * 1024 * 1024;
export const ATTACH_MAX_MESSAGE_BYTES = 100 * 1024 * 1024;
export const ATTACH_MAX_FILES = 8;
const ASK_CHECK = Object.freeze({
  maxFiles: ATTACH_MAX_FILES, maxTextBytes: ATTACH_MAX_TEXT_BYTES, maxBinaryBytes: ATTACH_MAX_BINARY_BYTES, maxTotalBytes: ATTACH_MAX_MESSAGE_BYTES,
  dedupeByName: true,
  tooBig: (name, cap) => `attachment over ${cap} bytes: ${name}`,
  tooMany: (max) => `at most ${max} attachments per message`,
  totalTooBig: (cap) => `attachments over ${cap} bytes per message`,
});

export function extOf(name) {
  const s = String(name || '');
  const dot = s.lastIndexOf('.');
  return dot >= 0 ? s.slice(dot).toLowerCase() : '';
}

export function sameFile(held, file) {
  if (!held || !file || (held.pickedName ?? held.name) !== file.name) return false;
  if (held.lastModified === undefined) return true;
  return (held.size ?? held.bytes) === file.size && held.lastModified === file.lastModified;
}

export async function canReadFile(file) {
  try {
    await file.slice(0, 1).arrayBuffer();
    return true;
  } catch {
    return false;
  }
}

export function checkAttachment(file, { pending = [], engine = null, limits = ASK_CHECK } = {}) {
  const L = { ...ASK_CHECK, ...limits };
  const name = String((file && file.name) || '');
  const ext = extOf(name);
  const binMime = ATTACH_BINARY[ext];
  const isText = ATTACH_TEXT_EXT.includes(ext);
  const empty = file.size === 0;
  const refused = empty ? null : attachRefusal({ ext, engine });
  if (refused) return { ok: false, error: `${refused}: ${name}` };
  const cap = isText ? L.maxTextBytes : L.maxBinaryBytes;
  if (file.size > cap) return { ok: false, error: L.tooBig(name, cap) };
  const all = Array.isArray(pending) ? pending : [];
  const others = L.dedupeByName ? all.filter((p) => !sameFile(p, file)) : all;
  if (others.length >= L.maxFiles) return { ok: false, error: L.tooMany(L.maxFiles, name) };
  const pendingBytes = others.reduce((n, p) => n + p.bytes, 0);
  if (pendingBytes + file.size > L.maxTotalBytes) return { ok: false, error: L.totalTooBig(L.maxTotalBytes, name) };
  const attKind = isText || empty ? 'text' : binMime ? (binMime.startsWith('image/') ? 'image' : 'binary') : 'binary';
  return { ok: true, name, ext, mime: empty ? null : binMime || null, attKind, others };
}

export const REQ_ATTACH = Object.freeze({ maxFiles: 10, maxBytes: 25 * 1024 * 1024, maxRequestBytes: 100 * 1024 * 1024 });
const lastSegment = (name) => String(name || '').split(/[\\/]/).pop();

export function reqLimits({ owner = 'feature', create = false } = {}) {
  return {
    maxFiles: REQ_ATTACH.maxFiles, maxTextBytes: REQ_ATTACH.maxBytes, maxBinaryBytes: REQ_ATTACH.maxBytes,
    maxTotalBytes: create ? REQ_ATTACH.maxRequestBytes : Infinity, dedupeByName: create,
    tooBig: (name) => `${lastSegment(name)} was not added: it is over 25 MB.`,
    tooMany: (_max, name) => `${lastSegment(name)} was not added: ${owner === 'brief' ? 'a brief takes up to 10 documents.' : 'a feature takes up to 10 files.'}`,
    totalTooBig: (_cap, name) => `${lastSegment(name)} was not added: a new feature's files can be up to 100 MB in all; add more on the feature page.`,
  };
}

// Why: String.fromCharCode.apply throws on a long argument list: a larger file must go in chunks.
export function bytesToBase64(bytes, btoa = globalThis.btoa) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export const carriesFiles = (dt) => !!dt && Array.from(dt.types || []).includes('Files');

export function pastedFiles(cd) {
  if (!cd || !cd.files || !cd.files.length) return null;
  const text = typeof cd.getData === 'function' ? cd.getData('text/plain') : '';
  if (text && [...cd.files].every((f) => String(f.type || '').startsWith('image/'))) return null;
  return [...cd.files];
}

export function createPasteNamer(makeFile, now = () => Date.now()) {
  let last = 0;
  return (files) => [...files].map((f) => {
    const name = String(f.name || '');
    if (name && !/^image\.[a-z0-9]+$/i.test(name)) return f;
    const dot = name.lastIndexOf('.');
    const type = String(f.type || '');
    const ext = dot >= 0 ? name.slice(dot).toLowerCase()
      : (Object.keys(ATTACH_BINARY).find((k) => ATTACH_BINARY[k] === type) || (type.startsWith('text/') ? '.txt' : ''));
    last = Math.max(now(), last + 1);
    return makeFile([f], `pasted-${last}${ext}`, { type: f.type });
  });
}
