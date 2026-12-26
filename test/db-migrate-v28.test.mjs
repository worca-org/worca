import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { getDb, SCHEMA_VERSION, _resetForTests } from '../src/core/db.mjs';
import { checkRows } from './helpers/rows.mjs';

useTempHome(after);

test('a DB stamped 27 gains human_in_loop (NOT NULL, default 1) and every project flips to wf_auto once', async () => {
  await checkRows([
    { name: 'a DB stamped 27 (no human_in_loop column) gains the column with default 1 and every project flips to wf_auto once', run: async () => {
      let db = getDb();
      assert.ok(SCHEMA_VERSION >= 28);
      db.prepare("INSERT INTO project_config (project_key, steps, custom_models, active_workflow_id, extra) VALUES ('p1', '{}', '[]', 'wf_default', '{}')").run();
      db.prepare("INSERT INTO project_config (project_key, steps, custom_models, active_workflow_id, extra) VALUES ('p2', '{\"planner\":{\"effort\":\"max\"}}', '[]', 'wf_quick-fix', '{\"webUiTesting\":true}')").run();
      db.prepare("INSERT INTO project_config (project_key, steps, custom_models, active_workflow_id, extra) VALUES ('p3', '{}', '[]', NULL, '{}')").run();
      db.exec('ALTER TABLE project_config DROP COLUMN human_in_loop');
      db.exec('PRAGMA user_version = 27');
      _resetForTests();

      db = getDb();
      assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
      const cols = db.prepare('PRAGMA table_info(project_config)').all().map((c) => c.name);
      assert.ok(cols.includes('human_in_loop'));
      const rows = db.prepare('SELECT project_key, active_workflow_id, human_in_loop, steps, extra FROM project_config ORDER BY project_key').all();
      assert.deepEqual(rows.map((r) => [r.project_key, r.active_workflow_id, r.human_in_loop]), [['p1', 'wf_auto', 1], ['p2', 'wf_auto', 1], ['p3', 'wf_auto', 1]]);
      assert.equal(rows[1].steps, '{"planner":{"effort":"max"}}', 'sibling columns are untouched');
      assert.equal(rows[1].extra, '{"webUiTesting":true}');

      db.prepare("UPDATE project_config SET active_workflow_id = 'wf_quick-fix' WHERE project_key = 'p2'").run();
      _resetForTests();
      db = getDb();
      assert.equal(db.prepare("SELECT active_workflow_id FROM project_config WHERE project_key = 'p2'").get().active_workflow_id, 'wf_quick-fix');
    } },
    { name: 'after the ladder the column is present, NOT NULL, default 1', run: async () => {
      _resetForTests();
      const db = getDb();
      const col = db.prepare('PRAGMA table_info(project_config)').all().find((c) => c.name === 'human_in_loop');
      assert.ok(col);
      assert.equal(Number(col.dflt_value), 1);
      assert.equal(col.notnull, 1);
    } },
  ]);
});
