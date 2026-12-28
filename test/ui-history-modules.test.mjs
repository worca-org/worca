import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { held, usePage, LOST } from './helpers/fake-host.mjs';
import { UNREACHABLE_READ } from '../ui/public/action-errors.mjs';
import { checkRows } from './helpers/rows.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';
import { CREATE_PR_FAILED } from '../src/shared/ship-words.mjs';
import { createHistoryCache, HISTORY_PR_TIMEOUT_MS } from '../ui/public/history/history-cache.mjs';
import { createDiffTab, gitOnlyResults } from '../ui/public/history/diff-tab.mjs';
import { createPrEligible } from '../ui/public/history/pr-eligible.mjs';
import { createShipIt, crossRepoHint } from '../ui/public/history/ship-it.mjs';
import { createShipItGroup } from '../ui/public/history/ship-it-group.mjs';
import { createPublishDialog } from '../ui/public/history/publish-dialog.mjs';
import { createRetainedWork } from '../ui/public/history/retained-work.mjs';
import { createDetailPr, setMergePill } from '../ui/public/history/detail-pr.mjs';
import { baseCheckStale, createBaseCheckItem } from '../ui/public/history/base-check-item.mjs';
import { createCostPopover } from '../ui/public/history/cost-popover.mjs';
import { createDetailHead } from '../ui/public/history/detail-head.mjs';
import { createSavedActions, hdPauseOf } from '../ui/public/history/saved-actions.mjs';
import { createSavedTabs, hdAwayOthers, hdChecks } from '../ui/public/history/saved-tabs.mjs';
import { createHistoryDetail, hdHash, historyRunUrl, parseHistDetailParam } from '../ui/public/history/history-detail.mjs';
import { createDetailTabs } from '../ui/public/run-page/detail-tabs.mjs';

const page = usePage({ beforeEach, afterEach });
const REC = { id: 'p1', projectKey: 'k1', projectDir: '/w/site', title: 'Fix it', status: 'done' };
const titles = () => [...page.document.querySelectorAll('#toasts .toast')].map((t) => t.textContent);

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
  page.answers['GET /api/history'] = LOST;
  await a.c.loadHistoryView({ force: true });
  assert.equal(a.c.historyAll.length, 1, 'the rows stay when the connection drops');
  await b.c.loadHistoryView({ force: true });
  assert.match(b.c.historyError, /could not be reached/);
  a.c.dropHistoryRun(REC);
  assert.deepEqual([a.c.historyAll.length, page.window.localStorage.length], [0, 0], 'the last run is not kept for the next start');
  a.c.resetHistoryReload?.();
});

test('the saved runs: a row changed in place gives the lists new arrays before anything repaints', async () => {
  const state = {}; const seen = [];
  const listed = () => cache.historyAll;
  const d = page.deps({ state, localStorage: page.window.localStorage, inRunsView: () => true,
    hdSyncPr: (_key, id, row) => seen.push(['hdSyncPr', id, row?.pr, listed()]), updateNavCounts: () => seen.push(['updateNavCounts', listed()]) });
  const cache = createHistoryCache({ host: {}, deps: d.deps });
  const ws = { ...REC, id: 'w1', target: 'workspace', members: [{ memberKey: 'api' }] };
  page.answers['GET /api/history'] = (call) => ({ pipelines: call.url.includes('archived') ? [{ ...REC, id: 'gone' }] : [{ ...REC }, { ...REC, id: 'p2' }, ws] });
  page.answers['POST /api/history/pr'] = {};
  await cache.loadHistoryView({ force: true }); await cache.loadHistoryArchived();
  const [first, archived] = [cache.historyAll, cache.historyArchived];
  cache.historyRowsEdited();
  assert.notEqual(cache.historyAll, first); assert.notEqual(cache.historyArchived, archived);
  assert.ok(cache.historyAll.every((r, i) => r === first[i]), 'the rows are the same objects');

  let before = cache.historyAll; seen.length = 0;
  cache.patchHistoryPr({ projectKey: 'k1', id: 'p1', pr: { state: 'OPEN', url: 'u' } });
  assert.deepEqual([seen[0][0], seen[0][2].state], ['hdSyncPr', 'OPEN']);
  assert.notEqual(seen[0][3], before, 'a pull request found');
  before = cache.historyAll;
  cache.patchHistoryPr({ projectKey: 'k1', id: 'nobody', pr: null });
  assert.equal(cache.historyAll, before, 'no row was changed');

  seen.length = 0;
  cache.onHistoryPr({ token: cache.historyLoadToken, done: true, items: [] });
  assert.deepEqual(seen.map((x) => x.slice(0, 3)).slice(0, 2), [['hdSyncPr', 'p2', null], ['hdSyncPr', 'w1', null]], 'only the rows still open are settled');
  assert.equal(cache.historyAll[2].members[0].pr, null);
  assert.ok(seen.every((x) => x.at(-1) !== before), 'the rest have none');
  before = cache.historyAll;
  cache.onHistoryPr({ token: cache.historyLoadToken, done: true, items: [] });
  assert.equal(cache.historyAll, before, 'nothing was left to settle');
});

const runsOf = (host = {}) => createHistoryCache({ host, deps: page.deps({ state: {}, localStorage: page.window.localStorage, inRunsView: () => true }).deps });

test('the saved runs: a stored list that is no JSON does not stop History, the list of the server is shown', async () => {
  page.window.localStorage.setItem('worca-cc.history.cache.v1', '{"v":2,"pipelines":[{"id"');
  page.answers['GET /api/history'] = { pipelines: [REC] };
  const cache = runsOf();
  await cache.loadHistoryView();
  assert.deepEqual(cache.historyAll.map((r) => r.id), ['p1']);
});

