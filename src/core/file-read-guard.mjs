// Why: Claude Code also reads paths its allow list does not name, so only this hook confines a read.
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { q as quoteFailClosed, below } from './design/write-guard.mjs';

// Why: Backslashes of a Windows path may not survive the hook's shell, and a hook that cannot start blocks nothing.
const q = (s) => JSON.stringify(String(s).replaceAll('\\', '/'));

function cliPath() {
  const p = fileURLToPath(new URL('./file-read-guard-cli.mjs', import.meta.url));
  try { return realpathSync.native(p); } catch { return p; }
}

export function readGuardHookEntry(allowedPath, { log = null } = {}) {
  if (allowedPath && typeof allowedPath === 'object') return readScopeHookEntry(allowedPath);
  if (typeof allowedPath !== 'string' || !path.isAbsolute(allowedPath)) throw new Error('readGuardHookEntry: the allowed file must be an absolute path');
  if (log != null && (typeof log !== 'string' || !path.isAbsolute(log))) throw new Error('readGuardHookEntry: the decision log must be an absolute path');
  const args = [process.execPath, cliPath(), allowedPath, ...(log ? [log] : [])];
  return { matcher: '*', hooks: [{ type: 'command', command: args.map(q).join(' ') }] };
}

const SCOPE_READ_TOOLS = ['Read', 'Grep', 'Glob', 'LS', 'NotebookRead'];
// Why: These read files without a path the hook can judge, so the scope refuses every call.
const SCOPE_REFUSED_TOOLS = ['Bash', 'BashOutput', 'Skill', 'WebFetch', 'mcp__.*'];
export const READ_SCOPE_MATCHER = [...SCOPE_READ_TOOLS, ...SCOPE_REFUSED_TOOLS].join('|');
const SCOPE_OTHER_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Task', 'Agent', 'TodoWrite'];

