// src/core/runs/run-state.mjs — a run's state object to its pipelines row and back, and the facts read off a row: totals, branches,
// retained work, folder changes, checkouts, frozen results, harnesses.

import { join } from 'node:path';
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { projectKey } from '../store.mjs';
import { worcaHome } from '../home.mjs';
import { workModeOfRow } from '../project-kind.mjs';
import { rollupChanges } from '../folder-members.mjs';
import { readRegularText, readRegularTextSync } from '../regular-file.mjs';
import { RETAIN_REASONS, RUN_MANIFEST_FILE } from '../run-manifest.mjs';
import { branchExists, diffShortstat, commitsAhead } from '../git-info.mjs';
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

/** Was this run started as a mock (pipelines.run_setup)? A row without the column, or unreadable JSON: no. */
export function isMockSetup(raw) {
  try { return JSON.parse(raw || 'null')?.mock === true; } catch { return false; }
}

/**
 * Map a live state object to the named params of the pipelines UPSERT. JSON columns
 * are stringified here; the workspace superset collapses into workspace_meta.
 *
 * C1: the orchestrator's this.state carries projectDir but NOT projectKey
 * (the RunHarness constructor in run-harness.mjs), and _persist() writes this.state verbatim. Reading
 * o.projectKey alone would write NULL on every post-creation persist → project_key
 * NOT NULL violation (swallowed by _persist's catch) → the run would freeze at its
 * 'created' snapshot. Derive from the always-present projectDir when the key is
 * absent. (Single-project AND workspace runs both carry projectDir = the primary
 * member dir.)
 */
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
        // §5.2 mode pin for WORKSPACE rows: workspace_meta is a fixed whitelist, so
        // without this entry every paused/interrupted detached workspace run silently
        // resumes in legacy shape. Read off the top-level state.runRootMode that
        // _setupRunRoot / resume() stamp. (Single-project rows need nothing — the pin
        // rides state.branch, already serialized verbatim below.)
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
    // The run clock. A writer without the figure (a partial writer, a seed) binds NULL and writeState
    // then keeps BOTH stored columns; a writer that has it writes both, and a null anchor clears it.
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
    // #990 s6: the run's per-role review counts, never finding prose; a persist without rounds keeps the column (COALESCE)
    review_stats: (() => { const r = runReviewStats(o.roleReviews); return r ? s(r) : null; })(),
    // §5.9 outcome: the derived run-level v2 facts, so a rehydrated state matches
    // a live one. NULL for a v1 run (nothing to say), so v1 rows are unchanged.
    outcome: (o.engine === 2 || o.endReached !== undefined || (typeof o.runEngine === 'string' && o.runEngine !== 'claude') || Array.isArray(o.runEngines))
      ? s({
          endReached: !!o.endReached,
          result: o.result ?? null,
          warnings: Array.isArray(o.warnings) ? o.warnings : [],
          // E2: loops forced past their budget with blocking issues still open.
          ...(Array.isArray(o.openIssues) && o.openIssues.length ? { openIssues: o.openIssues } : {}),
          // E9: the notable paths each execution touched outside its checkout (the run page's quiet scope line).
          ...(Array.isArray(o.scopeNotices) && o.scopeNotices.length ? { scopeNotices: o.scopeNotices } : {}),
          wireDeliveries: o.wireDeliveries ?? {},
          tokens: o.tokens ?? {},
          // The reviewer ended the run: why, and which node said so. Only on a run it stopped.
          ...(o.reviewStop && typeof o.reviewStop.reason === 'string' ? { reviewStop: { reason: o.reviewStop.reason, nodeId: o.reviewStop.nodeId ?? null } } : {}),
          // The run delivered nothing (a run with a build step, done, no commit): only when true.
          ...(o.nothingChanged === true ? { nothingChanged: true } : {}),
          ...(typeof o.runEngine === 'string' && o.runEngine && o.runEngine !== 'claude' ? { runEngine: o.runEngine } : {}),
          // Every harness a run's steps used: only a run that used more than one (its state holds it then).
          ...(validEngines(o.runEngines) ? { runEngines: validEngines(o.runEngines) } : {}),
          // Session groups (C6): each session's summary — only on a run that has one, so other rows are unchanged.
          ...(o.sessionHosts && typeof o.sessionHosts === 'object' && Object.keys(o.sessionHosts).length ? { sessionHosts: o.sessionHosts } : {}),
          // Run progress (D7): the decompositions' sizes, the review passes and the role review, so a saved run still
          // reads "task 2 of 8". Only once there is a fact: the engine's initial empty facts leave the row as it was.
          ...(hasProgressFacts(o.progressFacts) ? { progressFacts: o.progressFacts } : {}),
          // Where it executed (plans/e2b-execution-design.md): written for a remote run only.
          ...(typeof o.execEnv === 'string' && o.execEnv !== 'local' ? { execEnv: o.execEnv } : {}),
          // The sandbox's files only a person runs later ({ path, why }): only on a run that has some.
          ...(Array.isArray(o.execEnvReview) && o.execEnvReview.length ? { execEnvReview: o.execEnvReview } : {}),
        })
      : null,
  };
}