test('the saved runs: while a new list is out, a run the old list leaves out is not called gone', async () => {
  page.answers['GET /api/history'] = { pipelines: [REC] };
  page.answers['GET /api/history?archived=1'] = { pipelines: [] };
  const cache = runsOf();
  await cache.loadHistoryView(); await cache.loadHistoryArchived();
  assert.equal(cache.savedRunStanding('p2', 'k1'), 'gone');
  const [answer, release] = held({ pipelines: [REC, { ...REC, id: 'p2' }] });
  page.answers['GET /api/history'] = answer;
  const load = cache.loadHistoryView({ force: true });
  assert.equal(cache.savedRunStanding('p2', 'k1'), 'unknown');
  release(); await load;
  assert.equal(cache.savedRunStanding('p2', 'k1'), 'listed');
});

test('the saved runs: when the last pull request answer never comes, the runs settle after a while and the list is no longer busy', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const runsList = page.document.createElement('div');
  page.answers['GET /api/history'] = { pipelines: [REC] };
  page.answers['POST /api/history/pr'] = { ok: true };
  const cache = runsOf({ runsList });
  const shown = () => [cache.historyAll[0].pr, runsList.getAttribute('aria-busy')];
  await cache.loadHistoryView();
  t.mock.timers.tick(HISTORY_PR_TIMEOUT_MS - 1);
  assert.deepEqual(shown(), [undefined, 'true']);
  t.mock.timers.tick(1);
  assert.deepEqual(shown(), [null, 'false']);
});

const API = { memberKey: 'api', affected: true, survived: true, branch: 'fix', sourceBranch: 'main' };
test('a workspace run offers Create PR once the pull request lookup is over, also when no answer named its repository', async () => {
  const { histCanShip } = createPrEligible(page.deps({ state: { ghAvailable: true } }));
  page.answers['GET /api/history'] = { pipelines: [{ ...REC, target: 'workspace', members: [API] }] };
  page.answers['POST /api/history/pr'] = {};
  const cache = runsOf();
  const over = (...items) => cache.onHistoryPr({ token: cache.historyLoadToken, done: true, items });
  const offered = () => histCanShip(cache.historyAll[0]);
  await cache.loadHistoryView();
  assert.equal(offered(), false, 'the lookup is out');
  over({ projectKey: 'k1', id: 'p1', pr: null });
  assert.equal(offered(), true, 'the answer named the run only');
  await cache.loadHistoryView({ force: true });
  assert.deepEqual([cache.historyAll[0].pr, offered()], [null, false], 'read again: the run keeps what is known, its repository does not');
  over();
  assert.equal(offered(), true);
});

test('the Diff tab: folder repositories leave the counts of a mixed run; each page has its own comment layer', () => {
  const res = { summary: { filesNew: 3, linesAdded: 9 }, perProject: { git: { summary: { filesNew: 1, linesAdded: 4 } }, dir: { summary: { filesNew: 2, linesAdded: 5 } } } };
  const out = gitOnlyResults(res, ['dir']);
  assert.deepEqual([Object.keys(out.perProject), out.summary.filesNew, out.summary.linesAdded, res.summary.filesNew], [['git'], 1, 4, 3]);
  assert.equal(gitOnlyResults(res, []), res);
  let reads = 0;
  const a = createDiffTab(page.deps()); const b = createDiffTab(page.deps());
  a.hdCommentState = { reload: () => { reads += 1; } };
  b.pokeOpenDiffTab();
  assert.equal(reads, 0, 'no comment layer is open there');
  a.pokeOpenDiffTab();
  assert.equal(reads, 1);
});

test('who can get a pull request, and the Push of a run on its source branch', async () => {
  const of = (state = {}) => createPrEligible(page.deps({ state: { ghAvailable: true, syncChips: { k1: { remote: '' } }, ...state }, syncBar: { syncChipsLoaded: true } }));
  const a = of(); const none = of({ ghAvailable: false });
  const run = { ...REC, survived: true, branch: 'fix', sourceBranch: 'main' };
  await checkRows([
    ['its branch is there', run, true, true], ['its branch is gone', { ...run, survived: false }, false, false],
    ['a PR is open', { ...run, pr: { url: 'u', state: 'open' } }, true, false], ['a closed PR', { ...run, pr: { url: 'u', state: 'CLOSED' } }, true, true],
    ['merged back into its source', { ...run, sameAsSource: true, mergeBack: { merged: true } }, false, false],
    ['not merged back', { ...run, sameAsSource: true, mergeBack: { merged: false } }, true, true],
    ['nobody looked yet for the pull request of a repository', { ...REC, target: 'workspace', pr: null, members: [{ ...API, pr: null }, { ...API, memberKey: 'web' }] }, true, false],
  ].map(([name, p, eligible, ship]) => ({ name, run: () => assert.deepEqual([a.histPrEligible(p), a.histCanShip(p)], [eligible, ship]) })));
  assert.equal(none.histPrEligible(run), false, 'no host is reachable');
  assert.equal(a.recHasNoRemote(REC), true);
  page.body('<div id="toasts"></div><div id="hist-detail"><button class="hd-push"></button></div>');
  const btn = page.$('.hd-push');
  const own = { ...run, sameAsSource: true, mergeBack: { merged: true } };
  assert.equal(a.paintHdPush(page.document, own), true);
  assert.equal(btn.hidden, false);
  page.answers['POST /api/push'] = { status: 409, body: { error: 'the remote moved' } };
  await a.pushSourceFlow(btn, own);
  assert.deepEqual([btn.disabled, btn.textContent, btn.title], [false, 'Push failed', 'Push failed: the remote moved']);
  page.answers['POST /api/push'] = { remote: 'origin' };
  await a.pushSourceFlow(btn, own);
  assert.equal(btn.disabled, true, 'nothing left to push');
});

