// src/core/run-resume.mjs
// Where a saved run resumes, and the error a refused resume carries. The server's Resume (ui/server/resume.mjs resumeRun,
// the schedule and run-sequence routes) and `worca resume` both ask here, so the CLI refuses the runs the server
// refuses: a workspace run whose workspace (or one of its members) is gone, a project run whose project is not
// registered on this machine.

import { resolve } from 'node:path';
import { listProjects, runOnboarded } from './projects.mjs';
import { projectKey, runProjectDir } from './store.mjs';

/** A refused resume: `status` is the HTTP status the server answers with, `body` its JSON (`{ error, code?, … }`). */
export class ResumeError extends Error {
  constructor(status, body) {
    super(body.error || 'resume failed');
    this.status = status;
    this.body = body;
  }
}

/** The onboarded project dir for a pipelines.project_key, or null. */
export async function projectDirForKey(key) {
  const list = await listProjects();
  // Why: One loop would let another project, whose path now gives this key, win over the one that stored it.
  for (const p of list) if (p.key === key) return p.path;            // the stored key wins
  for (const p of list) if (projectKey(p.path) === key) return p.path;
  return null;
}

/**
 * A saved run's resume target: workspace runs carry their dirs in workspace_meta; single-project runs map
 * project_key back through the registry. Throws a ResumeError when neither resolves.
 * `cwdFallback` (the CLI): a project run of the folder `cwd` resumes there even when that folder is not registered —
 * the default CLI run needs no registration, so the `worca resume <id>` hint it prints must work for it too. Never for
 * a workspace run or a run without a project (its own work folder).
 * @param {{row: object}} saved  readPipelineForResume's answer (only `row` is read)
 * @returns {Promise<{projectDir: string, workspace: object|undefined}>}
 */
export async function resumeTargetDirs(saved, { cwdFallback = false, cwd = process.cwd() } = {}) {
  if (saved.row.target === 'workspace' && saved.row.workspace_meta) {
    const meta = JSON.parse(saved.row.workspace_meta);
    const projects = (meta.projects || []).map((p) => ({ ...p }));
    if (!projects.length) throw new ResumeError(400, { error: 'workspace metadata incomplete' });
    if (!runOnboarded(saved.row)) throw new ResumeError(400, { error: 'workspace for this pipeline (or one of its members) is not onboarded on this machine' });
    return {
      projectDir: projects[0].projectDir,
      workspace: { id: meta.workspaceId, key: saved.row.workspace_key, name: meta.workspaceName, description: meta.workspaceDescription || '', projects },
    };
  }
  const lookup = cwdFallback
    ? async (key) => (await projectDirForKey(key)) || (projectKey(resolve(cwd)) === key ? cwd : null)
    : projectDirForKey;
  const projectDir = await runProjectDir(saved.row, lookup);   // a run without a project is its own work folder
  if (!projectDir) throw new ResumeError(400, { error: 'project for this pipeline is not onboarded on this machine' });
  return { projectDir, workspace: undefined };
}
