// src/core/run-retention.mjs
// Run retention (Settings › Runs › Machine load, runLimits.keepRunsDays): the UI server archives finished
// runs older than the setting once a day, which reclaims their store folder, run root, worktree and
// local branch (archivePipeline; the row and its cost stay for Statistics). Off unless set.
//
// An archive deletes the local feature branch, so a run whose branch holds commits that exist nowhere
// else (no other local branch or remote-tracking ref contains its tip) is skipped, as is a run whose own
// folder has the only copy of its work (Archive removes it): a Folder run whose changes nobody applied or
// discarded, a run without a project whose files could not be moved, a checkout whose work was never
// committed. So is every run archive itself refuses (retained work, a checked-out run). Nothing is ever forced.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { getDb } from './db.mjs';
import { worcaHome } from './home.mjs';
import { readPipelineByKey } from './runs/run-lookup.mjs';
import { findPipelineRowById } from './runs/run-rows.mjs';
import { appendAuditById } from './runs/run-record.mjs';
import { cameBackFor, folderApplyRetainFor, openCopiesOf, unharvestedWorkFor } from './runs/run-state.mjs';
import { onlyOnThisBranch } from './runs/branch-keep.mjs';
import { archivePipeline } from './pipeline-delete.mjs';
import { cannotTellText, uncommittedCheckoutsOf, withRunLock } from './checkout.mjs';
import { ENDED } from '../shared/run-status.mjs';

const MAX_PER_SWEEP = 50;   // archives per sweep: one sweep never holds the server for long; the next one carries on

/** [repoDir, feature] for every branch this run kept, single project or workspace member. Pure. */
export function keptBranches(state) {
  if (!state) return [];
  if (state.target === 'workspace') {
    const dirs = new Map((Array.isArray(state.projects) ? state.projects : []).map((p) => [p.projectKey, p.projectDir]));
    return Object.entries(state.branches || {})
      .map(([k, b]) => [dirs.get(k) || null, b?.feature || null])
      .filter(([d, f]) => d && f);
  }
  return state.projectDir && state.branch?.feature ? [[state.projectDir, state.branch.feature]] : [];
}

/**
 * Archive the finished runs last updated more than `days` ago. Never throws.
 * @returns {Promise<{ archived: string[], skipped: Array<{ id:string, reason:string }> }>}
 */
export async function pruneOldRuns({ days, now = Date.now() } = {}) {
  const out = { archived: [], skipped: [] };
  if (!Number.isInteger(days) || days < 1) return out;
  const cutoff = new Date(now - days * 86_400_000).toISOString();
  const due = (more, ...args) => getDb().prepare(`SELECT id, project_key, workspace_key, target FROM pipelines
      WHERE archived_at IS NULL AND status IN (${ENDED.map(() => '?').join(', ')}) AND COALESCE(updated_at, started_at) < ?
      ${more}`).all(...ENDED, cutoff, ...args);
  let rows;
  try { rows = due('ORDER BY updated_at'); } catch { return out; }
  for (const { id } of rows) {
    if (out.archived.length >= MAX_PER_SWEEP) break;
    // Alone on the run from the first look: a Check out or an Apply to folder that was asked first is done by then, and
    // counts below. The list can be minutes old, so the row is asked for again.
    await withRunLock(id, async () => {
      const [row] = due('AND id = ?', id);
      if (!row) return;
      const skip = await whyKept(row);
      if (skip) { out.skipped.push({ id, reason: skip }); return; }
      await archivePipeline({ ...scopeOf(row), id });
      out.archived.push(id);
    }).catch((err) => { out.skipped.push({ id, reason: err?.message || String(err) }); });
  }
  return out;
}

/**
 * Finish the archives that a stop of the server cut short: an archive marks its run before anything goes, and the run's
 * artifact rows go last. At boot, before the sweep of the run folders. Never throws.
 * @param {{ log?: (level:string, msg:string) => void }} [args]
 * @returns {Promise<string[]>} the runs whose archive is done now
 */
export async function finishCutShortArchives({ log = (level, msg) => console[level === 'warn' ? 'warn' : 'log'](`[worca] ${msg}`) } = {}) {
  const done = [];
  const cutShort = (more, ...args) => getDb().prepare(`SELECT id, project_key, workspace_key, target FROM pipelines
      WHERE archived_at IS NOT NULL AND id IN (SELECT pipeline_id FROM artifacts) ${more}`).all(...args);
  let rows;
  try { rows = cutShort('ORDER BY archived_at'); } catch { return done; }
  for (const { id } of rows) {
    await withRunLock(id, async () => {
      // Why: A run restored or deleted since the list was read must not be archived here.
      const [row] = cutShort('AND id = ?', id);   // a Delete that was asked first may have finished it
      const back = row && cameBackFor(findPipelineRowById(id));
      if (back) { log('warn', `did not finish the archive of run ${id}: ${back.members.map((m) => m.worktreeDir || m.copyDir).join(', ')} came back since, and may hold work that is nowhere else; ${back.wayOut}`); return; }
      if (!row || !(await archivePipeline({ ...scopeOf(row), id }))) return;
      appendAuditById(id, 'Run archived: the server had stopped in the middle of it.');
      log('info', `finished the archive of run ${id}`);
      done.push(id);
    }).catch((err) => log('warn', `could not finish the archive of run ${id}: ${err?.message || err}`));
  }
  return done;
}

const scopeOf = (row) => (row.target === 'workspace' && row.workspace_key ? { workspaceKey: row.workspace_key } : { key: row.project_key });

/** Why the clean-up leaves this run alone, or null: work that would go with it. */
async function whyKept(row) {
  const full = findPipelineRowById(row.id);
  if (folderApplyRetainFor(full)) return 'its Folder changes are neither applied nor discarded';
  // Its folder was moved away, or its disk is not there: only a person can say that its changes may go.
  if (openCopiesOf(full).some(([, br]) => br.changes?.state === 'pending') && !existsSync(join(worcaHome(), 'runs', full.id))) return 'its copy with changes nobody applied cannot be found now';
  if (unharvestedWorkFor(full)) return 'its files are only in the run\'s own folder';
  const untold = new Set();
  const [dirty] = await uncommittedCheckoutsOf(full, { untold });
  if (dirty) return untold.has(dirty) ? cannotTellText(dirty) : `uncommitted work in ${dirty}`;
  const scope = scopeOf(row);
  const { state } = (await readPipelineByKey(scope.workspaceKey ? `workspaces/${scope.workspaceKey}` : scope.key, row.id)) || {};
  // Why: Archive deletes the branch: commits that are on no other branch would be lost.
  for (const [dir, feature] of keptBranches(state)) if (await onlyOnThisBranch(dir, feature)) return `branch ${feature} has commits on no other branch`;
  return null;
}
