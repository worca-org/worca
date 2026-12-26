// src/core/runs/run-history.mjs — the run lists (Runs, History, the Archived feed) and the live pull request facts of their rows.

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
import { workInBase } from '../in-base.mjs';
import { LIVE } from '../../shared/run-status.mjs';
import { j, projectDirOfRow, readStoreMeta, runDirIndex, findPipelineRowById } from './run-rows.mjs';
import {
  isMockSetup, totalsFor, rowElapsedMs, mergeBackFor, settleLandedMergeBack, retainedWorkFor, folderFacts, unappliedCopyFact, BASE_RANK, baseCheckSummary,
  checkoutRecordsFor, readResultsJson, memberChangeEvidence, frozenSummary, frozenDiffCounts, resultsChecksCount, resultsFilesCount, RUN_ENGINE_SQL,
  OUTCOME_NOTE_SQL, RUN_ENGINES_SQL, runEnginesOfJson,
} from './run-state.mjs';
import { persistPrState, readPrState, persistMemberPrState, withFixing, readMemberPrStates } from './run-record.mjs';
import { artifactPaths } from './run-create.mjs';

const PR_FINAL = new Set(['MERGED', 'CLOSED']);
const prFinal = (pr) => !!pr?.url && PR_FINAL.has(String(pr.state || '').toUpperCase());
/** The worst member's summary (a workspace row), else the run's own. A branch whose recorded PR is merged or closed
 *  is final and has no summary: after a squash merge its check would always read "base moved". */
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

/**
 * Per-member facts of a WORKSPACE history row — the eligibility the UI decides on
 * (the row's own branch/survived describe the PRIMARY member only):
 *  - affected: the member's frozen results.json summary (perProject[key]) when it has
 *    one, else live `rev-list --count source..feature` > 0 while the branch exists;
 *  - survived: its feature branch still exists in the member's REAL repo dir;
 *  - pr (only with withPr): its OPEN/MERGED PR, pr_url-first from pipeline_member_prs.
 * @returns {Promise<Array<object>>}
 */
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
      ...(workMode === 'folder' ? { workMode } : {}),   // absent = git: an all-Git row stays byte-identical
      ...(ch ? { changes: { state: ch.state, counts: ch.counts } } : {}),
    };
    if (m.projectDir && m.feature) out.survived = await branchExists(m.projectDir, m.feature);
    const sum = frozenSummary(perProject?.[m.memberKey]);
    // `live` only when the branch is still there — today's code skipped git entirely otherwise, and
    // spawning a doomed rev-list per dead branch would be a regression on big History pages.
    const ev = await memberChangeEvidence(m, { summary: sum, counts: ch ? ch.counts : null, live: out.survived && !!m.source });
    out.diffFrozen = ev.frozen;
    out.affected = ev.affected === true;   // History's contract stays a plain boolean (run-page/shared-head.mjs headFactsOf reads `!== false`)
    out.added = ev.added | 0;
    out.removed = ev.removed | 0;
    if (opts.withPr) {
      const prior = known[m.memberKey] || null;
      const res = gh && m.projectDir && m.feature
        ? await readPrStatusFor({ projectDir: m.projectDir, head: m.feature, prUrl: prior?.url || null, known: prior, runEndedAt: runEndedAtOf(row.status, Date.parse(row.updated_at)) })
        : { ok: true, pr: null };
      // A failed lookup is no evidence of "no PR": the member keeps its last PR, marked stale (null when none, and
      // then `prUnknown` when one could exist and was never read).
      const last = res.ok ? null : lastPr(res.last);
      out.pr = res.ok ? withFixing(res.pr) : (last ? { ...last, stale: true } : null);
      if (res.unknown) out.prUnknown = true;
    }
    return out;
  }));
}

/** A round's marker on the History wire (shape/rounds.mjs, plan Task 1): { pipelineId, round, request, by?, kinds?,
 *  outcome? } from branch.roundOf, or null for round 1, a plain run and a malformed marker. */
function wireRoundOf(m) {
  if (!m || typeof m !== 'object' || !m.pipelineId || !Number.isInteger(m.round) || m.round < 2) return null;
  const outcome = cleanOutcome(m.outcome);
  return { pipelineId: String(m.pipelineId), round: m.round, request: String(m.request || ''),
    ...(m.by ? { by: String(m.by) } : {}), ...(Array.isArray(m.kinds) ? { kinds: m.kinds.map(String) } : {}),
    ...(outcome ? { outcome } : {}) };
}

