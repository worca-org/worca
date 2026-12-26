import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lexicalPath, nativeOf } from '../file-read-guard.mjs';
import { WINDOWS_RESERVED } from './ids.mjs';

export const WRITE_GUARD_MATCHER = 'Write|Edit|MultiEdit|NotebookEdit';
const WRITE_TOOLS = WRITE_GUARD_MATCHER.split('|');
const PATH_FIELDS = ['file_path', 'notebook_path'];
const HEAD = 'design write guard: ';
const MEMORY_FILES = new Set(['claude.md', 'claude.local.md', 'agents.md']);
const SHORT_NAME = /^[^~.]{1,6}~\d+(\.[^.]{0,3})?$/i;

const q = (s) => JSON.stringify(String(s).replaceAll('\\', '/')).replace(/[$`]/g, '\\$&');

function cliPath() {
  const p = fileURLToPath(new URL('./write-guard-cli.mjs', import.meta.url));
  try { return realpathSync.native(p); } catch { return p; }
}

export function writeGuardHookEntry(opts) {
  const dirs = opts && typeof opts === 'object' ? opts.allowedDirs : undefined;
  if (!Array.isArray(dirs) || !dirs.length || !dirs.every((d) => typeof d === 'string' && path.isAbsolute(d) && lexicalPath(d) !== null)) {
    throw new Error('writeGuardHookEntry: allowedDirs must be a non-empty array of absolute paths');
  }
  return { matcher: WRITE_GUARD_MATCHER, hooks: [{ type: 'command', command: `${[process.execPath, cliPath(), ...dirs].map(q).join(' ')} || exit 2` }] };
}

const defaultReal = (p) => realpathSync.native(p);

function refusal(allowedDirs) {
  const names = Array.isArray(allowedDirs) ? allowedDirs.filter((d) => typeof d === 'string' && d) : [];
  if (!names.length) return `${HEAD}no folder is open for writing here, so this write is refused.`;
  return `${HEAD}writes may go only to files inside ${names.join(', ')}, and never into a name starting with a dot there (only a first-level .asks folder is allowed), nor into a CLAUDE.md, CLAUDE.local.md or AGENTS.md.`;
}

function below(p, base) {
  const b = base.endsWith('/') ? base : `${base}/`;
  return p.length > b.length && p.startsWith(b) ? p.slice(b.length) : null;
}

function remainderOk(rest, platform) {
  if (rest == null) return false;
  const segs = rest.split('/');
  return segs.every((s, i) => {
    if (!s) return false;
    if (s.startsWith('.') && !(i === 0 && s === '.asks' && segs.length > 1)) return false;
    if (MEMORY_FILES.has(s.toLowerCase())) return false;
    if (platform !== 'win32') return true;
    return !/[. ]$/.test(s) && !s.includes(':') && !WINDOWS_RESERVED.test(s.split('.')[0].trimEnd()) && !SHORT_NAME.test(s);
  });
}

function dirSpellings(allowedDirs, platform, real) {
  if (!Array.isArray(allowedDirs)) return [];
  const out = [];
  for (const d of allowedDirs) {
    const server = lexicalPath(d, { platform });
    if (!server) continue;
    let realDir;
    try { realDir = lexicalPath(real(d), { platform }); } catch { continue; }
    if (realDir) out.push({ server, realDir });
  }
  return out;
}

function realTarget(fp, { platform, real, lstat }) {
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

function pathAllowed(fp, dirs, opts) {
  const candidate = lexicalPath(fp, { platform: opts.platform });
  if (!candidate) return false;
  const matching = dirs.filter(({ server, realDir }) => remainderOk(below(candidate, server), opts.platform)
    || remainderOk(below(candidate, realDir), opts.platform));
  if (!matching.length) return false;
  const target = realTarget(fp, opts);
  return target !== null && matching.some(({ realDir }) => remainderOk(below(target, realDir), opts.platform));
}

export function evaluateWrite(payload, allowedDirs, { platform = process.platform, real = defaultReal, lstat = lstatSync } = {}) {
  const tool = payload && typeof payload === 'object' && typeof payload.tool_name === 'string' ? payload.tool_name : '';
  if (!WRITE_TOOLS.includes(tool)) return `${HEAD}only Write, Edit, MultiEdit and NotebookEdit are decided here (${tool || 'an unknown tool'} refused).`;
  const no = refusal(allowedDirs);
  const input = payload.tool_input;
  if (!input || typeof input !== 'object') return no;
  const fields = PATH_FIELDS.filter((k) => Object.hasOwn(input, k));
  if (!fields.length) return no;
  const dirs = dirSpellings(allowedDirs, platform, real);
  if (!dirs.length) return no;
  // Why: Every path field must pass: with some(), one allowed path would let another write anywhere.
  return fields.every((k) => pathAllowed(input[k], dirs, { platform, real, lstat })) ? null : no;
}
