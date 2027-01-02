import { join } from 'node:path';
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { projectKey } from '../store.mjs';
import { worcaHome } from '../home.mjs';
import { workModeOfRow } from '../project-kind.mjs';
import { rollupChanges } from '../folder-members.mjs';
import { readRegularText, readRegularTextSync } from '../regular-file.mjs';
import { RETAIN_REASONS, RUN_MANIFEST_FILE } from '../run-manifest.mjs';
import { branchExists, diffShortstat, commitsAhead, gitOutput } from '../git-info.mjs';
import { mayBeThere, notThere } from '../real-folder.mjs';
import { getDb } from '../db.mjs';
import { changedFileCount } from '../workspace-prs.mjs';
import { runReviewStats } from '../../shared/review/quality.mjs';
import { capabilitiesOf } from '../../shared/workflow-capabilities.mjs';
import { readRunTags } from '../run-tags-store.mjs';
import { readRunLabels } from '../run-labels-store.mjs';
import { parsePlanRef } from '../../shared/plan-input.mjs';
import { ENDED_SET, LIVE_SET } from '../../shared/run-status.mjs';
import { WORK_DIR_NAME, isNoProjectKey } from '../../shared/no-project.mjs';
import { parseJsonOr } from '../json-file.mjs';
import { j, s, projectDirOfRow, readStoreMeta, findPipelineRowById, runDirForRow } from './run-rows.mjs';
import { listSubAgents } from './run-parts.mjs';

export function isMockSetup(raw) {
  try { return JSON.parse(raw || 'null')?.mock === true; } catch { return false; }
}

export function toPipelineRow(o) {
  const workspaceMeta = o.target === 'workspace'
    ? s({
        workspaceId: o.workspaceId ?? null,
        workspaceName: o.workspaceName ?? null,
        workspaceDescription: o.workspaceDescription ?? '',
        projectKeys: Array.isArray(o.projectKeys) ? o.projectKeys : [],
        projects: Array.isArray(o.projects) ? o.projects : [],
        checkpointRefs: o.checkpointRefs ?? {},
        branches: o.branches ?? {},
        runRootMode: o.runRootMode ?? null,
        ...(o.workMode && o.workMode !== 'git' ? { workMode: o.workMode } : {}),
      })
    : null;
  return {
    id: o.id,
    project_key: o.projectKey ?? (o.projectDir ? projectKey(o.projectDir) : null),
    workspace_key: o.workspaceKey ?? null,
    target: o.target ?? 'project',
    title: o.title ?? null,
    base_name: o.baseName ?? null,
    date_prefix: o.datePrefix ?? null,
    status: o.status ?? 'created',
    phase: o.phase ?? 'created',
    cycle: Number.isFinite(o.cycle) ? o.cycle : 0,
    started_at: o.startedAt ?? null,
    updated_at: o.updatedAt ?? null,
    total_cost_usd: Number.isFinite(o.totalCostUsd) ? o.totalCostUsd : 0,
    total_active_ms: Number.isFinite(o.totalActiveMs) ? o.totalActiveMs : 0,
    elapsed_ms: Number.isFinite(o.elapsedMs) ? Math.round(o.elapsedMs) : null,
    elapsed_since: Number.isFinite(o.elapsedMs) && Number.isFinite(o.elapsedSince) ? o.elapsedSince : null,
    human_hours: Number.isFinite(o.humanHours) ? o.humanHours : 0,
    prompt: o.prompt ?? null,
    branch: s(o.branch),
    workspace_meta: workspaceMeta,
    stepper: s(o.stepper),
    tools: s(o.tools),
    resume_point: o.resumePoint == null ? null : s(o.resumePoint),
    source_type: o.sourceType ?? 'prompt',
    source_ref: s(o.sourceMeta),
    guardrails_id: o.guardrailsId ?? null,
    started_by: o.startedBy ?? null,
    started_by_source: o.startedBySource ?? null,
    review_stats: (() => { const r = runReviewStats(o.roleReviews); return r ? s(r) : null; })(),
    outcome: (o.engine === 2 || o.endReached !== undefined || (typeof o.runEngine === 'string' && o.runEngine !== 'claude') || Array.isArray(o.runEngines))
      ? s({
          endReached: !!o.endReached,
          result: o.result ?? null,
          warnings: Array.isArray(o.warnings) ? o.warnings : [],
          ...(Array.isArray(o.openIssues) && o.openIssues.length ? { openIssues: o.openIssues } : {}),
          ...(Array.isArray(o.scopeNotices) && o.scopeNotices.length ? { scopeNotices: o.scopeNotices } : {}),
          wireDeliveries: o.wireDeliveries ?? {},
          tokens: o.tokens ?? {},
          ...(o.reviewStop && typeof o.reviewStop.reason === 'string' ? { reviewStop: { reason: o.reviewStop.reason, nodeId: o.reviewStop.nodeId ?? null } } : {}),
          ...(o.nothingChanged === true ? { nothingChanged: true } : {}),
          ...(typeof o.runEngine === 'string' && o.runEngine && o.runEngine !== 'claude' ? { runEngine: o.runEngine } : {}),
          ...(validEngines(o.runEngines) ? { runEngines: validEngines(o.runEngines) } : {}),
          ...(o.sessionHosts && typeof o.sessionHosts === 'object' && Object.keys(o.sessionHosts).length ? { sessionHosts: o.sessionHosts } : {}),
          ...(hasProgressFacts(o.progressFacts) ? { progressFacts: o.progressFacts } : {}),
          ...(typeof o.execEnv === 'string' && o.execEnv !== 'local' ? { execEnv: o.execEnv } : {}),
          ...(Array.isArray(o.execEnvReview) && o.execEnvReview.length ? { execEnvReview: o.execEnvReview } : {}),
        })
      : null,
  };
}

