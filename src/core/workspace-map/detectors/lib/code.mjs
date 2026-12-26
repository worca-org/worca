import { blankComments, onePerKey, cleanUnresolved, isMinified, authorityEnd, notPort } from './text.mjs';
import { envStems, hostName } from '../../../../shared/workspace-map/keys.mjs';

export const CODE_RE = /\.(js|jsx|mjs|cjs|ts|tsx|vue|svelte|py|java|kt|kts|scala|groovy|go|cs|rb|php|rs)$/i;
const LANG = { js: 'js', jsx: 'js', mjs: 'js', cjs: 'js', ts: 'js', tsx: 'js', vue: 'js', svelte: 'js', py: 'py',
  java: 'java', groovy: 'java', scala: 'java', kt: 'kotlin', kts: 'kotlin', go: 'go', cs: 'cs', rb: 'rb', php: 'php', rs: 'rust' };
export const isGenerated = (rel) => /\.min\.(?:js|mjs|cjs)$|[.-]bundle\.(?:js|mjs)$|\.chunk\.(?:js|mjs)$|(^|\/)(?:static\/js|public\/vendor|assets\/vendor)\//i.test(rel);
export const isSource = (rel) => CODE_RE.test(rel) && !isGenerated(rel);
export const langOf = (rel) => LANG[(/\.([A-Za-z]+)$/.exec(rel)?.[1] || '').toLowerCase()] || null;
export { isMinified };
export const firstPerKey = onePerKey;
export const fileUnresolved = cleanUnresolved;

const STRIP_MEMO = { text: null, lang: null, code: null };
export function stripComments(text, lang) {
  if (STRIP_MEMO.text === text && STRIP_MEMO.lang === lang) return STRIP_MEMO.code;
  const code = stripRaw(text, lang);
  STRIP_MEMO.text = text; STRIP_MEMO.lang = lang; STRIP_MEMO.code = code;
  return code;
}
function stripRaw(text, lang) {
  if (lang === 'py' || lang === 'rb') return blankComments(text, { slash: false, hash: true, quotes: '"\'' });
  if (lang === 'php') return blankComments(text, { slash: true, hash: true, quotes: '"\'' });
  return blankComments(text, { slash: true, quotes: lang === 'js' || lang === 'go' ? '"\'`' : '"\'' });
}

export function literals(code, lang) {
  const out = [];
  const t = String(code ?? '');
  const n = t.length;
  const triple = lang === 'py' || lang === 'java' || lang === 'kotlin' || lang === 'cs';
  const multiBacktick = lang === 'js' || lang === 'go';
  let i = 0;
  while (i < n) {
    const c = t[i];
    if (c !== '"' && c !== "'" && c !== '`') { i += 1; continue; }
    let p = i;
    while (p > 0 && /[rRbBuUfF$@]/.test(t[p - 1]) && i - p < 3) p -= 1;
    const prefix = t.slice(p, i);
    if (triple && t.startsWith(c.repeat(3), i) && c !== '`') {
      const end = t.indexOf(c.repeat(3), i + 3);
      const e = end === -1 ? n : end;
      out.push({ value: t.slice(i + 3, e), start: i + 3, end: e, quote: c.repeat(3), prefix });
      i = e + 3;
      continue;
    }
    if (c === '`' && !multiBacktick) { i += 1; continue; }
    const verbatim = lang === 'cs' && prefix.includes('@');
    let j = i + 1;
    while (j < n && t[j] !== c) {
      if (t[j] === '\\' && !verbatim && lang !== 'go' || (t[j] === '\\' && lang === 'go' && c !== '`')) { j += 2; continue; }
      if (t[j] === '\n' && c !== '`' && !verbatim) break;
      j += 1;
    }
    if (j >= n || t[j] !== c) { i = j + 1; continue; }
    out.push({ value: t.slice(i + 1, j), start: i + 1, end: j, quote: c, prefix });
    i = j + 1;
  }
  return out;
}