test('Push on a page that was drawn twice sends one push for one click', async () => {
  page.body('<div id="toasts"></div><div id="hist-detail"><button class="hd-push"></button></div>');
  const { paintHdPush } = createPrEligible(page.deps({ state: {} }));
  const own = { ...REC, branch: 'fix', sourceBranch: 'main', sameAsSource: true, mergeBack: { merged: true } };
  paintHdPush(page.document, own); paintHdPush(page.document, own);
  page.answers['POST /api/push'] = { remote: 'origin' };
  page.click(page.$('.hd-push')); await page.settle();
  assert.equal(page.sent('POST').length, 1);
});

test('Create PR: a run with no project opens nothing, a pull request across repositories says so', async () => {
  const of = () => createShipIt(page.deps({ historyCache: { historyAll: [] }, histCanShip: () => false }));
  const a = of(); const b = of();
  assert.equal((await a.openShipItFor({ id: 'p1' })).opened, false);
  let closed = 0; a.shipItClose = () => { closed += 1; };
  b.closeShipItModal(); assert.equal(closed, 0);
  a.closeShipItModal(); assert.equal(closed, 1);
  a.pendingShipIt = { id: 'p1' };
  assert.equal(b.pendingShipIt, null);
  const modal = page.body('<div id="m"><h2 class="shipit-title"></h2><button class="shipit-ok"></button></div>').firstElementChild;
  a.setShipItLabel(modal, 'Create draft PR');
  assert.deepEqual([modal.getAttribute('aria-label'), page.$('h2').textContent, page.$('button').textContent], Array(3).fill('Create draft PR'));
  const remotes = [{ name: 'me', owner: 'me', slug: 'me/x' }, { name: 'origin', slug: 'org/x', forge: 'github' }, { name: 'az', slug: 'z/x', forge: 'azure' }];
  assert.equal(crossRepoHint(remotes, 'me', 'origin', 'fix', 'main'), 'Cross-repo: me:fix → org/x main');
  assert.match(crossRepoHint(remotes, 'me', 'az', 'fix', 'main'), /not supported yet. Push to az\./);
  assert.equal(crossRepoHint(remotes, 'me', 'me', 'fix', 'main'), '');
});

test('Create PR of a group: a target that could not be read says why, and the button comes back', async () => {
  page.body('<div id="toasts"></div><button id="b">Ship</button>');
  const of = () => createShipItGroup(page.deps({ state: {}, shipIt: {}, historyCache: { historyAll: [] } }));
  const a = of(); const b = of();
  page.answers['GET /api/pr/remotes'] = LOST;
  const row = { groupKind: 'chain', members: [{ pipelineId: 'p1', projectKey: 'k1' }], pr: {}, id: 't:1' };
  const press = a.groupShip(row, null, page.$('#b'));
  const other = b.groupShip(row, null, page.$('#b'));
  await Promise.all([press, other]);
  assert.ok(titles().some((t) => t.includes(CREATE_PR_FAILED) && t.includes(UNREACHABLE_READ)), titles().join('\n'));
  assert.equal(page.$('#b').hasAttribute('aria-busy'), false);
  assert.equal(page.$('#b').disabled, false);
});

const SINGLE = { ...REC, branch: 'fix', sourceBranch: 'main', survived: true };
const GROUP = { groupKind: 'user', groupId: 'g1', title: 'Two runs', members: [{ position: 1, projectKey: 'k1' }, { position: 2, projectKey: 'k1' }] };
function shipDialogs(known = {}) {
  page.body(readIndexHtml());
  const { deps } = page.deps({
    state: {}, historyCache: { historyAll: [] }, histDetailState: null, ...known, get shipIt() { return one; },
    setShipItLabel: (...a) => one.setShipItLabel(...a), resetShipItDesc: (...a) => one.resetShipItDesc(...a),
    shipItBaseRecheck: (...a) => group.shipItBaseRecheck(...a), openShipItWsModal: (...a) => group.openShipItWsModal(...a),
  });
  const one = createShipIt({ deps });
  const group = createShipItGroup({ deps });
  const q = (sel) => page.$('#shipit-modal').querySelector(sel);
  return { one, group, q, shown: () => !page.$('#shipit-modal').classList.contains('hidden') };
}

test('Create PR of a group, opened after a run got its pull request: Cancel works', async () => {
  const { one, group, q, shown } = shipDialogs();
  page.answers['POST /api/pr'] = { url: 'https://x/pull/1', mergeable: 'MERGEABLE' };
  one.openShipItModal({ ...SINGLE }, {});
  page.click(q('.shipit-ok')); await page.settle();
  assert.equal(shown(), false, 'the pull request of the run was created');
  await group.groupShip(GROUP, null);
  assert.equal(shown(), true);
  q('.shipit-cancel').click();
  assert.equal(shown(), false);
  await page.settle();
});

test('Create PR of a group, opened after a run: no Try it first of that run', async () => {
  const { one, group, q } = shipDialogs({ paintShipItTry: (modal) => {
    const btn = modal.querySelector('.shipit-try-btn'); btn.hidden = false; btn.onclick = () => assert.fail('the run was checked out');
  } });
  one.openShipItModal({ ...SINGLE }, {});
  assert.equal(q('.shipit-try-btn').hidden, false);
  page.click(q('.shipit-cancel'));
  await group.groupShip(GROUP, null);
  assert.equal(q('.shipit-try-btn').hidden, true);
  page.click(q('.shipit-try-btn'));
  await page.settle();
});

test('Create PR of a group: a check of the run opened before that lands late says nothing in it', async () => {
  let landed;
  const { one, group, q } = shipDialogs({ baseCheckStale: () => true, baseCheckReady: () => true, baseAutoCheck: () => new Promise((r) => { landed = r; }) });
  const data = {};
  one.openShipItModal({ ...SINGLE }, data);
  page.click(q('.shipit-cancel'));
  await group.groupShip(GROUP, null);
  data.state = { branch: { baseCheck: { base: 'main', status: 'conflicts', at: '2026-01-01T00:00:00Z' } } };
  landed(true); await page.settle();
  assert.equal(q('.shipit-basecheck').hidden, true, q('.shipit-basecheck').textContent);
});

