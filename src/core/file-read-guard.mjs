// Why: Claude Code also reads paths its allow list does not name, so only this hook confines a read.
import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// The write guard imports this module's path helpers; this one takes its quoting and its segment-bounded `below` back.
// Both are used only at call time, so the import cycle is harmless.
import { q as quoteFailClosed, below } from './design/write-guard.mjs';

// Why: Backslashes of a Windows path may not survive the hook's shell, and a hook that cannot start blocks nothing.
const q = (s) => JSON.stringify(String(s).replaceAll('\\', '/'));

function cliPath() {
  const p = fileURLToPath(new URL('./file-read-guard-cli.mjs', import.meta.url));
  try { return realpathSync.native(p); } catch { return p; }
}

export function readGuardHookEntry(allowedPath, { log = null } = {}) {
  if (typeof allowedPath !== 'string' || !path.isAbsolute(allowedPath)) throw new Error('readGuardHookEntry: the allowed file must be an absolute path');
  if (log != null && (typeof log !== 'string' || !path.isAbsolute(log))) throw new Error('readGuardHookEntry: the decision log must be an absolute path');
  const args = [process.execPath, cliPath(), allowedPath, ...(log ? [log] : [])];
  return { matcher: '*', hooks: [{ type: 'command', command: args.map(q).join(' ') }] };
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

// ---- Folder-roots mode: a locked-down step (graph/agent-lockdown.mjs) may Read and Glob only inside its roots. ----

const rootsValid = (roots) => Array.isArray(roots) && roots.length > 0
  && roots.every((r) => typeof r === 'string' && path.isAbsolute(r) && lexicalPath(r) !== null);

/** The PreToolUse entry of a locked step's reads: matcher `Read|Glob`, the CLI in `--roots` mode given every root. It is
 *  fail-closed like the write guard (` || exit 2`, `$` and backtick escaped). Throws on an empty or non-absolute list:
 *  an empty list never means "no read guard". */
export function readRootsHookEntry(roots) {
  if (!rootsValid(roots)) throw new Error('readRootsHookEntry: roots must be a non-empty array of absolute paths');
  const args = [process.execPath, cliPath(), '--roots', ...roots];
  return { matcher: 'Read|Glob', hooks: [{ type: 'command', command: `${args.map(quoteFailClosed).join(' ')} || exit 2` }] };
}

const inside = (p, root) => p === root || below(p, root) !== null;

/**
 * The pure decision of the roots mode: null allows; a string refuses. A Read's `file_path`, or a Glob's `path` (absent:
 * the payload's `cwd`), followed through links, must be inside a root's real path (so either spelling of a root works,
 * macOS /var and /private/var, and a link inside a root that points out is refused). A Glob pattern that is absolute,
 * holds `..` anywhere, holds a brace or bracket group with a dot or a slash in it (`.{.,}` and `[.][.]` spell a `..`
 * step), or holds a backslash (`\\.\\.` is an escaped `..` step, and on Windows a backslash is a separator) is refused: it
 * could walk out of the path it is given. A path that cannot be resolved is refused.
 */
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
