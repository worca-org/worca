import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseUsd, monthOf, PLUGIN_WORKFLOWS, parseCostFile, readZipEntry, createApi, monthState, budgetCheck, parseHeld, main, BudgetReadError,
  parseTally, findTally, TALLY_NAME,
} from '../plugins/pr-review/ci/budget.mjs';

const NOW = Date.parse('2026-12-15T12:00:00Z');
const REPO = 'o/r';
const FILE = 'pr-review.yml';
const REVIEW_ONLY = [PLUGIN_WORKFLOWS[0]];
const ENV = {
  GITHUB_REPOSITORY: REPO, GITHUB_RUN_ID: '200', GITHUB_RUN_ATTEMPT: '1', GITHUB_API_URL: 'https://api.test',
  GH_TOKEN: 'tok',
  PR_REVIEW_MONTHLY_BUDGET_USD: '20', PR_REVIEW_COST_LIMIT_USD: '5',
};

function zip(name, content, { deflate = false } = {}) {
  const data = Buffer.from(content);
  const comp = deflate ? deflateRawSync(data) : data;
  const nameBuf = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(deflate ? 8 : 0, 8);
  local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(deflate ? 8 : 0, 10);
  central.writeUInt32LE(comp.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBuf.length, 28);
  const eocd = Buffer.alloc(22);
  const localPart = Buffer.concat([local, nameBuf, comp]);
  const centralPart = Buffer.concat([central, nameBuf]);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralPart.length, 12); eocd.writeUInt32LE(localPart.length, 16);
  return Buffer.concat([localPart, centralPart, eocd]);
}
const costZip = (usd) => zip('cost.json', JSON.stringify({ version: 1, costUsd: usd }));

function world() {
  const w = { other: {}, otherStatus: {}, runs: [], jobs: {}, artifacts: {}, zips: {}, calls: [], fail: null, linkPages: null, total: null, monthTotal: null };
  const json = (body, headers = {}) => ({ status: 200, headers: new Headers(headers), json: async () => body, arrayBuffer: async () => new ArrayBuffer(0) });
  w.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    let m0;
    w.calls.push({ url: String(url), auth: opts.headers?.Authorization ?? null, redirect: opts.redirect ?? null });
    if (w.fail && w.fail(u)) return w.fail(u);
    if (/\/actions\/artifacts$/.test(u.pathname) && u.searchParams.get('name') === TALLY_NAME) {
      if (!w.tallies) return { status: 404, headers: new Headers(), json: async () => ({}) };
      return json({ total_count: w.tallies.length, artifacts: w.tallies });
    }
    if ((m0 = /\/actions\/runs\/(\d+)$/.exec(u.pathname))) {
      if (!w.runInfo?.[m0[1]]) return { status: 404, headers: new Headers(), json: async () => ({}) };
      return json(w.runInfo[m0[1]]);
    }
    if (u.host === 'dl.test') {
      const buf = w.zips[u.pathname];
      return { status: 200, headers: new Headers(), arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) };
    }
    let m;
    if ((m = /\/workflows\/([^/]+)\/runs$/.exec(u.pathname))) {
      if (m[1] !== FILE) {
        if (!w.other[m[1]]) return { status: w.otherStatus[m[1]] ?? 404, headers: new Headers(), json: async () => ({}) };
        return json({ total_count: w.other[m[1]].length, workflow_runs: w.other[m[1]] });
      }
      if (w.linkPages) {
        const page = Number(u.searchParams.get('page') || 1);
        const hdr = page < w.linkPages ? { link: `<https://api.test${u.pathname}?page=${page + 1}>; rel="next"` } : {};
        return json({ total_count: w.linkPages, workflow_runs: [{ id: 1000 + page, created_at: '2026-12-02T00:00:00Z', status: 'completed', conclusion: 'skipped', run_attempt: 1 }] }, hdr);
      }
      const created = u.searchParams.get('created') || '';
      const day = /^(\d{4}-\d{2}-\d{2})\.\.\1$/.exec(created)?.[1];
      const runs = day ? w.runs.filter((r) => r.created_at.startsWith(day)) : w.runs;
      return json({ total_count: day ? (w.total ?? runs.length) : (w.total ?? w.monthTotal ?? runs.length), workflow_runs: runs });
    }
    if ((m = /\/runs\/(\d+)\/jobs$/.exec(u.pathname))) return json({ total_count: 0, jobs: w.jobs[m[1]] || [] });
    if ((m = /\/runs\/(\d+)\/artifacts$/.exec(u.pathname))) return json({ total_count: 0, artifacts: w.artifacts[m[1]] || [] });
    if ((m = /\/artifacts\/(\d+)\/zip$/.exec(u.pathname))) {
      return { status: 302, headers: new Headers({ location: `https://dl.test/${m[1]}.zip` }), arrayBuffer: async () => new ArrayBuffer(0) };
    }
    return { status: 404, headers: new Headers(), json: async () => ({}) };
  };
  w.run = (id, over = {}) => { w.runs.push({ id, created_at: '2026-12-05T00:00:00Z', status: 'completed', conclusion: 'success', run_attempt: 1, ...over }); };
  w.review = (id, { name = 'Review', attempt = 1, status = 'completed', startedAt = '2026-12-05T01:00:00Z', completedAt = status === 'completed' ? '2026-12-05T03:00:00Z' : null,
    conclusion = status === 'completed' ? 'success' : null, cost, artifactAt = '2026-12-05T02:00:00Z', artifactId = id * 10 + attempt } = {}) => {
    (w.jobs[id] ||= []).push({ name, run_attempt: attempt, status, conclusion, started_at: startedAt, completed_at: completedAt });
    if (cost !== undefined) {
      (w.artifacts[id] ||= []).push({ id: artifactId, name: `pr-review-cost-${attempt}`, expired: false, created_at: artifactAt });
      w.zips[`/${artifactId}.zip`] = costZip(cost);
    }
  };
  w.job = (id, { name, attempt = 1, status = 'completed', conclusion = 'success', startedAt = '2026-12-05T00:30:00Z' } = {}) => {
    (w.jobs[id] ||= []).push({ name, run_attempt: attempt, status, conclusion, started_at: startedAt });
  };
  return w;
}
const stateOf = (w, over = {}) => monthState({ api: createApi({ fetch: w.fetch, base: 'https://api.test', token: 'tok' }), repo: REPO, workflows: REVIEW_ONLY,
  runId: 200, runAttempt: 1, budgetUsd: 20, capUsd: 5, nowMs: NOW, ...over });

