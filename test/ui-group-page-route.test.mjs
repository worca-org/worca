// test/ui-group-page-route.test.mjs — runs redesign slice 4 (D16): #feature/:id and #group/:id render the group page
// (ui/public/group-page.mjs) into the feature page's section, for features, user
// groups and Run-after chains; its Decisions tab (D15) and its Ship for a user group (D6).
import { test, before, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { runPageOn } from './helpers/run-page-boot.mjs';
import { confirmDialog, cancelDialog } from './helpers/confirm-modal.mjs';
import { REPLAY_FRAMES } from './helpers/run-states.mjs';
import { SIXTEEN_RUN_LINKS } from './helpers/shape-sixteen-runs.mjs';
import { applyFlags } from '../ui/public/flags.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { _resetAnswerer } from '../ui/public/answerer.mjs';
import { featureOf, routeRows, labelValue, visiblePrimaries } from './helpers/shape-overview-card.mjs';
import { reviewFix } from './helpers/shape-working-states.mjs';
import { whenLabel } from '../ui/public/runs-list.mjs';

const member = (i) => ({ position: i, title: `Slice ${i}`, pipelineId: `p${i}`, ticketId: null, status: 'done', pr: null, ticket: null, adhoc: false, after: null });
const GROUPS = { groups: [
  { id: 'feat_1', kind: 'feature', title: 'Run tags', projectKey: null, planning: null, members: [member(1), member(2)], cost: { usd: 1.5, byPipeline: {} } },
  { id: 'g_1', kind: 'user', title: 'Hotfixes', projectKey: null, planning: null, members: [member(3), member(4)], cost: { usd: 0, byPipeline: {} } },
] };
const FEATURE = { id: 'feat_1', title: 'Run tags', projectKey: 'acme', status: 'active', approveEach: false, total: 2, done: 2, halted: null,
  open: false, replacedBy: null, replan: null, ship: { ready: true, mode: null, prUrl: null, suggested: 'one', linesAdded: 10 }, slices: [] };
const json = (b, s = 200) => Promise.resolve(new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } }));
const handler = (url) => (url.startsWith('/api/run-groups') ? json(GROUPS)
  : url.startsWith('/api/shape/features/feat_1') ? json(FEATURE)
  : url.startsWith('/api/shape/features/') ? json({ error: 'unknown feature' }, 404) : null);
// The app loads its run groups at boot and again on each reset: no groups then (a failed load keeps the groups it
// holds); each test's own come with boot()'s run-groups-changed. A feature view an earlier test left mounted reloads
// on the reset too, so the feature answers are the file's.
const app = useSharedApp({ before, beforeEach, after }, { fetchHandler: (url) => (url.startsWith('/api/run-groups') ? json({ groups: [] }) : handler(url)) });
const bootApp = runPageOn(app);
// The shared app keeps the Ship dialog: a test that leaves it open closes here, so the next test opens its own.
afterEach(async () => {
  const modal = globalThis.document?.getElementById('shipit-modal');
  if (!modal || modal.classList.contains('hidden')) return;
  modal.querySelector('.shipit-cancel')?.click();
  await new Promise((r) => setTimeout(r, 0));
});

async function boot(fetchHandler = handler) {
  const ctx = await bootApp({ fetchHandler });
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({ type: 'hello', runs: [] });
  ctx.dispatch({ type: 'run-groups-changed' });   // the shared app loaded its groups at boot: this test's answer now
  await ctx.settle();
  return ctx;
}
// Run 3 (D1): the group page renders inside the Runs pane.
const pageOf = (ctx) => ctx.window.document.querySelector('#runs-pane #group-detail');

/** A ready small-runs feature of `slices` for the flag-on cases; `over` goes into ship.smallRuns. */
const smallBoot = (slices, over = {}) => {
  const acceptance = { items: [], agreed: [], entries: [], covered: [], ready: true, marked: 0, total: 0 };
  // The server sends a Care line with every small-runs ledger; the Ship card (these cases' Create PR) reads it.
  const care = { choice: "Balanced · Worca's pick", outcome: null, line: "Effort: Balanced · Worca's pick" };
  const smallRuns = { confirmed: [], owned: [], waiting: [], blocked: false, reason: null, met: { met: 0, total: 0 }, care, base: 'main', order: [], ...over };
  return boot((url) => (url.startsWith('/api/pr/remotes') ? json({ ok: true, chain: ['main'], remotes: [], defaults: {} })
    : url.startsWith('/api/shape/features/feat_1') ? json({ ...FEATURE, total: slices.length, done: slices.length, slices,
      ship: { ...FEATURE.ship, acceptance, smallRuns } }) : handler(url)));
};
/** Overview card (slice 4): in the feature layout the status head holds no control, and the Pull request row of "Where
 *  the work is" replaces its PR slot. */
const headControls = (ctx) => [...pageOf(ctx).querySelectorAll('.gpage-card .rd-sheet-head :is(button, [role="button"], [data-rd-cta])')];
const prRow = (ctx) => [...pageOf(ctx).querySelectorAll('.gpage-card .gpage-route .rd-route-row')]
  .find((r) => r.querySelector('.rd-route-place')?.textContent === 'Pull request');
const prRowText = (ctx) => prRow(ctx)?.querySelector('.rd-route-second').textContent;
/** The Ship card's Create PR on the Requirements tab (null while the card offers none). */
const shipCreate = (ctx) => pageOf(ctx).querySelector('.gpage-panel[data-tab="requirements"] [data-ship-card] [data-act="ship-create"]');
/** A marked feature with the flag on: its one Create PR is the Ship card's. */
const openDialog = async (ctx) => {
  assert.deepEqual(headControls(ctx), [], 'the feature layout\'s head holds no button');
  ctx.go('feature/feat_1/requirements');
  await ctx.settle(10);
  shipCreate(ctx).click();
  await ctx.settle(10);
  const modal = ctx.window.document.getElementById('shipit-modal');
  assert.equal(modal.classList.contains('hidden'), false);
  return { one: modal.querySelector('.shipit-prs input[value="one"]'), stacked: modal.querySelector('.shipit-prs input[value="stacked"]'),
    why: modal.querySelector('.shipit-prs-one-why'), more: modal.querySelector('.shipit-prs-stacked-label') };
};

// First in the file on purpose: onFlagChange listeners are shared by every app boot, so a live toggle is tested before any
// other app instance exists.
test('small runs, flag on: the line offers One, follows a live Labs toggle, and the dialog enables One', async () => {
  const ctx = await smallBoot([1, 2].map((i) => ({ index: i, pipelineId: `p${i}`, pr: null })));
  applyFlags({ shaperSmallRuns: true }, ctx.window.document);
  ctx.go('feature/feat_1');
  await ctx.settle(6);
  const line = () => pageOf(ctx).querySelector('.gpage-ship').textContent;
  assert.equal(line(), 'Merge in order 1 → 2, or ship as one PR');
  applyFlags({ shaperSmallRuns: false }, ctx.window.document);
  await ctx.settle(6);
  assert.equal(line(), 'Merge in order 1 → 2', 'turned off on the open page');
  applyFlags({ shaperSmallRuns: true }, ctx.window.document);
  await ctx.settle(6);
  assert.equal(line(), 'Merge in order 1 → 2, or ship as one PR', 'and on again');
  const d = await openDialog(ctx);
  assert.deepEqual([d.one.disabled, d.stacked.disabled, d.why.hidden], [false, false, true]);
});

test('#feature/:id for an existing feature renders the group page (Runs tab first)', async () => {
  const ctx = await boot();
  ctx.go('feature/feat_1');
  await ctx.settle(6);
  const gp = pageOf(ctx).querySelector('.gpage');
  assert.ok(gp, 'the group page rendered');
  assert.ok(ctx.window.document.querySelector('#runs-pane[data-kind="group"]'), 'the pane shows the group page');
  assert.equal(gp.querySelector('.gpage-title').textContent, 'Run tags');
  assert.equal(gp.querySelector('.kind-chip').textContent, 'Feature');   // run 3 (D7): the group's kind
  assert.equal(gp.querySelector('.rd-tab[aria-selected="true"]').dataset.tab, 'runs');
  assert.equal(gp.querySelector('.gpage-ship').textContent, 'Merge in order 1 → 2, or ship as one PR');
  ctx.go('feature/feat_1/overview');
  await ctx.settle(6);
  const view = gp.querySelector('.gpage-panel[data-tab="overview"] .shape-feature');
  assert.ok(view, 'Overview hosts the Shaper view');
  ctx.dispatch({ type: 'run-groups-changed' });                  // a reload repaints the page
  await ctx.settle(6);
  assert.equal(gp.querySelector('.gpage-panel[data-tab="overview"] .shape-feature'), view, 'a repaint never remounts the Shaper view');
});

test('Shaper requirements s3: the header Create PR follows the ledger lock; a shape-feature frame unlocks it', async () => {
  const ledger = (marked) => ({ items: [], agreed: [{ id: 'R-po-1' }, { id: 'R-ux-1' }], entries: [], covered: [], ready: marked === 2, marked, total: 2 });
  let acceptance = ledger(0);
  const ctx = await boot((url) => (url.startsWith('/api/shape/features/feat_1')
    ? json({ ...FEATURE, ship: { ...FEATURE.ship, acceptance } }) : handler(url)));
  ctx.go('feature/feat_1');
  await ctx.settle(6);
  const cta = () => pageOf(ctx).querySelector('.gpage-card .rd-pr-slot [data-rd-cta]');
  assert.ok(cta(), 'the header has its Create PR');
  assert.equal(cta().disabled, true, 'locked while requirements are unmarked');
  assert.equal(cta().classList.contains('btn-primary'), false, 'not primary while locked');
  assert.equal(cta().title, 'Mark every requirement before you create the PR · 2 left');
  acceptance = ledger(2);
  ctx.dispatch({ type: 'shape-feature', id: 'feat_1' });
  await ctx.settle(6);
  assert.equal(cta().disabled, false, 'every requirement marked: enabled');
  assert.equal(cta().classList.contains('btn-primary'), true, 'and primary again');
  ctx.go('feature/feat_1/overview');                              // the Overview view's own refetch carries the lock
  await ctx.settle(6);
  acceptance = ledger(1);
  ctx.dispatch({ type: 'shape-feature', id: 'feat_1' });
  await ctx.settle(6);
  assert.equal(cta().disabled, true, 'a mark taken back elsewhere locks it again');
  assert.equal(cta().title, 'Mark every requirement before you create the PR · 1 left');
});

test('D1, flag off: a small-runs feature\'s header follows the small-runs ledger (run-owned ids never lock it) and offers no One', async () => {
  // acceptance counts every agreed id, run-owned ones included: only the confirmed ids a person marks may lock the head.
  const acceptance = { items: [], agreed: [{ id: 'R-po-1' }, { id: 'R-po-2' }, { id: 'R-comp-4' }], entries: [], covered: [], ready: false, marked: 0, total: 3 };
  const sr = (blocked) => ({ confirmed: [], owned: [], waiting: blocked ? ['R-comp-4'] : [], blocked, reason: blocked ? 'Waiting for Compliance to confirm R-comp-4' : null,
    met: { met: 2, total: 3 }, care: null, base: 'main', order: [] });
  let smallRuns = sr(true);
  const ctx = await boot((url) => (url.startsWith('/api/pr/remotes') ? json({ ok: true, chain: ['main'], remotes: [], defaults: {} })
    : url.startsWith('/api/shape/features/feat_1') ? json({ ...FEATURE, slices: [{ index: 1, pipelineId: 'p1', pr: null }, { index: 2, pipelineId: 'p2', pr: null }],
      ship: { ...FEATURE.ship, acceptance, smallRuns } }) : handler(url)));
  ctx.go('feature/feat_1');
  await ctx.settle(6);
  const cta = () => pageOf(ctx).querySelector('.gpage-card .rd-pr-slot [data-rd-cta]');
  assert.equal(cta().disabled, true, 'locked while a confirmed requirement waits');
  assert.equal(cta().title, 'Mark every requirement before you create the PR · 1 left', 'only the person-marked id counts');
  assert.equal(pageOf(ctx).querySelector('.gpage-ship').textContent, 'Merge in order 1 → 2', 'One is refused for small runs (STACKED_ONLY)');
  smallRuns = sr(false);
  ctx.dispatch({ type: 'shape-feature', id: 'feat_1' });
  await ctx.settle(6);
  assert.equal(cta().disabled, false, 'every confirmed requirement marked: enabled though the owned ids stay unmarked');
  assert.equal(cta().classList.contains('btn-primary'), true);
  cta().click();
  await ctx.settle(10);
  const modal = ctx.window.document.getElementById('shipit-modal');
  assert.equal(modal.querySelector('.shipit-prs input[value="one"]').disabled, true, 'One is off');
  assert.equal(modal.querySelector('.shipit-prs-one-why').textContent, 'small runs ship a PR per run', 'flag off: the reason as before');
  assert.doesNotMatch(modal.querySelector('.shipit-prs-hint').textContent, /one PR is easier/, 'the hint never suggests the disabled One');
  modal.querySelector('.shipit-cancel').click();             // the shared app keeps the dialog: close it for the next test
  await ctx.settle(4);
  assert.equal(modal.classList.contains('hidden'), true, 'closed');
});

test('small runs, flag on, along the real branches: a carried run\'s open PR turns One off and is named', async () => {
  const slices = [1, 2, 3].map((i) => ({ index: i, pipelineId: `p${i}`,
    pr: i === 2 ? { url: 'https://github.com/me/repo/pull/40', number: 40, state: 'OPEN' } : null }));
  const row = (i) => ({ index: i, pipelineId: `p${i}`, title: `Slice ${i}`, pr: null, onto: null });
  const ctx = await smallBoot(slices, { order: [row(1), row(3)], along: true });
  const root = ctx.window.document.documentElement;
  root.dataset.flags = `${root.dataset.flags || ''} shaperSmallRuns`;      // on from the start: no listener of an earlier boot runs
  ctx.go('feature/feat_1');
  await ctx.settle(6);
  const d = await openDialog(ctx);
  assert.deepEqual([d.one.disabled, d.why.textContent], [true, 'Run 2 already has pull request #40 open']);
  assert.deepEqual([d.stacked.disabled, d.more.textContent], [false, '2 stacked'], 'the count stays the listed runs\'');
});

// Slice 5 (R-po-2): the app hands ship.smallRuns.carried to the dialog.
test('small runs, flag on: the feature\'s Ship dialog names the carried run with its open PR and reads Create 4 PRs', async () => {
  const pr = { url: 'https://github.com/me/repo/pull/40', number: 40, state: 'OPEN' };
  const line = "Run 2's work ships in run 3's pull request (#40 is open)";
  const slices = [1, 2, 3, 4, 5].map((i) => ({ index: i, pipelineId: `p${i}`, pr: i === 2 ? pr : null }));
  const row = (i) => ({ index: i, pipelineId: `p${i}`, title: `Slice ${i}`, pr: null, onto: null });
  const ctx = await smallBoot(slices, { order: [1, 3, 4, 5].map(row), along: true, newPrs: 4,
    carried: [{ index: 2, by: 3, title: 'Slice 2', pr, line }] });
  const root = ctx.window.document.documentElement;
  root.dataset.flags = `${root.dataset.flags || ''} shaperSmallRuns`;      // on from the start: no listener of an earlier boot runs
  ctx.go('feature/feat_1');
  await ctx.settle(6);
  await openDialog(ctx);
  const modal = ctx.window.document.getElementById('shipit-modal');
  assert.deepEqual([...modal.querySelectorAll('.shipit-prs-carried small.hint')].map((x) => x.textContent), [line]);
  // Slice 7 (D16, owner direction): the carried line names #40; the note and One's reason name no number.
  assert.equal(modal.querySelector('.shipit-prs-kept')?.textContent, 'The open pull request is not counted.');
  assert.equal(modal.querySelector('.shipit-prs-one-why').textContent, 'Run 2 already has a pull request open');
  assert.equal(modal.querySelector('.shipit-ok').textContent, 'Create 4 PRs');
});

test('slice 4: along the real branches, the feature dialog counts the listed runs: 4 runs, run 2 carried, Create 3 PRs', async () => {
  const acceptance = { items: [], agreed: [], entries: [], covered: [], ready: true, marked: 0, total: 0 };
  const row = (i) => ({ index: i, pipelineId: `p${i}`, title: `Slice ${i}`, pr: null, onto: null });
  const smallRuns = { confirmed: [], owned: [], waiting: [], blocked: false, reason: null, met: { met: 0, total: 0 }, care: null, base: 'main',
    order: [row(1), row(3), row(4)], along: true };
  const ctx = await boot((url) => (url.startsWith('/api/pr/remotes') ? json({ ok: true, chain: ['main'], remotes: [], defaults: {} })
    : url.startsWith('/api/shape/features/feat_1') ? json({ ...FEATURE, total: 4, done: 4, slices: [1, 2, 3, 4].map((i) => ({ index: i, pipelineId: `p${i}`, pr: null })),
      ship: { ...FEATURE.ship, acceptance, smallRuns } }) : handler(url)));
  ctx.go('feature/feat_1');
  await ctx.settle(6);
  pageOf(ctx).querySelector('.gpage-card .rd-pr-slot [data-rd-cta]').click();
  await ctx.settle(10);
  const modal = ctx.window.document.getElementById('shipit-modal');
  assert.equal(modal.classList.contains('hidden'), false);
  assert.equal(modal.querySelector('.shipit-ok').textContent, 'Create 3 PRs');
});

test('#feature/:id for an unknown id says so; #group/:id renders a user group without Overview', async () => {
  const ctx = await boot();
  ctx.go('feature/feat_gone');
  await ctx.settle(6);
  assert.equal(pageOf(ctx).querySelector('.feature-page-gone').textContent.trim(), 'This feature no longer exists. Open the Runs list');
  assert.ok(pageOf(ctx).querySelector('.gpage-bar .gpage-back'), 'the gone state keeps the bar\'s Back');
  ctx.go('group/g_1');
  await ctx.settle(6);
  const gp = pageOf(ctx).querySelector('.gpage');
  assert.equal(gp.querySelector('.kind-chip').textContent, 'Group');
  assert.equal(gp.querySelector('.rd-tab[data-tab="overview"]').hidden, true);
  ctx.go('group/p:gone');
  await ctx.settle(6);
  assert.equal(pageOf(ctx).querySelector('.feature-page-gone').textContent.trim(), 'This chain has finished. Its runs are in the Runs list. Open the Runs list');
});

test('#1747: a plain group\'s asking member — the page bar draws no Answer', async () => {
  const ctx = await boot();
  const pendingQuestion = { id: 'clarify-p4', kind: 'questions', questions: [{ id: 'q1', question: 'Which database?', options: ['Postgres', 'SQLite'] }] };
  ctx.dispatch({ type: 'hello', runs: [{ runId: 'r4', pipelineId: 'p4', title: 'Slice 4', projectDir: '/tmp/p', status: 'running', kind: 'run', startedAt: '2026-01-01T00:00:00Z', pendingQuestion }] });
  ctx.dispatch({ type: 'state', runId: 'r4', id: 'p4', status: 'running', steps: [], active: [] });
  ctx.go('group/g_1');
  await ctx.settle(12);
  const gp = pageOf(ctx).querySelector('.gpage');
  assert.equal(gp.querySelector('.kind-chip').textContent, 'Group');
  const slot = gp.querySelector('.gpage-question');
  assert.equal(slot.hidden, false);
  assert.ok(slot.querySelector('.qpanel:not(.hidden) [data-qpanel-submit]'), 'the member\'s form is drawn');
  assert.deepEqual(shownButtons(gp.querySelector('.gpage-bar')).map((b) => b.dataset.modelAction).filter(Boolean), ['stop']);
  assert.deepEqual(shownButtons(gp).filter((b) => b.classList.contains('btn-primary')).map((b) => b.closest('.gpage-question') === slot), [true]);
});

