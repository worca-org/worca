// src/shared/graph/icon-sanitize.mjs — the one allowlist an agent's SVG icon fragment is held to. A leaf module (no
// imports): manifest.mjs re-exports it, and agent-icon.mjs takes it from here, since going through manifest.mjs closed an
// import cycle (agent-meta → agent-icon → manifest → … → run-progress → agent-meta) that left PROGRESS_STAGES unset.

const ICON_MAX = 2048;
// Why: Keep this an allowlist: plugin icons go into innerHTML, and a denylist lets
// through attributes such as style that can fetch a remote address.
const ICON_TAGS = new Set(['path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon', 'g']);
const ICON_ATTRS = new Set(['d', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'x1', 'y1', 'x2', 'y2',
  'width', 'height', 'points', 'transform', 'opacity', 'fill', 'fill-rule', 'fill-opacity',
  'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray',
  'stroke-dashoffset', 'stroke-miterlimit', 'vector-effect', 'clip-rule']);
// Why: Keep the quotes out of the bare class: else 40 unclosed quote pairs in an icon hang the server.
const ICON_TAG_RE = /<\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9-]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>/g;
const ICON_ATTR_RE = /([a-zA-Z][a-zA-Z0-9:-]*)\s*=\s*("[^"]*"|'[^']*')/g;

/** Inline SVG markup rides the manifest into innerHTML, so anything outside the
 *  allowlist is dropped WHOLE (never truncated — a half tag is worse).
 *  EXPORTED (C-2): the composer's canvas reaches the SAME untrusted field through
 *  GET /api/agents rather than through a manifest, and it had only an
 *  `origin === 'user'` denylist — so a plugin sidecar's icon went to innerHTML
 *  verbatim. One allowlist, both paths. Idempotent: a string that passes is
 *  returned unchanged, so sanitizing an already-sanitized icon is a no-op. */
export function sanitizeIcon(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s || s.length > ICON_MAX) return '';
  let cursor = 0;
  ICON_TAG_RE.lastIndex = 0;
  for (let m; (m = ICON_TAG_RE.exec(s));) {
    // Why: The regex skips an unclosed `<img onerror=…`, but a browser runs it: refuse any text between tags.
    if (s.slice(cursor, m.index).trim()) return '';           // a text node between tags
    cursor = m.index + m[0].length;
    if (!ICON_TAGS.has(m[2].toLowerCase())) return '';
    // Why: A browser ends a closing tag at the first `>`, even inside quotes: the rest would run as markup.
    if (m[1]) { if (m[3].trim()) return ''; continue; }        // a closing tag carries nothing
    if (!iconAttrsOk(m[3])) return '';
  }
  return cursor === s.length ? s : '';                        // trailing text or an unclosed tag
}

/** Every attribute quoted, named in ICON_ATTRS, and free of `<`/`&` — an
 *  entity-encoded `javascript:` decodes only AFTER the filter would have run. */
function iconAttrsOk(rawAttrs) {
  const attrs = rawAttrs.replace(/\/\s*$/, '');               // the self-closing slash
  let cursor = 0;
  ICON_ATTR_RE.lastIndex = 0;
  for (let m; (m = ICON_ATTR_RE.exec(attrs));) {
    // Why: The regex skips a stray quote, but a browser ends the tag at the next `>`: the rest would run.
    if (attrs.slice(cursor, m.index).trim()) return false;    // a bare or unquoted attribute
    cursor = m.index + m[0].length;
    if (!ICON_ATTRS.has(m[1].toLowerCase())) return false;
    if (/[<&]/.test(m[2])) return false;
  }
  return !attrs.slice(cursor).trim();
}
