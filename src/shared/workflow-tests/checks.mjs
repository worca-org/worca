import { quotesCheck, numbersCheck, personalCheck } from './exact-checks.mjs';
import { andList } from '../text.mjs';

export const CHECK_KINDS = Object.freeze(['words', 'sections', 'mentions', 'not-mentions', 'file', 'script', 'command', 'under', 'unchanged', 'max-files',
  'quotes', 'numbers', 'no-personal', 'links']);
export const TEXT_KINDS = Object.freeze(['words', 'sections', 'mentions', 'not-mentions', 'quotes', 'numbers', 'no-personal']);
export const SOURCE_KINDS = Object.freeze(['quotes', 'numbers']);
export const NETWORK_KINDS = Object.freeze(['links']);
export const PART4_KINDS = Object.freeze(['quotes', 'numbers', 'no-personal', 'links']);
export const SCOPE_KINDS = Object.freeze(['under', 'unchanged', 'max-files']);
export const PROJECT_KINDS = Object.freeze(['command', ...SCOPE_KINDS]);
export const CHECK_KIND_LABELS = Object.freeze({
  words: 'Length in words',
  sections: 'Has these sections',
  mentions: 'Must mention a text',
  'not-mentions': 'Must not mention a text',
  file: 'A file with this name is in the result',
  script: 'A Library script',
  command: 'The command passes',
  under: 'Changes only files under …',
  unchanged: 'Leaves these files unchanged',
  'max-files': 'Changes at most N files',
  quotes: 'Every quote is in the files',
  numbers: 'Numbers come from the files',
  'no-personal': 'No personal data',
  links: 'Links work',
});
export const PROJECT_FILE_KIND_LABEL = 'A file with this name is added or changed';
export const COMMAND_TIMEOUTS = Object.freeze([1, 5, 10, 30]);
export const COMMAND_MET_WHEN = Object.freeze(['passes', 'breaks-nothing']);
const CMD_MAX = 500;
const PATHS_MAX = 20;
export const MAX_FILES_LIMIT = 10_000;
export const EXAMPLE_FILE_MAX_BYTES = 5 * 1024 * 1024;
const VALUE_PATH_MAX = 100;
const listOf = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : []).map((x) => String(x ?? '').trim()).filter(Boolean);
function insidePath(raw) {
  const s = String(raw).replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  if (s.startsWith('/')) return null;
  const p = s.split('/').filter((seg) => seg !== '.').join('/');
  if (!p || /^[A-Za-z]:/.test(p) || p.split('/').includes('..') || p.length > TEXT_MAX) return null;
  return p;
}
export const DEFAULT_BASICS = Object.freeze({ noError: true, noHelp: true, maxCostUsd: null, maxSentBack: null });

const WORDS_MAX = 1_000_000;
const SECTIONS_MAX = 20;
const TEXT_MAX = 200;
const SCRIPT_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const CHECK_ID_RE = /^c_[a-z0-9]{1,24}$/;

export const fmtUsd = (n) => `$${(Math.round(Number(n || 0) * 100) / 100).toFixed(2)}`;

export function fmtUsdFine(n) {
  const x = Number(n || 0);
  if (!(x > 0) || x >= 0.095) return fmtUsd(x);
  return `$${x.toFixed(Math.min(8, 2 - Math.floor(Math.log10(x))))}`;
}

export function parseUsd(raw) {
  let t = String(raw ?? '').trim();
  if (t === '') return null;
  t = t.replace(/^\$\s*/, '').replace(/\s*\$$/, '');
  if (!/^[0-9.,]*[0-9][0-9.,]*$/.test(t)) return Number.NaN;
  const dots = t.split('.').length - 1;
  const commas = t.split(',').length - 1;
  const grouped = (s, sep) => new RegExp(`^[0-9]{1,3}(\\${sep}[0-9]{3})+$`).test(s);
  let whole = t;
  let frac = '';
  if (dots && commas) {
    const dec = t.lastIndexOf('.') > t.lastIndexOf(',') ? '.' : ',';
    const sep = dec === '.' ? ',' : '.';
    if ((dec === '.' ? dots : commas) !== 1) return Number.NaN;
    [whole, frac] = t.split(dec);
    if (!grouped(whole, sep)) return Number.NaN;
    whole = whole.split(sep).join('');
  } else if (dots > 1 || commas > 1) {
    const sep = dots ? '.' : ',';
    if (!grouped(t, sep)) return Number.NaN;
    whole = t.split(sep).join('');
  } else if (dots || commas) {
    [whole, frac] = t.split(dots ? '.' : ',');
    if (commas && /^[1-9][0-9]{0,2}$/.test(whole) && frac.length === 3) return Number.NaN;
  }
  if (!/^[0-9]*$/.test(whole) || !/^[0-9]*$/.test(frac) || (whole === '' && frac === '')) return Number.NaN;
  return Number(`${whole || '0'}.${frac || '0'}`);
}

