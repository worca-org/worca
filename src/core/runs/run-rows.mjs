import { readdir } from 'node:fs/promises';
import { join, basename, resolve } from 'node:path';
import { projectStorePath, workspaceStorePath, isNoProjectKey, noProjectWorkDir, testCopyDirFor, PROJECT_KEY_RE } from '../store.mjs';
import { readRegularText } from '../regular-file.mjs';
import { getDb, tx } from '../db.mjs';
import { errText, firstLine } from '../../shared/error-text.mjs';
import { parseJsonOr } from '../json-file.mjs';

export function j(text, fallback = null) {
  if (text == null || text === '') return fallback;
  try { return JSON.parse(text); } catch { return fallback; }
}
export function s(value) {
  return value == null ? null : JSON.stringify(value);
}

const _softWriteWarned = new Set();

export function softWrite(label, pipelineId, fn) {
  try {
    return fn();
  } catch (err) {
    try {
      if (/locked|busy/i.test(errText(err)) || _softWriteWarned.has(label)) return undefined;
      _softWriteWarned.add(label);
      console.warn(`[artifacts] ${label} write dropped (${pipelineId}): ${firstLine(err, 200)}`);
    } catch {}
    return undefined;
  }
}

export function _resetSoftWriteWarnsForTests() { _softWriteWarned.clear(); }

const DIR_ID_RE = /-([0-9a-f]{8})$/i;

export function projectDirOfRow(row) {
  if (!row) return null;
  if (isNoProjectKey(row.project_key)) return noProjectWorkDir(row.id);
  if (row.is_test) return PROJECT_KEY_RE.test(String(row.project_key ?? '')) ? testCopyDirFor(row.project_key) : null;
  return readStoreMeta(row.project_key)?.path ?? null;
}

export function readStoreMeta(key) {
  const row = getDb().prepare('SELECT data FROM store_meta WHERE key = ?').get(key);
  return row ? j(row.data, null) : null;
}

export function writeStoreMeta(key, kind, data) {
  tx(() => {
    getDb().prepare(`
      INSERT INTO store_meta (key, kind, data) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET kind = excluded.kind, data = excluded.data
    `).run(key, kind, JSON.stringify(data ?? {}));
  });
}

export function deleteStoreMeta(key) {
  tx(() => { getDb().prepare('DELETE FROM store_meta WHERE key = ?').run(key); });
}

export function resolvePipelineId(pipelineDir) {
  if (!pipelineDir) return null;
  const hit = _dirIdCache.get(resolve(pipelineDir));
  if (hit) return hit;
  const m = DIR_ID_RE.exec(basename(pipelineDir));
  return m ? m[1].toLowerCase() : null;
}

const _dirIdCache = new Map();
export function rememberDir(dir, id) { if (dir && id) _dirIdCache.set(resolve(dir), id); }

export async function runDirIndex(pipelinesDir) {
  const map = new Map();
  let entries;
  try { entries = await readdir(pipelinesDir, { withFileTypes: true }); } catch { return map; }
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const m = DIR_ID_RE.exec(ent.name);
    if (m) map.set(m[1].toLowerCase(), join(pipelinesDir, ent.name));
  }
  return map;
}

export function lookupPipelineRow(key, id) {
  const isWs = typeof key === 'string' && key.startsWith('workspaces/');
  const col = isWs ? 'workspace_key' : 'project_key';
  const val = isWs ? key.slice('workspaces/'.length) : key;
  let row = getDb().prepare(`SELECT * FROM pipelines WHERE ${col} = ? AND id = ?`).get(val, id);
  if (row) return row;
  const m = DIR_ID_RE.exec(String(id));
  if (m) row = getDb().prepare(`SELECT * FROM pipelines WHERE ${col} = ? AND id = ?`).get(val, m[1].toLowerCase());
  return row || null;
}

export function findPipelineRowById(id) {
  const raw = String(id ?? '').trim();
  if (!raw) return null;
  let row = getDb().prepare('SELECT * FROM pipelines WHERE id = ?').get(raw.toLowerCase());
  if (row) return row;
  const m = DIR_ID_RE.exec(raw);
  if (m) row = getDb().prepare('SELECT * FROM pipelines WHERE id = ?').get(m[1].toLowerCase());
  return row || null;
}

export function isTestPipeline(id) {
  if (typeof id !== 'string' || !id) return false;
  const row = getDb().prepare('SELECT is_test FROM pipelines WHERE id = ?').get(id.toLowerCase());
  return !!(row && row.is_test);
}

export async function readJsonFile(p) {
  try { return parseJsonOr(await readRegularText(p), null); } catch { return null; }
}

export async function runDirForRow(row) {
  const isWs = row.target === 'workspace' || !!row.workspace_key;
  const storeRoot = isWs
    ? workspaceStorePath(row.workspace_key)
    : projectStorePath(row.project_key);
  const pipelinesDir = join(storeRoot, 'pipelines');
  const dirById = await runDirIndex(pipelinesDir);
  const indexed = dirById.get(row.id);
  if (indexed) return indexed;
  const hit = await findRunDir(pipelinesDir, row.id);
  if (hit) return hit;
  return join(pipelinesDir, row.id);
}

export async function findRunDir(pipelinesDir, id) {
  let entries;
  try { entries = await readdir(pipelinesDir, { withFileTypes: true }); } catch { return null; }
  const esc = String(id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const e of entries) if (e.isDirectory() && new RegExp(`-${esc}$`, 'i').test(e.name)) return join(pipelinesDir, e.name);
  for (const e of entries) if (e.isDirectory() && e.name === id) return join(pipelinesDir, e.name);
  return null;
}
