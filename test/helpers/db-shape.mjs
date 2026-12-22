// test/helpers/db-shape.mjs — what a database holds (its tables, their columns, its indexes), and what a fresh one holds.
// A migration test compares an upgraded database with FRESH instead of a written-out column list, so a later column
// needs no edit in the older tests.
import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../../src/core/db.mjs';

/** The table's column names in table order; [] when there is no such table. */
export const cols = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);

export const version = (db) => db.prepare('PRAGMA user_version').get().user_version;

/** Every table with its columns (sorted: a repaired column is appended, not in DDL order) and every index name. */
export function shape(db) {
  const names = (type) => db.prepare(`SELECT name FROM sqlite_master WHERE type='${type}' AND name NOT LIKE 'sqlite_%' ORDER BY name`)
    .all().map((r) => r.name);
  const out = {};
  for (const table of names('table')) out[table] = cols(db, table).sort();
  out['#indexes'] = names('index');
  return out;
}

/** The shape of a database made new by the current code. */
export const FRESH = (() => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  const fresh = shape(db);
  db.close();
  return fresh;
})();
