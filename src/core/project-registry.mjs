// src/core/project-registry.mjs — the reads of the saved project list: its rows, and whether a run's project is still on it.
// It stands below projects.mjs, which registers and removes projects, so the run store can read the list.

import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { realOnDisk, spelledAlike } from './fs-scope.mjs';
import { getDb, prepare } from './db.mjs';
import { projectKey, isNoProjectKey } from './store.mjs';
import { normalizeVcs } from './project-kind.mjs';
import { capabilitiesOf } from './graph/builtin-workflows.mjs';

/** True when the path exists and is a directory. */
export function isDir(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Read the raw registry rows from the DB, ordered by creation then name for a
 * stable list. Never throws (a fresh DB simply has no rows). The DB call is
 * synchronous (node:sqlite); we return the plain array.
 * @returns {Array<{key:string, name:string, path:string, vcs:string|null}>}
 */
export function readRows() {
  getDb(); // ensure the singleton is open + migrated before preparing
  return prepare(
    'SELECT key, name, path, vcs FROM projects ORDER BY created_at, name'
  ).all();
}

/**
 * List saved projects, each annotated with a runtime `exists` flag (true when the
 * path is an existing directory). The flag is computed, never persisted. `key` is
 * the registry key (store.mjs#projectKey at registration) — the id the Ask Worca
 * catalog and propose_run use, so callers never re-derive it from the path.
 * `vcs` is the stored kind ('git' | 'none'; a NULL row reads as 'git'), never re-inferred.
 * Reads from the projects table; never throws.
 * @returns {Promise<Array<{key:string, name:string, path:string, exists:boolean, vcs:'git'|'none'}>>}
 */
export async function listProjects() {
  return readRows().map((e) => ({ key: e.key, name: e.name, path: e.path, exists: isDir(e.path), vcs: normalizeVcs(e.vcs) }));
}

/**
 * Whether a saved pipelines row still has what a resume needs onboarded here: its project (matched as the
 * server's projectDirForKey does: the stored key, else the key of a registered path), or for a workspace run the
 * workspace itself with every member it ran with still a member (a member is any repo, not necessarily a registered
 * project). A first workspace scan runs before its workspace exists (its finalize creates it), so without the
 * workspace row it only needs its member folders. A run without a project is its own work folder: always true.
 * Sync (a by-row read for the history, detail and bulk paths); never throws.
 * @param {{id?:string, project_key?:string, target?:string, workspace_key?:string|null, workspace_meta?:string|null}} row
 * @returns {boolean}
 */
export function runOnboarded(row) {
  if (!row || isNoProjectKey(row.project_key)) return true;
  getDb();
  if (row.target === 'workspace' && row.workspace_key) {
    let members = null;
    try { members = JSON.parse(row.workspace_meta || 'null')?.projects; } catch { /* unreadable: nothing to resume */ }
    const dirs = Array.isArray(members) ? members.map((m) => (m && typeof m.projectDir === 'string' ? resolve(m.projectDir) : null)) : [];
    if (!dirs.length || dirs.includes(null)) return false;
    if (!prepare('SELECT 1 FROM workspaces WHERE id = ?').get(row.workspace_key)) {
      const wf = row.id ? prepare(`SELECT json_extract(CASE WHEN json_valid(resume_point) THEN resume_point END, '$.workflowId') AS wf
        FROM pipelines WHERE id = ?`).get(row.id)?.wf : null;
      const { needsWorkspace, startsFromStoredMap } = capabilitiesOf(wf);
      return needsWorkspace && !startsFromStoredMap && dirs.every(isDir);
    }
    const inWs = prepare('SELECT project_key AS path FROM workspace_projects WHERE workspace_id = ?')
      .all(row.workspace_key).map((r) => resolve(r.path));
    return dirs.every((d) => inWs.includes(d) || inWs.some((p) => spelledAlike(p, d) && realOnDisk(p) === realOnDisk(d)));
  }
  const rows = readRows();
  if (rows.some((r) => r.key === row.project_key)) return true;
  return rows.some((r) => { try { return projectKey(r.path) === row.project_key; } catch { return false; } });
}