export function readLiteral(code, q, lang, prefix = '') {
  const c = code[q];
  if (c !== '"' && c !== "'" && c !== '`') return null;
  const triple = (lang === 'py' || lang === 'java' || lang === 'kotlin' || lang === 'cs') && c !== '`' && code.startsWith(c.repeat(3), q);
  if (triple) {
    const end = code.indexOf(c.repeat(3), q + 3);
    return end === -1 || end - q > 4000 ? null : { value: code.slice(q + 3, end), start: q + 3, end };
  }
  const verbatim = lang === 'cs' && prefix.includes('@');
  const raw = lang === 'go' && c === '`';
  const multi = c === '`' || verbatim;
  let j = q + 1;
  while (j < code.length && j - q <= 4000) {
    const ch = code[j];
    if (ch === c) return { value: code.slice(q + 1, j), start: q + 1, end: j };
    if (ch === '\\' && !verbatim && !raw) { j += 2; continue; }
    if (ch === '\n' && !multi) return null;
    j += 1;
  }
  return null;
}

const BEFORE_REGEX = '(,=:[!&|?{;+';
const opensRegex = (text, last) => last < 0 || BEFORE_REGEX.includes(text[last]) || (text[last] === '>' && text[last - 1] === '=')
  || (text[last] === 'n' && /(?:^|[^\w$.])return$/.test(text.slice(Math.max(0, last - 6), last + 1)));
function pastClose(text, j, close, { lines, verbatim }) {
  let set = false;
  for (let i = j; i < text.length; i += 1) {
    const c = text[i];
    if (verbatim ? c === '"' && text[i + 1] === '"' : c === '\\') i += 1;
    else if (c === '\n' && !lines) return -1;
    else if (close === '/' && (c === '[' || c === ']')) set = c === '[';
    else if (!set && text.startsWith(close, i)) return i + close.length;
  }
  return -1;
}

export function spanToClose(code, from, { max, stopAtComma = false }) {
  const text = code.slice(from, from + max);
  let depth = 0;
  let last = -1;
  let far = true;
  for (let j = 0; j < text.length; j += 1) {
    const c = text[j];
    if (c === '"' || c === "'" || c === '`' || (c === '/' && far && opensRegex(text, last))) {
      const verbatim = c === '"' && (text[j - 1] === '@' || (text[j - 1] === '$' && text[j - 2] === '@'));
      const triple = far && !verbatim && (c === '"' || c === "'") && text.startsWith(c.repeat(3), j);
      const close = triple ? c.repeat(3) : c;
      const lines = triple || (far && (c === '`' || verbatim));
      let past = pastClose(text, j + close.length, close, { lines, verbatim });
      if (past === -1) {
        if (lines || c === '/') far = false;
        past = c === '/' ? j + 1 : text.indexOf('\n', j);
        if (past === -1) break;
      }
      j = past - 1;
    } else if (c === '(' || c === '[' || c === '{') depth += 1;
    else if (c === ')' || c === ']' || c === '}') { if (depth === 0) return from + j; depth -= 1; } else if (stopAtComma && c === ',' && depth === 0) return from + j;
    if (c.trim()) last = j;
  }
  return from + text.length;
}

export function argAt(code, pos, lang) {
  let i = pos;
  while (i < code.length && i - pos < 200 && /\s/.test(code[i])) i += 1;
  let k = i;
  while (k < code.length && k - i < 2 && /[rRbBuUfF$@]/.test(code[k])) k += 1;
  const q = code[k];
  if (q === '"' || q === "'" || q === '`') {
    const prefix = code.slice(i, k);
    const l = readLiteral(code, k, lang, prefix);
    if (!l) return null;
    if (!(lang === 'php' ? /^\s*[+.]/ : /^\s*\+/).test(code.slice(l.end + 1, l.end + 40))) return { kind: 'literal', value: l.value, start: l.start, template: q === '`' || /[fF$]/.test(prefix) };
  }
  const text = code.slice(i, spanToClose(code, i, { max: 400, stopAtComma: true })).trim();
  return text ? { kind: 'expr', text, start: i } : null;
}

export function stringsIn(s) {
  return [...String(s ?? '').matchAll(/"([^"\n]{0,300})"|'([^'\n]{0,300})'|`([^`\n]{0,300})`/g)].map((m) => m[1] ?? m[2] ?? m[3]);
}

