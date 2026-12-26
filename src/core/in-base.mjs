import { gitAvailable, gitMissingResult } from './git-available.mjs';
import { scopedRefTips, parseRefTips } from './git-info.mjs';
import { runGit } from './git-run.mjs';

const CACHE_MAX = 2000;
const cache = new Map();
const realRun = (args, cwd) => runGit(cwd, args, { timeout: 10_000, kill: 'close', guard: false, env: { GIT_NO_LAZY_FETCH: '1' } });
let runner = realRun;
const run = (args, cwd) => (gitAvailable() ? runner(args, cwd) : gitMissingResult());

export async function workInBase({ repoDir, feature, source, startSha = null, remote = 'origin' } = {}) {
  if (!repoDir || !feature || !source || !startSha) return null;
  const base = String(source).startsWith(`${remote}/`) ? String(source).slice(remote.length + 1) : String(source);
  if (!base || base === feature) return null;
  const refs = [`refs/heads/${feature}`, `refs/heads/${base}`, `refs/remotes/${remote}/${base}`];
  const scoped = scopedRefTips(repoDir);
  let sha;
  if (scoped) {
    sha = await scoped;
    if (!sha) return null;
  } else {
    const r = await run(['for-each-ref', '--format=%(refname) %(objectname)', ...refs], repoDir);
    if (!r.ok) return null;
    sha = parseRefTips(r.stdout);
  }
  const head = sha.get(refs[0]);
  if (!head || head === startSha) return null;
  for (const ref of refs.slice(1)) {
    const b = sha.get(ref);
    if (!b) continue;
    const key = `${repoDir}\0${head}\0${b}`;
    if (!cache.has(key)) {
      const a = await run(['merge-base', '--is-ancestor', head, b], repoDir);
      if (!a.ok && a.code !== 1) continue;
      if (cache.size >= CACHE_MAX) cache.clear();
      cache.set(key, a.ok);
    }
    if (cache.get(key)) return { base };
  }
  return null;
}

export const _testing = {
  runner: () => runner,
  setRunner(fn) { runner = fn; },
  reset() { runner = realRun; cache.clear(); },
};