test('parseUsd: not an amount fails with the variable\'s name', () => {
  assert.equal(parseUsd('12.5', 'X'), 12.5);
  for (const bad of ['', '-1', '1e3', ' 5', 'abc', '1.']) assert.throws(() => parseUsd(bad, 'PR_REVIEW_MONTHLY_BUDGET_USD'), /^Error: PR review: PR_REVIEW_MONTHLY_BUDGET_USD is not a valid amount\. No review was started\.$/);
});

test('monthOf: UTC month start and next', () => {
  assert.deepEqual(monthOf(Date.parse('2026-12-31T23:59:59Z')), { startIso: '2026-12-01T00:00:00.000Z', nextIso: '2027-01-01T00:00:00.000Z', startDate: '2026-12-01' });
});

test('parseCostFile: 0 and 1000 valid, -1, 1000.01, NaN, extra keys, oversize invalid', () => {
  const f = (o) => parseCostFile(JSON.stringify(o));
  assert.equal(f({ version: 1, costUsd: 0 }), 0);
  assert.equal(f({ version: 1, costUsd: 1000 }), 1000);
  for (const bad of [{ version: 1, costUsd: -1 }, { version: 1, costUsd: 1000.01 }, { version: 1, costUsd: null }, { version: 1, costUsd: '1' },
    { version: 1, costUsd: 1, extra: 1 }, { version: 2, costUsd: 1 }, { costUsd: 1 }]) assert.equal(f(bad), null);
  assert.equal(parseCostFile('{"version":1,"costUsd":NaN}'), null);
  assert.equal(parseCostFile(JSON.stringify({ version: 1, costUsd: 1, pad: 'x'.repeat(1100) })), null);
});

test('readZipEntry: stored and deflated entries read; malformed returns null', () => {
  assert.equal(readZipEntry(zip('cost.json', 'hello'), 'cost.json').toString(), 'hello');
  assert.equal(readZipEntry(zip('cost.json', 'hello'.repeat(20), { deflate: true }), 'cost.json').toString(), 'hello'.repeat(20));
  assert.equal(readZipEntry(zip('other.json', 'x'), 'cost.json'), null);
  assert.equal(readZipEntry(zip('cost.json', 'x'.repeat(2000), { deflate: true }), 'cost.json'), null, 'oversize');
  assert.equal(readZipEntry(Buffer.from('not a zip at all, really not a zip'), 'cost.json'), null);
  assert.equal(readZipEntry(zip('cost.json', 'hello').subarray(0, 40), 'cost.json'), null);
});

test('under, at and over the budget', async () => {
  const w = world();
  w.run(100); w.review(100, { cost: 7.5 });
  w.run(101); w.review(101, { cost: 8 });
  const under = await stateOf(w, { budgetUsd: 20 });
  assert.deepEqual([under.spentUsd, under.held, under.unknown, under.inProgress], [15.5, false, 0, 0]);
  assert.equal((await stateOf(w, { budgetUsd: 15.5 })).held, true);
  assert.equal((await stateOf(w, { budgetUsd: 10 })).held, true);
});

test('a new month: last month\'s runs are not counted', async () => {
  const w = world();
  w.run(100, { created_at: '2026-11-30T23:59:00Z' }); w.review(100, { cost: 50 });
  w.run(101); w.review(101, { cost: 1 });
  assert.equal((await stateOf(w)).spentUsd, 1);
});

test('Review ran without a cost artifact: counted at the cap as cost not known', async () => {
  const w = world();
  w.run(100); w.review(100);
  const s = await stateOf(w);
  assert.deepEqual([s.spentUsd, s.unknown], [5, 1]);
});

test('a cost planted before Review started is ignored and only one cost per attempt counts', async () => {
  const w = world();
  w.run(100); w.review(100, { cost: 0.01, artifactAt: '2026-12-05T00:30:00Z' });
  w.run(101); w.review(101, { cost: 3, artifactAt: '2026-12-05T02:00:00Z', artifactId: 1011 });
  w.artifacts[101].push({ id: 1012, name: 'pr-review-cost-1', expired: false, created_at: '2026-12-05T01:30:00Z' });
  w.zips['/1012.zip'] = costZip(0);
  w.artifacts[101].push({ id: 1013, name: 'pr-review-cost-2', expired: false, created_at: '2026-12-05T03:00:00Z' });
  w.zips['/1013.zip'] = costZip(0);
  const s = await stateOf(w);
  assert.deepEqual([s.spentUsd, s.unknown], [5 + 3, 1]);
});

test('two at once: the newer counts the older at the cap; the older ignores the newer', async () => {
  const w = world();
  w.run(100, { status: 'in_progress', conclusion: null }); w.review(100, { status: 'in_progress' });
  w.run(101, { status: 'in_progress', conclusion: null }); w.review(101, { status: 'in_progress' });
  const newer = await stateOf(w, { runId: 101, budgetUsd: 5 });
  assert.deepEqual([newer.spentUsd, newer.inProgress, newer.held], [5, 1, true]);
  const older = await stateOf(w, { runId: 100, budgetUsd: 5 });
  assert.deepEqual([older.spentUsd, older.inProgress, older.held], [0, 0, false]);
});

test('an older run whose Review has not started yet counts at the cap', async () => {
  const w = world();
  w.run(100, { status: 'in_progress', conclusion: null });
  const s = await stateOf(w, { runId: 101 });
  assert.deepEqual([s.spentUsd, s.inProgress], [5, 1]);
});

