import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { git, makeOrigin, cloneAs, branchFiles, useGitSandbox } from './helpers/metrics-git.mjs';
import { addProject, removeProject } from '../src/core/projects.mjs';
import { createWorkspace } from '../src/core/workspaces.mjs';
import {
  enableTeamMetrics, outboxDir, worktreePath, writeOutbox, listOutbox, listOutboxSlugs, sweepOutboxRetention, flushSlug,
  startTeamMetricsBackground, metricsEvents,
} from '../src/core/metrics/sync.mjs';
import { acquireLock } from '../src/core/metrics/lock.mjs';
import { readRunLedger } from '../src/core/metrics/ledger.mjs';
import { makeRecord } from './fixtures/team-metrics/records.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const skip = process.platform === 'win32' ? 'pre-receive hooks / sh not portable to win32' : false;

const root = tmpDir('worca-metrics-prune-');
useGitSandbox(before, after);
useTempHome(after);
after(() => rmSync(root, { recursive: true, force: true }));

test('removeProject removes the metrics worktree and leaves the clone with one worktree', { skip }, async () => {
  const bare = makeOrigin(root, 'billing-api');
  const clone = cloneAs(root, 'machineA', bare, 'billing-api');
  await addProject({ name: 'billing-api', path: clone });
  await enableTeamMetrics(clone, { mode: 'here' });
  const wt = worktreePath('billing-api');
  assert.ok(existsSync(wt), 'the metrics worktree exists before removal');

  await removeProject('billing-api');

  assert.equal(existsSync(wt), false, 'the metrics worktree directory is gone');
  const list = git(clone, 'worktree', 'list', '--porcelain');
  const entries = list.split('\n\n').filter((e) => e.trim());
  assert.equal(entries.length, 1, 'only the clone itself remains in the worktree list');
});

test('removeProject still removes the metrics worktree when the clone directory is already gone', { skip }, async () => {
  const bare = makeOrigin(root, 'payments-api');
  const clone = cloneAs(root, 'machineB', bare, 'payments-api');
  await addProject({ name: 'payments-api', path: clone });
  await enableTeamMetrics(clone, { mode: 'here' });
  const wt = worktreePath('payments-api');
  assert.ok(existsSync(wt), 'the metrics worktree exists before removal');

  rmSync(clone, { recursive: true, force: true });
  assert.equal(existsSync(clone), false);

  await removeProject('payments-api');

  assert.equal(existsSync(wt), false, 'the metrics worktree directory is removed by gitdir match, even though the clone is gone');
});

test('the same for a clone in a folder with an accent as Finder writes it, added by the spelling a person types', { skip: process.platform !== 'darwin' && 'only macOS has two spellings of one name' }, async () => {
  const clone = cloneAs(root, 'Mu\u0308ller', makeOrigin(root, 'accent-api'), 'accent-api');
  await addProject({ name: 'accent-api', path: clone.normalize('NFC') });
  await enableTeamMetrics(clone, { mode: 'here' });
  const wt = worktreePath('accent-api');
  assert.ok(existsSync(wt), 'the metrics worktree exists before removal');
  rmSync(dirname(clone), { recursive: true });
  await removeProject('accent-api');
  assert.equal(existsSync(wt), false);
});

