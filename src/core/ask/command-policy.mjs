// Why: No security boundary: a script or a link can still reach a secret. File permissions guard them.
import { isAbsolute, relative, resolve, win32, posix } from 'node:path';
import { evaluateKillCommand } from '../host-guard.mjs';
import { SPAWN_ENV_BASE } from '../claude-runner.mjs';
import { VAULT_NAME_PREFIX } from '../secrets/files.mjs';

export const COMMAND_MAX_CHARS = 4000;

const reEsc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Why: ASK_DENY_RULES guards the same paths for file reads: a path added to one list only stays readable.
const PROTECTED = [
  /\.worca-cc\b/, /\bworca(?:-cc)?\.db/, /\bsecrets\.json\b/, /(?:^|[\s/'"=<>])\.env[\w.-]*/,
  /(?:^|[\s/'"=<>~])\.ssh\b/, /(?:^|[\s/'"=<>~])\.aws\b/, /(?:^|[\s/'"=<>~])\.gnupg\b/,
  /(?:^|[\s/'"=<>~])\.netrc\b/, /\.config\/gh\b/, /(?:^|[\s'"=<>])\/proc\//,
  /\bproxy-login\.json/, /(?:^|[\s'"=<>]|\/var)\/run\/secrets\b/, /(?:^|[\s'"=<>])\/worca\/egress\b/,
  new RegExp(`\\b${reEsc(VAULT_NAME_PREFIX)}[.-][\\w.-]`),
];
const HOME_ONLY = ['.claude', '.docker', '.kube', '.npmrc'].map(reEsc).join('|');

// Why: Windows ignores case and also splits folders with a backslash: a
// pattern without both lets a secret path through.
const PROTECTED_WIN = [
  /\.worca-cc\b/i, /\bworca(?:-cc)?\.db/i, /\bsecrets\.json\b/i, /(?:^|[\s/\\'"=<>])\.env[\w.-]*/i,
  /(?:^|[\s/\\'"=<>~])\.ssh\b/i, /(?:^|[\s/\\'"=<>~])\.aws\b/i, /(?:^|[\s/\\'"=<>~])\.gnupg\b/i,
  /(?:^|[\s/\\'"=<>~])\.netrc\b/i, /\.config[\\/]+gh\b/i, /(?:^|[\s'"=<>])\/proc\//,
  /\bproxy-login\.json/i, new RegExp(`\\b${reEsc(VAULT_NAME_PREFIX)}[.-][\\w.-]`, 'i'),
];

const KEYCHAIN_READ = [
  /\bsecurity\b[^;&|]*\b(?:find-(?:generic|internet)-password|find-key|dump-keychain)\b/i,
  /\bsecurity\s+(?:-\S+\s+)*export\b/i,
  /\bsecret-tool\b[^;&|]*\b(?:lookup|search)\b/i,
  /\bGet-StoredCredential\b/i, /\bCred(?:Read|Enumerate)[AW]?\b/i, /\bPasswordVault\b/i, /\bProtectedData\b[^;&|]*\bUnprotect\b/i,
  /@napi-rs[\\/]keyring\b/i, /\bvault-key-[0-9a-f]{16}\b/i,
];
const SECRETS_VERB_RE = /(?:^|[\s/'"=(`])(?:worca|worca-cc|worca-cc\.mjs|@worca\/app)(?:@[\w.^~-]+)?\s+(?:--\s+)?['"]?secrets['"]?\s+['"]?(export|reset|ack|status)(?![\w-])/gi;
function secretsVerb(raw) {
  for (const text of [raw, raw.replace(/''|""|\\/g, ''), raw.replace(/['"\\]/g, ''), normalisedCommand(raw)]) {
    for (const m of text.matchAll(SECRETS_VERB_RE)) {
      const verb = m[1].toLowerCase();
      if (verb !== 'status') return verb;
      if (/^[^;&|]*\s--check(?![\w-])/.test(text.slice(m.index + m[0].length))) return 'check';
    }
  }
  return null;
}
const HOST_PID_RE = /\bWORCA_HOST_PID\b/;
const HOST_PID_REFUSAL = 'That command touches WORCA_HOST_PID, which keeps Worca\'s secrets commands away from agents. Ask the user to run it in the terminal.';
export function normalisedCommand(raw) {
  return String(raw ?? '').replace(/\$'([^']*)'/g, '$1').replace(/['"\\]/g, '').replace(/\s+/g, ' ').trim();
}
const UNSURE_RE = /\beval\b|\$\(|`|\$\{|\$[A-Za-z_0-9]|\b(?:ba|z|da|k)?sh\s+-c\b|\b(?:python[0-9.]*|node|perl|ruby|php)\s+-[ce]\b|\bbase64\s+(?:-d|--decode)\b|\bxxd\s+-r\b|\$'[^']*\\/;
const ANSI_ESCAPE_RE = /\$'[^']*\\/;
const ANSI_ESCAPE_REFUSAL = 'That command spells part of itself with $\'…\' escapes, which Ask cannot read reliably. Write the words out, or ask the user to run it in the terminal.';
const CLI_TOKEN = String.raw`(?<![\w.@-])(?:worca|worca-cc|worca-cc\.mjs|@worca\/app(?:@[\w.^~-]+)?)(?![\w./\\-])`;
const VAULT_WORDS_RE = new RegExp(String.raw`\b(?:security|secret-tool|keyring)\b|${CLI_TOKEN}|${CLI_TOKEN}\s+secrets\b`, 'i');
const UNSURE_REFUSAL = 'That command builds part of itself when it runs (eval, $(…), a variable, sh -c or a decoded string) and names the OS key store or Worca\'s own CLI, so Ask cannot tell what it would run. Ask the user to run it in the terminal.';
const SECRETS_REFUSALS = Object.freeze({
  export: "That command moves Worca's secrets out of the vault. Ask the user to run it in the terminal.",
  reset: 'That command moves the Worca vault aside. Ask the user to run it in the terminal.',
  ack: 'That command dismisses the message about the keys moved into the Worca vault. Ask the user to run it in the terminal.',
  check: "That command tests the OS key store that holds Worca's vault key. Ask the user to run it in the terminal.",
});

const DRIVE_PATH = /^[A-Za-z]:[\\/]/;

const SECRET_SEGMENTS = Object.freeze([['run', 'secrets'], ['worca', 'egress']]);
const SECRET_NAMES = Object.freeze(['proxy-login.json']);
const SECRET_DIRS = Object.freeze(['.worca-cc']);
const PROTECTED_LOCATIONS = Object.freeze(['/run/secrets', '/var/run/secrets', '/private/var/run/secrets', '/worca/egress']);
const RECURSIVE_READERS = new Set(['find', 'tar', 'cp', 'rsync', 'scp', 'zip', '7z', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'xargs']);
const PREFIX_WORDS = new Set(['sudo', 'env', 'command', 'nice', 'nohup', 'time', 'exec', 'builtin']);
const GLOB_CHARS = /[*?[\]]/;
const BRACE_CAP = 64;
const SUBST_CAP = 32;
const ANY = '\u0000';
function braceExpand(word) {
  const out = []; const todo = [word];
  while (todo.length) {
    const w = todo.shift();
    const m = /\{([^{}]*,[^{}]*)\}/.exec(w);
    if (!m) { out.push(w); continue; }
    const alts = m[1].split(',');
    if (out.length + todo.length + alts.length > BRACE_CAP) return null;
    for (const alt of alts) todo.push(w.slice(0, m.index) + alt + w.slice(m.index + m[0].length));
  }
  return out;
}
function unitAt(g, i, c) {
  if (g[i] === '?') return [1, c !== undefined];
  if (g[i] === '[') {
    const j = g.indexOf(']', i + 2);
    if (j > 0) {
      const neg = g[i + 1] === '!' || g[i + 1] === '^';
      const set = g.slice(i + (neg ? 2 : 1), j);
      let hit = false;
      for (let k = 0; k < set.length; k += 1) {
        if (set[k + 1] === '-' && k + 2 < set.length) { if (c >= set[k] && c <= set[k + 2]) hit = true; k += 2; } else if (set[k] === c) hit = true;
      }
      return [j - i + 1, c !== undefined && hit !== neg];
    }
  }
  return [1, g[i] === c];
}
// Why: No RegExp here: a word with twenty stars would block the server in backtracking.
function segMatches(g, name) {
  if (!GLOB_CHARS.test(g)) return g === name;
  if (name[0] === '.' && g[0] !== '.') return false;
  let gi = 0; let ni = 0; let star = -1; let mark = 0;
  while (ni < name.length) {
    if (gi < g.length && g[gi] === '*') { while (g[gi] === '*') gi += 1; star = gi; mark = ni; continue; }
    if (gi < g.length) { const [len, ok] = unitAt(g, gi, name[ni]); if (ok) { gi += len; ni += 1; continue; } }
    if (star < 0) return false;
    mark += 1; ni = mark; gi = star;
  }
  while (g[gi] === '*') gi += 1;
  return gi === g.length;
}
const segOk = (g, w) => g === '*' ? w[0] !== '.' : segMatches(g, w);
function holdsSegments(segs, want) {
  for (let i = 0; i + want.length <= segs.length; i += 1) if (want.every((w, k) => segOk(segs[i + k], w))) return true;
  return false;
}
const segsOf = (abs) => posix.normalize(abs).split('/').filter(Boolean);
const isLoneStar = (g) => /^\*+$/.test(g);
const DIR_CAP = 64;
const CD_WORDS = new Set(['cd', 'pushd', 'popd']);
const CD_OPTIONS = new Set(['-P', '-L', '-e', '-@', '-n']);
const UNSURE_WORDS = new Set(['eval', 'source', '.', 'declare', 'typeset', 'local', 'readonly', 'read', 'mapfile', 'readarray',
  'getopts', 'coproc', 'unset', 'for', 'select']);
const WALKERS = new Set(['find', 'rg', 'ag', 'tar', 'rsync', 'du', 'tree', 'zip', '7z', 'scp', 'xargs']);
const WALK_WITH_FLAG = { grep: /^-[a-zA-Z]*[rR]|^--(?:recursive|dereference-recursive)$/, egrep: /^-[a-zA-Z]*[rR]/, fgrep: /^-[a-zA-Z]*[rR]/,
  cp: /^-[a-zA-Z]*[rRa]|^--(?:recursive|archive)$/, ls: /^-[a-zA-Z]*R|^--recursive$/ };
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until']);
const GLOB_READERS = new Set(['cat', 'head', 'tail', 'less', 'more', 'bat', 'strings', 'xxd', 'od']);

function liftSubstitutions(text) {
  const inner = [];
  let s = String(text); let n = 0;
  for (;;) {
    const m = /\$\(([^()]*)\)|`([^`]*)`/.exec(s);
    if (!m) break;
    if ((n += 1) > SUBST_CAP) return null;
    inner.push(m[1] ?? m[2]);
    s = s.slice(0, m.index) + ANY + s.slice(m.index + m[0].length);
  }
  return { text: s, inner };
}
const segmentsOfCommand = (text) => String(text).split(/;|&&?|\|\|?/).map((seg) => seg.split(/[\s<>()]+/).filter((w) => w && w !== '{' && w !== '}' && w !== '!')
  .map((w) => w.replace(/\\(.)/g, '$1').replace(/['"]/g, '')).filter(Boolean)).filter((ws) => ws.length);

function expandWord(w, vars, { pwd, home }) {
  let outs = [''];
  const rest = w.startsWith('~') && (w.length === 1 || w[1] === '/') ? (home ? home + w.slice(1) : ANY + w.slice(1)) : w;
  const re = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)|\$\{[^}]*\}|\$[0-9@*#?$!-]/g;
  let at = 0; let m;
  while ((m = re.exec(rest))) {
    const lit = rest.slice(at, m.index); at = m.index + m[0].length;
    const name = m[1] || m[2];
    const values = !name ? [ANY] : name === 'PWD' || name === 'OLDPWD' ? pwd : name === 'HOME' ? [home || ANY]
      : vars.has(name) ? [...vars.get(name)] : [ANY];
    const next = [];
    for (const o of outs) for (const v of values) next.push(o + lit + v);
    if (next.length > BRACE_CAP) return null;
    outs = next;
  }
  outs = outs.map((o) => o + rest.slice(at));
  const all = [];
  for (const o of outs) {
    const b = braceExpand(o);
    if (!b || all.length + b.length > BRACE_CAP) return null;
    all.push(...b);
  }
  return all;
}
const globText = (w) => (w.startsWith(ANY) ? `/*${w.slice(1)}` : w).replace(/\u0000/g, '*');

export function systemSecretRefusal(command, { cwd = '/', home = null, worcaHome = null, egressDataDir = null } = {}) {
  const session = posix.resolve('/', String(cwd || '/').replace(/\\/g, '/'));
  const homeDir = typeof home === 'string' && home.startsWith('/') ? posix.normalize(home).replace(/\/+$/, '') || '/' : null;
  const egressSegs = typeof egressDataDir === 'string' && egressDataDir.trim().length > 1 ? segsOf(egressDataDir.trim()) : null;
  const targets = [...SECRET_SEGMENTS, ...(egressSegs && egressSegs.length ? [egressSegs] : [])];
  const locations = [...PROTECTED_LOCATIONS, ...(egressSegs && egressSegs.length ? [`/${egressSegs.join('/')}`] : []),
    ...(typeof worcaHome === 'string' && worcaHome.startsWith('/') ? [posix.normalize(worcaHome)] : [])].map(segsOf);
  const names = [...new Set([...targets.map((t) => t[t.length - 1]), ...SECRET_NAMES, ...SECRET_DIRS])];

  const lifted = liftSubstitutions(command);
  if (!lifted) return 'protected';
  let unsure = lifted.inner.length > 0 || /\b[A-Za-z_][A-Za-z0-9_]*\+?=\(|\b[A-Za-z_][A-Za-z0-9_]*\+=/.test(lifted.text);
  let dirUnknown = false;

  const insideSession = (abs) => abs === session || abs.startsWith(session === '/' ? '/' : `${session}/`);
  const nameHit = (g) => !!g && !isLoneStar(g) && SECRET_NAMES.some((n) => segOk(g, n));
  const bad = (abs) => {
    const segs = segsOf(abs);
    if (targets.some((t) => holdsSegments(segs, t))) return true;
    if (segs.some((g) => GLOB_CHARS.test(g) && !isLoneStar(g) && SECRET_DIRS.some((d) => segMatches(g, d)))) return true;
    const last = segs[segs.length - 1];
    if (!nameHit(last)) return false;
    return !GLOB_CHARS.test(last) || !insideSession(posix.dirname(posix.normalize(abs)));
  };
  const ancestor = (abs) => { const a = segsOf(abs); return locations.some((l) => a.length <= l.length && a.every((g, i) => segOk(g, l[i]))); };
  const inside = (abs) => { const a = segsOf(abs); return locations.some((l) => l.length <= a.length && l.every((w, i) => segOk(a[i], w))); };
  const hasName = (w) => w.split('/').some((g) => g && !isLoneStar(g) && names.some((n) => segOk(g, n)));

  // Why: Judge readers after the whole line: in a loop, a later cd moves the folder an earlier grep reads.
  const readers = [];
  const allWords = [];
  for (const text of [lifted.text, ...lifted.inner]) {
    const vars = new Map();
    const dirs = new Set([session]);
    const segments = segmentsOfCommand(text);
    const xargs = segments.some((ws) => ws.includes('xargs'));
    const reach = (alts) => {
      for (const t of alts) {
        if (t.includes(ANY) || GLOB_CHARS.test(t)) { unsure = true; dirUnknown = true; return; }
        for (const d of [...dirs]) {
          dirs.add(posix.resolve(d, t));
          if (dirs.size > DIR_CAP) { unsure = true; dirUnknown = true; return; }
        }
      }
    };
    for (const words of segments) {
      let i = 0;
      const lead = words[0] === 'export';
      if (lead) i = 1;
      const scoped = new Map();
      for (; i < words.length; i += 1) {
        const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(words[i]);
        if (!m) break;
        const vals = expandWord(m[2], vars, { pwd: [...dirs], home: homeDir });
        if (!vals) return 'protected';
        if (vals.some((v) => v.includes(ANY))) unsure = true;
        else scoped.set(m[1], new Set([...(vars.get(m[1]) || []), ...(scoped.get(m[1]) || []), ...vals]));
      }
      if (lead && i < words.length) unsure = true;
      const persist = lead || i >= words.length;
      const view = new Map(vars);
      for (const [k, v] of scoped) view.set(k, v);
      if (persist) for (const [k, v] of scoped) vars.set(k, v);
      while (i < words.length && (PREFIX_WORDS.has(words[i]) || KEYWORDS.has(words[i]))) i += 1;
      const cmd = words[i] ? words[i].split('/').pop() : '';
      const rest = words.slice(i + 1);
      const walker = WALKERS.has(cmd) || xargs || (Object.hasOwn(WALK_WITH_FLAG, cmd) && rest.some((w) => WALK_WITH_FLAG[cmd].test(w)))
        || (GLOB_READERS.has(cmd) && rest.some((w) => GLOB_CHARS.test(w)));
      if (walker) readers.push({ words: rest, dirUnknownAt: dirUnknown });
      for (let k = 0; k < words.length; k += 1) {
        const raw = words[k];
        // Why: In f() { read X; } the word is not the command, so any place in the line counts.
        if ((UNSURE_WORDS.has(raw) && (raw !== '.' || k === i)) || (raw === '-v' && cmd === 'printf')) unsure = true;
        if (CD_WORDS.has(raw)) {
          let j = k + 1;
          while (j < words.length && words[j].startsWith('-') && words[j] !== '-') {
            if (words[j] === '--') { j += 1; break; }
            if (!CD_OPTIONS.has(words[j])) { unsure = true; dirUnknown = true; }
            j += 1;
          }
          const target = words[j];
          if (raw === 'popd' || target === '-') { unsure = true; dirUnknown = true; }
          else if (target === undefined) { if (homeDir) reach([homeDir]); else { unsure = true; dirUnknown = true; } }
          else { const alts = expandWord(target, view, { pwd: [...dirs], home: homeDir }); if (!alts) return 'protected'; reach(alts); }
        }
        const alts = expandWord(raw, view, { pwd: [...dirs], home: homeDir });
        if (!alts) return 'protected';
        for (const w of alts) {
          if (w.includes(ANY)) unsure = true;
          const g = globText(w);
          allWords.push(g);
          const absList = g.startsWith('/') ? [g] : [...dirs].map((d) => posix.join(d, g));
          if (absList.some(bad)) return 'protected';
          if (!g.startsWith('/') && targets.some((t) => holdsSegments(segsOf(posix.join('/', g)), t))) return 'protected';
          const known = g.startsWith('/') ? [g] : [...dirs].map((d) => posix.join(d, g));
          if ((WALKERS.has(cmd) || xargs || walker) && k > i && !w.startsWith('-') && known.some((p) => ancestor(posix.normalize(p)))) return 'protected';
        }
        const plain = raw.replace(/\/+/g, '/');
        if (/^\/(?:(?:private\/)?var\/)?run\b|^\/worca\b/.test(plain) && /[*?[\]{}$`\u0000]/.test(plain)) return 'protected';
      }
    }
  }
  if (!unsure) return null;
  if (allWords.some(hasName)) return 'protected';
  for (const r of readers) {
    const operands = r.words.filter((w) => !w.startsWith('-'));
    if (!operands.length) return 'unsure-reader';
    for (const raw of operands) {
      const w = globText(raw);
      if (raw.includes(ANY) || /[$`]/.test(raw) || GLOB_CHARS.test(w) || !w) return 'unsure-reader';
      if (!w.startsWith('/') && (r.dirUnknownAt || dirUnknown)) return 'unsure-reader';
      const abs = w.startsWith('/') ? posix.normalize(w) : posix.join(session, w);
      if (inside(abs) || ancestor(abs)) return 'unsure-reader';
    }
  }
  return null;
}
export const namesSystemSecretPath = (command, o) => systemSecretRefusal(command, o) !== null;
// Why: Git Bash puts /tmp and every path without a drive under its own root, never on the drive of the folder.
const DRIVELESS = /^[\\/](?![\\/])/;
const fromMsys = (p) => String(p).replace(/^\/([A-Za-z])(?=\/|$)/, (_, d) => `${d.toUpperCase()}:`).replace(/^([A-Za-z]:)$/, '$1/');
function winPathSource(p) {
  const m = /^([A-Za-z]):[\\/]*(.*)$/.exec(p);
  const parts = m[2].split(/[\\/]+/).filter(Boolean).map(reEsc);
  return `(?:${m[1]}:|/${m[1]})${parts.map((x) => `[\\\\/]+${x}`).join('')}`;
}
const sameWinPath = (a, b) => {
  const n = (p) => win32.normalize(fromMsys(p)).replace(/\\+$/, '').toLowerCase();
  return n(a) === n(b);
};
const cmdName = (word, win) => (win ? String(word || '').split(/[\\/]/).pop().replace(/\.exe$/i, '') : String(word || '').split('/').pop());

function namesHomeOnly(text, { cwd, userHome, win = false }) {
  const S = win ? '[\\\\/]' : '/';
  const flags = win ? 'i' : '';
  const home = userHome && userHome !== '/' ? userHome.replace(win ? /[\\/]+$/ : /\/+$/, '') : null;
  const homeSrc = home ? (win && DRIVE_PATH.test(userHome) ? winPathSource(home) : reEsc(home)) : null;
  const roots = ['~', '\\$HOME', '\\$\\{HOME\\}', ...(homeSrc ? [homeSrc] : [])].join('|');
  if (new RegExp(`(?:${roots})${S}+(?:${HOME_ONLY})(?![\\w-])`, flags).test(text)) return true;
  // Why: A chat opened in the home folder reaches .claude by its bare name, so cwd counts like a cd.
  const atHome = !!home && !!cwd && (win ? sameWinPath(cwd, home) : cwd.replace(/\/+$/, '') === home);
  const cdHome = new RegExp(`(?:^|[;&|(]\\s*)cd(?:\\s+["']?(?:${roots})${S}*["']?)?\\s*(?:$|[;&|)])`, flags).test(text);
  return (atHome || cdHome) && new RegExp(`(?:^|[\\s${win ? '\\\\' : ''}/'"=<>])(?:${HOME_ONLY})(?![\\w-])`, flags).test(text);
}

function segmentsOf(s, win = false) {
  const spans = [];
  const unescape = win ? (b) => b.replace(/\\(["\\$`])/g, '$1') : (b) => b.replace(/\\(.)/g, '$1');
  const masked = s.replace(/'([^']*)'|"((?:[^"\\]|\\.)*)"/g, (_, a, b) => {
    spans.push(a ?? unescape(b));
    return `\u0000${spans.length - 1}\u0000`;
  });
  return masked.replace(/\$\(|`/g, (m) => ` $SUBST ${m}`).split(/\|\||&&|;|\||&|\$\(|`|[(){}]/)
    .map((x) => x.trim().split(/\s+/).filter(Boolean).map((t) => t.replace(/\u0000(\d+)\u0000/g, (_, i) => spans[Number(i)])));
}
const WRAPPERS = new Set(['env', 'command', 'builtin', 'nohup', 'time', 'exec', 'xargs', 'nice', 'timeout', 'stdbuf', 'ionice']);
function skipPrefix(t, win = false) {
  let i = 0; let xargs = false;
  while (i < t.length) {
    if (/^\w+=/.test(t[i])) { i += 1; continue; }
    const w = cmdName(t[i], win);
    if (!WRAPPERS.has(w)) break;
    if (w === 'xargs') xargs = true;
    i += 1;
    while (i < t.length && (t[i].startsWith('-') || /^\d+(?:\.\d+)?[smhd]?$/.test(t[i]))) i += 1;
  }
  return { tokens: t.slice(i), xargs };
}

function relativize(text, cwd, win = false) {
  if (!cwd || cwd === '/') return text;
  if (win) {
    if (!DRIVE_PATH.test(cwd)) return text;
    const dir = cwd.replace(/[\\/]+$/, '');
    // Why: With a drive root as the folder, every path on that drive would pass as inside it, protected ones too.
    if (!/^[A-Za-z]:[\\/]+[^\\/]/.test(dir)) return text;
    return text.replace(new RegExp(`(?<![\\w.:\\\\/-])${winPathSource(dir)}(?=[\\\\/]|$|[\\s'";&|)<>])`, 'gi'), '.');
  }
  const dir = cwd.replace(/\/+$/, '');
  return text.replace(new RegExp(`${reEsc(dir)}(?=/|$|[\\s'";&|)<>])`, 'g'), '.');
}

const POSIX_PATHS = { win: false, isAbsolute, relative, resolve, norm: (p) => p, unknown: () => false };
// Why: A rooted path without a drive is Git Bash's own root, so it is never inside the chat's folder.
const WIN_PATHS = {
  win: true, isAbsolute: (p) => win32.isAbsolute(p), relative: (a, b) => win32.relative(a, b), resolve: (a, b) => win32.resolve(a, b),
  norm: fromMsys, unknown: (p) => DRIVELESS.test(p),
};

function rmOutside(tokens, dir, root, xargs, P = POSIX_PATHS) {
  const flags = tokens.filter((t) => t.startsWith('-'));
  if (!flags.some((f) => /^-[a-zA-Z]*[rR]/.test(f) || f === '--recursive')) return false;
  if (xargs) return true;
  return tokens.filter((t) => !t.startsWith('-')).some((t) => {
    if (/^[~$]/.test(t) || t === '/*') return true;
    const w = P.norm(t);
    if (P.unknown(w)) return true;
    if (!dir && !P.isAbsolute(w)) return true;
    const abs = P.isAbsolute(w) ? w : P.resolve(dir, w);
    const rel = P.relative(root, abs);
    return rel === '' || rel.startsWith('..') || P.isAbsolute(rel);
  });
}

const GIT_VALUE_OPTS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);

function cliWords(rest) {
  const words = [];
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === '-R' || rest[i] === '--repo') i += 1;
    else if (rest[i].startsWith('--repo=')) continue;
    else if (rest[i].startsWith('-')) break;
    else words.push(rest[i]);
  }
  return words;
}

function codeHostHardToUndo(base, rest) {
  const words = cliWords(rest);
  const cmd = words.slice(0, 2).join(' ');
  if (words[0] !== 'search' && words.slice(0, 3).includes('delete')) return `${base} delete`;
  if (cmd === 'repo edit' && rest.some((t, i) => t === '--visibility=public' || (t === '--visibility' && rest[i + 1] === 'public'))) return `${base} repo edit --visibility public`;
  if (cmd === 'pr merge' && rest.includes('--admin')) return `${base} pr merge --admin`;
  if (cmd === 'gist create' && rest.some((t) => t === '--public' || t === '-p')) return `${base} gist create --public`;
  if (words[0] !== 'api') return null;
  const method = rest.flatMap((t, i) => {
    const m = /^(?:-X|--method=?)(.*)$/.exec(t);
    return m ? [m[1] || rest[i + 1] || ''] : [];
  });
  if (method.some((m) => m.toUpperCase() === 'DELETE')) return `${base} api DELETE`;
  if (rest.some((t) => /^(?:-[fF]|--(?:raw-)?field=)?(?:force=true|visibility=public|private=false)$/i.test(t))) return `${base} api force or visibility change`;
  return null;
}

function hardToUndo({ tokens, xargs }, dir, root, depth, P = POSIX_PATHS) {
  const [cmd, ...rest] = tokens;
  const base = cmdName(cmd, P.win);
  if (base === 'sudo' || base === 'doas') return base;
  if (/^mkfs/.test(base)) return 'mkfs';
  if (['shutdown', 'reboot', 'halt', 'poweroff'].includes(base)) return base;
  if (base === 'dd' && rest.some((t) => /^of=\/dev\//.test(t))) return 'dd to a device';
  if (base === 'rm' && rmOutside(rest, dir, root, xargs, P)) return 'rm -r outside the session folder';
  if (SHELLS.has(base)) {
    const c = rest.findIndex((t) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(t));
    if (c >= 0 && rest[c + 1]) return hardToUndoIn(rest[c + 1], dir, root, depth + 1, P);
  }
  if (base === 'eval' && rest.length) return hardToUndoIn(rest.join(' '), dir, root, depth + 1, P);
  if (base === 'gh' || base === 'glab') return codeHostHardToUndo(base, rest);
  if (base === 'az' && cliWords(rest).includes('delete')) return 'az delete';
  if (base === 'git') {
    let j = 0;
    while (j < rest.length && rest[j].startsWith('-')) j += GIT_VALUE_OPTS.has(rest[j]) ? 2 : 1;
    if (rest[j] !== 'push') return null;
    const args = rest.slice(j + 1);
    if (args.some((a) => ['--force', '-f', '--mirror', '--delete', '-d'].includes(a) || a.startsWith('--force-with-lease') || /^-[a-zA-Z]*f/.test(a))) return 'git push --force/--delete';
    if (args.some((a) => /^\+/.test(a) || /^:/.test(a))) return 'git push +ref/:ref';
  }
  return null;
}

function hardToUndoIn(text, dir, root, depth = 0, P = POSIX_PATHS) {
  if (depth > 3) return 'nested shells';
  let at = dir;
  for (const seg of segmentsOf(text, P.win)) {
    const words = skipPrefix(seg, P.win);
    if (words.tokens[0] === 'cd') {
      const to = words.tokens.find((t, i) => i > 0 && !t.startsWith('-'));
      const w = to ? P.norm(to) : null;
      at = !to || /^[~$]/.test(to) || to === '-' || P.unknown(w) || !at && !P.isAbsolute(w) ? null : P.resolve(at || '/', w);
      continue;
    }
    const why = hardToUndo(words, at, root, depth, P);
    if (why) return why;
  }
  return null;
}

export function checkAskCommand(command, { cwd, home = null, userHome = null, hostPid, serverPort = null, platform = null,
  egressDataDir = process.env.WORCA_EGRESS_DATA_DIR || null } = {}) {
  const win = platform ? platform === 'win32' : DRIVE_PATH.test(cwd || '');
  const P = win ? WIN_PATHS : POSIX_PATHS;
  const raw = String(command ?? '').trim();
  if (!raw) return 'The command is empty.';
  if (/[\r\n]/.test(raw)) return 'Send one line per command: join steps with && or ;, or write a script file first.';
  if (raw.length > COMMAND_MAX_CHARS) return `The command is longer than ${COMMAND_MAX_CHARS} characters.`;
  const kill = evaluateKillCommand(raw, hostPid);
  if (kill) return kill;
  const local = relativize(raw, cwd, win);
  const namesWorcaHome = !home ? false
    : win && DRIVE_PATH.test(home) ? new RegExp(`(?<![\\w.:\\\\/-])${winPathSource(home.replace(/[\\/]+$/, ''))}`, 'i').test(local)
      : local.includes(home);
  const egressDir = typeof egressDataDir === 'string' && egressDataDir.trim().length > 1 ? egressDataDir.trim().replace(/[\\/]+$/, '') : null;
  const namesEgressDir = !!egressDir && local.includes(egressDir);
  if ((win ? PROTECTED_WIN : PROTECTED).some((re) => re.test(local)) || namesWorcaHome || namesEgressDir || namesHomeOnly(local, { cwd, userHome, win })) {
    return 'That command names a protected path (Worca\'s own files or credentials). Ask cannot read or change them.';
  }
  if (/\bgh\s+auth\s+(?:token\b|status\b[^;&|]*\s(?:-t|--show-token)\b)/.test(raw)) {
    return 'That command prints a GitHub credential (gh auth token). Ask cannot read credentials.';
  }
  const unquoted = raw.replace(/['"\\]/g, '');
  const norm = normalisedCommand(raw);
  if (KEYCHAIN_READ.some((re) => re.test(raw) || re.test(unquoted) || re.test(norm))) return 'That command reads the OS keychain. Ask cannot read credentials.';
  const secrets = secretsVerb(raw);
  if (secrets) return SECRETS_REFUSALS[secrets];
  if (HOST_PID_RE.test(raw) || HOST_PID_RE.test(norm)) return HOST_PID_REFUSAL;
  if (serverPort && new RegExp(`(?:localhost|127\\.0\\.0\\.1|0\\.0\\.0\\.0|\\[::1\\]):${serverPort}\\b`).test(raw)) {
    return "That command calls Worca's own API. Ask uses its tools for Worca, never the HTTP API.";
  }
  const why = hardToUndoIn(local, cwd, cwd, 0, P);
  if (why) return `Hard-to-undo commands are blocked for Ask (${why}). Ask the user to run it in the terminal.`;
  const secret = systemSecretRefusal(raw, { cwd: win ? '/' : cwd, home: win ? null : userHome, worcaHome: win ? null : home, egressDataDir: egressDir });
  if (secret === 'protected') return 'That command names a protected path (Worca\'s own files or credentials). Ask cannot read or change them.';
  if (secret === 'unsure-reader') {
    return 'That command reads folders the command check cannot work out (a folder or variable set at run time, or a pattern). Name each folder explicitly: cd to a written-out path first and give the reader plain paths, for example `cd /repo && grep -rn foo src`, and run it again.';
  }
  if (ANSI_ESCAPE_RE.test(raw)) return ANSI_ESCAPE_REFUSAL;
  if (UNSURE_RE.test(raw) && (VAULT_WORDS_RE.test(norm) || VAULT_WORDS_RE.test(raw))) return UNSURE_REFUSAL;
  return null;
}

const WIN_ENV = ['SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'TEMP', 'TMP',
  'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'NUMBER_OF_PROCESSORS'];

export function askCommandEnv(base = process.env, platform = process.platform) {
  const env = {};
  for (const k of [...SPAWN_ENV_BASE, 'SSH_AUTH_SOCK', ...(platform === 'win32' ? WIN_ENV : [])]) if (typeof base[k] === 'string') env[k] = base[k];
  return env;
}
