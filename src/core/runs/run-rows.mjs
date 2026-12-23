// src/core/runs/run-rows.mjs — the base of the run store: a run's pipelines row and folder by id or store key, the
// store_meta rows, the JSON columns, and softWrite, for a record write that may be lost but never fails its run.

import { readdir } from 'node:fs/promises';
import { join, basename, resolve } from 'node:path';
import { projectStorePath, workspaceStorePath, isNoProjectKey, noProjectWorkDir, testCopyDirFor, PROJECT_KEY_RE } from '../store.mjs';
import { readRegularText } from '../regular-file.mjs';
import { getDb, tx } from '../db.mjs';
import { errText, firstLine } from '../../shared/error-text.mjs';
import { parseJsonOr } from '../json-file.mjs';

// JSON columns are TEXT; (de)serialize at THIS boundary only. Reads are fail-safe:
// a null/empty/corrupt column yields the fallback, never a throw.

/** Parse a TEXT JSON column to an object/array, or `fallback` on null/empty/bad. */
export function j(text, fallback = null) {
  if (text == null || text === '') return fallback;
  try { return JSON.parse(text); } catch { return fallback; }
}
/** Stringify a value for a TEXT JSON column, or null when the value is null/undefined. */
export function s(value) {
  return value == null ? null : JSON.stringify(value);
}

// Labels already warned about in this process. A record write (History, the PR description, the run report)
// must never fail the run it records, so softWrite keeps the catch, but a lost row must leave a trace: one
// console line per label until a restart, so a broken table cannot flood the log on every write.
const _softWriteWarned = new Set();

/**
 * Run one synchronous record write and return its result. On a throw it returns undefined and warns once per
 * label; a busy or locked database is the WAL contention every writer meets now and then, so it is neither
 * warned nor counted. Its own catch never throws.
 * @param {string} label  what was being written, e.g. 'review'
 * @param {string} pipelineId
 * @param {() => any} fn
 */
export function softWrite(label, pipelineId, fn) {
  try {
    return fn();
  } catch (err) {
    try {
      if (/locked|busy/i.test(errText(err)) || _softWriteWarned.has(label)) return undefined;
      _softWriteWarned.add(label);
      console.warn(`[artifacts] ${label} write dropped (${pipelineId}): ${firstLine(err, 200)}`);
    } catch { /* the warning itself failed: the write is still dropped, never thrown */ }
    return undefined;
  }
}

/** Forget which labels already warned, so a test sees the first warning again. */
export function _resetSoftWriteWarnsForTests() { _softWriteWarned.clear(); }

/** The 8-hex pipeline id embedded as the final "-<id>" segment of a run dir name. */
const DIR_ID_RE = /-([0-9a-f]{8})$/i;

/**
 * The folder a single-project pipelines row worked in: a run without a project, its own work folder; a workflow-test try
 * (is_test), Worca's copy of the project (3a, final review round 2: never the person's folder); else the project's
 * registered path (store meta). null when unknown. Workspace rows keep their members' own dirs (workspace_meta).
 */
export function projectDirOfRow(row) {
  if (!row) return null;
  if (isNoProjectKey(row.project_key)) return noProjectWorkDir(row.id);
  if (row.is_test) return PROJECT_KEY_RE.test(String(row.project_key ?? '')) ? testCopyDirFor(row.project_key) : null;
  return readStoreMeta(row.project_key)?.path ?? null;
}

/**
 * Read a store_meta row's JSON payload by key, or null when absent. Replaces the
 * per-project / per-workspace meta.json file read. Fail-safe: a corrupt/empty
 * payload reads as null rather than throwing.
 * @param {string} key
 * @returns {object|null}
 */
export function readStoreMeta(key) {
  const row = getDb().prepare('SELECT data FROM store_meta WHERE key = ?').get(key);
  return row ? j(row.data, null) : null;
}

/**
 * Upsert a store_meta row. `kind` is 'project' | 'workspace'; `data` is the full
 * meta object (stored as a JSON string). Replaces writing meta.json.
 * @param {string} key
 * @param {'project'|'workspace'} kind
 * @param {object} data
 */
export function writeStoreMeta(key, kind, data) {
  tx(() => {
    getDb().prepare(`
      INSERT INTO store_meta (key, kind, data) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET kind = excluded.kind, data = excluded.data
    `).run(key, kind, JSON.stringify(data ?? {}));
  });
}

/**
 * Delete a store_meta row (used by workspace delete in Phase 2). No-op when absent.
 * @param {string} key
 */
export function deleteStoreMeta(key) {
  tx(() => { getDb().prepare('DELETE FROM store_meta WHERE key = ?').run(key); });
}