/**
 * Build a history row from a pipelines DB row. Mirrors the legacy pipelineEntry
 * wire shape EXACTLY: { id, dir, title, status, startedAt, branch, sourceBranch,
 * survived, added, removed, diffFrozen, checks, files, totalCostUsd, totalActiveMs, mtime[, pr] }.
 * Git/PR work (branchExists / diffShortstat / findPrForBranch) is UNCHANGED — it
 * still shells out — and is fed the DB row's branch JSON instead of a parsed state.json.
 *  - `branch` (wire) = state.branch.feature; `sourceBranch` = state.branch.source.
 *  - `mtime` maps to updated_at parsed to ms (a SORT KEY only; never displayed).
 *  - `row.dir` is attached by the caller (the real on-disk run dir).
 *  - `guardrailsId` (additive, v14+): the run's selected guardrail set id
 *    ('permissive' = unguarded) or null for legacy rows.
 *  - `retainedWork` is non-null only while a commit-failed worktree still exists.
 *  - `added`/`removed` come from the run dir's results.json summary when it has one
 *    (`diffFrozen: true`), whatever became of the branch since — a merge empties the
 *    live three-dot diff. Otherwise (a run still going, a legacy run) they are the
 *    live source...feature counts while the branch survives. `survived` is always
 *    the live "branch exists" fact. `lite` skips the file read like the git work.
 *  - `members` (additive; WORKSPACE rows only, omitted in `lite`): one entry per member
 *    repo, [{ memberKey, name, projectDir, branch, sourceBranch, survived, affected,
 *    added, removed, diffFrozen[, pr] }] (workspaceMemberFacts). `members[].pr` follows
 *    the row's `pr` tri-state: ABSENT = not looked up (pending), null = looked/none,
 *    object = OPEN/MERGED. A legacy workspace row (empty workspace_meta.projects) gets
 *    `members: []` and keeps its primary-only `pr`.
 *  - `checks` / `files` (additive): the review's things-to-check count and the files
 *    changed, from the same results.json — the finished headline's inputs (the Runs
 *    list word = the glance headline). null until results exist, and for `lite`.
 *  - `push` (additive; a single-project run merged back onto its source, omitted in `lite`): the source
 *    branch's push state from refs, { remote, state: 'pushed'|'ahead'|'diverged'|'unpushed' } (sourcePushStatus).
 * @param {object} row a pipelines row (incl. row.dir set by the caller)
 * @param {string|null} repoDir git repo root for live branch facts
 * @param {object} opts { withPr?, lite? }
 */
