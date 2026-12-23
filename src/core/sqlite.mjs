// src/core/sqlite.mjs
// Opening node:sqlite, and the small questions a schema step asks an open database: its file, a usable backup, a table,
// its columns. db.mjs and the one-off steps in migrations/ share them; this file knows nothing of either.
//
// node:sqlite is loaded LAZILY (synchronous createRequire, like preflight-node.mjs)
// inside databaseSyncCtor() rather than via a top-level `import`. A top-level import
// is linked when the whole static ESM graph links — BEFORE any entry-point statement
// runs — so node:sqlite's one-time ExperimentalWarning would fire before the entry
// points (src/cli/worca-cc.mjs, ui/server.mjs) install their `process.on('warning')`
// filter, leaking the warning on flagless direct-bin runs. Deferring the load to the
// first getDb() (which only happens at runtime, after the filter is installed) lets
// the filter suppress it. createRequire keeps the load SYNCHRONOUS — `await import`
// would make getDb() async and break the synchronous data layer.

import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';

const _require = createRequire(import.meta.url);
let _DatabaseSync; // cached node:sqlite DatabaseSync ctor (lazy-loaded once)

/**
 * Lazily and SYNCHRONOUSLY resolve the node:sqlite DatabaseSync constructor. The
 * load is deferred out of module-link time (see header) so the entry points can
 * install their ExperimentalWarning filter first; node:sqlite is a builtin so
 * createRequire resolves it synchronously even from this ESM module.
 * @returns {typeof import('node:sqlite').DatabaseSync}
 */
export function databaseSyncCtor() {
  if (!_DatabaseSync) ({ DatabaseSync: _DatabaseSync } = _require('node:sqlite'));
  return _DatabaseSync;
}

/** Absolute path of the OPEN handle's main database file ('' for :memory:). */
export function mainDbFile(db) {
  try {
    const row = db.prepare('PRAGMA database_list').all().find((r) => r.name === 'main');
    return row && typeof row.file === 'string' ? row.file : '';
  } catch { return ''; }
}

/** A .pre-v24.bak (or, with `below` 116, a .pre-v116.bak) we would actually restore from: opens as SQLite and is
 *  stamped BEFORE the break (a partial file fails to open, a 0-byte file reads 0).
 *  It opens through databaseSyncCtor(): node:sqlite is deliberately NOT imported at
 *  module-link time (see the file header). */
export function usableBackup(bak, below = 24) {
  if (!existsSync(bak)) return false;
  let probe = null;
  try {
    probe = new (databaseSyncCtor())(bak, { readOnly: true });
    const v = probe.prepare('PRAGMA user_version').get().user_version;
    return v > 0 && v < below;
  } catch { return false; }
  finally { try { if (probe) probe.close(); } catch { /* ignore */ } }
}

/** Does this handle carry a table with that name? (Hand-seeded ladder fixtures build a
 *  two-column `pipelines` and nothing else, so every V24 pass probes first.) */
export function hasSqliteTable(db, name) {
  return !!db.prepare("SELECT 1 AS n FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

/** The columns of a table, or an empty set when it is not there. */
export function tableCols(db, table) {
  try { return hasSqliteTable(db, table) ? new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name)) : new Set(); }
  catch { return new Set(); }
}
