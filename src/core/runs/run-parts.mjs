// src/core/runs/run-parts.mjs — the parts of a run: its sub-agents, and the phases and tasks of its decomposition.

import { getDb, tx } from '../db.mjs';
import { j, s, softWrite } from './run-rows.mjs';

/**
 * Upsert one sub_agents row (a Task/Agent child agent of a pipeline node). Idempotent
 * on the (pipeline_id, id) PK: the spawn writes the full record; later lifecycle updates
 * (finish / telemetry) pass only the changed fields and DO NOT clobber the rest. The
 * UPDATE arm COALESCE-guards label/started_at/duration_ms/tokens/cost_usd exactly like
 * writeState guards base_name/date_prefix (a NULL excluded never overwrites a set value),
 * so a status-only finish update can never null the spawn-time label or accrued telemetry.
 * status/finished_at/node_id/step_index/cycle/step_key always take the newest non-null.
 *
 * This is the IDEMPOTENT UPSERT path, NEVER the delete-all path — sub_agents must outlive
 * writeState's pipeline_steps DELETE-all + re-INSERT (which is why the table FKs to
 * pipelines, not pipeline_steps). Best-effort under WAL contention (mirrors writeReview/
 * recordArtifact): the orchestrator's live `state.subAgents` snapshot is the reconcile
 * source of truth, so a failed write is warned about (softWrite) and dropped, never a
 * crashed run. A missing id/pipelineId is a no-op. The pipelines row must already exist (FK).
 * @param {string} pipelineId
 * @param {{id:string, label?:string, nodeId?:string, stepIndex?:number, cycle?:number,
 *          stepKey?:string, status?:string, startedAt?:string, finishedAt?:string,
 *          durationMs?:number, tokens?:number, costUsd?:number, subagentType?:string,
 *          runModel?:string}} rec
 */
export function upsertSubAgent(pipelineId, rec) {
  if (!pipelineId || !rec || !rec.id) return;
  softWrite('sub-agent', pipelineId, () => {
    tx(() => {
      getDb().prepare(`
        INSERT INTO sub_agents (pipeline_id, id, step_key, node_id, step_index, cycle,
          label, status, started_at, finished_at, duration_ms, tokens, cost_usd, ui_phase, skills, subagent_type, graphify_count,
          run_model)
        VALUES (@pipeline_id,@id,@step_key,@node_id,@step_index,@cycle,@label,@status,
          @started_at,@finished_at,@duration_ms,@tokens,@cost_usd,@ui_phase,@skills,@subagent_type,@graphify_count,
          @run_model)
        ON CONFLICT(pipeline_id, id) DO UPDATE SET
          status      = excluded.status,
          step_key    = COALESCE(excluded.step_key, step_key),
          node_id     = COALESCE(excluded.node_id, node_id),
          step_index  = COALESCE(excluded.step_index, step_index),
          cycle       = COALESCE(excluded.cycle, cycle),
          label       = COALESCE(excluded.label, label),
          started_at  = COALESCE(excluded.started_at, started_at),
          finished_at = COALESCE(excluded.finished_at, finished_at),
          duration_ms = COALESCE(excluded.duration_ms, duration_ms),
          tokens      = COALESCE(excluded.tokens, tokens),
          cost_usd    = COALESCE(excluded.cost_usd, cost_usd),
          ui_phase    = COALESCE(excluded.ui_phase, ui_phase),
          skills      = COALESCE(excluded.skills, skills),
          subagent_type = COALESCE(excluded.subagent_type, subagent_type),
          graphify_count = COALESCE(excluded.graphify_count, graphify_count),
          run_model      = COALESCE(excluded.run_model, run_model)
      `).run({
        pipeline_id: pipelineId,
        id: rec.id,
        step_key: rec.stepKey ?? null,
        node_id: rec.nodeId ?? null,
        step_index: Number.isFinite(rec.stepIndex) ? rec.stepIndex : null,
        cycle: Number.isFinite(rec.cycle) ? rec.cycle : null,
        label: rec.label ?? null,
        status: rec.status ?? 'running',
        started_at: rec.startedAt ?? null,
        finished_at: rec.finishedAt ?? null,
        duration_ms: Number.isFinite(rec.durationMs) ? rec.durationMs : null,
        tokens: Number.isFinite(rec.tokens) ? rec.tokens : null,
        cost_usd: Number.isFinite(rec.costUsd) ? rec.costUsd : null,
        ui_phase: rec.uiPhase ?? null,
        skills: s(rec.skills),   // s() = JSON.stringify or null; growing supersets overwrite via COALESCE
        subagent_type: rec.subagentType ?? null,   // scalar TEXT: bound directly (no s() JSON wrap)
        graphify_count: Number.isFinite(rec.graphifyCount) ? rec.graphifyCount : null,  // scalar INTEGER
        // The model this child actually ran on: the alias its Task call asked for,
        // else the parent node's model (what it inherits). Written at spawn and
        // COALESCE-guarded, so a later finish/telemetry update never nulls it.
        run_model: rec.runModel ?? null,
      });
    });
  });
}

