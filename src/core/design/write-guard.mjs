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

export const q = (s) => JSON.stringify(String(s).replaceAll('\\', '/')).replace(/[$`]/g, '\\$&');

function cliPath() {
  const p = fileURLToPath(new URL('./write-guard-cli.mjs', import.meta.url));
  try { return realpathSync.native(p); } catch { return p; }
}

export function writeGuardHookEntry(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const list = (v) => (v === undefined ? [] : v);
  const dirs = list(o.allowedDirs); const files = list(o.allowedFiles);
  const absolute = (a) => Array.isArray(a) && a.every((d) => typeof d === 'string' && path.isAbsolute(d) && lexicalPath(d) !== null);
  if (!absolute(dirs) || !absolute(files) || !(dirs.length + files.length)) {
    throw new Error('writeGuardHookEntry: allowedDirs or allowedFiles must be a non-empty array of absolute paths');
  }
  const args = [process.execPath, cliPath(), ...dirs, ...files.flatMap((f) => ['--file', f])];
  return { matcher: WRITE_GUARD_MATCHER, hooks: [{ type: 'command', command: `${args.map(q).join(' ')} || exit 2` }] };
}

const defaultReal = (p) => realpathSync.native(p);

const named = (a) => (Array.isArray(a) ? a.filter((d) => typeof d === 'string' && d) : []);

function refusal(allowedDirs, allowedFiles) {
  const names = named(allowedDirs); const files = named(allowedFiles);
  if (!names.length && files.length) return `${HEAD}writes may go only to ${files.join(', ')}.`;
  if (!names.length) return `${HEAD}no folder is open for writing here, so this write is refused.`;
  const also = files.length ? `, or to ${files.join(', ')}` : '';
  return `${HEAD}writes may go only to files inside ${names.join(', ')}${also}, and never into a name starting with a dot there (only a first-level .asks folder is allowed), nor into a CLAUDE.md, CLAUDE.local.md or AGENTS.md.`;
}

export function below(p, base) {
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

function fileAllowed(fp, files, opts) {
  const P = opts.platform === 'win32' ? path.win32 : path.posix;
  const candidate = lexicalPath(fp, { platform: opts.platform });
  if (!candidate || !remainderOk(P.basename(candidate), opts.platform)) return false;
  const target = realTarget(fp, opts);
  if (target === null) return false;
  const hit = files.some((f) => lexicalPath(f, { platform: opts.platform }) && realTarget(f, opts) === target);
  if (!hit) return false;
  let st;
  try { st = opts.lstat(nativeOf(fp, opts.platform)); } catch (e) { return !!e && (e.code === 'ENOENT' || e.code === 'ENOTDIR'); }
  return !(st && typeof st.isSymbolicLink === 'function' && st.isSymbolicLink());
}

export function evaluateWrite(payload, allowedDirs, { allowedFiles = [], platform = process.platform, real = defaultReal, lstat = lstatSync } = {}) {
  const tool = payload && typeof payload === 'object' && typeof payload.tool_name === 'string' ? payload.tool_name : '';
  if (!WRITE_TOOLS.includes(tool)) return `${HEAD}only Write, Edit, MultiEdit and NotebookEdit are decided here (${tool || 'an unknown tool'} refused).`;
  const no = refusal(allowedDirs, allowedFiles);
  const input = payload.tool_input;
  if (!input || typeof input !== 'object') return no;
  const fields = PATH_FIELDS.filter((k) => Object.hasOwn(input, k));
  if (!fields.length) return no;
  const dirs = dirSpellings(allowedDirs, platform, real);
  const files = named(allowedFiles);
  if (!dirs.length && !files.length) return no;
  const opts = { platform, real, lstat };
  return fields.every((k) => (dirs.length && pathAllowed(input[k], dirs, opts)) || (files.length && fileAllowed(input[k], files, opts))) ? null : no;
}
