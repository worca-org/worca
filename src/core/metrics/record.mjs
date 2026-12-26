import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { roundUsd } from '../cost-budget.mjs';
import { prepare } from '../db.mjs';
import { isSharedIdentity } from '../identity.mjs';
import { isGateName, isSignInAddress } from './shared-actors.mjs';
import { proseHead, redactAskText } from '../ask/redact.mjs';
import { readPrState } from '../runs/run-record.mjs';
import { isTestPipeline } from '../runs/run-rows.mjs';
import { RESULTS_FILE } from '../results.mjs';
import { UI_PHASE } from '../../shared/graph/manifest.mjs';
import {
  projectSlug, folderProjectSlug, gitUserName, gitUserEmail, resolveProjectSink, resolveWorkspaceSink, writeOutbox, scheduleFlush as realScheduleFlush,
} from './sync.mjs';
import { writeRunLedger } from './ledger.mjs';
import { isMockEnv } from '../model-env.mjs';
import { teamOverHttps, teamRepoState, teamRunDiscover } from '../git-free/team-repo.mjs';
import { readPolicyState } from '../policy/state.mjs';
import { readRegularText } from '../regular-file.mjs';
import { readRunTags } from '../run-tags-store.mjs';
import { normaliseTags, parseTag } from '../../shared/run-tags.mjs';
import { ENDED_SET } from '../../shared/run-status.mjs';

export const RECORD_VERSION = 1;
export const TEXT_MAX = 200;
export const WORCA_VERSION = createRequire(import.meta.url)('../../../package.json').version;

export const RECORD_FIELDS = Object.freeze([
  'v', 'id', 'worca', 'recordedAt',
  'startedAt', 'endedAt', 'wallMs', 'activeMs', 'pausedMs',
  'result', 'failure',
  'workflow', 'target', 'title', 'source',
  'cost', 'agents', 'steps', 'cycles', 'interventions',
  'pr', 'git', 'actor',
]);

const RESULT_OF = Object.freeze({ done: 'done', error: 'failed', stopped: 'stopped' });
const BUDGET_RE = /budget|cost cap|cost limit/i;
const ABS_PATH_RE = /(?<![\w:/\\.~-])(?:[A-Za-z]:[\\/]|~?[\\/])[^\s'"`<>|\\/]+(?:[\\/][^\s'"`<>|]*)?/g;
export const redactPaths = (v) => (v == null ? v : String(v).replace(ABS_PATH_RE, '<path>'));
const CONTROL_RE = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]+/g;

export function cleanText(value, max = TEXT_MAX) {
  if (value == null) return null;
  const flat = String(value).replace(CONTROL_RE, ' ').replace(/ {2,}/g, ' ').trim();
  const chars = Array.from(flat);
  return chars.length > max ? Array.from(proseHead(flat, max * 2)).slice(0, max).join('') : flat;
}

function isoSec(v) {
  const ms = v instanceof Date ? v.getTime() : Date.parse(v);
  return Number.isFinite(ms) ? new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z') : null;
}

const num = (v) => (Number.isFinite(v) ? v : null);
const unique = (arr) => [...new Set(arr.filter((x) => typeof x === 'string' && x))];

const BUDGET_PAUSE = new Set(['cost_pipeline', 'cost_total', 'cost_pipeline_policy', 'cost_total_policy']);

const failureText = (text) => cleanText(redactPaths(redactAskText(text)));

function buildFailure(snap, result, agentSteps) {
  const pauseBudget = BUDGET_PAUSE.has(snap.lastPause?.reason);
  if (result === 'stopped') {
    return pauseBudget ? { kind: 'budget', message: failureText(snap.lastPause.detail || snap.lastPause.reason) } : null;
  }
  if (result !== 'failed') return null;
  const raw = snap.error == null ? '' : String(snap.error);
  const kind = pauseBudget || BUDGET_RE.test(raw) ? 'budget'
    : agentSteps.length === 0 ? 'preflight' : 'error';
  return { kind, message: failureText(raw || snap.lastPause?.detail || '') };
}

function buildTarget(t) {
  if (t?.kind === 'workspace') {
    return {
      kind: 'workspace',
      workspace: cleanText(t.workspace),
      workspaceId: typeof t.workspaceId === 'string' && t.workspaceId ? t.workspaceId : null,
      projects: unique(t.projects || []),
      touched: unique(t.touched || []),
      touchedFiles: touchedFilesOf(t.touchedFiles),
    };
  }
  return { kind: 'project', project: t?.project ?? null };
}

