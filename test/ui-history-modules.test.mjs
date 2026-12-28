import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage, LOST } from './helpers/fake-host.mjs';
import { createHistoryCache } from '../ui/public/history/history-cache.mjs';
import { createRetainedWork } from '../ui/public/history/retained-work.mjs';
import { createSavedActions } from '../ui/public/history/saved-actions.mjs';

const page = usePage({ beforeEach, afterEach });
const REC = { id: 'p1', projectKey: 'k1', projectDir: '/w/site', title: 'Fix it', status: 'done' };

test('the saved runs: the newest load wins, a failed one keeps the rows, an empty answer empties the cache', async () => {
  const cacheOf = () => { const state = {}; const localStorage = page.window.localStorage; const d = page.deps({ state, localStorage, inRunsView: () => true }); return { c: createHistoryCache({ host: {}, deps: d.deps }), state, asked: d.names }; };
  const a = cacheOf(); const b = cacheOf();
  let release; const held = new Promise((r) => { release = r; });
  page.answers['GET /api/history'] = async () => { await held; return { pipelines: [{ ...REC, id: 'old' }] }; };
  const first = a.c.loadHistoryView();
  page.answers['GET /api/history'] = { pipelines: [REC], ghAvailable: true };
  await a.c.loadHistoryView();
  release(); await first;
  assert.deepEqual([a.c.historyAll.map((r) => r.id), a.state.ghAvailable, a.c.historySeen], [['p1'], true, true]);
  assert.deepEqual([b.c.historyAll, b.c.historySeen], [[], false], 'the other cache asked nothing and knows nothing');
  const token = page.sent('POST').at(-1)[1].token;
  const news = (of, url) => a.c.onHistoryPr({ token: of, items: [{ id: 'p1', projectKey: 'k1', pr: { url } }] });
  news(token, 'new'); news(token - 1, 'old');
  assert.equal(a.c.historyAll[0].pr.url, 'new', 'what an earlier load asked for changes nothing');
  page.answers['GET /api/history'] = LOST;
  await a.c.loadHistoryView({ force: true });
  assert.equal(a.c.historyAll.length, 1, 'the rows stay when the connection drops');
  await b.c.loadHistoryView({ force: true });
  assert.ok(b.c.historyError);
  a.c.dropHistoryRun(REC);
  assert.deepEqual([a.c.historyAll.length, page.window.localStorage.length], [0, 0], 'the last run is not kept for the next start');
  a.c.resetHistoryReload?.();
});

test('kept work: what was not merged back names the branch and the way by hand; a discard asks and forgets', async () => {
  page.body('<div id="toasts"></div><button id="b">Discard</button>');
  const of = (yes) => ({ m: createRetainedWork(page.deps({ state: {}, historyCache: { historyAll: [] }, confirmModal: async () => yes, histDetailState: null })) });
  const a = of(true); const no = of(false);
  const text = a.m.mergeBackText({ ...REC, projectName: 'Site', mergeBack: { members: [{ merged: false, branch: 'fix', source: 'main', reason: 'main moved' }] } });
  assert.match(text, /Site.*\bfix\b/);
  const p = { ...REC, retainedWork: { kind: 'worktree' } };
  await no.m.discardRetainedWorktree(page.$('#b'), p, () => {});
  assert.equal(page.calls.length, 0);
  page.answers['POST /api/runs/p1/discard-worktree'] = { remaining: 1, warnings: ['busy'] };
  await a.m.discardRetainedWorktree(page.$('#b'), p, () => assert.fail('it is still there'));
  assert.deepEqual([p.retainedWork.kind, page.$('#b').disabled], ['worktree', false]);
  page.answers['POST /api/runs/p1/discard-worktree'] = { remaining: 0 };
  let gone = 0;
  await a.m.discardRetainedWorktree(page.$('#b'), p, () => { gone += 1; });
  assert.deepEqual([p.retainedWork, gone], [null, 1]);
});

test('Archive on the run page: the server hears that the person was told; one it knows better about is asked again', async () => {
  const asked = []; let answer = true;
  const historyCache = { historyAll: [] };
  const d = page.deps({ confirmModal: async (x) => { asked.push(x.message); return answer; }, historyCache });
  const { archiveRunFlow } = createSavedActions({ host: {}, deps: d.deps });
  let gone = 0;
  const press = (rec, run = { status: 'done' }) => {
    page.body('<div id="toasts"></div><button id="b"><span class="hd-btn-label">Archive</span></button>');
    return archiveRunFlow({ btn: page.$('#b'), rec, run, onGone: () => { gone += 1; } });
  };
  const paths = () => page.calls.filter((c) => c.method === 'DELETE').map((c) => ['unapplied', 'uncommitted'].filter((kind) => c.url.includes(`&${kind}=1`)).join());
  page.answers['DELETE /api/runs/p1'] = {};
  await press(REC);
  assert.deepEqual([asked.length, paths(), gone], [1, [''], 1], 'nothing is lost');
  historyCache.historyAll = [{ ...REC, status: 'done', unappliedCopy: true }];
  await press(REC);
  assert.deepEqual([asked.length, paths().at(-1), gone], [2, 'unapplied', 2]);
  assert.notEqual(asked[1], asked[0], 'the question tells the loss');

  historyCache.historyAll = [];
  const why = 'Changes in /r/repos/k1 were never committed. Archive deletes them for good.';
  const refused = { status: 409, body: { error: why, code: 'UNAPPLIED_CHANGES', lost: ['uncommitted'] } };
  for (const [name, last, want] of [['it asks again with the loss named', {}, 1], ['once: a second refusal is an error', refused, 0]]) {
    asked.length = 0; page.calls.length = 0; gone = 0;
    page.answers['DELETE /api/runs/p1'] = (call) => (call.url.includes('uncommitted=1') ? last : refused);
    await press(REC);
    assert.deepEqual([asked.length, paths(), gone], [2, ['', 'uncommitted'], want], name);
    assert.ok(asked.at(-1).includes(why), 'the reason of the server is in the question');
  }
  assert.equal(page.$('#b').disabled, false);
  historyCache.historyAll = [{ ...REC, status: 'done', unappliedCopy: true }];
  asked.length = 0; page.calls.length = 0;
  page.answers['DELETE /api/runs/p1'] = (call) => (call.url.includes('uncommitted=1') ? {} : refused);
  await press(REC);
  assert.deepEqual([asked.length, paths()], [2, ['unapplied', 'unapplied,uncommitted']]);
  answer = false; page.calls.length = 0;
  await press(REC);
  assert.deepEqual([paths(), page.$('#b').disabled], [[], false]);
});

