import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../../src/core/db.mjs';

export const cols = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);

export const version = (db) => db.prepare('PRAGMA user_version').get().user_version;

export function shape(db) {
  const names = (type) => db.prepare(`SELECT name FROM sqlite_master WHERE type='${type}' AND name NOT LIKE 'sqlite_%' ORDER BY name`)
    .all().map((r) => r.name);
  const out = {};
  for (const table of names('table')) out[table] = cols(db, table).sort();
  out['#indexes'] = names('index');
  return out;
}

export const FRESH = (() => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  const fresh = shape(db);
  db.close();
  return fresh;
})();