/**
 * The pipeline's {cost, active} totals for the history list (and the Ask Worca
 * `get_run` tool, ask-worca-design.md §6.4), read from the DB row.
 * Normal runs carry NOT-NULL 0-defaulted totals, so when a total is > 0 it is used
 * verbatim and NO extra query runs. Only when a total is 0 do we fall back to the
 * per-step SUM/COUNT (the DB-native equivalent of the old pipelineTotalCost/
 * pipelineTotalActiveMs step-sum): COUNT=0 ⇒ null (genuinely no figures anywhere ⇒
 * the UI shows a blank chip), else the SUM (which may be a recorded $0 / 0ms). This
 * matches the legacy "recorded $0 shows, absent shows blank" semantics without
 * needing NULL in the NOT-NULL-DEFAULT-0 columns.
 * @param {object} row a pipelines DB row (total_cost_usd / total_active_ms)
 * @returns {{cost:number|null, active:number|null}}
 */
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

/**
 * A row's elapsed run time (the run clock), or null when the row carries no figure (a run saved
 * before the clock existed: elapsed_ms 0 and no anchor), so readers fall back to the summed time.
 * A row whose clock still runs (its process is alive, or died mid-work) is credited up to its last
 * heartbeat, else its last write. A function of the row only: it never reads the current time, so
 * a dead row's figure does not grow.
 * @param {object} row a pipelines DB row (elapsed_ms, elapsed_since, heartbeat_at, updated_at)
 * @returns {number|null}
 */
export function rowElapsedMs(row) {
  const ms = Number(row.elapsed_ms) || 0;
  if (row.elapsed_since == null) return ms > 0 ? ms : null;
  const seen = Date.parse(row.heartbeat_at || row.updated_at);
  return ms + (Number.isFinite(seen) ? Math.max(0, seen - row.elapsed_since) : 0);
}

/** [[projectKey, branchRecord]] of a pipelines row: every workspace member's, else the single run's own.
 *  Exported for pipeline-delete's same-branch guard. */
export function branchRecordsOf(row) {
  const branch = typeof row.branch === 'string' ? j(row.branch, null) : row.branch;
  const wm = typeof row.workspace_meta === 'string' ? j(row.workspace_meta, null) : row.workspace_meta;
  const workspaceBranches = wm?.branches || row.branches;
  const isWorkspace = row.target === 'workspace' && workspaceBranches && typeof workspaceBranches === 'object';
  return isWorkspace ? Object.entries(workspaceBranches) : [[row.project_key ?? row.projectKey ?? null, branch]];
}

/** Run on the source branch (branch.sameAsSource): each member's merge back of its hidden branch into
 *  its source. `merged: null` = not attempted yet (the run, or its teardown, is still going). null for
 *  every other run, so their history entries keep today's shape. */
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

/** A recorded "not merged back" goes stale once the work lands by hand (or the source catches up): the hidden branch
 *  is then gone or no longer ahead of its source, and the card's "the work is on <branch>" is false. Read live, like
 *  retainedWorkFor's self-clearing; the stored record is left as it was. Single-project rows only (`repoDir`). */
export async function settleLandedMergeBack(mb, repoDir, feature, source) {
  if (!mb || mb.merged || !repoDir || !feature || !source) return mb;
  const members = await Promise.all(mb.members.map(async (m) => {
    if (m.merged !== false || m.branch !== feature) return m;
    const landed = (await branchExists(repoDir, feature)) === false || (await commitsAhead(repoDir, source, feature)) === 0;
    return landed ? { ...m, merged: true, kind: null, reason: null, landed: true } : m;
  }));
  return { merged: members.every((m) => m.merged === true), members };
}

