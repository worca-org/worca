import { listProjects } from '../projects.mjs';
import { resolveRunEngine } from '../settings-cascade.mjs';
import { readinessIgnore } from '../settings.mjs';
import { projectKey } from '../store.mjs';
import { INTERACTIVE_TIMEOUT_MS } from '../git-sync.mjs';
import { engineLabel } from '../../shared/engine-switch.mjs';
import { cache, getCachedOrEvaluate, readinessSummary, usageInputs } from './cache.mjs';
import { readinessEnabled } from './evaluate.mjs';
import { effectiveWorkMode } from '../project-kind.mjs';
import { gitState } from '../git-available.mjs';
import { listWorkflows } from '../workflows.mjs';
import { getDb } from '../db.mjs';
import { mockEnabled } from '../claude-runner.mjs';
import { projectHasCode } from './has-code.mjs';
import { readProjectProfile } from '../project-profile.mjs';
import { readWorkspace } from '../workspaces.mjs';

const runEngineOf = (p) => resolveRunEngine({ projectDir: p.path, projectKey: p.key }).engine || 'claude';

export async function getReadiness(p, { refresh = false } = {}) {
  try {
    const folder = effectiveWorkMode(p.vcs, (await gitState()).available) === 'folder';
    return await getCachedOrEvaluate({
      dir: p.path, projectKey: p.key, timeoutMs: INTERACTIVE_TIMEOUT_MS, force: refresh, folder,
      ignore: readinessIgnore({ projectDir: p.path, projectKey: p.key }),
      usage: () => usageInputs({ projectKey: p.key, projectDir: p.path, runEngine: runEngineOf(p) }),
    });
  } catch (err) {
    console.error(`[worca-ui] readiness ${p.key}: ${err && err.message ? err.message : err}`);
    return null;
  }
}

export async function reevaluateReadiness(key) {
  if (!key || !readinessEnabled() || !readinessSummary(key)) return;
  try {
    const p = (await listProjects()).find((x) => x.key === key);
    if (p && p.exists) await getReadiness(p);
  } catch {}
}

export async function reevaluateAllReadiness() {
  if (!readinessEnabled()) return;
  try { for (const p of await listProjects()) await reevaluateReadiness(p.key); } catch {}
}

export function evaluateAddedProject(dir) {
  if (!readinessEnabled()) return Promise.resolve();
  return (async () => {
    try {
      const key = projectKey(dir);
      const p = (await listProjects()).find((x) => x.key === key || x.path === dir);
      if (!p || !p.exists) return;
      const report = await getReadiness(p);
      if (!report) return;
      cache.emit('changed', { projectKey: p.key });
      const notReady = Object.entries(report.engines || {}).find(([, e]) => e.used && e.level === 'not-ready');
      if (notReady && projectHasCode(p.path)) cache.emit('added', { projectKey: p.key, name: p.name, engine: engineLabel(notReady[0]) });
    } catch {}
  })();
}

export function announceRegistered(project, action, emitChanged) {
  emitChanged('projects-changed', action);
  if (project && project.path) void evaluateAddedProject(project.path);
}

export function watchReadiness({ projectSyncEvents, policyEvents, emitChanged, broadcast }) {
  cache.on('changed', (e) => emitChanged('readiness-changed', e && e.projectKey ? e.projectKey : null));
  cache.on('added', (e) => broadcast({ type: 'readiness-added', ...e }));
  projectSyncEvents.on('changed', (e) => { void reevaluateReadiness(e && e.projectKey); });
  policyEvents.on('changed', () => { void reevaluateAllReadiness(); });
}

export function readinessAfterSettingsPatch(project, patch) {
  const keys = Object.keys(patch || {});
  if (!readinessEnabled() || !project?.key || !keys.some((id) => id.startsWith('readiness.') || id === 'run.engine')) return;
  void getReadiness(project, { refresh: Object.hasOwn(patch, 'readiness.ignore') });
}

export const READINESS_SETUP_WORKFLOW_ID = 'wfp_ai-readiness_setup';
export const READINESS_SETUP_TITLE = 'AI readiness setup';
export const READINESS_CHECK_WORKFLOW_ID = 'wfp_ai-readiness_check';
export const READINESS_CHECK_TITLE = 'AI readiness check';

const OVER = new Set(['done', 'error', 'failed', 'stopped', 'interrupted', 'completed']);
export const isLiveReadinessStatus = (status) => !OVER.has(String(status || ''));
export const liveReadinessRunId = (liveRunEntry) => (pipelineId) => {
  const e = liveRunEntry(pipelineId);
  return e && e.id && e.pipelineId === pipelineId && isLiveReadinessStatus(e.status) ? e.id : null;
};

