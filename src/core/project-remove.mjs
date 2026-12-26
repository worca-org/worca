// src/core/project-remove.mjs
// Remove project: what refuses it and what it takes with it. DELETE /api/projects and `worca remove` both go through
// removeProjectChecked, so the CLI never drops a project whose run is still going or parked (a paused run whose
// project is gone can never be resumed), and never leaves its schedules behind to fire on a missing target.
// Its own module: scheduler.mjs imports projects.mjs, so these checks cannot stand there.

import { reconcileStaleRunning } from './runs/run-ownership.mjs';
import { getDb } from './db.mjs';
import { realOnDisk } from './fs-scope.mjs';
import { samePath } from './project-kind.mjs';
import { getProjectByName, ownsProjectFolder, removeProject, removeProjectAndFolder } from './projects.mjs';
import { cancelForTarget } from './scheduler.mjs';
import { projectKey } from './store.mjs';
import { LIVE } from '../shared/run-status.mjs';

/** The run statuses that hold a project. 'interrupted' never does: it cannot be stopped. */
export const PROJECT_HOLD_STATUSES = Object.freeze([...LIVE, 'paused']);

/** Whether a path is `folder`: the same place on disk, however it is written. False for what is no path. */
export function sameFolderAs(folder) {
  const dir = realOnDisk(folder);
  return (p) => typeof p === 'string' && !!p && samePath(realOnDisk(p), dir);
}

/**
 * The run that holds `project` — one that is starting, running, pausing, paused or still tearing down — or null.
 * First the stale rows are settled (a dead owner's run reads as interrupted, never as live), then the caller's own
 * live check (the server's runs Map: a run of this process, a workspace run holding each member), then every run
 * saved by any process (a paused run outlives a restart; a CLI run is in no Map), archived rows skipped.
 * @param {{key?:string, path:string}} project  a projects row
 * @param {{liveHolder?: (project:object) => ({id:string, title:string|null, status:string}|null), liveIds?: string[]}} [opts]
 *   liveIds: the runs this process owns, which the reconcile must leave alone (the CLI owns none)
 * @returns {{id:string, title:string|null, status:string}|null}
 */
export function projectHolder(project, { liveHolder = () => null, liveIds = [] } = {}) {
  try { reconcileStaleRunning({ liveIds }); } catch { /* best-effort: a dead owner's row then reads as live */ }
  const live = liveHolder(project);
  if (live) return live;
  const same = sameFolderAs(project.path);
  // Why: A folder run is filed under the stored key: without it a project can go while its run is paused.
  const keys = new Set([project.key].filter(Boolean));          // a Folder project's runs carry its stored key
  try { keys.add(projectKey(project.path)); } catch { /* the stored key stands */ }
  const marks = PROJECT_HOLD_STATUSES.map(() => '?').join(', ');
  const rows = getDb().prepare(`SELECT id, title, status, target, project_key, workspace_meta FROM pipelines
    WHERE archived_at IS NULL AND status IN (${marks})`).all(...PROJECT_HOLD_STATUSES);
  for (const row of rows) {
    let hit;
    if (row.target === 'workspace') {
      let meta = null;
      try { meta = JSON.parse(row.workspace_meta || 'null'); } catch { /* unreadable: no members */ }
      const members = Array.isArray(meta?.projects) ? meta.projects : [];
      hit = members.some((m) => m && (keys.has(m.projectKey) || same(m.projectDir)));
    } else hit = keys.has(row.project_key);
    if (hit) return { id: row.id, title: row.title || null, status: row.status };
  }
  return null;
}

/**
 * Remove a project by name (case-insensitive), after the checks: refused while a run holds it (projectHolder), and a
 * Folder project Worca made (ownsProjectFolder) goes only with `deleteFolder`, together with its folder — so no folder
 * is ever deleted unasked or left behind. Its schedules and scheduled runs are cancelled with it; a failing cleanup
 * is logged and never fails the removal. An unknown name removes nothing (`row` null).
 * @param {string} name
 * @param {{liveHolder?: Function, liveIds?: string[], deleteFolder?: boolean}} [opts]
 * @returns {Promise<{row: object|null, projects: object[], folder: object|null, cancelled: number}>}
 * @throws {Error} code PROJECT_BUSY (with `row` and `busy: {id, title, status}`) or DELETE_FOLDER_REQUIRED (with `row`)
 */
export async function removeProjectChecked(name, { liveHolder, liveIds, deleteFolder = false } = {}) {
  // The row the removal deletes (the same case-insensitive match): the checks and the schedule cleanup see it.
  const row = getProjectByName(name);
  if (row) {
    const busy = projectHolder(row, { liveHolder, liveIds });
    if (busy) {
      const how = busy.status === 'paused' ? 'is paused' : 'is still running';
      throw Object.assign(new Error(`"${row.name}" has a run that ${how}${busy.title ? ` (“${busy.title}”)` : ''}. Stop it first, then remove the project.`),
        { code: 'PROJECT_BUSY', row, busy });
    }
  }
  const owned = !!row && ownsProjectFolder(row);
  if (owned && !deleteFolder) {
    throw Object.assign(new Error(`Removing "${row.name}" also deletes its folder ${row.path} and every file in it.`), { code: 'DELETE_FOLDER_REQUIRED', row });
  }
  let projects; let folder = null;
  if (owned) ({ projects, folder } = await removeProjectAndFolder(row.name));
  else projects = await removeProject(name);
  // Scheduled runs of a removed project can never start: cancel them with it.
  let cancelled = 0;
  if (row && row.path) {
    try { cancelled = cancelForTarget({ projectDir: row.path }); }
    catch (err) { console.error(`[worca] schedule cleanup failed: ${err && err.message ? err.message : err}`); }
  }
  return { row, projects, folder, cancelled };
}
