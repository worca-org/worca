import { resolve, basename } from 'node:path';
import { LIMITS } from '../../../../shared/workspace-map/limits.mjs';
import { pathInside } from '../../../fs-scope.mjs';
import { isTestPath } from '../../files.mjs';

export const isSamplePath = (rel) => /(?:^|\/)(?:docs?|examples?|samples?|quickstarts?|tutorials?)\//i.test(rel);

export const isSampleManifest = (rel) => /^(?:docs?|examples?|samples?|quickstarts?|tutorials?)\/|(?:^|\/)(?:examples?|samples?|quickstarts?|tutorials?)\/[^/]{1,255}\//i.test(rel);

const CODE_RE = /\.(?:go|java|kt|kts|scala|sc|groovy|py|ipynb|rb|php|js|mjs|cjs|jsx|ts|mts|cts|tsx|vue|svelte|astro|cs|fs|fsx|vb|rs|c|cc|cpp|cxx|h|hpp|mm|swift|m|ex|exs|erl|gleam|clj|cljs|cljc|dart|lua|pl|pm|hs|ml|jl|r|cr|nim|zig|elm|sol)$/i;
const TOOLING_RE = /(?:^|\/)(?:tools?|hack|scripts?|ci|\.github|\.gitlab|\.circleci|\.buildkite|\.devcontainer|\.husky|\.yarn)\//i;
const TOOL_FILE_RE = /(?:^|\/)(?:\.[^/]+|[\w-]+(?:\.[\w-]+)*\.(?:config|conf)(?:\.example)?\.[a-z]+|(?:dangerfile|gruntfile|gulpfile|jakefile|noxfile|magefile|fabfile|renovate|tasks|conftest|setup|conf)\.[a-z]+)$|(?:^|\/)(?:_?[\w-]*integration[-_]tests?|load[-_]?tests?|perf|k6|locust|benchmarks?)\/|^(?:docs?|examples?|samples?|quickstarts?|tutorials?)\//i;
export function hasCode(ctx) {
  const st = ctx?.state && typeof ctx.state === 'object' ? ctx.state : {};
  st.hasCode ??= Array.isArray(ctx?.files) && ctx.files.some((f) => CODE_RE.test(f) && !isTestPath(f) && !TOOLING_RE.test(f) && !TOOL_FILE_RE.test(f));
  return st.hasCode;
}

export const aliasable = (rel, name) => typeof name === 'string' && !!name.trim() && !isTestPath(rel)
  && (!rel.includes('/') || /[-_.]/.test(name.trim()));

export const splitLines = (text) => String(text ?? '').split(/\r?\n/);

export function clip(s, max = LIMITS.MATCH_MAX) {
  const v = String(s ?? '');
  return v.length > max ? v.slice(0, max) : v;
}

export function lineIndex(text) {
  const starts = [0];
  const t = String(text ?? '');
  for (let i = t.indexOf('\n'); i !== -1; i = t.indexOf('\n', i + 1)) starts.push(i + 1);
  return (offset) => {
    let lo = 0; let hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= offset) lo = mid; else hi = mid - 1; }
    return lo + 1;
  };
}

export function locate(lines, needle, from = 0) {
  if (!needle) return 0;
  for (let i = Math.max(0, from); i < lines.length; i += 1) if (lines[i].includes(needle)) return i + 1;
  for (let i = 0; i < Math.min(from, lines.length); i += 1) if (lines[i].includes(needle)) return i + 1;
  return 0;
}

const LONG_LINE = 4096;
const LONG_MISSES = 32;
const CURSOR = new WeakMap();

const CUT_AT = ' \t"`<>';
export function clipWhole(s, max = LIMITS.MATCH_MAX) {
  const v = String(s ?? '');
  let head = v.length <= max ? v : null;
  for (let i = max; head === null && i > 0; i -= 1) {
    if (CUT_AT.includes(v[i])) head = v.slice(0, i).trimEnd() || null;
  }
  head ??= v.slice(0, 1);
  let esc = head.indexOf('\\');
  if (esc === -1) return head;
  while (esc > 0 && !CUT_AT.includes(head[esc - 1])) esc -= 1;
  return head.slice(0, esc).trimEnd() || head.slice(0, 1);
}

