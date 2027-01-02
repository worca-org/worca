import { join } from 'node:path';
import { projectKey, projectStorePath, isNoProjectKey, noProjectWorkDir, NO_PROJECT_KEY } from '../store.mjs';
import { NO_PROJECT_NAME } from '../../shared/no-project.mjs';
import { runOnboarded } from '../project-registry.mjs';
import { branchExists, diffShortstat, anyPrHost, withRefSnapshot } from '../git-info.mjs';
import { readPrStatusFor } from '../pr-status-read.mjs';
import { getDb, onDbClose } from '../db.mjs';
import { cleanOutcome } from '../run-rounds.mjs';
import { rollupMemberPrs, workspaceMembers, liveFeature } from '../workspace-prs.mjs';
import { getWatch, watchActive } from '../pr-watch.mjs';
import { readTagsFor } from '../run-tags-store.mjs';
import { readLabelsFor } from '../run-labels-store.mjs';
import { LIVE } from '../../shared/run-status.mjs';
import { j, projectDirOfRow, readStoreMeta, runDirIndex, findPipelineRowById } from './run-rows.mjs';
import {
  isMockSetup, totalsFor, rowElapsedMs, mergeBackFor, landedTip, settleLandedMergeBack, retainedWorkFor, folderFacts, unappliedCopyFact, BASE_RANK, baseCheckSummary,
  checkoutRecordsFor, readResultsJson, memberChangeEvidence, frozenSummary, frozenDiffCounts, resultsChecksCount, resultsFilesCount, RUN_ENGINE_SQL,
  OUTCOME_NOTE_SQL, RUN_ENGINES_SQL, runEnginesOfJson,
} from './run-state.mjs';
import { persistPrState, readPrState, persistMemberPrState, withFixing, readMemberPrStates } from './run-record.mjs';
import { artifactPaths } from './run-create.mjs';
import { runBranches, workInMainLine } from './main-line.mjs';

const PR_FINAL = new Set(['MERGED', 'CLOSED']);
const prFinal = (pr) => !!pr?.url && PR_FINAL.has(String(pr.state || '').toUpperCase());
export function baseCheckSummaryFor(row) {
  const branch = typeof row.branch === 'string' ? j(row.branch, null) : row.branch;
  const wm = typeof row.workspace_meta === 'string' ? j(row.workspace_meta, null) : row.workspace_meta;
  let recs;
  if (row.target === 'workspace' && wm?.branches) {
    const prs = row.id ? readMemberPrStates(row.id) : {};
    recs = Object.entries(wm.branches).filter(([key]) => !prFinal(prs[key])).map(([, b]) => b?.baseCheck);
  } else {
    recs = prFinal({ url: row.pr_url, state: row.pr_state }) ? [] : [branch?.baseCheck];
  }
  return recs.map(baseCheckSummary).filter(Boolean)
    .sort((a, b) => (BASE_RANK[b.status] ?? 0) - (BASE_RANK[a.status] ?? 0))[0] || null;
}

async function workspaceMemberFacts(row, results, opts = {}) {
  const wm = j(row.workspace_meta, null) || {};
  const members = workspaceMembers({ projects: wm.projects, branches: wm.branches });
  if (!members.length) return [];
  const perProject = results && results.perProject && typeof results.perProject === 'object' ? results.perProject : null;
  const known = opts.withPr ? readMemberPrStates(row.id) : null;
  const gh = opts.withPr ? await anyPrHost() : false;
  return Promise.all(members.map(async (m) => {
    const workMode = (wm.projects || []).find((p) => p?.projectKey === m.memberKey)?.workMode === 'folder' ? 'folder' : 'git';
    const ch = workMode === 'folder' ? wm.branches?.[m.memberKey]?.changes : null;
    const out = {
      memberKey: m.memberKey, name: m.name, projectDir: m.projectDir,
      branch: m.feature, sourceBranch: m.source,
      survived: false, affected: false, added: 0, removed: 0, diffFrozen: false,
      baseCheck: baseCheckSummary(wm.branches?.[m.memberKey]?.baseCheck),
      ...(workMode === 'folder' ? { workMode } : {}),
      ...(ch ? { changes: { state: ch.state, counts: ch.counts } } : {}),
    };
    if (m.projectDir && m.feature) out.survived = await branchExists(m.projectDir, m.feature);
    const sum = frozenSummary(perProject?.[m.memberKey]);
    const ev = await memberChangeEvidence(m, { summary: sum, counts: ch ? ch.counts : null, live: out.survived && !!m.source });
    out.diffFrozen = ev.frozen;
    out.affected = ev.affected === true;
    out.added = ev.added | 0;
    out.removed = ev.removed | 0;
    if (opts.withPr) {
      const prior = known[m.memberKey] || null;
      const res = gh && m.projectDir && m.feature
        ? await readPrStatusFor({ projectDir: m.projectDir, head: m.feature, base: m.source || null, prUrl: prior?.url || null, known: prior, runEndedAt: runEndedAtOf(row.status, Date.parse(row.updated_at)) })
        : { ok: true, pr: null };
      const last = res.ok ? null : lastPr(res.last);
      out.pr = res.ok ? withFixing(res.pr) : (last ? { ...last, stale: true } : null);
      if (res.unknown) out.prUnknown = true;
    }
    return out;
  }));
}

