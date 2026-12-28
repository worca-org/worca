import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { getDb, SCHEMA_VERSION, _resetForTests } from '../src/core/db.mjs';
import { cols } from './helpers/db-shape.mjs';

useTempHome(after);

test('a DB stamped exactly 24 gains both v25 columns through the ladder, not reconcile', () => {
  let db = getDb();
  assert.ok(SCHEMA_VERSION >= 25, 'the v25 step is on the ladder');

  db.exec('ALTER TABLE sub_agents DROP COLUMN run_model');
  db.exec('ALTER TABLE config_workflow_nodes DROP COLUMN subagent_model');
  db.exec('PRAGMA user_version = 24');
  _resetForTests();

  db = getDb();
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  assert.ok(cols(db, 'sub_agents').includes('run_model'),
    'run_model restored by applySchemaV25 (the ladder is the only repair on this path)');
  assert.ok(cols(db, 'config_workflow_nodes').includes('subagent_model'),
    'subagent_model restored by applySchemaV25');
});