test('offline: a failed /api/run-groups shows the error with Try again, not "no longer exists" (§5a.2)', async () => {
  for (const [name, fail] of [['rejected', () => Promise.reject(new TypeError('Failed to fetch'))], ['503', () => json({ error: 'busy' }, 503)]]) {
    for (const route of ['group/g_1', 'feature/feat_1']) {
      let down = true;
      const h = (url, o) => (down && (url.startsWith('/api/run-groups') || url.startsWith('/api/shape/features/')) ? fail() : handler(url, o));
      const ctx = await boot(h);
      ctx.go(route);
      await ctx.settle(6);
      const page = pageOf(ctx);
      const err = page.querySelector('.feature-page-error');
      assert.ok(err, `${name} ${route}: the error state`);
      assert.match(err.textContent, /^Could not load this group: Worca's server could not be reached\. It loads when the connection is back\./);
      assert.equal(page.querySelector('.feature-page-gone'), null, `${name} ${route}: never "no longer exists" while unreachable`);
      const retry = err.querySelector('button');
      assert.equal(retry.textContent, 'Try again');
      assert.match(retry.className, /\bbtn\b.*\bbtn-sm\b.*\bbtn-secondary\b/);
      down = false;
      retry.click();
      await ctx.settle(8);
      assert.ok(pageOf(ctx).querySelector('.gpage'), `${name} ${route}: Try again renders the page once the server answers`);
      assert.equal(pageOf(ctx).querySelector('.feature-page-error'), null);
    }
  }
});

test('gone offers a way back: an answered "no such group" links the Runs list', async () => {
  const ctx = await boot();
  ctx.go('group/g_gone');
  await ctx.settle(6);
  const a = pageOf(ctx).querySelector('.feature-page-gone a[href="#runs"]');
  assert.ok(a, 'a link to the Runs list');
  assert.equal(a.textContent, 'Open the Runs list');
});

test('Logs follows the run page\'s Expert Logs tab: hidden at Advanced (/logs shows Runs), back at Expert without a reload', async () => {
  const ctx = await boot();
  const doc = ctx.window.document;
  const setLevel = (lv) => { doc.documentElement.dataset.level = lv; doc.dispatchEvent(new ctx.window.Event('worca:level')); };
  setLevel('advanced');
  ctx.go('group/g_1/logs');
  await ctx.settle(6);
  const gp = pageOf(ctx).querySelector('.gpage');
  assert.equal(gp.querySelector('.rd-tab[data-tab="logs"]').hidden, true);
  assert.equal(gp.querySelector('.rd-tab[aria-selected="true"]').dataset.tab, 'runs');
  setLevel('expert');
  await ctx.settle(4);
  assert.equal(gp.querySelector('.rd-tab[data-tab="logs"]').hidden, false);
  assert.equal(gp.querySelector('.rd-tab[aria-selected="true"]').dataset.tab, 'logs');
});

test('#group/:chainId deep link loads the chains first; never "no longer exists" for a real chain', async () => {
  const CHAIN = { id: 'chain_1', title: 'Two in a row', members: [
    { position: 1, title: 'First', pipelineId: 'p7', ticketId: null, state: 'done' },
    { position: 2, title: 'Second', pipelineId: null, ticketId: 't8', state: 'waiting', after: 1 }] };
  const chainHandler = (url, o) => (url.startsWith('/api/schedules') ? json({ schedules: [], tickets: [], chains: [CHAIN], counts: {} }) : handler(url, o));
  const ctx = await bootApp({ fetchHandler: chainHandler });
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({ type: 'hello', runs: [] });
  await ctx.settle();
  ctx.go('group/chain_1');                                       // straight from boot: schedulesView never loaded
  await ctx.settle(8);
  const gp = pageOf(ctx).querySelector('.gpage');
  assert.ok(gp, 'the chain page rendered');
  assert.equal(gp.querySelector('.kind-chip').textContent, 'Chain');
});

test('a finished member\'s row goes to its History page, not back to the group page', async () => {
  const hist = [{ id: 'p1', projectKey: 'acme', title: 'Slice 1', status: 'done', mtime: Date.now() }];
  const h = (url, o) => (url.startsWith('/api/history') ? json({ pipelines: hist }) : handler(url, o));
  const ctx = await boot(h);
  await ctx.settle(4);
  ctx.go('feature/feat_1');
  await ctx.settle(6);
  const link = pageOf(ctx).querySelector('.run-member[data-key="p1"] .run-member-title');
  assert.equal(link.getAttribute('href'), '#history/acme/p1');
  link.click();
  await ctx.settle(6);
  assert.equal(ctx.window.location.hash, '#history/acme/p1', 'clicking the row\'s link opens the run');
});

test('slice 3: Create PR on a ready user group opens the group dialog; the combine check paints One off with its reason; separate posts once', async () => {
  const hist = [3, 4].map((i) => ({ id: `p${i}`, projectKey: 'acme', title: `Slice ${i}`, status: 'done', mtime: Date.now() }));
  const posts = [];
  const combines = [];
  const ctx = await boot((url, o = {}) => {
    if (url.startsWith('/api/history')) return json({ pipelines: hist });
    if (url.startsWith('/api/run-groups/g_1/combine')) { combines.push(url); return json({ n: 2, oneOff: 'The runs conflict in f.txt', line: '', base: 'dev', files: ['f.txt'] }); }
    if (url.startsWith('/api/run-groups/g_1/ship')) { posts.push({ url, body: JSON.parse(o.body) }); return json({ ok: true, mode: 'separate', prs: ['u3', 'u4'] }); }
    return handler(url, o);
  });
  await ctx.settle(4);
  ctx.go('group/g_1');
  await ctx.settle(6);
  const hash = ctx.window.location.hash;
  const page = pageOf(ctx);
  assert.equal(page.querySelector('.gpage-actions [data-model-action="ship"]:not([hidden])'), null, 'no Create PR in the bar (D10)');
  page.querySelector('.gpage-card .rd-pr-slot button').click();
  await ctx.settle(4);
  const modal = ctx.window.document.getElementById('shipit-modal');
  assert.equal(modal.classList.contains('hidden'), false);
  assert.equal(combines.length, 1);
  assert.equal(modal.querySelector('.shipit-title').textContent, 'Create 2 PRs');
  assert.equal(modal.querySelector('.shipit-prs-stacked-label').textContent, '2 separate');
  assert.equal(modal.querySelector('.shipit-base').textContent, "Each run's own base branch");
  assert.equal(modal.querySelector('.shipit-prs input[value="one"]').disabled, true);
  assert.equal(modal.querySelector('.shipit-prs-one-why').textContent, 'The runs conflict in f.txt');
  modal.querySelector('.shipit-ok').click();
  await ctx.settle(4);
  // No project settings answer in this stub, so Watch PR defaults off and the payload is the mode alone.
  assert.deepEqual(posts, [{ url: '/api/run-groups/g_1/ship', body: { mode: 'separate' } }]);
  assert.equal(ctx.window.location.hash, hash);
});

test('slice 3: a combine check that fails (500) keeps One off with "Could not check…"; separate stays checked', async () => {
  const hist = [3, 4].map((i) => ({ id: `p${i}`, projectKey: 'acme', title: `Slice ${i}`, status: 'done', mtime: Date.now() }));
  const ctx = await boot((url, o = {}) => {
    if (url.startsWith('/api/history')) return json({ pipelines: hist });
    if (url.startsWith('/api/run-groups/g_1/combine')) return json({ error: 'git exploded' }, 500);
    return handler(url, o);
  });
  await ctx.settle(4);
  ctx.go('group/g_1');
  await ctx.settle(6);
  pageOf(ctx).querySelector('.gpage-card .rd-pr-slot button').click();
  await ctx.settle(4);
  const modal = ctx.window.document.getElementById('shipit-modal');
  const why = modal.querySelector('.shipit-prs-one-why');
  assert.equal(modal.querySelector('.shipit-prs input[value="one"]').disabled, true);
  assert.equal(why.hidden, false);
  assert.ok(why.textContent.startsWith('Could not check whether the runs combine'), why.textContent);
  assert.match(why.textContent, /git exploded/);
  assert.equal(modal.querySelector('.shipit-prs input[value="stacked"]').checked, true);
  assert.equal(modal.querySelector('.shipit-ok').textContent, 'Create 2 PRs');
});

test('Decisions: one section per member with a decision or a receipt; a live member\'s receipts come from its run', async () => {
  const DECISION = { id: 'd1', pipelineId: 'p1', kind: 'clarify', question: 'Which DB?', answer: 'Postgres', decidedBy: 'away', at: '2026-10-18T10:00:00Z' };
  const decisions = (url, o) => (url.startsWith('/api/night-decisions')
    ? json({ decisions: url.includes('pipelineId=p1') ? [DECISION] : [] }) : handler(url, o));
  const ctx = await boot(decisions);
  ctx.go('feature/feat_1/decisions');
  await ctx.settle(8);
  assert.equal(pageOf(ctx).querySelectorAll('.gpage-decision').length, 1, 'p1\'s away-mode decision');
  // p2 goes live with the recorded run's last frame: its plan and review receipts, with no decision fetched for it.
  const last = REPLAY_FRAMES[REPLAY_FRAMES.length - 1];
  ctx.dispatch({ type: 'hello', runs: [{ runId: 'r2', pipelineId: 'p2', title: 'Slice 2', projectDir: '/tmp/p', status: 'running', kind: 'run', startedAt: '2026-01-01T00:00:00Z' }] });
  ctx.dispatch({ type: 'state', runId: 'r2', id: 'p2', status: 'running', stepper: last.stepper, steps: last.steps, active: [], progressFacts: last.progressFacts });
  await ctx.settle(8);
  const secs = [...pageOf(ctx).querySelectorAll('.gpage-decision')];
  assert.equal(secs.length, 2);
  assert.ok([...secs[1].querySelectorAll('li.gpage-receipt')].some((li) => li.textContent === 'Plan accepted'));
});

test('slice 3: a failed /api/run-groups reload keeps the page (same .gpage node, no error, no rebuild)', async () => {
  for (const fail of [() => json({ error: 'busy' }, 500), () => Promise.reject(new TypeError('Failed to fetch'))]) {
    let down = false;
    const ctx = await boot((url) => (down && url.startsWith('/api/run-groups') ? fail() : handler(url)));
    ctx.go('feature/feat_1');
    await ctx.settle(6);
    const gp = pageOf(ctx).querySelector('.gpage');
    assert.ok(gp, 'the page rendered');
    const before = ctx.calls.filter((c) => c.url.startsWith('/api/run-groups')).length;
    down = true;
    ctx.dispatch({ type: 'run-groups-changed' });
    await ctx.settle(6);
    assert.ok(ctx.calls.filter((c) => c.url.startsWith('/api/run-groups')).length > before, 'the failed reload was really requested');
    assert.equal(pageOf(ctx).querySelector('.gpage'), gp, 'the same page node');
    assert.equal(pageOf(ctx).querySelector('.feature-page-error'), null, 'no "could not load" swap');
  }
});

// ── Shaper small runs D3: the Requirements and Decisions tabs of a marked feature ─────────────────────────────────────
const shown = (owner, word, mark) => ({ owner, role: null, word, text: `${owner} · ${word}`, mark });
const D3_SR = (w2 = 'being built') => ({
  owned: [{ id: 'R-po-1', text: 'People see it', run: 1, status: 'holds', shown: shown('run 1', 'met', 'check') },
    { id: 'R-po-2', text: 'People export it', run: 2, status: 'holds', shown: shown('run 2', w2, w2 === 'met' ? 'check' : 'live') }],
  confirmed: [{ id: 'R-comp-1', text: 'A signed copy is kept', role: 'compliance', roleLabel: 'Compliance', state: 'waiting', mark: null, reason: null, at: null,
    shown: { owner: 'confirmed by a person', role: 'Compliance', word: 'Compliance', text: 'confirmed by a person · Compliance', mark: 'wait' } }],
  waiting: ['R-comp-1'], blocked: true, reason: 'Waiting for Compliance to confirm R-comp-1', met: { met: 2, total: 3 }, unmet: [],
  care: { choice: "Balanced · Worca's pick", outcome: null, line: "Effort: Balanced · Worca's pick" }, base: 'main', order: [],
});
const D3_FEATURE = (w2, log = [{ key: 'outline', run: null, text: 'Split into 2 runs', detail: [] }, { key: 'r2', run: 2, text: 'Plan approved', detail: [] }]) => ({
  ...FEATURE, ready: false, log, requirementKinds: [{ id: 'R-po-1', kind: 'owned', run: 1 }, { id: 'R-po-2', kind: 'owned', run: 2 }, { id: 'R-comp-1', kind: 'confirmed', role: 'compliance' }],
  slices: [{ index: 1, pipelineId: 'p1', pr: null }, { index: 2, pipelineId: 'p2', pr: null }], ship: { ...FEATURE.ship, ready: false, smallRuns: D3_SR(w2) } });
// The members carry a project key, so a run with a pipeline has its own #history/ page.
const d3Member = (i) => ({ ...member(i), projectKey: 'acme' });
const D3_GROUPS = (extra = []) => ({ groups: [{ ...GROUPS.groups[0], members: [d3Member(1), d3Member(2), ...extra] }, GROUPS.groups[1]] });
async function d3Boot({ flag = true, feature = () => D3_FEATURE('being built'), extra = () => null, groups = D3_GROUPS() } = {}) {
  const calls = { feature: 0 };
  const ctx = await boot((url, o) => {
    const x = extra(url, o);
    if (x) return x;
    if (url.startsWith('/api/run-groups')) return json(groups);
    if (url.startsWith('/api/shape/features/feat_1')) { calls.feature += 1; return feature(calls.feature); }
    return handler(url, o);
  });
  const { applyFlags } = await import('../ui/public/flags.mjs');
  applyFlags({ shaperSmallRuns: flag }, ctx.window.document);
  return { ctx, calls };
}
const reqNote = (ctx, id) => pageOf(ctx).querySelector(`.gpage-requirements [data-key="${id}"] .plan-check-detail`)?.textContent;
const liveP2 = (ctx, status) => {
  ctx.dispatch({ type: 'hello', runs: [{ runId: 'r2', pipelineId: 'p2', title: 'Slice 2', projectDir: '/tmp/p', status, kind: 'run', startedAt: '2026-01-01T00:00:00Z' }] });
  ctx.dispatch({ type: 'state', runId: 'r2', id: 'p2', status, steps: [], active: [] });
};

test('D3: a marked feature with the flag on shows Overview, Requirements, Decisions, Cost, Log; #feature/ID/requirements selects Requirements (aria-selected=true); Decisions paints the recorded decisions; Overview lists the planning run as run 1', async () => {
  const recorded = { ...D3_FEATURE('being built'), care: { position: 'balanced', chosenBy: 'default', worcaPick: 'balanced' }, history: [
    { key: 'e-1', run: 1, at: '2026-11-28T10:00:00.000Z', kind: 'decision', by: 'you', source: 'outline', text: 'Slice outline **approve** (round 1) by ann.', facts: { decision: 'approve' } },
    { key: 'e-2', run: 2, at: '2026-11-28T11:00:00.000Z', kind: 'decision', by: 'you', source: 'plan', text: 'Plan approval **approve** by ann.', facts: { decision: 'approve' }, rounds: 1 },
  ] };
  const { ctx } = await d3Boot({ feature: () => json(recorded) });
  ctx.go('feature/feat_1/requirements');
  await ctx.settle(10);
  const gp = pageOf(ctx).querySelector('.gpage');
  assert.deepEqual([...gp.querySelectorAll('.gpage-tabs .rd-tab')].map((t) => t.textContent), ['Overview', 'Story criteria', 'Decisions', 'Cost', 'Log']);
  assert.equal(gp.querySelector('.rd-tab[aria-selected="true"]').dataset.tab, 'requirements');
  assert.equal(ctx.window.location.hash, '#feature/feat_1/requirements');
  assert.equal(reqNote(ctx, 'R-po-2'), 'run 2 being built');
  const link = gp.querySelector('.gpage-requirements [data-key="R-po-1"] a.rd-fact-link');
  assert.equal(link.getAttribute('href'), '#history/acme/p1');
  assert.equal(link.getAttribute('href'), gp.querySelector('.run-member[data-key="p1"] .run-member-title').getAttribute('href'), 'run 1\'s own page, as its Runs row links it');
  ctx.go('feature/feat_1/decisions');
  await ctx.settle(10);
  const dec = gp.querySelector('.gpage-decisions');
  assert.ok(dec.classList.contains('shape-feature-decisions'));
  assert.deepEqual([...dec.querySelectorAll('ul.plan-checks > li .plan-check-label')].map((x) => x.textContent),
    ['Effort is Balanced, as Worca suggested', 'The work is split into 2 runs', 'The plan was approved after 1 round of changes']);
  assert.equal(dec.querySelector('.gpage-decision'), null, 'not the per-run receipts');
  ctx.go('feature/feat_1');
  await ctx.settle(6);
  assert.equal(gp.querySelector('.run-member .run-member-title').textContent.includes('Slice 1'), true, 'run 1 first');
});

test('D3: a planned run with no page yet (a waiting ticket) reads its run N as plain text, not a link back to the feature', async () => {
  const groups = D3_GROUPS([{ ...d3Member(3), pipelineId: null, ticketId: 't3', status: 'scheduled' }]);
  const f = D3_FEATURE('being built');
  f.ship.smallRuns.owned.push({ id: 'R-po-3', text: 'People share it', run: 3, status: 'holds', shown: shown('run 3', 'to do', 'wait') });
  f.requirementKinds.push({ id: 'R-po-3', kind: 'owned', run: 3 });
  const { ctx } = await d3Boot({ feature: () => json(f), groups });
  ctx.go('feature/feat_1/requirements');
  await ctx.settle(10);
  const row = pageOf(ctx).querySelector('.gpage-requirements [data-key="R-po-3"]');
  assert.ok(row, 'R-po-3 rendered');
  assert.equal(row.querySelector('a'), null, 'no link for a run with no page');
  assert.equal(reqNote(ctx, 'R-po-3'), 'run 3 to do');
  assert.ok(pageOf(ctx).querySelector('.gpage-requirements [data-key="R-po-1"] a.rd-fact-link'), 'a run with a page still links');
});

test('S16-T5 (R-po-6): a run that has not started has no run page: its row on the feature page and in the Runs list opens the feature', async () => {
  const waiting = { ...d3Member(3), pipelineId: null, ticketId: 't3', status: 'scheduled' };
  const groups = { groups: [{ ...D3_GROUPS([waiting]).groups[0], smallRuns: true }, GROUPS.groups[1]] };
  // The Runs list lists a group only once one of its runs is a live, scheduled or saved row: run 1 is saved.
  const saved = [{ id: 'p1', projectKey: 'acme', title: 'Slice 1', status: 'done', mtime: Date.now() }];
  const { ctx } = await d3Boot({ feature: () => json(D3_FEATURE('being built')), groups,
    extra: (url) => (url.startsWith('/api/history') ? json({ pipelines: saved }) : null) });
  ctx.go('feature/feat_1');
  await ctx.settle(10);
  const hrefs = (row) => [...row.querySelectorAll('a[href]')].map((a) => a.getAttribute('href'));
  const noRunPage = (row, where) => {
    assert.deepEqual(hrefs(row).filter((h) => h.startsWith('#running/') || h.startsWith('#history/')), [], `${where}: no run page link`);
  };
  const row = pageOf(ctx).querySelector('.gpage-runs .run-member[data-key="t3"]');
  assert.ok(row, 'the waiting run has a row on the feature page');
  assert.equal(row.querySelector('.run-member-title').getAttribute('href'), '#feature/feat_1');
  noRunPage(row, 'feature page');
  assert.equal(pageOf(ctx).querySelector('.gpage-runs .run-member[data-key="p1"] .run-member-title').getAttribute('href'), '#history/acme/p1',
    'a started run still links its own page');
  // The same member in the Runs list (the group row, expanded).
  const list = () => ctx.window.document.getElementById('runs-list');
  const toggle = list().querySelector('.runs-item[data-row-key*="feat_1"] .runs-expand');
  assert.ok(toggle, 'the feature\'s group row is listed');
  if (toggle.getAttribute('aria-expanded') !== 'true') {
    toggle.dispatchEvent(new ctx.window.MouseEvent('click', { bubbles: true }));
    await ctx.settle(6);
  }
  const members = [...list().querySelectorAll('.runs-item[data-row-key*="feat_1"] > .runs-members > .runs-item')];
  const member = (n) => members.find((m) => m.querySelector('.runs-row-title').textContent === `${n} · Slice ${n}`);
  assert.ok(member(3), `the waiting run is a member row: ${members.map((m) => m.textContent).join(' | ')}`);
  assert.equal(member(3).querySelector('a.runs-row').getAttribute('href'), '#feature/feat_1');
  noRunPage(member(3), 'Runs list');
  assert.equal(member(1).querySelector('a.runs-row').getAttribute('href'), '#history/acme/p1');
});

test('D3: a member state frame refetches the feature and flips R-po-2 from being built to met; a shape-feature frame changing one word repaints the open tab', async () => {
  let w2 = 'being built';
  const { ctx, calls } = await d3Boot({ feature: () => json(D3_FEATURE(w2)) });
  liveP2(ctx, 'running');
  await ctx.settle(6);
  ctx.go('feature/feat_1/requirements');
  await ctx.settle(10);
  assert.equal(reqNote(ctx, 'R-po-2'), 'run 2 being built');
  const before = calls.feature;
  w2 = 'met';
  ctx.dispatch({ type: 'state', runId: 'r2', id: 'p2', status: 'done', steps: [], active: [] });
  await ctx.settle(10);
  assert.ok(calls.feature > before, 'the member key change refetched the feature');
  assert.equal(reqNote(ctx, 'R-po-2'), 'run 2 met');
  const settled = calls.feature;
  ctx.dispatch({ type: 'state', runId: 'r2', id: 'p2', status: 'done', steps: [], active: [] });
  await ctx.settle(6);
  assert.equal(calls.feature, settled, 'the same key fetches nothing');
  w2 = 'paused';
  ctx.dispatch({ type: 'shape-feature', id: 'feat_1' });
  await ctx.settle(10);
  assert.equal(reqNote(ctx, 'R-po-2'), 'run 2 paused');
});

test('D3: a failed refetch keeps the last rows and the next member key change retries', async () => {
  let w2 = 'being built';
  let down = false;
  const { ctx, calls } = await d3Boot({ feature: () => (down ? json({ error: 'busy' }, 503) : json(D3_FEATURE(w2))) });
  liveP2(ctx, 'running');
  await ctx.settle(6);
  ctx.go('feature/feat_1/requirements');
  await ctx.settle(10);
  down = true;
  w2 = 'met';
  ctx.dispatch({ type: 'state', runId: 'r2', id: 'p2', status: 'paused', steps: [], active: [] });
  await ctx.settle(10);
  const failed = calls.feature;
  assert.equal(reqNote(ctx, 'R-po-2'), 'run 2 being built', 'the last rows stay');
  ctx.dispatch({ type: 'state', runId: 'r2', id: 'p2', status: 'paused', steps: [], active: [] });
  await ctx.settle(6);
  assert.equal(calls.feature, failed, 'the same key does not retry on every frame');
  down = false;
  ctx.dispatch({ type: 'state', runId: 'r2', id: 'p2', status: 'done', steps: [], active: [] });
  await ctx.settle(10);
  assert.ok(calls.feature > failed);
  assert.equal(reqNote(ctx, 'R-po-2'), 'run 2 met');
});

test('D3: an older feature fetch that answers last never overwrites a newer one (member refetch vs shape-feature frame)', async () => {
  let w2 = 'being built';
  let hold = null;
  const { ctx, calls } = await d3Boot({ feature: () => {
    const body = D3_FEATURE(w2);
    if (!hold) return json(body);
    const h = hold; hold = null;
    return new Promise((r) => { h.release = () => r(json(body)); });
  } });
  liveP2(ctx, 'running');
  await ctx.settle(6);
  ctx.go('feature/feat_1/requirements');
  await ctx.settle(10);
  const before = calls.feature;
  const slow = {};
  hold = slow;                                       // the member refetch reads 'being built' and answers late
  ctx.dispatch({ type: 'state', runId: 'r2', id: 'p2', status: 'paused', steps: [], active: [] });
  await ctx.settle(6);
  assert.ok(calls.feature > before && slow.release, 'the member refetch is in flight');
  w2 = 'met';
  ctx.dispatch({ type: 'shape-feature', id: 'feat_1' });
  await ctx.settle(10);
  assert.equal(reqNote(ctx, 'R-po-2'), 'run 2 met');
  slow.release();
  await ctx.settle(10);
  assert.equal(reqNote(ctx, 'R-po-2'), 'run 2 met', 'the stale answer is dropped');
});

test('D3: opening Requirements fetches the feature once (the mount\'s fetch seeds the member key)', async () => {
  const { ctx, calls } = await d3Boot({ feature: () => json(D3_FEATURE('being built')) });
  liveP2(ctx, 'running');
  await ctx.settle(6);
  ctx.go('feature/feat_1/requirements');
  await ctx.settle(10);
  assert.equal(calls.feature, 1);
  ctx.go('feature/feat_1/decisions');
  await ctx.settle(10);
  assert.equal(calls.feature, 1, 'one member key for both tabs');
});

test('D3: a marked feature with the flag off has no Requirements tab', async () => {
  const { ctx } = await d3Boot({ flag: false, feature: () => json(D3_FEATURE('being built')) });
  ctx.go('feature/feat_1/requirements');
  await ctx.settle(10);
  const gp = pageOf(ctx).querySelector('.gpage');
  assert.equal(gp.querySelector('.rd-tab[data-tab="requirements"]'), null);
  assert.equal(gp.querySelector('.rd-tab[aria-selected="true"]').dataset.tab, 'runs');
  ctx.go('feature/feat_1/decisions');
  await ctx.settle(10);
  assert.equal(gp.querySelector('.gpage-decisions').classList.contains('shape-feature-decisions'), false, 'dev\'s Decisions');
});

test('D3: a Decisions deep link whose receipts resolve after the feature keeps the feature log', async () => {
  let releaseFeature; let releaseDecisions;
  const { ctx } = await d3Boot({
    feature: () => new Promise((r) => { releaseFeature = () => r(new Response(JSON.stringify(D3_FEATURE('being built')), { status: 200, headers: { 'content-type': 'application/json' } })); }),
    extra: (url) => (url.startsWith('/api/night-decisions')
      ? new Promise((r) => { releaseDecisions = () => r(new Response(JSON.stringify({ decisions: [{ id: 'd1', pipelineId: 'p1', kind: 'clarify', question: 'Which DB?', answer: 'Postgres', decidedBy: 'away', at: '2026-10-18T10:00:00Z' }] }), { status: 200, headers: { 'content-type': 'application/json' } })); })
      : null),
  });
  ctx.go('feature/feat_1/decisions');
  await ctx.settle(4);
  ctx.dispatch({ type: 'run-groups-changed' });     // a repaint while the feature is still in flight: the receipts start
  await ctx.settle(8);
  // R-po-1 (D7): with the flag on, the Decisions deep link is held too, so dev's receipts never start before the feature.
  assert.equal(pageOf(ctx).querySelector('.gpage'), null, 'held: no page while the feature is in flight');
  assert.equal(releaseDecisions, undefined, 'paintGroupDecisions did not start under the hold');
  releaseFeature();
  await ctx.settle(10);
  const dec = pageOf(ctx).querySelector('.gpage-decisions');
  assert.ok(dec.querySelector('[data-fact="care"]'), 'the feature log');
  if (releaseDecisions) releaseDecisions();
  await ctx.settle(10);
  assert.ok(dec.querySelector('[data-fact="care"]'), 'the late receipts did not paint over it');
  assert.equal(dec.querySelector('.gpage-decision'), null);
});

test('D3: a requirements deep link shows Loading group… until the feature resolves', async () => {
  let release;
  const { ctx } = await d3Boot({ feature: () => new Promise((r) => { release = () => r(new Response(JSON.stringify(D3_FEATURE('being built')), { status: 200, headers: { 'content-type': 'application/json' } })); }) });
  ctx.go('feature/feat_1/requirements');
  await ctx.settle(4);
  ctx.dispatch({ type: 'run-groups-changed' });
  await ctx.settle(8);
  assert.equal(pageOf(ctx).querySelector('.gpage'), null, 'no Runs flash');
  assert.equal(pageOf(ctx).querySelector('.feature-page-loading').textContent, 'Loading group…');
  release();
  await ctx.settle(10);
  assert.equal(pageOf(ctx).querySelector('.rd-tab[aria-selected="true"]').dataset.tab, 'requirements');
  assert.equal(ctx.window.location.hash, '#feature/feat_1/requirements');
});

// ── fail closed: an agreed requirement with no run and no person ──
test('fail closed: the feature page of an owner-less feature disables Create PR, says why and nowhere reads "Ready to ship"', async () => {
  const reason = 'R-po-2 is owned by no run and confirmed by no person';
  const sr = { ...D3_SR('met'), confirmed: [], waiting: [], blocked: true, reason, unowned: ['R-po-2'], order: [{ index: 1 }, { index: 2 }] };
  sr.owned = [sr.owned[0], { id: 'R-po-2', text: 'People export it', run: null, status: 'unowned',
    shown: { owner: 'no run', role: null, word: 'confirmed by no person', text: 'owned by no run · confirmed by no person', mark: 'x' } }];
  const groups = { groups: [{ ...D3_GROUPS().groups[0], smallRuns: true, hold: reason }, GROUPS.groups[1]] };
  const { ctx } = await d3Boot({ groups, feature: () => json({ ...D3_FEATURE('met'), ship: { ...FEATURE.ship, ready: false, smallRuns: sr } }) });
  ctx.go('feature/feat_1');
  await ctx.settle(10);
  const gp = pageOf(ctx).querySelector('.gpage');
  assert.deepEqual(headControls(ctx), [], 'no Create PR in the head');
  assert.equal(gp.querySelector('[data-act="ship-create"]:not([disabled])'), null, 'no Create PR to press');
  assert.equal(prRowText(ctx), 'Opens at Ship');
  // Slice 7: the hover-only .rd-tip is hidden at rest, so it is not part of what the page shows.
  const visible = () => [...gp.querySelectorAll('.gpage-head, .gpage-card')].map((x) => { const c = x.cloneNode(true); c.querySelectorAll('.rd-tip').forEach((t) => t.remove()); return c.textContent; }).join(' ');
  assert.equal(visible().split(reason).length - 1, 1, 'the reason, once');
  assert.doesNotMatch(visible(), /Ready to ship/);
  ctx.go('feature/feat_1/requirements');
  await ctx.settle(10);
  assert.equal(gp.querySelector('[data-act="ship-create"]:not([disabled])'), null, 'nor on the Ship card\'s tab');
  assert.equal(gp.querySelector('.shape-feature-reqs-cap').textContent, '2 criteria · 1 owned by a run · 0 you confirm · 1 owned by no run');
  assert.equal(reqNote(ctx, 'R-po-2'), 'owned by no run · confirmed by no person');
  // The member rows of a finished feature keep their own words (Step 7); the list row is held too.
  const row = ctx.window.document.querySelector('.runs-item[data-row-key="chain:feat_1"] > a.runs-row');
  if (row) assert.doesNotMatch(row.textContent, /Ready to ship/);
});

// ── item 5 (D10): the Verifier's stop is answerable on the feature page ──
const V_STOP = { id: 'verify-3', kind: 'gate', nodeId: 'n_verify', issues: [], stop: { reason: 'check', run: null, node: 'n_verify', pick: 'another', head: 'Verifier · 1 gap left',
  text: 'One requirement does not hold.', findingsLine: '1 gap open', gaps: [{ id: 'R-po-2', why: 'no email' }], options: [
    { value: 'another', label: 'Fix again', sub: 'One more round', go: 'Fix again', short: 'fix again', payload: { decision: 'another' } },
    { value: 'continue', label: 'Accept as is', sub: 'Ships with it', go: 'Accept as is', short: 'accepted', payload: { decision: 'continue' } }] } };
const verifierRun = { runId: 'rv', pipelineId: 'pv', title: 'Run tags · Verifier', projectDir: '/tmp/p', status: 'running', kind: 'run', startedAt: '2026-01-01T00:00:00Z', pendingQuestion: V_STOP };
test('D10: with no current run, the Verifier\'s open stop is asked and answered on the feature page; flag off: as today', async () => {
  for (const flag of [true, false]) {
    const posts = [];
    const extra = (url, o) => {
      if (url === '/api/shape/pipelines/pv/slice') return json({ verifier: true, featureId: 'feat_1', threadId: null });
      if (url.startsWith('/api/answer')) { posts.push(JSON.parse(o.body)); return json({ ok: true }); }
      return null;
    };
    const { ctx } = await d3Boot({ flag, extra, feature: () => json(D3_FEATURE('met')) });
    ctx.dispatch({ type: 'hello', runs: [verifierRun] });
    ctx.go('feature/feat_1');
    await ctx.settle(12);
    const slot = pageOf(ctx).querySelector('.gpage-question');
    if (!flag) { assert.equal(slot.hidden, true); continue; }
    assert.equal(slot.hidden, false, 'the question shows');
    assert.ok(slot.textContent.includes('Verifier · 1 gap left'));
    slot.querySelector('.btn-primary').dispatchEvent(new ctx.window.MouseEvent('click', { bubbles: true }));
    await ctx.settle(6);
    assert.deepEqual(posts.map((x) => [x.runId, x.id, x.payload.decision]), [['rv', 'verify-3', 'another']]);
  }
});

test('D10: a cached miss of the Verifier\'s run is asked again once per question, and the feature page then asks it', async () => {
  // a Verifier run of its own: app.js caches each pipeline's /slice answer, and an earlier test already had pv's
  const run = { ...verifierRun, runId: 'rv-miss', pipelineId: 'pv-miss' };
  let gets = 0;
  const extra = (url) => (url === '/api/shape/pipelines/pv-miss/slice'
    ? (gets += 1, gets === 1 ? json({ error: 'not a slice' }, 404) : json({ verifier: true, featureId: 'feat_1', threadId: null })) : null);
  const { ctx } = await d3Boot({ extra, feature: () => json(D3_FEATURE('met')) });
  ctx.dispatch({ type: 'hello', runs: [run] });
  ctx.go('feature/feat_1');
  await ctx.settle(12);
  const slot = pageOf(ctx).querySelector('.gpage-question');
  assert.equal(slot.hidden, false, `${gets} GETs`);
  assert.ok(slot.textContent.includes('Verifier · 1 gap left'));
  assert.equal(slot.querySelectorAll('.qopt').length, 2);
  await ctx.settle(6);
  assert.equal(gets, 2, 'asked again once, not on every paint');
});

// ── item 6: a run's stop on the feature page: one head (the stop's), one primary, no Re-plan beside it ──
const P_STOP = { id: 'plan-n_refine-2', kind: 'plan', nodeId: 'n_refine', plan: { round: 1, file: 'p.md', check: { ok: false, passed: 3, total: 8, items: [{ label: 'Has tests', pass: false }] } },
  stop: { reason: 'check', run: 2, node: 'n_refine', pick: 'revise', head: 'Run 2 · the plan check did not pass', text: 'The plan passes 3 of 8 checks.', findingsLine: '5 checks to fix', options: [
    { value: 'revise', label: 'Re-plan', sub: 'The Planner fixes it', go: 'Re-plan', short: 're-plan', payload: { decision: 'revise', feedback: 'fix', source: 'check' } },
    { value: 'approve', label: 'Approve as is', sub: 'Builds it', go: 'Approve as is', short: 'approved as is', payload: { decision: 'approve' } }] } };
const stopRun = (pendingQuestion = P_STOP) => ({ runId: 'r2', pipelineId: 'p2', title: 'Slice 2', projectDir: '/tmp/p', status: 'running', kind: 'run', startedAt: '2026-01-01T00:00:00Z', pendingQuestion });
const smallGroups = (over = {}) => ({ groups: [{ ...D3_GROUPS().groups[0], smallRuns: true, ...over }, GROUPS.groups[1]] });
const shownButtons = (root) => [...root.querySelectorAll('button')].filter((b) => !b.hidden && !b.closest('[hidden], .hidden'));
test('item 6: a stop on the feature page marks its slot; one primary, the bar offers no Re-plan; flag off: dev\'s page', async () => {
  for (const flag of [true, false]) {
    const { ctx } = await d3Boot({ flag, groups: flag ? smallGroups() : D3_GROUPS(), feature: () => json({ ...D3_FEATURE('being built'), open: true, halted: { index: 2, state: 'stopped', waiting: [] } }) });
    ctx.dispatch({ type: 'hello', runs: [stopRun()] });
    ctx.go('feature/feat_1');
    await ctx.settle(12);
    const gp = pageOf(ctx).querySelector('.gpage');
    const slot = gp.querySelector('.gpage-question');
    assert.equal(slot.hidden, false);
    assert.equal('stop' in slot.dataset, flag, `flag ${flag}`);
    assert.equal(slot.querySelectorAll('.ask-mcard-title').length, 1);
    const bar = shownButtons(gp.querySelector('.gpage-actions')).map((b) => b.textContent);
    const primaries = shownButtons(gp).filter((b) => b.classList.contains('btn-primary')).map((b) => b.textContent);
    // Flag on: the plan-check stop from the shared description. Flag off: its two tiles and the "Re-plan" go label.
    assert.equal(slot.querySelector('.ask-mcard-title').textContent, flag ? 'Your turn: run 2\'s plan failed 5 of 8 checks' : P_STOP.stop.head);
    assert.equal(slot.querySelectorAll('.qopt').length, flag ? 0 : 2, `flag ${flag}`);
    assert.equal(slot.querySelectorAll('.stopa-main').length, flag ? 1 : 0, `flag ${flag}`);
    if (flag) { assert.deepEqual(bar, []); assert.deepEqual(primaries, ['Re-plan run 2 for the 5 failed checks']); }
    else {
      assert.ok(bar.length >= 1, 'dev\'s bar keeps its answer');
      assert.deepEqual(shownButtons(slot).filter((b) => b.classList.contains('btn-primary')).map((b) => b.textContent), ['Re-plan']);
    }
    gp.querySelector('.gpage-more').dispatchEvent(new ctx.window.MouseEvent('click', { bubbles: true }));
    await ctx.settle(6);
    const items = [...ctx.window.document.querySelectorAll('[role^="menuitem"]')].map((x) => x.textContent.trim());
    assert.equal(items.some((x) => /Re-plan the rest/.test(x)), !flag, items.join(' | '));
    if (!flag) continue;
    ctx.dispatch({ type: 'question-resolved', runId: 'r2', id: P_STOP.id });
    await ctx.settle(6);
    assert.equal('stop' in slot.dataset, false, 'released');
  }
});

test('item 6: .qpanel-head is hidden only under a stop on the feature page', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../ui/public/shape/shape-it.css', import.meta.url), 'utf8');
  assert.deepEqual(css.match(/^.*\.gpage-question.*$/gm).filter((l) => !l.trim().startsWith('/*')), ['div.gpage-question[data-stop] .qpanel-head{display:none;}']);
});