export function totalsFor(row) {
  const agg = getDb().prepare(`
    SELECT COUNT(cost_usd) cc, SUM(cost_usd) sc, COUNT(active_ms) ca, SUM(active_ms) sa
    FROM pipeline_steps WHERE pipeline_id = ?
  `).get(row.id) || {};
  const cost = row.total_cost_usd > 0
    ? row.total_cost_usd
    : (agg.cc ? Math.round((agg.sc || 0) * 1e4) / 1e4 : null);
  const active = row.total_active_ms > 0
    ? row.total_active_ms
    : (agg.ca ? (agg.sa || 0) : null);
  return { cost, active };
}

export function rowElapsedMs(row) {
  const ms = Number(row.elapsed_ms) || 0;
  if (row.elapsed_since == null) return ms > 0 ? ms : null;
  const seen = Date.parse(row.heartbeat_at || row.updated_at);
  return ms + (Number.isFinite(seen) ? Math.max(0, seen - row.elapsed_since) : 0);
}

export function branchRecordsOf(row) {
  const branch = typeof row.branch === 'string' ? j(row.branch, null) : row.branch;
  const wm = typeof row.workspace_meta === 'string' ? j(row.workspace_meta, null) : row.workspace_meta;
  const workspaceBranches = wm?.branches || row.branches;
  const isWorkspace = row.target === 'workspace' && workspaceBranches && typeof workspaceBranches === 'object';
  return isWorkspace ? Object.entries(workspaceBranches) : [[row.project_key ?? row.projectKey ?? null, branch]];
}

export function mergeBackFor(row) {
  if (!row || typeof row !== 'object') return null;
  const members = [];
  for (const [projectKey_, br] of branchRecordsOf(row)) {
    if (!br || br.sameAsSource !== true) continue;
    const mb = br.mergeBack && typeof br.mergeBack === 'object' ? br.mergeBack : null;
    members.push({ projectKey: projectKey_ || null, source: br.source || null, branch: br.feature || null,
      merged: mb ? mb.merged === true : null, kind: mb?.kind || null, reason: mb?.reason || null, sha: mb?.sha || null,
      paths: Array.isArray(mb?.paths) ? mb.paths : [], holder: mb?.holder || null });
  }
  return members.length ? { merged: members.every((m) => m.merged === true), members } : null;
}

export const landedTip = (br) => br?.mergeBack?.sha || br?.commit || null;