function wireRoundOf(m) {
  if (!m || typeof m !== 'object' || !m.pipelineId || !Number.isInteger(m.round) || m.round < 2) return null;
  const outcome = cleanOutcome(m.outcome);
  return { pipelineId: String(m.pipelineId), round: m.round, request: String(m.request || ''),
    ...(m.by ? { by: String(m.by) } : {}), ...(Array.isArray(m.kinds) ? { kinds: m.kinds.map(String) } : {}),
    ...(outcome ? { outcome } : {}) };
}

async function rowToHistoryEntry(row, repoDir = null, opts = {}, branches = runBranches()) {
  const branchObj = j(row.branch, null);
  const dropped = !!branchObj?.branchDeleted && row.target !== 'workspace';
  const feature = dropped ? null : branchObj?.feature ?? (typeof branchObj === 'string' ? branchObj : null);
  const source = branchObj?.source ?? null;
  const results = opts.lite ? null : await readResultsJson(row.dir);
  const frozen = frozenDiffCounts(results);
  let survived = false;
  let added = frozen ? frozen.added : 0;
  let removed = frozen ? frozen.removed : 0;
  if (repoDir && feature) {
    survived = await branchExists(repoDir, feature);
    if (!frozen && survived && source) {
      const d = await diffShortstat(repoDir, branchObj?.startRef && branchObj?.baseSha ? branchObj.baseSha : source, feature);
      added = d.added;
      removed = d.removed;
    }
  }
  const { cost, active } = totalsFor(row);
  const mergeBack = await settleLandedMergeBack(mergeBackFor(row), repoDir, feature, source, landedTip(branchObj));
  const entry = {
    id: row.id,
    dir: row.dir,
    title: row.title ?? row.id,
    status: row.status ?? 'unknown',
    startedAt: row.started_at ?? null,
    branch: feature,
    sourceBranch: source,
    guardrailsId: row.guardrails_id ?? null,
    mock: isMockSetup(row.run_setup),
    startedBy: row.started_by ?? null,
    pauseReason: row.pause_reason ?? null,
    pauseDetail: row.pause_detail ?? null,
    limitEngine: row.limit_engine ?? null,
    limitResetAt: row.limit_reset_at ?? null,
    ...(row.limit_scope ? { limitScope: row.limit_scope, limitModel: row.limit_model ?? null } : {}),
    ...(row.model_confirm ? { modelConfirm: j(row.model_confirm, null) } : {}),
    runEngine: row.run_engine || 'claude',
    ...(runEnginesOfJson(row.run_engines) ? { runEngines: runEnginesOfJson(row.run_engines) } : {}),
    ...(row.open_issue_count ? { openIssueCount: Number(row.open_issue_count) } : {}),
    ...(row.end_reached === 0 ? { endReached: false } : row.end_reached === 1 ? { endReached: true } : {}),
    ...(typeof row.review_stop_reason === 'string' && row.review_stop_reason ? { reviewStop: { reason: row.review_stop_reason } } : {}),
    ...(row.nothing_changed === 1 ? { nothingChanged: true } : {}),
    retainedWork: retainedWorkFor(row),
    checkout: checkoutRecordsFor(row),
    baseCheck: baseCheckSummaryFor(row),
    ...(mergeBack ? { sameAsSource: true, mergeBack } : {}),
    ...(row.status === 'interrupted' && row.has_resume_point != null ? { resumable: !!row.has_resume_point && runOnboarded(row) } : {}),
    ...folderFacts(row),
    ...unappliedCopyFact(row),
    survived,
    added,
    removed,
    diffFrozen: !!frozen,
    checks: resultsChecksCount(results),
    files: resultsFilesCount(results),
    totalCostUsd: cost,
    totalActiveMs: active,
    elapsedMs: rowElapsedMs(row),
    mtime: row.updated_at ? (Date.parse(row.updated_at) || 0) : 0,
  };
  const roundOf = wireRoundOf(branchObj?.roundOf);
  if (roundOf) entry.roundOf = roundOf;
  if (row.target === 'workspace' && !opts.lite) {
    entry.members = await workspaceMemberFacts(row, results, opts);
  }
  if (mergeBack?.merged === true && row.target !== 'workspace' && !opts.lite && repoDir && source) {
    const { sourcePushStatus } = await import('../project-sync.mjs');
    const push = await sourcePushStatus(repoDir, branchObj, row.project_key ?? null);
    if (push) entry.push = push;
  }
  const hasMembers = Array.isArray(entry.members) && entry.members.length > 0;
  if (!hasMembers && !opts.lite && repoDir) {
    const inBase = await workInMainLine(row, { repoDir, survived, mergeBack, branches });
    if (inBase) entry.inBase = inBase;
  }
  if (hasMembers && opts.withPr) {
    const rollup = rollupMemberPrs(Object.fromEntries(entry.members.filter((m) => m.pr).map((m) => [m.memberKey, m.pr])));
    entry.pr = rollup && entry.members.some((m) => m.pr?.stale) ? { ...rollup, stale: true } : rollup;
    if (!rollup && entry.members.some((m) => m.prUnknown)) entry.prUnknown = true;
  } else if (opts.withPr && repoDir && feature) {
    const prior = row.pr_url ? readPrState(row.id) : null;
    const res = (await anyPrHost())
      ? await readPrStatusFor({ projectDir: repoDir, head: feature, base: source, prUrl: row.pr_url || null, known: prior,
        runEndedAt: runEndedAtOf(row.status, Date.parse(row.updated_at)), withVerdict: true })
      : { ok: true, pr: null };
    const found = res.ok ? keepMerged(res.pr, row.pr_url ? readPrState(row.id) : null) : null;
    if (!res.ok) {
      const last = readPrState(row.id) || lastPr(res.last);
      entry.pr = last ? { ...last, stale: true } : null;
      if (res.unknown) entry.prUnknown = true;
    } else if (found) {
      const { verdict, ...fresh } = found;
      const stored = readPrState(row.id);
      entry.pr = { ...(stored && stored.url === fresh.url ? stored : {}), ...fresh, ...(verdict || {}),
        ...(watchActive(getWatch(fresh.url)) ? { fixing: true } : {}) };
    } else entry.pr = null;
  }
  return entry;
}