test('item 7: the feature page and the Runs list say the card\'s word for a stop; a shape-feature frame refreshes it; a stale server word never outlives the answer', async () => {
  let slice = { kind: null, state: 'approval', stop: { reason: 'check', held: false } };
  let gets = 0;
  const groups = () => ({ groups: [{ ...D3_GROUPS().groups[0], smallRuns: true, members: [{ ...d3Member(1), slice: { kind: null, state: 'done' } }, { ...d3Member(2), status: 'running', slice }] }, GROUPS.groups[1]] });
  const { ctx } = await d3Boot({ feature: () => json(D3_FEATURE('being built')), extra: (url) => (url.startsWith('/api/run-groups') ? (gets += 1, json(groups())) : null) });
  ctx.dispatch({ type: 'hello', runs: [stopRun()] });
  ctx.go('feature/feat_1');
  await ctx.settle(12);
  // One entry per row; '' for a done row, which says no word (slice 8).
  const words = () => [...pageOf(ctx).querySelectorAll('.gpage-runs .run-member')].map((li) => li.querySelector('.run-member-state')?.textContent ?? '');
  assert.deepEqual(words(), ['', 'waiting for you']);
  slice = { kind: null, state: 'approval', stop: { reason: 'check', held: true, after: 1 } };
  const before = gets;
  ctx.dispatch({ type: 'shape-feature', id: 'feat_1' });
  await ctx.settle(8);
  assert.ok(gets > before, 'the groups were read again');
  assert.deepEqual(words(), ['', 'Answered · continues after run 1']);
  // The answer reached the run: this tab's live run asks nothing more, so the server's older word is dropped.
  ctx.dispatch({ type: 'question-resolved', runId: 'r2', id: P_STOP.id });
  await ctx.settle(6);
  assert.notEqual(words()[1], 'Answered · continues after run 1');
  const n = gets;
  ctx.dispatch({ type: 'shape-feature', id: 'feat_other' });
  await ctx.settle(6);
  assert.equal(gets, n, 'another feature\'s frame reads no groups');
});

test('item 8: a small-runs feature\'s Ship card reads Create 2 PRs, off with its reason as tooltip and description, then on and primary after the mark', async () => {
  const order = [{ index: 1, pipelineId: 'p1', title: 'A', pr: null, onto: null }, { index: 2, pipelineId: 'p2', title: 'B', pr: null, onto: null }];
  let smallRuns = { ...D3_SR('met'), order };
  const { ctx } = await d3Boot({ groups: smallGroups(), feature: () => json({ ...D3_FEATURE('met'), ship: { ...FEATURE.ship, smallRuns } }) });
  ctx.go('feature/feat_1');
  await ctx.settle(10);
  const gp = pageOf(ctx).querySelector('.gpage');
  const reason = 'Waiting for Compliance to confirm R-comp-1';
  assert.deepEqual(headControls(ctx), []);
  assert.equal(prRowText(ctx), 'Opens after your 1 mark');
  assert.ok(gp.querySelector('.gpage-card .run-status').textContent.includes(reason), 'the reason is visible, not only a tooltip');
  ctx.go('feature/feat_1/requirements');
  await ctx.settle(10);
  const card = () => shipCreate(ctx).closest('[data-ship-card]');
  const state = () => { const b = shipCreate(ctx); return [b.textContent, b.hasAttribute('disabled'), b.getAttribute('aria-disabled'), b.classList.contains('btn-primary'),
    b.getAttribute('title'), b.getAttribute('aria-description')]; };
  assert.deepEqual(state(), ['Create 2 PRs', false, 'true', false, 'Blocked: 1 to mark', 'Blocked: 1 to mark']);
  assert.equal(card().querySelector('.ask-shipcard-why'), null, 'no visible reason line on the card');
  assert.equal(card().querySelector('.ask-shipcard-count')?.textContent, '1 to mark');
  smallRuns = { ...smallRuns, waiting: [], blocked: false, reason: null, confirmed: smallRuns.confirmed.map((c) => ({ ...c, state: 'confirmed', mark: 'met' })) };
  ctx.dispatch({ type: 'shape-feature', id: 'feat_1' });
  await ctx.settle(10);
  assert.deepEqual(state(), ['Create 2 PRs', false, null, true, null, null]);
  ctx.go('feature/feat_1');
  await ctx.settle(10);
  assert.equal(gp.querySelector('.gpage-card .run-status').textContent.includes(reason), false);
  assert.equal(prRowText(ctx), 'Opens at Ship');
  assert.deepEqual(headControls(ctx), []);
});

test('slice 5: the Ship card\'s Create N PRs counts the new PRs: a listed run with an open PR and newPrs 3 reads Create 3 PRs', async () => {
  const pr = { url: 'https://github.com/me/repo/pull/40', number: 40, state: 'OPEN' };
  const order = [1, 2, 3, 4].map((i) => ({ index: i, pipelineId: `p${i}`, title: `S${i}`, pr: i === 2 ? pr : null, onto: null }));
  const slices = [1, 2, 3, 4].map((i) => ({ index: i, pipelineId: `p${i}`, pr: i === 2 ? pr : null }));
  const smallRuns = { ...D3_SR('met'), order, newPrs: 3 };
  const { ctx } = await d3Boot({ groups: smallGroups(), feature: () => json({ ...D3_FEATURE('met'), slices, ship: { ...FEATURE.ship, smallRuns } }) });
  ctx.go('feature/feat_1');
  await ctx.settle(10);
  assert.deepEqual(headControls(ctx), []);
  assert.equal(prRowText(ctx), '#40 is open');
  assert.equal(prRow(ctx).querySelector('a.rd-fact-link').getAttribute('href'), pr.url);
  ctx.go('feature/feat_1/requirements');
  await ctx.settle(10);
  assert.equal(shipCreate(ctx).textContent, 'Create 3 PRs');
});

// ── the Verifier's stop and several stops on the feature page ──
const V_SLICE = (url) => (url === '/api/shape/pipelines/pv/slice' ? json({ verifier: true, featureId: 'feat_1', threadId: null }) : null);
const READY_SR = () => ({ ...D3_SR('met'), confirmed: [], waiting: [], blocked: false, reason: null, order: [{ index: 1, pipelineId: 'p1', title: 'A', pr: null, onto: null }, { index: 2, pipelineId: 'p2', title: 'B', pr: null, onto: null }] });
const notReady = (verify, status = 'active') => ({ ...D3_FEATURE('met'), status, ...(verify ? { verify: { state: verify } } : {}), ship: { ...FEATURE.ship, ready: false, smallRuns: READY_SR() } });
const clickOn = (ctx, n) => n.dispatchEvent(new ctx.window.MouseEvent('click', { bubbles: true }));

test('the Verifier\'s question survives schedules-changed and another feature\'s frame: the pick, the panel and the focus stay', async () => {
  const { ctx } = await d3Boot({ groups: smallGroups(), feature: () => json(notReady('asking')), extra: V_SLICE });
  ctx.dispatch({ type: 'hello', runs: [verifierRun] });
  ctx.go('feature/feat_1');
  await ctx.settle(12);
  const slot = pageOf(ctx).querySelector('.gpage-question');
  const primary = () => slot.querySelector('.btn-primary').textContent;
  const tile = [...slot.querySelectorAll('.qopt')].find((t) => t.dataset.value === 'continue');
  clickOn(ctx, tile);
  await ctx.settle(4);
  assert.equal(primary(), 'Accept as is');
  tile.focus();
  for (const frame of [{ type: 'schedules-changed' }, { type: 'shape-feature', id: 'feat_other' }]) {
    ctx.dispatch(frame);
    await ctx.settle(12);
    assert.equal(slot.hidden, false, frame.type);
    assert.equal(primary(), 'Accept as is', frame.type);
    assert.ok(tile.isConnected, `${frame.type}: the same panel`);
    assert.equal(ctx.window.document.activeElement, tile, frame.type);
  }
});

test('a feature that is not ready to ship: one primary, no Create PR to press, nowhere "Ready to ship"; ready again unlocks the Ship card\'s', async () => {
  let body = notReady('asking');
  const { ctx } = await d3Boot({ groups: smallGroups(), feature: () => json(body), extra: V_SLICE });
  ctx.dispatch({ type: 'hello', runs: [verifierRun] });
  ctx.go('feature/feat_1');
  await ctx.settle(12);
  const gp = pageOf(ctx).querySelector('.gpage');
  const status = () => gp.querySelector('.gpage-card .run-status').textContent;
  const primaries = () => shownButtons(gp).filter((b) => b.classList.contains('btn-primary')).map((b) => b.textContent);
  const pressable = () => gp.querySelector('[data-act="ship-create"]:not([disabled])');
  assert.deepEqual(primaries(), ['Fix again']);
  assert.deepEqual(headControls(ctx), []);
  assert.equal(pressable(), null, 'locked while the Verifier asks');
  assert.equal(prRowText(ctx), 'Opens at Ship');
  assert.match(status(), /The Verifier waits for your answer/);
  assert.doesNotMatch(status(), /Ready to ship/);
  // Still checking: no question, the same lock with its own reason.
  body = notReady('verifying');
  ctx.dispatch({ type: 'question-resolved', runId: 'rv', id: V_STOP.id });
  ctx.dispatch({ type: 'shape-feature', id: 'feat_1' });
  await ctx.settle(10);
  assert.deepEqual([pressable(), primaries(), headControls(ctx)], [null, [], []]);
  // Slice 11 of the small runs (D12): while it checks, the head says so; slice 9 (D2): in the one checking line.
  assert.match(status(), /The Verifier is checking the result against the story criteria · round 1/);
  // `ready` alone moved: the head repaints, and the Ship card offers Create 2 PRs.
  body = { ...notReady('clean'), ship: { ...FEATURE.ship, ready: true, smallRuns: READY_SR() } };
  ctx.dispatch({ type: 'shape-feature', id: 'feat_1' });
  await ctx.settle(10);
  assert.deepEqual([primaries(), headControls(ctx)], [[], []]);
  assert.match(status(), /Ready to ship/);
  ctx.go('feature/feat_1/requirements');
  await ctx.settle(10);
  assert.deepEqual([shipCreate(ctx).disabled, primaries()], [false, ['Create 2 PRs']]);
});

test('the open, unanswered stop is the page\'s question, whichever member is current; the one on screen stays', async () => {
  const run = (n, pendingQuestion) => ({ runId: `r${n}`, pipelineId: `p${n}`, title: `Slice ${n}`, projectDir: '/tmp/p', status: 'running', kind: 'run', startedAt: '2026-01-01T00:00:00Z', ...(pendingQuestion ? { pendingQuestion } : {}) });
  const stopOf = (n) => ({ ...P_STOP, id: `plan-${n}`, stop: { ...P_STOP.stop, run: n, head: `Run ${n} · the plan check did not pass` } });
  const live = (n, held) => ({ ...d3Member(n), status: 'running', slice: { kind: null, state: 'approval', ...(held === undefined ? {} : { stop: { reason: 'check', held, ...(held ? { after: 2 } : {}) } }) } });
  // Run 1 works again, run 2 stops on its own question.
  let members = [live(1), live(2, false)];
  const posts = [];
  const { ctx } = await d3Boot({ feature: () => json(D3_FEATURE('being built')), extra: (url, o) => {
    if (url.startsWith('/api/run-groups')) return json({ groups: [{ ...smallGroups().groups[0], members }, GROUPS.groups[1]] });
    if (url.startsWith('/api/answer')) { posts.push(JSON.parse(o.body)); return json({ ok: true }); }
    return null;
  } });
  ctx.dispatch({ type: 'hello', runs: [run(1), run(2, stopOf(2))] });
  ctx.go('feature/feat_1');
  await ctx.settle(12);
  const slot = pageOf(ctx).querySelector('.gpage-question');
  assert.equal(slot.hidden, false, 'run 2\'s question is on the page');
  assert.ok(slot.textContent.includes('Your turn: run 2\'s plan failed 5 of 8 checks'));
  // Run 1 stops too: the question on screen is not swapped under the person.
  ctx.dispatch({ type: 'question', runId: 'r1', ...stopOf(1) });
  await ctx.settle(8);
  assert.ok(slot.textContent.includes('Your turn: run 2\'s plan failed 5 of 8 checks'));
  // Run 2's answer is held: run 1's open stop takes the place.
  members = [live(1, false), live(2, true)];
  ctx.dispatch({ type: 'shape-feature', id: 'feat_1' });
  await ctx.settle(12);
  assert.ok(slot.textContent.includes('Your turn: run 1\'s plan failed 5 of 8 checks'), slot.textContent);
  assert.equal(slot.querySelectorAll('.qopt').length, 0, 'a member run\'s plan-check stop draws no tiles');
  assert.equal(slot.querySelectorAll('.stopa-main').length, 1, 'it draws the one anatomy');
  clickOn(ctx, slot.querySelector('.btn-primary'));
  await ctx.settle(6);
  assert.deepEqual(posts.map((x) => [x.runId, x.id]), [['r1', 'plan-1']]);
});

test('a member current through its PR does not hide the Verifier\'s question', async () => {
  const failing = { number: 7, url: 'https://github.com/a/b/pull/7', state: 'OPEN', checks: { state: 'failing', failed: 1, total: 2 } };
  const groups = smallGroups({ members: [{ ...d3Member(1), pr: failing }, d3Member(2)] });
  const { ctx } = await d3Boot({ groups, feature: () => json(notReady('asking')), extra: V_SLICE });
  ctx.dispatch({ type: 'hello', runs: [verifierRun] });
  ctx.go('feature/feat_1');
  await ctx.settle(12);
  const slot = pageOf(ctx).querySelector('.gpage-question');
  assert.equal(pageOf(ctx).querySelector('.gpage-card .run-status').dataset.state, 'needs-you', 'a member is current through its PR');
  assert.equal(slot.hidden, false);
  assert.ok(slot.textContent.includes('Verifier · 1 gap left'));
});


// ---- Shaper small runs s4 (R-ux-1, R-arch-4): the feature page's Runs tab reads the shared run status ----
const S4_SLICE = (over) => ({ state: 'planned', kind: 'build', buildsOn: [], waitsFor: [], cannotStart: null, nextTurn: false, stop: null, ...over });
const s4Members = () => [
  { ...d3Member(1), status: 'done', slice: S4_SLICE({ state: 'done' }) },
  { ...d3Member(2), pipelineId: 'p2', status: 'running', slice: S4_SLICE({ state: 'approval', buildsOn: [1], stop: { reason: 'requirement', held: false } }) },
  { ...d3Member(3), pipelineId: 'p3', status: 'running', slice: S4_SLICE({ state: 'held', buildsOn: [1], stop: { reason: 'check', held: true, after: 2 } }) },
  { ...d3Member(4), pipelineId: 'p4', status: 'error', slice: S4_SLICE({ state: 'error', buildsOn: [1] }) },
];
const s4Groups = () => ({ groups: [{ ...GROUPS.groups[0], smallRuns: true, members: s4Members() }, GROUPS.groups[1]] });

test('s4: a marked feature with the flag on draws the held ring, "?" and "!" in the Runs tab; with the flag off no row has data-mark', async () => {
  for (const flag of [true, false]) {
    const { ctx } = await d3Boot({ flag, feature: () => json(D3_FEATURE('being built')), groups: s4Groups() });
    ctx.go('feature/feat_1');
    await ctx.settle(10);
    const runs = pageOf(ctx).querySelector('.gpage-runs');
    assert.ok(runs, 'the Runs tab painted');
    if (flag) {
      assert.ok(runs.querySelector('.status-dot.is-dashed-ring'), 'a held answer: the dashed ring');
      assert.ok(runs.querySelector('.status-dot[data-symbol="question"]'));
      assert.ok(runs.querySelector('.status-dot[data-symbol="alert"]'));
      assert.equal(runs.querySelectorAll('.status-dot[data-symbol="question"]').length, 1, 'the held answer shows no "?"');
      assert.equal(runs.querySelector('.run-member[data-key="p3"] .run-member-state').textContent, 'Answered · continues after run 2');
    } else {
      assert.equal(runs.querySelector('[data-mark]'), null);
      assert.equal(runs.querySelector('.is-dashed-ring, .is-ink-ring'), null);
    }
  }
});

// ── Shaper small runs slice 7 (R-po-5): the app hands the marked feature page its state line and need-you count ───────
const s7Sl = (index, state, over = {}) => ({ index, title: `Slice ${index}`, state, pipelineId: state === 'planned' ? null : `p${index}`,
  ticketId: `t${index}`, pr: null, kind: 'build', waitsFor: [], buildsOn: [], nextTurn: false, cannotStart: false, stop: null, ...over });
const s7Stop = (reason) => ({ stop: { reason, held: false } });
const S7_SLICES = [s7Sl(1, 'done'), s7Sl(2, 'approval', s7Stop('requirement')), s7Sl(4, 'questions', s7Stop('check')), s7Sl(5, 'error'),
  s7Sl(6, 'running'), s7Sl(9, 'planned', { nextTurn: true }), s7Sl(11, 'questions', s7Stop('check'))];
const s7Ask = (index, failed = false) => ({ index, runId: failed ? null : `r${index}`, pipelineId: `p${index}`, id: failed ? null : `q${index}`,
  kind: failed ? null : 'gate', reason: failed ? null : 'check', failed, holdsUp: [] });
const S7_ASKS = [s7Ask(2), s7Ask(4), s7Ask(5, true), s7Ask(11)];
const s7Feature = (asks) => ({ ...FEATURE, status: 'active', total: 7, done: 1, slices: S7_SLICES, asks, ask: asks[0] || null,
  ship: { ready: false, mode: null, smallRuns: { owned: [], confirmed: [], waiting: [], blocked: false, reason: null, order: [], care: null } } });
const S7_STATUS = { done: 'done', approval: 'running', questions: 'running', running: 'running', error: 'error', planned: 'scheduled' };
const S7_GROUPS = { groups: [{ ...GROUPS.groups[0], smallRuns: true, members: S7_SLICES.map((sl) => ({ ...member(sl.index), pipelineId: sl.pipelineId,
  ticketId: sl.pipelineId ? null : sl.ticketId, status: S7_STATUS[sl.state], ticket: sl.pipelineId ? null : { status: 'scheduled' }, slice: sl })) }] };
/** Run 6's live frames: a Care plan graph with the code reviewer active, so its word is "reviewing". */
function s7LiveRun6(ctx) {
  const node = (id, key) => ({ id, kind: 'agent', key, x: 0, y: 0, label: key, ports: { inputs: [], outputs: [] } });
  ctx.dispatch({ type: 'hello', runs: [{ runId: 'r6', pipelineId: 'p6', title: 'Slice 6', projectDir: '/tmp/p', status: 'running', kind: 'run', startedAt: '2026-01-01T00:00:00Z' }] });
  ctx.dispatch({ type: 'state', runId: 'r6', id: 'p6', status: 'running',
    stepper: { version: 2, template: { id: 'wf_shape_slice_req' }, careRun: { position: 'balanced' }, graph: { nodes: [node('n_impl', 'implementer'), node('n_review', 'reviewer')], wires: [] } },
    steps: [{ key: 'x:n_review:1', executionId: 'x:n_review:1', nodeId: 'n_review', ordinal: 1, cycle: 1, status: 'start', startedAt: '2026-01-01T00:00:00Z' }],
    active: [{ nodeId: 'n_review', executionId: 'x:n_review:1' }] });
}