const twoRepos = () => ({ ...REC, target: 'workspace', members: [{ ...API, name: 'api', pr: null }, { ...API, memberKey: 'web', name: 'web', pr: null }] });
test('Create PR of a workspace, closed while a pull request is created: that one is still linked and shown on its run', async () => {
  const seen = [];
  const { group, q, shown } = shipDialogs({ patchHistoryPr: (x) => seen.push([x.id, x.pr.url]) });
  const [answer, release] = held({ url: 'https://x/pull/1' });
  page.answers['POST /api/pr'] = answer;
  page.answers['POST /api/pr/crosslink'] = {};
  group.openShipItWsModal(twoRepos(), {});
  page.click(q('.shipit-ok'));
  page.click(q('.shipit-cancel'));
  assert.equal(shown(), false);
  release(); await page.settle();
  assert.deepEqual(page.sent('POST').map(([url]) => url), ['/api/pr', '/api/pr/crosslink']);
  assert.deepEqual(seen, [['p1', 'https://x/pull/1']]);
});

test('Create PR of a workspace, closed before a refusal comes: the dialog of the run opened next stays as it is', async () => {
  const { one, group, q, shown } = shipDialogs();
  const [answer, release] = held({ status: 422, body: { error: 'nothing to merge' } });
  page.answers['POST /api/pr'] = answer;
  group.openShipItWsModal(twoRepos(), {});
  page.click(q('.shipit-ok'));
  page.click(q('.shipit-cancel'));
  one.openShipItModal({ ...SINGLE, id: 'p2' }, {});
  const before = q('.shipit-card').textContent;
  release(); await page.settle();
  assert.deepEqual([shown(), q('.shipit-card').textContent], [true, before]);
});

const PUBLISH = '<div id="toasts"></div><div id="s"><button class="hd-publish" hidden></button><span class="hd-published" hidden></span></div>'
  + '<div id="publish-modal" class="hidden"><div class="publish-card"><div class="publish-repos"></div><button class="publish-cancel"></button><button class="publish-ok"></button></div></div>';
test('Publish branch: offered for local commits only; a lost push never says it failed for sure', async () => {
  page.body(PUBLISH);
  const of = () => createPublishDialog(page.deps({ hdCurrentRecord: (r) => r, hdRunOf: (r) => r }));
  const a = of(); const b = of();
  const s = page.$('#s'); const btn = page.$('.hd-publish');
  page.answers['GET /api/runs/p1/publish'] = { members: [{ branch: 'fix', state: 'unpublished' }] };
  await a.paintHdPublish(s, REC, {});
  assert.deepEqual([btn.hidden, btn.textContent, s._headPublish.state], [false, 'Publish branch', 'unpublished']);
  await b.paintHdPublish(s, { ...REC, status: 'running' }, {});
  assert.equal(btn.hidden, true, 'a run that still works publishes nothing');
  a.openPublishModal(s, REC, {}, [{ branch: 'fix', state: 'unpublished' }]);
  page.answers['POST /api/runs/p1/publish'] = LOST;
  page.click(page.$('.publish-ok')); await page.settle();
  assert.match(page.$('.publish-card').textContent, /It may not have been published.*1 of 1 branch may not have been pushed/s);
  assert.equal(page.$('#publish-modal').classList.contains('hidden'), false);
  page.answers['POST /api/runs/p1/publish'] = { remote: 'origin', branch: 'fix' };
  page.click(page.$('.publish-ok')); await page.settle();
  assert.equal(page.$('#publish-modal').classList.contains('hidden'), true);
});

test('Publish branch: an older answer that comes last offers no push that is done', async () => {
  page.body(PUBLISH);
  const { paintHdPublish } = createPublishDialog(page.deps({ hdCurrentRecord: (r) => r, hdRunOf: (r) => r }));
  const s = page.$('#s');
  const [answer, release] = held({ members: [{ branch: 'fix', state: 'unpublished' }] });
  page.answers['GET /api/runs/p1/publish'] = answer;
  const older = paintHdPublish(s, REC, {});
  page.answers['GET /api/runs/p1/publish'] = { members: [{ branch: 'fix', state: 'published', remote: 'origin' }] };
  await paintHdPublish(s, REC, {});
  release(); await older;
  assert.deepEqual([page.$('.hd-publish').hidden, page.$('.hd-published').textContent], [true, 'Published to origin/fix']);
});

test('kept work: what was not merged back names the branch and the way by hand; a discard asks and forgets', async () => {
  page.body('<div id="toasts"></div><button id="b">Discard</button>');
  const of = (yes) => { const d = page.deps({ state: {}, historyCache: { historyAll: [] }, confirmModal: async () => yes, histDetailState: null }); return { m: createRetainedWork(d), asked: d.names }; };
  const a = of(true); const no = of(false);
  const text = a.m.mergeBackText({ ...REC, projectName: 'Site', mergeBack: { members: [{ merged: false, branch: 'fix', source: 'main', reason: 'main moved' }] } });
  assert.match(text, /Site: main moved\. The work is on fix\./);
  const p = { ...REC, retainedWork: { kind: 'worktree' } };
  await no.m.discardRetainedWorktree(page.$('#b'), p, () => {});
  assert.equal(page.calls.length, 0);
  page.answers['POST /api/runs/p1/discard-worktree'] = { remaining: 1, warnings: ['busy'] };
  await a.m.discardRetainedWorktree(page.$('#b'), p, () => assert.fail('it is still there'));
  assert.deepEqual([p.retainedWork.kind, page.$('#b').disabled, page.$('#b').textContent], ['worktree', false, 'Discard']);
  page.answers['POST /api/runs/p1/discard-worktree'] = { remaining: 0 };
  let gone = 0;
  await a.m.discardRetainedWorktree(page.$('#b'), p, () => { gone += 1; });
  assert.deepEqual([p.retainedWork, gone, a.asked().filter((n) => ['historyRowsEdited', 'writeHistoryCache', 'paintHistory'].includes(n))], [null, 1, ['historyRowsEdited', 'writeHistoryCache', 'paintHistory']]);
});