export function normText(s) {
  return String(s ?? '').normalize('NFKC').replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .toLowerCase().replace(/\s+/g, ' ').trim();
}

export function wordCount(text) {
  return String(text ?? '').split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

function trimEndMarks(s) {
  let end = s.length;
  while (end > 0 && (/\s/.test(s[end - 1]) || ':.-–—'.includes(s[end - 1]))) end--;
  return s.slice(0, end);
}
const sectionKey = (s) => trimEndMarks(normText(s).replace(/^\d+[.)]\s*/, '')).trim();

const isWs = (ch) => /\s/.test(ch);
const isTerm = (ch) => ch === '\r' || ch === '\n' || ch === ' ' || ch === ' ';
const hasTerm = (s, from, to) => {
  for (let i = from; i < to; i++) if (isTerm(s[i])) return true;
  return false;
};

function atxTitle(line) {
  const n = line.length;
  let i = 0;
  while (i < 3 && i < n && isWs(line[i])) i++;
  let hashes = 0;
  while (i < n && line[i] === '#') { i++; hashes++; }
  if (hashes < 1 || hashes > 6 || i >= n || !isWs(line[i])) return null;
  const wsStart = i;
  while (i < n && isWs(line[i])) i++;
  if (i === n) {
    for (let k = n - 1; k > wsStart; k--) if (!isTerm(line[k])) return line[k];
    return null;
  }
  let end = n;
  while (end > i && isWs(line[end - 1])) end--;
  while (end > i && line[end - 1] === '#') end--;
  while (end > i && isWs(line[end - 1])) end--;
  if (end === i) end = i + 1;
  return hasTerm(line, i, end) ? null : line.slice(i, end);
}

function boldTitle(line) {
  const n = line.length;
  let i = 0;
  while (i < n && isWs(line[i])) i++;
  if (line[i] !== '*' || line[i + 1] !== '*') return null;
  const start = i + 2;
  let tail = n;
  while (tail > start && isWs(line[tail - 1])) tail--;
  if (tail > start && line[tail - 1] === ':') tail--;
  while (tail > start && isWs(line[tail - 1])) tail--;
  for (let p = Math.max(start + 1, tail - 2); p + 2 <= n; p++) {
    if (line[p] === '*' && line[p + 1] === '*') return hasTerm(line, start, p) ? null : line.slice(start, p);
  }
  return null;
}

export function headingsOf(text) {
  const out = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const t = atxTitle(line) ?? boldTitle(line);
    if (t) out.push(sectionKey(t));
  }
  return out;
}

const int = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const cleanText = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const cleanPath = (v) => (typeof v === 'string' ? v.trim() : String(v ?? '').trim()).replace(/\\/g, '/');
function fileOf(raw) {
  if (raw.file == null || String(raw.file).trim() === '') return { file: null };
  const p = cleanPath(raw.file);
  if (p.length > TEXT_MAX || p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.split('/').includes('..')) {
    return { error: 'give a file inside the project, such as CHANGELOG.md' };
  }
  return { file: p };
}

