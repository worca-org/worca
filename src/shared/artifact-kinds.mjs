const TEXT_TYPES = Object.freeze({
  '.md': 'text/markdown', '.markdown': 'text/markdown', '.txt': 'text/plain',
  '.json': 'application/json', '.csv': 'text/csv', '.log': 'text/plain',
  '.html': 'text/html', '.htm': 'text/html',
  '.xml': 'application/xml',
});
const BINARY_TYPES = Object.freeze({
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.pdf': 'application/pdf',
});
const VIEWER_TEXT_TYPES = Object.freeze({ '.ndjson': 'application/x-ndjson', '.diff': 'text/x-diff', '.patch': 'text/x-diff',
  '.c4': 'text/plain', '.likec4': 'text/plain' });
const DOCUMENT_TYPES = Object.freeze({ '.html': 'text/html', '.htm': 'text/html', '.svg': 'image/svg+xml' });
const OPAQUE_TYPES = Object.freeze({
  '.key': 'application/vnd.apple.keynote',
  '.zip': 'application/zip', '.tar': 'application/x-tar',
});
const OFFICE_TYPES = Object.freeze({
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.docu' + 'ment',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.odt': 'application/vnd.oasis.opendocument.text',
  '.odp': 'application/vnd.oasis.opendocument.presentation',
  '.ods': 'application/vnd.oasis.opendocument.spreadsheet',
});
export const OFFICE_EXTENSIONS = Object.freeze(Object.keys(OFFICE_TYPES));
export const OFFICE_MAX_BYTES = 50 * 1024 * 1024;
export const OFFICE_LITE_LIMITS = Object.freeze({ maxBytes: OFFICE_MAX_BYTES, maxTotal: 200 * 1024 * 1024,
  maxEntries: 5000, maxRows: 1000, maxCols: 100 });
const OFFICE_LITE_FORMATS = Object.freeze({ '.docx': 'docx', '.xlsx': 'sheet', '.ods': 'sheet', '.pptx': 'slides', '.odp': 'slides', '.odt': 'text' });
const SUBRESOURCE_TYPES = Object.freeze({
  '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.avif': 'image/avif',
});

export const TEXT_EXTENSIONS = Object.freeze(Object.keys(TEXT_TYPES));
export const BINARY_EXTENSIONS = Object.freeze(Object.keys(BINARY_TYPES));
export const BINARY_KINDS = Object.freeze(new Set(['image', 'pdf', 'binary', 'audio', 'video', 'office']));
export const RAW_KINDS = Object.freeze(new Set(['image', 'pdf', 'html', 'binary', 'audio', 'video', 'office']));

const NON_BROWSABLE_KINDS = Object.freeze(new Set(['pipeline', 'clarify', 'live-log', 'questions', 'deck-asset']));

export const RUN_RECORD_KINDS = Object.freeze(new Set(['results', 'diff-patch', 'directions', 'retained-work-patch', 'run-only-patch', 'changes',
  'changes-patch', 'folder-skipped']));

export const BULK_ARTIFACT_THRESHOLD = 5;

export const NON_BROWSABLE_KIND_LIST = Object.freeze([...NON_BROWSABLE_KINDS]);

export function isBrowsableKind(kind) {
  return !NON_BROWSABLE_KINDS.has(String(kind ?? ''));
}

const has = (table, key) => Object.prototype.hasOwnProperty.call(table, key);
const kindForMime = (mime) => (mime.startsWith('image/') ? 'image' : 'binary');

export function classifyExtension(ext) {
  if (typeof ext !== 'string') return null;
  const e = ext.toLowerCase();
  if (has(TEXT_TYPES, e)) return { kind: 'text', mime: TEXT_TYPES[e] };
  if (has(BINARY_TYPES, e)) return { kind: kindForMime(BINARY_TYPES[e]), mime: BINARY_TYPES[e] };
  return null;
}

const SNAPSHOT_TYPES = Object.freeze({
  'image/svg+xml': '.svg', 'image/avif': '.avif', 'video/mp4': '.mp4', 'video/webm': '.webm',
  'audio/mpeg': '.mp3', 'audio/wav': '.wav', 'audio/ogg': '.ogg',
  ...Object.fromEntries(Object.entries(OFFICE_TYPES).map(([ext, mime]) => [mime, ext])),
});

export const GENERIC_BINARY_MIME = 'application/octet-stream';

export function safeAttachmentExt(name) {
  if (typeof name !== 'string') return '';
  const base = name.split(/[\\/]/).pop() || '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  const ext = base.slice(dot).toLowerCase();
  return /^\.[a-z0-9]{1,16}$/.test(ext) ? ext : '';
}

export function isGenericBinary(att) {
  return !!att && att.kind !== 'text' && att.mime === GENERIC_BINARY_MIME;
}

export function isInlineServableMime(mime) {
  return Object.values(BINARY_TYPES).includes(mime) || has(SNAPSHOT_TYPES, mime);
}

export function extensionForAttachment(kind, mime, name) {
  if (kind === 'text' || kind == null) return '.txt';
  if (mime === GENERIC_BINARY_MIME) return safeAttachmentExt(name) || '.bin';
  for (const [ext, m] of Object.entries(BINARY_TYPES)) if (m === mime) return ext;
  if (has(SNAPSHOT_TYPES, mime)) return SNAPSHOT_TYPES[mime];
  return '.bin';
}

function extOf(pathname) {
  const base = String(pathname || '').split('/').pop() || '';
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot).toLowerCase();
}

export function viewerKindFor(pathname) {
  const e = extOf(pathname);
  if (e === '.md' || e === '.markdown') return 'markdown';
  if (e === '.json') return 'json';
  if (e === '.diff' || e === '.patch') return 'diff';
  if (e === '.pdf') return 'pdf';
  if (e === '.html' || e === '.htm') return 'html';
  if (e === '.svg' || (has(BINARY_TYPES, e) && BINARY_TYPES[e].startsWith('image/'))) return 'image';
  if (has(OFFICE_TYPES, e)) return 'office';
  if (has(OPAQUE_TYPES, e)) return 'binary';
  if (has(SUBRESOURCE_TYPES, e)) {
    const mime = SUBRESOURCE_TYPES[e];
    if (mime.startsWith('image/')) return 'image';
    if (mime.startsWith('audio/')) return 'audio';
    if (mime.startsWith('video/')) return 'video';
    if (!mime.startsWith('text/')) return 'binary';
  }
  return 'text';
}

export function readsLikeDocument(pathname) {
  if (extOf(pathname) === '.txt') return true;
  const k = viewerKindFor(pathname);
  return k === 'markdown' || k === 'html' || k === 'pdf' || k === 'office';
}

export function isOfficePath(pathname) {
  return has(OFFICE_TYPES, extOf(pathname));
}

export function officeLiteFormatFor(pathname) {
  const e = extOf(pathname);
  return has(OFFICE_LITE_FORMATS, e) ? OFFICE_LITE_FORMATS[e] : null;
}

export function mimeForPath(pathname) {
  const e = extOf(pathname);
  for (const table of [TEXT_TYPES, VIEWER_TEXT_TYPES, DOCUMENT_TYPES, BINARY_TYPES, OPAQUE_TYPES, OFFICE_TYPES, SUBRESOURCE_TYPES]) {
    if (has(table, e)) return /^text\/|json$/.test(table[e]) ? `${table[e]}; charset=utf-8` : table[e];
  }
  return null;
}