test('a local copy that was discarded: the run is asked again what it offers', async () => {
  page.body('<div id="toasts"></div><button id="b">Discard</button>');
  const asked = [];
  const { releaseCheckoutFlow } = createRetainedWork(page.deps({ historyCache: { historyAll: [] }, histDetailState: null, confirmModal: async () => true,
    actionsRunUrl: (id, what) => `/api/runs/${id}${what}`, refreshActionsModel: (id) => asked.push(id) }));
  page.answers['DELETE /api/runs/p1/checkout'] = { patches: [] };
  await releaseCheckoutFlow(page.$('#b'), REC, { projectKey: 'k1' });
  assert.deepEqual(asked, ['p1']);
});

test('the pull request block paints the open run only', () => {
  page.body('<div id="s"><div class="hd-pr-repo" data-member-key="api"><span class="hist-merge"></span></div></div>');
  const of = (id) => createDetailPr(page.deps({ histDetailState: id ? { id, key: 'k1', record: { ...REC, id }, screen: page.$('#s') } : null, hdRunOf: (r) => r }));
  const rows = [{ member: { memberKey: 'api' }, mergeable: 'CONFLICTING' }];
  of('p2').paintWsMergePills(REC, rows); of(null).paintWsMergePills(REC, rows);
  assert.equal(page.$('.hist-merge').textContent, '');
  of('p1').paintWsMergePills(REC, rows);
  assert.equal(page.$('.hist-merge').textContent, 'conflicts');
  setMergePill(page.$('.hist-merge'), null, 'x');
  assert.equal(page.$('.hist-merge').textContent, 'merge: checking…');
});

test('the check against the source branch: asked once per open, and not while the run is still settling', async () => {
  const now = new Date().toISOString();
  await checkRows([
    ['never checked', null, null, true], ['just checked', { at: now }, null, false], ['an old check', { at: '2020-01-01T00:00:00Z' }, null, true],
    ['pushed another head since', { at: now, headSha: 'a' }, { at: new Date(Date.now() + 1000).toISOString(), sha: 'b' }, true],
    ['pushed the head it checked', { at: now, headSha: 'a' }, { at: new Date(Date.now() + 1000).toISOString(), sha: 'a' }, false],
  ].map(([name, rec, published, want]) => ({ name, run: () => assert.equal(baseCheckStale(rec, published), want) })));
  page.body('<div id="s"><div class="hd-base-check"><ul class="hd-base-members"></ul></div></div>');
  let live = { status: 'done', settled: false };
  const of = () => createBaseCheckItem(page.deps({ hdPipelineRun: () => live, hdCurrentRecord: (r) => r, hdRunOf: (r) => r, histDetailState: null }));
  const a = of(); const b = of();
  const data = { state: { status: 'done', branch: { feature: 'fix' } } };
  a.hdBaseAutoFor = 'p1';
  a.paintHdBase(page.$('#s'), REC, data);
  assert.equal(page.calls.length, 0, 'the server still finishes the run');
  live = null; page.answers['POST /api/runs/p1/base-check'] = { members: [] };
  b.paintHdBase(page.$('#s'), REC, data);
  assert.equal(page.calls.length, 0, 'the other page did not open this run');
  a.paintHdBase(page.$('#s'), REC, data); a.paintHdBase(page.$('#s'), REC, data);
  await page.settle();
  assert.equal(page.calls.length, 1);
});

test('the cost panel opens from its button and closes on a click outside and on a page change', () => {
  page.body('<div class="hd-header"><span><button class="cost-bd-btn"></button></span><div class="cost-pop" hidden></div></div><p>x</p>');
  createCostPopover().wire();
  const pop = page.$('.cost-pop');
  page.click(page.$('.cost-bd-btn')); assert.equal(pop.hidden, false);
  page.click(page.$('p')); assert.equal(pop.hidden, true);
  page.click(page.$('.cost-bd-btn')); page.window.dispatchEvent(new page.window.Event('hashchange')); assert.equal(pop.hidden, true);
});

test('the head of a saved run reads the live run of this tab, unless History already knows it ended', () => {
  const head = createDetailHead(page.deps({ HD_RESUMABLE: new Set(['paused']) }));
  assert.deepEqual(head.hdShownStatus(null, 'done'), { status: 'done' });
  assert.deepEqual(head.hdShownStatus({ status: 'running' }, 'paused'), { status: 'running' });
  assert.deepEqual(head.hdShownStatus({ status: 'paused' }, 'stopped'), { status: 'stopped' });
  assert.deepEqual(head.hdShownStatus({ status: 'paused', resumePending: true }, 'paused'), { status: 'paused', resumePending: true });
  const bare = createDetailHead(page.deps({ HD_RESUMABLE: new Set() }));
  assert.deepEqual(bare.hdShownStatus({ status: 'paused' }, 'stopped'), { status: 'stopped' });
  assert.deepEqual(bare.hdShownStatus({ status: 'interrupted' }, 'done'), { status: 'done' });
  assert.deepEqual(bare.hdShownStatus({ status: 'pausing' }, 'stopped'), { status: 'pausing' }, 'live on the server: its own frames come');
});