/**
 * List a pipeline's sub-agents as the shared camelCase record array, ordered by
 * (started_at, id) — the same order the UI groups/renders. Inverse of upsertSubAgent's
 * column mapping (snake_case row -> camelCase record), mirroring stepRowToStep. Always
 * returns an array (never null) so callers render unconditionally; nullable telemetry
 * columns surface as null. Wired into rowToState so it rides every detail response.
 * @param {string} pipelineId
 * @returns {Array<{id:string, label:string|null, nodeId:string|null, stepIndex:number|null,
 *   cycle:number|null, stepKey:string|null, status:string, startedAt:string|null,
 *   finishedAt:string|null, durationMs:number|null, tokens:number|null, costUsd:number|null,
 *   subagentType:string|null, runModel:string|null}>}
 */
export function listSubAgents(pipelineId) {
  if (!pipelineId) return [];
  return getDb().prepare(`
    SELECT id, label, node_id, step_index, cycle, step_key, status,
           started_at, finished_at, duration_ms, tokens, cost_usd, ui_phase, skills, subagent_type, graphify_count,
           run_model
    FROM sub_agents WHERE pipeline_id = ? ORDER BY started_at, id
  `).all(pipelineId).map((r) => ({
    id: r.id,
    label: r.label ?? null,
    nodeId: r.node_id ?? null,
    stepIndex: r.step_index ?? null,
    cycle: r.cycle ?? null,
    stepKey: r.step_key ?? null,
    status: r.status,
    startedAt: r.started_at ?? null,
    finishedAt: r.finished_at ?? null,
    durationMs: r.duration_ms ?? null,
    tokens: r.tokens ?? null,
    costUsd: r.cost_usd ?? null,
    uiPhase: r.ui_phase ?? null,
    skills: j(r.skills, []),     // NULL -> [] so the UI always has an array (no pills)
    subagentType: r.subagent_type ?? null,   // scalar TEXT: mapped directly (no j() parse)
    graphifyCount: r.graphify_count ?? null,   // scalar INTEGER: NULL -> null (no badge)
    runModel: r.run_model ?? null,   // scalar TEXT: NULL -> null (no pill on pre-v25 rows)
  }));
}

/**
 * Persist a run's decomposition: its ordered phases + the self-contained task files.
 * Idempotent UPSERT on the PKs (never the delete-all path), so a re-write or a later
 * status update never duplicates rows. Best-effort under WAL contention (mirrors
 * upsertSubAgent): the live decomposition is the runtime source of truth, so a
 * failed write is warned about (softWrite) and dropped, never a crashed run. The pipelines row must
 * already exist (FK). `phases` is [{ ordinal, tasks:[{ id, title, file, nodeId }] }].
 * @param {string} pipelineId
 * @param {Array<{ordinal:number, tasks:Array<{id:string,title?:string,file?:string,nodeId?:string}>}>} phases
 */
