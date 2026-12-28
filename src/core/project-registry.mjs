import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { realOnDisk, spelledAlike } from './fs-scope.mjs';
import { getDb, prepare } from './db.mjs';
import { projectKey, isNoProjectKey } from './store.mjs';
import { normalizeVcs } from './project-kind.mjs';
import { capabilitiesOf } from './graph/builtin-workflows.mjs';

export function isDir(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export function readRows() {
  getDb();
  return prepare(
    'SELECT key, name, path, vcs FROM projects ORDER BY created_at, name'
  ).all();
}

export async function listProjects() {
  return readRows().map((e) => ({ key: e.key, name: e.name, path: e.path, exists: isDir(e.path), vcs: normalizeVcs(e.vcs) }));
}

export function runOnboarded(row) {
  if (!row || isNoProjectKey(row.project_key)) return true;
  getDb();
  if (row.target === 'workspace' && row.workspace_key) {
    let members = null;
    try { members = JSON.parse(row.workspace_meta || 'null')?.projects; } catch {}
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
