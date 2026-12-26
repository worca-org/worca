import { discoverProject } from './metrics/sync.mjs';
import { discoverPolicy } from './policy/sync.mjs';
import { evaluateAddedProject } from './repo-readiness/projects.mjs';

const attempt = (fn) => Promise.resolve().then(fn);

export async function projectAddedWork(dir, { vcs, readiness = true } = {}) {
  const git = vcs === 'git';
  const [metrics] = await Promise.allSettled([
    git ? attempt(() => discoverProject(dir, { force: true })) : null,
    git ? attempt(() => discoverPolicy(dir, { force: true })) : null,
    readiness ? attempt(() => evaluateAddedProject(dir)) : null,
  ]);
  return { discovered: git && metrics.status === 'fulfilled' };
}