test('the head of a saved run: when the harnesses are read after the run was stopped, it stays a stopped run', () => {
  page.body(readIndexHtml());
  const screen = page.$('#hist-detail-tpl').content.firstElementChild;
  const open = { screen, data: { state: { status: 'paused', pauseReason: 'usage_limit', limitEngine: 'claude' } }, record: { ...REC, status: 'paused' } };
  let read;
  const { paintHdLive } = createDetailHead(page.deps({ histDetailState: open, HD_RESUMABLE: new Set(['paused']), SCHEDULE_REFUSED_PAUSE: new Set(), hdPauseOf,
    hdPipelineRun: () => null, hdLiveRun: () => null, hdResumeReason: () => ({}), readyFor: (_pause, onLoad) => { read = onLoad; return null; } }));
  const says = () => [screen.querySelector('.hd-sic').title, screen.querySelector('.hd-stop').disabled];
  paintHdLive(screen, open.record, open.data);
  assert.deepEqual(says(), ['Paused', false]);
  open.record = { ...REC, status: 'stopped' };
  paintHdLive(screen, open.record, open.data);
  read();
  assert.deepEqual(says(), ['Stopped', true]);
});

test('Archive asks once and only a run the server archived leaves the page', async () => {
  page.body('<div id="toasts"></div><button id="b"><span class="hd-btn-label">Archive</span></button>');
  const of = () => { const d = page.deps({ confirmModal: async () => { questions += 1; return true; }, historyCache: {}, readLastRun: () => ({ pipelineId: 'p1' }), latestPipelineRun: () => ({ status: 'done' }) }); return { m: createSavedActions({ host: {}, deps: d.deps }), asked: d.names }; };
  let questions = 0; const a = of(); const b = of();
  page.answers['DELETE /api/runs/p1'] = { status: 409, body: { error: 'still running' } };
  const flow = (x, onGone) => x.m.archiveRunFlow({ btn: page.$('#b'), rec: REC, onGone });
  await flow(a, () => assert.fail('it was refused'));
  assert.ok(!a.asked().includes('dropHistoryRun'));
  assert.equal(page.$('#b').disabled, false);
  page.answers['DELETE /api/runs/p1'] = {};
  questions = 0;
  let gone = 0; await Promise.all([flow(b, () => { gone += 1; }), flow(b, () => { gone += 1; })]);
  assert.deepEqual([questions, gone], [1, 1], 'a second press while it is still asking does nothing');
  assert.deepEqual(['dropHistoryRun', 'forgetLastRun', 'paintHistory'].filter((n) => !b.asked().includes(n)), []);
  assert.equal(a.m.hdLiveRun(REC), null, 'a finished run is not live');
});

test('Archive on the run page says that Folder changes nobody applied are deleted, until they are settled', async () => {
  page.body('<div id="toasts"></div><button id="b"><span class="hd-btn-label">Archive</span></button>');
  const LOST_LINE = 'Changes that were not applied to your folder are deleted for good.';
  const row = { ...REC, workMode: 'folder', unappliedCopy: true, changes: { state: 'pending', counts: { added: 1 } } };
  const ws = { ...REC, id: 'w1', target: 'workspace', unappliedCopy: true, members: ['a', 'b'].map((memberKey) => ({ memberKey, workMode: 'folder', ...(memberKey === 'a' ? { changes: { state: 'pending' } } : {}) })) };
  const historyCache = { historyAll: [row, ws] };
  const said = [];
  const d = page.deps({ confirmModal: async (x) => { if (x.confirmLabel === 'Discard') return true; said.push(x.message.includes(LOST_LINE)); return false; }, historyCache, runs: new Map(), state: {}, histDetailState: null });
  const { archiveRunFlow } = createSavedActions({ host: {}, deps: d.deps });
  const { folderDiscardFlow } = createRetainedWork({ host: {}, deps: d.deps });
  page.answers['POST /api/runs/p1/discard'] = page.answers['POST /api/runs/w1/discard'] = {};
  const press = async (rec, run) => { await archiveRunFlow({ btn: page.$('#b'), rec, run }); return said.at(-1); };
  assert.equal(await press(row, { status: 'done' }), true);
  await folderDiscardFlow({ pipelineId: 'p1', total: 1 });
  assert.equal(await press(row, { status: 'done' }), false, 'settled in this tab, before the list is read again');
  await folderDiscardFlow({ pipelineId: 'w1', memberKey: 'a', total: 1 });
  assert.equal(await press(ws, { status: 'done' }), true, 'the other member was never listed');
  await folderDiscardFlow({ pipelineId: 'w1', memberKey: 'b', total: 1 });
  assert.equal(await press(ws, { status: 'done' }), false);
  const live = { status: 'done', branch: { workMode: 'folder', copyDir: '/r/copy', changes: { state: 'pending' } } };
  assert.equal(await press({ ...REC, id: 'p9' }, live), true, 'the list has no row of it yet');
});