/** The chat run card's ship facts for a single-project run on its source branch (branch.sameAsSource), the same
 *  facts the History entry carries for the run page's Push: { sameAsSource: true, sourceBranch, mergeBack: { merged },
 *  push? } (push = sourcePushStatus, refs only, only once merged back). null for every other run, a workspace run, or
 *  a row without a repo. */
export async function sourceShipFacts(row, repoDir) {
  if (!row || row.target === 'workspace') return null;
  const branchObj = j(row.branch, null);
  const feature = branchObj?.feature ?? null;
  const source = branchObj?.source ?? null;
  const mergeBack = await settleLandedMergeBack(mergeBackFor(row), repoDir, feature, source);
  if (!mergeBack) return null;
  const out = { sameAsSource: true, sourceBranch: source, mergeBack: { merged: mergeBack.merged } };
  if (mergeBack.merged === true && repoDir && source) {
    const { sourcePushStatus } = await import('../project-sync.mjs');   // lazy: project-sync -> worktree -> the run store
    const push = await sourcePushStatus(repoDir, branchObj, row.project_key ?? null);
    if (push) out.push = push;
  }
  return out;
}

/**
 * Return the still-live worktrees retained after a teardown commit failure.
 * The DB stores single-project metadata in `branch` and workspace metadata in
 * `workspace_meta.branches`; callers may also pass reconstructed state objects.
 * A missing checkout self-clears the derived warning without mutating history.
 */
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

/**
 * P1 (P1b S17): a Folder run's copy as a retain record: the boot sweep's DB fallback, and what every automatic clean-up asks.
 * The copy is the only place that holds the work until its changes are applied or discarded. That is as true while they
 * were never listed (the run ended before its copies came back, or no scan got through), so only a settled record lets
 * go of it. A copy removed by hand self-clears; a read-only workspace scan leaves no work on its copies (teardownFolderMember).
 */
export function folderApplyRetainFor(row) {
  const members = openCopiesOf(row).filter(([, br]) => mayBeThere(br.copyDir)).map(([pk, br]) => ({ projectKey: pk || null, copyDir: br.copyDir }));
  return members.length ? { reason: 'folder-apply', members } : null;
}
/** [[memberKey, record]] of the Folder copies whose changes nobody applied or discarded, wherever they are now. */
export function openCopiesOf(row) {
  if (!row || typeof row !== 'object') return [];
  // P5: a workspace row lists its Folder members (workspace_meta.projects[i].workMode), whatever the run's own mode
  const ws = row.target === 'workspace' ? workspaceFolderRecords(row) : null;
  if (!ws && workModeOfRow(row) !== 'folder') return [];
  if (ws && capabilitiesOf(j(row.stepper, null)?.template?.id).readOnlyBranches) return [];
  return (ws || branchRecordsOf(row)).filter(([, br]) => br?.copyDir && br.changes?.state !== 'applied' && br.changes?.state !== 'discarded');
}

/** What a run without a project has in its folder that is not work of its own: what Worca mounts there, and what the OS leaves. */
const NOT_WORK_RE = /^(\.git|\.claude|\.cursor|\.agents|\.DS_Store|\._.*)$/;

/** The files of a run without a project while they are in its own folder and nowhere else, as a retain record: the end of the
 *  run moves them to where they are kept, and a run that stopped before that, or could not copy them, left them there. Read
 *  from the folder itself; run.json, which an agent can write, only says that they were moved. So does `workSettled` on the
 *  run's record: what stands there later was written by a program that an agent left running. */
export function unharvestedWorkFor(row) {
  if (!row || !(isNoProjectKey(row.project_key) || workModeOfRow(row) === 'none') || LIVE_SET.has(String(row.status || '').toLowerCase())) return null;
  if (branchRecordsOf(row).some(([, br]) => br?.workSettled)) return null;
  const root = join(worcaHome(), 'runs', String(row.id));
  const work = join(root, WORK_DIR_NAME);
  try { if (!lstatSync(work).isDirectory()) return null; } catch (err) { if (notThere(err)) return null; }
  try { if (parseJsonOr(readRegularTextSync(join(root, RUN_MANIFEST_FILE), { maxBytes: 4 * 1024 * 1024 }), null)?.workHarvested) return null; } catch { /* not known to be moved */ }
  try { if (readdirSync(work).every((name) => NOT_WORK_RE.test(name))) return null; } catch { /* something is there */ }
  return { reason: RETAIN_REASONS.WORK_COPY_FAILED, members: [{ projectKey: row.project_key || null, copyDir: work }] };
}

