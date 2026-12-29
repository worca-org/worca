// src/core/requirements/covered-repos.mjs
// The GitHub repositories a project or workspace covers: the github.com remotes (every remote, not only origin) of
// the scope's checkouts. The GitHub import and export offer these and refuse any other repository.
import { createHash } from 'node:crypto';
import { listProjects } from '../projects.mjs';
import { workspaceTarget } from '../ask/workflow-deps.mjs';
import { listRemotes } from '../git-info.mjs';
import { RequirementsError } from './spec.mjs';

const TTL_MS = 60_000;
const MAX_MEMBERS = 50;
const MAX_REPOS = 100;

const cache = new Map();   // `${type}:${key}` → { at, value }

/** Tests: forget every cached answer. */
export function _resetCoveredRepos() { cache.clear(); }

/** The github.com slugs of one checkout's remotes; a failed read is no repositories. Never throws. */
async function reposOfDir(dir, d) {
  if (!dir) return [];
  try {
    const r = await (d.listRemotes || listRemotes)(dir);
    if (!r?.ok) return [];
    return (r.remotes || []).filter((x) => x && x.forge === 'github' && x.host === 'github.com' && x.slug).map((x) => x.slug);
  } catch { return []; }
}

async function checkoutDirs(scope, d) {
  if (scope.type === 'workspace') {
    const ws = await (d.workspaceTarget || workspaceTarget)(scope.key);
    return (ws?.members || []).slice(0, MAX_MEMBERS).map((m) => m?.projectDir);
  }
  const p = ((await (d.listProjects || listProjects)()) || []).find((x) => x && x.key === scope.key);
  return p ? [p.path] : [];
}

/**
 * The covered repositories of a scope ({ type, key }): 'owner/repo' as the remote writes it, deduped
 * case-insensitively (the first spelling is kept), at most 100, plus how many checkouts were read.
 * Cached per scope for 60 s. Never throws.
 */
export async function coveredRepos(scope, d = {}) {
  const ck = `${scope?.type}:${scope?.key}`;
  const hit = cache.get(ck);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  let value = { repos: [], checkouts: 0 };
  try {
    const dirs = (await checkoutDirs(scope || {}, d)).filter(Boolean);
    const lists = await Promise.all(dirs.map((dir) => reposOfDir(dir, d)));
    const seen = new Set();
    const repos = [];
    for (const slug of lists.flat()) {
      const k = slug.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      repos.push(slug);
    }
    value = { repos: repos.slice(0, MAX_REPOS), checkouts: dirs.length };
  } catch { /* an unreadable scope covers nothing */ }
  cache.set(ck, { at: Date.now(), value });
  return value;
}

/** Whether `slug` is one of `repos`, ignoring case (forge.mjs sameRepo). */
export function isCovered(repos, slug) {
  const k = String(slug || '').toLowerCase();
  return !!k && (repos || []).some((r) => String(r).toLowerCase() === k);
}

/** A short key for a covered set: the same repositories in any order or case give the same key. */
export function onlyKey(repos) {
  const sorted = (repos || []).map((r) => String(r).toLowerCase()).sort();
  return createHash('sha256').update(sorted.join(',')).digest('hex').slice(0, 16);
}

export function notCoveredError(slug, scope) {
  const workspace = scope?.type === 'workspace';
  return new RequirementsError('BAD_REQUEST',
    `${slug} is not a repository this ${workspace ? 'workspace' : 'project'} covers. Worca offers the repositories named in the ${workspace ? "projects' " : "project's "}git remotes.`,
    { notCovered: true, repo: slug });
}