export async function runInBase(row, repoDir) {
  if (!row || !repoDir || row.target === 'workspace') return null;
  const br = j(row.branch, null);
  const survived = !!br?.feature && !br.branchDeleted && await branchExists(repoDir, br.feature) === true;
  const mergeBack = await settleLandedMergeBack(mergeBackFor(row), repoDir, br?.feature, br?.source);
  return workInMainLine(row, { repoDir, survived, mergeBack });
}

export function listPipelines(projectDir, opts = {}, workspaceKey) {
  return withRefSnapshot(() => listPipelinesNow(projectDir, opts, workspaceKey));
}
async function listPipelinesNow(projectDir, opts, workspaceKey) {
  const pipelinesDir = artifactPaths(projectDir, workspaceKey).pipelines;
  const dirById = await runDirIndex(pipelinesDir);
  const rows = getDb().prepare(`
    SELECT ${HISTORY_COLUMNS_SQL}
    FROM pipelines
    WHERE ${workspaceKey ? 'workspace_key = ?' : 'project_key = ?'} AND archived_at IS NULL AND is_test IS NULL
    ORDER BY started_at DESC
  `).all(workspaceKey ? workspaceKey : projectKey(projectDir));
  const branches = runBranches();
  const out = [];
  for (const row of rows) {
    row.dir = dirById.get(row.id) || join(pipelinesDir, row.id);
    const ownPrimary = workspaceKey ? j(row.workspace_meta, null)?.projects?.[0]?.projectDir : null;
    out.push(await rowToHistoryEntry(row, ownPrimary || projectDir, opts, branches));
  }
  const tagMap = readTagsFor(out.map((e) => e.id));
  for (const e of out) e.tags = tagMap.get(e.id) || [];
  const labelMap = readLabelsFor(out.map((e) => e.id));
  for (const e of out) e.labels = labelMap.get(e.id) || [];
  out.sort((a, b) => b.mtime - a.mtime);
  return out;
}

