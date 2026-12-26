import { homedir } from 'node:os';
import { SECRET_FILE_RULE_PATHS, VAULT_NAME_PREFIX } from '../secrets/files.mjs';

export const ASK_DENY_RULES = Object.freeze([
  'Bash', 'Edit', 'Write', 'NotebookEdit', 'WebFetch', 'WebSearch', 'Skill',
  'Read(//**/worca-cc.db*)',
  'Read(//**/worca.db*)',
  'Read(//**/secrets.json)',
  ...SECRET_FILE_RULE_PATHS.filter((p) => p.includes(VAULT_NAME_PREFIX)).map((p) => `Read(${p})`),
  'Read(//**/chat-marks.key)',
  'Read(//**/.env*)',
  'Read(//**/.worca-cc/settings.json)',
  'Read(//**/.worca-cc/store/**)',
  'Read(//**/.worca-cc/runs/**)',
  'Read(//**/.worca-cc/plugins/**)',
  'Read(//**/.worca-cc/tmp/**)',
  'Read(//**/.worca-cc/logs/**)',
  'Read(//**/.worca-cc/mcp/**)',
  'Read(//**/.worca-cc/skills/**)',
  'Read(~/.ssh/**)',
  'Read(~/.aws/**)',
  'Read(~/.gnupg/**)',
  'Read(~/.kube/**)',
  'Read(~/.docker/**)',
  'Read(~/.claude/**)',
  'Read(~/.netrc)',
  'Read(~/.npmrc)',
  'Read(~/.config/gh/**)',
  'Read(//proc/**)',
  'Read(//**/proxy-login.json*)',
  'Read(//run/secrets/**)',
  'Read(//var/run/secrets/**)',
  'Read(//worca/egress/**)',
]);

export const RUN_READ_DENY_RULES = Object.freeze(ASK_DENY_RULES.filter((r) => !/\.worca-cc\/(store|runs)\//.test(r)));

const OTHER_TMP_DIRS = Object.freeze(['agent-gen', 'ask', 'chat-selftest', 'classifier', 'codex-roles', 'copilot', 'cursor-prompts', 'docker-fake', 'e2b-fake',
  'gemini', 'goose', 'guide-check', 'night', 'opencode', 'pinpoint', 'pr-comment-check', 'qwen', 'skills', 'workflow-tests']);

export const REQUIREMENTS_READ_DENY_RULES = Object.freeze([
  ...ASK_DENY_RULES.filter((r) => r !== 'Read(//**/.worca-cc/tmp/**)'),
  ...OTHER_TMP_DIRS.map((d) => `Read(//**/.worca-cc/tmp/${d}/**)`),
  'Read(//**/.worca-cc/requirements/**)',
  'Read(//**/.worca-cc/ask/**)',
  'Read(~/.git-credentials)',
  'Read(~/.config/**)',
  'Read(~/.azure/**)',
  'Read(~/AppData/**)',
]);

const READ_RULE = /^Read\((.+)\)$/;
export const toPosix = (p) => String(p).replace(/\\/g, '/');
const rooted = (p) => {
  const s = toPosix(p).replace(/^\/\/[?.]\/UNC\//i, '//').replace(/^\/\/[?.]\/(?=[A-Za-z]:\/)/, '');
  return /^[A-Za-z]:\//.test(s) ? `/${s}` : s;
};

export function askDenyGlobs({ rules = ASK_DENY_RULES, home = homedir() } = {}) {
  const base = rooted(home).replace(/\/+$/, '');
  const out = [];
  for (const rule of rules) {
    const m = READ_RULE.exec(rule);
    if (!m) continue;
    if (m[1].startsWith('//')) out.push({ rule, glob: m[1].slice(1) });
    else if (m[1].startsWith('~/')) out.push({ rule, glob: `${base}/${m[1].slice(2)}` });
  }
  return out;
}

const LIT = 0, ONE = 1, STAR = 2, ANY = 3, DIRS = 4, TAIL = 5;
function globTokens(g) {
  const out = [];
  for (let i = 0; i < g.length; i += 1) {
    if (g.startsWith('/**/', i)) { out.push({ t: LIT, c: '/' }, { t: DIRS }); i += 3; continue; }
    if (g.startsWith('/**', i) && i + 3 === g.length) { out.push({ t: TAIL }); i += 2; continue; }
    if (g.startsWith('**', i)) { out.push({ t: ANY }); i += 1; continue; }
    const c = g[i];
    out.push(c === '*' ? { t: STAR } : c === '?' ? { t: ONE } : { t: LIT, c });
  }
  return out;
}

function foldUnit(c) {
  const u = c.toUpperCase();
  if (u.length !== 1) return c;
  return c.charCodeAt(0) >= 128 && u.charCodeAt(0) < 128 ? c : u;
}
const foldCase = (s) => { let out = ''; for (let i = 0; i < s.length; i += 1) out += foldUnit(s[i]); return out; };

// Why: Ignore case where the file system does: a case-exact match would let .ENV past the rule for .env.
export function globMatcher(glob, { caseInsensitive = process.platform === 'darwin' || process.platform === 'win32' } = {}) {
  const fold = caseInsensitive ? foldCase : (s) => s;
  const toks = globTokens(fold(String(glob)));
  const T = toks.length;
  const mark = new Int32Array(2 * T + 1);
  let gen = 0;
  const add = (set, s) => {
    if (mark[s] === gen) return;
    mark[s] = gen;
    set.push(s);
    if (s > T) { if (toks[s - T - 1].t === TAIL) add(set, T); return; }
    if (s === T) return;
    const t = toks[s].t;
    if (t === STAR || t === ANY || t === TAIL) add(set, s + 1);
    else if (t === DIRS) { add(set, s + 1); add(set, T + 1 + s); }
  };
  return {
    test(path) {
      const s = fold(String(path));
      gen += 1;
      let cur = [];
      add(cur, 0);
      for (let k = 0; k < s.length && cur.length; k += 1) {
        const c = s[k];
        gen += 1;
        const next = [];
        for (const st of cur) {
          if (st === T) continue;
          if (st > T) {
            const i = st - T - 1;
            add(next, st);
            if (toks[i].t === DIRS && c === '/') add(next, i + 1);
            continue;
          }
          const tk = toks[st];
          if (tk.t === LIT) { if (c === tk.c) add(next, st + 1); }
          else if (tk.t === ONE) { if (c !== '/') add(next, st + 1); }
          else if (tk.t === STAR) { if (c !== '/') add(next, st); }
          else if (tk.t === ANY) add(next, st);
          else if (tk.t === TAIL) { if (c === '/') add(next, T + 1 + st); }
        }
        cur = next;
      }
      return cur.includes(T);
    },
  };
}

const cache = new Map();
function compiled(rules, home) {
  const key = `${home}\u0000${rules.join('\u0000')}`;
  if (!cache.has(key)) cache.set(key, askDenyGlobs({ rules, home }).map(({ rule, glob }) => ({ rule, re: globMatcher(glob) })));
  return cache.get(key);
}

export function askPathDenied(absPath, { rules = ASK_DENY_RULES, home = homedir() } = {}) {
  const p = rooted(absPath);
  for (const { rule, re } of compiled(rules, home)) if (re.test(p)) return rule;
  return null;
}