const TEMPLATE_RE = /\$\{[^{}]*\}|\$\(\w+\)|\{\{?[\w.-]*\}?\}|%\w+%|\$\w+/g;
export function notPort(hostish) {
  let h = String(hostish ?? '').replace(TEMPLATE_RE, '0');
  if (h.startsWith('[')) h = h.slice(h.indexOf(']') + 1);
  const c = h.indexOf(':');
  return c !== -1 && !/^\d*$/.test(h.slice(c + 1));
}

export function authorityEnd(rest) {
  const s = String(rest ?? '');
  const end = s.search(/[/?#]/);
  if (end === -1) return -1;
  const head = s.slice(0, end);
  const at = s.indexOf('@', end);
  if (at === -1 || head.includes('@') || /[?#]/.test(s.slice(end + 1, at))) return end;
  if (!notPort(head) && (!/^[^[]*:$/.test(head) || s[at - 1] === '/')) return end;
  const next = s.slice(at + 1).search(/[/?#]/);
  return next === -1 ? -1 : at + 1 + next;
}

const USERINFO_AT = /^[^\s/:'"`]{0,256}:[^\s/'"`]{0,2048}@/;
function clipNeedle(needle) {
  if (needle.length <= LIMITS.MATCH_MAX) return needle;
  const s = needle.indexOf('://');
  if (s !== -1) {
    const rest = needle.slice(s + 3);
    const end = authorityEnd(rest);
    const u = USERINFO_AT.exec(rest);
    const at = Math.max((end === -1 ? rest : rest.slice(0, end)).lastIndexOf('@'), u ? u[0].length - 1 : -1);
    if (at !== -1) return clip(rest.slice(at + 1)) || needle.slice(0, 1);
  }
  return clip(needle);
}

function onLine(lines, line, text, needle) {
  if (text.length <= LONG_LINE) return text.includes(needle);
  let byLine = CURSOR.get(lines);
  if (!byLine) { byLine = new Map(); CURSOR.set(lines, byLine); }
  const c = byLine.get(line) || { at: 0, misses: 0 };
  byLine.set(line, c);
  if (c.misses >= LONG_MISSES) return false;
  let at = text.indexOf(needle, c.at);
  if (at === -1) { c.misses += 1; if (c.at > 0) at = text.indexOf(needle); }
  if (at === -1) return false;
  c.at = at;
  return true;
}

export function evidence(lines, line, needle, alt) {
  const text = lines[line - 1] ?? '';
  for (const n of [needle, alt]) if (typeof n === 'string' && n && onLine(lines, line, text, n)) return { line, match: clipNeedle(n) };
  return { line, match: clipWhole(text.trim()) };
}

export function fact({ kind, dir, key, rel, lines, line, needle, alt, detail, target, label, confidence }) {
  const ev = evidence(lines, line, needle, alt);
  const f = { kind, dir, key, file: rel, line: ev.line, match: ev.match };
  if (detail) f.detail = clip(detail, LIMITS.DETAIL_MAX);
  if (label) f.label = clip(label, LIMITS.LABEL_MAX);
  if (target) f.target = String(target);
  if (confidence) f.confidence = confidence;
  return f;
}

export function onePerKey(facts) {
  const seen = new Set();
  return (Array.isArray(facts) ? facts : []).filter((f) => {
    const host = typeof f.target === 'string' ? f.target.replace(/:\d{1,5}$/, '').toLowerCase() : '';
    const k = JSON.stringify([f.file, f.dir, f.key, host]);
    return !seen.has(k) && seen.add(k);
  });
}

const UNRESOLVED_MAX = 50;
export function cleanUnresolved(st, rel, list) {
  const out = [];
  if (!Array.isArray(list) || !list.length) return out;
  const s = st && typeof st === 'object' ? st : {};
  s.unresolvedSeen ??= new Set();
  for (const u of list) {
    const file = rel ?? u?.file;
    if (typeof file !== 'string' || isTestPath(file)) continue;
    const raw = String(u.raw ?? '').trim();
    const k = `${file}\u0000${raw}`;
    if (!raw || s.unresolvedSeen.has(k)) continue;
    s.unresolvedSeen.add(k);
    s.unresolvedCount = (s.unresolvedCount || 0) + 1;
    if (s.unresolvedCount > UNRESOLVED_MAX) break;
    out.push({ ...u, raw });
  }
  return out;
}

const JS_FAMILY_RE = /\.(?:js|mjs|cjs|jsx|ts|tsx)$/i;
export function isMinified(rel, text) {
  if (!JS_FAMILY_RE.test(rel)) return false;
  const head = String(text ?? '').slice(0, 4096);
  let start = 0;
  for (;;) {
    const nl = head.indexOf('\n', start);
    if ((nl === -1 ? head.length : nl) - start > 1000) return true;
    if (nl === -1) return false;
    start = nl + 1;
  }
}

export function blankComments(text, { slash = true, hash = false, quotes = '"\'`' } = {}) {
  const t = String(text ?? '');
  let out = '';
  let i = 0;
  const n = t.length;
  const spaces = (s) => s.replace(/[^\r\n]/g, ' ');
  while (i < n) {
    const c = t[i];
    if (quotes.includes(c)) {
      let j = i + 1;
      while (j < n && t[j] !== c) { if (t[j] === '\\') j += 1; else if (t[j] === '\n' && c !== '`') break; j += 1; }
      out += t.slice(i, j + 1); i = j + 1; continue;
    }
    if (c === '\\') { out += t.slice(i, i + 2); i += 2; continue; }
    if (slash && c === '/' && t[i + 1] === '/') { const j = t.indexOf('\n', i); const e = j === -1 ? n : j; out += spaces(t.slice(i, e)); i = e; continue; }
    if (slash && c === '/' && t[i + 1] === '*') { const j = t.indexOf('*/', i + 2); const e = j === -1 ? n : j + 2; out += spaces(t.slice(i, e)); i = e; continue; }
    if (hash && c === '#') { const j = t.indexOf('\n', i); const e = j === -1 ? n : j; out += spaces(t.slice(i, e)); i = e; continue; }
    out += c; i += 1;
  }
  return out;
}

const FOLD = process.platform === 'win32' || process.platform === 'darwin';
export const samePathOrInside = (outer, inner) => pathInside(outer, inner, { fold: FOLD });

export function memberForPath(ctx, rel, ref) {
  if (typeof ref !== 'string' || !ref.trim()) return null;
  const parts = rel.split('/').slice(0, -1);
  const target = resolve(ctx.member.projectDir, ...parts, ref.trim().replace(/\\/g, '/'));
  let best = null;
  for (const m of ctx.members || []) {
    if (!m?.projectDir || !samePathOrInside(m.projectDir, target)) continue;
    if (!best || resolve(m.projectDir).length > resolve(best.projectDir).length) best = m;
  }
  return best;
}

export function imageRepo(image) {
  if (typeof image !== 'string') return null;
  let v = image.trim();
  const at = v.indexOf('@');
  if (at !== -1) v = v.slice(0, at);
  const slash = v.lastIndexOf('/');
  const colon = v.lastIndexOf(':');
  if (colon > slash) v = v.slice(0, colon);
  const base = v.slice(slash + 1).toLowerCase();
  return /^[a-z0-9][a-z0-9._-]*$/.test(base) ? base : null;
}

export function isLibraryImage(image) {
  if (typeof image !== 'string' || !image.trim()) return false;
  const repo = image.trim().split('@')[0].replace(/^(?:(?:index\.)?docker\.io\/)?library\//i, '');
  return /^[a-z0-9]+(?:[._-]+[a-z0-9]+)*(?::[\w][\w.-]{0,127})?$/.test(repo);
}

export function memberForImage(ctx, image) {
  const repo = imageRepo(image);
  if (!repo) return null;
  for (const m of ctx.members || []) {
    const names = [m.key, m.name, m.dir && basename(m.dir), m.projectDir && basename(m.projectDir)];
    if (names.some((x) => typeof x === 'string' && x.toLowerCase() === repo)) return m;
  }
  return null;
}