/** Whether work that only the run's folder can hold cannot be seen now, for that folder was moved away or its disk is not
 *  there: the copy of a folder, the files of a run without a project, a checkout that the run did not get to give back. */
export function outOfSight(row, br) {
  if (br?.copyDir) return !['applied', 'discarded'].includes(br.changes?.state) && !existsSync(br.copyDir);
  if (br?.worktreeDir) return !br.worktreeRemoved && !existsSync(br.worktreeDir);
  return workModeOfRow(row) === 'none' && !existsSync(join(worcaHome(), 'runs', String(row.id)));
}

/** What stands again in the folder of an archived run and was out of sight when it was archived (the folder had been moved
 *  away, or its disk was not there), as a retain record, else null. Archive takes no run while a checkout that a person may
 *  have work in is there, so one that is there now came back. What goes with the run once the person said so counts only
 *  where Archive marked it as out of sight. `wayOut` says what a person can do about it. */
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
  // Apply and Discard need the list of the changes and a run that has ended; one that was paused is interrupted after Restore.
  const ended = ENDED_SET.has(row.status);
  const byHand = 'copy what you need out of there, then restore the run and archive it again';
  if (!copies) return say({ ...files, members: back }, ended ? 'restore the run: the next start of Worca moves its files to where they are kept' : byHand);
  return say({ ...files, members: back }, ended && back.every((m) => unseen.get(m.projectKey).changes?.state === 'pending') ? 'restore the run, then apply or discard its changes' : byHand);
}

/** `{ unappliedCopy: true }` when Archive and Delete of this run take the only copy of its work, Folder changes nobody applied
 *  or the files of a run without a project, else {}: their confirms say so. The history lists read no stepper, which says
 *  whether a workspace run was a scan: it is asked for only where a copy is left. */
export function unappliedCopyFact(row) {
  if (unharvestedWorkFor(row)) return { unappliedCopy: true };
  if (!folderApplyRetainFor(row)) return {};
  if (row.target !== 'workspace' || row.stepper !== undefined) return { unappliedCopy: true };
  const { stepper = null } = getDb().prepare('SELECT stepper FROM pipelines WHERE id = ?').get(row.id) || {};
  return folderApplyRetainFor({ ...row, stepper }) ? { unappliedCopy: true } : {};
}

/** P5: [[memberKey, record]] of a workspace row's Folder members (workspace_meta.projects[i].workMode === 'folder'). */
function workspaceFolderRecords(row) {
  const wm = typeof row?.workspace_meta === 'string' ? j(row.workspace_meta, null) : row?.workspace_meta;
  const projects = Array.isArray(wm?.projects) ? wm.projects : (Array.isArray(row?.projects) ? row.projects : []);
  const branches = (wm?.branches && typeof wm.branches === 'object' ? wm.branches : row?.branches) || {};
  return projects.filter((p) => p && p.workMode === 'folder' && typeof p.projectKey === 'string')
    .map((p) => [p.projectKey, branches[p.projectKey] || null]);
}

/** S9: the folder facts a list row carries — `{ workMode, changes?: { state, counts } }` for a non-git row, `{}` for git.
 *  P5: a workspace row's `changes` is the rollup of its Folder members' records (a mixed workspace keeps workMode git). */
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
/** History list summary of a stored base check (#620): no file list, the detail view has it. */
export function baseCheckSummary(c) {
  if (!c || typeof c !== 'object' || !c.status) return null;
  return { status: c.status, base: c.base ?? null, behind: Number.isFinite(c.behind) ? c.behind : null,
    fileCount: c.fileCount | 0, kind: c.kind ?? null, stale: !!c.stale, at: c.at ?? null };
}