export async function landedOnSource(projectDir, { feature, source, sha = null } = {}) {
  if (!projectDir || !feature || !source) return false;
  const there = await branchExists(projectDir, feature);
  if (there === null) return false;
  if (there) return (await commitsAhead(projectDir, source, feature)) === 0;
  if (!sha) return true;
  if (!/^[0-9a-f]{7,64}$/i.test(sha)) return false;
  return (await gitOutput(projectDir, ['merge-base', '--is-ancestor', sha, `refs/heads/${source}`])) !== null;
}

export async function settleLandedMergeBack(mb, repoDir, feature, source, tip) {
  if (!mb || mb.merged || !repoDir || !feature || !source) return mb;
  const members = await Promise.all(mb.members.map(async (m) => {
    if (m.merged !== false || m.branch !== feature) return m;
    const landed = await landedOnSource(repoDir, { feature, source, sha: tip });
    return landed ? { ...m, merged: true, kind: null, reason: null, landed: true } : m;
  }));
  return { merged: members.every((m) => m.merged === true), members };
}

export async function sourceShipFacts(row, repoDir) {
  if (!row || row.target === 'workspace') return null;
  const branchObj = j(row.branch, null);
  const feature = branchObj?.feature ?? null;
  const source = branchObj?.source ?? null;
  const mergeBack = await settleLandedMergeBack(mergeBackFor(row), repoDir, feature, source, landedTip(branchObj));
  if (!mergeBack) return null;
  const out = { sameAsSource: true, sourceBranch: source, mergeBack: { merged: mergeBack.merged } };
  if (mergeBack.merged === true && repoDir && source) {
    const { sourcePushStatus } = await import('../project-sync.mjs');
    const push = await sourcePushStatus(repoDir, branchObj, row.project_key ?? null);
    if (push) out.push = push;
  }
  return out;
}

export function retainedWorkFor(row) {
  if (!row || typeof row !== 'object') return null;
  const members = [];
  for (const [projectKey_, br] of branchRecordsOf(row)) {
    const failure = br?.commitFailed;
    const worktreeDir = br?.worktreeDir;
    if (!failure || !worktreeDir || !mayBeThere(worktreeDir)) continue;
    members.push({
      projectKey: projectKey_ || null,
      worktreeDir,
      branch: br?.feature || br?.branch || null,
      code: failure.code || null,
      step: failure.step || null,
      message: failure.message || '',
      at: failure.at || null,
    });
  }
  if (!members.length) return null;
  return { reason: members[0].code || 'unknown', members };
}

export function folderApplyRetainFor(row) {
  const members = openCopiesOf(row).filter(([, br]) => mayBeThere(br.copyDir)).map(([pk, br]) => ({ projectKey: pk || null, copyDir: br.copyDir }));
  return members.length ? { reason: 'folder-apply', members } : null;
}
export function openCopiesOf(row) {
  if (!row || typeof row !== 'object') return [];
  const ws = row.target === 'workspace' ? workspaceFolderRecords(row) : null;
  if (!ws && workModeOfRow(row) !== 'folder') return [];
  if (ws && capabilitiesOf(j(row.stepper, null)?.template?.id).readOnlyBranches) return [];
  return (ws || branchRecordsOf(row)).filter(([, br]) => br?.copyDir && br.changes?.state !== 'applied' && br.changes?.state !== 'discarded');
}

const NOT_WORK_RE = /^(\.git|\.claude|\.cursor|\.agents|\.DS_Store|\._.*)$/;

export function unharvestedWorkFor(row) {
  if (!row || !(isNoProjectKey(row.project_key) || workModeOfRow(row) === 'none') || LIVE_SET.has(String(row.status || '').toLowerCase())) return null;
  if (branchRecordsOf(row).some(([, br]) => br?.workSettled)) return null;
  const root = join(worcaHome(), 'runs', String(row.id));
  const work = join(root, WORK_DIR_NAME);
  try { if (!lstatSync(work).isDirectory()) return null; } catch (err) { if (notThere(err)) return null; }
  try { if (parseJsonOr(readRegularTextSync(join(root, RUN_MANIFEST_FILE), { maxBytes: 4 * 1024 * 1024 }), null)?.workHarvested) return null; } catch {}
  try { if (readdirSync(work).every((name) => NOT_WORK_RE.test(name))) return null; } catch {}
  return { reason: RETAIN_REASONS.WORK_COPY_FAILED, members: [{ projectKey: row.project_key || null, copyDir: work }] };
}

