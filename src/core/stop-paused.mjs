import { readPipelineForResume } from './runs/run-ownership.mjs';
import { createOrchestratorFor } from './engine-select.mjs';
import { runProjectDir } from './store.mjs';

export class StopPausedError extends Error {
  constructor(code, message, status = 409) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function targetOf(row, projectDirFor) {
  if (row.target === 'workspace') {
    let meta = null;
    try { meta = JSON.parse(row.workspace_meta || 'null'); } catch { meta = null; }
    const projects = Array.isArray(meta?.projects) ? meta.projects.map((p) => ({ ...p })) : [];
    if (!projects.length) throw new StopPausedError('NO_PROJECT', 'workspace metadata incomplete', 400);
    return {
      projectDir: projects[0].projectDir,
      workspace: {
        id: meta.workspaceId, key: row.workspace_key, name: meta.workspaceName,
        description: meta.workspaceDescription || '', projects,
      },
    };
  }
  const projectDir = await runProjectDir(row, projectDirFor);
  if (!projectDir) throw new StopPausedError('NO_PROJECT', 'project for this pipeline is not onboarded on this machine', 400);
  return { projectDir, workspace: null };
}

export async function stopPausedRun(pipelineId, { by = 'local', projectDirFor, agentsDir, claude, beforeStop } = {}) {
  if (!pipelineId || typeof pipelineId !== 'string') throw new StopPausedError('BAD_REQUEST', 'pipelineId is required', 400);
  const saved = readPipelineForResume(pipelineId);
  if (!saved) throw new StopPausedError('NOT_FOUND', 'pipeline not found', 404);
  const { row } = saved;
  if (row.status === 'interrupted') {
    throw new StopPausedError('INTERRUPTED', 'pipeline is interrupted; it stays resumable; only a paused run can be stopped');
  }
  if (row.status !== 'paused') throw new StopPausedError('NOT_PAUSED', `pipeline is "${row.status}", not paused`);
  if (row.archived_at) throw new StopPausedError('ARCHIVED', 'pipeline is archived');
  if (!saved.resumePoint) throw new StopPausedError('NO_RESUME_POINT', 'pipeline has no resume point; archive it instead');
  const { projectDir, workspace } = await targetOf(row, projectDirFor);
  let orch;
  try {
    orch = await createOrchestratorFor({
      projectDir,
      ...(workspace ? { workspace } : {}),
      ...(agentsDir ? { agentsDir } : {}),
      ...(claude ? { claude } : {}),
      resume: saved,
    });
  } catch (err) {
    if (err?.code === 'ENGINE_RETIRED') throw new StopPausedError('ENGINE_RETIRED', err.message);
    throw err;
  }
  if (beforeStop) beforeStop(orch);
  try {
    const res = await orch.stopPaused(by);
    return { ok: true, pipelineId, status: res.status };
  } catch (err) {
    if (err?.code === 'NOT_PAUSED') {
      throw new StopPausedError('NOT_PAUSED', 'pipeline is no longer paused; it was resumed or stopped meanwhile');
    }
    throw err;
  }
}
