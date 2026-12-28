import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { tmpDir } from './tmp.mjs';
import { dbPath, getDb, _resetForTests } from '../../src/core/db.mjs';
import { worcaHome } from '../../src/core/projects.mjs';

const SCHEMAS = new URL('../fixtures/released-schemas/', import.meta.url);
export const RELEASES = readdirSync(SCHEMAS).map((f) => f.replace('.sql', '')).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));

export function emptyHome() {
  _resetForTests();
  process.env.WORCA_HOME = tmpDir('worca-released-');
  mkdirSync(worcaHome(), { recursive: true });
}

export function releasedDatabase(version, fill) {
  emptyHome();
  const db = new DatabaseSync(dbPath());
  try {
    db.exec(`BEGIN; ${readFileSync(new URL(`${version}.sql`, SCHEMAS), 'utf8')}`);
    fill(db);
    db.exec('COMMIT');
    return content(db);
  } finally { db.close(); }
}

export const reopen = () => { _resetForTests(); return getDb(); };
export const all = (db, sql) => db.prepare(sql).all().map((r) => ({ ...r }));
export const columns = (db, table) => all(db, `PRAGMA table_info(${table})`);
export const tables = (db) => all(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map((r) => r.name);
export const content = (db) => Object.fromEntries(tables(db).map((t) => [t, all(db, `SELECT rowid AS "row", * FROM ${t} ORDER BY rowid`)]));

const PUT = { pipelines: { target: 'project', status: 'done', is_test: null, deleted_at: null }, shape_feature_notes: { kind: 'plan' } };
function value(db, table, col, i) {
  const fk = all(db, `PRAGMA foreign_key_list(${table})`).find((k) => k.from === col.name);
  if (fk) return value(db, fk.table, columns(db, fk.table).find((c) => c.name === fk.to), i);
  if (col.name in (PUT[table] ?? {})) return PUT[table][col.name];
  if (table === 'pipelines' && col.name === 'archived_at' && i === 1) return null;
  if (col.type === 'INTEGER') return i;
  if (col.type === 'REAL') return i + 0.25;
  if (/_json$/.test(col.name) || /^'[[{]/.test(col.dflt_value ?? '')) return col.dflt_value?.startsWith("'[") ? `["${i}"]` : `{"kept":"${i}"}`;
  return `${table}-${col.name}-${i}`;
}

export function putRows(db, table, rows) {
  rows.forEach((row, n) => {
    const cols = columns(db, table).filter((c) => c.name in row || c.pk || (c.notnull && c.dflt_value === null));
    db.prepare(`INSERT INTO ${table} (${cols.map((c) => c.name).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((c) => {
      const v = c.name in row ? row[c.name] : value(db, table, c, n + 1);
      return v && typeof v === 'object' ? JSON.stringify(v) : v;
    }));
  });
}
export function twoRowsInEveryTable(db) {
  for (const t of tables(db)) putRows(db, t, [1, 2].map((i) => Object.fromEntries(columns(db, t).map((c) => [c.name, value(db, t, c, i)]))));
}

export function changes(before, db) {
  const out = [];
  for (const [table, rows] of Object.entries(content(db))) {
    const cols = columns(db, table);
    const keys = cols.filter((c) => c.pk).map((c) => c.name);
    const defaults = Object.fromEntries(cols.map((c) => [c.name, c.dflt_value]));
    const old = new Map((before[table] ?? []).map((r) => [r.row, r]));
    for (const row of rows) {
      const was = old.get(row.row);
      old.delete(row.row);
      const name = `${table} ${keys.map((k) => row[k]).join(' ')}`;
      if (!was) { out.push(`new ${[name, row.pr_url, row.data].filter(Boolean).join(' ')}`); continue; }
      for (const [col, v] of Object.entries(row)) {
        if (col in was && v !== was[col]) out.push(`${name} ${col}: ${v}`);
        if (!(col in was) && v !== null && String(v) !== defaults[col]?.replace(/^'|'$/g, '')) out.push(`new ${name} ${col}: ${v}`);
      }
      out.push(...Object.keys(was).filter((col) => !(col in row)).map((col) => `lost ${name} ${col}`));
    }
    out.push(...[...old.keys()].map((row) => `lost ${table} ${row}`));
  }
  return [...out, ...Object.keys(before).filter((t) => !tables(db).includes(t)).map((t) => `lost ${t}`)].sort();
}