test('s7: the marked feature page shows "Run 6 of 7 · reviewing" and "4 need you" once; a shape-feature frame alone moves both, and at zero the chip goes', async () => {
  let feature = s7Feature(S7_ASKS);
  let late = null;      // while set, the feature answers only after the run groups did (and repainted the page)
  const { ctx } = await d3Boot({ feature: () => (late ? new Promise((r) => late.push(() => r(json(feature)))) : json(feature)), groups: S7_GROUPS });
  const frame = async () => {
    late = [];
    ctx.dispatch({ type: 'shape-feature', id: 'feat_1' });
    await ctx.settle(10);
    assert.ok(late.length, 'the frame refetched the feature');
    const held = late;
    late = null;
    for (const release of held) release();
    await ctx.settle(10);
  };
  s7LiveRun6(ctx);
  await ctx.settle(6);
  ctx.go('feature/feat_1');
  await ctx.settle(10);
  const gp = pageOf(ctx).querySelector('.gpage');
  const detail = () => gp.querySelector('.gpage-card .run-status-detail').textContent;
  const chips = () => [...gp.querySelectorAll('.rd-title-row [data-need]')].map((c) => c.textContent);
  assert.equal(gp.querySelector('.run-member[data-key="p6"] .run-member-state').textContent, 'Review', 'the fixture: run 6\'s snapshot is loaded');
  assert.equal(detail(), 'Run 6 of 7 · reviewing');
  assert.deepEqual(chips(), ['4 need you']);
  assert.equal(gp.textContent.match(/\bneed you/g)?.length, 1);   // no trailing \b: the chip's text runs into the next word
  // Run 4's stop is answered in another view and the re-planned feature gains run 10: only the feature frame says so.
  feature = { ...s7Feature(S7_ASKS.filter((a) => a.index !== 4)), total: 8, slices: [...S7_SLICES.map((x) => (x.index === 9 ? { ...x, nextTurn: false } : x)), s7Sl(10, 'planned', { nextTurn: true })] };
  await frame();
  assert.equal(detail(), 'Run 6 of 8 · reviewing');
  assert.deepEqual(chips(), ['3 need you']);
  feature = s7Feature([]);
  await frame();
  assert.equal(gp.querySelector('[data-need]'), null, 'nothing at zero');
});

test('s7 R-arch-9: with the flag off the marked feature page has no count and keeps today\'s line', async () => {
  const { ctx } = await d3Boot({ flag: false, feature: () => json(s7Feature(S7_ASKS)), groups: S7_GROUPS });
  s7LiveRun6(ctx);
  await ctx.settle(6);
  ctx.go('feature/feat_1');
  await ctx.settle(10);
  const gp = pageOf(ctx).querySelector('.gpage');
  assert.ok(gp, 'the group page rendered');
  assert.equal(gp.querySelector('[data-need]'), null);
  assert.doesNotMatch(gp.querySelector('.gpage-card .run-status').textContent, /next: run/);
});

// A run held on a clash: the feature page's card, under Requirements, shows the reason each shape-feature frame
// brings.
test('the marked feature page\'s Requirements shows the held reason, and a frame that changes only the reason repaints it', async () => {
  const slices = S7_SLICES.map((x) => (x.index === 9 ? s7Sl(9, 'held', { pipelineId: null }) : x));
  const held = (reason) => ({ ...s7Feature([]), slices, held: { index: 9, ticketId: 't9', ...(reason ? { reason } : {}) } });
  let feature = held(null);
  const { ctx } = await d3Boot({ feature: () => json(feature), groups: S7_GROUPS });
  ctx.go('feature/feat_1/requirements');
  await ctx.settle(10);
  const held0 = () => pageOf(ctx).querySelector('.gpage-panel[data-tab="requirements"] .gpage-overview .shape-feature-held');
  const why = () => held0()?.querySelector('.shape-feature-held-why')?.textContent;
  // Slice 8: a marked feature's held run is a described stop: its title says it, with no reason line.
  assert.equal(held0()?.querySelector('.ask-mcard-title')?.textContent, 'Your turn: start run 9', 'the fixture: the card draws the held stop');
  assert.equal(why(), undefined);
  for (const reason of ['runs 2 and 4 clash in src/a.mjs', 'runs 2 and 4 clash in src/b.mjs']) {
    feature = held(reason);
    ctx.dispatch({ type: 'shape-feature', id: 'feat_1' });
    await ctx.settle(10);
    assert.equal(why(), `Run 9 is held: ${reason}`);
  }
});

// ── Shaper small runs slice 10 (R-ux-3): the app hands the marked feature page its slices for "Show order" ───────────
const s10Slices = () => SIXTEEN_RUN_LINKS.map(({ run, dependsOn }) => s7Sl(run, 'planned', { buildsOn: [...dependsOn], waitsFor: [...dependsOn] }));
const s10Feature = (marked) => ({ ...FEATURE, status: 'active', total: 16, done: 0, slices: s10Slices(), asks: [], ask: null,
  ship: { ready: false, mode: null, ...(marked ? { smallRuns: D3_SR() } : {}) } });
const s10Groups = (marked) => ({ groups: [{ ...GROUPS.groups[0], ...(marked ? { smallRuns: true } : {}),
  members: s10Slices().map((sl) => ({ ...member(sl.index), pipelineId: null, ticketId: sl.ticketId, status: 'scheduled',
    ticket: { status: 'scheduled' }, ...(marked ? { slice: sl } : {}) })) }, GROUPS.groups[1]] });
/** The 16-run feature page, opened. The Runs layout is the narrow slide, where bare #runs is the list itself (side by
 *  side it reopens this very page) and the page root is kept for the way back. */
async function s10Open({ flag = true, marked = true } = {}) {
  const { ctx, calls } = await d3Boot({ flag, feature: () => json(s10Feature(marked)), groups: s10Groups(marked) });
  ctx.window.document.getElementById('runs-shell').dataset.layout = 'slide';
  ctx.go('feature/feat_1');
  await ctx.settle(10);
  const gp = pageOf(ctx).querySelector('.gpage');
  assert.ok(gp, 'the group page rendered');
  assert.equal(gp.querySelectorAll('.gpage-runs .run-member').length, 16, 'the fixture: all 16 runs are on the Runs tab');
  assert.ok(calls.feature >= 1, 'the fixture: the feature view was fetched');
  return { ctx, gp };
}
const s10Toggle = (ctx) => {
  const t = pageOf(ctx).querySelector('.gpage-order-toggle');
  assert.ok(t, 'the Runs tab offers Show order');
  return t;
};
function s10Assert(ctx, open, why) {
  const t = s10Toggle(ctx);
  assert.equal(t.getAttribute('aria-expanded'), String(open), why);
  assert.equal(t.textContent, open ? 'Hide order' : 'Show order', why);
  assert.equal(pageOf(ctx).querySelectorAll('.rom').length, open ? 1 : 0, why);
}
const s10Go = async (ctx, hash) => { ctx.go(hash); await ctx.settle(10); };

test('s10: a marked 16-run feature\'s Runs tab offers Show order, closed', async () => {
  const { ctx } = await s10Open();
  s10Assert(ctx, false, 'first open');
  assert.equal(pageOf(ctx).querySelectorAll('.gpage-order-toggle').length, 1);
  s10Toggle(ctx).click();
  s10Assert(ctx, true, 'after a click');
  assert.equal(pageOf(ctx).querySelectorAll('.rom .rom-run').length, 16);
});

test('s10: flag off → no Show order', async () => {
  const { ctx } = await s10Open({ flag: false });
  assert.equal(pageOf(ctx).querySelector('.gpage-order'), null);
});

test('s10: flag on, unmarked feature → no Show order', async () => {
  const { ctx } = await s10Open({ marked: false });
  assert.equal(pageOf(ctx).querySelector('.gpage-order'), null);
});

test('s10: a tab switch inside the page, and a feature frame, keep it open', async () => {
  const { ctx } = await s10Open();
  s10Toggle(ctx).click();
  await s10Go(ctx, 'feature/feat_1/decisions');
  await s10Go(ctx, 'feature/feat_1');
  s10Assert(ctx, true, 'back on the Runs tab');
  ctx.dispatch({ type: 'shape-feature', id: 'feat_1' });
  await ctx.settle(10);
  s10Assert(ctx, true, 'after a shape-feature frame');
});

test('s10: closed again after #runs and back', async () => {
  const { ctx, gp } = await s10Open();
  s10Toggle(ctx).click();
  s10Assert(ctx, true, 'opened');
  await s10Go(ctx, 'runs');
  assert.equal(ctx.window.location.hash, '#runs', 'the fixture: the Runs list, not this page again');
  await s10Go(ctx, 'feature/feat_1');
  assert.equal(pageOf(ctx).querySelector('.gpage'), gp, 'the fixture: the same page root is kept');
  s10Assert(ctx, false, 'back from #runs');
  s10Toggle(ctx).click();
  s10Assert(ctx, true, 'opened again');
  await s10Go(ctx, 'chat/new');
  await s10Go(ctx, 'feature/feat_1');
  s10Assert(ctx, false, 'back from #chat/new');
});

// ── Shaper small runs slice 8 (R-ux-1): a held or released resume changes only the slice's resume fields ─────────
test('s8: a feature frame that only adds heldResume or resumeAfter to run 6 repaints the feature page rows', async () => {
  const slices = (six = {}) => [s7Sl(1, 'done'), s7Sl(4, 'running'), s7Sl(6, 'paused', six)];
  const view = (six) => ({ ...s7Feature([]), total: 3, done: 1, slices: slices(six) });
  const groups = { groups: [{ ...GROUPS.groups[0], smallRuns: true, members: slices().map((sl) => ({ ...member(sl.index), pipelineId: sl.pipelineId,
    status: sl.state, slice: sl })) }] };
  let feature = view();
  let stall = false;      // once set, the run groups never answer: only the feature fetch can repaint the page
  const { ctx, calls } = await d3Boot({ feature: () => json(feature), groups,
    extra: (url) => (stall && url.startsWith('/api/run-groups') ? new Promise(() => {}) : null) });
  ctx.go('feature/feat_1');
  await ctx.settle(10);
  const title = pageOf(ctx).querySelector('.gpage-title');
  assert.equal(pageOf(ctx).querySelectorAll('.gpage-runs .run-member').length, 3, 'the fixture: the Runs tab painted');
  stall = true;
  // Every paint of the group page writes its title again: count those writes.
  // The callback receives the records the observer delivers (takeRecords alone would miss the delivered ones).
  let writes = 0;
  const observer = new ctx.window.MutationObserver((records) => { writes += records.length; });
  observer.observe(title, { childList: true, characterData: true, subtree: true });
  const frame = async (next) => {
    feature = next;
    const before = calls.feature;
    await ctx.settle(2);
    writes = 0;
    ctx.dispatch({ type: 'shape-feature', id: 'feat_1' });
    await ctx.settle(10);
    assert.ok(calls.feature > before, 'the frame refetched the feature');
    return writes + observer.takeRecords().length > 0;
  };
  assert.equal(await frame(view()), false, 'control: the same view repaints nothing');
  assert.equal(await frame(view({ resumeAfter: 4 })), true, 'resumeAfter appears');
  assert.equal(await frame(view({ heldResume: { after: 4 } })), true, 'the resume is held');
  assert.equal(await frame(view({ heldResume: { after: 2 } })), true, 'held behind another run');
  assert.equal(await frame(view()), true, 'the hold is gone');
  observer.disconnect();
});

// ── Shaper small runs slice 11 (R-ux-2): the page's footer Resume says which run it would wait for ───────────────
const S11_STATUS = { ...S7_STATUS, paused: 'paused', stopped: 'stopped' };
/** Six runs. `states[k-1]` is run k's slice state, `over[k]` its extra slice fields; the view halts at run `halted`. */
const s11View = (states, over, halted) => ({ ...s7Feature([]), total: 6, done: states.filter((s) => s === 'done').length,
  halted: { index: halted, state: states[halted - 1], waiting: [] }, slices: states.map((st, i) => s7Sl(i + 1, st, over[i + 1])) });
const s11Groups = (view) => ({ groups: [{ ...GROUPS.groups[0], smallRuns: true, members: view.slices.map((sl) => ({ ...member(sl.index), pipelineId: sl.pipelineId,
  ticketId: sl.pipelineId ? null : sl.ticketId, status: S11_STATUS[sl.state], ticket: sl.pipelineId ? null : { status: 'scheduled' }, slice: sl })) }] });
// The Verifier's state: runs 1–3 done, run 4 paused, run 5 not started, run 6 working.
const S11_PAUSED_FIRST = ['done', 'done', 'done', 'paused', 'planned', 'running'];
/** The feature page on its Requirements tab, where the footer and the Shaper view's own controls are both mounted. `show(next)`
 *  delivers a feature frame; the run groups stop answering first, so only the feature fetch can repaint the page. */
async function s11Page(first) {
  let feature = first;
  let stall = false;
  const { ctx, calls } = await d3Boot({ feature: () => json(feature), groups: s11Groups(first),
    extra: (url) => (stall && url.startsWith('/api/run-groups') ? new Promise(() => {}) : null) });
  ctx.go('feature/feat_1/requirements');
  await ctx.settle(12);
  const footer = () => [...pageOf(ctx).querySelectorAll('.gpage-actions [data-model-action="resume"]')].filter((b) => !b.hidden);
  const resumes = () => shownButtons(pageOf(ctx).querySelector('.gpage')).filter((b) => /^Resume\b/.test(b.textContent)).map((b) => b.textContent);
  const show = async (next) => {
    stall = true;
    feature = next;
    const before = calls.feature;
    ctx.dispatch({ type: 'shape-feature', id: 'feat_1' });
    await ctx.settle(10);
    assert.ok(calls.feature > before, 'the frame refetched the feature');
  };
  return { ctx, footer, resumes, show };
}

test('s11 (R-ux-2): paused run 4 before working run 6: the page shows 1 Resume, in the footer, reading "Resume after run 6"', async () => {
  const { footer, resumes } = await s11Page(s11View(S11_PAUSED_FIRST, { 4: { resumeAfter: 6 } }, 4));
  assert.equal(footer().length, 1, 'the fixture: the footer offers run 4\'s Resume');
  assert.equal(footer()[0].textContent, 'Resume after run 6');
  assert.deepEqual(resumes(), ['Resume after run 6'], 'one Resume on the page, never the view\'s as well');
});

test('s11 (R-ux-2): the focused footer Resume is relabelled in place: plain "Resume" without resumeAfter and once held', async () => {
  const view = (four) => s11View(S11_PAUSED_FIRST, { 4: four }, 4);
  const { ctx, footer, resumes, show } = await s11Page(view({ resumeAfter: 6 }));
  const button = footer()[0];
  assert.equal(button.textContent, 'Resume after run 6');
  button.focus();
  for (const [name, four, label] of [
    ['no resumeAfter', {}, 'Resume'],
    ['the preview is back', { resumeAfter: 6 }, 'Resume after run 6'],
    ['the resume is held', { heldResume: { after: 6 } }, 'Resume'],
  ]) {
    await show(view(four));
    assert.deepEqual(resumes(), [label], name);
    assert.equal(footer()[0], button, `${name}: the same button`);
    assert.equal(ctx.window.document.activeElement, button, `${name}: it keeps the focus`);
  }
});

test('s11 (R-ux-2): the label is the one of the run the footer resumes, not of the run the view halts at', async () => {
  // Run 3 stopped halts the view; the footer's Resume acts on paused run 4.
  const states = ['done', 'done', 'stopped', 'paused', 'planned', 'running'];
  const { footer, resumes } = await s11Page(s11View(states, { 4: { resumeAfter: 6 } }, 3));
  assert.equal(footer().length, 1, 'the fixture: the footer offers run 4\'s Resume');
  assert.deepEqual(resumes(), ['Resume after run 6']);
});

test('R-ux-2 example: on run 6, the control reads that it resumes after run 4 (run 4 working: no footer Resume, 1 Resume on the page)', async () => {
  const states = ['done', 'done', 'done', 'running', 'planned', 'paused'];
  const { footer, resumes } = await s11Page(s11View(states, { 6: { resumeAfter: 4 } }, 6));
  assert.deepEqual(footer().map((b) => b.textContent), []);
  assert.deepEqual(resumes(), ['Resume after run 4']);
});

// ── Feature page slice 6 (R-ux-3, R-arch-2): Overview · Requirements · Decisions · Cost · Log, Mark and ship ──────
const S6_TABS = ['Overview', 'Story criteria', 'Decisions', 'Cost', 'Log'];
const S6_RUNS = (n) => Array.from({ length: n }, (_, i) => i + 1);
const s6Log = () => [{ key: 'outline', run: null, text: 'Split into 6 runs', detail: [] }, { key: 'r1-plan', run: 1, text: 'Plan approved', detail: [] }];
/** The small-runs ledger of a ready feature: one confirmed requirement, waiting for its mark unless `state` says so. */
const s6Ledger = (n, state = 'waiting') => {
  const base = D3_SR('met');
  const done = state === 'confirmed';
  return { ...base,
    confirmed: [{ ...base.confirmed[0], state, mark: done ? 'met' : null,
      shown: { ...base.confirmed[0].shown, word: done ? 'met' : 'Compliance', text: `confirmed by a person · ${done ? 'met' : 'Compliance'}`, mark: done ? 'check' : 'wait' } }],
    waiting: done ? [] : ['R-comp-1'], blocked: !done, reason: done ? null : 'Waiting for Compliance to confirm R-comp-1',
    order: S6_RUNS(n).map((i) => ({ index: i, pipelineId: `p${i}`, title: `Slice ${i}`, pr: null, onto: null })) };
};
const s6Feature = ({ n = 6, state = 'waiting', ship = {}, log = s6Log(), over = {} } = {}) => ({ ...D3_FEATURE('met'), status: 'done', total: n, done: n, log,
  slices: S6_RUNS(n).map((i) => ({ index: i, title: `Slice ${i}`, state: 'done', pipelineId: `p${i}`, pr: null })),
  ship: { ...FEATURE.ship, ready: true, mode: null, smallRuns: s6Ledger(n, state), ...ship }, ...over });
/** `n` runs at $2 plus the Verifier rounds `checks` ([pipelineId, round, usd, status]), as /api/run-groups sends them. */
const s6Cost = (n, checks) => ({
  usd: n * 2 + checks.reduce((a, c) => a + c[2], 0),
  byPipeline: Object.fromEntries([...S6_RUNS(n).map((i) => [`p${i}`, 2]), ...checks.map(([id, , usd]) => [id, usd])]),
  checks: Object.fromEntries(checks.map(([id, round, , status], i) => [id, { round, at: `2026-10-18T0${i + 1}:00:00Z`, status }])),
});
const S6_CHECKS = [['pv1', 1, 1, 'done'], ['pv2', 2, 0.5, 'done']];
const s6Groups = (n = 6, cost = s6Cost(n, S6_CHECKS)) => ({ groups: [{ ...GROUPS.groups[0], smallRuns: true, members: S6_RUNS(n).map(d3Member), cost }, GROUPS.groups[1]] });
const s6History = (n) => S6_RUNS(n).map((i) => ({ id: `p${i}`, projectKey: 'acme', title: `Slice ${i}`, status: 'done', mtime: Date.now() }));

async function s6Open({ n = 6, feature = () => json(s6Feature({ n })), groups = s6Groups(n), hash = 'feature/feat_1', flag = true, level = '' } = {}) {
  const { ctx, calls } = await d3Boot({ flag, groups, feature,
    extra: (url) => (url.startsWith('/api/history') ? json({ pipelines: s6History(n) })
      : url.startsWith('/api/pr/remotes') ? json({ ok: true, chain: ['main'], remotes: [], defaults: {} }) : null) });
  const doc = ctx.window.document;
  if (level) { doc.documentElement.dataset.level = level; doc.dispatchEvent(new ctx.window.Event('worca:level')); }
  const scrolls = [];
  ctx.window.Element.prototype.scrollIntoView = function (arg) { scrolls.push({ node: this, arg }); };
  calls.before = calls.feature;      // the shared app may still hold an earlier test's feature page: count from this visit
  ctx.go(hash);
  await ctx.settle(12);
  const gp = () => pageOf(ctx).querySelector('.gpage');
  const q = (sel) => pageOf(ctx).querySelector(sel);
  const go = async (to) => { ctx.go(to); await ctx.settle(10); };
  return { ctx, calls, doc, scrolls, gp, q, go };
}
const s6Shown = (gp) => [...gp.querySelectorAll('.gpage-tabs .rd-tab')].filter((t) => !t.hidden).map((t) => t.textContent);
const s6Selected = (gp) => gp.querySelector('.rd-tab[aria-selected="true"]').dataset.tab;
const s6CostRows = (p) => [...p.gp().querySelectorAll('.gpage-panel[data-tab="cost"] .gpage-cost tbody tr')]
  .map((r) => [r.querySelector('td[data-label="Run"]').textContent, r.querySelector('td[data-label="Cost"]').textContent]);
const s6Foot = (p) => p.q('.gpage-panel[data-tab="cost"] .gpage-cost tfoot')?.textContent;
const s6Card = (p) => p.q('.gpage-panel[data-tab="requirements"] [data-ship-card]');
// One next step per feature (R-po-5): the head's main, and the reader's step as the server sends it in both wordings.
const headMain = (p) => p.q('.gpage-card .rd-sheet-head [data-act="next-main"]');
const nxWord = (p) => p.q('.gpage-card .run-status-word')?.textContent;
const nxDetail = (p) => p.q('.gpage-card .run-status-detail')?.textContent;
const nxReader = (kind, key, word, title, main = null) => ({ kind, key, word, title,
  detail: title ? title.replace(/^Your turn: /, '').replace(/^./, (c) => c.toUpperCase()) : null, main, offReason: null });
const nx = (technical, plain = technical) => ({ kind: technical.kind, key: technical.key, technical, plain });
const nxShip = (title, label, go, word = 'Needs you') => nxReader('ship', 'ship', word, title, { label, value: go, go, run: null });
const NX_ONE_MARK = nx(nxShip('Your turn: mark 1 requirement', 'Mark 1 requirement', 'mark'));
const NX_STOPPED = nxReader('stop', 'run-3', 'Needs you', 'Your turn: run 3 stopped', { label: 'Resume run 3', value: 'resume', go: 'act', run: 3 });
const nxPosts = (ctx) => ctx.calls.filter((c) => c.opts.method === 'POST' && c.url.startsWith('/api/shape/')).map((c) => c.url);
/** A ready 6-run feature whose first confirmed row is marked and whose next 2 wait: R-comp-1 is the first open mark. */
const nxMarksFeature = () => {
  const base = s6Ledger(6, 'waiting');
  const waiting = base.confirmed[0];
  const smallRuns = { ...base, waiting: ['R-comp-1', 'R-ux-2'], confirmed: [
    { ...waiting, id: 'R-po-9', state: 'confirmed', mark: 'met', shown: { ...waiting.shown, word: 'met', text: 'confirmed by a person · met', mark: 'check' } },
    waiting, { ...waiting, id: 'R-ux-2' }] };
  return s6Feature({ ship: { smallRuns }, over: { next: nx(nxShip('Your turn: mark 2 requirements', 'Mark 2 requirements', 'mark')) } });
};
const s6Lines = (p) => [...p.gp().querySelectorAll('.gpage-panel[data-tab="logs"] ol.shape-log-list .plan-check-label')].map((x) => x.textContent);
// Shaper slice 5 (E1-E5): the record the layout's Log is drawn from: base merges, one per run, run 1 the oldest.
const s5Merge = (run, at = `2026-01-15T10:${String(run).padStart(2, '0')}:00.000Z`) => ({ key: `e-${run}`, run, at, kind: 'event', by: 'worca', source: 'base',
  text: 'Base `dev` moved: merged into `worca/c` (3 commits).' });
const s5Record = (n = 2) => ({ history: Array.from({ length: n }, (_, i) => s5Merge(i + 1)), logFacts: { runs: [], rounds: [], checks: [] } });
const s5Sentence = (run) => `The project changed meanwhile; run ${run} starts from the newest version`;
const S5_LEAD = 'What happened while this feature was built, the newest first. Nothing here needs you.';
const s5Panel = (p) => p.q('.gpage-panel[data-tab="logs"]');
const s5Fold = (p) => s5Panel(p).querySelector('button.plan-check-line');

test('R-ux-3 example: a feature with an open mark shows the five tabs and "Mark 1 requirement" in the status head; the button opens Requirements at the first open mark; Cost lists 6 runs plus 2 Verifier rounds and a total equal to their sum; Log holds the one list and the shut Run logs fold', async () => {
  const p = await s6Open({ feature: () => json(s6Feature({ over: { next: NX_ONE_MARK, ...s5Record() } })) });
  assert.deepEqual(s6Shown(p.gp()), S6_TABS);
  assert.equal(headMain(p)?.textContent, 'Mark 1 requirement');
  assert.equal(p.q('.gpage-markship'), null);
  await p.go('feature/feat_1/cost');
  assert.equal(s6Selected(p.gp()), 'cost');
  const rows = s6CostRows(p);
  assert.equal(rows.length, 8, JSON.stringify(rows));
  rows.slice(0, 6).forEach(([run], i) => assert.match(run, new RegExp(`${i + 1}.*Slice ${i + 1}`)));
  assert.deepEqual(rows.slice(6), [['Verifier · round 1', '$1.00'], ['Verifier · round 2', '$0.50']]);
  const sum = rows.reduce((a, [, cost]) => a + Number(cost.slice(1)), 0);
  assert.equal(sum, 13.5);
  assert.match(s6Foot(p), /Total\s*\$13\.50/);
  await p.go('feature/feat_1/logs');
  assert.equal(s6Selected(p.gp()), 'logs');
  const logs = p.q('.gpage-panel[data-tab="logs"]');
  const logLead = logs.querySelector('p.shape-log-lead')?.textContent;
  assert.ok(logLead.startsWith(S5_LEAD.replace('Nothing here needs you.', '')), logLead);
  assert.match(logLead, /waiting for you$/);
  assert.doesNotMatch(logLead, /Nothing here needs you/, 'an open mark waits: the link takes that sentence\'s place');
  assert.equal(logs.querySelector('ul.gpage-logs').hidden, true, 'no separate runs list');
  assert.doesNotMatch(logs.textContent, /Step log|Split into 6 runs|Plan approved/);
  assert.equal(logs.querySelector('ol.shape-feature-log'), null);
  assert.equal(logs.querySelector('ol.shape-log-list')?.getAttribute('aria-label'), 'Log');
  assert.deepEqual(s6Lines(p), [s5Sentence(2), s5Sentence(1)], 'newest first');
  const fold = s5Fold(p);
  assert.equal(fold?.querySelector('.plan-fold-text').textContent, 'Run logs · 6 runs', 'Expert, technical wording');
  assert.notEqual(fold.getAttribute('aria-expanded'), 'true');
  const linksOf = (sel) => [...logs.querySelectorAll(sel)].map((a) => [a.textContent, a.getAttribute('href')]);
  const inFold = linksOf('.shape-feature-logtab div.plan-checks a');
  assert.equal(inFold.length, 6);
  for (const [text, href] of inFold) assert.deepEqual([text, /\/details\/logs$/.test(href)], ['Open logs', true], href);
  assert.deepEqual(inFold, linksOf('ul.gpage-logs a'), 'one builder: the same run pages as the hidden list');
  assert.ok(logs.querySelector('ol.shape-log-list').compareDocumentPosition(fold) & p.ctx.window.Node.DOCUMENT_POSITION_FOLLOWING);
  await p.go('feature/feat_1');
  headMain(p).click();
  await p.ctx.settle(12);
  assert.equal(p.ctx.window.location.hash, '#feature/feat_1/requirements');
  assert.equal(s6Selected(p.gp()), 'requirements');
  assert.ok(s6Card(p), 'the Ship card is in Requirements');
  assert.equal(p.doc.activeElement, s6Card(p).querySelector('[data-act="ship-mark-R-comp-1-met"]'));
});