test('a re-run counts this run\'s earlier attempts', async () => {
  const w = world();
  w.run(200, { run_attempt: 2, status: 'in_progress', conclusion: null });
  w.review(200, { attempt: 1, cost: 4 });
  w.review(200, { attempt: 2, status: 'in_progress', startedAt: '2026-12-06T01:00:00Z' });
  const s = await stateOf(w, { runId: 200, runAttempt: 2 });
  assert.equal(s.spentUsd, 4);
});

test('a partial re-run: an attempt whose Review has the same started_at as an earlier attempt counts once', async () => {
  const w = world();
  w.run(100, { run_attempt: 2 });
  w.review(100, { attempt: 1, cost: 4 });
  w.review(100, { attempt: 2, cost: 4, artifactAt: '2026-12-05T02:30:00Z' });
  const s = await stateOf(w);
  assert.deepEqual([s.spentUsd, s.unknown], [4, 0]);
});

test('a Post-only re-run in progress counts the first attempt\'s cost once and nothing at the cap', async () => {
  const w = world();
  w.run(100, { run_attempt: 2, status: 'in_progress', conclusion: null });
  w.review(100, { attempt: 1, cost: 4 });
  w.review(100, { attempt: 2, cost: 4 });
  const s = await stateOf(w, { runId: 101 });
  assert.deepEqual([s.spentUsd, s.inProgress], [4, 0]);
});

test('an older run in progress whose Review is skipped does not count', async () => {
  const w = world();
  w.run(100, { status: 'in_progress', conclusion: null });
  w.review(100, { status: 'completed', conclusion: 'skipped', startedAt: null, completedAt: null });
  const s = await stateOf(w, { runId: 101 });
  assert.deepEqual([s.spentUsd, s.inProgress], [0, 0]);
});

test('an older run the budget held back does not count while Post runs', async () => {
  const w = world();
  w.run(100, { status: 'in_progress', conclusion: null });
  w.job(100, { name: 'Budget' });
  w.review(100, { status: 'completed', conclusion: 'skipped', startedAt: '2026-12-05T00:40:00Z', completedAt: '2026-12-05T00:40:00Z' });
  w.job(100, { name: 'Post', status: 'in_progress', conclusion: null });
  const s = await stateOf(w, { runId: 101 });
  assert.deepEqual([s.spentUsd, s.inProgress], [0, 0]);
});

test('an older fork run in progress does not count', async () => {
  const w = world();
  w.run(100, { status: 'in_progress', conclusion: null, repository: { id: 1 }, head_repository: { id: 2 } });
  const s = await stateOf(w, { runId: 101 });
  assert.deepEqual([s.spentUsd, s.inProgress], [0, 0]);
  assert.equal(w.calls.filter((c) => c.url.includes('/jobs')).length, 0);
});

test('an older same-repository run with a queued Review job and no start counts at the cap', async () => {
  const w = world();
  w.run(100, { status: 'in_progress', conclusion: null, repository: { id: 1 }, head_repository: { id: 1 } });
  w.review(100, { status: 'queued', startedAt: null });
  const s = await stateOf(w, { runId: 101 });
  assert.deepEqual([s.spentUsd, s.inProgress], [5, 1]);
});

test('a cost uploaded after that attempt\'s Review ended is ignored', async () => {
  const w = world();
  w.run(100); w.review(100, { cost: 0.5, artifactAt: '2026-12-05T03:00:01Z' });
  const s = await stateOf(w);
  assert.deepEqual([s.spentUsd, s.unknown], [5, 1]);
  const edge = world();
  edge.run(100); edge.review(100, { cost: 0.5, artifactAt: '2026-12-05T03:00:00Z' });
  assert.equal((await stateOf(edge)).spentUsd, 0.5);
});

test('a Review with no completed_at has no known cost', async () => {
  const w = world();
  w.run(100); w.review(100, { cost: 0.5, completedAt: null });
  const s = await stateOf(w);
  assert.deepEqual([s.spentUsd, s.unknown], [5, 1]);
});

test('GitHub Enterprise: the /api/v3 path of GITHUB_API_URL is kept for runs, jobs, artifacts and the zip, with or without a trailing slash', async () => {
  for (const base of ['https://ghe.test/api/v3', 'https://ghe.test/api/v3/']) {
    const w = world();
    w.run(100); w.review(100, { cost: 2 });
    const api = createApi({ fetch: w.fetch, base, token: 'tok' });
    const s = await monthState({ api, repo: REPO, workflows: REVIEW_ONLY, runId: 200, runAttempt: 1, budgetUsd: 20, capUsd: 5, nowMs: NOW });
    assert.equal(s.spentUsd, 2);
    const apiCalls = w.calls.filter((c) => !c.url.startsWith('https://dl.test'));
    assert.ok(apiCalls.length >= 4);
    assert.ok(apiCalls.every((c) => c.url.startsWith('https://ghe.test/api/v3/repos/')), apiCalls.map((c) => c.url).join('\n'));
  }
});

test('skipped runs cost no further call', async () => {
  const w = world();
  w.run(100, { conclusion: 'skipped' });
  const s = await stateOf(w);
  assert.equal(s.spentUsd, 0);
  assert.equal(w.calls.length, 1);
});

test('pages are followed by Link', async () => {
  const w = world();
  w.linkPages = 3;
  await stateOf(w);
  assert.equal(w.calls.filter((c) => c.url.includes('/workflows/')).length, 3);
});

