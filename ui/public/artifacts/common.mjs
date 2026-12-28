import { viewerKindFor } from './render.mjs';
import { langForPath } from '../syntax-highlight.mjs';

export const TEXT_PREVIEW_MAX_BYTES = 2 * 1024 * 1024;
export const CSV_MAX_BYTES = 256 * 1024;
export const CSV_MAX_ROWS = 500;
export const CSV_MAX_COLS = 50;
export const RAW_PREVIEW_KINDS = Object.freeze(new Set(['image', 'pdf', 'html', 'audio', 'video']));
export const NO_PREVIEW_EXT = /\.(mov|m4v|mkv|avi|ogv|oga|opus|flac|aac|wma|gz|tgz|bz2|xz|7z|rar|jar|exe|dll|so|dylib|wasm|class|sqlite|db)$/i;

export function relOf(a) {
  return String((a && (a.relPath || a.path)) || '');
}

export function isAbsolutePath(p) {
  return /^(\/|\\\\|[A-Za-z]:[\\/])/.test(String(p || ''));
}

export function baseName(p) {
  return String(p || '').split(/[\\/]/).filter(Boolean).pop() || '';
}

export function displayPath(p) {
  return isAbsolutePath(p) ? baseName(p) : String(p || '');
}

export function formatBytes(n) {
  const b = Number(n) || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
}

export function midTruncate(name, max = 44) {
  const s = String(name ?? '');
  const cs = Array.from(s);
  if (cs.length <= max) return s;
  const dot = s.lastIndexOf('.');
  const ext = dot > 0 && s.length - dot <= 10 ? s.slice(dot) : '';
  const extLen = Array.from(ext).length;
  const keep = Math.max(2, max - 1 - extLen);
  const head = Math.ceil(keep * 0.6);
  const tail = keep - head;
  return `${cs.slice(0, head).join('')}…${cs.slice(cs.length - extLen - tail).join('')}`;
}

export function previewKindFor(kind, relPath = '') {
  const rel = String(relPath);
  if (viewerKindFor(null, rel) === 'text') {
    if (NO_PREVIEW_EXT.test(rel)) return 'none';
    if (/\.(csv|tsv)$/i.test(rel)) return 'csv';
    if (/\.[^./\\]+$/.test(rel) && langForPath(rel)) return 'code';
  }
  const v = viewerKindFor(kind ?? null, rel);
  if (v === 'binary') return 'none';
  if (v === 'office') return 'office';
  if (v !== 'text') return v;
  return langForPath(rel) ? 'code' : 'text';
}

export function parseDelimited(text, sep = ',', { maxRows = CSV_MAX_ROWS, maxCols = CSV_MAX_COLS } = {}) {
  const raw = String(text ?? '');
  const s = raw.charCodeAt(0) === 0xFEFF ? raw.slice(1) : raw;
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const endCell = () => { row.push(cell); cell = ''; return row.length <= maxCols; };
  const endRow = () => { rows.push(row); row = []; return rows.length <= maxRows; };
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (s[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false;
      continue;
    }
    if (c === '"' && cell === '') { quoted = true; continue; }
    if (c === sep) { if (!endCell()) return null; continue; }
    if (c === '\r' || c === '\n') {
      if (c === '\r' && s[i + 1] === '\n') i += 1;
      if (!endCell() || !endRow()) return null;
      continue;
    }
    cell += c;
  }
  if (quoted) return null;
  if ((cell !== '' || row.length) && (!endCell() || !endRow())) return null;
  return rows;
}
