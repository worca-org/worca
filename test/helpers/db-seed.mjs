import { createPipeline, writeState } from '../../src/core/artifacts.mjs';
import { projectKey } from '../../src/core/store.mjs';
import { getDb, tx } from '../../src/core/db.mjs';

export async function seedPipeline(projectDir, state = {}) {
  const key = projectKey(projectDir);
  const { id, dir } = await createPipeline(projectDir, {
    prompt: state.prompt || 'seed',
    title: state.title || state.id || 'seed',
  });
  await writeState(dir, { projectKey: key, ...state, id });
  return { id, dir, key };
}

export async function seedWorkspacePipeline(primaryDir, workspaceKey, state = {}, projects) {
  const primaryKey = projectKey(primaryDir);
  const { id, dir } = await createPipeline(primaryDir, {
    prompt: state.prompt || 'seed',
    title: state.title || state.id || 'seed',
    workspaceKey,
    workspaceId: workspaceKey,
    workspaceName: state.workspaceName || 'WS',
    projects,
  });
  await writeState(dir, { projectKey: primaryKey, ...state, id, workspaceKey, target: 'workspace' });
  return { id, dir };
}

export function seedPipelineRow(row) {
  const {
    id, projectKey = 'proj-00000001', workspaceKey = null, target = 'project',
    title = null, baseName = null, datePrefix = null, status = 'done', phase = 'done',
    cycle = 0, startedAt = null, updatedAt = startedAt, totalCostUsd = 0, totalActiveMs = 0,
    prompt = null, branch = null, workspaceMeta = null, stepper = null, tools = null,
    ownerPid = null, ownerHost = null, heartbeatAt = null,
    elapsedMs = 0, elapsedSince = null,
    steps = [],
  } = row;
  tx(() => {
    getDb().prepare(`
      INSERT INTO pipelines (id, project_key, workspace_key, target, title, base_name,
        date_prefix, status, phase, cycle, started_at, updated_at, total_cost_usd,
        total_active_ms, prompt, branch, workspace_meta, stepper, tools,
        owner_pid, owner_host, heartbeat_at, elapsed_ms, elapsed_since)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      id, projectKey, workspaceKey, target, title, baseName, datePrefix, status, phase,
      cycle, startedAt, updatedAt, totalCostUsd, totalActiveMs, prompt,
      branch == null ? null : JSON.stringify(branch),
      workspaceMeta == null ? null : JSON.stringify(workspaceMeta),
      stepper == null ? null : JSON.stringify(stepper),
      tools == null ? null : JSON.stringify(tools),
      ownerPid, ownerHost, heartbeatAt, elapsedMs, elapsedSince,
    );
    const ins = getDb().prepare(`
      INSERT INTO pipeline_steps (pipeline_id, key, node_id, phase, step_index, cycle,
        status, started_at, updated_at, active_ms, running_since, cost_usd)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
    `);
    for (const st of steps) {
      ins.run(id, st.key, st.nodeId ?? null, st.phase ?? null, st.stepIndex ?? null,
        st.cycle ?? null, st.status ?? null, st.startedAt ?? null, st.updatedAt ?? null,
        st.activeMs ?? 0, st.runningSince ?? null, st.costUsd ?? 0);
    }
  });
}