test('unreadable: non-2xx, bad JSON, over 10 pages, total_count over 1000 → exit 1 and held kind unreadable', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'budget-'));
  const run = async (mutate) => {
    const w = world(); w.run(100); w.review(100, { cost: 1 }); mutate(w);
    const out = join(dir, `o${Math.random()}`);
    const code = await main({ ...ENV, GITHUB_OUTPUT: out }, { fetch: w.fetch, now: () => NOW });
    const text = readFileSync(out, 'utf8');
    return { code, allowed: /^allowed=(.*)$/m.exec(text)[1], held: parseHeld(/^held=(.*)$/m.exec(text)[1]) };
  };
  const err = (status) => () => ({ status, headers: new Headers(), json: async () => ({}) });
  const r403 = await run((w) => { w.fail = (u) => (u.pathname.endsWith('/runs') ? err(403)() : null); });
  assert.deepEqual([r403.code, r403.allowed, r403.held.kind, r403.held.message], [1, 'false', 'unreadable', 'HTTP 403 listing workflow runs']);
  const bad = await run((w) => { w.fail = (u) => (u.pathname.endsWith('/runs') ? { status: 200, headers: new Headers(), json: async () => { throw new Error('x'); } } : null); });
  assert.equal(bad.held.kind, 'unreadable');
  assert.equal((await run((w) => { w.linkPages = 11; })).held.kind, 'unreadable');
  assert.equal((await run((w) => { w.total = 1001; })).held.kind, 'unreadable');
  assert.equal((await run((w) => { w.fail = (u) => (u.pathname.endsWith('/jobs') ? err(500)() : null); })).code, 1);
});

test('main: allowed writes allowed=true; reached writes the held JSON and exits 0; a bad number writes allowed=false and the setting decision', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'budget-'));
  const w = world(); w.run(100); w.review(100, { cost: 25 });
  const out1 = join(dir, 'a');
  assert.equal(await main({ ...ENV, PR_REVIEW_MONTHLY_BUDGET_USD: '100', GITHUB_OUTPUT: out1 }, { fetch: w.fetch, now: () => NOW }), 0);
  assert.equal(readFileSync(out1, 'utf8'), 'allowed=true\nheld=\n');
  const out2 = join(dir, 'b');
  assert.equal(await main({ ...ENV, GITHUB_OUTPUT: out2 }, { fetch: w.fetch, now: () => NOW }), 0);
  const held = parseHeld(/^held=(.*)$/m.exec(readFileSync(out2, 'utf8'))[1]);
  assert.deepEqual([held.kind, held.spentUsd, held.limitUsd, held.resetsAt], ['reached', 25, 20, '2027-01-01T00:00:00.000Z']);
  const out3 = join(dir, 'c');
  const out4 = join(dir, 'd');
  assert.equal(await main({ ...ENV, PR_REVIEW_MONTHLY_BUDGET_USD: '', GITHUB_OUTPUT: out4 }, { fetch: w.fetch, now: () => NOW }), 1);
  const printed = [];
  t.mock.method(process.stdout, 'write', (s) => { printed.push(String(s)); return true; });
  assert.equal(await main({ ...ENV, PR_REVIEW_MONTHLY_BUDGET_USD: 'abc', GITHUB_OUTPUT: out3 }, { fetch: w.fetch, now: () => NOW }), 1);
  t.mock.restoreAll();
  assert.deepEqual(printed, ['::error::PR review: PR_REVIEW_MONTHLY_BUDGET_USD is not a valid amount. No review was started.\n']);
  const text = readFileSync(out3, 'utf8');
  assert.match(text, /^allowed=false\n/);
  assert.deepEqual(parseHeld(/^held=(.*)$/m.exec(text)[1]), { version: 1, kind: 'setting', name: 'PR_REVIEW_MONTHLY_BUDGET_USD' });
});

test('more than 1000 runs in the month: listed day by day and counted', async () => {
  const w = world();
  w.monthTotal = 1500;
  w.run(100, { created_at: '2026-12-02T00:00:00Z' }); w.review(100, { cost: 4 });
  w.run(101, { created_at: '2026-12-09T00:00:00Z' }); w.review(101, { cost: 6, startedAt: '2026-12-09T01:00:00Z', completedAt: '2026-12-09T03:00:00Z', artifactAt: '2026-12-09T02:00:00Z' });
  const s = await stateOf(w);
  assert.equal(s.spentUsd, 10);
  assert.ok(w.calls.some((c) => c.url.includes('created=2026-12-09..2026-12-09')));
  w.total = 1001;
  await assert.rejects(stateOf(w), /more than 1000 workflow runs on 2026-12-01/);
});

test('a lower planted cost cannot undercount: the largest valid cost of an attempt counts', async () => {
  const w = world();
  w.run(100); w.review(100, { cost: 7, artifactAt: '2026-12-05T02:00:00Z' });
  w.artifacts[100].push({ id: 1009, name: 'pr-review-cost-1', expired: false, created_at: '2026-12-05T03:00:00Z' });
  w.zips['/1009.zip'] = costZip(0);
  assert.equal((await stateOf(w)).spentUsd, 7);
});

test('the zip redirect is fetched without the token', async () => {
  const w = world(); w.run(100); w.review(100, { cost: 2 });
  await stateOf(w);
  const zipCall = w.calls.find((c) => c.url.startsWith('https://dl.test'));
  assert.equal(zipCall.auth, null);
  assert.equal(w.calls.find((c) => c.url.endsWith('/zip')).redirect, 'manual');
  assert.ok(w.calls.filter((c) => c.url.startsWith('https://api.test')).every((c) => c.auth === 'Bearer tok'));
});