export function readScopeHolds(tool) {
  const name = String(tool ?? '').replace(/\(.*$/s, '').trim();
  return SCOPE_READ_TOOLS.includes(name) || SCOPE_OTHER_TOOLS.includes(name);
}

// Why: Claude Code opens a file named @path in a prompt before any tool call, so no hook sees that read. The @ is
// replaced, not followed by a mark: a mark becomes part of the path, and a file can have that name.
export const literalMentions = (prompt) => String(prompt ?? '').replace(/(?<![\x21-\x7e\p{L}\p{N}])@/gu, '\uff20');

export function readScopeOver(dirs) {
  return { allowedDirs: [...new Set((Array.isArray(dirs) ? dirs : []).filter((d) => typeof d === 'string' && d))] };
}

function readScopeHookEntry({ allowedDirs }) {
  const usable = (d) => typeof d === 'string' && path.isAbsolute(d) && lexicalPath(d) !== null && !/^([a-z]:)?\/$/.test(lexicalPath(d));
  if (!Array.isArray(allowedDirs) || !allowedDirs.length || !allowedDirs.every(usable)) {
    throw new Error('readGuardHookEntry: allowedDirs must be a non-empty array of absolute paths, none of them the root');
  }
  const qq = (s) => q(s).replace(/[$`]/g, '\\$&');
  return { matcher: READ_SCOPE_MATCHER, hooks: [{ type: 'command', command: `${[process.execPath, cliPath(), '--within', ...allowedDirs].map(qq).join(' ')} || exit 2` }] };
}

const defaultReal = (p) => realpathSync.native(p);
const ONLY = 'file-read guard: this read may open only the attached file.';

export function lexicalPath(p, { platform = process.platform } = {}) {
  if (typeof p !== 'string' || !p || p.includes('\0')) return null;
  if (platform === 'win32') {
    let s = p.replaceAll('\\', '/');
    if (/^\/[a-zA-Z]\//.test(s)) s = `${s[1]}:${s.slice(2)}`;
    if (!/^[a-zA-Z]:\//.test(s) || s.split('/').includes('..')) return null;
    return path.win32.normalize(s).replaceAll('\\', '/').toLowerCase();
  }
  if (!p.startsWith('/') || p.split('/').includes('..')) return null;
  return path.posix.normalize(p);
}

export const nativeOf = (p, platform) => (platform === 'win32' && /^[/\\][a-zA-Z][/\\]/.test(p) ? `${p[1]}:${p.slice(2)}` : p);

export function evaluateFileRead(payload, allowedPath, { platform = process.platform, real = defaultReal } = {}) {
  const tool = payload && typeof payload.tool_name === 'string' ? payload.tool_name : '';
  if (tool !== 'Read') return `file-read guard: only Read of the attached file is allowed here (${tool || 'an unknown tool'} refused).`;
  const fp = payload.tool_input && payload.tool_input.file_path;
  const candidate = lexicalPath(fp, { platform });
  const allowed = lexicalPath(allowedPath, { platform });
  if (!candidate || !allowed) return ONLY;
  let allowedReal;
  try { allowedReal = lexicalPath(real(allowedPath), { platform }); } catch { return ONLY; }
  if (!allowedReal || (candidate !== allowed && candidate !== allowedReal)) return ONLY;
  let candidateReal;
  try { candidateReal = lexicalPath(real(nativeOf(fp, platform)), { platform }); } catch { return ONLY; }
  return candidateReal && candidateReal === allowedReal ? null : ONLY;
}

const rootsValid = (roots) => Array.isArray(roots) && roots.length > 0
  && roots.every((r) => typeof r === 'string' && path.isAbsolute(r) && lexicalPath(r) !== null);

export function readRootsHookEntry(roots) {
  if (!rootsValid(roots)) throw new Error('readRootsHookEntry: roots must be a non-empty array of absolute paths');
  const args = [process.execPath, cliPath(), '--roots', ...roots];
  return { matcher: 'Read|Glob', hooks: [{ type: 'command', command: `${args.map(quoteFailClosed).join(' ')} || exit 2` }] };
}

const inside = (p, root) => p === root || below(p, root) !== null;

export function evaluateReadRoots(payload, roots, { platform = process.platform, real = defaultReal } = {}) {
  const names = Array.isArray(roots) ? roots.filter((r) => typeof r === 'string' && r) : [];
  const no = names.length ? `file-read guard: reads may go only inside ${names.join(', ')}.` : 'file-read guard: no folder is open for reading here, so this read is refused.';
  if (!payload || typeof payload !== 'object') return no;
  const tool = typeof payload.tool_name === 'string' ? payload.tool_name : '';
  const input = payload.tool_input && typeof payload.tool_input === 'object' ? payload.tool_input : null;
  if (!input) return no;
  let fp;
  if (tool === 'Read') fp = input.file_path;
  else if (tool === 'Glob') {
    const pattern = typeof input.pattern === 'string' ? input.pattern : '';
    if (/^([/\\~]|[a-zA-Z]:)/.test(pattern) || pattern.includes('..') || pattern.includes('\\') || /[{[][^}\]]*[./]/.test(pattern)) return no;
    fp = input.path === undefined || input.path === null || input.path === '' ? payload.cwd : input.path;
  } else return no;
  const candidate = lexicalPath(fp, { platform });
  if (!candidate) return no;
  const spellings = [];
  for (const r of names) {
    if (!lexicalPath(r, { platform })) continue;
    let realRoot;
    try { realRoot = lexicalPath(real(nativeOf(r, platform)), { platform }); } catch { continue; }
    if (realRoot) spellings.push({ realRoot });
  }
  if (!spellings.length) return no;
  let target;
  try { target = lexicalPath(real(nativeOf(fp, platform)), { platform }); } catch { return no; }
  return target && spellings.some(({ realRoot }) => inside(target, realRoot)) ? null : no;
}

export function realTarget(fp, { platform, real, lstat }) {
  const P = platform === 'win32' ? path.win32 : path.posix;
  let at = nativeOf(fp, platform);
  const tail = [];
  for (;;) {
    try { lstat(at); break; } catch (e) {
      if (!e || (e.code !== 'ENOENT' && e.code !== 'ENOTDIR')) return null;
    }
    const up = P.dirname(at);
    if (up === at) return null;
    tail.unshift(P.basename(at));
    at = up;
  }
  let base;
  try { base = real(at); } catch { return null; }
  return lexicalPath(tail.length ? P.join(base, ...tail) : base, { platform });
}

const SCOPE_PATH_FIELD = { Read: 'file_path', NotebookRead: 'notebook_path', LS: 'path', Grep: 'path', Glob: 'path' };
const SCOPE_CWD_DEFAULT = new Set(['LS', 'Grep', 'Glob']);
const SCOPE_PATTERN_FIELD = { Glob: 'pattern', Grep: 'glob' };
const hasDotDot = (p) => /(^|[\\/{,])\.\.([\\/},]|$)/.test(p);
const patternOk = (p) => typeof p === 'string' && p !== '' && !p.includes('\0') && !/^([\\/~]|[a-zA-Z]:)/.test(p) && !hasDotDot(p);
const within = (p, dir) => p === dir || p.startsWith(dir.endsWith('/') ? dir : `${dir}/`);

function scopeReadings(p, cwd, { platform, home }) {
  if (typeof p !== 'string' || !p || p !== p.trim() || p.includes('\0') || hasDotDot(p)) return null;
  const P = platform === 'win32' ? path.win32 : path.posix;
  if (lexicalPath(p, { platform })) return [p];
  const out = [];
  if (p[0] === '~') {
    if ((p.length > 1 && p[1] !== '/' && p[1] !== '\\') || typeof home !== 'string' || !lexicalPath(home, { platform })) return null;
    out.push(P.join(home, p.slice(1)));
  } else if (P.isAbsolute(p)) return null;
  if (!cwd) return null;
  out.push(P.join(cwd, p));
  return out;
}

export function evaluateScopedRead(payload, allowedDirs, { platform = process.platform, real = defaultReal, lstat = lstatSync, home = homedir() } = {}) {
  const tool = payload && typeof payload === 'object' && typeof payload.tool_name === 'string' ? payload.tool_name : '';
  const field = Object.hasOwn(SCOPE_PATH_FIELD, tool) ? SCOPE_PATH_FIELD[tool] : null;
  if (!field) return `read scope: this run's file reads stay inside its own folders, so ${tool || 'an unknown tool'} is refused here. Use ${SCOPE_READ_TOOLS.slice(0, 3).join(', ')}.`;
  const names = Array.isArray(allowedDirs) ? allowedDirs.filter((d) => typeof d === 'string' && d) : [];
  const no = names.length
    ? `read scope: this run may read and search only inside ${names.join(', ')}. Use a path inside one of them, with no ".." step, and a relative file pattern.`
    : 'read scope: no folder is open for reading here, so this call is refused.';
  const input = payload.tool_input;
  if (!input || typeof input !== 'object' || Array.isArray(input)) return no;
  const dirs = [];
  for (const d of names) {
    const server = lexicalPath(d, { platform });
    if (!server) continue;
    try { const realDir = lexicalPath(real(d), { platform }); if (realDir) dirs.push({ server, realDir }); } catch {}
  }
  if (!dirs.length) return no;
  const pattern = SCOPE_PATTERN_FIELD[tool];
  if (pattern && (tool === 'Glob' || input[pattern] != null) && !patternOk(input[pattern])) return no;
  const cwd = lexicalPath(payload.cwd, { platform }) ? payload.cwd : null;
  let p = input[field];
  if ((p == null || p === '') && SCOPE_CWD_DEFAULT.has(tool)) p = cwd;
  const readings = scopeReadings(p, cwd, { platform, home });
  if (!readings) return no;
  for (const r of readings) {
    const candidate = lexicalPath(r, { platform });
    if (!candidate || !dirs.some((d) => within(candidate, d.server) || within(candidate, d.realDir))) return no;
    const target = realTarget(r, { platform, real, lstat });
    if (!target || !dirs.some((d) => within(target, d.realDir))) return no;
  }
  return null;
}

const str = (v) => (typeof v === 'string' ? v : null);

export function decisionEntry(payload, reason) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const id = str(p.tool_use_id);
  return { tool: str(p.tool_name), path: str(p.tool_input && p.tool_input.file_path), decision: reason ? 'deny' : 'allow', ...(id ? { id } : {}) };
}

const parseDecision = (l) => {
  if (l && typeof l === 'object') return l;
  try { const d = JSON.parse(String(l)); return d && typeof d === 'object' ? d : null; } catch { return null; }
};

export function readGuardDecisions(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch { return []; }
  return text.split('\n').filter((l) => l.trim()).map(parseDecision).filter(Boolean);
}

export function toolCalls(events) {
  const out = [];
  for (const e of Array.isArray(events) ? events : []) {
    if (!e || typeof e !== 'object') continue;
    if (e.type === 'tool' && Array.isArray(e.calls)) {
      for (const c of e.calls) out.push({ name: c && c.name, input: c && c.input, id: c && c.toolUseId });
      continue;
    }
    const raw = e.raw && typeof e.raw === 'object' ? e.raw : e;
    if (raw.type !== 'assistant' || !raw.message || !Array.isArray(raw.message.content)) continue;
    for (const c of raw.message.content) if (c && c.type === 'tool_use') out.push({ name: c.name, input: c.input, id: c.id });
  }
  return out;
}

export function guardDecisionsCover(events, logLines) {
  const decisions = (Array.isArray(logLines) ? logLines : []).map(parseDecision).filter(Boolean);
  const used = new Set();
  for (const call of toolCalls(events)) {
    const path_ = call.input && typeof call.input.file_path === 'string' ? call.input.file_path : null;
    const i = decisions.findIndex((d, k) => !used.has(k) && typeof call.name === 'string' && d.tool === call.name
      && (d.id && call.id ? d.id === call.id : (d.path ?? null) === path_));
    if (i < 0) return false;
    used.add(i);
  }
  return true;
}
