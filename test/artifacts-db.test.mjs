import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { _resetForTests, getDb } from '../src/core/db.mjs';
import { writeState } from '../src/core/artifacts.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const homes = [];
beforeEach(async () => {
  const dir = tmpDir('worca-cc-art-');
  homes.push(dir);
  _resetForTests();
  process.env.WORCA_HOME = dir;
});
after(async () => {
  _resetForTests();
  delete process.env.WORCA_HOME;
  await Promise.all(homes.map((d) => rm(d, { recursive: true, force: true })));
});

function fullState(over = {}) {
  return {
    id: 'aaaa1111', title: 'Demo', projectDir: '/p', projectKey: 'proj-00000001',
    projectName: 'P', status: 'running', phase: 'plan', cycle: 1,
    startedAt: '2026-06-01T00:00:00Z', updatedAt: '2026-06-01T00:00:00Z',
    totalCostUsd: 0.17, totalActiveMs: 4200, prompt: 'do the thing',
    branch: { source: 'main', feature: 'worca-cc/demo-aaaa1111', worktreeDir: '/wt', reusedExisting: false },
    stepper: { nodes: [{ id: 's0_0' }] }, tools: { tool: 'graphify', kind: 'cli' },
    steps: [
      { key: 'plan', phase: 'plan', nodeId: 's0_0', stepIndex: 0, cycle: 1, status: 'done',
        startedAt: '2026-06-01T00:00:01Z', updatedAt: '2026-06-01T00:00:02Z', activeMs: 1200, runningSince: null, costUsd: 0.10 },
      { key: 'implement#1', phase: 'implement', cycle: 1, status: 'running',
        startedAt: '2026-06-01T00:00:03Z', updatedAt: '2026-06-01T00:00:03Z', activeMs: 0, runningSince: 1700000000000, costUsd: 0.07 },
    ],
    ...over,
  };
}

const WRITTEN_ELSEWHERE = [
  'owner_pid', 'owner_host', 'heartbeat_at', 'archived_at', 'deleted_at', 'cost_cap_override', 'credit_key', 'policy_state',
  'scheduled_for', 'schedule_id', 'pr_url', 'pr_number', 'pr_state', 'pr_checked_at', 'pr_verdict', 'pr_base',
  'release_version', 'release_target', 'release_at', 'release_url', 'release_error',
];

test('a later state that holds nothing but the id and the project resets the live columns and no other', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-06-01T00:00:00Z') });
  const readRow = () => getDb().prepare('SELECT * FROM pipelines WHERE id = ?').get('gggg7777');
  await writeState('/d-gggg7777', fullState({
    id: 'gggg7777', target: 'workspace', workspaceKey: 'wks-1', status: 'done', baseName: 'b', datePrefix: 'd', elapsedMs: 5000, elapsedSince: 7,
    humanHours: 2, resumePoint: { pausedBy: 'x' }, sourceType: 'jira', sourceMeta: { key: 'J-1' }, guardrailsId: 'g', engine: 2,
    startedBy: 'ada@example.com', startedBySource: 'header', roleReviews: { rounds: [{ roles: [{ key: 'security' }] }] },
  }), { runSetup: '{}', prAuto: { on: true }, isTest: true, rerunOf: 'old', planRef: { id: 'p' }, extrasNames: ['a.txt'] });
  const before = readRow();
  assert.deepEqual(Object.keys(before).filter((c) => before[c] === null && !WRITTEN_ELSEWHERE.includes(c)), [], 'every column writeState writes holds a value');
  t.mock.timers.tick(5);
  await writeState('/d-gggg7777', { id: 'gggg7777', projectKey: 'other' });
  const after = readRow();
  assert.deepEqual(Object.keys(before).filter((c) => before[c] !== after[c]).sort(), [
    'branch', 'cycle', 'human_hours', 'outcome', 'phase', 'resume_point', 'status', 'stepper', 'tools',
    'total_active_ms', 'total_cost_usd', 'updated_at', 'workspace_meta',
  ]);
});

