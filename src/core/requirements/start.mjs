import { randomUUID } from 'node:crypto';
import { tx } from '../db.mjs';
import { AUTO_WORKFLOW_ID, capabilitiesOf } from '../graph/builtin-workflows.mjs';
import { RequirementsError } from './spec.mjs';
import {
  requireFeature, listTurns, listStarts, latestStart, createStart, appendTurn, linkPipeline, startByRunId, startByPipelineId, listAttachments,
  getExportLink, setEarlyStartReason,
} from './store.mjs';
import { isBusy } from './interview.mjs';
import { runFiles, unsendableRunFile, cannotGoWithRun } from './attachment-job.mjs';
import { markStarting, unmarkStarting, isStarting, isExporting, EXPORTING_MESSAGE } from './starting.mjs';
import { readiness } from './ready.mjs';
import { renderTaskMarkdown } from './markdown.mjs';
import { NOTE_MAX } from './note-check.mjs';
import { DRAIN_ACTIVE_STATUSES } from '../drain.mjs';
import { HINDSIGHT_NAME } from '../../shared/hindsight.mjs';

export const REASON_MAX = 500;
const WORKFLOW_ID = /^wf_[a-z0-9_-]+$/i;
export const RUN_IN_PROGRESS_MESSAGE = 'This feature already has a run in progress.';

export { isStarting };

function refusal(res) {
  const status = Number(res && res.status);
  const given = res && res.body && typeof res.body.error === 'string' && res.body.error.trim();
  const message = given || `the run could not start (HTTP ${Number.isFinite(status) ? status : '?'})`;
  if (status === 403) return new RequirementsError('BUDGET', message);
  if (status === 400) return new RequirementsError('BAD_REQUEST', message);
  if (status === 409 && res.body?.code === 'engine-refused') {
    return new RequirementsError('CONFLICT', message, { code: 'engine-refused', overridable: res.body.overridable === true,
      ...(Array.isArray(res.body.engines) ? { engines: res.body.engines } : {}) });
  }
  if (status > 400 && status < 500) return new RequirementsError('CONFLICT', message);
  return new Error(message);
}

const OVERLAY_KEYS = ['nodes', 'wires'];

function overlayOf(overlay, workflowId) {
  if (overlay === undefined || overlay === null) return null;
  if (typeof overlay !== 'object' || Array.isArray(overlay) || Object.keys(overlay).some((k) => !OVERLAY_KEYS.includes(k))) {
    throw new RequirementsError('BAD_REQUEST', `overlay must be an object with only ${OVERLAY_KEYS.join(' and ')}`);
  }
  if (capabilitiesOf(workflowId).decidesTopology) throw new RequirementsError('BAD_REQUEST', 'pick a workflow to set agents for this run');
  return Object.keys(overlay).length ? overlay : null;
}

function noteOf(note) {
  if (note === undefined || note === null) return '';
  if (typeof note !== 'string' || note.trim().length > NOTE_MAX) throw new RequirementsError('BAD_REQUEST', `the note must be at most ${NOTE_MAX} characters`);
  return note.trim();
}

function optionalBoolean(value, name) {
  if (value !== undefined && typeof value !== 'boolean') throw new RequirementsError('BAD_REQUEST', `${name} must be true or false`);
  return value;
}

export async function liveRunId(seq, runSummary) {
  for (const start of listStarts(seq)) {
    let s = null;
    try { s = await runSummary({ runId: start.runId, pipelineId: start.pipelineId }); } catch { s = null; }
    if (s && DRAIN_ACTIVE_STATUSES.has(s.status)) return start.runId;
  }
  return null;
}

