import { reconcileStaleRunning } from './runs/run-ownership.mjs';
import { getDb } from './db.mjs';
import { realOnDisk } from './fs-scope.mjs';
import { samePath } from './project-kind.mjs';
import { getProjectByName, ownsProjectFolder, removeProject, removeProjectAndFolder } from './projects.mjs';
import { cancelForTarget } from './scheduler.mjs';
import { projectKey } from './store.mjs';
import { LIVE } from '../shared/run-status.mjs';

export const PROJECT_HOLD_STATUSES = Object.freeze([...LIVE, 'paused']);

export function sameFolderAs(folder) {
  const dir = realOnDisk(folder);
  return (p) => typeof p === 'string' && !!p && samePath(realOnDisk(p), dir);
}

export function projectHolder(project, { liveHolder = () => null, liveIds = [] } = {}) {
  try { reconcileStaleRunning({ liveIds }); } catch {}
  const live = liveHolder(project);
  if (live) return live;
  const same = sameFolderAs(project.path);
  // Why: A folder run is filed under the stored key: without it a project can go while its run is paused.
  const keys = new Set([project.key].filter(Boolean));
  try { keys.add(projectKey(project.path)); } catch {}
  const marks = PROJECT_HOLD_STATUSES.map(() => '?').join(', ');
  const rows = getDb().prepare(`SELECT id, title, status, target, project_key, workspace_meta FROM pipelines
    WHERE archived_at IS NULL AND status IN (${marks})`).all(...PROJECT_HOLD_STATUSES);
  for (const row of rows) {
    let hit;
    if (row.target === 'workspace') {
      let meta = null;
      try { meta = JSON.parse(row.workspace_meta || 'null'); } catch {}
      const members = Array.isArray(meta?.projects) ? meta.projects : [];
      hit = members.some((m) => m && (keys.has(m.projectKey) || same(m.projectDir)));
    } else hit = keys.has(row.project_key);
    if (hit) return { id: row.id, title: row.title || null, status: row.status };
  }
  return null;
}

export async function removeProjectChecked(name, { liveHolder, liveIds, deleteFolder = false } = {}) {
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
  let cancelled = 0;
  if (row && row.path) {
    try { cancelled = cancelForTarget({ projectDir: row.path }); }
    catch (err) { console.error(`[worca] schedule cleanup failed: ${err && err.message ? err.message : err}`); }
  }
  return { row, projects, folder, cancelled };
}
