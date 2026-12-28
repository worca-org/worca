import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { _testing as gitInfo } from '../src/core/git-info.mjs';
import { _resetForTests, getDb } from '../src/core/db.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

let home, prevHome, repo;

before(async () => {
  home = tmpDir('worca-cc-prs-');
  prevHome = process.env.WORCA_HOME; process.env.WORCA_HOME = home;
  _resetForTests();
  repo = tmpDir('worca-cc-prs-repo-');
});
after(async () => {
  gitInfo.reset();
  _resetForTests();
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  await rm(home, { recursive: true, force: true });
  await rm(repo, { recursive: true, force: true });
});
beforeEach(() => gitInfo.reset());

function stubGh({ state = 'OPEN', url = 'https://gh/x/pull/5', number = 5, ...more } = {}, prCalls = []) {
  gitInfo.setRunner((cmd, args) => {
    if (cmd === 'gh' && args[0] === '--version') return Promise.resolve({ ok: true, stdout: 'gh 2.x', stderr: '', code: 0 });
    if (cmd === 'gh' && args[0] === 'pr') prCalls.push(args);
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'list')
      return Promise.resolve({ ok: true, stdout: JSON.stringify([{ number, state, url, ...more }]), stderr: '', code: 0 });
    if (cmd === 'git' && args[0] === 'rev-parse') return Promise.resolve({ ok: true, stdout: 'ref\n', stderr: '', code: 0 });
    return Promise.resolve({ ok: true, stdout: '', stderr: '', code: 0 });
  });
}

async function seed() {
  const { id } = await seedPipeline(repo, {
    title: 'Feat', status: 'done', startedAt: '2026-06-01T00:00:00Z',
    branch: { source: 'main', feature: 'worca-cc/feat-1', branchKept: true },
  });
  return id;
}

function stubQuota() {
  gitInfo.setRunner((cmd, args) => {
    if (cmd === 'gh' && args[0] === '--version') return Promise.resolve({ ok: true, stdout: 'gh 2.x', stderr: '', code: 0 });
    if (cmd === 'gh' && args[0] === 'pr') return Promise.resolve({ ok: false, stdout: '', stderr: 'GraphQL: API rate limit exceeded', code: 1 });
    if (cmd === 'git' && args[0] === 'rev-parse') return Promise.resolve({ ok: true, stdout: 'ref\n', stderr: '', code: 0 });
    return Promise.resolve({ ok: true, stdout: '', stderr: '', code: 0 });
  });
}

function stubClosedView(url, number) {
  gitInfo.setRunner((cmd, args) => {
    if (cmd === 'gh' && args[0] === '--version') return Promise.resolve({ ok: true, stdout: 'gh 2.x', stderr: '', code: 0 });
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'view') return Promise.resolve({ ok: true, stdout: JSON.stringify({ number, state: 'CLOSED', url }), stderr: '', code: 0 });
    if (cmd === 'gh' && args[0] === 'pr') return Promise.resolve({ ok: true, stdout: '[]', stderr: '', code: 0 });
    if (cmd === 'git' && args[0] === 'rev-parse') return Promise.resolve({ ok: true, stdout: 'ref\n', stderr: '', code: 0 });
    return Promise.resolve({ ok: true, stdout: '', stderr: '', code: 0 });
  });
}