test('budgetCheck and parseHeld: the texts, strict shapes', () => {
  const reached = { version: 1, kind: 'reached', spentUsd: 52.1, limitUsd: 50, capUsd: 5, unknown: 1, inProgress: 0, resetsAt: '2027-01-01T00:00:00.000Z' };
  const c = budgetCheck(parseHeld(JSON.stringify(reached)));
  assert.equal(c.title, 'Monthly review budget reached');
  assert.equal(c.summary, 'This month\'s reviews cost $52.10 of the $50.00 monthly budget (PR_REVIEW_MONTHLY_BUDGET_USD). 1 run\'s cost is not known and counts at $5.00. '
    + 'Reviews start again on 2027-01-01 00:00 UTC. To review now, raise the budget and add the trigger label again. Nothing was posted on the pull request.');
  const u = budgetCheck({ version: 1, kind: 'unreadable', message: 'HTTP 403 listing workflow runs' });
  assert.equal(u.title, 'Monthly review budget could not be checked');
  assert.equal(u.summary, 'This month\'s review runs could not be read (HTTP 403 listing workflow runs). No review was started.');
  const setting = budgetCheck(parseHeld(JSON.stringify({ version: 1, kind: 'setting', name: 'PR_REVIEW_MONTHLY_BUDGET_USD' })));
  assert.equal(setting.title, 'PR_REVIEW_MONTHLY_BUDGET_USD is not a valid amount');
  assert.equal(setting.summary, 'PR_REVIEW_MONTHLY_BUDGET_USD is not a valid amount. No review was started.');
  for (const bad of [{ name: 'OTHER' }, { name: 'PR_REVIEW_MONTHLY_BUDGET_USD', extra: 1 }]) {
    assert.throws(() => parseHeld(JSON.stringify({ version: 1, kind: 'setting', ...bad })));
  }
  assert.equal(parseHeld(''), null);
  for (const bad of ['[', '{}', JSON.stringify({ ...reached, extra: 1 }), JSON.stringify({ ...reached, spentUsd: 'x' }), JSON.stringify({ version: 1, kind: 'other' })]) {
    assert.throws(() => parseHeld(bad));
  }
  assert.ok(new BudgetReadError('x') instanceof Error);
});

const allThree = (w, over = {}) => stateOf(w, { workflows: PLUGIN_WORKFLOWS, ...over });

test('review, reply and fix runs of one month add up', async () => {
  const w = world();
  w.run(100); w.review(100, { cost: 3 });
  w.other['pr-review-reply.yml'] = [{ id: 101, created_at: '2026-12-06T00:00:00Z', status: 'completed', conclusion: 'success', run_attempt: 1 }];
  w.review(101, { name: 'Answer', cost: 2 });
  w.other['pr-review-fix.yml'] = [{ id: 102, created_at: '2026-12-07T00:00:00Z', status: 'completed', conclusion: 'success', run_attempt: 1 }];
  w.review(102, { name: 'Resolve', cost: 4 });
  assert.equal((await allThree(w)).spentUsd, 9);
});

test('a workflow file the repository does not have counts 0', async () => {
  const w = world();
  w.run(100); w.review(100, { cost: 3 });
  assert.equal((await allThree(w)).spentUsd, 3);
});

test("the reply workflow's runs are listed with event=workflow_run and its Answer job is counted", async () => {
  const w = world();
  w.other['pr-review-reply.yml'] = [{ id: 101, created_at: '2026-12-06T00:00:00Z', status: 'completed', conclusion: 'success', run_attempt: 1 }];
  w.review(101, { name: 'Answer', cost: 2 });
  w.job(101, { name: 'Decide', startedAt: '2026-12-06T00:10:00Z' });
  assert.equal((await allThree(w)).spentUsd, 2);
  assert.ok(w.calls.some((c) => c.url.includes('/workflows/pr-review-reply.yml/runs?event=workflow_run')));
});

test('a 500 on one file is unreadable', async () => {
  const w = world();
  w.otherStatus['pr-review-reply.yml'] = 500;
  await assert.rejects(allThree(w), /HTTP 500/);
});

test('main needs no GITHUB_WORKFLOW_REF', async () => {
  const w = world();
  w.run(100); w.review(100, { cost: 1 });
  const dir = mkdtempSync(join(tmpdir(), 'budget-ref-'));
  assert.equal(await main({ ...ENV, GITHUB_OUTPUT: join(dir, 'o') }, { fetch: w.fetch, now: () => NOW }), 0);
  assert.match(readFileSync(join(dir, 'o'), 'utf8'), /^allowed=true\n/);
});

const limitHeaders = { 'x-ratelimit-remaining': '0', 'x-ratelimit-resource': 'core', 'x-ratelimit-reset': String(NOW / 1000 + 600) };
const answer = (status, headers = {}) => ({ status, headers: new Headers(headers), json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) });
const runMain = async (w, env = {}) => {
  const out = join(mkdtempSync(join(tmpdir(), 'budget-main-')), 'out');
  const code = await main({ ...ENV, ...env, GITHUB_OUTPUT: out }, { fetch: w.fetch, now: () => NOW });
  const text = readFileSync(out, 'utf8');
  return { code, allowed: /^allowed=(.*)$/m.exec(text)[1], held: parseHeld(/^held=(.*)$/m.exec(text)[1]) };
};
const quiet = (t) => { const printed = []; t.mock.method(process.stdout, 'write', (x) => { printed.push(String(x)); return true; }); return printed; };

test('rate limit: createApi classifies a primary 403, a secondary 429 and leaves a plain 403 unreadable', async () => {
  const api = (res) => createApi({ fetch: async () => res, base: 'https://api.test', token: 't', now: () => NOW });
  const list = (res) => api(res).listAll('/repos/o/r/actions/workflows/x/runs', 'workflow_runs');
  await assert.rejects(list(answer(403, limitHeaders)), (e) => e instanceof BudgetReadError && e.kind === 'limit' && e.limit === 'core' && e.resetsAt === '2026-12-15T12:10:00.000Z');
  await assert.rejects(list(answer(429, { 'retry-after': '60' })), (e) => e.kind === 'limit' && e.limit === 'secondary' && e.resetsAt === '2026-12-15T12:01:00.000Z');
  await assert.rejects(list(answer(403, { ...limitHeaders, 'x-ratelimit-resource': 'BAD resource' })), (e) => e.limit === 'core');
  await assert.rejects(list(answer(403)), (e) => e.kind === 'listing workflow runs' && e.message === 'HTTP 403 listing workflow runs');
});

