import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scrubSnapshot, KEEP } from '../tools/record-upgrade-snapshot.mjs';

const RAW = {
  schemaVersion: 60,
  tables: {
    pipelines: [
      { id: '18-10-26-secret-feature-ab12', project_key: 'proj-9f', workspace_key: null, target: 'project', title: 'Secret customer fix',
        status: 'done', phase: 'done', cycle: 1, started_at: '2026-10-18T09:00:00Z', updated_at: '2026-10-18T10:00:00Z',
        total_cost_usd: 1.5, total_active_ms: 1000, prompt: 'call ACME', branch: '{"feature":"secret"}', archived_at: null,
        pr_url: 'https://github.com/realorg/real/pull/12', pr_number: 12, pr_state: 'OPEN', resume_point: null,
        outcome: '{"endReached":true,"runEngine":"codex","tokens":{"n.plan":{"path":"/Users/x/store/secret-plan.md"}}}',
        some_future_column: 'secret text a later migration added' },
      { id: '18-10-26-other-cd34', project_key: 'proj-9f', target: 'project', title: 'Other', status: 'stopped',
        phase: 'build', cycle: 0, archived_at: '2026-10-18T11:00:00Z', prompt: null,
        resume_point: '{"pauseReason":"usage_limit","detail":"secret quote"}' },
    ],
    pipeline_steps: [{ pipeline_id: '18-10-26-secret-feature-ab12', key: 'plan', node_id: 'n1', phase: 'plan', status: 'done',
      exec_meta: '{"x":1}', exec_result: 'secret output' }],
    shape_features: [{ id: 'feat_aa', title: 'Secret feature', project_dir: '/Users/x/src/real', origin_pipeline_id: '18-10-26-secret-feature-ab12',
      source_branch: 'feat/secret', outline: '{"why":"secret"}', request_base: '{"prompt":"secret"}', perspectives: '[]',
      workflow_id: 'wf_shape', status: 'active', created_at: 't', updated_at: 't' }],
    shape_feature_slices: [{ feature_id: 'feat_aa', idx: 1, slice_id: 's1', title: 'Secret slice', ticket_id: null, pipeline_id: '18-10-26-secret-feature-ab12' }],
    scheduled_runs: [{ id: 'tkt-1', title: 'Secret next', project_key: 'proj-9f', project_dir: '/Users/x/src/real', run_at: 't',
      request: '{"prompt":"secret"}', status: 'fired', after_kind: 'pipeline', after_id: '18-10-26-secret-feature-ab12',
      fail_reason: 'secret failure', pipeline_id: '18-10-26-other-cd34', created_at: 't', updated_at: 't' }],
    schedules: [],
  },
};

test('scrubSnapshot: keeps every row, status, archive flag and link; maps ids consistently', () => {
  const s = scrubSnapshot(RAW);
  const [a, b] = s.tables.pipelines;
  assert.equal(s.tables.pipelines.length, 2);
  assert.deepEqual([a.status, b.status, b.archived_at], ['done', 'stopped', '2026-10-18T11:00:00Z']);
  assert.match(a.id, /^snap-\d{3}$/);
  assert.equal(s.tables.pipeline_steps[0].pipeline_id, a.id);
  assert.equal(s.tables.shape_features[0].origin_pipeline_id, a.id);
  assert.equal(s.tables.shape_feature_slices[0].pipeline_id, a.id);
  assert.equal(s.tables.scheduled_runs[0].after_id, a.id);
  assert.equal(s.tables.scheduled_runs[0].pipeline_id, b.id);
  assert.equal(a.pr_url, 'https://github.com/acme/app/pull/12');
  assert.equal(a.project_key, b.project_key, 'one project stays one project');
  assert.match(a.project_key, /^[a-z0-9][a-z0-9-]*-[0-9a-f]{8}$/, 'the real project-key shape (/api/history/:key/:id)');
  assert.equal(b.resume_point, '{"pauseReason":"usage_limit"}');
  assert.equal(a.outcome, '{"endReached":true,"runEngine":"codex"}', 'only what the list reads; token paths are dropped');
  assert.equal(b.outcome, null);
});

test('scrubSnapshot: only allowlisted columns survive', () => {
  const s = scrubSnapshot(RAW);
  for (const [t, rows] of Object.entries(s.tables)) {
    for (const r of rows) assert.deepEqual(Object.keys(r).filter((k) => !KEEP[t].includes(k)), [], t);
  }
});

test('scrubSnapshot: only these columns reach the committed file as they are; one with text, a path or a name never joins them', () => {
  const AS_IS = {
    pipelines: ['target', 'status', 'phase', 'cycle', 'started_at', 'updated_at', 'total_cost_usd', 'total_active_ms', 'archived_at',
      'pr_number', 'pr_state', 'pr_checked_at', 'scheduled_for', 'human_hours', 'run_size', 'cost_cap_override'],
    pipeline_steps: ['key', 'node_id', 'phase', 'step_index', 'cycle', 'status', 'started_at', 'updated_at', 'active_ms',
      'running_since', 'cost_usd', 'ended_at'],
    shape_features: ['perspectives', 'workflow_id', 'approve_each', 'status', 'proposed', 'merges', 'removals', 'created_at', 'updated_at'],
    shape_feature_slices: ['idx', 'slice_id', 'ticket_id'],
    schedules: ['rule', 'overlap', 'max_failures', 'failure_streak', 'if_missed', 'grace_min', 'status', 'runs_count',
      'next_run_at', 'created_at', 'updated_at'],
    scheduled_runs: ['id', 'run_at', 'status', 'if_missed', 'grace_min', 'attempts', 'queued', 'forced', 'after_kind', 'after_id',
      'after_policy', 'source_from_previous', 'created_at', 'updated_at'],
  };
  const tables = Object.fromEntries(Object.entries(KEEP).map(([t, columns]) => [t, [Object.fromEntries(columns.map((c) => [c, `owner's ${c}`]))]]));
  const { tables: out } = scrubSnapshot({ schemaVersion: 60, tables });
  for (const [t, [row]] of Object.entries(out)) assert.deepEqual(Object.keys(row).filter((c) => row[c] === `owner's ${c}`), AS_IS[t], t);
});

test('scrubSnapshot: no title, prompt, free text, path, branch or original id survives', () => {
  const text = JSON.stringify(scrubSnapshot(RAW));
  for (const leak of ['Secret', 'secret', 'ACME', '/Users/x', 'realorg', '18-10-26-', 'proj-9f']) assert.ok(!text.includes(leak), leak);
});

test('scrubSnapshot: the old Shaper tables are read only when the database has them', () => {
  const { shape_features: _f, shape_feature_slices: _s, ...rest } = RAW.tables;
  const s = scrubSnapshot({ ...RAW, tables: rest });
  assert.equal('shape_features' in s.tables, false);
  assert.equal('shape_feature_slices' in s.tables, false);
  assert.equal(s.tables.pipelines.length, 2);
  assert.deepEqual(s.tables.schedules, []);
});