export function normaliseCheck(raw) {
  if (!raw || typeof raw !== 'object') return { check: null, error: 'a check must be an object' };
  const kind = raw.kind;
  if (!CHECK_KINDS.includes(kind)) return { check: null, error: `unknown check kind "${kind}"` };
  const id = typeof raw.id === 'string' && CHECK_ID_RE.test(raw.id) ? raw.id : null;
  const said = typeof raw.said === 'string' ? raw.said.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
  const done = (fields, file = null) => ({ check: { ...(id ? { id } : {}), kind, ...fields, ...(file ? { file } : {}), ...(said ? { said } : {}) }, error: null });
  const f = TEXT_KINDS.includes(kind) ? fileOf(raw) : { file: null };
  if (f.error) return { check: null, error: f.error };
  if (PART4_KINDS.includes(kind)) return done({}, f.file);
  if (kind === 'words') {
    const min = int(raw.min);
    const max = int(raw.max);
    for (const [k, v] of [['min', min], ['max', max]]) {
      if (v !== null && (!Number.isInteger(v) || v < 0 || v > WORDS_MAX)) return { check: null, error: `${k} must be a whole number of words` };
    }
    if (min === null && max === null) return { check: null, error: 'give a smallest or a largest number of words' };
    if (min !== null && max !== null && min > max) return { check: null, error: 'the smallest number of words is larger than the largest' };
    return done({ min, max }, f.file);
  }
  if (kind === 'sections') {
    const list = Array.isArray(raw.names) ? raw.names : typeof raw.names === 'string' ? raw.names.split(',') : [];
    const names = [...new Set(list.map(cleanText).filter(Boolean))];
    if (!names.length) return { check: null, error: 'name at least one section' };
    if (names.length > SECTIONS_MAX || names.some((n) => n.length > TEXT_MAX)) {
      return { check: null, error: `at most ${SECTIONS_MAX} sections of up to ${TEXT_MAX} characters` };
    }
    return done({ names }, f.file);
  }
  if (kind === 'mentions' || kind === 'not-mentions') {
    const text = cleanText(raw.text);
    if (!text || text.length > TEXT_MAX) return { check: null, error: `the text must be 1 to ${TEXT_MAX} characters` };
    return done({ text }, f.file);
  }
  if (kind === 'file') {
    const name = cleanText(raw.name).replace(/\\/g, '/');
    if (!name || name.length > TEXT_MAX || name.startsWith('/') || name.split('/').includes('..')) {
      return { check: null, error: 'give a file name inside the result, such as summary.md' };
    }
    return done({ name });
  }
  if (kind === 'command') {
    const cmd = typeof raw.cmd === 'string' ? raw.cmd.trim() : '';
    if (!cmd) return { check: null, error: 'write the command, such as npm test' };
    if (cmd.length > CMD_MAX || /[\r\n]/.test(cmd)) return { check: null, error: `the command must fit on one line of up to ${CMD_MAX} characters` };
    const t = raw.timeoutMin === undefined || raw.timeoutMin === null || raw.timeoutMin === '' ? 10 : Number(raw.timeoutMin);
    if (!COMMAND_TIMEOUTS.includes(t)) return { check: null, error: 'the time limit must be 1, 5, 10 or 30 minutes' };
    const mw = raw.metWhen === undefined || raw.metWhen === null || raw.metWhen === '' ? 'passes' : raw.metWhen;
    if (!COMMAND_MET_WHEN.includes(mw)) return { check: null, error: 'pick when the command is met: it passes, or it breaks nothing that passed before' };
    return done({ cmd, timeoutMin: t, ...(mw === 'breaks-nothing' ? { metWhen: mw } : {}) });
  }
  if (kind === 'under') {
    const dirs = [];
    for (const raw1 of listOf(raw.dirs)) {
      const p = insidePath(raw1);
      if (!p || /[*?[\]]/.test(p)) return { check: null, error: 'give folders inside the project, such as src/' };
      const d = `${p.replace(/\/+$/, '')}/`;
      if (d === '/') return { check: null, error: 'give folders inside the project, such as src/' };
      if (!dirs.includes(d)) dirs.push(d);
    }
    if (!dirs.length) return { check: null, error: 'name at least one folder' };
    if (dirs.length > PATHS_MAX) return { check: null, error: `at most ${PATHS_MAX} folders` };
    return done({ dirs });
  }
  if (kind === 'unchanged') {
    const patterns = [];
    for (const raw1 of listOf(raw.patterns)) {
      const p = insidePath(raw1);
      if (!p) return { check: null, error: 'give files or patterns inside the project, such as test/**' };
      if (!patterns.includes(p)) patterns.push(p);
    }
    if (!patterns.length) return { check: null, error: 'name at least one file or pattern' };
    if (patterns.length > PATHS_MAX) return { check: null, error: `at most ${PATHS_MAX} files or patterns` };
    return done({ patterns });
  }
  if (kind === 'max-files') {
    const n = typeof raw.max === 'number' ? raw.max : typeof raw.max === 'string' && /^\s*\d+\s*$/.test(raw.max) ? Number(raw.max) : Number.NaN;
    if (!Number.isInteger(n) || n < 0 || n > MAX_FILES_LIMIT) return { check: null, error: `the most files must be a whole number from 0 to ${MAX_FILES_LIMIT}` };
    return done({ max: n });
  }
  const key = typeof raw.key === 'string' ? raw.key.trim() : '';
  if (!SCRIPT_KEY_RE.test(key)) return { check: null, error: 'pick a script from the Library' };
  const params = {};
  if (raw.params && typeof raw.params === 'object' && !Array.isArray(raw.params)) {
    const entries = Object.entries(raw.params);
    if (entries.length > 20) return { check: null, error: 'at most 20 script settings' };
    for (const [k, v] of entries) {
      if (!['string', 'number', 'boolean'].includes(typeof v)) return { check: null, error: `script setting "${k}" must be text, a number or yes/no` };
      params[k] = v;
    }
  }
  return done({ key, params });
}