export function outOfSight(row, br) {
  if (br?.copyDir) return !['applied', 'discarded'].includes(br.changes?.state) && !existsSync(br.copyDir);
  if (br?.worktreeDir) return !br.worktreeRemoved && !existsSync(br.worktreeDir);
  return workModeOfRow(row) === 'none' && !existsSync(join(worcaHome(), 'runs', String(row.id)));
}

export function cameBackFor(row) {
  if (!row?.archived_at) return null;
  const say = (record, wayOut) => ({ ...record, wayOut: row.deleted_at ? 'the run was deleted: copy what you need out of there, then delete that folder' : wayOut });
  const kept = retainedWorkFor(row);
  if (kept) return say(kept, 'restore the run, then discard its worktree');
  const members = (checkoutRecordsFor(row)?.members || []).filter((m) => !m.external);
  if (members.length) return say({ reason: RETAIN_REASONS.CHECKOUT, members }, 'restore the run, then discard its checkout');
  const unseen = new Map(branchRecordsOf(row).filter(([, br]) => br?.unseenAtArchive));
  const trees = [...unseen].filter(([, br]) => br.worktreeDir && !br.worktreeRemoved && mayBeThere(br.worktreeDir)).map(([pk, br]) => ({ projectKey: pk || null, worktreeDir: br.worktreeDir }));
  if (trees.length) return say({ reason: 'uncommitted', members: trees }, 'restore the run, then copy what you need out of there before you archive it again');
  const copies = folderApplyRetainFor(row);
  const files = copies || unharvestedWorkFor(row);
  const back = (files?.members || []).filter((m) => unseen.has(m.projectKey));
  if (!back.length) return null;
  const ended = ENDED_SET.has(row.status);
  const byHand = 'copy what you need out of there, then restore the run and archive it again';
  if (!copies) return say({ ...files, members: back }, ended ? 'restore the run: the next start of Worca moves its files to where they are kept' : byHand);
  return say({ ...files, members: back }, ended && back.every((m) => unseen.get(m.projectKey).changes?.state === 'pending') ? 'restore the run, then apply or discard its changes' : byHand);
}

export function unappliedCopyFact(row) {
  if (unharvestedWorkFor(row)) return { unappliedCopy: true };
  if (!folderApplyRetainFor(row)) return {};
  if (row.target !== 'workspace' || row.stepper !== undefined) return { unappliedCopy: true };
  const { stepper = null } = getDb().prepare('SELECT stepper FROM pipelines WHERE id = ?').get(row.id) || {};
  return folderApplyRetainFor({ ...row, stepper }) ? { unappliedCopy: true } : {};
}

function workspaceFolderRecords(row) {
  const wm = typeof row?.workspace_meta === 'string' ? j(row.workspace_meta, null) : row?.workspace_meta;
  const projects = Array.isArray(wm?.projects) ? wm.projects : (Array.isArray(row?.projects) ? row.projects : []);
  const branches = (wm?.branches && typeof wm.branches === 'object' ? wm.branches : row?.branches) || {};
  return projects.filter((p) => p && p.workMode === 'folder' && typeof p.projectKey === 'string')
    .map((p) => [p.projectKey, branches[p.projectKey] || null]);
}

export function folderFacts(row) {
  const workMode = workModeOfRow(row);
  if (row?.target === 'workspace') {
    const changes = rollupChanges(workspaceFolderRecords(row).map(([, br]) => br?.changes).filter(Boolean));
    return { ...(workMode !== 'git' ? { workMode } : {}), ...(changes ? { changes } : {}) };
  }
  if (workMode === 'git') return {};
  const br = typeof row?.branch === 'string' ? j(row.branch, null) : row?.branch;
  const changes = br && typeof br === 'object' ? br.changes : null;
  return { workMode, ...(changes ? { changes: { state: changes.state, counts: changes.counts } } : {}) };
}

export const BASE_RANK = { conflicts: 4, error: 3, 'no-branch': 2, clean: 1, 'up-to-date': 0 };
export function baseCheckSummary(c) {
  if (!c || typeof c !== 'object' || !c.status) return null;
  return { status: c.status, base: c.base ?? null, behind: Number.isFinite(c.behind) ? c.behind : null,
    fileCount: c.fileCount | 0, kind: c.kind ?? null, stale: !!c.stale, at: c.at ?? null };
}

