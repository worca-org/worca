import { rmSync } from 'node:fs';
import { stat, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { withGitConfig } from './git-guard.mjs';
import { gitPlace } from './git-pointer.mjs';
import { runGit } from './git-run.mjs';
import { onExit } from './on-exit.mjs';
import { copyRegularFile } from './regular-file.mjs';

// Why: A live git can hold index.lock for minutes (a slow pre-commit hook): taking it breaks its commit.
export const STALE_INDEX_LOCK_MS = 10 * 60_000;

// Why: With the guard on, a checkout whose config it refuses would keep its stale locks for good.
async function gitOut(cwd, args) {
  const r = await runGit(cwd, args, { kill: 'close', guard: false });
  return r.ok ? r.stdout : null;
}

async function gitLockPaths(cwd) {
  const ref = (await gitOut(cwd, ['symbolic-ref', '-q', 'HEAD']))?.trim();
  const locks = [['index', 'index.lock'], ['HEAD', 'HEAD.lock'],
    ...(ref ? [['branch ref', `${ref}.lock`]] : []), ['packed-refs', 'packed-refs.lock']];
  const out = await gitOut(cwd, ['rev-parse', ...locks.flatMap(([, name]) => ['--git-path', name])]);
  const paths = out === null ? [] : out.split('\n').slice(0, locks.length);
  if (paths.length !== locks.length || paths.some((p) => !p)) return [];
  return locks.map(([kind], i) => ({ kind, path: resolve(cwd, paths[i]) }));
}

export async function clearStaleGitLocks(cwd, { maxAgeMs = STALE_INDEX_LOCK_MS } = {}) {
  const removed = [];
  for (const { kind, path } of await gitLockPaths(cwd)) {
    let st;
    try { st = await stat(path); } catch { continue; }
    const ageMs = Date.now() - st.mtimeMs;
    if (ageMs < maxAgeMs) continue;
    try { await unlink(path); } catch (err) { if (err.code !== 'ENOENT') continue; }
    removed.push({ kind, path, ageMs });
  }
  return removed;
}

const held = new Set();
const letGo = (files) => { held.delete(files); for (const file of files) try { rmSync(file, { force: true }); } catch {} };
onExit(() => { for (const files of held) letGo(files); });

export async function onIndexCopy(dir, copy, work) {
  let index;
  try { index = join(gitPlace(dir).gitDir, 'index'); } catch { return work(null); }
  const lock = `${index}.lock`;
  const hold = () => writeFile(lock, '', { flag: 'wx' }).then(() => null, (err) => err);
  let failed = await hold();
  const cleared = failed?.code === 'EEXIST' ? await clearStaleGitLocks(dir) : [];
  if (cleared.length) failed = await hold();
  const said = (res) => (cleared.length ? { ...res, clearedLocks: [...cleared, ...(res.clearedLocks ?? [])] } : res);
  const refused = (message) => said({ ok: false, step: 'add', message, fromStderr: false });
  if (failed) return refused(failed.code === 'EEXIST' ? `another git is at work there, it holds ${lock}` : failed.message);
  const mine = [lock, copy];
  held.add(mine);
  try {
    try {
      await copyRegularFile(index, copy, { keepTime: true, follow: true, exclusive: true });
    } catch (err) { if (err.code !== 'ENOENT') return refused(err.message); }
    return said(await work(withGitConfig({ ...process.env, GIT_INDEX_FILE: copy }, [['core.splitIndex', 'false']])));
  } finally { letGo(mine); }
}

export function gitBusyError(text) {
  const lock = /Unable to create '([^'\n]+\.lock)': File exists/.exec(String(text ?? ''))?.[1];
  return lock ? Object.assign(new Error(`Another git is at work there: it holds ${lock}. Try again when it is done. If no git is running, delete that file.`), { code: 'GIT_BUSY' }) : null;
}

export function staleGitLockNote({ kind, path, ageMs }) {
  return `removed a stale git ${kind} lock (${Math.round(ageMs / 60_000)} min old, left by a killed git process): ${path}`;
}
