import { createHash } from 'node:crypto';
import { classifyExtension, sniffMime, GENERIC_BINARY_MIME } from './ask/attachment-kind.mjs';

const ASK_MESSAGES = Object.freeze({
  notArray: () => 'attachments must be an array',
  tooMany: (max) => `at most ${max} attachments per message`,
  tooBig: (name, cap) => `attachment over ${cap} bytes: ${name}`,
  totalTooBig: (cap) => `attachments over ${cap} bytes per message`,
  empty: (name) => `attachment is empty or not valid base64: ${name}`,
});
const nameOf = (a) => (a && typeof a.name === 'string' ? a.name : '');

export function validateAttachmentBuffer(name, buf, { maxBytesPerFile, maxBytesPerBinaryFile, refuse = () => null,
  messages = {}, allowEmpty = false } = {}) {
  const m = { ...ASK_MESSAGES, ...messages };
  const no = (status, error) => ({ ok: false, status, error });
  if (allowEmpty && Buffer.isBuffer(buf) && !buf.length) {
    return { ok: true, file: { name, kind: 'text', mime: 'text/plain', data: buf, text: '', bytes: 0 } };
  }
  const dot = name.lastIndexOf('.');
  const ext = dot === -1 ? '' : name.slice(dot).toLowerCase();
  const listed = classifyExtension(ext);
  if (listed) {
    const refused = refuse(listed, name);
    if (refused) return no(400, refused);
  }
  if (!Buffer.isBuffer(buf) || !buf.length) return no(400, m.empty(name));
  const cap = listed && listed.kind === 'text' ? maxBytesPerFile : maxBytesPerBinaryFile;
  if (buf.length > cap) return no(413, m.tooBig(name, cap));
  if (listed && listed.kind !== 'text' && sniffMime(buf) === listed.mime) {
    return { ok: true, file: { name, kind: listed.kind, mime: listed.mime, data: buf, bytes: buf.length } };
  }
  let text = null;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { text = null; }
  if (text !== null && text.includes('\u0000')) text = null;
  if (text === null) return { ok: true, file: { name, kind: 'binary', mime: GENERIC_BINARY_MIME, data: buf, bytes: buf.length } };
  const mime = listed && listed.kind === 'text' ? listed.mime : 'text/plain';
  return { ok: true, file: { name, kind: 'text', mime, data: buf, text, bytes: buf.length } };
}

export function validateAttachmentUploads(list, { maxFiles, maxBytesPerFile, maxBytesPerBinaryFile, maxBytesTotal,
  refuse = () => null, messages = {}, hash = true, allowEmpty = false } = {}) {
  const m = { ...ASK_MESSAGES, ...messages };
  const no = (status, error) => ({ ok: false, status, error });
  if (!Array.isArray(list)) return no(400, m.notArray());
  if (list.length > maxFiles) return no(400, m.tooMany(maxFiles, nameOf(list[maxFiles])));
  const files = [];
  const digest = (buf) => (hash ? { sha256: createHash('sha256').update(buf).digest('hex') } : {});
  for (const a of list) {
    const raw = a && typeof a.dataBase64 === 'string' ? a.dataBase64 : '';
    const v = validateAttachmentBuffer(nameOf(a), raw ? Buffer.from(raw, 'base64') : Buffer.alloc(0),
      { maxBytesPerFile, maxBytesPerBinaryFile, refuse, messages, allowEmpty: allowEmpty && a?.dataBase64 === '' });
    if (!v.ok) return v;
    files.push({ ...v.file, ...digest(v.file.data) });
  }
  let total = 0;
  for (const f of files) {
    total += f.bytes;
    if (total > maxBytesTotal) return no(413, m.totalTooBig(maxBytesTotal, f.name));
  }
  return { ok: true, files };
}
