import { h } from '../dom.mjs';
import { strokeSvg } from '../icons.mjs';

export { h, attrs } from '../dom.mjs';

export const icon = (doc, d, size = 16) => strokeSvg(doc, d, { size });

export const ICON_UP = 'M6 15l6-6 6 6';
export const ICON_DOWN = 'M6 9l6 6 6-6';
export const ICON_CHECK = 'M5 13l4 4L19 7';
export const ICON_INFO = 'M12 8v5M12 16.5h.01M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z';

export const TONES = Object.freeze(['info', 'ok', 'warn', 'bad']);
export const toneOf = (v) => (TONES.includes(v) ? v : '');

export function fmtBytes(n) {
  const b = Number(n) || 0;
  if (b >= 1048576) return `${(b / 1048576).toFixed(1)} MB`;
  if (b >= 1024) return `${Math.round(b / 1024)} KB`;
  return `${b} B`;
}

export function own(o, k) {
  if (!o || typeof o !== 'object' || k == null || !Object.hasOwn(o, k)) return undefined;
  const v = o[k];
  return v == null || typeof v === 'object' || typeof v === 'function' ? undefined : v;
}

export function extOf(name) {
  const s = String(name == null ? '' : name);
  const dot = s.lastIndexOf('.');
  return dot > 0 && dot < s.length - 1 ? s.slice(dot + 1).toUpperCase() : 'FILE';
}

export function fileRefAt(path, ctx) {
  if (typeof path !== 'string' || path === '') return null;
  const refs = Array.isArray(ctx.ask && ctx.ask.fileRefs) ? ctx.ask.fileRefs : [];
  const ref = refs.find((r) => r && r.path === path);
  if (!ref) return null;
  return { rel: ref.rel, entry: ctx.fileFor(ref.rel) };
}

export function fileRefOfBind(item, ctx) {
  return fileRefAt(item.bind, ctx);
}

export function noFileTile(ctx, rel, kind = '') {
  const box = h(ctx.doc, 'div', 'af-nofile');
  box.appendChild(h(ctx.doc, 'span', 'af-file-badge', kind || extOf(rel)));
  box.appendChild(h(ctx.doc, 'span', 'af-file-name', String(rel == null ? '' : rel)));
  return box;
}

export const servable = (ctx, entry) => Boolean(entry) && ctx.fileUrl(entry.index) != null;