test('Archive on the run page: the server hears that the person was told; one it knows better about is asked again', async () => {
  const said = []; const asked = []; let answer = true;
  const historyCache = { historyAll: [] };
  const d = page.deps({ confirmModal: async (x) => { asked.push(x.message); said.push([/(deleted|deletes them) for good/.test(x.message), x.focus]); return answer; }, historyCache });
  const { archiveRunFlow } = createSavedActions({ host: {}, deps: d.deps });
  let gone = 0;
  const press = (rec, run = { status: 'done' }) => {
    page.body('<div id="toasts"></div><button id="b"><span class="hd-btn-label">Archive</span></button>');
    return archiveRunFlow({ btn: page.$('#b'), rec, run, onGone: () => { gone += 1; } });
  };
  const paths = () => page.calls.filter((c) => c.method === 'DELETE').map((c) => ['unapplied', 'uncommitted'].filter((kind) => c.url.includes(`&${kind}=1`)).join());
  page.answers['DELETE /api/runs/p1'] = {};
  await press(REC);
  assert.deepEqual([said, paths(), gone], [[[false, undefined]], [''], 1], 'nothing is lost');
  historyCache.historyAll = [{ ...REC, status: 'done', unappliedCopy: true }];
  await press(REC);
  assert.deepEqual([said.at(-1), paths().at(-1), gone], [[true, 'cancel'], 'unapplied', 2]);
  await press({ ...REC, id: 'p1' }, { status: 'interrupted' });
  assert.equal(said.at(-1)[1], 'cancel', 'so is a run that could still resume');

  historyCache.historyAll = [];
  const why = 'Changes in /r/repos/k1 were never committed. Archive deletes them for good.';
  const refused = { status: 409, body: { error: why, code: 'UNAPPLIED_CHANGES', lost: ['uncommitted'] } };
  for (const [name, last, want] of [['it asks again with the loss named', {}, 1], ['once: a second refusal is an error', refused, 0]]) {
    said.length = 0; page.calls.length = 0; gone = 0;
    page.answers['DELETE /api/runs/p1'] = (call) => (call.url.includes('uncommitted=1') ? last : refused);
    await press(REC);
    assert.deepEqual([said, paths(), gone], [[[false, undefined], [true, 'cancel']], ['', 'uncommitted'], want], name);
    assert.ok(asked.at(-1).includes(`\n\n${why}`), 'in the words of the server, which knows what it is');
  }
  assert.equal(page.$('#b').disabled, false);
  historyCache.historyAll = [{ ...REC, status: 'done', unappliedCopy: true }];
  said.length = 0; page.calls.length = 0;
  page.answers['DELETE /api/runs/p1'] = (call) => (call.url.includes('uncommitted=1') ? {} : refused);
  await press(REC);
  assert.deepEqual([said, paths()], [[[true, 'cancel'], [true, 'cancel']], ['unapplied', 'unapplied,uncommitted']]);
  assert.ok(asked.at(-1).includes(`\n\n${why}`) && !asked.at(-2).includes(why));
  answer = false; page.calls.length = 0;
  await press(REC);
  assert.deepEqual([paths(), page.$('#b').disabled], [[], false]);
});

test('Archive of a run without a project says that its files are nowhere else', async () => {
  page.body('<div id="toasts"></div><button id="b"><span class="hd-btn-label">Archive</span></button>');
  const rec = { ...REC, projectKey: 'no-project-00000000', projectDir: null, unappliedCopy: true };
  const said = [];
  const d = page.deps({ confirmModal: async (x) => { said.push(x.message); return false; }, historyCache: { historyAll: [rec] } });
  const { archiveRunFlow } = createSavedActions({ host: {}, deps: d.deps });
  await archiveRunFlow({ btn: page.$('#b'), rec, run: { status: 'done' } });
  assert.match(said[0], /\n\nThe files this run made are only in its own folder\. They are deleted for good\./);
  assert.doesNotMatch(said[0], /your folder/);
});

test('Archive on the run page: a late refusal asks no second question once the person left the run or another question is open', async () => {
  const refused = { status: 409, body: { error: 'The run holds changes', code: 'UNAPPLIED_CHANGES', lost: ['unapplied'] } };
  for (const [name, meanwhile] of [
    ['the page was left', () => page.$('#b').remove()],
    ['another dialog is open', () => page.$('#toasts').insertAdjacentHTML('afterend', '<div class="viewer-modal"></div>')],
  ]) {
    page.body('<div id="toasts"></div><button id="b"><span class="hd-btn-label">Archive</span></button>');
    let asked = 0;
    const d = page.deps({ confirmModal: async () => { asked += 1; return true; }, historyCache: { historyAll: [] } });
    const { archiveRunFlow } = createSavedActions({ host: {}, deps: d.deps });
    page.calls.length = 0;
    page.answers['DELETE /api/runs/p1'] = () => { meanwhile(); return refused; };
    await archiveRunFlow({ btn: page.$('#b'), rec: REC, run: { status: 'done' } });
    assert.deepEqual([asked, page.calls.filter((c) => c.method === 'DELETE').length], [1, 1], name);
    assert.match(page.$('#toasts').textContent, /Could not archive the run/, name);
    assert.equal(!!page.$('#toasts .toast-act'), !!page.$('#b'), `${name}: Retry presses the button, so it is offered while there is one`);
  }
});

test('the tabs of a saved run: questions nobody answered in the form are shown apart', () => {
  assert.deepEqual(hdAwayOthers({ awayAnswers: [{ kind: 'clarify', choice: 'a' }, { kind: 'clarify', choice: null }, { kind: 'gate', choice: 'go' }, null] }).length, 2);
  assert.deepEqual(hdChecks({ perProject: { api: { keyThingsToCheck: [{ text: 'x', location: 'a.js' }, { text: 'y' }] } } }).map((c) => c.location), ['api: a.js', 'api']);
  assert.deepEqual(hdChecks(null), []);
  const sec = page.body('<section></section>').firstElementChild;
  let disposed = 0;
  sec.innerHTML = '<div class="hd-cl-form"></div>'; sec.firstElementChild.__askForm = { dispose: () => { disposed += 1; } };
  createSavedTabs(page.deps({ hdMarkdown: { isReady: () => false }, hdRunOf: () => ({}) })).buildHdClarify(sec, REC, {});
  assert.equal(disposed, 1, 'a form still loading is let go before the tab is drawn again');
});

test('the address of a saved run; leaving one page closes its run and not the run of the other', () => {
  assert.deepEqual(parseHistDetailParam('workspaces/w1/p1/details/logs'), { projectKey: 'workspaces/w1', id: 'p1', workspace: true, mode: 'details', tab: 'logs' });
  assert.equal(parseHistDetailParam('p1'), null);
  assert.equal(hdHash({ projectKey: 'k1', id: 'p1' }, 'details', 'logs'), 'history/k1/p1/details/logs');
  page.body(['a', 'b'].map((k) => `<div id="shell-${k}" class="detail-open"><div id="detail-${k}"><p>open</p></div></div>`).join(''));
  const of = (k) => createHistoryDetail({ host: { histShell: page.$(`#shell-${k}`), histDetail: page.$(`#detail-${k}`) },
    deps: page.deps({ historyCache: { historyAll: [REC] }, localStorage: page.window.localStorage, diffTab: {},
      runsSlide: { slider: () => null, list: () => null, hold() {} } }).deps });
  const a = of('a'); of('b');
  assert.equal(a.histDetailState, null);
  assert.equal(a.hdCurrentRecord(REC), REC, 'nothing is open: the row stands in');
  a.destroy();
  assert.deepEqual([page.$('#shell-a').classList.contains('detail-open'), page.$('#detail-a').children.length], [false, 0]);
  assert.deepEqual([page.$('#shell-b').classList.contains('detail-open'), page.$('#detail-b').children.length], [true, 1]);
  assert.equal(titles().length, 0);
});