/** Checked-out members of a finished run (issue #529) — never an error, unlike retainedWorkFor. */
export function checkoutRecordsFor(row) {
  if (!row || typeof row !== 'object') return null;
  const members = [];
  for (const [pk, br] of branchRecordsOf(row)) {
    const c = br?.checkout;
    // A linked folder (checkout.external) lives at checkout.dir; br.worktreeDir is the run's own path.
    const dir = c?.external ? c.dir : br?.worktreeDir;
    if (!c || !dir || !mayBeThere(dir)) continue;
    members.push({ projectKey: pk || null, worktreeDir: dir, branch: br.feature || null,
      at: c.at || null, policy: c.policy || 'on-demand', setup: c.setup || { status: 'none' }, ...(c.external ? { external: true } : {}) });
  }
  return members.length ? { members } : null;
}

// Kept local, not imported: results.mjs (which exports RESULTS_FILE) imports the run store.
const RESULTS_FILE = 'results.json';

/**
 * The run dir's results.json, parsed — persistResults writes it when the run ends (or
 * error-pauses). Null when the file is absent or unreadable.
 * @param {string|undefined} dir the on-disk run dir
 * @returns {Promise<object|null>}
 */
export async function readResultsJson(dir) {
  if (!dir) return null;
  try {
    return parseJsonOr(await readRegularText(join(dir, RESULTS_FILE)), null, { accept: 'object' });
  } catch {
    return null;
  }
}

/** A finished run's results.json for a pipelines row in hand (null when its dir or the file is missing, or junk). */
export async function readRunResultsForRow(row) {
  if (!row) return null;
  try { return await readResultsJson(await runDirForRow(row)); } catch { return null; }
}

/** A finished run's results.json by pipeline id (null when the row, its dir or the file is missing). */
export async function readRunResultsById(pipelineId) {
  return readRunResultsForRow(getDb().prepare('SELECT * FROM pipelines WHERE id = ?').get(String(pipelineId)));
}

/**
 * One member's change evidence, as a TRI-STATE. Shared by workspaceMemberFacts (History rows) and
 * memberChangeFacts (the Actions route) so the two can never drift apart.
 *  - affected: true / false / null. `null` means nothing could decide it — no frozen summary, no
 *    folder record, and no live git answer. A caller that must choose treats null as "changed", so a
 *    legacy run keeps offering its members instead of silently hiding them.
 *  - files / added / removed: null when that evidence carries no such count. In particular the live
 *    path has NO file count: `git diff --shortstat` reports lines, and parseShortstat's shape is
 *    pinned by test/git-info.test.mjs — widening it for a fallback is not worth it.
 * `opts.live:false` skips the git fallback entirely (a run still going: its counts move anyway).
 * @param {{projectDir:string|null, feature:string|null, source:string|null}} m
 * @returns {Promise<{affected:boolean|null, files:number|null, added:number|null, removed:number|null, frozen:boolean}>}
 */
export async function memberChangeEvidence(m, { summary = null, counts = null, live = true } = {}) {
  const unknown = { affected: null, files: null, added: null, removed: null, frozen: false };
  if (summary) {
    const files = changedFileCount(summary);
    return { affected: files > 0, files, added: summary.linesAdded | 0, removed: summary.linesRemoved | 0, frozen: true };
  }
  if (counts) {
    // A Folder member's record counts FILES (folder-copy.mjs scanChanges), never lines.
    const files = (counts.added | 0) + (counts.modified | 0) + (counts.deleted | 0);
    return { affected: files > 0, files, added: null, removed: null, frozen: false };
  }
  if (!live || !m.projectDir || !m.feature || !m.source) return unknown;
  const n = await commitsAhead(m.projectDir, m.source, m.feature);
  if (n == null) return unknown;                                        // git could not say
  if (n === 0) return { affected: false, files: 0, added: 0, removed: 0, frozen: false };
  const d = await diffShortstat(m.projectDir, m.source, m.feature);
  return { affected: true, files: null, added: d.added, removed: d.removed, frozen: false };
}

/** One project's saved summary as change evidence. Not one carried over from a checkout that was lost (results.mjs
 *  savedMemberParts): that work never reached the branch, so only the branch can say what is there. */
export const frozenSummary = (entry) => (entry && !entry.carriedOver && entry.summary) || null;