function touchedFilesOf(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return {};
  const out = {};
  for (const [slug, n] of Object.entries(m)) if (typeof slug === 'string' && slug && Number.isInteger(n) && n >= 0) out[slug] = n;
  return out;
}

function buildSource(src) {
  if (!src || !src.type) return null;
  return {
    type: cleanText(src.type, 80),
    ref: cleanText(src.ref),
    url: cleanText(src.url, 2000),
    title: cleanText(src.title),
  };
}

function buildHuman(agentSteps, humanHours) {
  const hours = Number.isFinite(humanHours) ? Math.round(humanHours * 100) / 100 : 0;
  if (hours <= 0) return null;
  const byPhase = {};
  for (const s of agentSteps) {
    const h = Number(s?.humanHours);
    if (!s?.phase || !Number.isFinite(h) || h <= 0) continue;
    byPhase[s.phase] = Math.round(((byPhase[s.phase] || 0) + h) * 100) / 100;
  }
  return { hours, byPhase };
}

function buildCost(steps, totalCostUsd) {
  const byPhase = {};
  let sum = 0;
  for (const s of steps) {
    const c = Number(s?.costUsd) || 0;
    sum += c;
    if (s?.phase && c) byPhase[s.phase] = (byPhase[s.phase] || 0) + c;
  }
  for (const k of Object.keys(byPhase)) byPhase[k] = roundUsd(byPhase[k]);
  return { usd: roundUsd(Math.max(Number(totalCostUsd) || 0, sum)), byPhase };
}

function maxCyclePerPhase(agentSteps) {
  const out = {};
  for (const s of agentSteps) {
    if (!s.phase || !Number.isInteger(s.cycle)) continue;
    out[s.phase] = Math.max(out[s.phase] ?? 0, s.cycle);
  }
  return out;
}

const strList = (arr) => unique(Array.isArray(arr) ? arr.filter((x) => typeof x === 'string').map((x) => cleanText(x, 120)) : []);

function buildPolicy(p, attribution) {
  if (!p || typeof p !== 'object' || !p.home) return null;
  const n = p.night && typeof p.night === 'object' ? p.night : null;
  return {
    home: cleanText(p.home, 120),
    sha: typeof p.sha === 'string' && /^[0-9a-f]{7,40}$/i.test(p.sha) ? p.sha.slice(0, 7).toLowerCase() : null,
    overrides: strList(p.overrides),
    exceeded: strList(p.exceeded),
    deviations: strList(p.deviations),
    unattended: p.unattended === true,
    ...(n ? { night: { decisions: Math.max(0, Number(n.decisions) || 0), flagged: Math.max(0, Number(n.flagged) || 0) } } : {}),
    reason: attribution === 'none' ? null : cleanText(redactPaths(p.reason)),
  };
}

