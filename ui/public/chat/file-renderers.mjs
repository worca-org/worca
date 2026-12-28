export const FILE_PREVIEW_KINDS = Object.freeze(new Set(['markdown', 'json', 'diff', 'text', 'code', 'csv', 'image', 'pdf', 'audio', 'video', 'office', 'none']));

const RENDERERS = new Map();

export const FALLBACK_FILE_RENDERER = Object.freeze({ kind: '', label: 'File', preview: () => 'none', thumb: null, match: () => true });

export function registerFileRenderer(kind, r) {
  if (typeof kind !== 'string' || kind === '' || !r) return;
  const preview = typeof r.preview === 'function' ? r.preview
    : FILE_PREVIEW_KINDS.has(r.preview) ? () => r.preview : null;
  if (!preview) return;
  RENDERERS.set(kind, Object.freeze({
    kind,
    label: typeof r.label === 'string' && r.label ? r.label : kind,
    preview,
    thumb: typeof r.thumb === 'function' ? r.thumb : null,
    match: typeof r.match === 'function' ? r.match : (item) => !!item && item.kind === kind,
  }));
}

export function fileRendererFor(item) {
  const own = item ? RENDERERS.get(item.kind) : null;
  if (own && own.match(item)) return own;
  for (const r of RENDERERS.values()) if (r !== own && r.match(item)) return r;
  return FALLBACK_FILE_RENDERER;
}

export function filePreviewOf(item) {
  let p = 'none';
  try { p = fileRendererFor(item).preview(item); } catch { p = 'none'; }
  return FILE_PREVIEW_KINDS.has(p) ? p : 'none';
}

export function _resetFileRenderers() { RENDERERS.clear(); }
