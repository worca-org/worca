import { access, open as openFile } from 'node:fs/promises';
import { NON_BROWSABLE_KIND_LIST } from '../../shared/artifact-kinds.mjs';
import { join } from 'node:path';
import { realpathSync, statSync, lstatSync, constants as fsConstants } from 'node:fs';
import { projectStorePath, workspaceStorePath } from '../store.mjs';
import { readRegularText, regularFileUnder } from '../regular-file.mjs';
import { getDb, tx } from '../db.mjs';
import { planVersionOf } from '../../shared/plan-version.mjs';
import { lookupPipelineRow, findPipelineRowById, runDirForRow } from './run-rows.mjs';

export function recordArtifact(pipelineId, kind, relPath, attr = {}) {
  if (!pipelineId || !kind || !relPath) return;
  const stepKey = attr.stepKey ?? null;
  const nodeId = attr.nodeId ?? null;
  const cycle = attr.cycle ?? null;
  const createdAt = new Date().toISOString();
  try {
    tx(() => {
      getDb().prepare(
        'INSERT INTO artifacts (pipeline_id, kind, rel_path, step_key, node_id, cycle, created_at) '
        + 'VALUES (?, ?, ?, ?, ?, ?, ?) '
        + 'ON CONFLICT(pipeline_id, kind, rel_path) DO UPDATE SET '
        + '  step_key = COALESCE(excluded.step_key, artifacts.step_key), '
        + '  node_id  = COALESCE(excluded.node_id,  artifacts.node_id), '
        + '  cycle    = COALESCE(excluded.cycle,    artifacts.cycle)',
      ).run(pipelineId, kind, relPath, stepKey, nodeId, cycle, createdAt);
    });
  // Why: A busy database must not fail a run whose file is only being listed.
  } catch {}
}

export function forgetMissingArtifacts(pipelineId, dir, present, runDir = null) {
  if (!pipelineId || !dir || !(present instanceof Set)) return [];
  const prefix = `${String(dir).replace(/[\\/]+$/, '')}/`;
  const literal = prefix.replace(/[\\%_]/g, (c) => `\\${c}`);
  try {
    return tx(() => {
      const rows = getDb().prepare(
        "SELECT kind, rel_path FROM artifacts WHERE pipeline_id = ? AND rel_path LIKE ? ESCAPE '\\'",
      ).all(pipelineId, `${literal}%`);
      const del = getDb().prepare('DELETE FROM artifacts WHERE pipeline_id = ? AND kind = ? AND rel_path = ?');
      const existsAsFile = (abs) => { try { return statSync(abs).isFile(); } catch { return false; } };
      let storeRoot = null;
      const atStoreRoot = (rel) => {
        if (storeRoot === null) {
          const row = findPipelineRowById(pipelineId);
          const isWs = row && (row.target === 'workspace' || !!row.workspace_key);
          storeRoot = row ? (isWs ? workspaceStorePath(row.workspace_key) : projectStorePath(row.project_key)) : '';
        }
        if (!storeRoot) return false;
        return existsAsFile(join(storeRoot, rel));
      };
      const removed = [];
      for (const r of rows) {
        const name = r.rel_path.slice(prefix.length);
        if (!name || name.includes('/') || present.has(name)) continue;
        if (atStoreRoot(r.rel_path)) continue;
        if (runDir && existsAsFile(join(runDir, r.rel_path))) continue;
        del.run(pipelineId, r.kind, r.rel_path);
        removed.push(r.rel_path);
      }
      return removed;
    });
  // Why: Do not let this throw: a locked database would fail the whole run over a list entry.
  } catch { return []; }
}

export function forgetOtherKinds(pipelineId, relPath, keepKind) {
  if (!pipelineId || !relPath || !keepKind) return [];
  try {
    return tx(() => {
      const rows = getDb().prepare(
        'SELECT kind FROM artifacts WHERE pipeline_id = ? AND rel_path = ? AND kind != ?',
      ).all(pipelineId, relPath, keepKind);
      const del = getDb().prepare('DELETE FROM artifacts WHERE pipeline_id = ? AND kind = ? AND rel_path = ?');
      for (const r of rows) del.run(pipelineId, r.kind, relPath);
      return rows.map((r) => r.kind);
    });
  } catch { return []; }
}

export function indexedNamesUnder(pipelineId, dir) {
  const out = new Map();
  if (!pipelineId || !dir) return out;
  const prefix = `${String(dir).replace(/[\\/]+$/, '')}/`;
  const literal = prefix.replace(/[\\%_]/g, (c) => `\\${c}`);
  try {
    const rows = getDb().prepare(
      "SELECT kind, rel_path FROM artifacts WHERE pipeline_id = ? AND rel_path LIKE ? ESCAPE '\\'",
    ).all(pipelineId, `${literal}%`);
    for (const r of rows) {
      const name = r.rel_path.slice(prefix.length);
      if (!name || name.includes('/')) continue;
      if (!out.has(name)) out.set(name, new Set());
      out.get(name).add(r.kind);
    }
  } catch {}
  return out;
}

export async function listArtifacts(pipelineId) {
  return getDb().prepare('SELECT kind, rel_path FROM artifacts WHERE pipeline_id = ?')
    .all(pipelineId).map((r) => ({ kind: r.kind, relPath: r.rel_path }));
}