export function checkoutRecordsFor(row) {
  if (!row || typeof row !== 'object') return null;
  const members = [];
  for (const [pk, br] of branchRecordsOf(row)) {
    const c = br?.checkout;
    const dir = c?.external ? c.dir : br?.worktreeDir;
    if (!c || !dir || !mayBeThere(dir)) continue;
    members.push({ projectKey: pk || null, worktreeDir: dir, branch: br.feature || null,
      at: c.at || null, policy: c.policy || 'on-demand', setup: c.setup || { status: 'none' }, ...(c.external ? { external: true } : {}) });
  }
  return members.length ? { members } : null;
}

const RESULTS_FILE = 'results.json';

export async function readResultsJson(dir) {
  if (!dir) return null;
  try {
    return parseJsonOr(await readRegularText(join(dir, RESULTS_FILE)), null, { accept: 'object' });
  } catch {
    return null;
  }
}

export async function readRunResultsForRow(row) {
  if (!row) return null;
  try { return await readResultsJson(await runDirForRow(row)); } catch { return null; }
}

export async function readRunResultsById(pipelineId) {
  return readRunResultsForRow(getDb().prepare('SELECT * FROM pipelines WHERE id = ?').get(String(pipelineId)));
}

export async function memberChangeEvidence(m, { summary = null, counts = null, live = true } = {}) {
  const unknown = { affected: null, files: null, added: null, removed: null, frozen: false };
  if (summary) {
    const files = changedFileCount(summary);
    return { affected: files > 0, files, added: summary.linesAdded | 0, removed: summary.linesRemoved | 0, frozen: true };
  }
  if (counts) {
    const files = (counts.added | 0) + (counts.modified | 0) + (counts.deleted | 0);
    return { affected: files > 0, files, added: null, removed: null, frozen: false };
  }
  if (!live || !m.projectDir || !m.feature || !m.source) return unknown;
  const n = await commitsAhead(m.projectDir, m.source, m.feature);
  if (n == null) return unknown;
  if (n === 0) return { affected: false, files: 0, added: 0, removed: 0, frozen: false };
  const d = await diffShortstat(m.projectDir, m.source, m.feature);
  return { affected: true, files: null, added: d.added, removed: d.removed, frozen: false };
}

export const frozenSummary = (entry) => (entry && !entry.carriedOver && entry.summary) || null;

export async function memberChangeFacts(row, members, results, { live = true } = {}) {
  const workspace = row.target === 'workspace';
  const wm = workspace ? j(row.workspace_meta, null) || {} : {};
  const folderKeys = new Set((wm.projects || []).filter((p) => p && p.workMode === 'folder').map((p) => p.projectKey));
  const perProject = results && results.perProject && typeof results.perProject === 'object' ? results.perProject : null;
  const runSummary = results && results.summary && typeof results.summary === 'object' ? results.summary : null;
  const out = new Map();
  await Promise.all(members.map(async (m) => {
    const summary = workspace ? frozenSummary(perProject?.[m.projectKey]) : runSummary;
    const counts = m.br?.changes?.counts || null;
    const ev = await memberChangeEvidence(
      { projectDir: m.projectDir, feature: m.br?.feature || null, source: m.br?.source || null },
      { summary, counts, live });
    out.set(m.projectKey, { affected: ev.affected, files: ev.files, added: ev.added, removed: ev.removed,
      workMode: folderKeys.has(m.projectKey) ? 'folder' : 'git' });
  }));
  return out;
}

export function frozenDiffCounts(res) {
  const sum = res?.summary;
  if (!Number.isFinite(sum?.linesAdded) || !Number.isFinite(sum?.linesRemoved)) return null;
  return { added: sum.linesAdded, removed: sum.linesRemoved };
}

export function resultsChecksCount(res) {
  if (!res) return null;
  if (res.perProject && typeof res.perProject === 'object') {
    return Object.values(res.perProject)
      .reduce((n, p) => n + (Array.isArray(p?.keyThingsToCheck) ? p.keyThingsToCheck.length : 0), 0);
  }
  return Array.isArray(res.keyThingsToCheck) ? res.keyThingsToCheck.length : 0;
}