export function checkLabel(check, { scriptName = null } = {}) {
  const c = check || {};
  const inFile = (s) => (c.file ? `${s} in ${c.file}` : s);
  if (c.kind === 'words') {
    if (c.min !== null && c.max !== null) return inFile(`Length is ${c.min} to ${c.max} words`);
    return inFile(c.min !== null ? `Length is at least ${c.min} words` : `Length is at most ${c.max} words`);
  }
  if (c.kind === 'sections') return inFile(c.names.length === 1 ? `Has the section ${c.names[0]}` : `Has the sections ${andList(c.names)}`);
  if (c.kind === 'mentions') return inFile(`Mentions "${c.text}"`);
  if (c.kind === 'not-mentions') return inFile(`Does not mention "${c.text}"`);
  if (c.kind === 'file') return `Has a file named ${c.name}`;
  if (c.kind === 'script') return `The Library script "${scriptName || c.key}" passes`;
  if (c.kind === 'command') return c.metWhen === 'breaks-nothing' ? `The command ${c.cmd} breaks nothing that passed before` : `The command ${c.cmd} passes`;
  if (c.kind === 'under') return `Changes only files under ${andList(c.dirs)}`;
  if (c.kind === 'unchanged') return `Leaves these files unchanged: ${c.patterns.join(', ')}`;
  if (c.kind === 'max-files') return `Changes at most ${c.max} ${c.max === 1 ? 'file' : 'files'}`;
  if (c.kind === 'quotes') return inFile('Every quote is in the files');
  if (c.kind === 'numbers') return inFile('Numbers come from the files');
  if (c.kind === 'no-personal') return inFile('Has no personal data');
  if (c.kind === 'links') return 'Every link works';
  return 'Unknown check';
}