/**
 * Per-member change facts for the Actions route, keyed by `projectKey` (membersOfRow's name for what
 * workspaceMembers calls `memberKey`: the same value, the results.json perProject key). Feed it
 * `membersOfRow(row)`, or a subset of it, so single-project and workspace rows take the same path.
 * @param {object} row  the pipelines row (read for workspace_meta.projects[].workMode only)
 * @param {Array<{projectKey:string, projectDir:string|null, br:object|null}>} members
 * @param {object|null} results  the parsed results.json, or null
 * @returns {Promise<Map<string, {affected:boolean|null, files:number|null, added:number|null, removed:number|null, workMode:'git'|'folder'}>>}
 */
export async function memberChangeFacts(row, members, results, { live = true } = {}) {
  const workspace = row.target === 'workspace';
  const wm = workspace ? j(row.workspace_meta, null) || {} : {};
  // Same detection the Ask card already uses (askPrCardFacts in ui/server/ask-tools.mjs).
  const folderKeys = new Set((wm.projects || []).filter((p) => p && p.workMode === 'folder').map((p) => p.projectKey));
  const perProject = results && results.perProject && typeof results.perProject === 'object' ? results.perProject : null;
  const runSummary = results && results.summary && typeof results.summary === 'object' ? results.summary : null;
  const out = new Map();
  await Promise.all(members.map(async (m) => {
    // A workspace row freezes one summary PER MEMBER; a single-project row freezes one for the run.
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

/**
 * A run's frozen line counts from its results summary (a workspace run's summary is the
 * rollup across its members). Null when the summary lacks numeric counts.
 * @param {object|null} res parsed results.json (readResultsJson)
 * @returns {{added:number, removed:number}|null}
 */
export function frozenDiffCounts(res) {
  const sum = res?.summary;
  if (!Number.isFinite(sum?.linesAdded) || !Number.isFinite(sum?.linesRemoved)) return null;
  return { added: sum.linesAdded, removed: sum.linesRemoved };
}

/**
 * How many "things to check" the review left, counted the way the glance does
 * (ui/public/history/saved-tabs.mjs hdChecks): a workspace run sums its members, and a results file
 * without the list counts 0. null when there is no results file yet.
 */
export function resultsChecksCount(res) {
  if (!res) return null;
  if (res.perProject && typeof res.perProject === 'object') {
    return Object.values(res.perProject)
      .reduce((n, p) => n + (Array.isArray(p?.keyThingsToCheck) ? p.keyThingsToCheck.length : 0), 0);
  }
  return Array.isArray(res.keyThingsToCheck) ? res.keyThingsToCheck.length : 0;
}

/** Files the run changed per its results summary (new + changed + deleted); null without one. */
export function resultsFilesCount(res) {
  const s = res?.summary;
  if (!s || typeof s !== 'object') return null;
  return (Number(s.filesNew) || 0) + (Number(s.filesChanged) || 0) + (Number(s.filesDeleted) || 0);
}

/**
 * Reconstruct one state.steps[] entry from a pipeline_steps row. Inverse of the
 * step INSERT in writeState. running_since is stored as TEXT (epoch-ms) and comes
 * back as a Number (null when paused); optional fields (phase/cycle/status/
 * startedAt/updatedAt) collapse to undefined when null so the shape matches what
 * the orchestrator emitted; nodeId/stepIndex are present only when set.
 */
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
  if (r.execution_id != null && r.cycle != null) step.ordinal = r.cycle;  // `ordinal` is the v2 name; `cycle` is its alias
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

/**
 * The bare `wks-…` id of a workspace row, else null. Live rows store it bare. Rows from the legacy fs→DB migration can
 * hold the composite `workspaces/<dir>` and even `target = 'project'` (collectPipeline in migrate-fs-to-db.mjs), so any row with a
 * workspace_key counts.
 */
export const bareWorkspaceKey = (row) => (row.workspace_key ? String(row.workspace_key).replace(/^workspaces\//, '') : null);

/** Plan 03 C4: a run's PlanRef as its state shows it, with the source run (`resolveRerunOf`) when it came from one.
 *  One shape for rowToState and the live harness. */
export function planRefState(ref) {
  return { ...ref, ...(ref.run ? { source: resolveRerunOf(ref.run) } : {}) };
}

/**
 * Rerun: the run a rerun was copied from, as the run page links it. `exists` is false for a deleted run (its row is
 * anonymised, so no title or key is given) and for an id with no row; an archived source still exists and opens.
 * @param {string|null} id  pipelines.rerun_of
 * @returns {{id:string, key:string|null, title:string|null, exists:boolean}|null}
 */
export function resolveRerunOf(id) {
  if (typeof id !== 'string' || !id) return null;
  const row = findPipelineRowById(id);
  if (!row || row.deleted_at) return { id, key: null, title: null, exists: false };
  const ws = bareWorkspaceKey(row);
  return { id: row.id, key: ws ? `workspaces/${ws}` : row.project_key, title: row.title ?? null, exists: true };
}

/** The step rows of a run, in insertion order, as the state's `steps` (rowToState reads them through this). */
export function listRunSteps(pipelineId) {
  return getDb().prepare(`
    SELECT key, node_id, phase, step_index, cycle, status, started_at, updated_at,
           active_ms, running_since, cost_usd, session_id, skills, graphify_count,
           execution_id, exec_kind, agent_key, ended_at, exec_trigger, exec_result, exec_meta,
           human_hours, human_signals
    FROM pipeline_steps WHERE pipeline_id = ? ORDER BY rowid
  `).all(pipelineId).map(stepRowToStep);
}

/**
 * Reconstruct the full state object (the old state.json shape the UI consumed)
 * from a pipelines row + its pipeline_steps rows. Inverse of toPipelineRow + the
 * step INSERT. projectDir is recovered from the project's store_meta row (the old
 * state carried state.projectDir; the server's PR route reads it). The workspace
 * superset is spread back onto the top level from workspace_meta.
 * @param {object|null} row
 * @returns {object|null}
 */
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
    elapsedMs: rowElapsedMs(row),   // null = no figure (an old run); no anchor on the wire: a saved state never ticks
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
    // v31 provenance: set when a schedule started this run (NULL = started by hand).
    scheduledFor: row.scheduled_for ?? null,
    scheduleId: row.schedule_id ?? null,
    // The soft-delete stamp (pipeline-delete.mjs): NULL = an active run. By-id reads
    // never filtered on it, so a deep-linked archived run's detail knows it is archived.
    archivedAt: row.archived_at ?? null,
    // A retired v1 resume point was NULLed by the v2 upgrade: the run stays in
    // History with an honest status, but it can never be resumed again.
    resumable: row.resume_point != null,
    steps: listRunSteps(row.id),
    subAgents: listSubAgents(row.id),
    tags: readRunTags(row.id),
    labels: readRunLabels(row.id),
  };
  // The pause cause rides resume_point (no column): expose it on the DETAIL payload
  // too, so a deep-linked History detail no longer waits for the LIST row.
  const rp = j(row.resume_point, null);
  state.pauseReason = typeof rp?.pauseReason === 'string' ? rp.pauseReason : null;
  // Who paused it (run-harness _recordAction): { kind, by, at } or null.
  state.lastAction = rp && rp.lastAction && typeof rp.lastAction.by === 'string' ? { ...rp.lastAction } : null;
  state.pauseDetail = typeof rp?.pauseDetail === 'string' ? rp.pauseDetail : null;
  state.limitEngine = typeof rp?.limitEngine === 'string' ? rp.limitEngine : null;
  state.limitResetAt = typeof rp?.limitResetAt === 'string' ? rp.limitResetAt : null;
  // #1450: the model a confirmation pause waits on, a usage limit's model and scope.
  state.modelConfirm = rp?.modelConfirm && typeof rp.modelConfirm.model === 'string' ? { ...rp.modelConfirm } : null;
  state.limitModel = typeof rp?.limitModel === 'string' ? rp.limitModel : null;
  state.limitScope = rp?.limitScope === 'model' || rp?.limitScope === 'connection' ? rp.limitScope : null;
  state.runEngine = runEngineOfRow(row);
  const runEngines = runEnginesOfRow(row);
  if (runEngines) state.runEngines = runEngines;
  if (row.rerun_of) state.rerunOf = resolveRerunOf(row.rerun_of);   // one lookup, only for a rerun; a source never lists its reruns
  if (row.plan_ref) {   // plan 03 C4: the plan the run was given; an unreadable value reads as none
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
    state.active = [];        // nothing is in flight in a rehydrated snapshot
    state.gate = null;
  }
  // P3: a run without a project, its own work folder; 3a: a test try, Worca's copy of the project (projectDirOfRow).
  state.projectDir = projectDirOfRow(row);
  // Workspace superset: spread workspace_meta back onto the top level + target.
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
    state.runRootMode = wm.runRootMode ?? null;   // §5.2 mode pin (absent ⇒ legacy)
    // For a workspace run, the PR/branch route reads the primary projectDir from meta.
    const wmeta = readStoreMeta(row.workspace_key);
    if (!state.projectDir) state.projectDir = Array.isArray(wmeta?.projectPaths) ? (wmeta.projectPaths[0] ?? null) : null;
  }
  const wm = workModeOfRow(row); if (wm !== 'git') state.workMode = wm; const ch = state.branch?.changes; if (wm === 'folder' && ch) state.changes = { state: ch.state, counts: ch.counts };
  if (row.target === 'workspace') { const ff = folderFacts(row); if (ff.changes) state.changes = ff.changes; else delete state.changes; }   // P5: the members' rollup, never the primary mirror
  return state;
}

/** runEngineOfRow as a SELECT expression (NULL means 'claude'): the History list reads no outcome or resume point. */
export const RUN_ENGINE_SQL = `COALESCE(
             json_extract(CASE WHEN json_valid(outcome) THEN outcome END, '$.runEngine'),
             json_extract(CASE WHEN json_valid(resume_point) THEN resume_point END, '$.claude.engine'))`;
/** The outcome columns of the History list: total open issues, whether End fired, why the reviewer stopped the run, and
 *  whether it changed nothing. */
export const OUTCOME_NOTE_SQL = `(SELECT SUM(json_extract(o.value, '$.count'))
              FROM json_each(json_extract(CASE WHEN json_valid(outcome) THEN outcome END, '$.openIssues')) AS o) AS open_issue_count,
           json_extract(CASE WHEN json_valid(outcome) THEN outcome END, '$.endReached') AS end_reached,
           json_extract(CASE WHEN json_valid(outcome) THEN outcome END, '$.reviewStop.reason') AS review_stop_reason,
           json_extract(CASE WHEN json_valid(outcome) THEN outcome END, '$.nothingChanged') AS nothing_changed`;
/** The engine a run ran on (D8): `outcome.runEngine` (written for a non-Claude run), else the
 *  resume point's `claude.engine` (a run from before the field), else 'claude'. */
export function runEngineOfRow(row) {
  if (!row) return 'claude';
  const outcome = j(row.outcome, null);
  if (outcome && typeof outcome.runEngine === 'string' && outcome.runEngine) return outcome.runEngine;
  const rp = j(row.resume_point, null);
  return typeof rp?.claude?.engine === 'string' && rp.claude.engine ? rp.claude.engine : 'claude';
}
/** runEnginesOfRow as a SELECT expression: the outcome's harness list as JSON text, NULL for a one-harness run. */
export const RUN_ENGINES_SQL = `json_extract(CASE WHEN json_valid(outcome) THEN outcome END, '$.runEngines')`;

/** A list of harness names (two or more strings), or null. */
const validEngines = (v) => (Array.isArray(v) && v.length > 1 && v.every((e) => typeof e === 'string' && e) ? [...v] : null);
/** A run's progress facts hold something worth saving: a task count, a review pass or a role review. */
const hasProgressFacts = (pf) => !!pf && typeof pf === 'object'
  && (Object.keys(pf.tasks || {}).length > 0 || Object.keys(pf.reviews || {}).length > 0
    || (pf.roleReview !== null && typeof pf.roleReview === 'object'));
/** The `run_engines` column of a list row (JSON text), or null. */
export function runEnginesOfJson(text) {
  if (typeof text !== 'string' || !text) return null;
  try { return validEngines(JSON.parse(text)); } catch { return null; }
}
/** Every harness a run's steps used (`outcome.runEngines`), or null for a run that used one. */
export function runEnginesOfRow(row) {
  if (!row) return null;
  const outcome = j(row.outcome, null);
  return validEngines(outcome?.runEngines);
}
/** Where a run executed: `outcome.execEnv`, else the resume point's `execEnv.kind`, else null (local). */
export function execEnvOfRow(row) {
  if (!row) return null;
  const outcome = j(row.outcome, null);
  if (outcome && typeof outcome.execEnv === 'string' && outcome.execEnv) return outcome.execEnv;
  const rp = j(row.resume_point, null);
  return typeof rp?.execEnv?.kind === 'string' && rp.execEnv.kind ? rp.execEnv.kind : null;
}