function latestRuns(key) {
  const db = getDb();
  const WF = "json_extract(CASE WHEN json_valid(run_setup) THEN run_setup END, '$.workflowId')";
  const cols = `id, title, status, started_at, workspace_key, ${WF} AS workflow_id`;
  const own = db.prepare(`SELECT ${cols} FROM pipelines WHERE project_key = ? AND archived_at IS NULL AND ${WF} IN (?, ?) ORDER BY started_at DESC LIMIT 50`).all(key, READINESS_SETUP_WORKFLOW_ID, READINESS_CHECK_WORKFLOW_ID);
  const ws = db.prepare(`SELECT ${cols} FROM pipelines
    WHERE workspace_key IS NOT NULL AND archived_at IS NULL AND ${WF} IN (?, ?)
      AND EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(workspace_meta) THEN workspace_meta END, '$.projectKeys') WHERE value = ?)
    ORDER BY started_at DESC LIMIT 50`).all(READINESS_SETUP_WORKFLOW_ID, READINESS_CHECK_WORKFLOW_ID, key);
  const seen = new Set();
  return [...own, ...ws]
    .filter((r) => (r.workflow_id === READINESS_SETUP_WORKFLOW_ID || r.workflow_id === READINESS_CHECK_WORKFLOW_ID) && !seen.has(r.id) && seen.add(r.id))
    .sort((a, b) => String(b.started_at || '').localeCompare(String(a.started_at || '')))
    .slice(0, 50);
}

export async function readinessRunInfo(p, deps = {}) {
  const none = { available: { check: false, setup: false }, hasCode: false, lastCheck: null, lastSetup: null, live: null };
  try {
    if (!readinessEnabled() || (deps.mock ?? mockEnabled({}))) return none;
    const hasCode = !!(deps.hasCode || projectHasCode)(p.path);
    const ids = new Set((await (deps.listWorkflows || listWorkflows)()).map((w) => w.id));
    const available = { check: hasCode && ids.has(READINESS_CHECK_WORKFLOW_ID), setup: hasCode && ids.has(READINESS_SETUP_WORKFLOW_ID) };
    if (!available.check && !available.setup) return { ...none, hasCode };
    const rows = (deps.latestRuns || latestRuns)(p.key || projectKey(p.path)) || [];
    let profile = null;
    try { profile = (deps.readProfile || readProjectProfile)(p.key || projectKey(p.path)); } catch {}
    const toRun = (r) => {
      let runId = null;
      try { runId = (deps.liveRunId && deps.liveRunId(r.id)) || null; } catch {}
      const score = profile && profile.runId && (profile.runId === r.id || profile.runId === runId) && typeof profile.score?.overall === 'number'
        ? profile.score.overall : null;
      return { runId, pipelineId: r.id, status: r.status, title: r.title, workflowId: r.workflow_id || r.workflowId,
        workspaceId: r.workspace_key || null, score, at: r.started_at || null };
    };
    const runs = rows.map(toRun);
    const first = (id) => runs.find((r) => r.workflowId === id) || null;
    return {
      available, hasCode,
      lastCheck: first(READINESS_CHECK_WORKFLOW_ID), lastSetup: first(READINESS_SETUP_WORKFLOW_ID),
      live: runs.find((r) => isLiveReadinessStatus(r.status)) || null,
    };
  } catch { return none; }
}

export async function workspaceReadinessInfo(id, deps = {}) {
  const none = { available: { check: false, setup: false }, lastCheck: null, lastSetup: null, live: null };
  try {
    const ws = deps.members ? null : await readWorkspace(id);
    const members = deps.members || (ws ? ws.projectPaths.map((path, i) => ({ path, key: (ws.projectKeys && ws.projectKeys[i]) || projectKey(path) })) : []);
    if (!members.length) return none;
    const rowsOf = deps.latestRuns || latestRuns;
    const own = (k) => (rowsOf(k) || []).filter((r) => (r.workspace_key || r.workspaceId) === id);
    const all = [];
    for (const m of members) {
      const base = await readinessRunInfo(m, deps);
      const mine = await readinessRunInfo(m, { ...deps, latestRuns: own });
      all.push({ base, mine });
    }
    const newest = (runs) => runs.filter(Boolean).sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))[0] || null;
    return {
      available: { check: all.some((x) => x.base.available.check), setup: all.some((x) => x.base.available.setup) },
      lastCheck: newest(all.map((x) => x.mine.lastCheck)),
      lastSetup: newest(all.map((x) => x.mine.lastSetup)),
      live: newest(all.map((x) => x.base.live)),
    };
  } catch { return none; }
}