test('R-arch-2 example: 5 runs at $2, a Verifier round at $1 and a failed round at $0.50 read $11.50 on the Cost tab, the Overview\'s cost tile and the group row', async () => {
  const cost = s6Cost(5, [['pvfail', 1, 0.5, 'error'], ['pvdone', 1, 1, 'done']]);
  const p = await s6Open({ n: 5, groups: s6Groups(5, cost), hash: 'feature/feat_1/cost' });
  assert.equal(s6Selected(p.gp()), 'cost');
  assert.match(s6Foot(p), /Total\s*\$11\.50/);
  const rows = s6CostRows(p);
  assert.equal(rows.length, 7, 'each pipeline once');
  assert.deepEqual(rows.slice(5), [['Verifier · round 1 · failed', '$0.50'], ['Verifier · round 1', '$1.00']]);
  const tile = [...p.gp().querySelectorAll('.gpage-card > .gpage-tiles > .rd-stats > div')].find((t) => t.querySelector(':scope > span').textContent === 'cost');
  assert.equal(tile?.querySelector('b').textContent, p.q('.gpage-panel[data-tab="cost"] .gpage-cost tfoot td[data-label="Cost"]').textContent,
    'the cost tile reads the Cost tab\'s Total cell');
  assert.equal(tile.querySelector('b').textContent, '$11.50');
  assert.equal(p.q('.gpage-card .rd-kv-row[data-fact="cost"]').hidden, true, 'the Total cost row is gone from the Overview');
  assert.equal(p.q('.gpage-card .rd-kv-row[data-fact="runs"]').hidden, true, 'and the Runs row');
  assert.equal(p.doc.querySelector('.runs-item[data-row-key="chain:feat_1"] > a.runs-row .runs-cost')?.textContent, '$11.50');
});

test('R-qa-8: "Mark 2 requirements" opens Requirements, scrolls the Ship card into view, focuses the first open mark\'s control and posts nothing; a second press does it again', async () => {
  const p = await s6Open({ feature: () => json(nxMarksFeature()) });
  const b = headMain(p);
  assert.ok(b, 'the status head holds the one main');
  assert.equal(b.textContent, 'Mark 2 requirements');
  assert.ok(b.classList.contains('btn-primary'));
  assert.deepEqual([nxWord(p), nxDetail(p)], ['Needs you', 'Mark 2 requirements']);
  b.click();
  await p.ctx.settle(12);
  assert.equal(p.ctx.window.location.hash, '#feature/feat_1/requirements');
  const card = s6Card(p);
  assert.ok(card);
  assert.equal(card.closest('[hidden]'), null, 'on screen');
  const first = () => s6Card(p).querySelector('[data-act="ship-mark-R-comp-1-met"]');
  assert.equal(p.doc.activeElement, first(), `focus is on ${p.doc.activeElement.outerHTML.slice(0, 120)}`);
  assert.deepEqual(p.scrolls.filter((x) => x.node === card).map((x) => x.arg), [{ block: 'start' }]);
  const panel = p.q('.gpage-panel[data-tab="requirements"]');
  assert.equal(panel.firstElementChild, p.q('.gpage-overview'));
  assert.equal(panel.firstElementChild.querySelector('.shape-feature').firstElementChild, card, 'the Ship card is the panel\'s first element');
  assert.ok(card.compareDocumentPosition(panel.querySelector('.shape-feature-reqs')) & p.ctx.window.Node.DOCUMENT_POSITION_FOLLOWING, 'above the requirement folds');
  await p.go('feature/feat_1');
  headMain(p).focus();
  headMain(p).click();
  await p.ctx.settle(12);
  assert.equal(p.doc.activeElement, first());
  assert.equal(p.scrolls.filter((x) => x.node === s6Card(p)).length, 2);
  assert.deepEqual(nxPosts(p.ctx), [], 'no POST');
});

test('R-po-5 example: with 2 marks open the Runs list row reads "Your turn: mark 2 requirements · {its time} · worca-cc", the head "Needs you · Mark 2 requirements", and the button focuses the first open mark', async () => {
  const feature = nxMarksFeature();
  const base = s6Groups(6);
  const groups = { groups: [{ ...base.groups[0], next: feature.next }, base.groups[1]] };
  const ran = new Date();
  ran.setHours(0, 5, 0, 0);                            // today, so the row's own time is the clock: 00:05
  const saved = s6History(6).map((h) => ({ ...h, projectName: 'worca-cc', mtime: ran.getTime() }));
  const { ctx } = await d3Boot({ feature: () => json(feature), groups, extra: (url) => (url.startsWith('/api/history') ? json({ pipelines: saved }) : null) });
  ctx.go('feature/feat_1');
  await ctx.settle(12);
  const p = { q: (sel) => pageOf(ctx).querySelector(sel) };
  const row = ctx.window.document.querySelector('.runs-item[data-row-key="chain:feat_1"] > a.runs-row > .runs-row-sub');
  assert.equal(row?.textContent, 'Your turn: mark 2 requirements · 00:05 · worca-cc');
  assert.deepEqual([nxWord(p), nxDetail(p), headMain(p)?.textContent], ['Needs you', 'Mark 2 requirements', 'Mark 2 requirements']);
  headMain(p).click();
  await ctx.settle(12);
  assert.equal(ctx.window.document.activeElement, p.q('[data-ship-card] [data-act="ship-mark-R-comp-1-met"]'));
});

test('R-qa-8: "Answer 1 note" opens Requirements and focuses the first unanswered note\'s control, posting nothing', async () => {
  const findings = { items: [{ id: 'note-1', text: 'the import test takes 40 s', ack: { by: 'ann', at: '2026-11-27T14:02:00.000Z' }, answer: 'accept' },
    { id: 'note-2', text: 'the export has no retry', ack: null, answer: null }], checkAt: '2026-11-27T10:00:00.000Z', open: 1 };
  const smallRuns = { ...s6Ledger(6, 'confirmed'), findings, blocked: true, reason: "Acknowledge the Verifier's note to ship" };
  const next = nx(nxShip('Your turn: answer 1 note', 'Answer 1 note', 'answer'));
  const p = await s6Open({ feature: () => json(s6Feature({ ship: { smallRuns }, over: { next } })) });
  assert.equal(headMain(p)?.textContent, 'Answer 1 note');
  headMain(p).click();
  await p.ctx.settle(12);
  assert.equal(p.ctx.window.location.hash, '#feature/feat_1/requirements');
  const accept = s6Card(p)?.querySelector('[data-act="ship-answer-note-2-accept"]');
  assert.ok(accept, 'the second note\'s Accept');
  assert.equal(p.doc.activeElement, accept);
  assert.deepEqual(nxPosts(p.ctx), [], 'no POST');
});

test('s16: the head\'s "Add 1 fix run, then check again" posts the pending note to the feature\'s fix-run action', async () => {
  const checkAt = '2026-11-27T10:00:00.000Z';
  const findings = { items: [{ id: 'note-1', text: 'the import test takes 40 s', ack: null, answer: 'fix' },
    { id: 'note-2', text: 'the export has no retry', ack: null, answer: 'later' }], checkAt, open: 1 };
  const smallRuns = { ...s6Ledger(6, 'confirmed'), findings, blocked: true, reason: "Acknowledge the Verifier's note to ship" };
  const next = nx(nxShip('Your turn: add 1 fix run', 'Add 1 fix run, then check again', 'fix-runs'));
  const posts = [];
  const { ctx } = await d3Boot({ feature: () => json(s6Feature({ ship: { smallRuns }, over: { next } })), groups: s6Groups(6),
    extra: (url, o) => {
      if (url.startsWith('/api/history')) return json({ pipelines: s6History(6) });
      if (!o || o.method !== 'POST' || !url.startsWith('/api/shape/features/')) return null;
      posts.push({ url, body: JSON.parse(o.body) });
      return json({ error: 'note 1 is not set to Fix now' }, 409);
    } });
  ctx.go('feature/feat_1');
  await ctx.settle(12);
  const p = { q: (sel) => pageOf(ctx).querySelector(sel) };
  assert.equal(headMain(p)?.textContent, 'Add 1 fix run, then check again');
  headMain(p).click();
  await ctx.settle(12);
  assert.deepEqual(posts, [{ url: '/api/shape/features/feat_1/note-fix-runs', body: { checkAt, notes: ['note-1'] } }]);
  assert.match(p.q('.gpage-card .rd-sheet-head [role="alert"]')?.textContent || '', /note 1 is not set to Fix now/);
});

test('ship ready: the head reads "Ready to ship · Create 6 PRs" and opens the Create PR dialog, posting nothing', async () => {
  const next = nx(nxShip('Your turn: create 6 PRs', 'Create 6 PRs', 'create', 'Ready to ship'));
  const p = await s6Open({ feature: () => json(s6Feature({ state: 'confirmed', over: { next } })) });
  p.ctx.calls.length = 0;
  assert.deepEqual([nxWord(p), nxDetail(p), headMain(p)?.textContent], ['Ready to ship', 'Create 6 PRs', 'Create 6 PRs']);
  headMain(p).focus();
  headMain(p).click();
  await p.ctx.settle(12);
  const modal = p.doc.getElementById('shipit-modal');
  assert.equal(modal.classList.contains('hidden'), false, 'the Create PR dialog is open');
  assert.deepEqual(nxPosts(p.ctx), [], 'no POST');
});

test('a stopped run 3: the head\'s "Resume run 3" posts the feature resume for run 3; a refusal shows its text in the head and changes nothing else', async () => {
  for (const refused of [false, true]) {
    const posts = [];
    const feature = { ...s7Feature([s7Ask(3, true)]), total: 3, done: 2, open: true, halted: { index: 3, state: 'error', waiting: [] },
      slices: [s12Slice(1, 'done'), s12Slice(2, 'done'), s12Slice(3, 'error')], next: nx(NX_STOPPED) };
    const groups = { groups: [{ ...GROUPS.groups[0], smallRuns: true, members: [1, 2, 3].map((i) => ({ ...d3Member(i), status: i === 3 ? 'error' : 'done' })) }] };
    const { ctx } = await d3Boot({ feature: () => json(feature), groups, extra: (url, o) => {
      if (!o || o.method !== 'POST' || !url.startsWith('/api/shape/features/')) return null;
      posts.push({ url, body: JSON.parse(o.body) });
      return refused ? json({ error: 'Run 3 is already going' }, 409) : json({ ok: true });
    } });
    ctx.go('feature/feat_1');
    await ctx.settle(12);
    const p = { q: (sel) => pageOf(ctx).querySelector(sel) };
    assert.equal(headMain(p)?.textContent, 'Resume run 3');
    headMain(p).click();
    await ctx.settle(12);
    assert.deepEqual(posts, [{ url: '/api/shape/features/feat_1/resume', body: { index: 3 } }], `refused ${refused}`);
    const alert = p.q('.gpage-card .rd-sheet-head [role="alert"]');
    if (refused) assert.match(alert?.textContent || '', /Run 3 is already going/);
    else assert.equal(alert?.textContent || '', '');
    assert.equal(ctx.window.location.hash, '#feature/feat_1');
  }
});

const NX_P_STOP = { ...P_STOP, id: 'q2' };
test('R-arch-11: a plan check\'s head press opens its line and focuses the stop\'s own main, posting nothing; one primary before and after', async () => {
  const next = nx(nxReader('stop', 'run-2', 'Needs you', 'Your turn: run 2\'s plan failed 5 of 8 checks',
    { label: 'Re-plan run 2 for the 5 failed checks', value: 'revise', go: 'stop', run: 2 }));
  const p = await s12Open({ states: { 1: 'done', 2: 'questions', 3: 'running' }, question: () => NX_P_STOP, over: { next } });
  const primaries = () => [...visiblePrimaries(p.gp().querySelector('.gpage-panel[data-tab="runs"]')), ...visiblePrimaries(p.gp().querySelector('.gpage-bar'))];
  const head = () => headMain({ q: (sel) => p.gp().querySelector(sel) });
  assert.equal(head()?.textContent, 'Re-plan run 2 for the 5 failed checks');
  assert.deepEqual(primaries(), [head()], 'closed: the head\'s is the one primary');
  head().click();
  await p.ctx.settle(12);
  assert.equal(p.line(2).querySelector('button.chat-rc-stop-line').getAttribute('aria-expanded'), 'true');
  const main = p.line(2).querySelector('.stopa-main');
  assert.ok(main, 'the opened stop has its main');
  assert.equal(p.doc.activeElement, main, `focus is on ${p.doc.activeElement.tagName}.${p.doc.activeElement.className}`);
  assert.equal(head(), null, 'the head gives its main up while the stop is open');
  assert.deepEqual(primaries(), [main]);
  assert.deepEqual(p.posts, [], 'no POST');
  await p.press(2);                                    // closed again
  assert.deepEqual(primaries(), [head()], 'and the head has it back');
});

test('a plain-wording lead: the head reads the plain step and main', async () => {
  try {
    _resetAnswerer();
    const next = nx(NX_STOPPED, nxReader('stop', 'run-3', 'Needs you', 'Your turn: Slice 3 stopped', { label: 'Resume the run', value: 'resume', go: 'act', run: 3 }));
    const feature = { ...s7Feature([s7Ask(3, true)]), total: 3, done: 2, open: true, halted: { index: 3, state: 'error', waiting: [] },
      slices: [s12Slice(1, 'done'), s12Slice(2, 'done'), s12Slice(3, 'error')], next };
    const groups = { groups: [{ ...GROUPS.groups[0], smallRuns: true, members: [1, 2, 3].map((i) => ({ ...d3Member(i), status: i === 3 ? 'error' : 'done' })) }] };
    const { ctx } = await d3Boot({ feature: () => json(feature), groups, extra: (url) => (url.startsWith('/api/answerer') ? json({ lead: 'product' }) : null) });
    ctx.go('feature/feat_1');
    await ctx.settle(16);
    const p = { q: (sel) => pageOf(ctx).querySelector(sel) };
    assert.deepEqual([nxDetail(p), headMain(p)?.textContent], ['Slice 3 stopped', 'Resume the run']);
  } finally { _resetAnswerer(); }
});

// Shaper small runs slice 8 (R-po-5, D8): app.js hands the feature page and the Runs list the lead's wording and the
// runs' plain titles, so a held answer names the run it continues after.
async function heldAnswerRows(lead, word, line) {
  try {
    _resetAnswerer();
    const held = { kind: null, state: 'approval', stop: { reason: 'check', held: true, after: 1, value: 'revise' } };
    const groups = { groups: [{ ...GROUPS.groups[0], smallRuns: true, members: [
      { ...d3Member(1), title: 'R-po-1 · Auth setup', status: 'running', slice: { kind: null, state: 'running' } },
      { ...d3Member(2), title: 'R-po-3 · Retry logic', status: 'running', slice: held }] }, GROUPS.groups[1]] };
    const { ctx } = await d3Boot({ feature: () => json(D3_FEATURE('being built')), groups,
      extra: (url) => (url.startsWith('/api/answerer') ? json({ lead }) : null) });
    ctx.dispatch({ type: 'hello', runs: [stopRun()] });
    ctx.go('feature/feat_1');
    await ctx.settle(16);
    const row = pageOf(ctx).querySelector('.gpage-runs .run-member[data-key="p2"]');
    assert.equal(row.querySelector('.run-member-state').textContent, word, 'the Runs tab row');
    assert.equal(row.querySelector('.status-dot').getAttribute('aria-label'), word, 'its dot');
    const first = pageOf(ctx).querySelector('.gpage-runs .run-member[data-key="p1"] .run-member-state');
    assert.ok(first, 'the run it waits for keeps its own word');
    const list = () => ctx.window.document.querySelector('.runs-item[data-row-key="chain:feat_1"]');
    assert.ok(list(), 'the Runs list lists the feature');
    assert.equal(list().querySelector(':scope > a.runs-row > .runs-row-sub').textContent, line, 'the feature row');
    const expand = list().querySelector('.runs-expand');
    if (expand.getAttribute('aria-expanded') !== 'true') { expand.dispatchEvent(new ctx.window.MouseEvent('click', { bubbles: true })); await ctx.settle(4); }
    const subs = [...list().querySelectorAll('.runs-members > .runs-item[data-level="member"] > a.runs-row > .runs-row-sub')].map((x) => x.textContent);
    assert.ok(subs.includes(word), `the member row: ${JSON.stringify(subs)}`);
  } finally { _resetAnswerer(); }
}
test('s8: a plain-register lead: a held answer on the feature page\'s Runs tab and on the Runs list rows', () =>
  heldAnswerRows('product', 'Answered · continues after Auth setup', 'Retry logic · Answered · continues after Auth setup'));
test('s8: a technical lead: a held answer on the feature page\'s Runs tab and on the Runs list rows', () =>
  heldAnswerRows('architect', 'Answered · continues after run 1', 'Run 2 · Answered · continues after run 1'));

test('flag off: a feature that carries a next step still has no button in the status head', async () => {
  const p = await s6Open({ flag: false, feature: () => json(nxMarksFeature()) });
  assert.equal(p.q('[data-act="next-main"]'), null);
  assert.equal(p.q('.gpage-markship'), null);
});

test('R-ux-3: the header keeps what it has today, with no Mark and ship and no primary', async () => {
  const p = await s6Open({ feature: () => json(nxMarksFeature()) });
  assert.equal(p.q('.gpage-markship'), null);
  assert.equal(p.gp().querySelectorAll('.gpage-bar .btn-primary').length, 0);
  for (const kept of ['.gpage-back', '.rd-crumbs', '.gpage-stop', '.gpage-more']) assert.ok(p.q(`.gpage-bar > ${kept}`), kept);
  assert.equal(p.q('.gpage-more').hidden, false);
  assert.deepEqual(headControls(p.ctx), [headMain(p)], 'the status head holds the one main and nothing else');
  assert.equal(prRowText(p.ctx), 'Opens after your 2 marks');
  // The label rows (Goal, Effort, Requirements) are their own block; the tiles stand for the Runs and Total cost rows.
  assert.deepEqual([...p.gp().querySelectorAll('.gpage-card > .rd-kv:not(.gpage-labels) > .rd-kv-row:not([hidden]) .rd-kv-k')].map((x) => x.textContent).filter((x) => x !== 'Project'),
    []);
  await p.go('feature/feat_1/requirements');
  assert.match(shipCreate(p.ctx).textContent, /^Create 6 PRs/);
});

test('R-ux-3: no open mark, no Mark and ship: every mark made, the Verifier not passed, or already shipped', async () => {
  const cases = {
    'every mark made': s6Feature({ state: 'confirmed' }),
    'the Verifier has gaps': s6Feature({ ship: { ready: false }, over: { status: 'active', verify: { state: 'gaps' } } }),
    'already shipped': s6Feature({ ship: { ready: false, mode: 'stacked' } }),
  };
  for (const [name, body] of Object.entries(cases)) {
    const p = await s6Open({ feature: () => json(body) });
    for (const tab of ['', '/requirements', '/cost']) {
      await p.go(`feature/feat_1${tab}`);
      assert.deepEqual(s6Shown(p.gp()), S6_TABS, name);
      assert.equal(p.q('.gpage-markship'), null, `${name} ${tab}`);
    }
  }
});

test('the head\'s main follows the step: the last mark made turns it into Create PRs, and Worca at work takes it away', async () => {
  let feature = nxMarksFeature();
  const p = await s6Open({ feature: () => json(feature) });
  assert.equal(headMain(p)?.textContent, 'Mark 2 requirements');
  feature = s6Feature({ state: 'confirmed', over: { next: nx(nxShip('Your turn: create 6 PRs', 'Create 6 PRs', 'create', 'Ready to ship')) } });
  p.ctx.dispatch({ type: 'shape-feature', id: 'feat_1' });
  await p.ctx.settle(12);
  assert.deepEqual([headMain(p)?.textContent, nxWord(p)], ['Create 6 PRs', 'Ready to ship']);
  feature = s6Feature({ state: 'confirmed', over: { next: nx(nxReader('working', null, null, null)) } });
  p.ctx.dispatch({ type: 'shape-feature', id: 'feat_1' });
  await p.ctx.settle(12);
  assert.equal(headMain(p), null);
  assert.equal(p.q('.gpage-markship'), null);
});

test('R-ux-3: Simple and Advanced show the same five tabs; Log holds the one list, no Open logs row and no Run logs fold', async () => {
  for (const level of ['simple', 'advanced']) {
    const p = await s6Open({ level, hash: 'feature/feat_1/logs', feature: () => json(s6Feature({ over: s5Record() })) });
    assert.deepEqual(s6Shown(p.gp()), S6_TABS, level);
    assert.equal(s6Selected(p.gp()), 'logs', level);
    assert.equal(headMain(p)?.textContent ?? null, null, `${level}: no step, no main`);
    assert.equal(p.q('.gpage-markship'), null, level);
    assert.equal(p.q('.gpage-panel[data-tab="logs"] ul.gpage-logs').hidden, true, level);
    assert.deepEqual(s6Lines(p), [s5Sentence(2), s5Sentence(1)], level);
    assert.equal(s5Fold(p), null, level);
    assert.doesNotMatch(s5Panel(p).querySelector('.shape-feature-logtab').textContent, /Run logs|Open logs/, level);
  }
});

test('R-ux-3: with no events Log says "Nothing yet."; a feature frame brings the list and later lines', async () => {
  let n = 0;
  const p = await s6Open({ feature: () => json(s6Feature({ over: s5Record(n) })), hash: 'feature/feat_1/logs' });
  const empty = () => [...s5Panel(p).querySelectorAll('p.muted.empty-line')].map((x) => x.textContent);
  assert.deepEqual(empty(), ['Nothing yet.']);
  assert.equal(s5Panel(p).querySelector('ol.shape-log-list'), null);
  assert.doesNotMatch(s5Panel(p).textContent, /Step log|No steps yet/);
  for (const next of [1, 2]) {
    n = next;
    p.ctx.dispatch({ type: 'shape-feature', id: 'feat_1' });
    await p.ctx.settle(12);
    assert.deepEqual(s6Lines(p), [s5Sentence(2), s5Sentence(1)].slice(2 - next));
    assert.deepEqual(empty(), []);
    assert.equal(s5Panel(p).querySelectorAll('ol.shape-log-list').length, 1);
    assert.equal(s5Panel(p).querySelector('h2.section-title'), null);
  }
});

// ── Shaper slice 5 (E1, E2, E3, E5): the app wires the Log tab: the page's clock, the lead, the stop link and the cap ──
test('slice 5: the page shows a stored time as the Runs list words it, today and on an earlier day', async () => {
  const today = new Date();
  today.setHours(0, 5, 0, 0);                         // today, so the time is the clock: 00:05
  const earlier = new Date(2026, 0, 15, 14, 5).toISOString();
  const history = [s5Merge(1, earlier), s5Merge(2, today.toISOString())];
  const p = await s6Open({ feature: () => json(s6Feature({ over: { ...s5Record(0), history } })), hash: 'feature/feat_1/logs' });
  const times = [...s5Panel(p).querySelectorAll('ol.shape-log-list .plan-check-id')].map((x) => x.textContent);
  assert.deepEqual(times, ['00:05', whenLabel(earlier)]);
  assert.match(times[1], /14:05/);
  assert.notEqual(times[1], '14:05', 'another day shows its day');
});

