// test/db-migrate-v109.test.mjs — v109: pipeline_events.meta, the record of who, when and what kind of a Shaper
// feature's log entry. One nullable column through INCREMENTAL_COLUMNS, next to `actor`; no row is rewritten.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate, SCHEMA_VERSION } from '../src/core/db.mjs';

const info = (db) => db.prepare('PRAGMA table_info(pipeline_events)').all();
const cols = (db) => info(db).map((c) => c.name);
const version = (db) => db.prepare('PRAGMA user_version').get().user_version;
const metaColumn = (db) => info(db).find((c) => c.name === 'meta');

function seedEvents(db) {
  db.prepare(`INSERT INTO pipelines (id, project_key, target, status) VALUES ('p-old', 'proj-1', 'project', 'done')`).run();
  const ins = db.prepare('INSERT INTO pipeline_events (pipeline_id, ts, text, actor) VALUES (?, ?, ?, ?)');
  ins.run('p-old', '2026-11-20T10:00:00.000Z', 'Plan approval **approve** by ann.', 'ann');
  ins.run('p-old', '2026-11-20T10:01:00.000Z', 'Gate **another**.', null);
  ins.run('p-old', '2026-11-20T10:02:00.000Z', 'Paused.', null);
}
const events = (db) => db.prepare('SELECT id, pipeline_id, ts, text, actor FROM pipeline_events ORDER BY id').all().map((r) => ({ ...r }));

test('a fresh DB: pipeline_events.meta is a nullable TEXT column, and the schema version is 109 or later', () => {
  const db = new DatabaseSync(':memory:'); migrate(db);
  const meta = metaColumn(db);
  assert.ok(meta, 'pipeline_events.meta exists');
  assert.equal(meta.type, 'TEXT');
  assert.equal(meta.notnull, 0);
  assert.ok(SCHEMA_VERSION >= 109);
  assert.equal(version(db), SCHEMA_VERSION);
});

test('a v108 DB: every event row keeps its values, meta reads NULL, and the new version is stamped', () => {
  const db = new DatabaseSync(':memory:'); migrate(db);
  if (metaColumn(db)) db.exec('ALTER TABLE pipeline_events DROP COLUMN meta');
  db.exec('PRAGMA user_version = 108');
  seedEvents(db);
  const before = { rows: events(db), cols: cols(db) };
  migrate(db);
  assert.deepEqual(cols(db), [...before.cols, 'meta'], 'the column is only added, at the end');
  assert.ok(SCHEMA_VERSION >= 109);
  assert.equal(version(db), SCHEMA_VERSION);
  assert.deepEqual(events(db), before.rows);
  assert.deepEqual(db.prepare('SELECT meta FROM pipeline_events ORDER BY id').all().map((r) => r.meta), [null, null, null]);
});

test('stamped current without the column: healed on open, the stamp untouched', () => {
  const db = new DatabaseSync(':memory:'); migrate(db);
  assert.ok(metaColumn(db), 'the fresh DB has the column');
  db.exec('ALTER TABLE pipeline_events DROP COLUMN meta');
  seedEvents(db);
  migrate(db);
  assert.ok(metaColumn(db), 'healed');
  assert.equal(version(db), SCHEMA_VERSION);
  assert.equal(events(db).length, 3);
});
