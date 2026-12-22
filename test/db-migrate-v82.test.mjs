// test/db-migrate-v82.test.mjs — v82 (#711): the Git event automations tables, with the workspace rule scope and a
// workspace fix's member PRs. A v81 DB gains them and keeps its rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate, SCHEMA_VERSION } from '../src/core/db.mjs';
import { FRESH, cols, shape } from './helpers/db-shape.mjs';

const TABLES = ['automation_rules', 'automation_events', 'automation_cursors', 'automation_deliveries'];

test('a v81 DB gains the automations tables and keeps its rows', () => {
  const db = new DatabaseSync(':memory:'); migrate(db);
  db.exec(TABLES.map((t) => `DROP TABLE ${t};`).join(' ') + ' PRAGMA user_version = 81');
  db.prepare("INSERT INTO store_meta (key, kind, data) VALUES ('k', 'setting', '1')").run();
  migrate(db);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  assert.deepEqual(shape(db), FRESH);
  for (const c of ['prs', 'started_at']) assert.ok(cols(db, 'automation_events').includes(c), c);
  assert.equal(db.prepare("SELECT data FROM store_meta WHERE key = 'k'").get().data, '1');
  const at = '2026-10-31T10:00:00.000Z';
  db.prepare(`INSERT INTO automation_rules (id, project_key, project_dir, event, action, enabled_at, created_at, updated_at)
    VALUES ('aut_1', 'proj-1', '/repo', 'issue.opened', 'fix', ?, ?, ?)`).run(at, at, at);
  assert.deepEqual({ ...db.prepare('SELECT scope, workspace_id FROM automation_rules').get() }, { scope: 'project', workspace_id: null });
});