export async function listRunArtifacts(pipelineId, filter = {}) {
  const row = findPipelineRowById(pipelineId);
  if (!row) return [];
  const clauses = ['pipeline_id = ?'];
  const args = [row.id];
  if (filter.stepKey) { clauses.push('step_key = ?'); args.push(filter.stepKey); }
  if (filter.kind) { clauses.push('kind = ?'); args.push(filter.kind); }
  if (filter.browsableOnly) {
    clauses.push(`kind NOT IN (${NON_BROWSABLE_KIND_LIST.map(() => '?').join(', ')})`);
    args.push(...NON_BROWSABLE_KIND_LIST);
  }
  const hasLimit = Number.isSafeInteger(filter.limit) && filter.limit > 0;
  const hasOffset = Number.isSafeInteger(filter.offset) && filter.offset > 0;
  const limitSql = hasLimit ? ' LIMIT ?' : (hasOffset ? ' LIMIT -1' : '');
  const raw = getDb().prepare(
    `SELECT kind, rel_path, step_key, node_id, cycle, created_at FROM artifacts
     WHERE ${clauses.join(' AND ')}
     ORDER BY (created_at IS NULL) DESC, created_at ASC, rel_path ASC${limitSql}${hasOffset ? ' OFFSET ?' : ''}`,
  ).all(...args, ...(hasLimit ? [filter.limit] : []), ...(hasOffset ? [filter.offset] : []));
  const isWs = row.target === 'workspace' || !!row.workspace_key;
  const storeRoot = isWs ? workspaceStorePath(row.workspace_key) : projectStorePath(row.project_key);
  const runDir = await runDirForRow(row);
  const sizeOf = (rel) => {
    for (const base of [runDir, storeRoot]) {
      const st = regularFileUnder(base, rel);
      if (st) return st.size;
    }
    return 0;
  };
  return raw.map((r) => ({
    kind: r.kind,
    stepKey: r.step_key ?? null,
    nodeId: r.node_id ?? null,
    cycle: r.cycle ?? null,
    relPath: r.rel_path,
    bytes: sizeOf(r.rel_path),
    createdAt: r.created_at ?? null,
  }));
}

export async function newestPlanPath(pipelineId, storeRoot) {
  if (!pipelineId || !storeRoot) return null;
  const plans = (await listRunArtifacts(pipelineId, { kind: 'plan' }))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')) || planVersionOf(b.relPath) - planVersionOf(a.relPath));
  for (const a of plans) {
    const f = join(storeRoot, a.relPath);
    try { if (lstatSync(f).isFile()) return f; } catch {}
  }
  return null;
}

export async function resolveIndexedArtifactForRow(row, rel) {
  const f = await resolveIndexedArtifactFileForRow(row, rel);
  if (!f) return null;
  const fh = await openArtifactUnder(f.base, f.rel);
  if (!fh) return null;
  try {
    return { rel: f.rel, text: await fh.readFile('utf8') };
  } catch {
    return null;
  } finally {
    await fh.close().catch(() => {});
  }
}

export async function resolveIndexedArtifactFileForRow(row, rel) {
  const norm = (p) => String(p || '').replace(/\\/g, '/');
  const want = norm(rel);
  if (!row || !want) return null;
  const arts = (await listArtifacts(row.id))
    .filter((a) => a && typeof a.relPath === 'string' && a.relPath && !a.relPath.split('/').includes('..'));
  const hit = arts.find((a) => a.relPath === String(rel)) || arts.find((a) => a.relPath === want)
    || arts.filter((a) => want.endsWith(`/${a.relPath}`))
      .sort((x, y) => y.relPath.length - x.relPath.length)[0];
  if (!hit) return null;
  const isWs = row.target === 'workspace' || !!row.workspace_key;
  const storeRoot = isWs ? workspaceStorePath(row.workspace_key) : projectStorePath(row.project_key);
  const runDir = await runDirForRow(row);
  for (const base of [runDir, storeRoot]) {
    const file = join(base, hit.relPath);
    try {
      if (!regularFileUnder(base, hit.relPath)) continue;
      await access(file, fsConstants.R_OK);
      return { rel: hit.relPath, file, base };
    } catch {}
  }
  return null;
}

export async function openArtifactUnder(base, rel) {
  let fh;
  try { fh = await openFile(join(base, rel), fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0) | (fsConstants.O_NOFOLLOW ?? 0)); }
  catch { return null; }
  try {
    const checked = regularFileUnder(base, rel);
    const st = await fh.stat();
    // Why: An agent can plant a pipe, or swap a file or folder for a link after a check by path: so
    // open without waiting, then compare the open file with the checked one.
    if (checked && st.isFile() && st.dev === checked.dev && st.ino === checked.ino) return fh;
  } catch {}
  await fh.close().catch(() => {});
  return null;
}

export async function readRunArtifactText(key, id, relPath) {
  const row = lookupPipelineRow(key, id);
  if (!row) return null;
  const dir = await runDirForRow(row);
  try { return await readRegularText(join(dir, relPath), { root: realpathSync.native(dir) }); } catch { return null; }
}
