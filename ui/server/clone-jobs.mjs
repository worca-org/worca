import { randomBytes } from 'node:crypto';
import { listProjects, addProject } from '../../src/core/projects.mjs';
import { projectAddedWork } from '../../src/core/project-added.mjs';
import { gitAvailable, GIT_MISSING } from '../../src/core/git-available.mjs';
import { getProjectsRoot } from '../../src/core/settings.mjs';
import { applyCreationSourceBranch } from '../../src/core/settings-cascade.mjs';
import { discoverProject } from '../../src/core/metrics/sync.mjs';
import { discoverPolicy } from '../../src/core/policy/sync.mjs';
import { planClone, cloneProject, CloneError } from '../../src/core/clone-project.mjs';
import { evaluateAddedProject } from '../../src/core/repo-readiness/projects.mjs';
import { detectTeamMemory } from '../../src/core/memory-team.mjs';
import { errText } from '../../src/shared/error-text.mjs';

export function createCloneJobs(ctx) {
function afterProjectRegistered(project, action = 'created') {
  ctx.emitChanged('projects-changed', action);
  if (!project || project.vcs !== 'git') return;
  void projectAddedWork(project.path, { vcs: project.vcs, readiness: false }).then((r) => { if (r.discovered) ctx.emitChanged('team-metrics-changed', 'discovered'); });
  detectTeamMemorySoon(project.path);
}
function detectTeamMemorySoon(dir) { void detectTeamMemory(dir); }

const CLONE_JOBS = new Map();
function publicCloneJob(j) {
  const { id, url, name, dir, state, code = null, error = null, project = null, startedAt, endedAt = null } = j;
  return { id, url, name, dir, state, code, error, project, startedAt, endedAt };
}
async function startCloneJob(req) {
  if (!gitAvailable()) throw new CloneError('git-missing', GIT_MISSING.message);
  const plan = planClone(req, { projectsRoot: getProjectsRoot() });
  if ([...CLONE_JOBS.values()].some((j) => j.state === 'running' && j.dir === plan.dir)) {
    throw new CloneError('exists', `${plan.dir} is being cloned already`);
  }
  const job = { id: `cln_${randomBytes(4).toString('hex')}`, url: plan.url, name: plan.name, dir: plan.dir, state: 'running', startedAt: new Date().toISOString() };
  CLONE_JOBS.set(job.id, job);
  ctx.broadcast({ type: 'clone-changed', job: publicCloneJob(job) });
  (async () => {
    try {
      await ctx.pinUiLevel();
      const { project } = await cloneProject(req, { projectsRoot: getProjectsRoot(), listProjects, addProject });
      applyCreationSourceBranch(project.path, req.chatSourceBranch, req.chatSourceBranchFixed);
      Object.assign(job, { state: 'done', project });
      ctx.emitChanged('projects-changed', 'created');
      // Why: Nobody awaits these two discoveries: one that rejects without its catch ends the whole server.
      discoverProject(project.path, { force: true })
        .then(() => ctx.emitChanged('team-metrics-changed', 'discovered'))
        .catch(() => {});
      // Why: Nothing awaits this: without the catch, a discovery that fails would end the server.
      discoverPolicy(project.path, { force: true }).catch(() => {});
      void evaluateAddedProject(project.path);
      detectTeamMemorySoon(project.path);
    } catch (err) {
      Object.assign(job, { state: 'error', code: err instanceof CloneError ? err.code : 'failed', error: errText(err) });
    }
    job.endedAt = new Date().toISOString();
    ctx.broadcast({ type: 'clone-changed', job: publicCloneJob(job) });
    setTimeout(() => CLONE_JOBS.delete(job.id), 3600_000).unref?.();
  })();
  return job;
}

return { afterProjectRegistered, detectTeamMemorySoon, CLONE_JOBS, publicCloneJob, startCloneJob };
}