export async function startFeature(seq, { reason, workflowId, sourceBranch, reportBack, overlay, note, noteOverrides, confirmRunning, allowUnguardedEngine } = {}, { by = null, bySource = null } = {}, deps = {}) {
  const { startRun, target = { ok: false }, newRunId = randomUUID, runSummary = () => null } = deps;
  if (typeof startRun !== 'function') throw new Error('starting runs is not available');
  const f0 = requireFeature(seq);
  if (f0.status === 'archived') throw new RequirementsError('CONFLICT', 'this feature is archived; restore it first');
  if (isBusy(f0.seq)) throw new RequirementsError('BUSY', 'Worca is still working on this feature. Try again in a moment.');
  if (isStarting(f0.seq)) throw new RequirementsError('BUSY', 'this feature is already starting a run. Try again in a moment.');
  if (isExporting(f0.seq)) throw new RequirementsError('BUSY', EXPORTING_MESSAGE);
  if (reportBack !== undefined && typeof reportBack !== 'boolean') throw new RequirementsError('BAD_REQUEST', 'reportBack must be true or false');
  const runNote = noteOf(note);
  const overrides = optionalBoolean(noteOverrides, 'noteOverrides');
  const confirmed = optionalBoolean(confirmRunning, 'confirmRunning');
  const unguarded = optionalBoolean(allowUnguardedEngine, 'allowUnguardedEngine');
  markStarting(f0.seq);
  try {
    if (confirmed !== true) {
      const liveRun = await liveRunId(f0.seq, runSummary);
      if (liveRun) throw new RequirementsError('CONFLICT', RUN_IN_PROGRESS_MESSAGE, { code: 'RUN_IN_PROGRESS', runId: liveRun });
    }
    const f = requireFeature(seq);
    if (f.status === 'archived') throw new RequirementsError('CONFLICT', 'this feature is archived; restore it first');
    const r = readiness(f, { turns: listTurns(f.seq), target, files: listAttachments('feature', f.seq) });
    if (!target || !target.ok) throw new RequirementsError('CONFLICT', r.checks.find((c) => c.key === 'target').hint);
    const failing = r.checks.filter((c) => !c.ok).map((c) => c.key);
    const why = typeof reason === 'string' ? reason.trim() : '';
    if (failing.length) {
      if (!why) throw new RequirementsError('NOT_READY', 'This feature is not Ready. Give a reason to start it anyway.', { failing });
      if (why.length > REASON_MAX) throw new RequirementsError('BAD_REQUEST', `the reason must be at most ${REASON_MAX} characters`);
    }
    let wf = AUTO_WORKFLOW_ID;
    if (workflowId !== undefined && workflowId !== null && workflowId !== '') {
      if (typeof workflowId !== 'string' || !WORKFLOW_ID.test(workflowId)) throw new RequirementsError('BAD_REQUEST', 'workflowId is not a workflow id');
      if (capabilitiesOf(workflowId).scansRuns) throw new RequirementsError('BAD_REQUEST', `${HINDSIGHT_NAME} scans finished runs and builds nothing. Pick another workflow.`);
      wf = workflowId;
    }
    const runOverlay = overlayOf(overlay, wf);
    const branch = typeof sourceBranch === 'string' && sourceBranch.trim() ? sourceBranch.trim() : null;

    const version = ((latestStart(f.seq) || {}).version || 0) + 1;
    const spec = structuredClone(f.spec);
    const body = {
      promptMarkdown: renderTaskMarkdown(f, { spec, targetName: target.name || null, version, note: runNote }),
      title: f.title,
      ...(f.scopeType === 'workspace' ? { workspaceId: f.scopeKey } : { projectDir: target.path }),
      workflowId: wf,
      guardrailsId: 'normal',
      ...(runOverlay ? { overlay: runOverlay } : {}),
      ...(branch ? { sourceBranch: branch } : {}),
      ...(unguarded ? { allowUnguardedEngine: true } : {}),
    };
    const sent = runFiles(f);
    const bad = unsendableRunFile(sent);
    if (bad) throw new RequirementsError('CONFLICT', cannotGoWithRun(bad.name));
    const runId = newRunId();
    const link = getExportLink(f.seq);
    const reportTo = link && link.key && reportBack !== false ? { plugin: link.plugin, sourceId: link.sourceId, profile: link.profile || null,
      taskId: link.key, url: link.url || null, title: f.title, inputs: { writeBack: 'yes' },
      ...(link.trackerProject ? { project: link.trackerProject } : {}) } : null;
    const res = await startRun(body, { runId, startedBy: by, ...(bySource ? { startedBySource: bySource } : {}),
      ...(sent.length ? { extrasFiles: sent.map(({ id, name, path, sha256 }) => ({ id, name, path, sha256 })) } : {}),
      ...(reportTo ? { reportTo } : {}) });
    const status = Number(res && res.status);
    if (!(status >= 200 && status <= 299)) throw refusal(res);
    const stored = (res.body && typeof res.body.runId === 'string' && res.body.runId) || runId;
    try {
      tx(() => {
        createStart({ featureSeq: f.seq, version, runId: stored, spec, title: f.title, ready: r.ok, failing,
          reason: failing.length ? why : null, workflowId: body.workflowId, sourceBranch: body.sourceBranch || null,
          files: sent.map(({ id, name, sha256, from }) => ({ id, name, sha256, from })),
          note: runNote || null, noteOverrides: runNote ? overrides === true : false }, { by });
        appendTurn(f.seq, { kind: 'start', payload: { version, runId: stored, override: failing.length > 0 } }, { by });
        setEarlyStartReason(f.seq, null);
      });
    } catch (err) {
      console.error(`[worca-ui] requirements: run ${stored} started for ${f.id}, but its start could not be stored: ${err && err.message ? err.message : err}`);
      throw err;
    }
    return { runId: stored, version };
  } finally {
    unmarkStarting(f0.seq);
  }
}