async function rowToHistoryEntry(row, repoDir = null, opts = {}) {
  const branchObj = j(row.branch, null);
  // 07-3 C14: a single run that changed nothing keeps its feature name in the record, but its branch was dropped at
  // teardown: the entry names no branch (as membersOfRow's branchOf), so nothing offers or diffs a branch that is gone.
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
      // #527: only a REMOTE-started run (startRef set) diffs from its recorded start; every other
      // run keeps `source...feature` exactly (so a merged branch still drops to 0, as documented above).
      const d = await diffShortstat(repoDir, branchObj?.startRef && branchObj?.baseSha ? branchObj.baseSha : source, feature);
      added = d.added;
      removed = d.removed;
    }
  }
  const { cost, active } = totalsFor(row);
  const mergeBack = await settleLandedMergeBack(mergeBackFor(row), repoDir, feature, source);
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
    // #1450: a usage limit's model and scope; the model a 'model_confirm' pause waits on.
    ...(row.limit_scope ? { limitScope: row.limit_scope, limitModel: row.limit_model ?? null } : {}),
    ...(row.model_confirm ? { modelConfirm: j(row.model_confirm, null) } : {}),
    runEngine: row.run_engine || 'claude',
    ...(runEnginesOfJson(row.run_engines) ? { runEngines: runEnginesOfJson(row.run_engines) } : {}),
    // E2/2.3: the done-run caveat (open issues left by a forced loop, End not reached). Only on a v2 row.
    ...(row.open_issue_count ? { openIssueCount: Number(row.open_issue_count) } : {}),
    ...(row.end_reached === 0 ? { endReached: false } : row.end_reached === 1 ? { endReached: true } : {}),
    ...(typeof row.review_stop_reason === 'string' && row.review_stop_reason ? { reviewStop: { reason: row.review_stop_reason } } : {}),
    ...(row.nothing_changed === 1 ? { nothingChanged: true } : {}),
    retainedWork: retainedWorkFor(row),
    checkout: checkoutRecordsFor(row),
    baseCheck: baseCheckSummaryFor(row),
    // Only a run on its source branch carries these two keys (history shape unchanged otherwise).
    ...(mergeBack ? { sameAsSource: true, mergeBack } : {}),
    // Only an interrupted run carries `resumable`: without a resume point, or with its project (workspace, member) no
    // longer onboarded, it can never resume, so the Runs list lets Archive / Delete take it (src/shared/run-bulk.mjs).
    ...(row.status === 'interrupted' && row.has_resume_point != null ? { resumable: !!row.has_resume_point && runOnboarded(row) } : {}),
    ...folderFacts(row),
    ...unappliedCopyFact(row),
    survived,
    added,
    removed,
    diffFrozen: !!frozen,
    // The finished headline's inputs (the Runs list word = the glance headline):
    // `checks` (review findings) and `files` (files changed); null until results exist.
    checks: resultsChecksCount(results),
    files: resultsFilesCount(results),
    totalCostUsd: cost,
    totalActiveMs: active,
    elapsedMs: rowElapsedMs(row),
    mtime: row.updated_at ? (Date.parse(row.updated_at) || 0) : 0,
  };
  // A round of another run (Runs list fold, plan D1): the key only when the marker is valid.
  const roundOf = wireRoundOf(branchObj?.roundOf);
  if (roundOf) entry.roundOf = roundOf;
  // Workspace rows: eligibility is decided across EVERY member, never the primary alone.
  // Computed BEFORE the PR lookup so a row WITH members skips the primary-only search.
  if (row.target === 'workspace' && !opts.lite) {
    entry.members = await workspaceMemberFacts(row, results, opts);
  }
  // Merged back onto its source: whether the source is on its remote (refs only), so a reload keeps
  // "Pushed to <remote>" and a new local commit offers Push again. The recorded push's remote wins.
  if (mergeBack?.merged === true && row.target !== 'workspace' && !opts.lite && repoDir && source) {
    const { sourcePushStatus } = await import('../project-sync.mjs');   // lazy: project-sync -> worktree -> the run store
    const push = await sourcePushStatus(repoDir, branchObj, row.project_key ?? null);
    if (push) entry.push = push;
  }
  const hasMembers = Array.isArray(entry.members) && entry.members.length > 0;
  // Honest status (D7): a single-project run with no PR of its own whose work already reached its base through
  // another branch reads "Merged · in dev". Local refs only, cached per (head, base) in in-base.mjs; the key is set
  // only when true, so every other row's shape is unchanged.
  if (!hasMembers && !opts.lite && repoDir && feature && survived && !mergeBack) {
    const inBase = await workInBase({ repoDir, feature, source, startSha: branchObj?.baseSha || null });
    if (inBase) entry.inBase = inBase;
  }
  // Live PR state (opt-in; only the UI history endpoints request it). When no PR host is
  // available we still set pr:null (the field is present whenever requested), so
  // callers can distinguish "looked, none" from "did not look".
  if (hasMembers && opts.withPr) {
    const rollup = rollupMemberPrs(Object.fromEntries(entry.members.filter((m) => m.pr).map((m) => [m.memberKey, m.pr])));
    entry.pr = rollup && entry.members.some((m) => m.pr?.stale) ? { ...rollup, stale: true } : rollup;
    if (!rollup && entry.members.some((m) => m.prUnknown)) entry.prUnknown = true;
  } else if (opts.withPr && repoDir && feature) {
    // Single-project runs AND legacy workspace rows (empty workspace_meta.projects):
    // the unchanged primary-only lookup, pr_url first — never overwritten with null.
    // The fresh lookup wins over the stored row (a PR merged since the last refresh, or a newer PR for the branch);
    // stored fields (the CI verdict) are used only for the same URL. Persisting is the enrich path's job.
    const prior = row.pr_url ? readPrState(row.id) : null;
    const res = (await anyPrHost())
      ? await readPrStatusFor({ projectDir: repoDir, head: feature, prUrl: row.pr_url || null, known: prior,
        runEndedAt: runEndedAtOf(row.status, Date.parse(row.updated_at)), withVerdict: true })
      : { ok: true, pr: null };
    const found = res.ok ? keepMerged(res.pr, row.pr_url ? readPrState(row.id) : null) : null;
    if (!res.ok) {
      // A failed lookup is no evidence of "no PR": keep the last PR (the DB's, else the shared store's), marked stale.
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

/**
 * List all pipelines for a project (or workspace, when `workspaceKey` is set),
 * newest first. SELECTs from the pipelines table via the spec indexes
 * (idx_pipelines_project_started / idx_pipelines_workspace_started), replacing the
 * O(N) readdir + per-dir state.json parse. The wire shape (§0.6) is unchanged; the
 * real on-disk run dir is resolved by a single readdir per store key (runDirIndex).
 * @param {string} projectDir
 * @param {object} [opts] { withPr? }
 * @param {string} [workspaceKey] route to the workspace store + filter on it
 * @returns {Promise<Array>}
 */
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
  const out = [];
  for (const row of rows) {
    row.dir = dirById.get(row.id) || join(pipelinesDir, row.id);
    // Why: The workspace's members can change after the run: with today's first one the branch reads as gone.
    const ownPrimary = workspaceKey ? j(row.workspace_meta, null)?.projects?.[0]?.projectDir : null;
    out.push(await rowToHistoryEntry(row, ownPrimary || projectDir, opts));
  }
  const tagMap = readTagsFor(out.map((e) => e.id));
  for (const e of out) e.tags = tagMap.get(e.id) || [];
  const labelMap = readLabelsFor(out.map((e) => e.id));
  for (const e of out) e.labels = labelMap.get(e.id) || [];
  out.sort((a, b) => b.mtime - a.mtime);
  return out;
}

/** Every pipeline across every store key, newest-first, tagged with project. One
 *  SQL scan over pipelines replaces the store-tree walk; project/workspace names
 *  come from store_meta rows. The per-pipeline build (which still spawns git/gh)
 *  runs in parallel batches so a large store does not pay N serialized git
 *  round-trips. Wire format (§0.6) unchanged: project rows tag {projectKey,
 *  projectName, projectDir}; workspace rows tag {projectKey:"workspaces/<wk>",
 *  projectName, workspaceName, projectDir:primaryPath, target:'workspace'}.
 *  `opts.limit` (positive integer) bounds the rows in SQL; `opts.lite` skips ALL git
 *  enrichment (survived/added/removed stay false/0/0); `opts.archived` flips the
 *  soft-delete filter to `archived_at IS NOT NULL` and stamps each entry
 *  {archived: true, archivedAt} — the Runs page's Archived feed. The default lists
 *  active rows only, so existing callers see exactly what they saw before. Workspace
 *  rows also carry `members[]` (per-member facts, tri-state `pr`; omitted in `lite`)
 *  — see rowToHistoryEntry. */
export function listAllPipelines(opts = {}, cfg = {}) {
  return withRefSnapshot(() => listAllPipelinesNow(opts, cfg));
}

// GET /api/history and the PR enrichment build the same list, once per tab and once more per pipelines-changed burst.
// They share one build: a caller joins a running build, or reuses a finished one for SHARED_LIST_MS, only while the
// database handle and its stamp are the ones the build started on. The stamp sees this process's writes
// (total_changes) and another process's commits (data_version). The git facts of a row change with no write, hence
// the short window rather than a stamp alone.
const SHARED_LIST_MS = 2000;
let sharedList = null;   // { db, stamp, promise, endedAt } — endedAt null while the build runs
function dbStamp(db) {
  const v = db.prepare('PRAGMA data_version').get();
  const c = db.prepare('SELECT total_changes() AS n').get();
  return `${v.data_version}:${c.n}`;
}
/** listAllPipelines() with no options, shared by near-simultaneous callers. The rows are shared too: read only. */
export function listAllPipelinesShared() {
  const db = getDb();
  // Why: Read before the build: read after it, a write during the build is missed and History shows old rows.
  const stamp = dbStamp(db);   // read BEFORE a build starts, so a write during the build reads as a newer stamp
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
  `).all(Number.isInteger(opts.limit) && opts.limit > 0 ? opts.limit : -1); // -1 = unlimited (SQLite)

  const metaCache = new Map(); // store key -> meta object (or null)
  const meta = (k) => {
    if (metaCache.has(k)) return metaCache.get(k);
    const m = readStoreMeta(k); metaCache.set(k, m); return m;
  };
  const dirIndexCache = new Map(); // pipelinesDir -> (id->dir) map

  // Phase 1 — cheap tagging + repoDir + pipelinesDir resolution per row (no git).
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
        workspaceName: m?.name ?? row.workspace_key, // explicit field the History UI prefers
        projectDir: primary,
        // EVERY member, not just the primary. `projectDir` is the primary member's
        // path, so a consumer that scopes by project — chat's /direct, which
        // matches lastPathSegment(projectDir) or projectNames — could not see a
        // workspace run from any OTHER member's scope once the run left the
        // in-memory Map (i.e. after any restart), and refused a direction the HTTP
        // route accepts. The live runs-Map entry has carried projectNames all
        // along; the history row is what was missing it.
        projectNames: Array.isArray(m?.projectPaths)
          ? m.projectPaths.map((pp) => String(pp || '').split(/[\\/]/).filter(Boolean).pop() || '').filter(Boolean)
          : [],
        target: 'workspace',
      };
      repoDir = primary;
    } else if (isNoProjectKey(row.project_key)) {
      // P3: a run without a project — its own work folder, no repo (no branchExists / diffShortstat)
      tag = { projectKey: NO_PROJECT_KEY, projectName: NO_PROJECT_NAME, projectDir: noProjectWorkDir(row.id) };
      repoDir = null;
    } else {
      const m = meta(row.project_key);
      tag = { projectKey: row.project_key, projectName: m?.name ?? row.project_key, projectDir: m?.path ?? null };
      repoDir = m?.path ?? null;
    }
    // `lite` drops repoDir so rowToHistoryEntry skips branchExists/diffShortstat (and
    // withPr) entirely — callers that read only the DB fields (chat history) pay no git.
    // tag.projectDir stays intact: /resume still needs it.
    return { row, tag, repoDir: opts.lite ? null : repoDir, pipelinesDir };
  });

  // Phase 2 — build rows in parallel, capped at `batchSize` concurrent git/gh fans.
  const out = [];
  for (let i = 0; i < tasks.length; i += batchSize) {
    const slice = tasks.slice(i, i + batchSize);
    const built = await Promise.all(slice.map(async (t) => {
      let idx = dirIndexCache.get(t.pipelinesDir);
      if (!idx) { idx = await runDirIndex(t.pipelinesDir); dirIndexCache.set(t.pipelinesDir, idx); }
      t.row.dir = idx.get(t.row.id) || join(t.pipelinesDir, t.row.id);
      const e = await rowToHistoryEntry(t.row, t.repoDir, opts);
      if (opts.archived) { e.archived = true; e.archivedAt = t.row.archived_at || null; }
      return Object.assign(e, t.tag); // same tag fields as before; tag has no `pr` key
    }));
    out.push(...built);
  }
  const tagMap = readTagsFor(out.map((e) => e.id));
  for (const e of out) e.tags = tagMap.get(e.id) || [];
  const labelMap = readLabelsFor(out.map((e) => e.id));
  for (const e of out) e.labels = labelMap.get(e.id) || [];

  // Newest-first, with a deterministic tiebreaker so equal-mtime rows do not
  // reorder run-to-run now that build order is non-deterministic (parallel).
  out.sort((a, b) =>
    (b.mtime - a.mtime) ||
    (a.projectKey < b.projectKey ? -1 : a.projectKey > b.projectKey ? 1 : 0) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out;
}

/**
 * Total number of NON-ARCHIVED pipelines across every project + workspace store
 * (all statuses). Backs the History sidebar count, so it must agree with what the
 * list reads show — archived rows are hidden there too. Cheap COUNT(*) — never
 * lists or loads rows. Sync (getDb().prepare(...).get()), matching this module's
 * idiom (it imports getDb, not a bare `prepare`). `{ archived: true }` counts the
 * archived rows instead (the Runs View menu's Show › Archived count).
 * @returns {number}
 */
export function countPipelines({ archived = false } = {}) {
  const row = getDb().prepare(`SELECT COUNT(*) AS n FROM pipelines WHERE archived_at IS ${archived ? 'NOT ' : ''}NULL AND is_test IS NULL`).get();
  return row ? Number(row.n) : 0;
}

// enrichPipelinesPr's marker for a row left out of its batch (a failed lookup with nothing stored).
const OMIT = Symbol('omit');

// Why: A lookup that began before the merge can answer OPEN late: it must not undo the recorded MERGED.
function keepMerged(found, stored) {
  return found?.state === 'OPEN' && stored?.state === 'MERGED' && stored.url === found.url ? { ...found, state: 'MERGED' } : found;
}

/** A failed read's `last` (the record, or the shared store's answer) in the row shape: verdict flattened, `fixing` added. */
function lastPr(last) {
  if (!last) return null;
  const { verdict, ...pr } = last;
  return withFixing({ ...pr, ...(verdict || {}) });
}

/** When a run ended (ms), for how long its "no PR" answer holds; null while it is still live. */
const LIVE_STATUSES = new Set([...LIVE, 'paused']);
const runEndedAtOf = (status, updatedMs) => (LIVE_STATUSES.has(status) ? null : updatedMs || null);

/**
 * What a PR read of one run asks, as the History rows do: its project and branch (a workspace run's: each member's),
 * with the recorded PR URL. For the readers that go by pipeline id (the run-end hook, run-status.mjs).
 * @returns {Array<{projectDir:string, head:string, prUrl:(string|null)}>}
 */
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
        .map((m) => ({ projectDir: m.projectDir, head: m.feature, prUrl: known[m.memberKey]?.url || null }));
    }
  }
  const branch = j(row.branch, null);
  const head = branch && typeof branch === 'object' ? liveFeature(branch) : (typeof branch === 'string' ? branch : null);   // 07-3 C14
  const projectDir = isWs ? readStoreMeta(row.workspace_key)?.projectPaths?.[0] : projectDirOfRow(row);
  return projectDir && head ? [{ projectDir, head, prUrl: row.pr_url || null }] : [];
}

/**
 * Re-walk the skeleton and resolve live PR state per branch, pushed to `onBatch`
 * in parallel batches. Each item sends ONLY `pr`: findPrForBranch's
 * { state, url, number, isDraft, mergeable } (state OPEN/MERGED, or CLOSED when no
 * open or merged PR exists — the Runs list draws a dropped PR too) or null. Draft and
 * mergeability come from the same lookup (gh or Azure REST): no prMergeable call per PR.
 * A single run's OPEN PR also carries the stored CI verdict (`draft`, `reviewDecision`, `checks`) and `fixing` (D31).
 * `onBatch(items, isFinal)` is awaited so a caller can broadcast incrementally; the
 * FINAL call always carries isFinal=true (even with no PR host / no targets) so a client
 * spinner provably clears. A workspace item (a row WITH member facts) also carries
 * `members: [{ memberKey, pr }]`, each `pr` in the same shape; its `pr` is the rollup
 * of the open and merged ones.
 * Every read goes through pr-status-read.mjs (stored answers, holding times, the host limit).
 * `null` means a lookup that succeeded and found no PR, never a failure. On a failed read
 * (ok:false: limit, network, host error) nothing is persisted: the row resends its last PR with `stale: true`. With
 * nothing known it sends `pr: null, prUnknown: true` when a PR could exist and was never read, else it is left out of
 * the batch. A failed member resends its last PR stale (null when none, with its own `prUnknown`); the rollup is then
 * `stale` too, and a row whose every member failed with nothing known or unknown is left out. `stale` and `prUnknown`
 * are only ever present as `true`. A batch may hence be shorter than its slice, even empty.
 */
export async function enrichPipelinesPr(onBatch, { batchSize = 16 } = {}) {
  if (!(await anyPrHost())) { await onBatch([], true); return; } // no PR host: one empty final batch
  const rows = await listAllPipelinesShared();               // skeleton (no withPr), shared with GET /api/history
  // The member arm only for workspace rows WITH member facts; a legacy workspace row
  // (members: []) keeps today's primary-only arm, so its pr_url is never dropped.
  const isWs = (r) => r.target === 'workspace' && Array.isArray(r.members) && r.members.length > 0;
  const targets = rows.filter((r) => isWs(r) || (r.projectDir && r.branch));
  if (targets.length === 0) { await onBatch([], true); return; }
  for (let i = 0; i < targets.length; i += batchSize) {
    const slice = targets.slice(i, i + batchSize);
    // One ref read per repository for the batch (branchPushedTo), not one per run; each batch reads afresh.
    const items = await withRefSnapshot(() => Promise.all(slice.map(async (r) => {
      if (isWs(r)) {
        // Per member: pr_url-first lookup, positive observations persisted (+ rollup).
        const known = readMemberPrStates(r.id);
        let failed = 0;
        const members = await Promise.all(r.members.map(async (m) => {
          const prior = known[m.memberKey] || null;
          const res = m.projectDir && m.branch
            ? await readPrStatusFor({ projectDir: m.projectDir, head: m.branch, prUrl: prior?.url || null, known: prior,
              runEndedAt: runEndedAtOf(r.status, r.mtime), includeClosed: true })
            : { ok: true, pr: null };
          if (!res.ok) {
            // A failed member read resends its last PR stale (null when nothing is known) and writes nothing.
            failed++;
            const last = lastPr(res.last);
            return { memberKey: m.memberKey, pr: last ? { ...last, stale: true } : null, ...(res.unknown ? { prUnknown: true } : {}) };
          }
          const pr = keepMerged(res.pr || null, readMemberPrStates(r.id)[m.memberKey]);
          if (pr && pr.state !== 'CLOSED') persistMemberPrState(r.id, m.memberKey, pr);   // a closed PR is shown, never recorded
          return { memberKey: m.memberKey, pr: withFixing(pr) };
        }));
        if (failed === members.length && !members.some((m) => m.pr || m.prUnknown)) return OMIT;
        const rollup = rollupMemberPrs(Object.fromEntries(members.filter((m) => m.pr).map((m) => [m.memberKey, m.pr])));
        const pr = rollup && failed ? { ...rollup, stale: true } : rollup;
        return { projectKey: r.projectKey, id: r.id, pr, members, ...(!rollup && members.some((m) => m.prUnknown) ? { prUnknown: true } : {}) };
      }
      const known = readPrState(r.id);
      const prUrl = known?.url || null;
      const res = await readPrStatusFor({ projectDir: r.projectDir, head: r.branch, prUrl, known,
        runEndedAt: runEndedAtOf(r.status, r.mtime), withVerdict: true, includeClosed: true });
      if (!res.ok) {
        // A failed read is no evidence of "no PR": resend the last known PR stale, say it is unknown, or omit the row.
        // Writes nothing; the store's `last` is never persisted.
        const last = readPrState(r.id) || lastPr(res.last);
        if (last) return { projectKey: r.projectKey, id: r.id, pr: { ...last, stale: true } };
        return res.unknown ? { projectKey: r.projectKey, id: r.id, pr: null, prUnknown: true } : OMIT;
      }
      const found = keepMerged(res.pr || null, prUrl ? readPrState(r.id) : null);
      // Positive observations only (null never clears). A closed PR is shown, never
      // recorded: pr_url keeps naming the open or merged PR the other readers act on.
      // The recorded PR itself closing is recorded, so it stops counting as open (a chain's ship ends, Create PR again).
      if (found && (found.state !== 'CLOSED' || (prUrl && found.url === prUrl))) persistPrState(r.id, found);
      if (!found) return { projectKey: r.projectKey, id: r.id, pr: null };
      // The live PR (isDraft / mergeable) plus the stored verdict and `fixing`, as rowToHistoryEntry builds it.
      const { verdict, ...fresh } = found;
      const stored = fresh.state === 'CLOSED' ? null : readPrState(r.id);
      const pr = { ...(stored && stored.url === fresh.url ? stored : {}), ...fresh, ...(verdict || {}),
        ...(watchActive(getWatch(fresh.url)) ? { fixing: true } : {}) };
      return { projectKey: r.projectKey, id: r.id, pr };
    })));
    await onBatch(items.filter((it) => it !== OMIT), i + batchSize >= targets.length); // (items, isFinal)
  }
}

/** What rowToHistoryEntry reads of a run, for both history lists: of the large JSON columns (outcome, resume_point) only
 *  the facts a list row shows. */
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

/** How many runs of `projectKey` started on or after `sinceIso` ran on each engine (NULL engine = 'claude').
 *  Indexed by idx_pipelines_project_started. Never throws: a DB problem answers {}. */
export function runEngineCounts(projectKey, sinceIso) {
  try {
    const rows = getDb().prepare(`SELECT COALESCE(${RUN_ENGINE_SQL}, 'claude') AS engine, COUNT(*) AS n
      FROM pipelines WHERE project_key = ? AND started_at >= ? GROUP BY 1`).all(projectKey, sinceIso);
    return Object.fromEntries(rows.map((r) => [r.engine, Number(r.n)]));
  } catch {
    return {};
  }
}