test('slice 5: an open Verifier question gives the second sentence; its link opens the Overview', async () => {
  // Every mark is made (`confirmed`), so the Verifier's question is the one decision waiting (an open mark counts 1 too).
  const p = await s6Open({ feature: () => json(s6Feature({ state: 'confirmed', over: { ...s5Record(), next: nx(nxReader('stop', 'verifier', 'Needs you', 'Your turn: the Verifier asks')) } })),
    hash: 'feature/feat_1/logs' });
  const a = s5Panel(p).querySelector('p.shape-log-lead a.rd-fact-link');
  assert.equal(a?.textContent, '1 decision is waiting for you');
  assert.equal(a.getAttribute('href'), '#feature/feat_1');
  a.dispatchEvent(new p.ctx.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  await p.ctx.settle(12);
  assert.equal(p.ctx.window.location.hash, '#feature/feat_1');
  assert.equal(s6Selected(p.gp()), 'runs');
});

test('slice 5: 25 events show 20 rows and "Show all 25"; the press sends nothing and the full list survives a feature frame', async () => {
  const p = await s6Open({ feature: () => json(s6Feature({ over: s5Record(25) })), hash: 'feature/feat_1/logs' });
  assert.equal(s6Lines(p).length, 20);
  const b = s5Panel(p).querySelector('button.shape-log-all');
  assert.equal(b?.textContent, 'Show all 25');
  const before = p.ctx.calls.length;
  b.click();
  assert.equal(p.ctx.calls.length, before, 'no request');
  await p.ctx.settle(5);
  assert.equal(s6Lines(p).length, 25);
  p.ctx.dispatch({ type: 'shape-feature', id: 'feat_1' });
  await p.ctx.settle(12);
  assert.equal(s6Lines(p).length, 25);
  assert.equal(s5Panel(p).querySelector('button.shape-log-all'), null);
});

test('slice 5: in plain wording at Expert the Log names runs by title and has no Run logs fold', async () => {
  _resetAnswerer();
  try {
    const slices = [1, 2].map((i) => ({ index: i, title: `Store tags ${i}`, state: 'done', pipelineId: `p${i}`, pr: null }));
    const feature = s6Feature({ n: 2, over: { ...s5Record(), slices } });
    const { ctx } = await d3Boot({ groups: s6Groups(2), feature: () => json(feature),
      extra: (url) => (url.startsWith('/api/answerer') ? json({ lead: 'product' }) : null) });
    ctx.go('feature/feat_1/logs');
    await ctx.settle(16);
    const panel = pageOf(ctx).querySelector('.gpage-panel[data-tab="logs"]');
    assert.deepEqual([...panel.querySelectorAll('ol.shape-log-list .plan-check-label')].map((x) => x.textContent),
      [2, 1].map((i) => `The project changed meanwhile; Store tags ${i} starts from the newest version`));
    assert.equal(panel.querySelector('button.plan-check-line'), null);
    assert.equal(panel.querySelector('ul.gpage-logs').hidden, true);
  } finally { _resetAnswerer(); }
});

test('R-po-1: the old #feature/ID/overview address opens the Overview tab', async () => {
  const p = await s6Open({ hash: 'feature/feat_1/overview' });
  assert.equal(s6Selected(p.gp()), 'runs');
  assert.equal(p.q('.rd-tab[data-tab="runs"]').textContent, 'Overview');
  assert.equal(p.gp().querySelector('.rd-tab[data-tab="overview"]'), null);
  assert.equal(p.q('.gpage-panel[data-tab="runs"]').hidden, false);
  assert.ok(p.q('.gpage-panel[data-tab="runs"] > .gpage-card:first-child'), 'the status card is first in it');
});

test('R-arch-11: every flag-on feature deep link shows Loading group… until the feature resolves, then opens its tab', async () => {
  for (const [tail, tab] of [['', 'runs'], ['/runs', 'runs'], ['/decisions', 'decisions'], ['/cost', 'cost'], ['/logs', 'logs'],
    ['/overview', 'runs'], ['/requirements', 'requirements']]) {
    const address = `feature/feat_1${tail}`;
    const held = [];
    const { ctx } = await d3Boot({ groups: s6Groups(), feature: () => new Promise((r) => { held.push(() => r(new Response(JSON.stringify(s6Feature()), { status: 200, headers: { 'content-type': 'application/json' } }))); }) });
    ctx.go(address);
    await ctx.settle(4);
    ctx.dispatch({ type: 'run-groups-changed' });
    await ctx.settle(8);
    assert.equal(pageOf(ctx).querySelector('.gpage'), null, `${address}: no paint in the old arrangement`);
    assert.equal(pageOf(ctx).querySelector('.feature-page-loading').textContent, 'Loading group…', address);
    for (const release of held.splice(0)) release();
    await ctx.settle(10);
    const gp = pageOf(ctx).querySelector('.gpage');
    assert.equal(s6Selected(gp), tab, address);
    assert.ok(gp.querySelector('.gpage-panel[data-tab="runs"] > .gpage-card:first-child'), `${address}: the card is in Overview`);
  }
});

test('R-po-1: with the flag on, a feature started without it is held too, then shows today\'s page', async () => {
  let release;
  const { ctx } = await d3Boot({ feature: () => new Promise((r) => { release = () => r(new Response(JSON.stringify(FEATURE), { status: 200, headers: { 'content-type': 'application/json' } })); }) });
  ctx.go('feature/feat_1');
  await ctx.settle(4);
  ctx.dispatch({ type: 'run-groups-changed' });
  await ctx.settle(8);
  assert.equal(pageOf(ctx).querySelector('.gpage'), null, 'held until its view says it is unmarked');
  assert.equal(pageOf(ctx).querySelector('.feature-page-loading').textContent, 'Loading group…');
  release();
  await ctx.settle(10);
  const gp = pageOf(ctx).querySelector('.gpage');
  assert.deepEqual([...gp.querySelectorAll('.gpage-tabs .rd-tab')].map((t) => t.textContent), ['Runs', 'Overview', 'Decisions', 'Logs']);
  assert.equal(s6Selected(gp), 'runs');
  const card = gp.querySelector(':scope > .gpage-card');
  assert.ok(card, 'the card stays above the tabs');
  assert.equal(card.nextElementSibling, gp.querySelector('.gpage-tabs'));
});

test('R-ux-3: Runs, then Requirements, then Log fetch the feature once; Requirements paints from the page\'s view with no loading line; another host still fetches', async () => {
  // Every fetch after the first never answers: what Requirements and Log show can only come from the stored view.
  const p = await s6Open({ feature: (n) => (n === 1 ? json(s6Feature({ over: s5Record() })) : new Promise(() => {})) });
  await p.go('feature/feat_1/requirements');
  assert.ok(s6Card(p), 'painted with no second fetch');
  assert.equal(p.gp().querySelector('.feature-page-loading'), null);
  assert.equal(p.calls.feature, 1);
  await p.go('feature/feat_1/logs');
  assert.deepEqual(s6Lines(p), [s5Sentence(2), s5Sentence(1)]);
  assert.equal(p.calls.feature, 1);
  const plans = p.doc.createElement('div');
  p.doc.body.appendChild(plans);
  p.ctx.window.__shapeFeature.mount(plans, 'feat_1');
  await p.ctx.settle(5);
  assert.equal(p.calls.feature, 2, 'the Plans tab and Chat hosts fetch as today');
});

test('R-ux-3: the flag turned off on the open page brings back Overview and Logs at the next feature frame', async () => {
  const p = await s6Open({ hash: 'feature/feat_1/requirements' });
  assert.deepEqual(s6Shown(p.gp()), S6_TABS);
  const overview = p.q('.gpage-overview');
  const card = p.q('.gpage-card');
  assert.equal(card.parentElement, p.q('.gpage-panel[data-tab="runs"]'), 'flag on: the card is in the Overview panel');
  const { applyFlags } = await import('../ui/public/flags.mjs');
  applyFlags({ shaperSmallRuns: false }, p.doc);
  p.ctx.dispatch({ type: 'shape-feature', id: 'feat_1' });
  await p.ctx.settle(12);
  assert.deepEqual(s6Shown(p.gp()), ['Runs', 'Overview', 'Decisions', 'Logs']);
  assert.equal(p.q('.gpage-markship, .gpage-cost, .gpage-steplog'), null);
  assert.equal(p.q('.gpage-panel[data-tab="overview"] .gpage-overview'), overview, 'the same node');
  assert.equal(p.gp().querySelector(':scope > .gpage-card'), card, 'the same card, back above the tabs');
  assert.equal(card.nextElementSibling, p.q('.gpage-tabs'));
});

// R-qa-1: with the flag off, a small-runs feature's page keeps the tabs, fetches and loading lines of checkpoint 217b540b4.
test('R-ux-3 flag off: a small-runs feature with an open mark keeps Runs, Overview, Decisions, Logs and no Mark and ship', async () => {
  const p = await s6Open({ flag: false });
  assert.deepEqual(s6Shown(p.gp()), ['Runs', 'Overview', 'Decisions', 'Logs']);
  for (const tab of ['overview', 'logs', 'cost']) {
    await p.go(`feature/feat_1/${tab}`);
    assert.equal(s6Selected(p.gp()), tab === 'cost' ? 'runs' : tab);
    assert.equal(p.q('.gpage-markship, .gpage-cost, .gpage-steplog, .rd-tab[data-tab="cost"]'), null, tab);
  }
});

test('R-ux-3 flag off: an overview deep link fetches the feature twice and says "Loading feature…" while the card loads', async () => {
  const p = await s6Open({ flag: false, hash: 'feature/feat_1/overview', feature: (n) => (n === 1 ? json(s6Feature()) : new Promise(() => {})) });
  assert.equal(p.calls.feature - p.calls.before, 2);
  assert.equal(p.q('.gpage-panel[data-tab="overview"] .gpage-overview .feature-page-loading')?.textContent, 'Loading feature…');
});

test('R-ux-3 flag off: a cost, logs or overview deep link paints the page while the feature is still loading', async () => {
  for (const hash of ['cost', 'logs', 'overview']) {
    const { ctx } = await d3Boot({ flag: false, groups: s6Groups(), feature: () => new Promise(() => {}) });
    ctx.go(`feature/feat_1/${hash}`);
    await ctx.settle(4);
    ctx.dispatch({ type: 'run-groups-changed' });
    await ctx.settle(8);
    const gp = pageOf(ctx).querySelector('.gpage');
    assert.ok(gp, `${hash}: no loading hold`);
    assert.equal(s6Selected(gp), hash === 'cost' ? 'runs' : hash);
  }
});

// ── Slice 7 (R-ux-1, R-arch-4): confirm in place ─────────────────────────────────────────────────────────────────
const S7C_HOLD = 'Needs your confirmation: R-ux-2';
const S7C_REASON = 'Waiting for you to confirm R-ux-2';
const S7C_HREF = '#feature/feat_1/requirements/ship';
/** s6Feature with R-ux-2 (Design) as the one requirement a person confirms, waiting for its mark: what the server
 *  sends for a ready marked feature with the flag on. */
const s7cFeature = ({ n = 6, over = {} } = {}) => {
  const base = s6Ledger(n, 'waiting');
  const smallRuns = { ...base, waiting: ['R-ux-2'], reason: S7C_REASON,
    confirmed: [{ ...base.confirmed[0], id: 'R-ux-2', text: 'The words say who confirms', role: 'design', roleLabel: 'Design',
      shown: { owner: 'confirmed by a person', role: 'Design', word: 'waiting for you to confirm', text: 'waiting for you to confirm · Design', mark: 'wait' } }] };
  return s6Feature({ n, ship: { smallRuns }, over: { requirementKinds: [{ id: 'R-po-1', kind: 'owned', run: 1 }, { id: 'R-po-2', kind: 'owned', run: 2 },
    { id: 'R-ux-2', kind: 'confirmed', role: 'design' }], hasChat: true, ...over } });
};
const s7cGroups = (n = 6, over = {}) => { const g = s6Groups(n); return { groups: [{ ...g.groups[0], hold: S7C_HOLD, ...over }, g.groups[1]] }; };
const s7cOpen = (opts = {}) => s6Open({ feature: () => json(s7cFeature()), groups: s7cGroups(), ...opts });
const s7cLink = (p) => p.q('.gpage-card .run-status a.run-status-link');
const s7cRow = (p) => p.doc.querySelector('.runs-item[data-row-key="chain:feat_1"] > a.runs-row');

test('s7 R-ux-1: a waiting confirmation reads Needs your confirmation and nowhere Ready to ship', async () => {
  const p = await s7cOpen();
  const link = s7cLink(p);
  assert.ok(link, 'the head\'s reason is a link');
  assert.equal(link.textContent, S7C_HOLD);
  assert.ok(p.q('.gpage-card .run-status .run-status-head .status-dot').classList.contains('is-amber'), 'the needs-you tone');
  assert.equal(p.q('.gpage-card .run-status .status-sym'), null, 'no "?": nothing asks');
  assert.doesNotMatch(p.gp().textContent, /Ready to ship/);
  const row = s7cRow(p);
  assert.ok(row, 'the Runs list lists the group');
  assert.ok(row.textContent.includes(S7C_HOLD), row.textContent);
  assert.doesNotMatch(row.textContent, /Ready to ship/);
  await p.go('feature/feat_1/requirements');
  assert.doesNotMatch(p.gp().textContent, /Ready to ship/);
  assert.equal(reqNote(p.ctx, 'R-ux-2'), 'waiting for you to confirm');
});

test('s7 R-ux-1: the reason links to the Ship card on Requirements', async () => {
  const p = await s7cOpen();
  assert.equal(s6Selected(p.gp()), 'runs');
  const link = s7cLink(p);
  assert.ok(link);
  assert.equal(link.getAttribute('href'), S7C_HREF);
  link.click();
  await p.ctx.settle(12);
  assert.equal(s6Selected(p.gp()), 'requirements');
  const card = s6Card(p);
  assert.ok(card, 'the Ship card is in Requirements');
  const scrolled = () => p.scrolls.filter((x) => x.node.matches('[data-ship-card]')).map((x) => x.arg);
  assert.deepEqual(scrolled(), [{ block: 'start' }]);
  assert.equal(p.doc.activeElement, card);
  assert.equal(p.ctx.window.location.hash, '#feature/feat_1/requirements', 'the address drops /ship once revealed');
  await p.go('feature/feat_1/requirements/ship');
  assert.equal(scrolled().length, 2, 'the same address again reveals it again');
  assert.equal(p.ctx.window.location.hash, '#feature/feat_1/requirements');
});

test('s7: only /requirements/ship reveals the Ship card from an address; any other third segment is ignored', async () => {
  const p = await s7cOpen({ hash: 'feature/feat_1/requirements/zzz' });
  assert.equal(s6Selected(p.gp()), 'requirements');
  assert.equal(p.scrolls.filter((x) => x.node.matches('[data-ship-card]')).length, 0);
  await p.go('feature/feat_1/requirements/ship');
  assert.equal(p.scrolls.filter((x) => x.node.matches('[data-ship-card]')).length, 1, 'and /ship does');
});

test('s7: a /requirements/ship deep link reveals the Ship card once the feature has loaded', async () => {
  const p = await s7cOpen({ hash: 'feature/feat_1/requirements/ship' });
  assert.equal(s6Selected(p.gp()), 'requirements');
  assert.equal(p.doc.activeElement, s6Card(p));
  assert.equal(p.ctx.window.location.hash, '#feature/feat_1/requirements');
});

test('s7: following the reason link sends no request', async () => {
  const p = await s7cOpen();
  const link = s7cLink(p);
  assert.ok(link);
  const sent = p.ctx.calls.length;
  link.click();
  await p.ctx.settle(12);
  assert.equal(s6Selected(p.gp()), 'requirements');
  // The shared app's own background reads (counts, onboarding, level) can land here; following the link reads
  // nothing about the feature again.
  const about = (u) => u.startsWith('/api/shape/') || u.startsWith('/api/run-groups') || u.startsWith('/api/history');
  assert.deepEqual(p.ctx.calls.slice(sent).map((c) => `${c.opts.method || 'GET'} ${c.url}`).filter((c) => about(c.split(' ')[1])), []);
});

test('s7 R-ux-1: the off Create N PRs is on the Ship card with its reason as tooltip and description, and unlocks once the mark lands', async () => {
  let body = s7cFeature();
  let groups = s7cGroups();
  const { ctx } = await d3Boot({ groups: smallGroups(), feature: () => json(body), extra: (url) => (url.startsWith('/api/run-groups') ? json(groups)
    : url.startsWith('/api/history') ? json({ pipelines: s6History(6) }) : null) });
  ctx.go('feature/feat_1');
  await ctx.settle(12);
  const gp = pageOf(ctx).querySelector('.gpage');
  assert.deepEqual(headControls(ctx), []);
  assert.equal(gp.querySelectorAll('.gpage-card .rd-tip').length, 0, 'no tip left in the status card');
  assert.equal(prRowText(ctx), 'Opens after your 1 mark');
  const status = gp.querySelector('.gpage-card .run-status');
  for (const n of [status, status.querySelector('.run-status-detail'), status.querySelector('a.run-status-link')]) {
    assert.ok(n, 'the reason line');
    assert.equal(n.getAttribute('title'), null);
  }
  ctx.go('feature/feat_1/requirements');
  await ctx.settle(12);
  const cta = () => shipCreate(ctx);
  assert.equal(cta().textContent, 'Create 6 PRs');
  assert.equal(cta().hasAttribute('disabled'), false, 'reachable by Tab');
  assert.equal(cta().getAttribute('aria-disabled'), 'true');
  assert.equal(cta().getAttribute('title'), 'Blocked: 1 to mark');
  assert.equal(cta().getAttribute('aria-description'), 'Blocked: 1 to mark');
  assert.equal(cta().getAttribute('aria-describedby'), null);
  const base = s7cFeature();
  body = { ...base, ship: { ...base.ship, smallRuns: { ...base.ship.smallRuns, waiting: [], blocked: false, reason: null,
    confirmed: base.ship.smallRuns.confirmed.map((c) => ({ ...c, state: 'confirmed', mark: 'met' })) } } };
  groups = { groups: [s6Groups(6).groups[0], GROUPS.groups[1]] };
  ctx.dispatch({ type: 'shape-feature', id: 'feat_1' });
  ctx.dispatch({ type: 'run-groups-changed' });
  await ctx.settle(12);
  assert.equal(cta().disabled, false);
  assert.equal(cta().getAttribute('aria-disabled'), null);
  assert.equal(cta().getAttribute('aria-description'), null);
  assert.equal(cta().getAttribute('aria-describedby'), null);
  ctx.go('feature/feat_1');
  await ctx.settle(12);
  assert.equal(gp.querySelector('a.run-status-link'), null, 'the link goes with the hold');
  assert.match(gp.querySelector('.gpage-card .run-status').textContent, /Ready to ship/);
  assert.equal(prRowText(ctx), 'Opens at Ship');
  assert.deepEqual(headControls(ctx), []);
});

/** Opens a 3-run feature page whose run 3 is live: History has runs 1 and 2, the hello carries run 3. */
async function s7cLive(body, groups) {
  const p = await s6Open({ n: 2, feature: () => json(body), groups });
  p.ctx.dispatch({ type: 'hello', runs: [{ runId: 'r3', pipelineId: 'p3', title: 'Slice 3', projectDir: '/tmp/p', status: 'running', kind: 'run', startedAt: '2026-01-01T00:00:00Z' }] });
  p.ctx.dispatch({ type: 'run-groups-changed' });
  await p.ctx.settle(12);
  return p;
}
const s7cMembers = () => [1, 2, 3].map((i) => ({ ...d3Member(i), status: i === 3 ? 'running' : 'done' }));
const s7cRunning = (over = {}) => {
  const base = s7cFeature({ n: 3 });
  return { ...base, status: 'active', done: 2, slices: base.slices.map((s) => (s.index === 3 ? { ...s, state: 'running' } : s)),
    ship: { ...base.ship, ready: false }, ...over };
};

test('s7: a live run keeps its own words while a confirmation waits', async () => {
  const p = await s7cLive(s7cRunning(), s7cGroups(3, { members: s7cMembers() }));
  assert.equal(s7cLink(p), null);
  assert.doesNotMatch(p.q('.gpage-card .run-status').textContent, /Needs your confirmation/);
});

test('s7 R-arch-4: a chat-less feature\'s card pointers open its feature page', async () => {
  const groups = { groups: [{ ...s6Groups(3).groups[0], members: s7cMembers() }, GROUPS.groups[1]] };
  for (const [hasChat, tail] of [[true, 'here and in the chat.'], [false, 'on this page.']]) {
    const p = await s7cLive(s7cRunning({ hasChat }), groups);
    const line = `Ship card comes when all 3 runs are done, ${tail}`;
    assert.equal(p.q('.gpage-ship').textContent, line, `hasChat ${hasChat}: the Runs tab's ship line`);
    await p.go('feature/feat_1/requirements');
    assert.equal(p.q('.gpage-panel[data-tab="requirements"] [data-ship-card="waiting"]')?.textContent, line, `hasChat ${hasChat}: the waiting Ship card`);
    if (!hasChat) {
      assert.doesNotMatch(p.gp().textContent, /here and in the chat/);
      const pointers = [...p.gp().querySelectorAll('a[href]')].filter((a) => /\bcard\b|feature page/i.test(a.textContent));
      for (const a of pointers) assert.ok(a.getAttribute('href').startsWith('#feature/feat_1'), a.outerHTML);
    }
  }
});

// ── Slice 12 (R-ux-5): the real app on the marked feature page: one line per open stop, one step card for the opened one ─
const s12Stop = (run) => ({ id: `q${run}`, kind: 'gate', nodeId: 'n_review', issues: [], stop: { reason: 'check', run, node: 'n_review', pick: 'another',
  head: `Run ${run} · one finding is open`, text: 'One finding is open.', findingsLine: '1 finding open', options: [
    { value: 'another', label: 'Run another cycle', sub: 'One more fix cycle', go: 'Run another cycle', short: 'another cycle', payload: { decision: 'another' } },
    { value: 'continue', label: 'Accept as is', sub: 'Ships with it', go: 'Accept as is', short: 'accepted', payload: { decision: 'continue' } }] } });
const S12_CLARIFY = { id: 'q2', kind: 'clarify', nodeId: 'n_clarify', questions: [{ id: 'c1', question: 'Where?', options: ['Redis', 'Disk'] }] };
const s12Slice = (index, state) => s7Sl(index, state, state === 'questions' ? s7Stop('check') : {});
const S12_RUN_STATUS = { done: 'done', questions: 'running', running: 'running', paused: 'paused', error: 'error', stopped: 'interrupted' };
/** The marked feature page over `states` (run number → slice state). `asked` is the runs the view lists (default: the
 *  runs at a stop), `failed` the listed runs that failed; every run that is not done is live in this tab, and a run at a
 *  stop asks `question(run)`. */
async function s12Open({ states, asked = null, failed = [], question = s12Stop, over = {} } = {}) {
  const numbers = Object.keys(states).map(Number);
  const view = (at, list) => ({ ...s7Feature(list.map((i) => ({ ...s7Ask(i, failed.includes(i)), ...(at[i] === 'questions' && question(i).kind === 'clarify' ? { kind: 'questions', reason: null } : {}) }))),
    total: numbers.length, done: numbers.filter((i) => at[i] === 'done').length, slices: numbers.map((i) => s12Slice(i, at[i])), ...over });
  let feature = view(states, asked || numbers.filter((i) => states[i] === 'questions'));
  const groups = { groups: [{ ...GROUPS.groups[0], smallRuns: true, members: numbers.map((i) => ({ ...d3Member(i), status: S12_RUN_STATUS[states[i]], slice: s12Slice(i, states[i]) })) }] };
  const posts = [];
  const record = (url, o) => {
    if (url === '/api/answer' || /^\/api\/runs\/[^/]+\/answer$/.test(url) || /^\/api\/shape\/features\/[^/]+\/(resume|replan)$/.test(url)) {
      posts.push({ url, body: JSON.parse(o.body) });
      return json({ ok: true });
    }
    return null;
  };
  const { ctx } = await d3Boot({ feature: () => json(feature), groups, extra: record });
  const live = numbers.filter((i) => states[i] !== 'done');
  ctx.dispatch({ type: 'hello', runs: live.map((i) => ({ runId: `r${i}`, pipelineId: `p${i}`, title: `Slice ${i}`, projectDir: '/tmp/p', status: S12_RUN_STATUS[states[i]],
    kind: 'run', startedAt: '2026-01-01T00:00:00Z', ...(states[i] === 'questions' ? { pendingQuestion: question(i) } : {}) })) });
  // A Care plan run, so the page reads each member's live snapshot.
  for (const i of live) ctx.dispatch({ type: 'state', runId: `r${i}`, id: `p${i}`, status: S12_RUN_STATUS[states[i]], steps: [], active: [],
    stepper: { version: 2, template: { id: 'wf_shape_slice_req' }, careRun: { position: 'balanced' }, graph: { nodes: [], wires: [] } } });
  await ctx.settle(6);
  ctx.go('feature/feat_1');
  await ctx.settle(12);
  const doc = ctx.window.document;
  const gp = () => pageOf(ctx).querySelector('.gpage');
  const list = () => gp().querySelector('.gpage-panel[data-tab="runs"] > ol.chat-rc-stops');
  const lines = () => [...(list()?.querySelectorAll(':scope > li.chat-rc-stop') || [])];
  const line = (run) => lines().find((li) => li.dataset.run === String(run));
  const press = async (run) => {
    const b = line(run)?.querySelector('button.chat-rc-stop-line');
    assert.ok(b, `run ${run}'s line is a button`);
    b.focus();
    b.click();
    await ctx.settle(8);
    return b;
  };
  /** Every drawn question on the page, wherever it sits (a stop card's own inner panel counts with its outer one). */
  const cards = () => [...gp().querySelectorAll('.qpanel')].filter((p) => !p.parentElement.closest('.qpanel') && p.querySelector('.qopt, .qblock'));
  const slot = () => gp().querySelector('.gpage-question');
  const barAnswer = () => shownButtons(gp().querySelector('.gpage-actions')).filter((b) => b.dataset.modelAction === 'answer');
  const chips = () => [...gp().querySelectorAll('.rd-title-row [data-need]')].map((c) => c.textContent);
  const refresh = async (at, list2) => { feature = view(at, list2); ctx.dispatch({ type: 'shape-feature', id: 'feat_1' }); await ctx.settle(12); };
  const swap = (f) => { feature = f; };
  return { ctx, doc, gp, list, lines, line, press, cards, slot, barAnswer, chips, refresh, swap, posts };
}
const S12_STATES = { 1: 'done', 2: 'questions', 3: 'questions', 4: 'questions', 5: 'paused' };

test('R-ux-5 feature page: 3 stops and 1 paused run give 3 lines above the rows and no step card; opening the second line shows one step card, for that stop', async () => {
  const p = await s12Open({ states: S12_STATES });
  const panel = p.gp().querySelector('.gpage-panel[data-tab="runs"]');
  assert.ok(p.list(), 'the feature page lists its stops');
  assert.equal(panel.firstElementChild, p.gp().querySelector('.gpage-card'), 'the status card first in the Overview panel');
  assert.equal(panel.firstElementChild.nextElementSibling, p.list(), 'the stops right under it');
  assert.deepEqual(p.lines().map((li) => li.dataset.run), ['2', '3', '4']);
  assert.deepEqual(p.lines().map((li) => li.querySelector('.chat-rc-stop-text').textContent), ['Run 2 · plan approval', 'Run 3 · plan approval', 'Run 4 · plan approval']);
  assert.equal(panel.querySelector('h1, h2, h3, h4, h5, h6, [role="heading"]'), null, 'no new heading');
  assert.equal(p.cards().length, 0, 'no step card');
  assert.equal(p.slot().hidden, true, 'the status card asks nothing: the lines are the way in');
  assert.deepEqual(p.barAnswer(), []);
  assert.deepEqual(p.chips(), ['3 need you']);
  await p.press(3);
  assert.equal(p.cards().length, 1);
  assert.equal(p.cards()[0].closest('li.chat-rc-stop'), p.line(3));
  assert.match(p.cards()[0].textContent, /Run 3 · one finding is open/);
  assert.equal(p.slot().hidden, true);
  const card = p.cards()[0];
  p.ctx.dispatch({ type: 'state', runId: 'r2', id: 'p2', status: 'running', steps: [], active: [] });
  await p.ctx.settle(6);
  assert.equal(p.cards().length, 1, 'a run frame keeps the one card');
  assert.equal(p.cards()[0], card);
  const primary = shownButtons(card).filter((b) => b.classList.contains('btn-primary'));
  assert.equal(primary.length, 1);
  primary[0].click();
  await p.ctx.settle(8);
  assert.deepEqual(p.posts.map((x) => [x.body.runId, x.body.id, x.body.payload?.decision]), [['r3', 'q3', 'another']], 'one post, for run 3');
  p.ctx.dispatch({ type: 'question-resolved', runId: 'r3', id: 'q3' });
  await p.refresh({ ...S12_STATES, 3: 'running' }, [2, 4]);
  assert.deepEqual(p.lines().map((li) => li.dataset.run), ['2', '4']);
  assert.equal(p.cards().length, 0, 'no other line opens by itself');
  assert.equal(p.slot().hidden, true);
});

test('S12 feature page: with a paused run as the current member, still no step card outside an opened line', async () => {
  const p = await s12Open({ states: { 1: 'done', 2: 'paused', 3: 'questions', 4: 'questions', 5: 'questions' } });
  assert.deepEqual(p.lines().map((li) => li.dataset.run), ['3', '4', '5']);
  assert.equal(p.cards().length, 0);
  assert.equal(p.slot().hidden, true);
  assert.deepEqual(p.barAnswer(), []);
  await p.press(4);
  assert.equal(p.cards().length, 1);
  assert.equal(p.cards()[0].closest('li.chat-rc-stop'), p.line(4));
  assert.equal(p.slot().hidden, true);
});

test('S12 (D7) feature page: a paused run the view still lists gets no line, and the head counts only the listed lines', async () => {
  const p = await s12Open({ states: S12_STATES, asked: [2, 3, 4, 5] });
  assert.deepEqual(p.lines().map((li) => li.dataset.run), ['2', '3', '4']);
  assert.deepEqual(p.chips(), ['3 need you']);
});

test('S12 (D11) feature page: a failed line\'s Resume posts the feature resume route for that run', async () => {
  const p = await s12Open({ states: { 1: 'done', 2: 'questions', 3: 'error' }, asked: [2, 3], failed: [3] });
  // Slice 8: the marked feature's failed line draws the stopped stop; its main button is today's Resume of run 3.
  // Run 10 (D10): the line paints closed and opens on a press.
  assert.equal(p.line(3)?.querySelector('button.stopa-main'), null, 'closed when painted');
  await p.press(3);
  const resume = p.line(3)?.querySelector('button.stopa-main');
  assert.ok(resume, 'the failed line has its Resume');
  assert.equal(resume.textContent, 'Resume run 3');
  resume.click();
  await p.ctx.settle(8);
  assert.deepEqual(p.posts, [{ url: '/api/shape/features/feat_1/resume', body: { index: 3 } }]);
});

test('slice 8 feature page: a marked feature\'s failed line draws "Your turn: run 3 stopped"; Re-plan the rest asks first', async () => {
  const p = await s12Open({ states: { 1: 'done', 2: 'questions', 3: 'error' }, asked: [2, 3], failed: [3], over: { open: true } });
  const body = p.line(3).querySelector('.chat-rc-stop-body');
  assert.equal(body.querySelector('button'), null, 'run 10 (D10): closed when painted');
  await p.press(3);
  assert.equal(body.querySelector('.ask-mcard-title')?.textContent, 'Your turn: run 3 stopped');
  assert.deepEqual([...body.querySelectorAll('button')].map((b) => b.textContent), ['Re-plan the rest', 'Resume run 3']);
  assert.deepEqual(shownButtons(p.gp()).filter((b) => /^Resume\b/.test(b.textContent)).map((b) => b.textContent), ['Resume run 3'], 'one Resume on the page');
  body.querySelector('.stopa-other').click();
  await cancelDialog(p.ctx.window);
  await p.ctx.settle(4);
  assert.deepEqual(p.posts, [], 'a declined confirm posts nothing');
  p.line(3).querySelector('.stopa-other').click();
  await confirmDialog(p.ctx.window);
  await p.ctx.settle(8);
  assert.deepEqual(p.posts, [{ url: '/api/shape/features/feat_1/replan', body: {} }]);
});

test('slice 8 feature page: a person-stopped run reads "Your turn: run 3 stopped" with one Resume, the bar draws none', async () => {
  const p = await s12Open({ states: { 1: 'done', 2: 'done', 3: 'stopped' }, asked: [],
    over: { open: true, halted: { index: 3, state: 'stopped', waiting: [] } } });
  // The Requirements tab mounts the Shaper view next to the bar.
  await p.ctx.go('feature/feat_1/requirements');
  await p.ctx.settle(12);
  const gp = p.gp();
  const titles = [...gp.querySelectorAll('.ask-mcard-title')].filter((t) => !t.closest('[hidden]')).map((t) => t.textContent);
  assert.deepEqual(titles, ['Your turn: run 3 stopped'], gp.textContent);
  assert.deepEqual(shownButtons(gp).filter((b) => /^Resume\b/.test(b.textContent)).map((b) => b.textContent), ['Resume run 3'], 'one Resume on the page');
  assert.deepEqual(shownButtons(gp.querySelector('.gpage-actions')).filter((b) => ['resume', 'replan'].includes(b.dataset.modelAction)), [], 'the bar draws no Resume');
});

test('feature page: Re-plan the rest posts for the feature open when it was pressed, never another one', async () => {
  const p = await s12Open({ states: { 1: 'done', 2: 'questions', 3: 'error' }, asked: [2, 3], failed: [3], over: { open: true } });
  await p.press(3);                                  // run 10 (D10): the failed line paints closed
  p.line(3).querySelector('.stopa-other').click();
  await p.ctx.settle(2);
  // Another feature opens while the confirm is up.
  p.swap({ ...s7Feature([]), id: 'feat_2', open: true });
  p.ctx.go('feature/feat_2');
  await p.ctx.settle(2);
  await confirmDialog(p.ctx.window);
  await p.ctx.settle(8);
  assert.equal(p.posts.some((x) => /feat_2/.test(x.url)), false, JSON.stringify(p.posts));
});

test('S12 (D11) feature page: a Clarify opened on its line is answered for that line\'s run', async () => {
  const p = await s12Open({ states: { 1: 'done', 2: 'questions', 3: 'running' }, question: () => S12_CLARIFY });
  assert.equal(p.cards().length, 0);
  await p.press(2);
  assert.equal(p.cards().length, 1);
  p.line(2).querySelector('[data-qpanel-submit]').click();
  await p.ctx.settle(8);
  assert.deepEqual(p.posts.map((x) => [x.body.runId, x.body.id]), [['r2', 'q2']]);
});

test('S12 (D6) feature page: the only open line leaves with the focus inside: the focus lands on the Runs tab\'s rows', async () => {
  const p = await s12Open({ states: { 1: 'done', 2: 'questions', 3: 'running' } });
  const button = await p.press(2);
  assert.equal(p.doc.activeElement, button);
  await p.refresh({ 1: 'done', 2: 'running', 3: 'running' }, []);
  assert.equal(p.lines().length, 0);
  const runs = p.gp().querySelector('.gpage-runs');
  assert.ok(runs.contains(p.doc.activeElement), `focus is on ${p.doc.activeElement.tagName}.${p.doc.activeElement.className}`);
});

// ── Slice 3 of the stops outline (R-po-1): the tabs under the title, Overview first, the status card inside it ──────
test('R-po-1 example: #feature/ID, /runs and /overview show Overview with the status card first inside it; /requirements/ship still opens the Ship card', async () => {
  for (const hash of ['feature/feat_1', 'feature/feat_1/runs', 'feature/feat_1/overview']) {
    const p = await s7cOpen({ hash });
    const gp = p.gp();
    assert.deepEqual(s6Shown(gp), S6_TABS, hash);
    assert.equal(s6Selected(gp), 'runs', hash);
    assert.equal(gp.querySelector('.rd-tab[aria-selected="true"]').textContent, 'Overview', hash);
    assert.deepEqual([...gp.children].slice(0, 3).map((c) => c.classList[0]), ['gpage-bar', 'gpage-head', 'gpage-tabs'], `${hash}: the tabs directly under the title`);
    const panel = gp.querySelector('.gpage-panel[data-tab="runs"]');
    assert.equal(panel.hidden, false, hash);
    assert.equal(panel.firstElementChild, gp.querySelector('.gpage-card'), `${hash}: the status card is the first thing in Overview`);
    assert.equal(gp.querySelector(':scope > .gpage-card'), null, `${hash}: not a sibling above the tabs`);
  }
  const p = await s7cOpen({ hash: 'feature/feat_1/requirements/ship' });
  assert.equal(s6Selected(p.gp()), 'requirements');
  assert.ok(s6Card(p), 'the Ship card');
  assert.equal(p.doc.activeElement, s6Card(p));
  assert.ok(p.q('.gpage-panel[data-tab="runs"] > .gpage-card'), 'the status card stays in Overview');
});

test('R-po-1: the other tab addresses select the same tabs, and the status card stays in the Overview panel', async () => {
  const p = await s6Open();
  for (const tab of ['requirements', 'decisions', 'cost', 'logs']) {
    await p.go(`feature/feat_1/${tab}`);
    assert.equal(s6Selected(p.gp()), tab);
    const panel = p.q('.gpage-panel[data-tab="runs"]');
    assert.equal(panel.hidden, true, tab);
    assert.equal(p.q('.gpage-card').parentElement, panel, tab);
    assert.equal(p.gp().querySelectorAll('.gpage-card').length, 1, tab);
  }
});

test('R-po-1: on every tab of the layout the bar draws no Answer, and the question stays in the status card on Overview', async () => {
  for (const tab of ['requirements', 'decisions', 'cost', 'logs']) {
    const p = await s6Open({ feature: () => json(D3_FEATURE('being built')), groups: smallGroups(), hash: `feature/feat_1/${tab}` });
    p.ctx.dispatch({ type: 'hello', runs: [stopRun(S12_CLARIFY)] });
    await p.ctx.settle(12);
    assert.ok(p.q('.gpage-card .gpage-question .qpanel'), `${tab}: the fixture: the card asks the question`);
    assert.equal(s6Selected(p.gp()), tab);
    assert.deepEqual(shownButtons(p.q('.gpage-actions')).filter((b) => b.dataset.modelAction === 'answer'), [], tab);
    assert.equal(p.gp().querySelectorAll('.gpage-bar .btn-primary').length, 0, tab);
    await p.go('feature/feat_1');
    const slot = p.q('.gpage-panel[data-tab="runs"] > .gpage-card .gpage-question');
    assert.ok(slot && !slot.hidden && slot.querySelector('.qpanel'), `${tab}: the question on Overview`);
  }
});

/** A ready 2-run marked feature on its Requirements tab with the Ship card's Create PR dialog open (the status head has
 *  no Create PR in the feature layout); a stacked ship gives both runs a pull request. `hold` (a promise) keeps the
 *  feature's answers after the ship back until it settles. */
async function s3ShipDialog({ hold = null } = {}) {
  const base = s6Groups(2);
  let groups = base;
  const posts = [];
  const pr = (n) => ({ url: `https://github.com/me/repo/pull/${n}`, number: n, state: 'OPEN' });
  const ready = s6Feature({ n: 2, state: 'confirmed' });
  const shipped = () => ({ ...ready, slices: ready.slices.map((sl) => ({ ...sl, pr: pr(sl.index) })),
    ship: { ...ready.ship, ready: false, mode: 'stacked', smallRuns: { ...ready.ship.smallRuns,
      order: ready.ship.smallRuns.order.map((o) => ({ ...o, pr: pr(o.index) })) } } });
  const { ctx } = await d3Boot({ feature: () => (posts.length && hold ? hold.then(() => json(shipped())) : json(posts.length ? shipped() : ready)), groups: base,
    extra: (url, o) => {
      if (url.startsWith('/api/run-groups')) return json(groups);
      if (url.startsWith('/api/pr/remotes')) return json({ ok: true, chain: ['main'], remotes: [], defaults: {} });
      if (url.startsWith('/api/history')) return json({ pipelines: s6History(2) });
      if (url === '/api/shape/features/feat_1/ship') {
        posts.push(JSON.parse(o.body));
        groups = { groups: [{ ...base.groups[0], members: base.groups[0].members.map((m) => ({ ...m, pr: pr(m.position) })) }, base.groups[1]] };
        return json({ ok: true, mode: 'stacked' });
      }
      return null;
    } });
  ctx.go('feature/feat_1');
  await ctx.settle(12);
  assert.deepEqual(headControls(ctx), [], 'no Create PR in the status head');
  assert.equal(prRowText(ctx), 'Opens at Ship');
  ctx.go('feature/feat_1/requirements');
  await ctx.settle(12);
  const doc = ctx.window.document;
  const opener = shipCreate(ctx);
  assert.equal(opener.disabled, false, 'the fixture: Create PR is on');
  opener.focus();
  opener.click();
  await ctx.settle(10);
  const modal = doc.getElementById('shipit-modal');
  assert.equal(modal.classList.contains('hidden'), false, 'the fixture: the dialog is open');
  return { ctx, doc, modal, opener, posts };
}

test('R-po-1: Cancel of the Ship card\'s Create PR returns the focus to it; the status head still holds no button', async () => {
  const p = await s3ShipDialog();
  p.modal.querySelector('.shipit-cancel').click();
  await p.ctx.settle(10);
  assert.equal(p.modal.classList.contains('hidden'), true);
  assert.equal(p.doc.activeElement, shipCreate(p.ctx));
  assert.deepEqual(headControls(p.ctx), []);
});

test('R-po-1: a Create PR that finishes keeps the focus on the Ship card, and the Pull request row reads the open PRs', async () => {
  const p = await s3ShipDialog();
  p.modal.querySelector('.shipit-ok').click();
  await p.ctx.settle(12);
  assert.equal(p.posts.length, 1, 'the fixture: the ship was posted');
  assert.equal(p.modal.classList.contains('hidden'), true);
  assert.ok(p.doc.activeElement.closest('[data-ship-card]'), `focus is on ${p.doc.activeElement.tagName}.${p.doc.activeElement.className}`);
  p.ctx.dispatch({ type: 'shape-feature', id: 'feat_1' });          // the server's frame after a ship
  p.ctx.dispatch({ type: 'run-groups-changed' });
  await p.ctx.settle(12);
  p.ctx.go('feature/feat_1');
  await p.ctx.settle(12);
  assert.equal(prRowText(p.ctx), '#1 to #2 are open');
  assert.deepEqual([...prRow(p.ctx).querySelectorAll('a.rd-fact-link')].map((a) => a.getAttribute('href')),
    ['https://github.com/me/repo/pull/1', 'https://github.com/me/repo/pull/2']);
  assert.deepEqual(headControls(p.ctx), []);
});

// The feature view's own reload after the ship can answer after the dialog's refocus (Node 22's Response.json() takes
// more turns than Node 24's): its rebuild drops the control the refocus picked, and the focus stays in the Ship card.
test('R-po-1: a Ship card repaint that lands after the dialog\'s refocus keeps the focus in the Ship card, not on ⋯', async () => {
  let release;
  const p = await s3ShipDialog({ hold: new Promise((r) => { release = r; }) });
  p.modal.querySelector('.shipit-ok').click();
  await p.ctx.settle(12);
  assert.equal(p.posts.length, 1, 'the fixture: the ship was posted');
  assert.equal(p.modal.classList.contains('hidden'), true);
  const before = p.doc.activeElement;
  assert.ok(before.closest('[data-ship-card="ready"]'), `the fixture: the refocus picked the unshipped card's ${before.tagName}.${before.className}`);
  release();
  await p.ctx.settle(12);
  assert.equal(before.isConnected, false, 'the fixture: the rebuild dropped that control');
  const a = p.doc.activeElement;
  assert.ok(a.closest('[data-ship-card]'), `focus is on ${a.tagName}.${a.className}`);
  assert.equal(a.dataset.act, 'ship-view-prs', 'the shipped card\'s first control');
});

// ── Overview card (slice 4, D21): the head's View PR ▾ is gone in the feature layout; its actions live in the ⋯ menu ──
const ghPr = (n, over = {}) => ({ url: `https://github.com/me/repo/pull/${n}`, number: n, state: 'OPEN', ...over });
/** The ⋯ items at checkpoint ddd47b1f8, at Expert, for a marked feature's page with the flag off. */
const TODAY_MORE_ITEMS = ['Stop', 'Archive', 'Delete', 'View PR'];
/** A marked feature page whose runs carry `prs` (one per run), with the page's ⋯ menu open. */
async function moreMenu({ prs, flag = true } = {}) {
  const posts = [];
  const opened = [];
  const members = prs.map((pr, i) => ({ ...d3Member(i + 1), pr }));
  const slices = prs.map((pr, i) => ({ index: i + 1, title: `Slice ${i + 1}`, state: 'done', pipelineId: `p${i + 1}`, pr }));
  const feature = { ...D3_FEATURE('met'), status: 'done', total: prs.length, done: prs.length, slices,
    ship: { ...FEATURE.ship, ready: false, mode: 'stacked', smallRuns: { ...READY_SR(), order: [] } } };
  const { ctx } = await d3Boot({ flag, groups: flag ? smallGroups({ members }) : { groups: [{ ...D3_GROUPS().groups[0], members }, GROUPS.groups[1]] },
    feature: () => json(feature),
    extra: (url, o) => (url === '/api/pr/resolve' ? (posts.push(JSON.parse(o.body)), json({ watching: true })) : null) });
  ctx.window.open = (url) => { opened.push(url); };
  ctx.go('feature/feat_1');
  await ctx.settle(12);
  const doc = ctx.window.document;
  pageOf(ctx).querySelector('.gpage-more').dispatchEvent(new ctx.window.MouseEvent('click', { bubbles: true }));
  await ctx.settle(8);
  // The ⋯ menu's own items (the shell's other menus are in the document too).
  const menu = [...doc.querySelectorAll('[role="menu"]')].find((m) => m.getAttribute('aria-label') === 'More for Run tags');
  assert.ok(menu, 'the ⋯ menu is open');
  const items = [...menu.querySelectorAll('[role^="menuitem"]')];
  const labels = items.map((x) => x.textContent.trim());
  const pick = async (label) => {
    const item = items.find((x) => x.textContent.trim() === label);
    assert.ok(item, `${label} is in ${labels.join(' | ')}`);
    item.click();
    await ctx.settle(8);
  };
  return { ctx, labels, pick, posts, opened };
}

test('feature layout: View PR actions live in the ⋯ menu: a conflicting open PR lists View PR #12, Copy PR link and Fix conflicts', async () => {
  const p = await moreMenu({ prs: [null, ghPr(12, { mergeable: 'CONFLICTING' })] });
  assert.deepEqual(p.labels.filter((x) => /^View PR/.test(x)), ['View PR #12'], p.labels.join(' | '));
  const at = (label) => p.labels.indexOf(label);
  assert.ok(at('Copy PR link') > at('View PR #12'), `the open item leads: ${p.labels.join(' | ')}`);
  assert.ok(at('Fix conflicts') > at('View PR #12'), p.labels.join(' | '));
  await p.pick('Fix conflicts');
  assert.deepEqual(p.posts, [{ id: 'p2', projectKey: 'acme' }], 'the resolve flow of today\'s View PR menu');
});

test('feature layout: View PR actions live in the ⋯ menu: merged PRs #12 to #14 list each View PR and Copy PR links', async () => {
  const p = await moreMenu({ prs: [12, 13, 14].map((n) => ghPr(n, { state: 'MERGED' })) });
  assert.deepEqual(p.labels.filter((x) => /^View PR/.test(x)), ['View PR #12', 'View PR #13', 'View PR #14'], p.labels.join(' | '));
  assert.ok(p.labels.includes('Copy PR links'), p.labels.join(' | '));
  assert.equal(p.labels.filter((x) => x === 'Copy PR link').length, 3, p.labels.join(' | '));
  await p.pick('View PR #13');
  assert.deepEqual(p.opened, ['https://github.com/me/repo/pull/13']);
});

test('outside the feature layout (flag off) the ⋯ menu items equal today\'s: no per-PR actions', async () => {
  const p = await moreMenu({ prs: [null, ghPr(12, { mergeable: 'CONFLICTING' })], flag: false });
  assert.deepEqual(p.labels, TODAY_MORE_ITEMS);
});

// ── Overview card (slice 4): app.js hands the page the fetched feature and the lead's wording ──
/** A marked feature page, run 2 of 2 going, whose answerer read is answered by `answerer()`. */
async function overviewApp(answerer) {
  const feature = { ...FEATURE, ...featureOf({ runs: ['done', 'working'], overview: { goal: 'People tag runs.', branch: 'feat/p1', started: 'dev', reason: '' } }) };
  const asked = [];
  const { ctx } = await d3Boot({ groups: smallGroups({ members: [d3Member(1), { ...d3Member(2), status: 'running' }] }), feature: () => json(feature),
    extra: (url) => (url === '/api/answerer' ? (asked.push(url), answerer()) : null) });
  ctx.go('group/g_1');                    // another page first: the feature page below is a fresh mount
  await ctx.settle(6);
  _resetAnswerer();                       // the profile is cached per page load: this test's own read
  asked.length = 0;
  ctx.dispatch({ type: 'hello', runs: [{ runId: 'r2', pipelineId: 'p2', title: 'Slice 2', projectDir: '/tmp/p', status: 'running', kind: 'run', startedAt: '2026-01-01T00:00:00Z' }] });
  ctx.go('feature/feat_1');
  await ctx.settle(12);
  const gp = () => pageOf(ctx).querySelector('.gpage');
  const bar = () => gp().querySelector('.gpage-card .gpage-runs-bar');
  const stageBar = () => gp().querySelector('.gpage-card .run-status-bar');
  return { ctx, asked, gp, bar, stageBar };
}

test('overview card through the app: Goal and branch from the feature; a Product lead\'s plain wording arrives late and repaints the page', async () => {
  let release = null;
  try {
    const p = await overviewApp(() => new Promise((resolve) => {
      release = () => resolve(new Response(JSON.stringify({ lead: 'product' }), { status: 200, headers: { 'content-type': 'application/json' } }));
    }));
    assert.equal(labelValue(p.gp(), 'goal'), 'People tag runs.');
    assert.deepEqual(routeRows(p.gp())[0], ['feat/p1', '1 of 2 runs are in it', 'working'], 'technical until a plain lead is known');
    assert.equal(p.bar()?.hidden, false, 'the one bar');
    assert.equal(p.bar().getAttribute('aria-valuetext'), '1 of 2 runs done');
    assert.equal(p.stageBar().hidden, true, 'no stage bar beside it');
    assert.equal(typeof release, 'function', 'the page asked for the answerer profile');
    release();
    await p.ctx.settle(12);
    assert.equal(routeRows(p.gp())[0][0], 'The feature\'s branch');
    p.ctx.dispatch({ type: 'run-groups-changed' });
    p.ctx.dispatch({ type: 'shape-feature', id: 'feat_1' });
    await p.ctx.settle(12);
    assert.equal(routeRows(p.gp())[0][0], 'The feature\'s branch', 'a repaint keeps the wording');
    assert.deepEqual([p.bar().getAttribute('aria-valuetext'), p.stageBar().hidden, p.gp().querySelectorAll('.gpage-runs-bar').length],
      ['1 of 2 runs done', true, 1], 'and the one bar');
    assert.equal(p.asked.length, 1, 'asked once');
  } finally { _resetAnswerer(); }
});

test('overview card through the app: a failed answerer read keeps the technical form', async () => {
  try {
    const p = await overviewApp(() => json({ error: 'the server is busy' }, 500));
    assert.ok(p.asked.length >= 1, 'the page asked for the answerer profile');
    assert.equal(p.bar()?.querySelector('.run-chain-label')?.textContent, '1 of 2 runs done');
    assert.equal(routeRows(p.gp())[0][0], 'feat/p1');
  } finally { _resetAnswerer(); }
});

// ── Overview roles (slice 6, R-ux-2): app.js hands the page the lead and drops the role filter on a re-entry ──
/** A marked feature page over 2 runs with an Engineering, a Product and a Compliance requirement. */
async function rolesApp(answerer) {
  const feature = { ...FEATURE, ...featureOf({ runs: ['done', 'working'], ledger: [{ id: 'R-po-1', built: true }, { id: 'R-arch-1' }, { id: 'R-comp-1', role: 'compliance' }],
    slices: [{ requirements: { ids: ['R-po-1'] } }, { requirements: { ids: ['R-arch-1'] } }] }) };
  const asked = [];
  const answer = { next: answerer };
  const { ctx } = await d3Boot({ groups: smallGroups({ members: [d3Member(1), { ...d3Member(2), status: 'running' }] }), feature: () => json(feature),
    extra: (url) => (url === '/api/answerer' ? (asked.push(url), answer.next()) : null) });
  const mount = async () => {
    ctx.go('group/g_1');                    // another page first: the feature page is a fresh mount
    await ctx.settle(6);
    _resetAnswerer();                       // the profile is cached per page load: this mount's own read
    ctx.go('feature/feat_1');
    await ctx.settle(12);
  };
  await mount();
  const gp = () => pageOf(ctx).querySelector('.gpage');
  const roles = () => [...gp().querySelectorAll('.gpage-card button.ov-role')];
  const names = () => roles().map((b) => b.getAttribute('aria-label'));
  const keys = () => [...gp().querySelectorAll('.gpage-runs .run-member')].map((li) => li.dataset.key);
  return { ctx, asked, answer, mount, gp, roles, names, keys };
}

test('overview roles through the app: an Engineering lead\'s role is listed first and asks, with the wording still technical', async () => {
  try {
    const p = await rolesApp(() => json({ lead: 'architect' }));
    assert.ok(p.asked.length >= 1, 'the page asked for the answerer profile');
    assert.deepEqual(p.names(), ['Engineering, asks, 0 of 1 criterion built', 'Product, done, 1 of 1 criterion built',
      'Compliance, supports, 0 of 1 criterion built']);
    assert.equal(routeRows(p.gp())[0][0], 'feat/p3', 'technical');
  } finally { _resetAnswerer(); }
});

test('overview roles through the app: leaving the page and re-entering it leaves no role pressed', async () => {
  try {
    const p = await rolesApp(() => json({ lead: 'architect' }));
    const all = p.keys();
    const first = p.roles()[0];
    assert.ok(first, 'a role button');
    first.click();
    assert.equal(p.roles()[0].getAttribute('aria-pressed'), 'true');
    assert.deepEqual(p.keys(), ['p2'], 'narrowed to the Engineering run');
    // R-po-5: the narrowed row leads with the role's ids and never says built or building.
    const runs = p.gp().querySelector('.gpage-runs');
    assert.match(runs.querySelector('.run-member[data-key="p2"] .run-member-state')?.textContent ?? '', /^R-arch-1( · |$)/);
    assert.doesNotMatch(runs.textContent, /\bbuil(t|ding)\b/);
    p.ctx.dispatch({ type: 'run-groups-changed' });
    p.ctx.dispatch({ type: 'shape-feature', id: 'feat_1' });
    await p.ctx.settle(12);
    assert.deepEqual(p.keys(), ['p2'], 'a live repaint keeps the filter');
    p.ctx.go('runs');
    await p.ctx.settle(10);
    p.ctx.go('feature/feat_1');
    await p.ctx.settle(10);
    assert.deepEqual(p.roles().map((b) => b.getAttribute('aria-pressed')), ['false', 'false', 'false']);
    assert.deepEqual(p.keys(), all, 'the whole table');
    assert.equal(p.gp().querySelector('.gpage-narrow-line').textContent, '');
    assert.equal(p.gp().querySelector('.gpage-narrow-all'), null);
    assert.equal(p.roles()[0].getAttribute('aria-label'), 'Engineering, asks, 0 of 1 criterion built', 'the lead is kept on a re-entry');
  } finally { _resetAnswerer(); }
});

test('overview roles through the app: a fresh mount never keeps the last lead', async () => {
  try {
    const p = await rolesApp(() => json({ lead: 'architect' }));
    assert.match(p.names()[0] || '', /^Engineering, asks,/, 'the fixture: the lead asks');
    p.answer.next = () => json({ error: 'the server is busy' }, 500);
    await p.mount();
    assert.equal(p.names().length, 3);
    assert.deepEqual(p.names().filter((n) => n.includes(', asks,')), []);
    assert.match(p.names()[0], /^Product,/);
  } finally { _resetAnswerer(); }
});

// ── Run 13 (R-ux-3): the Requirements tab takes the lead's wording: plain drops the id column ────────────────────────
test('s13: a Product lead\'s Requirements tab has no id column, and an Architect lead\'s has one per row', async () => {
  let release = null;
  const held = () => new Promise((resolve) => {
    release = () => resolve(new Response(JSON.stringify({ lead: 'product' }), { status: 200, headers: { 'content-type': 'application/json' } }));
  });
  const answer = { next: () => json({ lead: 'architect' }) };
  try {
    const { ctx } = await d3Boot({ groups: smallGroups(), feature: () => json(D3_FEATURE('being built')),
      extra: (url) => (url === '/api/answerer' ? answer.next() : null) });
    const mount = async () => {
      ctx.go('group/g_1');                    // another page first: the feature page is a fresh mount
      await ctx.settle(6);
      _resetAnswerer();                       // the profile is cached per page load: this mount's own read
      ctx.go('feature/feat_1/requirements');
      await ctx.settle(12);
    };
    const reqs = () => pageOf(ctx).querySelector('.gpage-requirements .shape-feature-reqs');
    const rows = () => [...reqs().querySelectorAll('.plan-check-row')];
    await mount();
    assert.equal(rows().length, 3);
    for (const r of rows()) assert.deepEqual([...r.querySelectorAll('.plan-check-id')].map((e) => e.textContent), [r.dataset.key], 'technical: one id per row');
    assert.equal(reqs().classList.contains('is-plain'), false);
    // The Product lead's profile arrives after the first paint: the page repaints in plain wording.
    answer.next = held;
    await mount();
    assert.equal(typeof release, 'function', 'the page asked for the answerer profile');
    assert.equal(reqs().querySelectorAll('.plan-check-id').length, 3, 'technical until a plain lead is known');
    release();
    await ctx.settle(12);
    assert.equal(rows().length, 3);
    assert.equal(reqs().querySelector('.plan-check-id'), null, 'plain: no id column');
    assert.ok(reqs().classList.contains('is-plain'), reqs().className);
    for (const r of rows()) assert.doesNotMatch(r.title, /R-[a-z]+-\d+/, 'no id in the tooltip');
    ctx.dispatch({ type: 'shape-feature', id: 'feat_1' });
    await ctx.settle(12);
    assert.equal(reqs().querySelector('.plan-check-id'), null, 'a repaint keeps the wording');
  } finally { _resetAnswerer(); }
});

// ── Shaper slice 4 (D1, D3, D4): the Decisions tab on the real page: the waiting link, the run links and the wording ─
const S4_HISTORY = [{ key: 'e-keep', run: 1, at: '2026-11-28T10:05:00.000Z', kind: 'decision', by: 'you', source: 'stop', text: 'Run 1: keep · decided by you',
  facts: { option: 'keep', short: 'keep', ask: 'concern', plan: 'approve', reason: 'requirement', ids: ['R-ux-4'], text: 'The 30-second timeout' } }];
const S4_RECORD = { history: S4_HISTORY, care: { position: 'balanced', chosenBy: 'default', worcaPick: 'balanced' } };
const S4_SHIP = { owned: [], confirmed: [], waiting: [], blocked: false, reason: null, order: [], met: { met: 0, total: 0 }, unmet: [], base: 'main',
  care: { choice: "Balanced · Worca's pick", outcome: null, line: "Effort: Balanced · Worca's pick" } };
const s4LocalClock = (at) => { const d = new Date(at); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const s4Decisions = (gp) => gp.querySelector('.gpage-decisions');

test('slice 4: the app\'s Decisions tab names the run by its page, shows the local time, and its waiting link opens the open stop', async () => {
  const p = await s12Open({ states: { 1: 'done', 2: 'questions' }, over: { ...S4_RECORD, ship: { ready: false, mode: null, smallRuns: S4_SHIP } } });
  p.ctx.go('feature/feat_1/decisions');
  await p.ctx.settle(12);
  const dec = s4Decisions(p.gp());
  const row = dec.querySelector('li[data-key="e-keep"]');
  assert.ok(row, 'the recorded stop is a row');
  assert.equal(row.querySelector('.plan-check-label').textContent, 'Kept the 30-second timeout · R-ux-4');
  assert.equal(row.querySelector('.plan-check-detail').textContent, 'Run 1 · Slice 1');
  assert.equal(row.querySelector('.plan-check-detail a').getAttribute('href'), '#history/acme/p1');
  assert.equal(row.querySelector('.plan-check-row').title, `Kept the 30-second timeout · R-ux-4 · by you · ${s4LocalClock(S4_HISTORY[0].at)}`);
  const a = dec.querySelector('p.shape-decisions-lead a');
  assert.equal(a?.textContent, '1 decision is waiting for you');
  a.click();
  await p.ctx.settle(12);
  assert.equal(p.gp().querySelector('.gpage-panel[data-tab="runs"]').hidden, false, 'the stop is on screen');
  assert.equal(p.line(2).querySelector('button.chat-rc-stop-line').getAttribute('aria-expanded'), 'true', 'and open');
});

test('slice 4: a repaint of the group page keeps the keyboard focus on the waiting link', async () => {
  const p = await s12Open({ states: { 1: 'done', 2: 'questions' }, over: { ...S4_RECORD, ship: { ready: false, mode: null, smallRuns: S4_SHIP } } });
  p.ctx.go('feature/feat_1/decisions');
  await p.ctx.settle(12);
  const a = s4Decisions(p.gp()).querySelector('p.shape-decisions-lead a');
  a.focus();
  assert.equal(p.ctx.window.document.activeElement, a);
  p.ctx.dispatch({ type: 'state', runId: 'r2', id: 'p2', status: S12_RUN_STATUS.questions, steps: [], active: [],
    stepper: { version: 2, template: { id: 'wf_shape_slice_req' }, careRun: { position: 'balanced' }, graph: { nodes: [], wires: [] } } });
  await p.ctx.settle(12);
  assert.equal(s4Decisions(p.gp()).querySelector('p.shape-decisions-lead a'), a, 'the same link');
  assert.equal(p.ctx.window.document.activeElement, a, 'still focused');
});

test('slice 4: the app\'s waiting link for an open Ship mark goes to the Ship card', async () => {
  const ship = { ready: true, mode: null, smallRuns: { ...S4_SHIP, waiting: ['R-comp-1'], blocked: true, reason: 'Waiting for Compliance to confirm R-comp-1',
    confirmed: [{ id: 'R-comp-1', text: 'A signed copy is kept', role: 'compliance', roleLabel: 'Compliance', state: 'waiting', mark: null, reason: null, at: null }] } };
  const p = await s12Open({ states: { 1: 'done', 2: 'done' }, over: { ...S4_RECORD, status: 'done', ship } });
  p.ctx.go('feature/feat_1/decisions');
  await p.ctx.settle(12);
  const a = s4Decisions(p.gp()).querySelector('p.shape-decisions-lead a');
  assert.equal(a?.textContent, '1 decision is waiting for you');
  a.click();
  await p.ctx.settle(12);
  assert.equal(p.ctx.window.location.hash.startsWith('#feature/feat_1/requirements'), true, p.ctx.window.location.hash);
  assert.ok(p.gp().querySelector('.gpage-panel[data-tab="requirements"]:not([hidden]) [data-ship-card]'), 'the Ship card is on screen');
});

test('slice 4: a plain-wording lead reads the app\'s Decisions tab with no requirement id', async () => {
  try {
    _resetAnswerer();
    const feature = { ...D3_FEATURE('being built'), ...S4_RECORD };
    const { ctx } = await d3Boot({ feature: () => json(feature), extra: (url) => (url === '/api/answerer' ? json({ lead: 'product' }) : null) });
    _resetAnswerer();                       // the profile is cached per page load: this test's own read
    ctx.go('feature/feat_1/decisions');
    await ctx.settle(16);
    const dec = s4Decisions(pageOf(ctx).querySelector('.gpage'));
    assert.equal(dec.querySelector('li[data-key="e-keep"] .plan-check-label')?.textContent, 'Kept the 30-second timeout');
    assert.doesNotMatch(dec.textContent, /R-[a-z]+-\d+/);
  } finally { _resetAnswerer(); }
});

// ── Shaper small runs slice 7 (R-arch-1, R-qa-2): app.js hands every flag-on, marked surface the working words ───────
const WF_TITLE = 'R-po-3 · Retry logic';
const WF_LINE = 'Review · fixing 1 finding';
/** Run 1 done and run 2 on its review fix, in the marked (or an unmarked) feature; each case takes its own ids. */
async function workingApp(n, { marked = true, answerer = () => ({ lead: null }) } = {}) {
  const pid = `p7${n}`;
  const runId = `r7${n}`;
  const slices = [s7Sl(1, 'done'), s7Sl(2, 'running', { pipelineId: pid, title: WF_TITLE })];
  const members = slices.map((sl) => ({ ...d3Member(sl.index), title: sl.title, pipelineId: sl.pipelineId,
    status: S7_STATUS[sl.state], ...(marked ? { slice: sl } : {}) }));
  const groups = { groups: [{ ...GROUPS.groups[0], ...(marked ? { smallRuns: true } : {}), members }, GROUPS.groups[1]] };
  const feature = { ...s7Feature([]), total: 2, done: 1, slices };
  const { ctx } = await d3Boot({ groups, feature: () => json(feature), extra: (url) => (url === '/api/answerer' ? json(answerer()) : null) });
  const state = { ...reviewFix(), id: pid };
  ctx.dispatch({ type: 'hello', runs: [{ runId, pipelineId: pid, title: WF_TITLE, projectDir: '/tmp/p', status: 'running', kind: 'run', startedAt: state.startedAt }] });
  ctx.dispatch({ type: 'state', runId, ...state });
  await ctx.settle(6);
  const doc = ctx.window.document;
  /** A fresh feature page: the app reads the reader's wording again (it outlives a test of the shared app). */
  const mount = async () => {
    ctx.go('group/g_1');
    await ctx.settle(6);
    _resetAnswerer();                       // the profile is cached per page load: this mount's own read
    ctx.go('feature/feat_1');
    await ctx.settle(16);
  };
  await mount();
  const item = () => doc.querySelector('#runs-list .runs-item[data-row-key="chain:feat_1"]');
  const featureRow = () => item()?.querySelector(':scope > a.runs-row > .runs-row-sub');
  const memberRow = () => [...(item()?.querySelectorAll('.runs-item[data-level="member"]') || [])]
    .find((i) => i.querySelector(':scope > a.runs-row')?.getAttribute('href') === `#running/${runId}`);
  return { ctx, doc, pid, runId, featureRow, memberRow, mount };
}
/** A flag-started run's role rows are on its Agents tab (slice 10 of the small runs). */
const agentWord = (doc, name) => [...doc.querySelectorAll('#run-detail .rd-sec[data-sec="agents"] .run-agents .plan-check-row')]
  .find((r) => r.querySelector('.plan-check-label').textContent === name)?.querySelector('.plan-check-detail').textContent;
const openAgents = async (ctx) => {
  ctx.window.document.querySelector('#run-detail .rd-tab[data-sec="agents"]').click();
  await ctx.settle(4);
};

test('s7 the Runs list: the feature row reads "Run 2 · Review · fixing 1 finding", its member row beside the bar "fixing 1 finding"', async () => {
  const p = await workingApp(1);
  p.ctx.showRunning();
  await p.ctx.settle(10);
  assert.equal(p.featureRow()?.textContent, `Run 2 · ${WF_LINE}`);
  assert.ok(p.featureRow().querySelector('.run-work-stage'), 'painted as the split line');
  const member = p.memberRow();
  assert.ok(member, 'run 2\'s member row');
  assert.ok(member.querySelector(':scope > a.runs-row > .runs-stage'), 'its stage bar');
  assert.equal(member.querySelector(':scope > a.runs-row > .runs-row-sub').textContent, 'fixing 1 finding');
});

test('s7 the feature page\'s Runs tab reads "Review · fixing 1 finding"', async () => {
  const p = await workingApp(2);
  p.ctx.go('feature/feat_1');
  await p.ctx.settle(10);
  const word = pageOf(p.ctx).querySelector(`.run-member[data-key="${p.pid}"] .run-member-state`);
  assert.equal(word?.textContent, WF_LINE);
  assert.ok(word.querySelector('.run-work-detail'), 'painted as the split line');
});

test('s7 a marked run\'s page: the head reads Review and the fix, the Refine line keeps its sentence, the Agents rows read "fixing"', async () => {
  const p = await workingApp(3);
  p.ctx.go(`running/${p.runId}`);
  await p.ctx.settle(10);
  assert.equal(p.doc.querySelector('#run-detail .run-state-line')?.dataset.text, WF_LINE);
  assert.equal(p.doc.querySelector('#run-detail .run-role-refine')?.textContent, 'Fixing 1 finding from Correctness');
  await openAgents(p.ctx);
  assert.equal(agentWord(p.doc, 'Implementer'), 'fixing');
});

test('s7 flag on, an unmarked feature: the Agents rows read "building" and no surface takes the working words', async () => {
  const p = await workingApp(4, { marked: false });
  p.ctx.go(`running/${p.runId}`);
  await p.ctx.settle(10);
  await openAgents(p.ctx);   // the run has a Care plan and the flag is on: its rows are on the Agents tab
  assert.equal(agentWord(p.doc, 'Implementer'), 'building');
  assert.notEqual(p.doc.querySelector('#run-detail .run-state-line')?.dataset.text, WF_LINE);
  p.ctx.showRunning();
  await p.ctx.settle(10);
  assert.ok(p.featureRow(), 'the feature row is listed');
  assert.doesNotMatch(p.featureRow().textContent, /fixing 1 finding/);
  assert.equal(p.doc.querySelector('[class*="run-work-"]'), null);
});

// Last: it turns the app's wording plain, and puts it back.
test('s7 a plain-wording lead repaints the Runs list feature row with the run\'s title, no id and no run number', async () => {
  let lead = null;
  const p = await workingApp(5, { answerer: () => ({ lead }) });
  try {
    assert.equal(p.featureRow()?.textContent, `Run 2 · ${WF_LINE}`, 'technical');
    lead = 'product';
    await p.mount();
    p.ctx.dispatch({ type: 'run-groups-changed' });
    await p.ctx.settle(12);
    assert.equal(p.featureRow().textContent, `Retry logic · ${WF_LINE}`);
  } finally {
    lead = null;
    await p.mount();
    _resetAnswerer();
  }
});

test('plan 04 C10: a run sequence lists as one group row; a waiting member opens #group/<id>, its ⋯ has no Start now, Cancel or group moves, and its page reads Run sequence', async () => {
  // The server's shape (src/core/run-groups.mjs sequenceGroup): run 1 saved, runs 2 and 3 waiting after the one before.
  const wait = (n) => ({ position: n, title: `Step ${n}`, pipelineId: null, ticketId: `t${n}`, status: null, pr: null,
    ticket: { status: 'scheduled', runAt: '9999-01-01T00:00:00.000Z', after: { kind: 'run', id: `p${n - 1}` } }, after: n - 1, adhoc: false });
  const SEQ = { id: 'seq_0a1b2c3d', kind: 'sequence', title: 'Invites', projectKey: 'acme', planning: null, state: 'running', stop: null,
    members: [{ position: 1, title: 'Step 1', pipelineId: 'p1', ticketId: 't1', status: 'done', pr: null, ticket: null, after: null, adhoc: false }, wait(2), wait(3)],
    cost: { usd: 0, byPipeline: {} } };
  const saved = [{ id: 'p1', projectKey: 'acme', title: 'Step 1', status: 'done', mtime: Date.now() }];
  const ctx = await boot((url, o) => (url.startsWith('/api/run-groups') ? json({ groups: [SEQ] })
    : url.startsWith('/api/history') ? json({ pipelines: saved }) : handler(url, o)));
  const doc = ctx.window.document;
  doc.documentElement.dataset.level = 'expert';                  // "Add to group…" and "Remove from group" are Advanced
  doc.dispatchEvent(new ctx.window.Event('worca:level'));
  ctx.go('runs');
  await ctx.settle(8);
  const list = () => doc.getElementById('runs-list');
  const tops = [...list().querySelectorAll('.runs-item[data-level="top"]')].map((n) => n.dataset.rowKey);
  assert.deepEqual(tops.filter((k) => k.includes('seq_0a1b2c3d') || k.endsWith(':p1') || k.endsWith(':t2') || k.endsWith(':t3')), ['chain:seq_0a1b2c3d'],
    'one group row; run 1 folds into it');
  const top = list().querySelector('.runs-item[data-row-key="chain:seq_0a1b2c3d"]');
  assert.equal(top.querySelector('a.runs-row').getAttribute('href'), '#group/seq_0a1b2c3d');
  const toggle = top.querySelector('.runs-expand');
  if (toggle && toggle.getAttribute('aria-expanded') !== 'true') {
    toggle.dispatchEvent(new ctx.window.MouseEvent('click', { bubbles: true }));
    await ctx.settle(6);
  }
  const members = () => [...list().querySelectorAll('.runs-item[data-row-key="chain:seq_0a1b2c3d"] > .runs-members > .runs-item')];
  const member = (n) => members().find((m) => m.querySelector('.runs-row-title').textContent === `${n} · Step ${n}`);
  assert.equal(members().length, 3, members().map((m) => m.textContent).join(' | '));
  assert.equal(member(1).querySelector('a.runs-row').getAttribute('href'), '#history/acme/p1');
  for (const n of [2, 3]) {
    assert.equal(member(n).querySelector('a.runs-row').getAttribute('href'), '#group/seq_0a1b2c3d', `run ${n} opens the sequence, not #schedules/once`);
    assert.match(member(n).textContent, new RegExp(`starts after run ${n - 1}`));
  }
  const menuOf = async (item) => {
    for (const m of doc.querySelectorAll('body > .wfv-menu')) m.remove();
    item.querySelector('.runs-more').click();
    await ctx.settle(2);
    const labels = [...doc.querySelectorAll('.wfv-menu [role^="menuitem"]')].map((x) => (x.querySelector('.wfv-menu-l') || x).textContent);
    item.querySelector('.runs-more').click();                     // close it through its anchor (menu.mjs keeps `current`)
    await ctx.settle(2);
    return labels;
  };
  const waiting = await menuOf(member(2));
  for (const no of ['Start now', 'Cancel', 'Remove from group', 'Add to group…']) assert.ok(!waiting.includes(no), `waiting run: no ${no} (${waiting})`);
  const ran = await menuOf(member(1));
  assert.ok(ran.includes('Select'), `run 1's menu opened: ${ran}`);
  for (const no of ['Remove from group', 'Add to group…']) assert.ok(!ran.includes(no), `run 1: no ${no} (${ran})`);
  ctx.go('group/seq_0a1b2c3d');
  await ctx.settle(8);
  const gp = pageOf(ctx).querySelector('.gpage');
  assert.ok(gp, 'the sequence page rendered');
  assert.equal(gp.querySelector('.kind-chip').textContent, 'Run sequence');
});

test('plan 04 Δ7: a stopped sequence\'s group page head posts seq-retry to /api/run-sequences/<id>/retry; a refusal is a toast', async () => {
  const STOP = { position: 2, title: 'Invites', reason: 'failed', waiting: 1, alsoSkips: [] };
  const SEQ = { id: 'seq_0a1b2c3d', kind: 'sequence', title: 'Onboarding', projectKey: 'acme', planning: null, state: 'stopped', stop: STOP,
    members: [
      { position: 1, title: 'Roles', pipelineId: 'p1', ticketId: 't1', status: 'done', pr: null, ticket: null, after: null, adhoc: false },
      { position: 2, title: 'Invites', pipelineId: 'p2', ticketId: 't2', status: 'error', pr: null, ticket: null, after: null, adhoc: false },
      { position: 3, title: 'Billing page', pipelineId: null, ticketId: 't3', status: null, pr: null,
        ticket: { status: 'scheduled', runAt: '9999-01-01T00:00:00.000Z', after: { kind: 'ticket', id: 't2', policy: 'hold' }, held: true }, after: 2, adhoc: false }],
    cost: { usd: 0, byPipeline: {} } };
  const posts = [];
  let refuse = '';
  const saved = [{ id: 'p1', projectKey: 'acme', title: 'Roles', status: 'done', mtime: Date.now() }, { id: 'p2', projectKey: 'acme', title: 'Invites', status: 'error', mtime: Date.now() }];
  const ctx = await boot((url, o) => {
    if (url.startsWith('/api/run-sequences/') && o && o.method === 'POST') {
      posts.push({ url, body: o.body });
      return refuse ? json({ error: refuse }, 409) : json({ ok: true });
    }
    return url.startsWith('/api/run-groups') ? json({ groups: [SEQ] }) : url.startsWith('/api/history') ? json({ pipelines: saved }) : handler(url, o);
  });
  const doc = ctx.window.document;
  ctx.go('group/seq_0a1b2c3d');
  await ctx.settle(8);
  const gp = pageOf(ctx).querySelector('.gpage');
  assert.ok(gp, 'the sequence page rendered');
  const acts = gp.querySelector('.gpage-card .rd-head-acts');
  assert.deepEqual([...acts.querySelectorAll('[data-head]')].map((b) => b.dataset.head), ['seq-cancel', 'seq-skip', 'seq-retry']);
  assert.equal(acts.querySelector('[data-head="seq-retry"]').textContent, 'Retry');
  assert.equal(gp.querySelector('.gpage-card .run-status').dataset.text, '“Invites” failed. 1 run after it is waiting.', 'the stop line');
  assert.equal(gp.querySelector('.gpage-card .rd-pr-slot [data-rd-cta="create"]'), null, 'a sequence draws no Create PR');
  acts.querySelector('[data-head="seq-retry"]').click();
  await ctx.settle(4);
  assert.deepEqual(posts.map((p) => [p.url, JSON.parse(p.body)]), [['/api/run-sequences/seq_0a1b2c3d/retry', {}]]);
  doc.getElementById('toasts')?.replaceChildren();
  refuse = 'This run sequence is busy. Try again in a moment.';
  gp.querySelector('.gpage-card .rd-head-acts [data-head="seq-skip"]').click();
  await ctx.settle(4);
  assert.equal(posts.at(-1).url, '/api/run-sequences/seq_0a1b2c3d/skip');
  const toast = doc.getElementById('toasts').textContent;
  assert.match(toast, /Could not skip/);
  assert.match(toast, /This run sequence is busy\. Try again in a moment\./);
  assert.equal(gp.querySelector('.gpage-card .rd-head-acts [data-head="seq-skip"]').disabled, false, 'the refusal frees the button');
});

test('plan 04 C10: the Schedules feed\'s sequence_stopped item opens its group page, found from the run groups by its member\'s run', async () => {
  const STOP = { position: 1, title: 'Invites', reason: 'failed', waiting: 1, alsoSkips: [] };
  const SEQ = { id: 'seq_0a1b2c3d', kind: 'sequence', title: 'Onboarding', projectKey: 'acme', planning: null, state: 'stopped', stop: STOP,
    members: [{ position: 1, title: 'Invites', pipelineId: 'p_inv', ticketId: 't_inv', status: 'error', pr: null, ticket: null, after: null, adhoc: false },
      { position: 2, title: 'Billing', pipelineId: null, ticketId: 't_bil', status: null, pr: null, ticket: null, after: 1, adhoc: false }],
    cost: { usd: 0, byPipeline: {} } };
  const at = new Date(Date.now() - 60_000).toISOString();
  const note = (id, extra) => ({ id, scope: 'schedule', kind: 'sequence_stopped', severity: 'problem', scheduleId: null, projectDir: '/p', title: 'Onboarding',
    message: '“Invites” failed. 1 run after it is waiting.', createdAt: at, readAt: null, resolvedAt: null, unread: false, ...extra });
  // One by its run, one by its ticket (no run), one whose group is gone.
  const feed = [note(3, { pipelineId: 'p_inv', ticketId: 't_old' }), note(2, { pipelineId: null, ticketId: 't_bil' }), note(1, { pipelineId: 'p_gone', ticketId: 't_gone' })];
  const ctx = await boot((url, o) => (url.startsWith('/api/run-groups') ? json({ groups: [SEQ] })
    : url.startsWith('/api/notifications') ? json({ notifications: feed, unread: 0 })
      : url.startsWith('/api/schedules') ? json({ schedules: [], tickets: [], counts: {}, defaults: {} }) : handler(url, o)));
  ctx.go('schedules/activity');
  await ctx.settle(10);
  const doc = ctx.window.document;
  const item = (id) => doc.querySelector(`#schedules-feed .sched-feed-item[data-id="${id}"]`);
  assert.ok(item(3), 'the feed painted');
  const opens = (id) => [...item(id).querySelectorAll('.sched-feed-open')].map((b) => b.textContent);
  assert.deepEqual([opens(3), opens(2), opens(1)], [['Open'], ['Open'], []]);
  item(2).querySelector('.sched-feed-open').click();
  await ctx.settle(4);
  assert.equal(ctx.window.location.hash, '#group/seq_0a1b2c3d');
});