/** Resolve the 8-hex pipeline id for a run dir: cache hit, else parse the basename. */
export function resolvePipelineId(pipelineDir) {
  if (!pipelineDir) return null;
  const hit = _dirIdCache.get(resolve(pipelineDir));
  if (hit) return hit;
  const m = DIR_ID_RE.exec(basename(pipelineDir));
  return m ? m[1].toLowerCase() : null;
}

/** Absolute pipelineDir -> 8-hex id cache; the appendAudit (Task 3.4) fast path. */
const _dirIdCache = new Map();
/** Seed the dir->id cache (called by writeState and, later, createPipeline). */
export function rememberDir(dir, id) { if (dir && id) _dirIdCache.set(resolve(dir), id); }

/**
 * Map every run dir under `pipelinesDir` to its 8-hex id (parsed from the
 * basename). One readdir; used to attach the real on-disk `dir` to a DB-sourced
 * history row and to locate a run for detail/delete. Returns an empty Map when the
 * dir is absent. This is O(#runs in that key), not a git scan, and runs ONCE per
 * store key — not once per pipeline.
 * @param {string} pipelinesDir
 * @returns {Promise<Map<string,string>>} id (lowercase 8-hex) -> absolute run dir
 */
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

/**
 * Find a pipelines row by store key + (short id OR run-dir basename). Maps a store
 * key back to the WHERE column: "workspaces/<wk>" -> workspace_key=<wk>; otherwise
 * project_key=<key>. Tries a direct id hit first, then falls back to extracting the
 * trailing 8-hex from a run-dir basename like "<DD-MM-YY>-<slug>-<id>".
 * @param {string} key
 * @param {string} id
 * @returns {object|null}
 */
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

/**
 * Ask Worca (ask-worca-design.md §6.4 get_run): one pipelines row by short id
 * across EVERY store key, archived included. `pipelines.id` is the PRIMARY KEY, so
 * there is at most one row; the dir-name form (`…-<8hex>`) is accepted like
 * lookupPipelineRow does.
 * @param {string} id
 * @returns {object|null}
 */
export function findPipelineRowById(id) {
  const raw = String(id ?? '').trim();
  if (!raw) return null;
  let row = getDb().prepare('SELECT * FROM pipelines WHERE id = ?').get(raw.toLowerCase());
  if (row) return row;
  const m = DIR_ID_RE.exec(raw);
  if (m) row = getDb().prepare('SELECT * FROM pipelines WHERE id = ?').get(m[1].toLowerCase());
  return row || null;
}

/** Workflow tests (D21/D22): whether a pipeline is a test try, hidden from the Runs lists, Statistics and team metrics. */
export function isTestPipeline(id) {
  if (typeof id !== 'string' || !id) return false;
  const row = getDb().prepare('SELECT is_test FROM pipelines WHERE id = ?').get(id.toLowerCase());
  return !!(row && row.is_test);
}

/** Local helper: read + JSON-parse a file of the run folder, null on any failure and for a link (an agent can write there). */
export async function readJsonFile(p) {
  try { return parseJsonOr(await readRegularText(p), null); } catch { return null; }
}

/**
 * Resolve a pipeline row's absolute on-disk run dir (mirrors readRunLogText).
 * Workspace rows (target==='workspace') live under the workspace store namespace,
 * keyed by workspace_key; project rows live under their project store namespace.
 * @returns {Promise<string>}
 */
export async function runDirForRow(row) {
  const isWs = row.target === 'workspace' || !!row.workspace_key;
  const storeRoot = isWs
    ? workspaceStorePath(row.workspace_key)
    : projectStorePath(row.project_key);
  const pipelinesDir = join(storeRoot, 'pipelines');
  const dirById = await runDirIndex(pipelinesDir);
  const indexed = dirById.get(row.id);
  if (indexed) return indexed;
  // Production ids are 8-hex and always covered by runDirIndex; this fallback
  // serves older/manual rows via the SAME matcher archive uses (findRunDir),
  // adopting its case-insensitive suffix-first precedence deliberately (F11).
  const hit = await findRunDir(pipelinesDir, row.id);
  if (hit) return hit;
  return join(pipelinesDir, row.id);
}

/** Find the on-disk run dir for an id under pipelinesDir (basename ends in -<id>).
 *  Case-insensitive suffix pass first, exact-basename pass second — the archive
 *  resolver's historical behavior. */
export async function findRunDir(pipelinesDir, id) {
  let entries;
  try { entries = await readdir(pipelinesDir, { withFileTypes: true }); } catch { return null; }
  const esc = String(id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const e of entries) if (e.isDirectory() && new RegExp(`-${esc}$`, 'i').test(e.name)) return join(pipelinesDir, e.name);
  for (const e of entries) if (e.isDirectory() && e.name === id) return join(pipelinesDir, e.name);
  return null;
}