test('rate limit: main exits 1 with held kind limit and the sentence, and writes no tally', async (t) => {
  const w = world(); w.run(100); w.review(100, { cost: 1 });
  w.fail = (u) => (u.pathname.endsWith('/runs') ? answer(403, limitHeaders) : null);
  const printed = quiet(t);
  const tally = join(mkdtempSync(join(tmpdir(), 'budget-tally-')), 'sub', 'tally.json');
  const r = await runMain(w, { PR_REVIEW_BUDGET_TALLY: tally });
  t.mock.restoreAll();
  const sentence = "GitHub's API rate limit (core) was reached while this month's review runs were read. It opens again at 2026-12-15 12:10 UTC. No review was started.";
  assert.deepEqual([r.code, r.allowed, r.held], [1, 'false', { version: 1, kind: 'limit', limit: 'core', resetsAt: '2026-12-15T12:10:00.000Z' }]);
  assert.deepEqual(printed, [`::error::PR review: ${sentence}\n`]);
  assert.ok(!existsSync(tally));
});

test('budgetCheck and parseHeld: the limit kind has its sentence and a strict shape', () => {
  const held = { version: 1, kind: 'limit', limit: 'secondary', resetsAt: '2026-12-15T12:01:00.000Z' };
  assert.deepEqual(budgetCheck(parseHeld(JSON.stringify(held))), { title: 'GitHub API rate limit reached',
    summary: "GitHub's secondary rate limit was reached while this month's review runs were read. It opens again at 2026-12-15 12:01 UTC. No review was started." });
  for (const bad of [{ extra: 1 }, { limit: 'Core!' }, { resetsAt: 'tomorrow' }]) assert.throws(() => parseHeld(JSON.stringify({ ...held, ...bad })));
});

const goodTally = (over = {}) => ({ version: 1, month: '2026-12', attempts: [{ workflow: FILE, runId: 100, attempt: 1, costUsd: 3 }], ...over });
const asTally = (o) => parseTally(typeof o === 'string' ? o : JSON.stringify(o), { month: '2026-12' });

test('parseTally: a valid tally is returned; every other shape is null', () => {
  assert.deepEqual(asTally(goodTally()), goodTally());
  assert.notEqual(asTally(goodTally({ attempts: [{ workflow: FILE, runId: 1, attempt: 1, costUsd: null }, { workflow: FILE, runId: 1, attempt: 2, costUsd: 1000 }] })), null);
  const at = (over) => goodTally({ attempts: [{ workflow: FILE, runId: 100, attempt: 1, costUsd: 3, ...over }] });
  const bad = [goodTally({ version: 2 }), goodTally({ month: '2026-11' }), goodTally({ extra: 1 }), at({ extra: 1 }), at({ costUsd: 1000.01 }), at({ costUsd: -1 }),
    at({ runId: -5 }), at({ workflow: 'other.yml' }), at({ attempt: 0 }), at({ costUsd: '3' }),
    goodTally({ attempts: [goodTally().attempts[0], goodTally().attempts[0]] }), goodTally({ attempts: 'x' }), '[', 'null',
    JSON.stringify(goodTally({ pad: 'x'.repeat(1024 * 1024) }))];
  for (const b of bad) assert.equal(asTally(b), null, JSON.stringify(b).slice(0, 80));
});

const finished = () => {
  const w = world();
  w.run(100); w.review(100, { cost: 7.5 });
  w.run(101); w.review(101);
  w.run(102, { conclusion: 'skipped' });
  return w;
};

test('monthState with a tally: covered runs make no per-run call and the sums equal a read without one', async () => {
  const first = await stateOf(finished());
  assert.deepEqual(first.tally.attempts, [{ workflow: FILE, runId: 100, attempt: 1, costUsd: 7.5 }, { workflow: FILE, runId: 101, attempt: 1, costUsd: null }]);
  const w = finished();
  const again = await stateOf(w, { tally: first.tally });
  assert.deepEqual([again.spentUsd, again.unknown, again.inProgress], [first.spentUsd, first.unknown, first.inProgress]);
  assert.deepEqual(again.tally, first.tally);
  assert.equal(w.calls.filter((c) => /\/(jobs|artifacts)|zip|dl\.test/.test(c.url)).length, 0);
});

test('monthState with a tally: a run in progress and the current run are not tallied and are read again', async () => {
  const w = world();
  w.run(100, { status: 'in_progress', conclusion: null }); w.review(100, { status: 'in_progress' });
  w.run(200); w.review(200, { cost: 2 });
  const s = await stateOf(w, { tally: { version: 1, month: '2026-12', attempts: [] } });
  assert.deepEqual(s.tally.attempts, []);
  assert.ok(w.calls.some((c) => c.url.includes('/runs/100/jobs')));
});

test('monthState with a tally: a re-run raises run_attempt, the run is read again and the tally gains attempt 2', async () => {
  const w = world();
  w.run(100, { run_attempt: 2 });
  w.review(100, { attempt: 1, cost: 4 });
  w.review(100, { attempt: 2, cost: 3, startedAt: '2026-12-06T01:00:00Z', completedAt: '2026-12-06T03:00:00Z', artifactAt: '2026-12-06T02:00:00Z' });
  const s = await stateOf(w, { tally: { version: 1, month: '2026-12', attempts: [{ workflow: FILE, runId: 100, attempt: 1, costUsd: 4 }] } });
  assert.equal(s.spentUsd, 7);
  assert.deepEqual(s.tally.attempts.map((a) => [a.runId, a.attempt, a.costUsd]), [[100, 1, 4], [100, 2, 3]]);
});

test('monthState with a tally: an entry for a run that is not listed is ignored and dropped', async () => {
  const w = world();
  w.run(100); w.review(100, { cost: 1 });
  const s = await stateOf(w, { tally: { version: 1, month: '2026-12', attempts: [{ workflow: FILE, runId: 999, attempt: 1, costUsd: 50 }] } });
  assert.equal(s.spentUsd, 1);
  assert.deepEqual(s.tally.attempts.map((a) => a.runId), [100]);
});