const ENV_RES = [
  /process\.env\.([A-Za-z_]\w*)/, /process\.env\[\s*['"]([^'"]+)['"]\s*\]/, /import\.meta\.env\.([A-Za-z_]\w*)/,
  /os\.environ(?:\.get)?\s*[[(]\s*['"]([^'"]+)['"]/, /os\.getenv\(\s*['"]([^'"]+)['"]/, /os\.Getenv\(\s*"([^"]+)"/,
  /System\.getenv\(\s*"([^"]+)"/, /Environment\.GetEnvironmentVariable\(\s*"([^"]+)"/, /ENV(?:\.fetch\(|\[)\s*['"]([^'"]+)['"]/,
  /\b_?[cC]onfig(?:uration)?\s*\[\s*"([^"]+)"\s*\]/, /getenv\(\s*['"]([^'"]+)['"]/, /settings\.([A-Z][A-Z0-9_]+)/,
  /\bconfigService\.get(?:<[^>]{0,40}>)?\(\s*['"]([^'"]+)['"]/,
];
export function envKeyOf(expr) {
  for (const re of ENV_RES) { const m = re.exec(expr); if (m) return m[1]; }
  return null;
}

export const authOf = (u) => {
  const a = u.replace(/^https?:\/\//, '');
  const end = authorityEnd(a);
  const host = (end === -1 ? a : a.slice(0, end)).replace(/^.*@/, '');
  const at = a.lastIndexOf('@');
  if (end === -1 || at < end || !notPort(host)) return { host, query: end !== -1 };
  const r = a.slice(at + 1);
  const q = r.search(/[?#]/);
  return { host: q === -1 ? r : r.slice(0, q), query: q !== -1 };
};
const hostOf = (u) => authOf(u).host;
export function bindingOf(bindings, name) {
  const n = String(name ?? '');
  if (!n.includes('.')) return bindings.get(n);
  return bindings.get(n) || (bindings.members ?? bindings).get(n.split('.').pop());
}
const ambiguousIn = (bindings, name) => (name.includes('.')
  ? !!(bindings.membersAmbiguous ?? bindings.ambiguous)?.has(name.split('.').pop())
  : !!bindings.ambiguous?.has(name));
const PLACEHOLDER_HOST = /[{$%]/;
export const INTERNAL_HOST_SUFFIXES = Object.freeze(['.internal', '.local', '.localhost', '.lan', '.svc', '.cluster.local', '.consul', '.docker', '.home.arpa']);
export const hostShapedName = (e) => e.includes('.') && !/[A-Z_]/.test(e) && !envStems(e).length && !!hostName(e)
  && !INTERNAL_HOST_SUFFIXES.some((s) => e.endsWith(s));

export function concatBase(expr, bindings) {
  const e = String(expr ?? '');
  const plus = e.lastIndexOf('+');
  if (plus <= 0) return null;
  const tail = /^\s*[fr]?(["'`])(\/[^"'`\s?#$]{0,200})\1\s*$/.exec(e.slice(plus + 1));
  const head = e.slice(0, plus).trim();
  if (!tail || !head || head.includes('+')) return null;
  const lit0 = /^[fr$@]?(["'`])(https?:\/\/[^"'`\s/]+)([^"'`\s?#]*)\1$/.exec(head);
  const lit = lit0 && !PLACEHOLDER_HOST.test(lit0[2]) ? lit0 : null;
  if (!lit && ambiguousIn(bindings, head)) return { ambiguous: true };
  const inner = lit ? null : bindingOf(bindings, head);
  const named = /^[A-Za-z_$][\w$.]{0,120}$/.test(head) ? head : null;
  const env = lit || inner ? null : envKeyOf(head);
  const origin = !lit && !inner && !!(env || named) && hostShapedName(env || named);
  const target = lit ? hostOf(lit[2]) : inner ? inner.target : origin ? null : env || named;
  if (!target && !inner) return lit0 || origin ? { target: null, confidence: 'heuristic', prefix: joinPath(lit0 ? lit0[3] : '', tail[2]).replace(/^\/$/, ''), ...(origin ? { absolute: true } : {}), ...(lit0 ? { tplHost: true } : {}) } : null;
  return { target, confidence: lit ? 'exact' : 'heuristic', prefix: joinPath(lit ? lit[3] : inner?.prefix || '', tail[2]).replace(/^\/$/, ''), ...(inner?.absolute ? { absolute: true } : {}), ...(inner?.tplHost ? { tplHost: true } : {}) };
}

export function envTail(expr) {
  const s = String(expr ?? '').trim();
  if ((s.match(/\{/g) || []).length !== 1 || !/^[fr$@]?["'`](?:\$?\{|(?:[A-Za-z]+:)?\/\/[^/"'`]*\{)/.test(s)) return '';
  const m = /\}[^"'`/\s{}]{0,40}(\/[^"'`\s?#${}]{0,200})["'`]$/.exec(s);
  return m ? m[1].replace(/\/+$/, '') : '';
}

const PARAMS_RE = /(?<!['"`])\b(?:function\b[^(\n]{0,80}|constructor[ \t]{0,8}|def[ \t]{1,8}\w{1,80}[ \t]{0,8}|func\b(?:[ \t]{0,8}\([^()]{0,100}\))?[ \t]{0,8}(?:\w{1,80}[ \t]{0,8})?)\(([^()]{0,300})\)|\(([^()]{0,300})\)(?:[ \t]{0,8}:[^=;(){}\n]{1,100})?[ \t]{0,8}=>|(?:[(,=:]|(?<![\w\]>])\?|\breturn\b)[ \t]{0,8}(?:async[ \t]{1,8})?([A-Za-z_$][\w$]{0,60})[ \t]{0,8}=>/g;
function paramNames(code) {
  const names = new Set();
  names.defaults = new Set();
  for (const m of code.matchAll(PARAMS_RE)) {
    let at = m[1] != null ? m.index + m[0].length - 1 - m[1].length : m[2] != null ? m.index + 1 : -1;
    for (const piece of (m[1] ?? m[2] ?? m[3] ?? '').split(',')) {
      const n = /^([\s{[]*)([A-Za-z_$][\w$]{0,60})/.exec(piece);
      if (n) { names.add(n[2]); if (at !== -1 && piece.includes('=')) names.defaults.add(at + n[1].length); }
      if (at !== -1) at += piece.length + 1;
    }
  }
  return names;
}

export function baseBindings(code) {
  const map = new Map();
  const clash = new Set();
  map.ambiguous = clash;
  const members = new Map();
  const membersClash = new Set();
  map.members = members;
  map.membersAmbiguous = membersClash;
  const put1 = (m, c, name, v) => {
    if (c.has(name)) return;
    const prev = m.get(name);
    if (!prev || (prev.target === v.target && prev.confidence === v.confidence && (prev.prefix || '') === (v.prefix || '') && !!prev.absolute === !!v.absolute)) { m.set(name, v); return; }
    if ((prev.prefix || '') === (v.prefix || '')) { m.set(name, { target: name, confidence: 'heuristic', ...(v.prefix ? { prefix: v.prefix } : {}) }); return; }
    m.delete(name); c.add(name);
  };
  const drop = (name, local = false) => { map.delete(name); clash.add(name); if (!local) { members.delete(name); membersClash.add(name); } };
  // Why: Each name built on the last one keeps its whole prefix: with no limit, one file fills a gigabyte.
  const tooLong = (v) => (v.prefix || '').length > 500;
  const params = paramNames(code);
  let dflt = false;
  const ownMembers = new Set();
  let own = true;
  const put = (name, v, local = false) => {
    if (tooLong(v)) { drop(name, local); return; }
    if (params.has(name) && !dflt) { map.delete(name); clash.add(name); } else put1(map, clash, name, v);
    if (!local) { put1(members, membersClash, name, v); if (own) ownMembers.add(name); }
  };
  const replace = (name, v, local) => { if (tooLong(v)) { drop(name, local); return; } if (!clash.has(name)) map.set(name, v); if (!local && !membersClash.has(name)) members.set(name, v); };
  for (const m of code.matchAll(/@Value\(\s*"\\?\$\{([^}:"]{1,200})(?::[^}"]{0,200})?\}"\s*\)\s*(?:(?:private|protected|public|final|lateinit|var|val)\s+){0,3}(?:[\w<>?]{1,60}\s+)?([A-Za-z_]\w{0,60})/g)) {
    put(m[2], hostShapedName(m[1]) ? { target: null, confidence: 'heuristic', absolute: true } : { target: m[1], confidence: 'heuristic' });
  }
  const ASSIGN_RE = /\b([A-Za-z_$][\w$]{0,60})(?:\s*:[ \t]{0,4}[\w<>?,.[\]|]{1,40}(?:[ \t]{1,4}[\w<>?,.[\]|]{1,40}){0,4})?\s*:?=(?!=)\s*([^;\n]{1,300})/g;
  for (const m of code.matchAll(ASSIGN_RE)) {
    const name = m[1];
    dflt = params.defaults.has(m.index);
    own = !dflt && m.index > 0 && code[m.index - 1] !== '\n';
    const before = code.slice(Math.max(0, m.index - 12), m.index);
    let rhs = m[2];
    if (rhs[0] === '>') {
      if (!/\b(?:string|String|Uri)\??[ \t]+$/.test(before)) continue;
      rhs = rhs.slice(1);
    }
    const local = /\b(?:const|let|var)[ \t]+$/.test(before);
    const tpl = /^\s*(?:`\$\{|[fF]["']\{)\s*([^}\s]{1,120})\s*\}(\/[^"'`\s?#$]*)["'`]/.exec(rhs);
    if (tpl) {
      const x = tpl[1];
      if (ambiguousIn(map, x)) { drop(name, local); continue; }
      const inner = bindingOf(map, x);
      const env = inner ? null : envKeyOf(x);
      const origin = !inner && hostShapedName(env || x);
      const v = { target: inner ? inner.target : origin ? null : env || x, confidence: 'heuristic', prefix: joinPath(inner?.prefix || '', tpl[2]).replace(/^\/$/, ''), ...(origin || inner?.absolute ? { absolute: true } : {}), ...(inner?.tplHost ? { tplHost: true } : {}) };
      if (x === name) replace(name, v, local); else put(name, v, local);
      continue;
    }
    const cat = concatBase(rhs, map);
    if (cat?.ambiguous) { drop(name, local); continue; }
    if (cat) { if (rhs.slice(0, rhs.lastIndexOf('+')).trim() === name) replace(name, cat, local); else put(name, cat, local); continue; }
    const url0 = /^\s*(?:new\s+Uri\(\s*)?[fr$@]?["'`](https?:\/\/[^"'`\s/]+)([^"'`\s?#]*)/.exec(rhs);
    const url = url0 && authOf(url0[1]).query ? [url0[0], url0[1], ''] : url0;
    const templatedHost = !!url && PLACEHOLDER_HOST.test(url[1].slice(url[1].indexOf('//') + 2));
    const env = envKeyOf(rhs);
    const open = url ? rhs.search(/["'`]/) : -1;
    const inLit = open === -1 ? '' : rhs.slice(open, rhs.indexOf(rhs[open], open + 1) + 1 || rhs.length);
    if (url && !templatedHost && (!env || envKeyOf(inLit))) { put(name, { target: hostOf(url[1]), confidence: 'exact', prefix: url[2].replace(/\/+$/, '') }, local); continue; }
    if (env) { const prefix = envTail(rhs); put(name, { target: hostShapedName(env) ? null : env, confidence: 'heuristic', ...(prefix ? { prefix } : {}), ...(hostShapedName(env) ? { absolute: true } : {}) }, local); continue; }
    if (templatedHost) { put(name, { target: null, confidence: 'heuristic', prefix: url[2].replace(/\/+$/, ''), tplHost: true }, local); continue; }
    const relPath = /^\s*[fr]?(["'`])(\/[^"'`\s?#$\\{}]{0,200})\1\s*$/.exec(rhs);
    if (relPath) { put(name, { target: null, confidence: 'exact', prefix: relPath[2].replace(/\/+$/, '') }, local); continue; }
    const alias = /^\s*([A-Za-z_$][\w$]{0,60})\s*$/.exec(rhs);
    if (alias && params.has(alias[1]) && !map.has(alias[1])) { if (!local && !ownMembers.has(name)) members.delete(name); continue; }
    own = false;
    if (alias && map.has(alias[1])) put(name, map.get(alias[1]), local);
  }
  return map;
}

const DOLLAR_VARS = new Set(['kotlin', 'java', 'php']);
function tplPath(p, lang) {
  const s = p.replace(/([^/])\$\{[^}]{0,200}\}$/, '$1').replace(/#\{([^}]{0,120})\}/g, '{$1}');
  return DOLLAR_VARS.has(lang) ? s.replace(/\{\$([A-Za-z_]\w{0,60})[^}]{0,120}\}/g, '{$1}').replace(/\$([A-Za-z_]\w{0,60})/g, '{$1}') : s;
}

export function urlOf(arg, bindings = new Map(), lang = null) {
  if (!arg) return null;
  const r = urlOfRaw(arg, bindings, lang);
  return r && r.path ? { ...r, path: tplPath(r.path, lang) } : r;
}

function concatPieces(e, lang) {
  if (lang !== 'php') return e.split(/\s*\+\s*/);
  const out = [];
  let q = null;
  let from = 0;
  for (let i = 0; i < e.length; i += 1) {
    const c = e[i];
    if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") { q = c; } else if (c === '.' || c === '+') { out.push(e.slice(from, i).trim()); from = i + 1; }
  }
  out.push(e.slice(from).trim());
  return out;
}
const rubyVars = (s) => s.replace(/#\{([^}]{0,120})\}/g, '{$1}');

function urlOfRaw(arg, bindings, lang = null) {
  const fromBase = (base, rest, needle, root = false) => {
    if (ambiguousIn(bindings, base)) return { dynamic: true, raw: needle };
    const b = bindingOf(bindings, base);
    const env = envKeyOf(base);
    const origin = !b && hostShapedName(env || base);
    const target = b ? b.target : origin ? null : env || base;
    const path = rest.startsWith('/') ? (b?.prefix && !root ? joinPath(b.prefix, rest) : rest) : null;
    if (!path) return { dynamic: true, raw: needle };
    return { path, target, confidence: b?.confidence === 'exact' ? 'exact' : 'heuristic', needle, ...(origin || b?.absolute ? { absolute: true } : {}), ...(b?.tplHost ? { tplHost: true } : {}) };
  };
  if (arg.kind === 'literal') {
    const v = arg.value.trim();
    const abs0 = /^(https?):\/\/(\S+)$/.exec(v);
    // Why: A URL password may hold a raw '/', '?' or '#': cut at the first one, its head is stored as the target host.
    let cut = abs0 ? authorityEnd(abs0[2]) : -1;
    if (cut > 0 && notPort(abs0[2].slice(0, cut).replace(/^.*@/, ''))) {
      const r = abs0[2];
      const at1 = r.indexOf('@', cut);
      const slash = at1 === -1 ? -1 : r.indexOf('/', at1);
      const at = at1 === -1 ? -1 : r.lastIndexOf('@', slash === -1 ? r.length : slash);
      if (at !== -1 && !r.slice(cut, at1).includes('/')) { const q = r.slice(at + 1).search(/[/?#]/); cut = q === -1 ? -1 : at + 1 + q; }
    }
    const abs = abs0 && cut !== 0 ? [abs0[0], abs0[1], cut === -1 ? abs0[2] : abs0[2].slice(0, cut), cut === -1 ? '' : abs0[2].slice(cut)] : null;
    if (abs) {
      const host = abs[2].replace(/^.*@/, '');
      const path = rubyVars(abs[3]).replace(/[?#].*$/, '');
      if (/[{$%]/.test(host)) return path && path !== '/' ? { path, target: null, confidence: 'exact', needle: v.slice(0, 200), tplHost: true } : { dynamic: true, raw: v };
      return { path: path || '/', target: host, confidence: 'exact', needle: v.slice(0, 200) };
    }
    if (v.startsWith('/')) return { path: rubyVars(v).replace(/[?#].*$/, ''), target: null, confidence: 'exact', needle: v.slice(0, 200) };
    const tpl = /^\$\{\s*([^}]{1,120}?)\s*\}(.*)$/.exec(v) || /^#\{\s*([^}]{1,120}?)\s*\}(.*)$/.exec(v)
      || /^\$([A-Za-z_]\w{0,60})(\/.*)$/.exec(v) || (arg.template ? /^\{\s*([^}]{1,120}?)\s*\}(.*)$/.exec(v) : null);
    if (tpl) return fromBase(tpl[1], tpl[2], v.slice(0, 200));
    return null;
  }
  const e = arg.text;
  const pieces = concatPieces(e, lang);
  if (pieces.length > 1 && pieces.length <= 12) {
    const lit = (p) => /^[fr]?(["'`])([^"'`]*)\1$/.exec(p);
    const head = lit(pieces[0]) ? null : pieces[0];
    const path = pieces.slice(head ? 1 : 0).map((p) => (lit(p) ? lit(p)[2] : '{}')).join('').replace(/(\{\})+/g, '{}');
    if (!head && /^https?:\/\//i.test(path)) {
      const u = urlOfRaw({ kind: 'literal', value: path }, bindings);
      return u && !u.dynamic ? { ...u, needle: e.slice(0, 200) } : { dynamic: true, raw: e.slice(0, 200) };
    }
    if (path.startsWith('/')) return head ? fromBase(head, path, e.slice(0, 200)) : { path, target: null, confidence: 'exact', needle: e.slice(0, 200) };
  }
  const concat = /^([A-Za-z_$][\w$.]*(?:\(\s*['"][^'"]*['"]\s*\))?(?:\s*\[\s*['"][^'"]+['"]\s*\])?)\s*\+\s*[fr]?(["'`])(\/[^"'`]*)\2/.exec(e);
  if (concat) return fromBase(concat[1], concat[3], e.slice(0, 200));
  const printf = /^(?:String\.format|fmt\.Sprintf|string\.Format)\(\s*"(%s|\{0\})(\/[^"]*)"\s*,\s*([A-Za-z_][\w.]*(?:\(\s*"[^"]*"\s*\))?)/.exec(e);
  if (printf) return fromBase(printf[3], printf[2], e.slice(0, 200));
  const join = /^(?:urljoin|new\s+URL)\(\s*(?:([A-Za-z_][\w.]*)\s*,\s*["'](\/[^"']*)["']|["'](\/[^"']*)["']\s*,\s*([A-Za-z_][\w.]*))/.exec(e);
  if (join) return fromBase(join[1] || join[4], join[2] || join[3], e.slice(0, 200), true);
  if (/^[A-Za-z_$][\w$.]*(\(.*\))?$/.test(e) || /[+`]/.test(e)) return { dynamic: true, raw: e.slice(0, 200) };
  return null;
}

export function scopeSweeper(scopes) {
  const sorted = [...scopes].sort((a, b) => a.open - b.open);
  const stack = [];
  let next = 0;
  return (pos) => {
    while (next < sorted.length && sorted[next].open < pos) {
      const s = sorted[next];
      next += 1;
      while (stack.length && stack[stack.length - 1].close < s.open) stack.pop();
      if (stack.length < 32) stack.push(s);
    }
    while (stack.length && stack[stack.length - 1].close < pos) stack.pop();
    return stack.map((s) => s.path);
  };
}

export function braceScopes(code, lang) {
  const t = String(code ?? '');
  const lits = literals(t, lang);
  let blanked = '';
  let last = 0;
  for (const l of lits) { blanked += t.slice(last, l.start) + ' '.repeat(Math.max(0, l.end - l.start)); last = l.end; }
  blanked += t.slice(last);
  const map = new Map();
  const stack = [];
  for (let i = 0; i < blanked.length; i += 1) {
    if (blanked[i] === '{') stack.push(i);
    else if (blanked[i] === '}' && stack.length) map.set(stack.pop(), i);
  }
  return map;
}

const ROUTER_RECV = /^(app|router|server|fastify|hono|koa|api|route|routes|r|e|g|mux|v\d|\w*Router|\w*Routes|\w*App|\w*Api|\w*Group|group)$/;
const CLIENT_RECV = /^(http|https|axios|client|httpClient|request|superagent|got|ky|fetch|session|requests|httpx|resty|restTemplate|webClient)$/i;
const AMBIGUOUS_RECV = /^(api|\w*Api)$/;
const HANDLER_STRICT = /^\s*,\s*(?:async\b|function\b|\([^)]{0,80}\)\s*=>|[A-Za-z_$][\w$]*\s*=>|\[)/;
const HANDLER_LOOSE = /^\s*,\s*(?:async\b|function\b|\(|\[|\{|[A-Za-z_$][\w$.]*\s*[,)]|[A-Za-z_$][\w$.]*\s*\()/;
const SERVER_FILE_RE = /\b(?:from\s+|require\(\s*)['"](?:express|koa|@koa\/router|koa-router|fastify|hono|@hono\/[\w-]+|restify|polka)['"]|\bexpress\.Router\s*\(|\bnew\s+(?:Hono|Koa|Router)\s*\(/;
export const isServerFile = (code) => SERVER_FILE_RE.test(code);
const CLIENT_INSTANCE_RE = /(?<!\bcase[ \t]{1,4}(?:[\w$]{1,60}\.){0,4})\b(?!default\b)([A-Za-z_$][\w$]{0,40})(?:[ \t]{0,4}:[ \t]{0,4}[\w$.[\]|]{1,80})?\s*=\s*(?:axios|ky|got)\.(?:create|extend)\s*\(/g;
export const clientInstances = (code) => new Set([...String(code ?? '').matchAll(CLIENT_INSTANCE_RE)].map((m) => m[1]));
const ROUTER_TYPES = String.raw`(?:express\.)?(?:Router|IRouter|Express)|express\.Application|FastifyInstance|Hono|OpenAPIHono`;
const ROUTER_INSTANCE_RE = new RegExp(String.raw`\b([A-Za-z_$][\w$]{0,40})\s*=\s*(?:new\s+)?(?:express\.Router|Router|KoaRouter|Hono|OpenAPIHono|Koa|Fastify|fastify|express)(?:<[^<>()\n]{0,200}>)?\s*\(|\b([A-Za-z_$][\w$]{0,40})\s*:\s*(?:${ROUTER_TYPES})\b|\bFastifyPlugin(?:Async|Callback)?(?:<[^<>()\n]{0,200}>)?\s*=\s*(?:async\s+)?\(\s*([A-Za-z_$][\w$]{0,40})`, 'g');
const OTHER_TYPE_RE = new RegExp(String.raw`(?:[(,]|\b(?:const|let|var|private|public|protected|readonly))[ \t\n]{0,20}([A-Za-z_$][\w$]{0,40})\s*:\s*(?!(?:${ROUTER_TYPES})\b)I?[A-Z][a-z][\w$]{0,60}(?![\w$.(])`, 'g');
export function routerInstances(code) {
  const s = String(code ?? '');
  const names = new Set([...s.matchAll(ROUTER_INSTANCE_RE)].map((m) => m[1] ?? m[2] ?? m[3]));
  if (names.size) for (const m of s.matchAll(OTHER_TYPE_RE)) names.delete(m[1]);
  return names;
}
export function isRouteCall(recv, after, serverFile, clients = null, typed = false, routers = null) {
  if (!ROUTER_RECV.test(recv ?? '') || CLIENT_RECV.test(recv ?? '')) return false;
  const loose = !(clients && clients.has(recv)) && (!!routers?.has(recv) || (serverFile && !typed) || !AMBIGUOUS_RECV.test(recv));
  return (loose ? HANDLER_LOOSE : HANDLER_STRICT).test(after);
}

export function joinPath(...parts) {
  const segs = parts.filter((p) => typeof p === 'string' && p.length).map((p) => p.replace(/^\/+|\/+$/g, '')).filter(Boolean);
  return `/${segs.join('/')}`;
}