test('enrichPipelinesPr: a failed lookup never clears a known PR', async () => {
  const { enrichPipelinesPr, readPrState, persistPrBase, persistPrState, writeStoreMeta } = await import('../src/core/artifacts.mjs');
  const { projectKey } = await import('../src/core/store.mjs');
  writeStoreMeta(projectKey(repo), 'project', { key: projectKey(repo), path: repo, name: 'Repo' });
  const url = 'https://gh/x/pull/5';
  const run = async () => {
    const batches = [];
    await enrichPipelinesPr((items, done) => batches.push({ items, done }), { batchSize: 1 });
    return batches;
  };
  const itemOf = (batches, id) => batches.flatMap((b) => b.items).find((x) => x.id === id);
  await checkRows([
    { name: 'a stored OPEN PR comes back stale on a quota failure, and the DB keeps it with the branch it goes into', run: async () => {
      gitInfo.reset();
      const id = await seed();
      persistPrState(id, { url, number: 5, state: 'OPEN' });
      const before = readPrState(id);
      stubQuota();
      const it = itemOf(await run(), id);
      assert.ok(it, 'the row is sent');
      assert.equal(it.pr.state, 'OPEN');
      assert.equal(it.pr.url, url);
      assert.equal(it.pr.stale, true);
      assert.deepEqual(readPrState(id), before, 'a failed lookup writes nothing');
      persistPrBase(id, url, 'dev');
      persistPrState(id, { url, number: 5, state: 'OPEN' });
      assert.deepEqual(readPrState(id), { ...before, base: 'dev' });
      persistPrState(id, { url: 'https://gh/x/pull/6', number: 6, state: 'OPEN' });
      assert.deepEqual(readPrState(id), { url: 'https://gh/x/pull/6', number: 6, state: 'OPEN' }, 'a new pull request does not take the base of the old one');
    } },
    { name: 'the PR cannot be read and the list knows none: that is no answer, the PR stays', run: async () => {
      gitInfo.reset();
      const id = await seed();
      persistPrState(id, { url, number: 5, state: 'OPEN' });
      const before = readPrState(id);
      gitInfo.setRunner(async (cmd, args) => (cmd === 'gh' && args[1] === 'view' ? { ok: false, stdout: '', stderr: 'HTTP 502', code: 1 }
        : { ok: true, stdout: cmd === 'gh' && args[0] === 'pr' ? '[]' : 'ref\n', stderr: '', code: 0 }));
      const { pr } = itemOf(await run(), id);
      assert.deepEqual([pr.url, pr.state, pr.stale, readPrState(id)], [url, 'OPEN', true, before]);
    } },
    { name: 'a failed lookup with nothing stored omits the row; the final batch still says done', run: async () => {
      gitInfo.reset();
      const id = await seed();
      stubQuota();
      const batches = await run();
      assert.equal(itemOf(batches, id), undefined, 'never a null for a failed lookup');
      assert.equal(batches.at(-1).done, true);
      assert.equal(batches.filter((b) => b.done).length, 1, 'exactly one final batch');
    } },
    { name: 'a successful empty list after a stored OPEN PR reads closed sends the closed PR; a fresh row sends null', run: async () => {
      gitInfo.reset();
      const id = await seed();
      persistPrState(id, { url, number: 5, state: 'OPEN' });
      stubClosedView(url, 5);
      const it = itemOf(await run(), id);
      assert.ok(it);
      assert.equal(it.pr?.state ?? null, 'CLOSED');
      assert.equal('stale' in it.pr, false);
      const fresh = await seed();
      assert.equal(itemOf(await run(), fresh).pr, null, 'a genuine no PR still clears');
    } },
    { name: 'a successful lookup carries no stale key', run: async () => {
      gitInfo.reset();
      const id = await seed();
      stubGh({ state: 'MERGED', url, number: 5 });
      const it = itemOf(await run(), id);
      assert.equal(it.pr.state, 'MERGED');
      assert.equal('stale' in it.pr, false);
    } },
  ]);
});

test('a merge recorded while GitHub is asked stays, though the answer still says open', async () => {
  const { enrichPipelinesPr, listPipelines, readPrState, persistPrState } = await import('../src/core/artifacts.mjs');
  const pr = { url: 'https://gh/x/pull/5', number: 5, state: 'OPEN' };
  const enriched = async (id) => { const items = []; await enrichPipelinesPr((batch) => { items.push(...batch); }); return items.find((x) => x.id === id).pr; };
  const listed = async (id) => (await listPipelines(repo, { withPr: true })).find((r) => r.id === id).pr;
  for (const read of [enriched, listed]) {
    getDb().exec('DELETE FROM pipelines');
    const id = await seed();
    persistPrState(id, pr);
    gitInfo.setRunner(async (cmd, args) => {
      if (cmd === 'gh' && args[0] === 'pr') persistPrState(id, { ...pr, state: 'MERGED' });
      return { ok: true, stdout: cmd !== 'gh' ? 'ref\n' : args[1] === 'list' ? JSON.stringify([pr]) : args[1] === 'view' ? JSON.stringify(pr) : 'gh 2.x', stderr: '', code: 0 };
    });
    assert.deepEqual([(await read(id)).state, readPrState(id).state], ['MERGED', 'MERGED']);
    gitInfo.reset();
  }
});