export function resultsFilesCount(res) {
  const s = res?.summary;
  if (!s || typeof s !== 'object') return null;
  return (Number(s.filesNew) || 0) + (Number(s.filesChanged) || 0) + (Number(s.filesDeleted) || 0);
}

function stepRowToStep(r) {
  const step = {
    key: r.key, phase: r.phase ?? undefined, cycle: r.cycle ?? undefined,
    status: r.status ?? undefined, startedAt: r.started_at ?? undefined,
    updatedAt: r.updated_at ?? undefined,
    activeMs: r.active_ms ?? 0,
    runningSince: r.running_since == null ? null : Number(r.running_since),
    costUsd: r.cost_usd ?? 0,
    sessionId: r.session_id ?? undefined,
    skills: j(r.skills, []),
    graphifyCount: r.graphify_count ?? undefined,
  };
  if (r.node_id != null) step.nodeId = r.node_id;
  if (r.step_index != null) step.stepIndex = r.step_index;
  if (r.execution_id != null) step.executionId = r.execution_id;
  if (r.exec_kind != null) step.kind = r.exec_kind;
  if (r.agent_key != null) step.agentKey = r.agent_key;
  if (r.ended_at != null) step.endedAt = r.ended_at;
  if (r.execution_id != null && r.cycle != null) step.ordinal = r.cycle;
  if (r.exec_trigger != null) step.trigger = j(r.exec_trigger, { wireIds: [], freshPorts: [] });
  if (r.exec_result != null) step.result = j(r.exec_result, null);
  if (r.human_hours != null) step.humanHours = r.human_hours;
  if (r.human_signals != null) step.humanSignals = j(r.human_signals, null);
  const em = r.exec_meta != null ? j(r.exec_meta, null) : null;
  if (em) {
    if (em.taskId != null) step.taskId = em.taskId;
    if (em.parentExecutionId != null) step.parentExecutionId = em.parentExecutionId;
    if (em.title != null) step.title = em.title;
    if (em.phaseOrdinal != null) step.phaseOrdinal = em.phaseOrdinal;
    if (em.taskIndex != null) step.taskIndex = em.taskIndex;
    if (em.taskTotal != null) step.taskTotal = em.taskTotal;
    if (em.nodeKey != null) step.nodeKey = em.nodeKey;
    if (em.runtime != null) step.runtime = em.runtime;
    if (em.exitCode != null) step.exitCode = em.exitCode;
    if (em.bridgeCalls != null) { step.bridgeCalls = em.bridgeCalls; step.bridgeContinued = em.bridgeContinued ?? 0; }
    if (em.bridgeFreeCalls) step.bridgeFreeCalls = em.bridgeFreeCalls;
    if (em.auxCosts && typeof em.auxCosts === 'object') step.auxCosts = em.auxCosts;
    if (em.stoppedTurns && typeof em.stoppedTurns === 'object') step.stoppedTurns = em.stoppedTurns;
    if (em.sessionCosts && typeof em.sessionCosts === 'object') step.sessionCosts = em.sessionCosts;
    if (em.memory && typeof em.memory === 'object') step.memory = em.memory;
    if (em.session && typeof em.session === 'object') step.session = em.session;
    if (em.modelUsed != null) step.modelUsed = em.modelUsed;
  }
  return step;
}

