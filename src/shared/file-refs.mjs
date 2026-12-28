export const FILE_REFS_MAX = 50;
export const FILE_PATH_MAX = 1024;
export const LINE_MAX = 9_999_999;

const SEG = '[A-Za-z0-9_@-][A-Za-z0-9_.-]{0,127}';
const LAST = '[A-Za-z0-9_@-](?:[A-Za-z0-9_.-]{0,126}[A-Za-z0-9_-])?';
const EXT = '\\.[A-Za-z][A-Za-z0-9_-]{0,15}';
const LINES = '(?::([1-9]\\d{0,6})(?:-([1-9]\\d{0,6}))?|#L([1-9]\\d{0,6})(?:-L?([1-9]\\d{0,6}))?)?';
const PATH = `(?:\\.[\\\\/])?(?:${SEG}[\\\\/]){1,32}(?:${LAST})?|${SEG}${EXT}`;
const TEXT_RE = new RegExp(`(?<![\\w./\\\\@:#~=?&%-])(${PATH})${LINES}(?![\\w/\\\\-]|\\.[\\w./\\\\])`, 'g');
const CODE_RE = new RegExp(`^(${PATH})${LINES}$`);

const controlChar = (s) => [...s].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);

export function normalizeLinkPath(p) {
  const s = typeof p === 'string' ? p : '';
  if (!s || s.length > FILE_PATH_MAX || controlChar(s)) return null;
  const t = s.replace(/\\/g, '/');
  if (t.startsWith('/') || t.startsWith('~') || /^[A-Za-z]:/.test(t)) return null;
  const dir = t.endsWith('/');
  const parts = t.split('/').filter(Boolean);
  while (parts[0] === '.') parts.shift();
  if (!parts.length || parts.some((x) => x === '..' || x === '.' || /^[A-Za-z]:$/.test(x))) return null;
  return { path: parts.join('/'), dir };
}

function refOf(raw, path, a, b, c, d) {
  const n = normalizeLinkPath(path);
  if (!n) return null;
  const line = Number(a || c) || null;
  const endLine = Number(b || d) || null;
  if (endLine != null && (line == null || endLine < line)) return null;
  const bare = !n.dir && !n.path.includes('/');
  if (bare && !/\.[A-Za-z]/.test(n.path)) return null;
  return { raw, path: n.path, dir: n.dir, bare, key: n.dir ? `${n.path}/` : n.path, line, endLine };
}

export function fileRefsInText(text) {
  const out = [];
  for (const m of String(text || '').matchAll(TEXT_RE)) {
    const ref = refOf(m[0], m[1], m[2], m[3], m[4], m[5]);
    if (ref) out.push({ start: m.index, end: m.index + m[0].length, ref });
  }
  return out;
}

export function fileRefFromCode(text) {
  const t = String(text || '').trim();
  if (t.length > FILE_PATH_MAX + 24) return null;
  const m = CODE_RE.exec(t);
  return m ? refOf(m[0], m[1], m[2], m[3], m[4], m[5]) : null;
}

export function clampLines(ref, lines) {
  const line = ref && Number.isInteger(ref.line) ? ref.line : null;
  const end = ref && Number.isInteger(ref.endLine) ? ref.endLine : null;
  if (line == null || !Number.isInteger(lines) || lines < 1) return { line, endLine: line == null ? null : end };
  const l = Math.min(line, lines);
  const e = end == null ? null : Math.min(end, lines);
  return { line: l, endLine: e != null && e > l ? e : null };
}