test('removeProject returns after its prune wait under a held slug lock, and the prune completes once it is released', { skip, timeout: 20_000 }, async () => {
  const bare = makeOrigin(root, 'gateway');
  const clone = cloneAs(root, 'machineC', bare, 'gateway');
  await addProject({ name: 'gateway', path: clone });
  await enableTeamMetrics(clone, { mode: 'here' });
  const wt = worktreePath('gateway');
  assert.ok(existsSync(wt), 'the metrics worktree exists before removal');

  const release = await acquireLock(join(outboxDir('gateway'), '.lock'));
  try {
    const startedAt = Date.now();
    await removeProject('gateway', { pruneWaitMs: 200 });
    const elapsedMs = Date.now() - startedAt;
    assert.ok(elapsedMs >= 190 && elapsedMs < 5000, `removeProject should return after its 200 ms prune wait under a held lock, took ${elapsedMs}ms`);
    assert.ok(existsSync(wt), 'the worktree is untouched while the slug lock is held');
  } finally {
    await release();
  }

  const deadline = Date.now() + 5_000;
  while (existsSync(wt) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(existsSync(wt), false, 'the metrics worktree is pruned once the lock is released');
});

test("removeProject also drops the slug's outbox, so a removed project's queue does not re-fail forever (M1)", { skip }, async () => {
  const bare = makeOrigin(root, 'invoicing-api');
  const clone = cloneAs(root, 'machineD', bare, 'invoicing-api');
  await addProject({ name: 'invoicing-api', path: clone });
  await enableTeamMetrics(clone, { mode: 'here' });
  await writeOutbox('invoicing-api', makeRecord({ id: 'runP0001' }));
  assert.equal((await listOutbox('invoicing-api')).length, 1, 'a record is queued before removal');

  await removeProject('invoicing-api');

  assert.equal(existsSync(outboxDir('invoicing-api')), false, 'the outbox directory is gone along with the worktree');
  assert.deepEqual(await listOutbox('invoicing-api'), []);
  assert.ok(!(await listOutboxSlugs()).includes('invoicing-api'),
    'the background tick can no longer find this slug, so it stops scheduling a doomed NO_LOCAL_PROJECT flush');

  await assert.doesNotReject(sweepOutboxRetention());
});

test('removeProject keeps the outbox when another local checkout of the same slug can still push it (cycle-2 regression)', { skip }, async () => {
  const bare = makeOrigin(root, 'catalog-svc');
  const cloneA = cloneAs(root, 'machineE', bare, 'catalog-svc');
  const cloneB = cloneAs(root, 'machineF', bare, 'catalog-svc');
  await addProject({ name: 'catalog-a', path: cloneA });
  await addProject({ name: 'catalog-b', path: cloneB });
  await enableTeamMetrics(cloneA, { mode: 'here' });
  const slug = 'catalog-svc';
  const file = await writeOutbox(slug, makeRecord({ id: 'runQ0001' }));
  assert.deepEqual(await listOutbox(slug), [file], 'a record is queued before removal');

  await removeProject('catalog-a');

  assert.equal(existsSync(worktreePath(slug)), false, "clone A's metrics worktree is pruned");
  assert.deepEqual(await listOutbox(slug), [file],
    'the outbox survives: clone B is still a local checkout of this slug and can push it');
  assert.equal(readRunLedger('runQ0001').state, 'not-enabled', 'the still-pushable record is not marked skipped');

  const res = await flushSlug(slug, { sleep: async () => {} });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.deepEqual(await listOutbox(slug), []);
  assert.ok(branchFiles(bare).includes('.worca-metrics/runs/2026/09/20260910T100000Z-runQ0001.jsonl'));
  assert.equal(readRunLedger('runQ0001').state, 'recorded');
});

test('removeProject keeps the outbox when a workspace member that is no project can still push it', { skip }, async () => {
  const bare = makeOrigin(root, 'orders-api');
  const project = cloneAs(root, 'machineG', bare, 'orders-api');
  const member = cloneAs(root, 'machineH', bare, 'orders-api');
  await addProject({ name: 'orders-api', path: project });
  await createWorkspace({ name: 'Orders', projectPaths: [member, cloneAs(root, 'machineH', bare, 'orders-web')] });
  await enableTeamMetrics(project, { mode: 'here' });
  const file = await writeOutbox('orders-api', makeRecord({ id: 'runM0001' }));

  await removeProject('orders-api');

  assert.equal(existsSync(worktreePath('orders-api')), false);
  assert.deepEqual(await listOutbox('orders-api'), [file]);
});

test('one outbox that cannot be locked does not stop the background round: the records of the others are still sent', { skip: skip || (process.getuid?.() === 0 && 'root may write anywhere') }, async () => {
  const held = join(root, 'held');
  git(root, 'init', '-q', held);
  await addProject({ name: 'held', path: held });
  mkdirSync(outboxDir('held'), { recursive: true });
  chmodSync(outboxDir('held'), 0o500);
  await writeOutbox('waiting', makeRecord({ id: 'runB0001' }));
  const tried = new Promise((r) => metricsEvents.on('changed', (e) => { if (e.slug === 'waiting') r(e.action); }));
  const stop = startTeamMetricsBackground({ log: () => {} });
  try { assert.equal(await tried, 'flush-failed', 'tried: no checkout here can push it'); } finally {
    stop();
    metricsEvents.removeAllListeners('changed');
    chmodSync(outboxDir('held'), 0o700);
  }
});
