import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate, SCHEMA_VERSION } from '../src/core/db.mjs';

const fresh = () => { const db = new DatabaseSync(':memory:'); migrate(db); return db; };
const add = (db, id, action, workflowId, options = null) => {
  db.prepare(`INSERT INTO automation_rules (id, project_key, project_dir, event, action, workflow_id, options, guardrails_id, enabled_at, created_at, updated_at)
    VALUES (?, 'p', '/p', 'pr.opened', ?, ?, ?, 'confined', 't', 't', 't')`).run(id, action, workflowId, options);
};
const row = (db, id) => db.prepare('SELECT workflow_id, guardrails_id, options FROM automation_rules WHERE id = ?').get(id);

test('a fresh DB is stamped 123 or later', () => {
  const db = fresh();
  assert.ok(SCHEMA_VERSION >= 123);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
});

test('a review rule loses its stored workflow; run and triage rules keep theirs; guardrails and options stay', () => {
  const db = fresh();
  const options = JSON.stringify({ comments: true, replyWorkflowId: 'wf_r' });
  add(db, 'rv', 'review', 'wf_x', options);
  add(db, 'rn', 'run', 'wf_run');
  add(db, 'tr', 'triage', 'wf_tri');
  db.exec('PRAGMA user_version = 122');
  migrate(db);
  assert.deepEqual({ ...row(db, 'rv') }, { workflow_id: null, guardrails_id: 'confined', options });
  assert.equal(row(db, 'rn').workflow_id, 'wf_run');
  assert.equal(row(db, 'tr').workflow_id, 'wf_tri');
});