export function writeDecomposition(pipelineId, phases) {
  if (!pipelineId || !Array.isArray(phases)) return;
  softWrite('decomposition', pipelineId, () => {
    tx(() => {
      const insPhase = getDb().prepare(`
        INSERT INTO pipeline_phases (pipeline_id, ordinal, status)
        VALUES (?, ?, 'pending')
        ON CONFLICT(pipeline_id, ordinal) DO NOTHING
      `);
      const insTask = getDb().prepare(`
        INSERT INTO pipeline_tasks (pipeline_id, id, phase_ordinal, task_index, title, file_rel_path, node_id, status)
        VALUES (@pipeline_id,@id,@phase_ordinal,@task_index,@title,@file_rel_path,@node_id,'pending')
        ON CONFLICT(pipeline_id, id) DO UPDATE SET
          phase_ordinal = excluded.phase_ordinal,
          task_index    = excluded.task_index,
          title         = COALESCE(excluded.title, title),
          file_rel_path = COALESCE(excluded.file_rel_path, file_rel_path),
          node_id       = COALESCE(excluded.node_id, node_id)
      `);
      for (const ph of phases) {
        if (!ph || !Number.isFinite(Number(ph.ordinal))) continue;
        insPhase.run(pipelineId, Number(ph.ordinal));
        const tasks = Array.isArray(ph.tasks) ? ph.tasks : [];
        tasks.forEach((t, i) => {
          if (!t || !t.id) return;
          insTask.run({
            pipeline_id: pipelineId,
            id: String(t.id),
            phase_ordinal: Number(ph.ordinal),
            task_index: i,
            title: t.title ?? null,
            file_rel_path: t.file ?? null,
            node_id: t.nodeId ?? null,
          });
        });
      }
    });
  });
}

/** List a pipeline's phases, ordered by ordinal. Always an array. */
export function listPhases(pipelineId) {
  if (!pipelineId) return [];
  return getDb().prepare(
    'SELECT ordinal, status, started_at, finished_at FROM pipeline_phases WHERE pipeline_id = ? ORDER BY ordinal'
  ).all(pipelineId).map((r) => ({
    ordinal: r.ordinal,
    status: r.status,
    startedAt: r.started_at ?? null,
    finishedAt: r.finished_at ?? null,
  }));
}

/** List a pipeline's tasks, ordered by (phase_ordinal, task_index). Always an array. */
export function listTasks(pipelineId) {
  if (!pipelineId) return [];
  return getDb().prepare(`
    SELECT id, phase_ordinal, task_index, title, file_rel_path, node_id, status, started_at, finished_at
    FROM pipeline_tasks WHERE pipeline_id = ? ORDER BY phase_ordinal, task_index
  `).all(pipelineId).map((r) => ({
    id: r.id,
    phaseOrdinal: r.phase_ordinal,
    taskIndex: r.task_index,
    title: r.title ?? null,
    fileRelPath: r.file_rel_path ?? null,
    nodeId: r.node_id ?? null,
    status: r.status,
    startedAt: r.started_at ?? null,
    finishedAt: r.finished_at ?? null,
  }));
}

/** Set a task's status + the matching timestamp (running -> started_at, terminal -> finished_at). Best-effort. */
export function updateTaskStatus(pipelineId, taskId, status, ts) {
  if (!pipelineId || !taskId || !status) return;
  const startedCol = status === 'running' ? ts ?? null : null;
  const finishedCol = (status === 'done' || status === 'error') ? ts ?? null : null;
  softWrite('task status', pipelineId, () => {
    tx(() => {
      getDb().prepare(`
        UPDATE pipeline_tasks SET
          status = ?,
          started_at = COALESCE(?, started_at),
          finished_at = COALESCE(?, finished_at)
        WHERE pipeline_id = ? AND id = ?
      `).run(status, startedCol, finishedCol, pipelineId, taskId);
    });
  });
}

/** Set a phase's status + the matching timestamp. Best-effort. */
export function updatePhaseStatus(pipelineId, ordinal, status, ts) {
  if (!pipelineId || !Number.isFinite(Number(ordinal)) || !status) return;
  const startedCol = status === 'running' ? ts ?? null : null;
  const finishedCol = (status === 'done' || status === 'error') ? ts ?? null : null;
  softWrite('phase status', pipelineId, () => {
    tx(() => {
      getDb().prepare(`
        UPDATE pipeline_phases SET
          status = ?,
          started_at = COALESCE(?, started_at),
          finished_at = COALESCE(?, finished_at)
        WHERE pipeline_id = ? AND ordinal = ?
      `).run(status, startedCol, finishedCol, pipelineId, Number(ordinal));
    });
  });
}