export function buildRunRecord(snap, { attribution = 'git-user', now = new Date() } = {}) {
  const result = RESULT_OF[snap?.status];
  if (!result) throw new RangeError(`not a terminal run status: ${snap?.status}`);
  const steps = Array.isArray(snap.steps) ? snap.steps : [];
  const agentSteps = steps.filter((s) => s && s.agentKey);
  const startMs = Date.parse(snap.startedAt);
  const endMs = Date.parse(snap.endedAt);
  const recordedAt = isoSec(now);
  const iv = snap.interventions || {};
  const keys = unique(snap.agentKeys?.length ? [...snap.agentKeys] : agentSteps.map((s) => s.agentKey));
  const models = unique(agentSteps.map((s) => s.modelUsed)).sort();
  const g = snap.git || {};
  return {
    v: RECORD_VERSION,
    id: String(snap.runId),
    worca: snap.worcaVersion ?? WORCA_VERSION,
    recordedAt,
    startedAt: isoSec(snap.startedAt) ?? recordedAt,
    endedAt: isoSec(snap.endedAt) ?? recordedAt,
    wallMs: Number.isFinite(startMs) && Number.isFinite(endMs) ? Math.max(0, endMs - startMs) : null,
    activeMs: num(snap.totalActiveMs),
    pausedMs: num(snap.pausedMs) ?? 0,
    result,
    failure: buildFailure(snap, result, agentSteps),
    workflow: snap.workflow
      ? {
        id: snap.workflow.id ?? null,
        name: cleanText(snap.workflow.name),
        version: Number.isInteger(snap.workflow.version) ? snap.workflow.version : null,
        rev: /^[0-9a-f]{8}$/.test(String(snap.workflow.rev || '')) ? snap.workflow.rev : null,
      }
      : null,
    target: buildTarget(snap.target),
    title: cleanText(snap.title),
    source: buildSource(snap.source),
    cost: buildCost(steps, snap.totalCostUsd),
    agents: { count: keys.length, keys, models },
    steps: agentSteps.length,
    cycles: maxCyclePerPhase(agentSteps),
    interventions: { questions: iv.questions | 0, pauses: iv.pauses | 0, resumes: iv.resumes | 0 },
    pr: snap.pr && (snap.pr.url || snap.pr.number != null)
      ? { number: Number.isInteger(snap.pr.number) ? snap.pr.number : null, url: cleanText(snap.pr.url, 2000), base: snap.prBase ?? null }
      : null,
    git: {
      branch: cleanText(g.branch),
      head: g.head ?? null,
      base: cleanText(g.base),
      filesChanged: num(g.filesChanged),
      insertions: num(g.insertions),
      deletions: num(g.deletions),
    },
    actor: attribution === 'none' ? null : cleanText(snap.actor),
    ...(attribution !== 'none' && PERSON_KEY_RE.test(String(snap.actorKey || '')) ? { actorKey: snap.actorKey } : {}),
    ...((t) => (t ? { tags: t } : {}))(buildTags(snap.tags)),
    ...((p) => (p ? { policy: p } : {}))(buildPolicy(snap.policy, attribution)),
    ...((h) => (h ? { human: h } : {}))(buildHuman(agentSteps, snap.humanHours)),
  };
}

function buildTags(list) {
  const tags = normaliseTags(Array.isArray(list) ? list.filter((t) => typeof t === 'string' && !parseTag(t).error) : []).tags;
  return tags.length ? tags : null;
}

export function isMockRun(harness) {
  return !!harness?.claude?.mock || isMockEnv();
}

function log(harness, level, text) {
  try { harness?._log?.('metrics', level, text); } catch {}
}

async function readResults(pipelineDir) {
  if (!pipelineDir) return null;
  try { return JSON.parse(await readRegularText(join(pipelineDir, RESULTS_FILE))); } catch { return null; }
}

// Why: filesChanged counts the deleted files already; adding filesDeleted would count them twice.
const changedFiles = (s) => (s ? (s.filesNew | 0) + (s.filesChanged | 0) : 0);

function withUiPhases(steps, graph) {
  const uiPhaseOf = new Map((graph?.nodes || []).map((n) => [n.id, n.uiPhase]));
  return steps.map((s) => (s && s.agentKey
    ? { ...s, phase: uiPhaseOf.get(s.nodeId) || UI_PHASE[s.agentKey] || s.phase || s.agentKey }
    : s));
}

function graphRev(graph) {
  if (!graph || typeof graph !== 'object') return null;
  try {
    const shape = {
      nodes: (Array.isArray(graph.nodes) ? graph.nodes : []).map((n) => ({ id: n?.id ?? null, kind: n?.kind ?? null, key: n?.key ?? null, config: n?.config ?? null })),
      wires: (Array.isArray(graph.wires) ? graph.wires : []).map((w) => ({ id: w?.id ?? null, from: w?.from ?? null, to: w?.to ?? null, maxCycles: w?.maxCycles ?? null })),
    };
    return createHash('sha1').update(JSON.stringify(shape)).digest('hex').slice(0, 8);
  } catch { return null; }
}

const shortCommit = (c) => (typeof c === 'string' && /^[0-9a-f]{7,40}$/i.test(c) ? c.slice(0, 8).toLowerCase() : null);

async function settledTitle(harness) {
  const st = harness.state || {};
  if (st.titleProvisional !== false && harness._titlePromise && typeof harness._titlePromise.then === 'function') {
    await Promise.race([harness._titlePromise.catch(() => {}), new Promise((r) => setTimeout(r, 5_000).unref?.())]);
  }
  return st.title;
}

