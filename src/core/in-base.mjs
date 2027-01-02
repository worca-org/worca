import { gitAvailable, gitMissingResult } from './git-available.mjs';
import { scopedRefTips, parseRefTips } from './git-info.mjs';
import { runGit } from './git-run.mjs';

const CACHE_MAX = 2000;
const MISSING_MS = 10 * 60_000;
const cache = new Map();
const missing = new Map();
const realRun = (args, cwd) => runGit(cwd, args, { timeout: 10_000, kill: 'close', guard: false, env: { GIT_NO_LAZY_FETCH: '1' } });
let runner = realRun;
const run = (args, cwd) => (gitAvailable() ? runner(args, cwd) : gitMissingResult());

const knownMissing = (key) => (missing.get(key) ?? 0) > Date.now();

async function noteIfMissing(key, commit, repoDir) {
  if ((await run(['cat-file', '-e', commit], repoDir)).code !== 1) return;
  if (missing.size >= CACHE_MAX) missing.clear();
  missing.set(key, Date.now() + MISSING_MS);
}

async function isIn(head, tip, repoDir) {
  const key = `${repoDir}\0${head}\0${tip}`;
  if (cache.has(key)) return cache.get(key);
  const headKey = `${repoDir}\0${head}`;
  if (knownMissing(headKey)) return false;
  const a = await run(['merge-base', '--is-ancestor', head, tip], repoDir);
  if (!a.ok && a.code !== 1) {
    if (a.code > 0) await noteIfMissing(headKey, head, repoDir);
    return false;
  }
  if (cache.size >= CACHE_MAX) cache.clear();
  cache.set(key, a.ok);
  return a.ok;
}

export async function workInBase({ repoDir, feature = null, commit = null, source, startSha = null, remote = 'origin' } = {}) {
  if (!repoDir || !(feature || commit) || !source || !startSha) return null;
  const base = String(source).startsWith(`${remote}/`) ? String(source).slice(remote.length + 1) : String(source);
  if (!base || base === feature) return null;
  const own = `refs/heads/${feature}`;
  const bases = [`refs/heads/${base}`, `refs/remotes/${remote}/${base}`];
  const scoped = scopedRefTips(repoDir);
  let sha;
  if (scoped) {
    sha = await scoped;
    if (!sha) return null;
  } else {
    const r = await run(['for-each-ref', '--format=%(refname) %(objectname)', ...(feature ? [own] : []), ...bases], repoDir);
    if (!r.ok) return null;
    sha = parseRefTips(r.stdout);
  }
  const heads = [...new Set([...(feature ? [sha.get(own)] : []), ...(commit ? [commit] : [])])];
  if (heads.some((h) => !h || h === startSha)) return null;
  for (const tip of new Set(bases.map((ref) => sha.get(ref)).filter(Boolean))) {
    let all = true;
    for (const head of heads) all = all && await isIn(head, tip, repoDir);
    if (all) return { base };
  }
  return null;
}

export const _testing = {
  runner: () => runner,
  setRunner(fn) { runner = fn; },
  reset() { runner = realRun; cache.clear(); missing.clear(); },
};
