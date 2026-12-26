import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { migrate, SCHEMA_VERSION } from '../src/core/db.mjs';
import { FRESH, shape, version } from './helpers/db-shape.mjs';

const LOWEST = 11;

test('the shape tells a missing column, table or index from a fresh database, and a repaired one from neither', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  for (const gap of ['ALTER TABLE pipelines DROP COLUMN run_setup', 'DROP TABLE run_labels', 'DROP INDEX idx_pipelines_round_of']) {
    db.exec(gap);
    assert.notDeepEqual(shape(db), FRESH, gap);
    migrate(db);
    assert.deepEqual(shape(db), FRESH, `${gap}, then opened again`);
  }
  db.close();
});

test(`a complete database stamped with any version from ${LOWEST} up reaches the current version with a fresh database's shape`, () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  for (let stamp = LOWEST; stamp < SCHEMA_VERSION; stamp += 1) {
    db.exec(`PRAGMA user_version = ${stamp}`);
    assert.doesNotThrow(() => migrate(db), `stamped ${stamp}`);
    assert.equal(version(db), SCHEMA_VERSION, `stamped ${stamp}`);
    assert.deepEqual(shape(db), FRESH, `stamped ${stamp}: every table, column and index a fresh database has, and no other`);
  }
  db.close();
});

const FIRST_TABLES = ['artifacts', 'clarify', 'config_workflow_feedbacks', 'config_workflow_nodes', 'pipeline_events', 'pipeline_phases', 'pipeline_steps',
  'pipeline_tasks', 'pipelines', 'project_config', 'projects', 'reviews', 'store_meta', 'sub_agents', 'workflows', 'workspace_projects', 'workspaces'];
const FIRST_COLUMNS = JSON.parse(readFileSync(new URL('./fixtures/db-first-columns.json', import.meta.url), 'utf8'));
const TABLES = Object.keys(FRESH).filter((name) => name !== '#indexes');

function openedWithTheCurrentStamp(tables) {
  const db = new DatabaseSync(':memory:');
  for (const [table, columns] of Object.entries(tables)) db.exec(`CREATE TABLE ${table} (${columns})`);
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  migrate(db);
  const opened = shape(db);
  db.close();
  return opened;
}

test('a database another checkout has stamped with this version or a later one still gets every table it lacks', () => {
  const opened = openedWithTheCurrentStamp({});
  assert.deepEqual(TABLES.filter((table) => !opened[table]), FIRST_TABLES, 'a new table belongs in INCREMENTAL_TABLES');
});

test('a table made by an earlier version gets every column that was added to it since', () => {
  assert.deepEqual(TABLES.filter((table) => !FIRST_COLUMNS[table]), [], 'a new table: add it with its columns to test/fixtures/db-first-columns.json');
  const opened = openedWithTheCurrentStamp(FIRST_COLUMNS);
  for (const table of TABLES) assert.deepEqual(opened[table], FRESH[table], `${table}: a new column belongs in INCREMENTAL_COLUMNS`);
});