function readSource(runId) {
  let row;
  try { row = prepare('SELECT source_type, source_ref FROM pipelines WHERE id = ?').get(runId); } catch { return null; }
  if (!row || !row.source_type || !row.source_ref) return null;
  let meta;
  try { meta = JSON.parse(row.source_ref); } catch { return null; }
  if (!meta || (meta.taskId == null && !meta.url)) return null;
  return { type: meta.sourceId || row.source_type, ref: meta.taskId != null ? String(meta.taskId) : null, url: meta.url ?? null, title: meta.title ?? null };
}

export async function snapshotFromHarness(harness, { status, error = null } = {}) {
  const st = harness.state || {};
  const runId = harness.pipeline?.id || st.id;
  const members = Array.isArray(harness.members) && harness.members.length
    ? harness.members
    : [{ projectKey: null, projectDir: harness.projectDir }];
  const slugOf = new Map();
  const overHttps = (dir) => teamOverHttps(dir) && ['origin', 'typed'].includes(teamRepoState(dir).kind);
  for (const m of members) {
    slugOf.set(m.projectKey ?? m.projectDir, m.workMode === 'folder' && !overHttps(m.projectDir) ? folderProjectSlug(m.projectDir) : (await projectSlug(m.projectDir)).slug);
  }
  const idDir = harness.isWorkspace ? (members.find((m) => m.workMode !== 'folder')?.projectDir ?? null) : harness.projectDir;
  const startedBy = actorForRecord(harness.state && harness.state.startedBy);
  const src = harness.state && harness.state.startedBySource;
  const gate = !!startedBy && (isSharedIdentity(src) || (src == null && (isGateName(startedBy) || isSignInAddress(startedBy))));
  const gateKey = gate ? sharedPersonKey(startedBy) : null;
  const results = await readResults(harness.pipeline?.dir);
  const summary = results?.summary || null;
  const branch = st.branch || null;
  const iv = harness._metricsIv || {};
  const tpl = harness.resolved?.template || null;
  const stepperTpl = st.stepper?.template || null;
  const target = harness.isWorkspace
    ? {
      kind: 'workspace',
      workspace: harness.workspace?.name ?? st.workspaceName ?? null,
      workspaceId: harness.workspace?.id ?? st.workspaceId ?? null,
      projects: [...slugOf.values()].sort(),
      touched: Object.entries(results?.perProject || {})
        .filter(([, r]) => changedFiles(r?.summary) > 0)
        .map(([key]) => slugOf.get(key)).filter(Boolean).sort(),
      touchedFiles: Object.fromEntries(Object.entries(results?.perProject || {})
        .filter(([key, r]) => slugOf.has(key) && changedFiles(r?.summary) > 0)
        .map(([key, r]) => [slugOf.get(key), changedFiles(r.summary)])),
    }
    : { kind: 'project', project: slugOf.values().next().value };
  return {
    status,
    error: error == null ? null : String(error?.message || error),
    runId,
    startedAt: st.startedAt,
    endedAt: st.updatedAt,
    totalActiveMs: st.totalActiveMs,
    totalCostUsd: st.totalCostUsd,
    humanHours: st.humanHours,
    steps: withUiPhases(st.steps || [], st.stepper?.graph),
    subAgents: st.subAgents || [],
    workflow: {
      // Why: `||`, not `??`: a run that ended early has an empty id and name here, and they must fall through.
      id: tpl?.id || stepperTpl?.id || harness.workflowId || null,
      name: tpl?.name || stepperTpl?.name || null,
      version: tpl?.version ?? null,
      rev: graphRev(st.stepper?.graph),
    },
    agentKeys: harness.resolved?.agentKeys ? Array.from(harness.resolved.agentKeys) : null,
    target,
    title: await settledTitle(harness),
    source: readSource(runId),
    tags: (() => { try { return readRunTags(runId); } catch { return []; } })(),
    pr: (() => { try { return readPrState(runId); } catch { return null; } })(),
    prBase: branch?.source ?? null,
    git: {
      branch: branch?.feature ?? null,
      head: shortCommit(branch?.commit),
      base: branch?.source ?? null,
      filesChanged: summary ? changedFiles(summary) : null,
      insertions: summary ? summary.linesAdded ?? null : null,
      deletions: summary ? summary.linesRemoved ?? null : null,
    },
    interventions: { questions: iv.questions | 0, pauses: iv.pauses | 0, resumes: iv.resumes | 0 },
    pausedMs: Number.isFinite(iv.pausedMs) ? iv.pausedMs : 0,
    lastPause: iv.lastPauseReason
      ? { reason: iv.lastPauseReason, detail: iv.lastPauseDetail ?? null }
      : harness.pauseReason ? { reason: harness.pauseReason, detail: harness.pauseDetail ?? null } : null,
    actor: gateKey ? `${gateKey}${SHARED_ACTOR_SUFFIX}` : actorForRecord(harness.state && harness.state.startedBy) ?? (idDir ? await gitUserName(idDir) : null),
    actorKey: gateKey ?? (actorForRecord(harness.state && harness.state.startedBy) ? null : personKey(idDir ? await gitUserEmail(idDir) : null)),
    policy: (() => { const p = readPolicyState(runId); return p.home ? { ...p, unattended: p.unattended === true || !!harness.auto || harness.state?.night?.decisions > 0 } : null; })(),
  };
}