export const bareWorkspaceKey = (row) => (row.workspace_key ? String(row.workspace_key).replace(/^workspaces\//, '') : null);

export function planRefState(ref) {
  return { ...ref, ...(ref.run ? { source: resolveRerunOf(ref.run) } : {}) };
}

export function resolveRerunOf(id) {
  if (typeof id !== 'string' || !id) return null;
  const row = findPipelineRowById(id);
  if (!row || row.deleted_at) return { id, key: null, title: null, exists: false };
  const ws = bareWorkspaceKey(row);
  return { id: row.id, key: ws ? `workspaces/${ws}` : row.project_key, title: row.title ?? null, exists: true };
}

export function listRunSteps(pipelineId) {
  return getDb().prepare(`
    SELECT key, node_id, phase, step_index, cycle, status, started_at, updated_at,
           active_ms, running_since, cost_usd, session_id, skills, graphify_count,
           execution_id, exec_kind, agent_key, ended_at, exec_trigger, exec_result, exec_meta,
           human_hours, human_signals
    FROM pipeline_steps WHERE pipeline_id = ? ORDER BY rowid
  `).all(pipelineId).map(stepRowToStep);
}

export function rowToState(row) {
  if (!row) return null;
  const state = {
    id: row.id,
    title: row.title ?? null,
    projectKey: row.project_key ?? null,
    status: row.status ?? 'unknown',
    phase: row.phase ?? null,
    cycle: row.cycle ?? 0,
    startedAt: row.started_at ?? null,
    updatedAt: row.updated_at ?? null,
    totalCostUsd: row.total_cost_usd ?? 0,
    totalActiveMs: row.total_active_ms ?? 0,
    elapsedMs: rowElapsedMs(row),
    humanHours: Number(row.human_hours || 0),
    prompt: row.prompt ?? null,
    baseName: row.base_name ?? null,
    datePrefix: row.date_prefix ?? null,
    branch: j(row.branch, null),
    stepper: j(row.stepper, null),
    tools: j(row.tools, null),
    guardrailsId: row.guardrails_id ?? null,
    mock: isMockSetup(row.run_setup),
    startedBy: row.started_by ?? null,
    startedBySource: row.started_by_source ?? null,
    scheduledFor: row.scheduled_for ?? null,
    scheduleId: row.schedule_id ?? null,
    archivedAt: row.archived_at ?? null,
    resumable: row.resume_point != null,
    steps: listRunSteps(row.id),
    subAgents: listSubAgents(row.id),
    tags: readRunTags(row.id),
    labels: readRunLabels(row.id),
  };
  const rp = j(row.resume_point, null);
  state.pauseReason = typeof rp?.pauseReason === 'string' ? rp.pauseReason : null;
  state.lastAction = rp && rp.lastAction && typeof rp.lastAction.by === 'string' ? { ...rp.lastAction } : null;
  state.pauseDetail = typeof rp?.pauseDetail === 'string' ? rp.pauseDetail : null;
  state.limitEngine = typeof rp?.limitEngine === 'string' ? rp.limitEngine : null;
  state.limitResetAt = typeof rp?.limitResetAt === 'string' ? rp.limitResetAt : null;
  state.modelConfirm = rp?.modelConfirm && typeof rp.modelConfirm.model === 'string' ? { ...rp.modelConfirm } : null;
  state.limitModel = typeof rp?.limitModel === 'string' ? rp.limitModel : null;
  state.limitScope = rp?.limitScope === 'model' || rp?.limitScope === 'connection' ? rp.limitScope : null;
  state.runEngine = runEngineOfRow(row);
  const runEngines = runEnginesOfRow(row);
  if (runEngines) state.runEngines = runEngines;
  if (row.rerun_of) state.rerunOf = resolveRerunOf(row.rerun_of);
  if (row.plan_ref) {
    const ref = parsePlanRef(row.plan_ref);
    if (ref) state.planRef = planRefState(ref);
  }
  const execEnv = execEnvOfRow(row);
  if (execEnv) state.execEnv = execEnv;
  const outcome = j(row.outcome, null);
  if (outcome) {
    state.engine = 2;
    state.endReached = !!outcome.endReached;
    state.result = outcome.result ?? null;
    state.warnings = Array.isArray(outcome.warnings) ? outcome.warnings : [];
    state.openIssues = Array.isArray(outcome.openIssues) ? outcome.openIssues : [];
    state.scopeNotices = Array.isArray(outcome.scopeNotices) ? outcome.scopeNotices : [];
    state.wireDeliveries = outcome.wireDeliveries ?? {};
    state.tokens = outcome.tokens ?? {};
    if (outcome.reviewStop && typeof outcome.reviewStop.reason === 'string') state.reviewStop = { ...outcome.reviewStop };
    if (outcome.nothingChanged === true) state.nothingChanged = true;
    if (outcome.sessionHosts && typeof outcome.sessionHosts === 'object') state.sessionHosts = outcome.sessionHosts;
    if (outcome.progressFacts && typeof outcome.progressFacts === 'object' && !Array.isArray(outcome.progressFacts)) state.progressFacts = outcome.progressFacts;
    if (Array.isArray(outcome.execEnvReview)) state.execEnvReview = outcome.execEnvReview;
    state.active = [];
    state.gate = null;
  }
  state.projectDir = projectDirOfRow(row);
  if (row.target === 'workspace') {
    const wm = j(row.workspace_meta, {}) || {};
    state.target = 'workspace';
    state.workspaceKey = row.workspace_key ?? null;
    state.workspaceId = wm.workspaceId ?? row.workspace_key ?? null;
    state.workspaceName = wm.workspaceName ?? null;
    state.workspaceDescription = wm.workspaceDescription ?? '';
    state.projectKeys = wm.projectKeys ?? [];
    state.projects = wm.projects ?? [];
    state.checkpointRefs = wm.checkpointRefs ?? {};
    state.branches = wm.branches ?? {};
    state.runRootMode = wm.runRootMode ?? null;
    const wmeta = readStoreMeta(row.workspace_key);
    if (!state.projectDir) state.projectDir = Array.isArray(wmeta?.projectPaths) ? (wmeta.projectPaths[0] ?? null) : null;
  }
  const wm = workModeOfRow(row); if (wm !== 'git') state.workMode = wm; const ch = state.branch?.changes; if (wm === 'folder' && ch) state.changes = { state: ch.state, counts: ch.counts };
  if (row.target === 'workspace') { const ff = folderFacts(row); if (ff.changes) state.changes = ff.changes; else delete state.changes; }
  return state;
}

export const RUN_ENGINE_SQL = `COALESCE(
             json_extract(CASE WHEN json_valid(outcome) THEN outcome END, '$.runEngine'),
             json_extract(CASE WHEN json_valid(resume_point) THEN resume_point END, '$.claude.engine'))`;
export const OUTCOME_NOTE_SQL = `(SELECT SUM(json_extract(o.value, '$.count'))
              FROM json_each(json_extract(CASE WHEN json_valid(outcome) THEN outcome END, '$.openIssues')) AS o) AS open_issue_count,
           json_extract(CASE WHEN json_valid(outcome) THEN outcome END, '$.endReached') AS end_reached,
           json_extract(CASE WHEN json_valid(outcome) THEN outcome END, '$.reviewStop.reason') AS review_stop_reason,
           json_extract(CASE WHEN json_valid(outcome) THEN outcome END, '$.nothingChanged') AS nothing_changed`;
export function runEngineOfRow(row) {
  if (!row) return 'claude';
  const outcome = j(row.outcome, null);
  if (outcome && typeof outcome.runEngine === 'string' && outcome.runEngine) return outcome.runEngine;
  const rp = j(row.resume_point, null);
  return typeof rp?.claude?.engine === 'string' && rp.claude.engine ? rp.claude.engine : 'claude';
}
export const RUN_ENGINES_SQL = `json_extract(CASE WHEN json_valid(outcome) THEN outcome END, '$.runEngines')`;

const validEngines = (v) => (Array.isArray(v) && v.length > 1 && v.every((e) => typeof e === 'string' && e) ? [...v] : null);
const hasProgressFacts = (pf) => !!pf && typeof pf === 'object'
  && (Object.keys(pf.tasks || {}).length > 0 || Object.keys(pf.reviews || {}).length > 0
    || (pf.roleReview !== null && typeof pf.roleReview === 'object'));
export function runEnginesOfJson(text) {
  if (typeof text !== 'string' || !text) return null;
  try { return validEngines(JSON.parse(text)); } catch { return null; }
}
export function runEnginesOfRow(row) {
  if (!row) return null;
  const outcome = j(row.outcome, null);
  return validEngines(outcome?.runEngines);
}
export function execEnvOfRow(row) {
  if (!row) return null;
  const outcome = j(row.outcome, null);
  if (outcome && typeof outcome.execEnv === 'string' && outcome.execEnv) return outcome.execEnv;
  const rp = j(row.resume_point, null);
  return typeof rp?.execEnv?.kind === 'string' && rp.execEnv.kind ? rp.execEnv.kind : null;
}
