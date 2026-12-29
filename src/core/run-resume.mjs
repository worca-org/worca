import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { GONE_AGENT_KEY, goneStepText, goneWorkflowText } from '../shared/workflow-capabilities.mjs';
import { loadAgentRegistry } from './agent-registry.mjs';
import { parseJsonOr } from './json-file.mjs';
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
  for (const p of list) if (p.key === key) return p.path;
  for (const p of list) if (projectKey(p.path) === key) return p.path;
  return null;
}

export function goneTextOfPoint({ workflowId, manifest }) {
  const holdsStep = (manifest?.graph?.nodes ?? []).some(({ kind, key }) => kind === 'agent' && key === GONE_AGENT_KEY);
  const standsForStep = holdsStep && !Object.hasOwn(loadAgentRegistry(), GONE_AGENT_KEY);
  return goneWorkflowText(workflowId) ?? (standsForStep ? goneStepText(GONE_AGENT_KEY) : null);
}

export function missingCheckout({ branch }) {
  const { worktreeDir, workMode, copyDir } = parseJsonOr(branch, null) ?? {};
  if (worktreeDir && !existsSync(worktreeDir)) return `worktree missing: ${worktreeDir}`;
  return workMode === 'folder' && copyDir && !existsSync(copyDir) ? `copy missing: ${copyDir}` : null;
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