const fileMatches = (want, rel) => {
  const w = String(want).toLowerCase();
  const r = String(rel || '').replace(/\\/g, '/').replace(/^work\//, '').toLowerCase();
  return r === w || r.split('/').pop() === w;
};

function nameMatches(p, s) {
  let i = 0;
  let j = 0;
  let star = -1;
  let mark = 0;
  while (j < s.length) {
    if (i < p.length && (p[i] === '?' || p[i] === s[j])) { i += 1; j += 1; }
    else if (i < p.length && p[i] === '*') { star = i; i += 1; mark = j; }
    else if (star !== -1) { i = star + 1; mark += 1; j = mark; }
    else return false;
  }
  while (i < p.length && p[i] === '*') i += 1;
  return i === p.length;
}

export function pathMatches(pattern, path) {
  const raw = String(pattern || '');
  let pat = raw.replace(/\/+$/, '');
  if (!pat) return false;
  const folder = pat !== raw;
  if (!pat.includes('/')) pat = `**/${pat}`;
  let ps = pat.split('/');
  let end = ps.length;
  while (end > 0 && ps[end - 1] === '**') end -= 1;
  const insideOnly = folder || (end > 0 && end < ps.length);
  if (end > 0) ps = ps.slice(0, end);
  const orInside = insideOnly || !/[*?]/.test(raw);
  const xs = String(path || '').split('/');
  const n = ps.length;
  const closure = (set) => {
    const out = new Set();
    const stack = [...set];
    while (stack.length) {
      const i = stack.pop();
      if (out.has(i)) continue;
      out.add(i);
      if (i < n && ps[i] === '**') stack.push(i + 1);
    }
    return out;
  };
  let cur = closure([0]);
  for (const [k, x] of xs.entries()) {
    if (orInside && k > 0 && cur.has(n)) return true;
    const next = new Set();
    for (const i of cur) {
      if (i >= n) continue;
      if (ps[i] === '**') next.add(i);
      else if (nameMatches(ps[i], x)) next.add(i + 1);
    }
    cur = closure(next);
    if (!cur.size) return false;
  }
  return !insideOnly && cur.has(n);
}

const clipPath = (p) => (p.length > VALUE_PATH_MAX ? `${p.slice(0, VALUE_PATH_MAX - 1)}…` : p);
const changedValue = (bad) => `Changed ${clipPath(bad[0])}${bad.length > 1 ? ` and ${bad.length - 1} more` : ''}`;
const filesValue = (n) => (n === 0 ? 'No files' : n === 1 ? '1 file' : `${n} files`);

export function runCheck(check, { text = null, files = [], changes = null, sources = '' } = {}) {
  if (TEXT_KINDS.includes(check.kind) && (typeof text !== 'string' || !text.trim())) return { met: false, value: 'No result' };
  if (check.kind === 'quotes') return quotesCheck(text, sources);
  if (check.kind === 'numbers') return numbersCheck(text, sources);
  if (check.kind === 'no-personal') return personalCheck(text);
  if (check.kind === 'words') {
    const n = wordCount(text);
    const met = (check.min === null || n >= check.min) && (check.max === null || n <= check.max);
    return { met, value: `${n} words` };
  }
  if (check.kind === 'sections') {
    const have = new Set(headingsOf(text));
    const missing = check.names.filter((n) => !have.has(sectionKey(n)));
    return missing.length ? { met: false, value: `Missing ${andList(missing)}` } : { met: true, value: 'Met' };
  }
  if (check.kind === 'mentions' || check.kind === 'not-mentions') {
    const found = normText(text).includes(normText(check.text));
    const met = check.kind === 'mentions' ? found : !found;
    return { met, value: met ? 'Met' : 'Not met' };
  }
  if (check.kind === 'file') {
    const met = (Array.isArray(files) ? files : []).some((f) => fileMatches(check.name, f));
    return { met, value: met ? 'Met' : 'Not met' };
  }
  if (SCOPE_KINDS.includes(check.kind)) {
    if (!changes || !Array.isArray(changes.touched)) return { met: false, value: 'Not run: the example has no project' };
    if (check.kind === 'max-files') {
      const n = Number(changes.total || 0);
      return { met: n <= check.max, value: filesValue(n) };
    }
    const bad = check.kind === 'under'
      ? changes.touched.filter((p) => !check.dirs.some((d) => p.startsWith(d)))
      : changes.touched.filter((p) => check.patterns.some((pat) => pathMatches(pat, p)));
    return bad.length ? { met: false, value: changedValue(bad) } : { met: true, value: 'Met' };
  }
  throw new Error(`runCheck: "${check.kind}" is not a built-in check`);
}

export function normaliseBasics(raw) {
  const b = raw && typeof raw === 'object' ? raw : {};
  const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
  const out = {
    noError: b.noError === undefined ? DEFAULT_BASICS.noError : b.noError === true,
    noHelp: b.noHelp === undefined ? DEFAULT_BASICS.noHelp : b.noHelp === true,
    maxCostUsd: num(b.maxCostUsd),
    maxSentBack: num(b.maxSentBack),
  };
  if (out.maxCostUsd !== null && !(Number.isFinite(out.maxCostUsd) && out.maxCostUsd > 0 && out.maxCostUsd <= 10000)) {
    return { basics: null, error: 'the cost limit must be more than $0 and at most $10,000' };
  }
  if (out.maxSentBack !== null && !(Number.isInteger(out.maxSentBack) && out.maxSentBack >= 0 && out.maxSentBack <= 50)) {
    return { basics: null, error: 'the fix limit must be a whole number from 0 to 50' };
  }
  return { basics: out, error: null };
}

const sentBackLabel = (n) => (n === 0 ? 'Never sent back for fixes' : `Sent back for fixes at most ${n === 1 ? 'once' : `${n} times`}`);

export function basicsList(basics) {
  const b = basics || DEFAULT_BASICS;
  const out = [];
  if (b.noError) out.push({ key: 'noError', label: 'Finishes without an error' });
  if (b.noHelp) out.push({ key: 'noHelp', label: 'Finishes without needing help from someone' });
  if (b.maxCostUsd !== null && b.maxCostUsd !== undefined) out.push({ key: 'maxCostUsd', label: `Costs at most ${fmtUsd(b.maxCostUsd)}` });
  if (b.maxSentBack !== null && b.maxSentBack !== undefined) out.push({ key: 'maxSentBack', label: sentBackLabel(b.maxSentBack) });
  return out;
}

const loopLimitText = (rounds) => {
  const n = Number(rounds) || 0;
  const sent = n === 0 ? 'asked for changes' : `sent it back ${n === 1 ? '1 time' : `${n} times`}`;
  return `The checker ${sent} and the loop stopped at its limit, so the result is the checker's last review.`;
};

export function judgeTry(example, facts, checkResults = [], result = {}) {
  const f = facts || {};
  const b = (example && example.basics) || DEFAULT_BASICS;
  const loopLimit = f.loopLimit && typeof f.loopLimit === 'object' ? f.loopLimit : null;
  const finished = f.status === 'done' && !f.failReason && !loopLimit;
  const help = Array.isArray(f.help) ? f.help : [];
  const basics = basicsList(b).map(({ key, label }) => {
    if (key === 'noError') {
      return { key, label, met: finished, value: finished ? 'Met' : 'Not met',
        ...(finished ? {} : { detail: f.failReason || (loopLimit ? loopLimitText(loopLimit.rounds) : `The try ended as ${f.status || 'unknown'}`) }) };
    }
    if (key === 'noHelp') {
      return { key, label, met: help.length === 0, value: help.length === 0 ? 'Met' : 'Not met',
        ...(help.length ? { detail: `Worca asked: "${help[0].question}"` } : {}) };
    }
    if (key === 'maxCostUsd') return { key, label, met: Number(f.costUsd || 0) <= b.maxCostUsd, value: fmtUsd(f.costUsd) };
    const n = Number(f.sentBack || 0);
    return { key, label, met: n <= b.maxSentBack, value: n === 1 ? '1 time' : `${n} times` };
  });
  const checks = (Array.isArray(checkResults) ? checkResults : []).map((c) => ({ ...c }));
  return {
    passed: basics.every((x) => x.met) && checks.every((c) => c.met || c.notChecked === true),
    basics,
    checks,
    facts: { status: f.status || null, costUsd: Number(f.costUsd || 0), durationMs: f.durationMs ?? null,
      sentBack: Number(f.sentBack || 0), help, failReason: f.failReason || null, ...(loopLimit ? { loopLimit } : {}),
      ...(Array.isArray(f.asked) ? { asked: f.asked } : {}) },
    result: { name: result.name ?? null, source: result.source ?? null, words: result.words ?? null },
  };
}

export function testsSummary(tests) {
  if (!tests || !tests.format) return '';
  const c = tests.counts;
  const listed = !c && tests.passListed && !tests.truncated;
  if (!c && !listed) return '';
  const pass = c ? Number(c.passed) || 0 : (tests.pass || []).length;
  const fail = c ? Number(c.failed) || 0 : (tests.fail || []).length;
  if (!pass && !fail) return '';
  return fail ? `${pass} passed, ${fail} failed` : `${pass} passed`;
}

export function commandSummary(text) {
  const lines = String(text ?? '').split(/\r?\n/).map((l) => l.replace(/\u001b\[[0-9;]*m/g, '').trim()).filter(Boolean);
  const last = (re) => { for (let i = lines.length - 1; i >= 0; i -= 1) { const m = re.exec(lines[i]); if (m) return Number(m[1]); } return null; };
  const pass = last(/^(?:ℹ|#)\s*pass\s+(\d+)$/);
  const fail = last(/^(?:ℹ|#)\s*fail\s+(\d+)$/);
  if (pass !== null && fail !== null) return fail ? `${pass} passed, ${fail} failed` : `${pass} passed`;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (/\b\d+\s+(?:passed|passing|failed|failing)\b/i.test(lines[i])) return lines[i].slice(0, 120);
  }
  return lines.length ? lines[lines.length - 1].slice(0, 120) : '';
}