export async function startView(start, runSummary = () => null) {
  let s = null;
  try { s = (await runSummary({ runId: start.runId, pipelineId: start.pipelineId })) || null; } catch { s = null; }
  let pipelineId = start.pipelineId || null;
  if (!pipelineId && s && typeof s.pipelineId === 'string' && s.pipelineId) {
    linkPipeline(start.runId, s.pipelineId);
    pipelineId = s.pipelineId;
  }
  return {
    version: start.version, runId: start.runId, pipelineId, startedBy: start.startedBy, startedAt: start.startedAt,
    ready: start.ready, failing: start.failing, reason: start.reason, workflowId: start.workflowId, sourceBranch: start.sourceBranch,
    files: start.files || [],
    note: start.note ?? null, noteOverrides: start.noteOverrides === true,
    run: s ? { status: s.status ?? null, phase: s.phase ?? null, costUsd: s.costUsd ?? null,
      href: (typeof s.href === 'string' && s.href) || `#running/${start.runId}`,
      ...(s.waiting === true ? { waiting: true } : {}) } : null,
  };
}

export function createRunEventHook({ notify }) {
  const last = new Map();
  const asked = new Set();
  return (runId, name, payload, pipelineId = null) => {
    if (name !== 'state' && name !== 'done' && name !== 'error' && name !== 'question') return;
    try {
      const p = payload && typeof payload === 'object' ? payload : {};
      const pid = name === 'state' && typeof p.id === 'string' && p.id ? p.id
        : typeof pipelineId === 'string' && pipelineId ? pipelineId : null;
      const start = startByRunId(runId) || (pid ? startByPipelineId(pid) : null);
      if (!start) return;
      if (name === 'question') { asked.add(runId); notify(start.featureSeq); return; }
      const answered = asked.delete(runId);
      let linked = false;
      if (name === 'state' && typeof p.id === 'string' && p.id) linked = linkPipeline(start.runId, p.id);
      const status = name === 'state' ? (p.status || null) : name === 'done' ? (p.status || 'done') : 'error';
      const changed = status != null && last.get(runId) !== status;
      if (name === 'state') { if (status != null) last.set(runId, status); } else last.delete(runId);
      if (changed || linked || answered) notify(start.featureSeq);
    } catch (err) {
      console.error(`[worca-ui] requirements run link failed: ${err && err.message ? err.message : err}`);
    }
  };
}

export function createRunSummary({ liveRunEntry, readPipelineStateById, settled }) {
  return ({ runId, pipelineId }) => {
    const live = (pipelineId && liveRunEntry(pipelineId)) || liveRunEntry(runId);
    const id = pipelineId || (live && live.pipelineId) || null;
    let state = null;
    if (id) { try { state = readPipelineStateById(id); } catch { state = null; } }
    if (!live && !state) return null;
    const key = state && (state.target === 'workspace' && state.workspaceKey ? `workspaces/${state.workspaceKey}` : state.projectKey);
    return {
      status: (live && live.status) || (state && state.status) || null,
      phase: (state && state.phase) || null,
      costUsd: state?.totalCostUsd ?? null,
      pipelineId: id,
      href: live ? `#running/${live.id}` : key && id ? `#history/${key}/${id}` : null,
      waiting: !!(live && live.pendingQuestion && !settled.has(String(live.status || ''))),
    };
  };
}