export function listAllPipelines(opts = {}, cfg = {}) {
  return withRefSnapshot(() => listAllPipelinesNow(opts, cfg));
}

const SHARED_LIST_MS = 2000;
let sharedList = null;
function dbStamp(db) {
  const v = db.prepare('PRAGMA data_version').get();
  const c = db.prepare('SELECT total_changes() AS n').get();
  return `${v.data_version}:${c.n}`;
}
export function listAllPipelinesShared() {
  const db = getDb();
  const stamp = dbStamp(db);
  const s = sharedList;
  if (s && s.db === db && s.stamp === stamp && (s.endedAt == null || Date.now() - s.endedAt < SHARED_LIST_MS)) return s.promise;
  const entry = { db, stamp, endedAt: null, promise: null };
  entry.promise = listAllPipelines().then((rows) => { entry.endedAt = Date.now(); return rows; },
    (err) => { if (sharedList === entry) sharedList = null; throw err; });
  sharedList = entry;
  return entry.promise;
}
onDbClose(() => { sharedList = null; });

async function listAllPipelinesNow(opts, { batchSize = 16 } = {}) {
  const rows = getDb().prepare(`
    SELECT ${HISTORY_COLUMNS_SQL}, archived_at
    FROM pipelines
    WHERE archived_at IS ${opts.archived ? 'NOT NULL' : 'NULL'} AND deleted_at IS NULL AND is_test IS NULL
    ORDER BY COALESCE(updated_at, started_at) DESC, project_key, id
    LIMIT ?
  `).all(Number.isInteger(opts.limit) && opts.limit > 0 ? opts.limit : -1);

  const metaCache = new Map();
  const meta = (k) => {
    if (metaCache.has(k)) return metaCache.get(k);
    const m = readStoreMeta(k); metaCache.set(k, m); return m;
  };
  const dirIndexCache = new Map();

  const tasks = rows.map((row) => {
    const isWs = row.target === 'workspace' && row.workspace_key;
    const storeKey = isWs ? `workspaces/${row.workspace_key}` : row.project_key;
    const pipelinesDir = join(projectStorePath(storeKey), 'pipelines');
    let tag;
    let repoDir;
    if (isWs) {
      const m = meta(row.workspace_key);
      const primary = Array.isArray(m?.projectPaths) ? (m.projectPaths[0] ?? null) : null;
      tag = {
        projectKey: `workspaces/${row.workspace_key}`,
        projectName: m?.name ?? row.workspace_key,
        workspaceName: m?.name ?? row.workspace_key,
        projectDir: primary,
        projectNames: Array.isArray(m?.projectPaths)
          ? m.projectPaths.map((pp) => String(pp || '').split(/[\\/]/).filter(Boolean).pop() || '').filter(Boolean)
          : [],
        target: 'workspace',
      };
      repoDir = primary;
    } else if (isNoProjectKey(row.project_key)) {
      tag = { projectKey: NO_PROJECT_KEY, projectName: NO_PROJECT_NAME, projectDir: noProjectWorkDir(row.id) };
      repoDir = null;
    } else {
      const m = meta(row.project_key);
      tag = { projectKey: row.project_key, projectName: m?.name ?? row.project_key, projectDir: m?.path ?? null };
      repoDir = m?.path ?? null;
    }
    return { row, tag, repoDir: opts.lite ? null : repoDir, pipelinesDir };
  });

  const branches = runBranches();
  const out = [];
  for (let i = 0; i < tasks.length; i += batchSize) {
    const slice = tasks.slice(i, i + batchSize);
    const built = await Promise.all(slice.map(async (t) => {
      let idx = dirIndexCache.get(t.pipelinesDir);
      if (!idx) { idx = await runDirIndex(t.pipelinesDir); dirIndexCache.set(t.pipelinesDir, idx); }
      t.row.dir = idx.get(t.row.id) || join(t.pipelinesDir, t.row.id);
      const e = await rowToHistoryEntry(t.row, t.repoDir, opts, branches);
      if (opts.archived) { e.archived = true; e.archivedAt = t.row.archived_at || null; }
      return Object.assign(e, t.tag);
    }));
    out.push(...built);
  }
  const tagMap = readTagsFor(out.map((e) => e.id));
  for (const e of out) e.tags = tagMap.get(e.id) || [];
  const labelMap = readLabelsFor(out.map((e) => e.id));
  for (const e of out) e.labels = labelMap.get(e.id) || [];

  out.sort((a, b) =>
    (b.mtime - a.mtime) ||
    (a.projectKey < b.projectKey ? -1 : a.projectKey > b.projectKey ? 1 : 0) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out;
}

export function countPipelines({ archived = false } = {}) {
  const row = getDb().prepare(`SELECT COUNT(*) AS n FROM pipelines WHERE archived_at IS ${archived ? 'NOT ' : ''}NULL AND is_test IS NULL`).get();
  return row ? Number(row.n) : 0;
}

const OMIT = Symbol('omit');

function keepMerged(found, stored) {
  return found?.state === 'OPEN' && stored?.state === 'MERGED' && stored.url === found.url ? { ...found, state: 'MERGED' } : found;
}

function lastPr(last) {
  if (!last) return null;
  const { verdict, ...pr } = last;
  return withFixing({ ...pr, ...(verdict || {}) });
}

const LIVE_STATUSES = new Set([...LIVE, 'paused']);
const runEndedAtOf = (status, updatedMs) => (LIVE_STATUSES.has(status) ? null : updatedMs || null);

export function prTargetsOfRun(pipelineId) {
  const row = findPipelineRowById(pipelineId);
  if (!row) return [];
  const isWs = row.target === 'workspace';
  if (isWs) {
    const wm = j(row.workspace_meta, null) || {};
    const members = workspaceMembers({ projects: wm.projects, branches: wm.branches });
    if (members.length) {
      const known = readMemberPrStates(row.id);
      return members.filter((m) => m.projectDir && m.feature)
        .map((m) => ({ projectDir: m.projectDir, head: m.feature, base: m.source || null, prUrl: known[m.memberKey]?.url || null }));
    }
  }
  const branch = j(row.branch, null);
  const head = branch && typeof branch === 'object' ? liveFeature(branch) : (typeof branch === 'string' ? branch : null);
  const projectDir = isWs ? readStoreMeta(row.workspace_key)?.projectPaths?.[0] : projectDirOfRow(row);
  const base = typeof branch?.source === 'string' && branch.source ? branch.source : null;
  return projectDir && head ? [{ projectDir, head, base, prUrl: row.pr_url || null }] : [];
}

export async function enrichPipelinesPr(onBatch, { batchSize = 16 } = {}) {
  if (!(await anyPrHost())) { await onBatch([], true); return; }
  const rows = await listAllPipelinesShared();
  const isWs = (r) => r.target === 'workspace' && Array.isArray(r.members) && r.members.length > 0;
  const targets = rows.filter((r) => isWs(r) || (r.projectDir && r.branch));
  if (targets.length === 0) { await onBatch([], true); return; }
  for (let i = 0; i < targets.length; i += batchSize) {
    const slice = targets.slice(i, i + batchSize);
    const items = await withRefSnapshot(() => Promise.all(slice.map(async (r) => {
      if (isWs(r)) {
        const known = readMemberPrStates(r.id);
        let failed = 0;
        const members = await Promise.all(r.members.map(async (m) => {
          const prior = known[m.memberKey] || null;
          const res = m.projectDir && m.branch
            ? await readPrStatusFor({ projectDir: m.projectDir, head: m.branch, base: m.sourceBranch || null, prUrl: prior?.url || null, known: prior,
              runEndedAt: runEndedAtOf(r.status, r.mtime), includeClosed: true })
            : { ok: true, pr: null };
          if (!res.ok) {
            failed++;
            const last = lastPr(res.last);
            return { memberKey: m.memberKey, pr: last ? { ...last, stale: true } : null, ...(res.unknown ? { prUnknown: true } : {}) };
          }
          const pr = keepMerged(res.pr || null, readMemberPrStates(r.id)[m.memberKey]);
          if (pr && pr.state !== 'CLOSED') persistMemberPrState(r.id, m.memberKey, pr);
          return { memberKey: m.memberKey, pr: withFixing(pr) };
        }));
        if (failed === members.length && !members.some((m) => m.pr || m.prUnknown)) return OMIT;
        const rollup = rollupMemberPrs(Object.fromEntries(members.filter((m) => m.pr).map((m) => [m.memberKey, m.pr])));
        const pr = rollup && failed ? { ...rollup, stale: true } : rollup;
        return { projectKey: r.projectKey, id: r.id, pr, members, ...(!rollup && members.some((m) => m.prUnknown) ? { prUnknown: true } : {}) };
      }
      const known = readPrState(r.id);
      const prUrl = known?.url || null;
      const res = await readPrStatusFor({ projectDir: r.projectDir, head: r.branch, base: r.sourceBranch || null, prUrl, known,
        runEndedAt: runEndedAtOf(r.status, r.mtime), withVerdict: true, includeClosed: true });
      if (!res.ok) {
        const last = readPrState(r.id) || lastPr(res.last);
        if (last) return { projectKey: r.projectKey, id: r.id, pr: { ...last, stale: true } };
        return res.unknown ? { projectKey: r.projectKey, id: r.id, pr: null, prUnknown: true } : OMIT;
      }
      const found = keepMerged(res.pr || null, prUrl ? readPrState(r.id) : null);
      if (found && (found.state !== 'CLOSED' || (prUrl && found.url === prUrl))) persistPrState(r.id, found);
      if (!found) return { projectKey: r.projectKey, id: r.id, pr: null };
      const { verdict, ...fresh } = found;
      const stored = fresh.state === 'CLOSED' ? null : readPrState(r.id);
      const pr = { ...(stored && stored.url === fresh.url ? stored : {}), ...fresh, ...(verdict || {}),
        ...(watchActive(getWatch(fresh.url)) ? { fixing: true } : {}) };
      return { projectKey: r.projectKey, id: r.id, pr };
    })));
    await onBatch(items.filter((it) => it !== OMIT), i + batchSize >= targets.length);
  }
}

const HISTORY_COLUMNS_SQL = `id, project_key, workspace_key, target, title, status, started_at, updated_at,
           total_cost_usd, total_active_ms, elapsed_ms, elapsed_since, heartbeat_at,
           branch, workspace_meta, guardrails_id, run_setup, started_by, pr_url, pr_state,
           json_extract(CASE WHEN json_valid(resume_point) THEN resume_point END, '$.pauseReason') AS pause_reason,
           json_extract(CASE WHEN json_valid(resume_point) THEN resume_point END, '$.pauseDetail') AS pause_detail,
           json_extract(CASE WHEN json_valid(resume_point) THEN resume_point END, '$.limitEngine') AS limit_engine,
           json_extract(CASE WHEN json_valid(resume_point) THEN resume_point END, '$.limitResetAt') AS limit_reset_at,
           json_extract(CASE WHEN json_valid(resume_point) THEN resume_point END, '$.limitScope') AS limit_scope,
           json_extract(CASE WHEN json_valid(resume_point) THEN resume_point END, '$.limitModel') AS limit_model,
           json_extract(CASE WHEN json_valid(resume_point) THEN resume_point END, '$.modelConfirm') AS model_confirm,
           resume_point IS NOT NULL AS has_resume_point,
           ${RUN_ENGINE_SQL} AS run_engine,
           ${RUN_ENGINES_SQL} AS run_engines,
           ${OUTCOME_NOTE_SQL}`;

export function runEngineCounts(projectKey, sinceIso) {
  try {
    const rows = getDb().prepare(`SELECT COALESCE(${RUN_ENGINE_SQL}, 'claude') AS engine, COUNT(*) AS n
      FROM pipelines WHERE project_key = ? AND started_at >= ? GROUP BY 1`).all(projectKey, sinceIso);
    return Object.fromEntries(rows.map((r) => [r.engine, Number(r.n)]));
  } catch {
    return {};
  }
}