export const PERSON_KEY_RE = /^[0-9a-f]{16}$/;
const MACHINE_EMAIL_RE = /@local$/i;

export function personKey(email) {
  const e = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!e || !e.includes('@') || MACHINE_EMAIL_RE.test(e)) return null;
  return createHash('sha256').update(`worca:${e}`).digest('hex').slice(0, 16);
}

export const SHARED_ACTOR_SUFFIX = '@shared';
export const SHARED_ACTOR_RE = /^[0-9a-f]{16}@shared$/;

export function sharedPersonKey(value) {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!v || MACHINE_EMAIL_RE.test(v)) return null;
  return createHash('sha256').update(`worca:${v}`).digest('hex').slice(0, 16);
}

export function sharedActor(value) {
  const k = sharedPersonKey(value);
  return k ? `${k}${SHARED_ACTOR_SUFFIX}` : null;
}

export function actorForRecord(startedBy) {
  return typeof startedBy === 'string' && startedBy.trim() && startedBy !== 'local' ? startedBy.trim() : null;
}

let _recorder = null;
let scheduleFlush = realScheduleFlush;

export async function recordRunMetrics(harness, opts = {}) {
  try {
    if (_recorder) return await _recorder(harness, opts);
    return await recordImpl(harness, opts);
  } catch (err) {
    log(harness, 'warn', `team metrics: ${err?.message || err}`);
    return { recorded: false, reason: 'error', error: String(err?.message || err) };
  }
}

async function recordImpl(harness, { status, error = null, now = new Date() }) {
  if (!ENDED_SET.has(status)) return { recorded: false, reason: 'non-terminal' };
  if (!harness?.pipeline?.id) return { recorded: false, reason: 'no-pipeline' };
  if (isMockRun(harness)) return { recorded: false, reason: 'mock' };
  const runId = harness.pipeline.id;
  if (harness?.opts?.workflowTest === true || isTestPipeline(runId)) return { recorded: false, reason: 'test' };
  const sink = harness.isWorkspace
    ? await resolveWorkspaceSink(harness.workspace?.id, { discover: 'if-missing' })
    : await resolveProjectSink(harness.projectDir, { discover: teamRunDiscover(harness.workMode || 'git', harness.projectDir) });
  if (!sink.ok) {
    if (sink.reason === 'delegate-invalid' || sink.reason === 'home-stale' || sink.code === 'CONFIG_UNKNOWN') {
      log(harness, 'warn', `team metrics: not recorded: ${sink.detail}`);
      const reason = sink.code === 'CONFIG_UNKNOWN' ? 'config-unknown' : sink.reason;
      writeRunLedger(runId, { state: 'skipped', reason, detail: sink.detail });
    }
    return { recorded: false, reason: sink.reason };
  }
  if (!sink.record) {
    writeRunLedger(runId, { state: 'skipped', slug: sink.slug, reason: 'opted-out' });
    return { recorded: false, reason: 'opted-out' };
  }
  const snap = await snapshotFromHarness(harness, { status, error });
  const record = buildRunRecord(snap, { attribution: sink.attribution, now });
  const file = await writeOutbox(sink.slug, record);
  writeRunLedger(runId, { state: 'pending', slug: sink.slug, file });
  scheduleFlush(sink.slug);
  log(harness, 'info', `team metrics: recorded to ${sink.slug} (${file}); push scheduled`);
  return { recorded: true, slug: sink.slug, file };
}

export const _testing = {
  setRecorder(fn) { _recorder = fn; },
  setScheduleFlush(fn) { scheduleFlush = fn; },
  reset() { _recorder = null; scheduleFlush = realScheduleFlush; },
};
