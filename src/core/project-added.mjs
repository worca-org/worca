// src/core/project-added.mjs
// The work that follows registering a project, shared by the app (afterProjectRegistered in ui/server/clone-jobs.mjs) and
// `worca add`, so a project added from the CLI gets what the app gives it: its team metrics and team policy discovered
// at once (removing a project drops its policy cache, so a re-added project must not read "no team policy" until the
// hourly discovery), and its readiness evaluated. The readiness answer is kept in this process only: it warms the chip in
// the app, while `worca add` just runs the check.

import { discoverProject } from './metrics/sync.mjs';
import { discoverPolicy } from './policy/sync.mjs';
import { evaluateAddedProject } from './repo-readiness/projects.mjs';

// A sync throw becomes a rejection, so allSettled sees every failure.
const attempt = (fn) => Promise.resolve().then(fn);

/**
 * Discovery for a Git project (a Folder project has no origin to discover) and, unless `readiness` is false, the
 * readiness evaluation: side by side, each failure its own (offline or no origin: the background discovery retries).
 * Never rejects.
 * @param {string} dir  the project's folder
 * @param {{vcs?: 'git'|'none', readiness?: boolean}} [opts]
 * @returns {Promise<{discovered: boolean}>} discovered: the team metrics discovery ran to an answer
 */
export async function projectAddedWork(dir, { vcs, readiness = true } = {}) {
  const git = vcs === 'git';
  const [metrics] = await Promise.allSettled([
    git ? attempt(() => discoverProject(dir, { force: true })) : null,
    git ? attempt(() => discoverPolicy(dir, { force: true })) : null,
    readiness ? attempt(() => evaluateAddedProject(dir)) : null,
  ]);
  return { discovered: git && metrics.status === 'fulfilled' };
}