test('a download error on a cost zip leaves the run out of the tally and counts it at the cap', async () => {
  const w = world(); w.run(100); w.review(100, { cost: 2 });
  w.fail = (u) => (u.pathname.endsWith('/zip') ? answer(500) : null);
  const s = await stateOf(w);
  assert.deepEqual([s.spentUsd, s.unknown, s.tally.attempts], [5, 1, []]);
});

test('a rate limit on a cost zip is the limit sentence, not a cost not known', async (t) => {
  const w = world(); w.run(100); w.review(100, { cost: 2 });
  w.fail = (u) => (u.pathname.endsWith('/zip') ? answer(429, { 'retry-after': '60' }) : null);
  quiet(t);
  const r = await runMain(w);
  t.mock.restoreAll();
  assert.deepEqual([r.code, r.allowed, r.held.kind, r.held.limit], [1, 'false', 'limit', 'secondary']);
});

const DECIDE = PLUGIN_WORKFLOWS[0];
const addTally = (w, { id, runId = id * 10, created = '2026-12-10T00:30:00Z', size = 200, expired = false, body = goodTally(), file = DECIDE.file,
  event = DECIDE.event, repo = REPO, jobName = DECIDE.decide, start = '2026-12-10T00:00:00Z', end = '2026-12-10T01:00:00Z', raw } = {}) => {
  (w.tallies ||= []).push({ id, name: TALLY_NAME, expired, created_at: created, size_in_bytes: size, workflow_run: { id: runId } });
  (w.runInfo ||= {})[runId] = { path: `.github/workflows/${file}`, event, repository: { full_name: repo } };
  w.jobs[runId] = [{ name: jobName, started_at: start, completed_at: end }, { name: 'Evidence', started_at: '2026-12-10T01:00:01Z', completed_at: '2026-12-10T02:00:00Z' }];
  w.zips[`/${id}.zip`] = zip('tally.json', raw ?? JSON.stringify(body));
};
const lookup = (w) => findTally({ api: createApi({ fetch: w.fetch, base: 'https://api.test', token: 'tok' }), repo: REPO, nowMs: NOW });

test('findTally: accepted inside the deciding job of either plugin workflow', async () => {
  const w = world(); addTally(w, { id: 1 });
  assert.deepEqual(await lookup(w), goodTally());
  const reply = PLUGIN_WORKFLOWS.find((e) => e.file === 'pr-review-reply.yml');
  const r = world(); addTally(r, { id: 2, file: reply.file, event: reply.event, jobName: reply.decide });
  assert.deepEqual(await lookup(r), goodTally());
  const edge = world(); addTally(edge, { id: 3, created: '2026-12-10T01:00:00Z' });
  assert.deepEqual(await lookup(edge), goodTally());
});

test('findTally: rejected when not made by the deciding job, in the repository, this month and within size', async () => {
  const cases = {
    'made after the deciding job ended (PR code)': { created: '2026-12-10T01:00:01Z' },
    'made before it started': { created: '2026-12-09T23:59:59Z' },
    'another workflow': { file: 'other.yml' },
    'the fix workflow': { file: 'pr-review-fix.yml', event: 'workflow_run', jobName: 'Resolve' },
    'another event': { event: 'pull_request' },
    'another repository': { repo: 'x/y' },
    'a job of another name': { jobName: 'Evidence' },
    'a job still running': { end: null },
    'a wrong shape': { raw: '{}' },
    'another month': { body: goodTally({ month: '2026-11' }) },
    'over 1 MiB': { size: 1024 * 1024 + 1 },
    'expired': { expired: true },
  };
  for (const [name, over] of Object.entries(cases)) {
    const w = world(); addTally(w, { id: 1, ...over });
    assert.equal(await lookup(w), null, name);
    if (over.size) assert.ok(!w.calls.some((c) => c.url.endsWith('/zip')), 'no download');
  }
});

test('findTally: the next newest is tried, at most three, and a failed lookup means no tally', async () => {
  const w = world();
  addTally(w, { id: 1, created: '2026-12-10T00:30:00Z', body: goodTally({ attempts: [{ workflow: FILE, runId: 5, attempt: 1, costUsd: 1 }] }) });
  addTally(w, { id: 2, runId: 20, created: '2026-12-11T00:30:00Z', start: '2026-12-11T00:00:00Z', end: '2026-12-11T01:00:00Z', raw: '{}' });
  assert.equal((await lookup(w)).attempts[0].runId, 5);
  const four = world();
  for (const id of [1, 2, 3, 4]) addTally(four, { id, created: `2026-12-1${id}T00:30:00Z`, start: `2026-12-1${id}T00:00:00Z`, end: `2026-12-1${id}T01:00:00Z`, raw: id === 1 ? JSON.stringify(goodTally()) : '{}' });
  assert.equal(await lookup(four), null);
  assert.ok(!four.calls.some((c) => c.url.endsWith('/runs/10')));
  assert.equal(await lookup(world()), null);
  const gone = world(); addTally(gone, { id: 1 }); delete gone.runInfo[10];
  assert.equal(await lookup(gone), null);
});

test('findTally: a rate limit while looking rejects with kind limit', async () => {
  const w = world(); addTally(w, { id: 1 });
  w.fail = (u) => (/\/runs\/10$/.test(u.pathname) ? answer(403, limitHeaders) : null);
  await assert.rejects(lookup(w), (e) => e.kind === 'limit');
});

