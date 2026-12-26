import { resolve } from 'node:path';
import { listProjects, runOnboarded } from './projects.mjs';
import { projectKey, runProjectDir } from './store.mjs';

export class ResumeError extends Error {
  constructor(status, body) {
    super(body.error || 'resume failed');
    this.status = status;
    this.body = body;
  }
}

export async function projectDirForKey(key) {
  const list = await listProjects();
  // Why: One loop would let another project, whose path now gives this key, win over the one that stored it.
  for (const p of list) if (p.key === key) return p.path;
  for (const p of list) if (projectKey(p.path) === key) return p.path;
  return null;
}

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
  const projectDir = await runProjectDir(saved.row, lookup);
  if (!projectDir) throw new ResumeError(400, { error: 'project for this pipeline is not onboarded on this machine' });
  return { projectDir, workspace: undefined };
}
