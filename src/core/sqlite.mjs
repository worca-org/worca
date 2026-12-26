import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';

const _require = createRequire(import.meta.url);
let _DatabaseSync;

export function databaseSyncCtor() {
  if (!_DatabaseSync) ({ DatabaseSync: _DatabaseSync } = _require('node:sqlite'));
  return _DatabaseSync;
}

export function mainDbFile(db) {
  try {
    const row = db.prepare('PRAGMA database_list').all().find((r) => r.name === 'main');
    return row && typeof row.file === 'string' ? row.file : '';
  } catch { return ''; }
}

export function usableBackup(bak, below = 24) {
  if (!existsSync(bak)) return false;
  let probe = null;
  try {
    probe = new (databaseSyncCtor())(bak, { readOnly: true });
    const v = probe.prepare('PRAGMA user_version').get().user_version;
    return v > 0 && v < below;
  } catch { return false; }
  finally { try { if (probe) probe.close(); } catch {} }
}

export function hasSqliteTable(db, name) {
  return !!db.prepare("SELECT 1 AS n FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

export function tableCols(db, table) {
  try { return hasSqliteTable(db, table) ? new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name)) : new Set(); }
  catch { return new Set(); }
}
