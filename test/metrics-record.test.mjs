import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { buildRunRecord, redactPaths, TEXT_MAX } from '../src/core/metrics/record.mjs';
import { NOW, projectDone, failedBudget } from './fixtures/team-metrics/snapshots.mjs';
import { useTempHome } from './helpers/temp-home.mjs';

useTempHome(after);

test('single-project done → exact RunRecord v1; with names off nothing in it says who', () => {
  const rec = buildRunRecord(projectDone, { attribution: 'git-user', now: new Date(NOW) });
  assert.deepEqual(rec, {
    v: 1,
    id: 'a1b2c3d4',
    worca: '1.2.0',
    recordedAt: '2026-09-15T14:41:03Z',
    startedAt: '2026-09-15T14:30:12Z',
    endedAt: '2026-09-15T14:40:58Z',
    wallMs: 646986,
    activeMs: 512340,
    pausedMs: 0,
    result: 'done',
    failure: null,
    workflow: { id: 'wf_auto', name: 'Auto', version: 2, rev: '1a2b3c4d' },
    target: { kind: 'project', project: 'acme/billing-api' },
    title: 'Add idempotency keys to POST /invoices',
    source: { type: 'github-issues', ref: '#412', url: 'https://github.com/acme/billing-api/issues/412', title: 'Idempotency keys for invoices' },
    cost: { usd: 3.42, byPhase: { plan: 0.61, implement: 2.15, review: 0.66 } },
    agents: { count: 4, keys: ['planner', 'implementer', 'reviewer', 'refiner'], models: ['claude-opus-5-5', 'claude-sonnet-5'] },
    steps: 5,
    cycles: { plan: 1, implement: 2, review: 2 },
    interventions: { questions: 1, pauses: 0, resumes: 0 },
    pr: null,
    git: { branch: 'worca/idempotency-keys', head: '8067ff25', base: 'dev', filesChanged: 12, insertions: 340, deletions: 25 },
    actor: 'Siniša Đukić',
  });
  const named = { ...projectDone, actorKey: '0a1b2c3d0a1b2c3d', policy: { home: 'acme/policy', reason: 'Ada Lovelace asked for it' } };
  const make = (attribution) => buildRunRecord(named, { attribution, now: new Date(NOW) });
  const full = make('git-user');
  assert.deepEqual([full.actorKey, full.policy.reason], [named.actorKey, 'Ada Lovelace asked for it']);
  const { actorKey: _key, ...rest } = full;
  assert.deepEqual(make('none'), { ...rest, actor: null, policy: { ...full.policy, reason: null } });
});

test('failure.message never carries a credential, not even one the 200-character cut goes through', () => {
  const token = 'ghp_' + 'A1b2C3d4E5'.repeat(4);
  const errored = (error) => buildRunRecord({ ...failedBudget, lastPause: null, error }, { now: new Date(NOW) }).failure.message;
  assert.equal(errored('push https://bot:Sup3rSecretPw@git.example.test/x failed'), 'push https://***@git.example.test/x failed');
  assert.doesNotMatch(errored(`${'x'.repeat(TEXT_MAX - 20)} ${token}`), /A1b2C3/);
  const parked = { ...failedBudget, status: 'stopped', error: null, lastPause: { reason: 'cost_total', detail: `limit, ${token}` } };
  assert.equal(buildRunRecord(parked, { now: new Date(NOW) }).failure.message, 'limit, ghp_<redacted>');
});

test('failure.message never carries a local path; URLs survive', () => {
  const err = "worktree missing: /Users/me/.worca-cc/runs/ab/repos/x — cannot resume; ENOENT open 'C:\\Users\\me\\p.md'; see https://github.com/a/b/issues/1";
  const rec = buildRunRecord({ ...failedBudget, lastPause: null, error: err }, { now: new Date(NOW) });
  assert.equal(rec.failure.message, "worktree missing: <path> — cannot resume; ENOENT open '<path>'; see https://github.com/a/b/issues/1");
  assert.equal(redactPaths('at ~/dev/worca/x.mjs:12'), 'at <path>');
  assert.equal(redactPaths('see https://github.com/a/b/pull/7'), 'see https://github.com/a/b/pull/7');
  assert.equal(redactPaths(null), null);
});