const SAVED = { state: { status: 'done', steps: [], subAgents: [] }, results: null, clarify: { questions: [], answers: [] }, reviews: [], stepQuestions: [], artifacts: [] };
function savedPage(rows, known = {}) {
  page.body(`${readIndexHtml()}<div id="shell"><div id="detail"></div></div>`);
  for (const r of rows) page.answers[`GET ${historyRunUrl(r.id, r)}`] ??= SAVED;
  return createHistoryDetail({ host: { histShell: page.$('#shell'), histDetail: page.$('#detail') },
    deps: page.deps({ historyCache: { historyAll: rows }, localStorage: page.window.localStorage, diffTab: {}, shipIt: {},
      runsSlide: { slider: () => null, list: () => null, hold() {} }, hdFolderMembers: () => [], ...known }).deps });
}

test('a run opened to ship: the pull request facts of the click are said to have changed the row before its header is drawn', async () => {
  const row = { ...REC };
  const seen = [];
  const detail = savedPage([row], { shipIt: { pendingShipIt: { id: 'p1', projectKey: 'k1' } },
    historyRowsEdited: () => seen.push(['edited', row.pr]), histPrEligible: () => { seen.push(['drawn', row.pr]); return true; } });
  detail.routeHistoryDetail('k1/p1');
  await page.settle();
  assert.deepEqual(seen, [['drawn', undefined], ['edited', null], ['drawn', null]]);
});

test('a run opened to ship opens no dialog when it has a pull request by now, or when one of its repositories may have one', async () => {
  const { histCanShip } = createPrEligible(page.deps({ state: { ghAvailable: true } }));
  const space = () => ({ ...REC, target: 'workspace', members: [{ ...API }, { ...API, memberKey: 'web' }] });
  await checkRows([
    ['nothing speaks against it', { ...SINGLE }, {}, true],
    ['merged since the click', { ...SINGLE, pr: { url: 'u', state: 'MERGED' } }, {}, false],
    ['the click knew every repository', space(), { memberPrs: { api: null, web: null } }, true],
    ['the click did not know one repository', space(), { memberPrs: { api: null } }, false],
  ].map(([name, row, clicked, opens]) => ({ name, run: async () => {
    const opened = [];
    savedPage([row], { histCanShip, openShipItModal: (r) => opened.push(r.id), shipIt: { pendingShipIt: { id: 'p1', projectKey: 'k1', ...clicked } } }).routeHistoryDetail('k1/p1');
    await page.settle();
    assert.deepEqual(opened, opens ? ['p1'] : []);
  } })));
});

test('the page of a saved run: the late answer of the run opened before does not take its place', async () => {
  const rows = [REC, { ...REC, id: 'p2', title: 'Other' }];
  const [answer, release] = held(SAVED);
  page.answers['GET /api/history/k1/p1'] = answer;
  const detail = savedPage(rows);
  detail.routeHistoryDetail('k1/p1');
  detail.routeHistoryDetail('k1/p2');
  await page.settle();
  release(); await page.settle();
  assert.equal(detail.hdCurrentRecord().id, 'p2', 'what Archive would take');
});

test('the page of a saved run opened by its address: Archive names the run as the row that came later does, in the words of its kind', async () => {
  const rows = []; const asked = [];
  page.answers['GET /api/history/k1/p1'] = SAVED;
  const detail = savedPage(rows, { confirmModal: async (x) => { asked.push(x.message); return false; } });
  detail.routeHistoryDetail('k1/p1');
  await page.settle();
  rows.push({ ...REC, workMode: 'none' });
  detail.refreshHdFromRow();
  page.click(page.$('#detail .hd-archive')); await page.settle();
  assert.match(asked[0], /^Fix it\n\n.* The files it made /);
});

test('the page of a saved run: a tab opened after a newer row came shows that row', async () => {
  const { initDetailTabs, detailTabsOf } = createDetailTabs();
  const row = (state) => ({ ...REC, workMode: 'folder', changes: { state } });
  const rows = [row('pending')];
  page.answers['GET /api/history/k1/p1'] = { ...SAVED, state: { ...SAVED.state, workMode: 'folder' } };
  const detail = savedPage(rows, { initDetailTabs, detailTabsOf, buildChangesTab: (sec, { changes }) => { sec.textContent = changes.state; } });
  detail.routeHistoryDetail('k1/p1');
  await page.settle();
  rows[0] = row('applied');
  detail.refreshHdFromRow();
  page.click(page.$('#detail .hd-tab[data-sec="changes"]'));
  assert.equal(page.$('#detail .hd-sec[data-sec="changes"]').textContent, 'applied');
});

test('Archive of an interrupted run that could still resume opens on Cancel; one that cannot resume does not', async () => {
  const asked = [];
  const d = page.deps({ confirmModal: async (x) => { asked.push([x.focus, /can't be resumed afterwards/.test(x.message)]); return false; }, historyCache: { historyAll: [] } });
  const { archiveRunFlow } = createSavedActions({ host: {}, deps: d.deps });
  for (const run of [{ status: 'interrupted' }, { status: 'interrupted', resumable: false }, { status: 'done' }]) {
    page.body('<div id="toasts"></div><button id="b"><span class="hd-btn-label">Archive</span></button>');
    await archiveRunFlow({ btn: page.$('#b'), rec: REC, run });
  }
  assert.deepEqual(asked, [['cancel', true], [undefined, false], [undefined, false]]);
});
