import { displayName } from './attachments.mjs';
import { downloadFilename } from '../download-filename.mjs';

export function stagedName(name) {
  const d = displayName(name);
  return d.replace(/[. ]+$/, '') ? downloadFilename(d) : 'file';
}

const STAGED_MAX_NAME = 200;
const STAGED_MAX_BYTES = 255;
const utf8Size = (s) => Buffer.byteLength(s, 'utf8');

const nameKey = (s) => String(s).normalize('NFC').toLowerCase();

export function uniqueStagedName(name, taken = []) {
  const used = new Set(taken.map(nameKey));
  if (!used.has(nameKey(name))) return name;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : '';
  const stem = Array.from(ext ? name.slice(0, -ext.length) : name);
  for (let k = 2; ; k += 1) {
    const tail = ` (${k})${ext}`;
    const cut = stem.slice(0, Math.max(1, STAGED_MAX_NAME - Array.from(tail).length));
    while (cut.length > 1 && utf8Size(cut.join('') + tail) > STAGED_MAX_BYTES) cut.pop();
    const cand = `${cut.join('')}${tail}`;
    if (!used.has(nameKey(cand))) return cand;
  }
}
