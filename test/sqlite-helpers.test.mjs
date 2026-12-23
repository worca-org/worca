// src/core/sqlite.mjs: how the database is opened, and what a schema step may ask an open one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { databaseSyncCtor, hasSqliteTable, mainDbFile, tableCols, usableBackup } from '../src/core/sqlite.mjs';
import { importClosure } from '../tools/import-graph.mjs';
import { tmpDir } from './helpers/tmp.mjs';

test('loading db.mjs does not load node:sqlite: its one-time warning waits until the entry point can filter it', () => {
  const { modules, bare } = importClosure('src/core/db.mjs');
  assert.ok(modules.includes('src/core/sqlite.mjs'), 'the closure was walked');
  assert.equal(bare.includes('node:sqlite'), false);
});

test('a backup counts only when it opens and was stamped before the step that takes it', () => {
  const dir = tmpDir('worca-cc-sqlite-');
  const at = (version) => {
    const file = join(dir, `v${version}.bak`);
    const db = new (databaseSyncCtor())(file);
    db.exec(`CREATE TABLE t (id TEXT); PRAGMA user_version = ${version}`);
    db.close();
    return file;
  };
  const text = join(dir, 'half.bak');
  writeFileSync(text, 'SQLite format 3, cut short');
  const empty = join(dir, 'empty.bak');
  writeFileSync(empty, '');
  assert.deepEqual([join(dir, 'none.bak'), empty, text, at(0)].map((f) => usableBackup(f)), [false, false, false, false]);
  assert.deepEqual([usableBackup(at(23)), usableBackup(at(24)), usableBackup(at(115), 116), usableBackup(at(116), 116)], [true, false, true, false]);
});

test('the file, the tables and the columns of an open database', () => {
  const file = join(tmpDir('worca-cc-sqlite-'), 'one.db');
  const db = new (databaseSyncCtor())(file);
  const memory = new (databaseSyncCtor())(':memory:');
  try {
    db.exec('CREATE TABLE pipelines (id TEXT, status TEXT); CREATE INDEX by_status ON pipelines (status)');
    assert.ok(mainDbFile(db).endsWith('/one.db') || mainDbFile(db).endsWith('\\one.db'), mainDbFile(db));
    assert.equal(mainDbFile(memory), '');
    assert.deepEqual(['pipelines', 'by_status', 'schedules'].map((name) => hasSqliteTable(db, name)), [true, false, false]);
    assert.deepEqual([...tableCols(db, 'pipelines')], ['id', 'status']);
    assert.deepEqual([...tableCols(db, 'schedules')], []);
  } finally { db.close(); memory.close(); }
});
