import { listProjects } from '../projects.mjs';
import { workspaceTarget } from '../ask/workflow-deps.mjs';
import { RequirementsError, SCOPE_TYPES } from './spec.mjs';

export async function checkTarget(scopeType, scopeKey) {
  if (!SCOPE_TYPES.includes(scopeType)) throw new RequirementsError('BAD_REQUEST', 'scopeType must be "project" or "workspace"');
  if (typeof scopeKey !== 'string' || !scopeKey.trim()) throw new RequirementsError('BAD_REQUEST', 'scopeKey is required');
  if (scopeType === 'project') {
    const p = (await listProjects()).find((x) => x.key === scopeKey);
    if (!p) throw new RequirementsError('BAD_REQUEST', 'unknown project');
    return p.exists
      ? { name: p.name, path: p.path, exists: true, ok: true, label: `Project ${p.name} is registered` }
      : { name: p.name, path: p.path, exists: false, ok: false, hint: `the folder of project ${p.name} is missing` };
  }
  const ws = await workspaceTarget(scopeKey);
  if (!ws) throw new RequirementsError('BAD_REQUEST', 'unknown workspace');
  return { name: ws.name, ok: true, label: `Workspace ${ws.name} exists` };
}

export async function readinessTarget(scopeType, scopeKey) {
  try { return await checkTarget(scopeType, scopeKey); } catch {
    return { ok: false, hint: scopeType === 'workspace' ? 'the workspace no longer exists' : 'the project is not registered' };
  }
}
