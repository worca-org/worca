import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate, SCHEMA_VERSION } from '../src/core/db.mjs';
import { FRESH, shape } from './helpers/db-shape.mjs';

// dev ships v55 (the Architecture seed): a DB stamped there gets the PR watch tables at v56.
test('v56 migration creates PR watch tables on a v55 DB and cascades watch history', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  db.exec('DROP TABLE pr_watch_runs; DROP TABLE pr_watches; PRAGMA user_version = 55');
  migrate(db);
  assert.deepEqual(shape(db), FRESH);
  db.prepare("INSERT INTO pipelines (id, project_key) VALUES ('origin', 'p')").run();
  db.prepare("INSERT INTO pr_watches(pr_url,pipeline_id,updated_at) VALUES ('https://github.com/o/r/pull/1','origin','now')").run();
  db.prepare("INSERT INTO pr_watch_runs(run_id,pr_url,created_at) VALUES ('fix','https://github.com/o/r/pull/1','now')").run();
  db.prepare("DELETE FROM pipelines WHERE id='origin'").run();
  assert.equal(db.prepare('SELECT count(*) n FROM pr_watches').get().n, 0);
  assert.equal(db.prepare('SELECT count(*) n FROM pr_watch_runs').get().n, 0);
});

test('a DB already holding the PR watch tables at v55 migrates to v56 unchanged', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  db.prepare("INSERT INTO pipelines (id, project_key) VALUES ('origin', 'p')").run();
  db.prepare("INSERT INTO pr_watches(pr_url,pipeline_id,updated_at) VALUES ('https://github.com/o/r/pull/2','origin','now')").run();
  db.exec('PRAGMA user_version = 55');
  migrate(db);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  assert.equal(db.prepare('SELECT count(*) n FROM pr_watches').get().n, 1);
});