test('main: allowed and reached write a tally in a missing folder; a setting error and an unreadable list write none', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'budget-tally-'));
  const w = finished();
  const a = join(dir, 'a', 'tally.json');
  await runMain(w, { PR_REVIEW_MONTHLY_BUDGET_USD: '100', PR_REVIEW_BUDGET_TALLY: a });
  assert.deepEqual(asTally(readFileSync(a, 'utf8')).attempts.map((x) => x.runId), [100, 101]);
  const b = join(dir, 'b', 'tally.json');
  assert.equal((await runMain(w, { PR_REVIEW_MONTHLY_BUDGET_USD: '12', PR_REVIEW_BUDGET_TALLY: b })).held.kind, 'reached');
  assert.notEqual(asTally(readFileSync(b, 'utf8')), null);
  const c = join(dir, 'c.json');
  await runMain(w, { PR_REVIEW_MONTHLY_BUDGET_USD: 'abc', PR_REVIEW_BUDGET_TALLY: c });
  const bad = finished(); bad.fail = (u) => (u.pathname.endsWith('/runs') ? answer(500) : null);
  await runMain(bad, { PR_REVIEW_BUDGET_TALLY: c });
  assert.ok(!existsSync(c));
});

test('100 ended reviews in the tally and one new: fewer than 15 calls, the same answer as with no tally', async () => {
  const w = world();
  for (let id = 1; id <= 100; id++) { w.run(id); w.review(id, { cost: 1 }); }
  const file = join(mkdtempSync(join(tmpdir(), 'budget-count-')), 'tally.json');
  const env = { PR_REVIEW_MONTHLY_BUDGET_USD: '1000', PR_REVIEW_BUDGET_TALLY: file };
  await runMain(w, env);
  const made = asTally(readFileSync(file, 'utf8'));
  assert.equal(made.attempts.length, 100);
  addTally(w, { id: 9001, runId: 150, body: made });
  w.run(101); w.review(101, { cost: 2 });
  w.calls.length = 0;
  const withTally = await runMain(w, { PR_REVIEW_MONTHLY_BUDGET_USD: '1000' });
  assert.ok(w.calls.length < 15, `${w.calls.length} calls`);
  assert.ok(w.calls.some((c) => c.url.endsWith('/zip')));
  const saved = w.tallies; w.tallies = undefined;
  w.calls.length = 0;
  const without = await runMain(w, { PR_REVIEW_MONTHLY_BUDGET_USD: '1000' });
  assert.ok(w.calls.length > 300);
  assert.deepEqual(withTally, without);
  const tight = await runMain(w, { PR_REVIEW_MONTHLY_BUDGET_USD: '102' });
  w.tallies = saved;
  assert.deepEqual(await runMain(w, { PR_REVIEW_MONTHLY_BUDGET_USD: '102' }), tight);
  assert.equal(tight.held.spentUsd, 102);
});

test('two tallies, the newer missing a run the older holds: the result is the same as with no tally', async () => {
  const w = world();
  w.run(100); w.review(100, { cost: 3 }); w.run(101); w.review(101, { cost: 4 });
  const older = goodTally({ attempts: [{ workflow: FILE, runId: 100, attempt: 1, costUsd: 3 }, { workflow: FILE, runId: 101, attempt: 1, costUsd: 4 }] });
  addTally(w, { id: 1, body: older });
  addTally(w, { id: 2, runId: 20, created: '2026-12-11T00:30:00Z', start: '2026-12-11T00:00:00Z', end: '2026-12-11T01:00:00Z' });
  const env = { PR_REVIEW_MONTHLY_BUDGET_USD: '7' };
  const using = await runMain(w, env);
  w.tallies = undefined;
  assert.deepEqual(using, await runMain(w, env));
  assert.equal(using.held.spentUsd, 7);
});

test('main: a GITHUB_WORKFLOW_REF outside PLUGIN_WORKFLOWS exits 1 with the workflow decision and makes no call', async (t) => {
  const w = world(); w.run(100); w.review(100, { cost: 1 });
  const printed = quiet(t);
  const r = await runMain(w, { GITHUB_WORKFLOW_REF: 'o/r/.github/workflows/review.yml@refs/heads/main' });
  t.mock.restoreAll();
  const sentence = 'This review runs from review.yml, but the monthly budget counts only pr-review.yml, pr-review-reply.yml and pr-review-fix.yml, so no review was started.';
  assert.deepEqual([r.code, r.allowed, r.held], [1, 'false', { version: 1, kind: 'workflow', file: 'review.yml' }]);
  assert.deepEqual(printed, [`::error::PR review: ${sentence}\n`]);
  assert.equal(w.calls.length, 0);
  const ok = await runMain(w, { GITHUB_WORKFLOW_REF: 'o/r/.github/workflows/pr-review-reply.yml@refs/heads/main' });
  assert.deepEqual([ok.code, ok.allowed], [0, 'true']);
});

test('a reply or fix run in progress whose Answer or Resolve has not started counts 0; a review run counts at the cap', async () => {
  const w = world();
  w.other['pr-review-reply.yml'] = [{ id: 100, created_at: '2026-12-06T00:00:00Z', status: 'in_progress', conclusion: null, run_attempt: 1 }];
  w.other['pr-review-fix.yml'] = [{ id: 101, created_at: '2026-12-07T00:00:00Z', status: 'in_progress', conclusion: null, run_attempt: 1 }];
  assert.deepEqual([(await allThree(w, { runId: 200 })).spentUsd, (await allThree(w, { runId: 200 })).inProgress], [0, 0]);
  const review = world();
  review.run(100, { status: 'in_progress', conclusion: null });
  const s = await allThree(review, { runId: 200 });
  assert.deepEqual([s.spentUsd, s.inProgress], [5, 1]);
});

test('budgetCheck and parseHeld: the workflow kind has its sentence and a strict shape', () => {
  const held = { version: 1, kind: 'workflow', file: 'review.yml' };
  assert.deepEqual(budgetCheck(parseHeld(JSON.stringify(held))), { title: 'Workflow file not counted by the budget',
    summary: 'This review runs from review.yml, but the monthly budget counts only pr-review.yml, pr-review-reply.yml and pr-review-fix.yml, so no review was started.' });
  for (const bad of [{ extra: 1 }, { file: 'a/b.yml' }, { file: '' }, { file: 3 }]) assert.throws(() => parseHeld(JSON.stringify({ ...held, ...bad })));
});
