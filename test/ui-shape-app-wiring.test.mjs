// test/ui-shape-app-wiring.test.mjs — Shape it first, slice 4: app.js's wiring of the outline ask and the feature
// view. The `plan` renderer branches on `plan.outline` (run page + askHeading), `mountShapeFeature` paints a host from
// GET /api/shape/features/:id (idempotent while a fetch is pending or failed, F41), `shape-feature` and
// `schedules-changed` frames repaint the hosts (F40).
// Harness: the REAL app.js under jsdom (test/helpers/run-page-boot.mjs); the mount functions are read off
// window.__shapeFeature, the test seam app.js exposes beside its other window.__* hooks.
import { test, before, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runPageOn, runPanel } from './helpers/run-page-boot.mjs';
import { namedAnswer } from '../ui/public/shape/step-receipt.mjs';
import { chatCardBuilder } from '../ui/public/chat/extensions.mjs';
import { gateStop, planStop } from '../src/shared/shape/run-stops.mjs';
import { storyHead } from '../src/shared/shape/story.mjs';
import { GUIDE_CHECK_LABELS } from '../src/shared/prompt-check/assessment.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { useAppTimers } from './helpers/app-timers.mjs';
import { detailOn, openDetail, ROW, DETAIL } from './helpers/history-detail-boot.mjs';

const click = (ctx, el) => el.dispatchEvent(new ctx.window.Event('click', { bubbles: true }));
const res = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body });

// One app for the file. A feature view a test mounted repaints on the next reset's frames, so the file answers its
// routes (no groups, no such feature), and each test's own hosts leave the page when it ends.
const app = useSharedApp({ before, beforeEach, after }, {
  fetchHandler: (url) => (url.startsWith('/api/run-groups') ? res(200, { groups: [] })
    : url.startsWith('/api/shape/features/') ? res(404, { error: 'unknown feature' }) : null),
});
const openRunPage = runPageOn(app);
// The shared app loaded its run groups at boot: each page here reads the test's own.
const bootApp = async (opts) => {
  const ctx = await openRunPage(opts);
  ctx.dispatch({ type: 'run-groups-changed' });
  await ctx.settle();
  return ctx;
};
const testHosts = [];
afterEach(() => { for (const h of testHosts.splice(0)) h.remove(); });

// ---- the outline ask on the run page -------------------------------------------------------------------------------

const RUN_ID = 'run-outline';
const slice = (id, o = {}) => ({ id, title: `Slice ${id}`, goal: `Make ${id} possible for people`, inScope: ['a'], outOfScope: ['b'],
  acceptance: ['GET /api/x returns 200'], dependsOn: [], estimate: 'medium', ...o });
const OUTLINE = { why: 'The change is large.', slices: [slice('s1'), slice('s2', { dependsOn: ['s1'], estimate: 'large' }), slice('s3', { dependsOn: ['s2'] })] };
const OUTLINE_Q = { id: 'plan-outline-n_plan-1', kind: 'plan',
  plan: { port: 'plan', round: 1, revisable: true, nodeId: 'n_plan', outline: OUTLINE,
    check: { ok: true, passed: 5, total: 5, items: [], grounding: [] } } };

function recorder(answer = () => res(200, { ok: true })) {
  const posts = [];
  const fetchHandler = (url, opts) => {
    if (url === `/api/runs/${RUN_ID}/answer` || url === '/api/answer') {
      const body = JSON.parse(opts.body);
      posts.push({ url, body, named: namedAnswer(RUN_ID, body.id) });           // what this tab had noted when the POST left
      return answer();
    }
    return null;
  };
  return { posts, fetchHandler };
}

async function openOutline({ answer } = {}) {
  const r = recorder(answer);
  const ctx = await bootApp({ fetchHandler: r.fetchHandler });
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({ type: 'hello', runs: [{ runId: RUN_ID, title: 'Outline demo', projectDir: '/tmp/p', status: 'running', kind: 'run',
    startedAt: '2026-01-01T00:00:00Z', shaping: { perspectives: [], rounds: [], approved: null, savedTo: null }, pendingQuestion: OUTLINE_Q }] });
  ctx.go(`running/${RUN_ID}`);
  await ctx.settle();
  return { ctx, panel: runPanel(ctx), ...r };
}

test('a pending outline ask renders the outline body; its head names the decision (the run page heading stays empty)', async () => {
  const { ctx, panel } = await openOutline();
  assert.ok(panel.querySelector('.outline-body'), 'the outline body is drawn');
  assert.equal(panel.querySelector('.plan-approve'), null, 'not the plan body');
  assert.equal(panel.querySelector('.ask-mcard-title').textContent, 'Your turn: approve the runs', 'D30: the head names the decision');
  assert.equal(panel.querySelector('.ask-mcard-kind').textContent, 'Runs');
  assert.equal(ctx.window.document.querySelector('#run-detail .rd-ask-head').textContent, '');
});

test('Approve 3 runs posts the run\'s answer route, with the named receipt noted before the POST', async () => {
  const { ctx, panel, posts } = await openOutline();
  assert.equal(panel.querySelector('.outline-merge'), null);
  assert.equal(panel.querySelector('.outline-approve').textContent, 'Approve 3 runs');
  assert.equal(panel.querySelectorAll('.outline-row-more').length, 3);
  click(ctx, panel.querySelector('.outline-approve'));
  await ctx.settle();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, `/api/runs/${RUN_ID}/answer`);
  assert.equal(posts[0].body.decision, 'approve');
  assert.equal(posts[0].body.approveEach, false, 'D19: Ask me before each run is off unless ticked');
  assert.equal(posts[0].named && posts[0].named.text, 'Split into 3 runs', 'noted before the POST (D5)');
});

test('a replay of the pending ask keeps the named note; a NEW ask reusing its id (a resume) drops it', async () => {
  const { ctx, panel } = await openOutline();
  click(ctx, panel.querySelector('.outline-approve'));
  await ctx.settle();
  assert.equal(namedAnswer(RUN_ID, OUTLINE_Q.id).text, 'Split into 3 runs');
  ctx.dispatch({ type: 'question', runId: RUN_ID, ...OUTLINE_Q });            // the subscribe replay of the same ask
  await ctx.settle();
  assert.equal(namedAnswer(RUN_ID, OUTLINE_Q.id).text, 'Split into 3 runs');
  ctx.dispatch({ type: 'question-resolved', runId: RUN_ID, id: OUTLINE_Q.id });
  ctx.dispatch({ type: 'question', runId: RUN_ID, ...OUTLINE_Q });            // asked again after a resume
  await ctx.settle();
  assert.equal(namedAnswer(RUN_ID, OUTLINE_Q.id), null);
});

test('a 409 with { error } keeps the typed feedback, says "Not sent: …" and forgets the named receipt', async () => {
  const { ctx, panel, posts } = await openOutline({ answer: () => res(409, { error: 'this question is no longer pending' }) });
  click(ctx, panel.querySelector('.plan-ask-changes'));
  panel.querySelector('.plan-feedback').value = 'fewer runs';
  click(ctx, panel.querySelector('.plan-revise'));
  await ctx.settle(5);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].named && posts[0].named.text, 'Changes asked · Runs');
  assert.equal(panel.querySelector('.plan-feedback').value, 'fewer runs');
  assert.equal(panel.querySelector('.plan-err').hidden, false);
  assert.equal(panel.querySelector('.plan-err').textContent, 'Not sent: this question is no longer pending');
  assert.equal(namedAnswer(RUN_ID, OUTLINE_Q.id), null);
});

// ---- the feature view's mount --------------------------------------------------------------------------------------

const FEATURE = (id = 'feat-1', o = {}) => ({ id, title: 'Big change', status: 'active', projectKey: 'proj', done: 1, total: 3, open: true,
  halted: null, approveEach: true, slices: [
    { index: 1, title: 'First', state: 'done', pipelineId: 'p1', runId: null },
    { index: 2, title: 'Second', state: 'planned', pipelineId: null, runId: null },
    { index: 3, title: 'Third', state: 'planned', pipelineId: null, runId: null },
  ], ...o });

const groupMember = (position, pipelineId, status = 'done') => ({ position, title: `Slice ${position}`, pipelineId, ticketId: null, status, pr: null,
  ticket: null, adhoc: false, after: null });
/** A server stub: features by id, per-id GET handlers, recorded GETs/POSTs. It lists `feat_1` as a feature group
 *  (GET /api/run-groups), so #feature/feat_1 renders the group page (runs redesign slice 4, D16). */
function featureServer() {
  const s = { features: new Map(), gets: [], posts: [], fetchLog: [], getHandler: null, postHandler: null,
    groups: [{ id: 'feat_1', kind: 'feature', title: 'Big change', projectKey: null, planning: null, members: [groupMember(1, 'p1')], cost: { usd: 0, byPipeline: {} } }] };
  s.fetchHandler = (url, opts) => {
    s.fetchLog.push(url);
    if (url.startsWith('/api/run-groups')) return res(200, { groups: s.groups });
    // One ship flow (D19): the group dialog's Into reads the chain root here.
    if (url.startsWith('/api/pr/remotes')) return res(200, { ok: true, chain: ['dev'], remotes: [], defaults: {} });
    const m = /^\/api\/shape\/features\/([^/]+)(?:\/([a-z-]+))?$/.exec(url);
    if (!m) return null;
    const id = decodeURIComponent(m[1]);
    if (m[2]) {
      s.posts.push({ id, action: m[2], body: JSON.parse(opts.body || '{}') });
      return s.postHandler ? s.postHandler(id, m[2]) : res(200, { ok: true });
    }
    s.gets.push(id);
    if (s.getHandler) { const r = s.getHandler(id); if (r) return r; }
    const f = s.features.get(id);
    return f ? res(200, f) : res(404, { error: 'unknown feature' });
  };
  return s;
}

async function bootFeature({ server = featureServer() } = {}) {
  const ctx = await bootApp({ fetchHandler: server.fetchHandler });
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({ type: 'hello', runs: [] });
  await ctx.settle();
  const seam = ctx.window.__shapeFeature;
  const host = () => { const h = ctx.window.document.createElement('div'); ctx.window.document.body.appendChild(h); testHosts.push(h); return h; };
  return { ctx, server, seam, host };
}

test('mountShapeFeature paints the host from GET /api/shape/features/:id', async () => {
  const server = featureServer(); server.features.set('feat-1', FEATURE());
  const { ctx, seam, host } = await bootFeature({ server });
  const h = host();
  seam.mount(h, 'feat-1');
  await ctx.settle(5);
  assert.deepEqual(server.gets, ['feat-1']);
  assert.ok(h.querySelector('.shape-feature'), 'the view is drawn');
  assert.equal(h.dataset.painted, 'feat-1');
  assert.equal(h.querySelector('.shape-feature-status'), null, 'the model owns the status line');
});

test('no refetch loop (F41): five mounts with the fetch pending issue one GET; after a 500 none; a frame refetches', async () => {
  const server = featureServer(); server.features.set('feat-1', FEATURE());
  let release; server.getHandler = () => new Promise((r) => { release = () => r(res(500, { error: 'boom' })); });
  const { ctx, seam, host } = await bootFeature({ server });
  const h = host();
  for (let i = 0; i < 5; i++) seam.mount(h, 'feat-1');
  await ctx.settle(2);
  assert.equal(server.gets.length, 1, 'one GET for five mounts');
  release();
  await ctx.settle(5);
  seam.mount(h, 'feat-1'); seam.mount(h, 'feat-1');
  await ctx.settle(3);
  assert.equal(server.gets.length, 1, 'a failed fetch is not retried by a mount');
  server.getHandler = null;
  ctx.dispatch({ type: 'shape-feature', id: 'feat-1' });
  await ctx.settle(5);
  assert.equal(server.gets.length, 2, 'a shape-feature frame for the id refetches');
  assert.ok(h.querySelector('.shape-feature'));
});

test('a shape-feature frame repaints only the hosts of that id; schedules-changed repaints all', async () => {
  const server = featureServer(); server.features.set('A', FEATURE('A')); server.features.set('B', FEATURE('B'));
  const { ctx, seam, host } = await bootFeature({ server });
  seam.mount(host(), 'A'); seam.mount(host(), 'B');
  await ctx.settle(5);
  server.gets.length = 0;
  ctx.dispatch({ type: 'shape-feature', id: 'B' });
  await ctx.settle(5);
  assert.deepEqual(server.gets, ['B']);
  server.gets.length = 0;
  ctx.dispatch({ type: 'schedules-changed' });
  await ctx.settle(5);
  assert.deepEqual(server.gets.sort(), ['A', 'B']);
});

test('a failed refetch (500) keeps the last view; a 404 empties the host', async () => {
  const server = featureServer(); server.features.set('feat-1', FEATURE());
  const { ctx, seam, host } = await bootFeature({ server });
  const h = host();
  seam.mount(h, 'feat-1');
  await ctx.settle(5);
  server.getHandler = () => res(500, { error: 'boom' });
  ctx.dispatch({ type: 'shape-feature', id: 'feat-1' });
  await ctx.settle(5);
  assert.ok(h.querySelector('.shape-feature'), 'kept');
  server.getHandler = null; server.features.delete('feat-1');
  ctx.dispatch({ type: 'shape-feature', id: 'feat-1' });
  await ctx.settle(5);
  assert.equal(h.querySelector('.shape-feature'), null, 'emptied');
  assert.equal(h.dataset.painted, '');
});

test('two paints in flight end with the later response', async () => {
  const server = featureServer();
  const pending = [];
  server.getHandler = () => new Promise((r) => pending.push(r));
  const { ctx, seam, host } = await bootFeature({ server });
  const h = host();
  seam.mount(h, 'feat-1');
  ctx.dispatch({ type: 'shape-feature', id: 'feat-1' });
  await ctx.settle(2);
  assert.equal(pending.length, 2);
  const running = FEATURE('feat-1').slices.map((x) => (x.index === 2 ? { ...x, state: 'running', pipelineId: 'p2', runId: 'r2' } : x));
  pending[1](res(200, FEATURE('feat-1', { slices: running })));
  await ctx.settle(5);
  pending[0](res(200, FEATURE('feat-1')));
  await ctx.settle(5);
  // The newer (running) payload won: a Plans-type host's running run offers Shaper's Stop.
  assert.ok(h.querySelector('[data-act="feature-stop"]'), 'the later response is the one drawn');
});

test('successor (F47): a host mounted with A that is answered with B posts to B and repaints on B frames', async () => {
  const server = featureServer(); server.features.set('A', FEATURE('B', { replanOf: 'A', halted: { index: 2, state: 'stopped', waiting: [3] } }));
  const { ctx, seam, host } = await bootFeature({ server });
  const h = host();
  seam.mount(h, 'A');
  await ctx.settle(5);
  click(ctx, h.querySelector('.shape-feature-resume'));
  await ctx.settle(8);
  assert.equal(server.posts[0].id, 'B');
  assert.equal(server.posts[0].action, 'resume');
  server.gets.length = 0;
  ctx.dispatch({ type: 'shape-feature', id: 'B' });
  await ctx.settle(5);
  assert.deepEqual(server.gets, ['A'], 'the host (still pointed at A) repaints on B');
});

test('a failed action leaves its error text visible after the repaint that follows', async () => {
  const server = featureServer(); server.features.set('feat-1', FEATURE('feat-1', { halted: { index: 2, state: 'stopped', waiting: [3] } }));
  server.postHandler = () => res(409, { error: 'Slice 2 is still going…' });
  const { ctx, seam, host } = await bootFeature({ server });
  const h = host();
  seam.mount(h, 'feat-1');
  await ctx.settle(5);
  click(ctx, h.querySelector('.shape-feature-resume'));
  await ctx.settle(8);
  const err = h.querySelector('.shape-feature-err');
  assert.equal(err.hidden, false);
  assert.equal(err.textContent, 'Slice 2 is still going…');
});

test('focus (F39): after a click on a control that blurs when disabled, the new control with the same data-act has it', async () => {
  const server = featureServer(); server.features.set('feat-1', FEATURE('feat-1', { halted: { index: 2, state: 'stopped', waiting: [3] } }));
  const { ctx, seam, host } = await bootFeature({ server });
  const h = host();
  seam.mount(h, 'feat-1');
  await ctx.settle(5);
  const old = h.querySelector('[data-act="feature-resume"]');
  const proto = Object.getPrototypeOf(old);
  const desc = Object.getOwnPropertyDescriptor(proto, 'disabled') || Object.getOwnPropertyDescriptor(Object.getPrototypeOf(proto), 'disabled');
  Object.defineProperty(old, 'disabled', { configurable: true, get() { return desc.get.call(this); }, set(v) { desc.set.call(this, v); if (v) this.blur(); } });
  old.focus();
  click(ctx, old);
  await ctx.settle(8);
  const again = h.querySelector('[data-act="feature-resume"]');
  assert.notEqual(again, old, 'the view was rebuilt');
  assert.equal(ctx.window.document.activeElement, again);
});

test('schedules-changed and shape-feature frames do not throw before the Chat home is mounted (F40)', async () => {
  const { ctx } = await bootFeature();
  ctx.dispatch({ type: 'schedules-changed' });
  ctx.dispatch({ type: 'shape-feature', id: 'nope' });
  await ctx.settle(3);
});

// ---- D16 / s3: the group page (#feature/ID), the Plans tab card and the Chat feature card's controls ----------------

const PAGE_FEATURE = (o = {}) => FEATURE('feat_1', { approveEach: false, slices: [
  { index: 1, title: 'Store tags', state: 'done', pipelineId: 'p1', runId: null, pr: null },
  { index: 2, title: 'Run tags', state: 'approval', pipelineId: 'p2', runId: 'r2', pr: null },
  { index: 3, title: 'Cost report', state: 'planned', pipelineId: null, runId: null, pr: null },
], ...o });
const PLAN_Q = { id: 'plan-n_plan-1', kind: 'plan', nodeId: 'n_plan',
  plan: { port: 'plan', round: 1, revisable: true, nodeId: 'n_plan', file: '/x/plan.md', check: { ok: false, passed: 3, total: 8, items: [], grounding: [] } } };

async function openFeaturePage({ server = featureServer(), runs = [] } = {}) {
  const ctx = await bootApp({ fetchHandler: server.fetchHandler });
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({ type: 'hello', runs });
  await ctx.settle();
  ctx.go('feature/feat_1/overview');                // the group page's Overview hosts the Shaper view (slice 4, D14)
  await ctx.settle(6);
  const page = ctx.window.document.querySelector('#group-detail');
  return { ctx, server, page };
}

test('#feature/feat_1 fetches the feature and renders the page view', async () => {
  const server = featureServer(); server.features.set('feat_1', PAGE_FEATURE());
  const { page } = await openFeaturePage({ server });
  assert.deepEqual(server.gets, ['feat_1', 'feat_1'], 'the replaced-id lookup (F47), then the Shaper view');
  assert.ok(page.querySelector('.gpage .gpage-overview .shape-feature'));
  assert.equal(page.querySelectorAll('.gpage-card .run-status-word').length, 1, 'one status line: the group model\'s');
  assert.equal(page.querySelector('.shape-feature-head'), null, 'the Shaper view draws no head');
});

test('#feature says it is loading until the feature arrives (no blank page on a slow server)', async () => {
  const server = featureServer();
  const held = [];
  server.getHandler = () => new Promise((r) => { held.push(r); });
  const { page } = await openFeaturePage({ server });
  // The group page while the replaced-id lookup is out, or (the group is listed) its Overview while the view loads.
  assert.match(page.querySelector('.feature-page-loading').textContent, /^Loading (group|feature)…$/);
  // Every held GET: the replaced-id lookup first, then the Shaper view the Overview mounts once the page is drawn.
  for (let i = 0; i < 5 && (held.length || page.querySelector('.feature-page-loading')); i++) {
    for (const r of held.splice(0)) r(res(200, PAGE_FEATURE()));
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(page.querySelector('.feature-page-loading'), null, 'the page replaces the loading line');
  assert.ok(page.querySelector('.gpage-overview .shape-feature'));
});

test('#feature whose first load fails says so instead of loading forever', async () => {
  const server = featureServer();
  server.getHandler = () => res(500, { error: 'boom' });
  const { page } = await openFeaturePage({ server });
  assert.equal(page.querySelector('.feature-page-loading'), null);
  assert.equal(page.querySelector('.feature-page-gone').textContent, 'Could not load this feature. Reload to try again.');
});

test('#feature for an unknown id says the feature no longer exists', async () => {
  const { page } = await openFeaturePage();
  // §5a.2: the gone text offers a way back to the Runs list.
  assert.equal(page.querySelector('.feature-page-gone').textContent, 'This feature no longer exists. Open the Runs list');
});

test('the page\'s ask host survives a repaint; a state frame repaints the line without a fetch', async () => {
  const server = featureServer(); server.features.set('feat_1', PAGE_FEATURE());
  server.groups[0].members = [groupMember(1, 'p1'), groupMember(2, 'p2', 'running'), groupMember(3, null, null)];
  const { ctx, page } = await openFeaturePage({ server, runs: [{ runId: 'r2', pipelineId: 'p2', title: 'Run tags', projectDir: '/tmp/p',
    status: 'running', kind: 'run', startedAt: '2026-01-01T00:00:00Z', shaping: { perspectives: [], rounds: [], approved: null, savedTo: null }, pendingQuestion: PLAN_Q }] });
  // Runs redesign slice 4 (D14): the question lives in the group page's status card, so Overview draws no ask slot.
  const qp = page.querySelector('.gpage-card .gpage-question .qpanel');
  assert.ok(qp, 'the ask host sits in the status card');
  assert.ok(qp.childElementCount > 0 || qp.textContent.length > 0, 'the plan ask is drawn');
  assert.equal(page.querySelector('.shape-feature-current .shape-feature-ask'), null, 'Overview draws the question nowhere else');
  ctx.dispatch({ type: 'shape-feature', id: 'feat_1' });
  await ctx.settle(6);
  assert.equal(server.gets.length, 3, 'the replaced-id lookup, the first view, the repaint');
  assert.equal(page.querySelector('.gpage-card .gpage-question .qpanel'), qp, 'the same panel: a typed answer survives');
  const line = page.querySelector('.gpage-card .run-status-word');
  line.textContent = 'stale';
  ctx.dispatch({ type: 'state', runId: 'r2', status: 'running' });
  await ctx.settle(4);
  assert.notEqual(page.querySelector('.gpage-card .run-status-word').textContent, 'stale',
    'the state frame repainted the group model\'s line (scheduleGroupPagePaint)');
  assert.equal(server.gets.length, 3, 'a state frame does not refetch the feature');
});

test('the Plans tab and the group page Overview mount the same head-less view', async () => {
  const server = featureServer(); server.features.set('feat_1', PAGE_FEATURE());
  const { ctx, page } = await openFeaturePage({ server });
  assert.ok(page.querySelector('.gpage-overview .shape-feature'));
  assert.equal(page.querySelector('.shape-feature details.shape-feature-runs'), null, 'no runs fold: the group page lists the runs');
  const plans = ctx.window.document.createElement('div');
  ctx.window.document.body.appendChild(plans);
  ctx.window.__shapeFeature.mount(plans, 'feat_1');
  await ctx.settle(5);
  assert.ok(plans.querySelector('.shape-feature'));
  assert.equal(plans.querySelector('details.shape-feature-runs'), null);
  assert.equal(plans.querySelector('.shape-feature-ask'), null, 'no step card in the Plans tab');
});

test('group page: a ⋯ pick of Ask before each run posts approve-each {on:false}; after the frame the item reads unchecked', async () => {
  const server = featureServer(); server.features.set('feat_1', PAGE_FEATURE({ approveEach: true, originPipelineId: 'p1' }));
  server.postHandler = (id, action) => { if (action === 'approve-each') server.features.set(id, { ...server.features.get(id), approveEach: false }); return res(200, { ok: true }); };
  const { ctx, page } = await openFeaturePage({ server });
  const doc = ctx.window.document;
  const item = () => [...doc.querySelectorAll('.wfv-menu-item')].find((b) => b.textContent.trim() === 'Ask before each run');
  click(ctx, page.querySelector('.gpage-bar .gpage-more'));
  await ctx.settle(8);
  assert.equal(page.querySelector('[data-act="feature-more"]'), null, 'run 4 D17: the Overview draws no ⋯ of its own');
  assert.equal(page.querySelector('.shape-feature-order'), null, 'run 4 D17: the merge order stays on the Runs tab');
  assert.equal(item().getAttribute('aria-checked'), 'true');
  const labels = [...doc.querySelectorAll('.wfv-menu-item .wfv-menu-l')].map((l) => l.textContent);
  assert.ok(labels.includes('Stop') && labels.includes('Archive'), labels.join(', '));
  assert.equal(doc.querySelectorAll('.wfv-menu .wfv-menu-hint').length, 0, 'issue #948: the list keys do not act here, so no key hints');
  click(ctx, item());
  await ctx.settle(8);
  assert.deepEqual(server.posts, [{ id: 'feat_1', action: 'approve-each', body: { on: false } }]);
  ctx.dispatch({ type: 'shape-feature', id: 'feat_1' });
  await ctx.settle(6);
  click(ctx, page.querySelector('.gpage-bar .gpage-more'));
  await ctx.settle(8);
  assert.equal(item().getAttribute('aria-checked'), 'false');
});

test('Open the plan opens the origin run\'s newest plan artifact in the popup (any UI level), else its Artifacts tab', async () => {
  const open = async (rows) => {
    const server = featureServer(); server.features.set('feat_1', PAGE_FEATURE({ originPipelineId: 'p1' }));
    const inner = server.fetchHandler;
    server.fetchHandler = (url, opts) => (url === '/api/runs/p1/artifacts' ? res(200, { runId: 'p1', artifacts: rows, truncated: false }) : inner(url, opts));
    const { ctx, page } = await openFeaturePage({ server });
    click(ctx, page.querySelector('.gpage-bar .gpage-more'));
    await ctx.settle(8);
    click(ctx, [...ctx.window.document.querySelectorAll('.wfv-menu-item')].find((b) => b.textContent.trim() === 'Open the plan'));
    await ctx.settle(8);
    return ctx;
  };
  const a = await open([{ kind: 'task', relPath: 'task.md' }, { kind: 'plan', relPath: 'plans/a.md' }, { kind: 'plan', relPath: 'plans/a-v2.md' }]);
  assert.ok(a.calls.some((c) => c.url === `/api/runs/p1/artifact?rel=${encodeURIComponent('plans/a-v2.md')}`), 'the newest plan is read into the popup');
  assert.doesNotMatch(a.window.location.hash, /artifacts/, 'no hidden Artifacts tab at the simple level');
  const b = await open([{ kind: 'task', relPath: 'task.md' }]);
  assert.match(b.window.location.hash, /\/artifacts$/, 'no plan indexed: the Artifacts tab, as before');
});

test('a halted Chat feature card\'s Resume posts the feature resume route once (the real chatRunControls.featureAct)', async () => {
  const server = featureServer();
  const { ctx } = await bootFeature({ server });
  const { createChatRunCard } = await import('../ui/public/chat/run-card.mjs');
  const doc = ctx.window.document;
  const view = FEATURE('feat_1', { originPipelineId: 'p1', halted: { index: 2, state: 'stopped', waiting: [3] },
    slices: [{ index: 1, title: 'First', state: 'done', pipelineId: 'p1', runId: null }, { index: 2, title: 'Second', state: 'stopped', pipelineId: 'p2', runId: null },
      { index: 3, title: 'Third', state: 'planned', pipelineId: null, runId: null }], log: [], ask: null });
  const card = createChatRunCard({ doc, win: ctx.window, ctx: {}, controls: ctx.window.__np.chatRunControls, ident: { cardId: 'c1', pipelineId: 'p1' },
    snapshot: { source: 'rest', terminal: true, status: 'done', pipelineId: 'p1', shaper: { card: { pipelineId: 'p1', feature: view, log: [] }, snaps: {} } } });
  doc.body.appendChild(card.el);
  click(ctx, card.el.querySelector('[data-act="feature-resume"]'));
  await ctx.settle(6);
  assert.deepEqual(server.posts.map((p) => [p.id, p.action]), [['feat_1', 'resume']]);
  card.destroy();
});

// ---- Shaper s2: the feature card's data and the feature thread (D12–D14) -------------------------------------------

test('s2: threadForRun reads the slice route\'s threadId; shaperCard GETs once, and shape-feature / a member\'s question re-read it', async () => {
  const cardGets = [];
  const CARD = { pipelineId: 'p1', log: [], feature: { id: 'f', slices: [{ index: 1, pipelineId: 'p1' }, { index: 2, pipelineId: 'p2' }] } };
  const fetchHandler = (url) => {
    if (url === '/api/shape/pipelines/p2/slice') return res(200, { featureId: 'f', threadId: 't-1' });
    if (url === '/api/shape/pipelines/p1/card') { cardGets.push(url); return res(200, CARD); }
    return null;
  };
  const ctx = await bootApp({ fetchHandler });
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({ type: 'hello', runs: [{ runId: 'run-p2', pipelineId: 'p2', title: 'Run 2', projectDir: '/tmp/p', status: 'running', kind: 'run',
    startedAt: '2026-01-01T00:00:00Z' }] });
  await ctx.settle();
  const seam = ctx.window.__shapeFeature;
  assert.equal(await seam.threadForRun({ pipelineId: 'p2' }), 't-1');
  let heard = 0;
  seam.shaperCard('p1', () => { heard += 1; });
  seam.shaperCard('p1', () => {});
  await ctx.settle(5);
  assert.equal(cardGets.length, 1, 'two asks, one GET');
  assert.equal(seam.shaperCard('p1').pipelineId, 'p1');
  assert.ok(heard >= 1, 'the listener heard the answer');
  ctx.dispatch({ type: 'shape-feature', id: 'f' });
  await ctx.settle(5);
  assert.equal(cardGets.length, 2, 'a shape-feature frame re-reads the card');
  ctx.dispatch({ type: 'question', runId: 'run-p2', id: 'plan-n_refine-1', kind: 'plan', plan: { round: 1 } });
  await ctx.settle(5);
  assert.equal(cardGets.length, 3, 'run 2\'s question re-reads the planning run\'s card (refreshShaperCardsOf)');
});

// ---- slice 4: the plan gate with role reviews on every surface (run page, workspace run, Chat card, feature page) ----

const RR_ASK = JSON.parse(readFileSync(new URL('./fixtures/role-review/recorded-run.json', import.meta.url), 'utf8'));
// Each test's role-review run has its own pipeline id: app.js keeps a pipeline's slice answer for the life of the app.
let PRR = 'p-rr';
beforeEach(() => { PRR = app.uid('p-rr-'); });
const rrRun = (o = {}) => ({ runId: 'run-rr', pipelineId: PRR, title: 'Role reviews', projectDir: '/tmp/p', status: 'running', kind: 'run',
  startedAt: '2026-01-01T00:00:00Z', shaping: { perspectives: RR_ASK.plan.perspectives, rounds: [], approved: null, savedTo: null },
  pendingQuestion: RR_ASK, ...o });
const recordAnswers = (runId, posts, next = () => null) => (url, opts) => {
  if (url === `/api/runs/${runId}/answer`) { posts.push(JSON.parse(opts.body)); return res(200, { ok: true }); }
  return next(url, opts);
};

// The run page's plan gate with 1 open issue, for a project run (workspaceId null) and a workspace run.
async function planGateApprovable(workspaceId) {
  const posts = [];
  const ctx = await bootApp({ fetchHandler: recordAnswers('run-rr', posts) });
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({ type: 'hello', runs: [rrRun(workspaceId ? { workspaceId } : {})] });
  ctx.go('running/run-rr');
  await ctx.settle();
  const panel = runPanel(ctx);
  const approve = panel.querySelector('.plan-approve');
  assert.equal(approve.textContent, 'Approve with 1 open issue');
  assert.equal(panel.querySelectorAll('.plan-roles .plan-check-row').length, 5);
  assert.equal(panel.querySelectorAll('.plan-more').length, 1, 'Shaper\'s ⋯ always holds Stop');
  click(ctx, approve);
  await ctx.settle();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].decision, 'approve');
}

test('run page: the plan gate with 1 open issue is approvable', () => planGateApprovable(null));
test('run page (workspace run): the plan gate with 1 open issue is approvable', () => planGateApprovable('ws1'));

test('Chat run card: the plan gate is approvable and the receipt names the roles and the open issue', async () => {
  const posts = [];
  const ctx = await bootApp({ fetchHandler: recordAnswers('run-rr', posts) });
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({ type: 'hello', runs: [rrRun()] });
  await ctx.settle();
  const doc = ctx.window.document;
  const built = chatCardBuilder('progress')(
    { kind: 'card', id: 'c-rr', state: 'tracked', card: { type: 'progress', pipelineId: PRR, runId: 'run-rr', projectKey: 'p', title: 'Role reviews' } },
    { doc, win: ctx.window, fetch: (...a) => ctx.window.fetch(...a), openRunPanel() {}, openArtifact() {}, announce() {} });
  doc.body.appendChild(built.el);
  await ctx.settle();
  const approve = built.el.querySelector('.plan-approve');
  assert.equal(approve.textContent, 'Approve with 1 open issue');
  click(ctx, approve);
  await ctx.settle();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].decision, 'approve');
  ctx.dispatch({ type: 'question-resolved', runId: 'run-rr', id: RR_ASK.id });
  await ctx.settle();
  assert.equal(built.el.querySelector('.chat-rc-receipt summary').textContent, 'Plan approved · 5 roles reviewed · 1 open issue accepted');
  built.dispose();
});

test('feature (group) page: the plan gate with 1 open issue is approvable', async () => {
  const posts = [];
  const server = featureServer(); server.features.set('feat_1', PAGE_FEATURE());
  // The open step sits in the group page's status card (D12): run 2 is the group's current member.
  server.groups[0].members = [groupMember(1, 'p1'), groupMember(2, 'p2', 'running'), groupMember(3, null, null)];
  server.fetchHandler = recordAnswers('r2', posts, server.fetchHandler);
  const { ctx, page } = await openFeaturePage({ server, runs: [rrRun({ runId: 'r2', pipelineId: 'p2', title: 'Run tags' })] });
  const approve = page.querySelector('.gpage-card .gpage-question .plan-approve');
  assert.equal(approve.textContent, 'Approve with 1 open issue');
  click(ctx, approve);
  await ctx.settle();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].decision, 'approve');
});

// ---- the Requirements card's Ask for changes field: the bar must not stand in for the foot it hides ----------------

const REQ_ASK = (over = {}) => ({ id: 'q-req', kind: 'plan', nodeId: 'requirements', executionId: 'e1', plan: { file: '/x/requirements.md', round: 1, revisable: true,
  nodeId: 'requirements', lead: 'product', decisions: [], criteria: { ok: true, passed: 1, total: 1, items: [{ id: 'R-po-1', label: 'R-po-1 · Export', pass: true }],
    criteria: [{ id: 'R-po-1', text: 'Export' }] }, ...over } });
const FAILING_CHECK = { ok: false, passed: 0, total: 1, items: [{ id: 'R-po-1', label: 'R-po-1 · listed twice', pass: false }], criteria: [{ id: 'R-po-1', text: 'Export' }] };
const reqRun = (pendingQuestion) => rrRun({ pendingQuestion });
const barAnswer = (root) => root.querySelector('[data-model-action="answer"]');
const barReads = (b) => [b.textContent, b.classList.contains('btn-primary')];

test('one-level run page: the Requirements card is answered on the card; the header never repeats its primary, open or closed', async () => {
  const posts = [];
  const ctx = await bootApp({ fetchHandler: recordAnswers('run-rr', posts) });
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({ type: 'hello', runs: [reqRun(REQ_ASK())] });
  ctx.go('running/run-rr');
  await ctx.settle();
  const panel = runPanel(ctx);
  const bar = panel.closest('.rd').querySelector('.rd-actions');
  assert.equal(barAnswer(bar), null);
  click(ctx, panel.querySelector('.plan-ask-changes'));
  await ctx.settle();
  assert.equal(barAnswer(bar), null, 'Ask for changes open: still none');
  click(ctx, panel.querySelector('.plan-typed-cancel'));
  await ctx.settle();
  assert.equal(barAnswer(bar), null);
  click(ctx, panel.querySelector('.plan-actions .btn-primary'));
  await ctx.settle();
  assert.deepEqual(posts.map((p) => p.decision), ['approve'], 'the card\'s primary approves');
});

// Finding 6: the Chat side panel's bar drew the step's primary a second time. Under the small-runs marker it is plain.
async function openPanelRun(pendingQuestion, route = 'chat/new/run/run-rr') {
  const ctx = await bootApp({ fetchHandler: recordAnswers('run-rr', []) });
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({ type: 'hello', runs: [reqRun(pendingQuestion)] });
  ctx.go(route);
  await ctx.settle(6);
  const doc = ctx.window.document;
  const screen = route.startsWith('chat/') ? doc.querySelector('[data-chat-panel] .crp-host > .rd') : doc.querySelector('#run-detail');
  return { ctx, screen, bar: screen.querySelector('.rd-actions') };
}
const visiblePrimaries = (root) => [...root.querySelectorAll('.btn-primary')].filter((b) => !b.closest('[hidden], .hidden'));

// Run page restyle 09 (D23): the Chat panel's bar has no Answer either: the step's card above the tabs holds the view's
// one primary, as on the full page.
test('Chat side panel, small-runs Requirements: no Answer in the bar, the step\'s Agree is the one primary', async () => {
  const { screen, bar } = await openPanelRun(REQ_ASK({ smallRuns: true }));
  assert.equal(screen.dataset.presentation, 'panel');
  assert.equal(barAnswer(bar), null);
  const primaries = visiblePrimaries(screen);
  assert.equal(primaries.length, 1, primaries.map((b) => b.textContent).join(' | '));
  assert.ok(primaries[0].classList.contains('plan-approve'));
});

test('Chat side panel, no small-runs marker: no Answer in the bar, the step\'s own button is the one primary', async () => {
  const { screen, bar } = await openPanelRun(REQ_ASK());
  assert.equal(screen.dataset.presentation, 'panel');
  assert.equal(barAnswer(bar), null);
  const primaries = visiblePrimaries(screen);
  assert.equal(primaries.length, 1, primaries.map((b) => b.textContent).join(' | '));
  assert.ok(primaries[0].closest('.rd-questions'), 'the step\'s card');
});

test('Chat side panel, the Care ask (only asked on a small-runs run): no Answer in the bar', async () => {
  const { screen, bar } = await openPanelRun({ id: 'care-1', kind: 'care', care: { pick: { position: 'thorough', reason: 'r' } } });
  assert.equal(screen.dataset.presentation, 'panel');
  assert.equal(barAnswer(bar), null);
  assert.ok(visiblePrimaries(screen).every((b) => b.closest('.rd-questions')), 'no primary outside the card');
});

test('Effort: the care ask\'s registered title (the bar and headings read it) follows the flag, as the step card\'s does', async () => {
  const pq = { id: 'care-1', kind: 'care', care: { pick: { position: 'thorough', reason: 'r' } } };
  const ctx = await bootApp({ fetchHandler: recordAnswers('run-rr', []) });
  const { applyFlags } = await import('../ui/public/flags.mjs');
  const { askRendererFor } = await import('../ui/public/ask/registry.mjs');
  const title = () => askRendererFor('care').title(pq);
  try {
    applyFlags({ shaperSmallRuns: true }, ctx.window.document);
    assert.equal(title(), 'Your turn: pick the effort');
    applyFlags({ shaperSmallRuns: false }, ctx.window.document);
    assert.equal(title(), 'Your turn: how much care?');
  } finally { applyFlags({ shaperSmallRuns: false }, ctx.window.document); }
});

// C1 web UI review: the Prototype ask is answered on the feature card only; the side panel shows it with no button.
test('Chat side panel, the Prototype ask: its rows show, but no step button, remark field or bar answer', async () => {
  const { screen, bar } = await openPanelRun({ id: 'proto-1', kind: 'prototype', prototype: { moment: 'offered',
    offer: { primary: 'build', menu: 'skip', review: false }, requirements: [{ id: 'R-ux-1', text: 'The editor shows a preview' }] } });
  assert.equal(screen.dataset.presentation, 'panel');
  const body = screen.querySelector('.qpanel .proto-body');
  assert.ok(body, 'the step body is drawn');
  assert.equal(body.querySelectorAll('button, input').length, 0);
  assert.equal(barAnswer(bar), null, 'no bar answer');
});

test('full run page, the Prototype ask keeps its step buttons', async () => {
  const { screen } = await openPanelRun({ id: 'proto-1', kind: 'prototype', prototype: { moment: 'offered',
    offer: { primary: 'build', menu: 'skip', review: false }, requirements: [{ id: 'R-ux-1', text: 'The editor shows a preview' }] } }, 'running/run-rr');
  assert.ok(screen.querySelector('.qpanel .proto-go'));
});

test('full run page, small-runs Requirements: still no bar answer', async () => {
  const { screen, bar } = await openPanelRun(REQ_ASK({ smallRuns: true }), 'running/run-rr');
  assert.notEqual(screen.dataset.presentation, 'panel');
  assert.equal(barAnswer(bar), null);
});

test('Chat run card, Ask for changes open: Answer is not a primary and its click reaches the field; Cancel restores it', async () => {
  const ctx = await bootApp({ fetchHandler: recordAnswers('run-rr', []) });
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({ type: 'hello', runs: [reqRun(REQ_ASK())] });
  await ctx.settle();
  const doc = ctx.window.document;
  const built = chatCardBuilder('progress')(
    { kind: 'card', id: 'c-req', state: 'tracked', card: { type: 'progress', pipelineId: PRR, runId: 'run-rr', projectKey: 'p', title: 'Requirements' } },
    { doc, win: ctx.window, fetch: (...a) => ctx.window.fetch(...a), openRunPanel() {}, openArtifact() {}, announce() {} });
  doc.body.appendChild(built.el);
  await ctx.settle();
  const foot = built.el.querySelector('.chat-rc-actions');
  assert.deepEqual(barReads(barAnswer(foot)), ['Answer', true]);
  click(ctx, built.el.querySelector('.plan-ask-changes'));
  await ctx.settle();
  assert.deepEqual(barReads(barAnswer(foot)), ['Answer', false]);
  doc.body.focus();
  click(ctx, barAnswer(foot));
  await ctx.settle();
  assert.equal(doc.activeElement, built.el.querySelector('.plan-feedback'));
  click(ctx, built.el.querySelector('.plan-typed-cancel'));
  await ctx.settle();
  assert.deepEqual(barReads(barAnswer(foot)), ['Answer', true]);
  built.dispose();
});

test('feature (group) page, Ask for changes open: the bar drops Agree and plan and is not a primary', async () => {
  const posts = [];
  const server = featureServer(); server.features.set('feat_1', PAGE_FEATURE());
  server.groups[0].members = [groupMember(1, 'p1'), groupMember(2, 'p2', 'running'), groupMember(3, null, null)];
  server.fetchHandler = recordAnswers('r2', posts, server.fetchHandler);
  const { ctx, page } = await openFeaturePage({ server, runs: [rrRun({ runId: 'r2', pipelineId: 'p2', title: 'Run tags', pendingQuestion: REQ_ASK() })] });
  const bar = page.querySelector('.gpage-actions');
  assert.deepEqual(barReads(barAnswer(bar)), ['Agree and plan', true]);
  click(ctx, page.querySelector('.gpage-question .plan-ask-changes'));
  await ctx.settle(6);
  assert.deepEqual(barReads(barAnswer(bar)), ['Answer', false]);
  assert.equal(page.querySelector('.gpage-question .plan-typed').hidden, false, 'the repaint keeps the field open');
  click(ctx, barAnswer(bar));
  await ctx.settle();
  assert.deepEqual(posts, []);
});

// ---- one ship flow (slice 2): the group page's Create PR opens the shared dialog ----------------------------------

const doneGroup = () => [{ id: 'feat_1', kind: 'feature', title: 'Big change', projectKey: 'pk', planning: null,
  members: [groupMember(1, 'p1'), groupMember(2, 'p2'), groupMember(3, 'p3')], cost: { usd: 0, byPipeline: {} } }];
const SHIP_FEATURE = () => FEATURE('feat_1', { projectKey: 'pk', slices: [1, 2, 3].map((index) => ({ index, title: `S${index}`,
  state: 'done', pipelineId: `p${index}`, runId: null, pr: null })), ship: { suggested: 'one', linesAdded: 840, hint: null } });
const change = (ctx, input) => { input.checked = true; input.dispatchEvent(new ctx.window.Event('change')); };

test('one ship flow: the feature page\'s Create PR opens the dialog (Into from /api/pr/remotes) and posts the pick', async () => {
  const server = featureServer(); server.groups = doneGroup(); server.features.set('feat_1', SHIP_FEATURE());
  const { ctx, page } = await openFeaturePage({ server });
  const doc = ctx.window.document;
  const slot = page.querySelector('.gpage-card .rd-pr-slot');
  assert.equal(page.querySelectorAll('.gpage-bar [data-model-action="ship"]:not([hidden])').length, 0);
  slot.querySelector('button').click();
  assert.equal(slot.dataset.state, 'pending', 'the control waits while the dialog loads');
  await ctx.settle(4);
  const modal = doc.getElementById('shipit-modal');
  assert.equal(modal.classList.contains('hidden'), false);
  assert.ok(server.fetchLog.some((u) => u.startsWith('/api/pr/remotes?') && u.includes('id=p3')));
  assert.equal(modal.querySelector('.shipit-base').textContent, 'dev');
  assert.equal(modal.querySelector('.shipit-ok').textContent, 'Create PR');
  assert.equal(doc.activeElement, modal.querySelector('.shipit-prs input[value="one"]'));
  change(ctx, modal.querySelector('.shipit-prs input[value="stacked"]'));
  assert.equal(modal.querySelector('.shipit-base').textContent, "dev, then each run's branch");
  assert.equal(modal.querySelector('.shipit-ok').textContent, 'Create 3 PRs');
  assert.ok(!modal.querySelector('.shipit-release').hidden, 'a feature offers the Release row');
  modal.querySelector('.shipit-ok').click();
  await ctx.settle(4);
  assert.deepEqual(server.posts.at(-1), { id: 'feat_1', action: 'ship', body: { mode: 'stacked' } });
  assert.equal(modal.classList.contains('hidden'), true);
  assert.equal(modal.querySelector('.shipit-prs').hidden, true, 'closing hides the zone again');
});

test('one ship flow: a failed ship keeps the dialog open with the error and the primary focused', async () => {
  const server = featureServer(); server.groups = doneGroup(); server.features.set('feat_1', SHIP_FEATURE());
  server.postHandler = () => res(409, { error: 'slice 2 has no pull request yet' });
  const { ctx, page } = await openFeaturePage({ server });
  page.querySelector('.gpage-card .rd-pr-slot button').click();
  await ctx.settle(4);
  const modal = ctx.window.document.getElementById('shipit-modal');
  modal.querySelector('.shipit-ok').click();
  await ctx.settle(4);
  assert.equal(modal.classList.contains('hidden'), false);
  assert.match(modal.textContent, /slice 2 has no pull request yet/);
  assert.equal(modal.querySelector('.shipit-ok').disabled, false);
  assert.equal(modal.querySelector('.shipit-ok').textContent, 'Create PR');
  assert.equal(ctx.window.document.activeElement, modal.querySelector('.shipit-ok'));
  modal.querySelector('.shipit-cancel').click(); await ctx.settle(2);
});

test('one ship flow: after a ship focus is on the repainted View PRs control; after Cancel on the Create PR that opened it', async () => {
  const server = featureServer(); server.groups = doneGroup(); server.features.set('feat_1', SHIP_FEATURE());
  const pr = (n) => ({ url: `https://github.com/o/r/pull/${n}`, number: n, state: 'OPEN' });
  server.postHandler = () => {                             // the ship lands: every member now carries its PR
    server.groups = [{ ...doneGroup()[0], members: [1, 2, 3].map((k) => ({ ...groupMember(k, `p${k}`), pr: pr(k) })) }];
    return res(200, { ok: true, mode: 'stacked' });
  };
  const { ctx, page } = await openFeaturePage({ server });
  const doc = ctx.window.document;
  const modal = doc.getElementById('shipit-modal');
  page.querySelector('.gpage-card .rd-pr-slot button').click(); await ctx.settle(4);
  modal.querySelector('.shipit-cancel').click(); await ctx.settle(2);
  assert.equal(modal.classList.contains('hidden'), true);
  assert.equal(doc.activeElement, page.querySelector('.gpage-card .rd-pr-slot button'), 'Cancel: back on Create PR');
  page.querySelector('.gpage-card .rd-pr-slot button').click(); await ctx.settle(4);
  modal.querySelector('.shipit-ok').click(); await ctx.settle(6);
  const slot = page.querySelector('.gpage-card .rd-pr-slot');
  assert.equal(slot.dataset.state, 'view');
  assert.ok(slot.contains(doc.activeElement) && doc.activeElement.matches('button, a'), 'focus is on View PRs, not <body>');
});

test('one ship flow: a late repaint that swaps View PRs for View PR (One over old drafts) keeps focus in the slot', async () => {
  const server = featureServer(); server.groups = doneGroup(); server.features.set('feat_1', SHIP_FEATURE());
  const pr = (n) => ({ url: `https://github.com/o/r/pull/${n}`, number: n, state: 'OPEN' });
  const withPrs = (prOf) => [{ ...doneGroup()[0], members: [1, 2, 3].map((k) => ({ ...groupMember(k, `p${k}`), pr: prOf(k) })) }];
  server.postHandler = () => {                             // the reload right after the ship still sees the 3 drafts
    server.groups = withPrs(pr);
    return res(200, { ok: true, mode: 'one' });
  };
  const { ctx, page } = await openFeaturePage({ server });
  const doc = ctx.window.document;
  const modal = doc.getElementById('shipit-modal');
  page.querySelector('.gpage-card .rd-pr-slot button').click(); await ctx.settle(4);
  modal.querySelector('.shipit-ok').click(); await ctx.settle(6);
  const slot = page.querySelector('.gpage-card .rd-pr-slot');
  assert.ok(slot.contains(doc.activeElement), 'focus is on the (stale) View PRs');
  const before = slot.dataset.sig;
  server.groups = withPrs(() => pr(3));                    // the drafts close: slice 3's PR is the one PR
  ctx.dispatch({ type: 'run-groups-changed' });
  await ctx.settle(6);
  assert.notEqual(slot.dataset.sig, before, 'the slot was rebuilt');
  assert.ok(slot.contains(doc.activeElement) && doc.activeElement.matches('button, a'), 'focus is on View PR, not <body>');
});

test('one ship flow: a partly failed stacked ship leaves the dialog reading Create 2 PRs with One disabled', async () => {
  const server = featureServer(); server.groups = doneGroup(); server.features.set('feat_1', SHIP_FEATURE());
  server.postHandler = () => res(502, { error: "could not create run 2's PR: boom. Create PR again to continue.", prs: ['https://github.com/o/r/pull/1'] });
  const { ctx, page } = await openFeaturePage({ server });
  page.querySelector('.gpage-card .rd-pr-slot button').click(); await ctx.settle(4);
  const modal = ctx.window.document.getElementById('shipit-modal');
  change(ctx, modal.querySelector('.shipit-prs input[value="stacked"]'));
  modal.querySelector('.shipit-ok').click(); await ctx.settle(4);
  assert.match(modal.textContent, /Create PR again to continue/);
  assert.equal(modal.querySelector('.shipit-ok').textContent, 'Create 2 PRs');
  assert.equal(modal.querySelector('.shipit-prs input[value="one"]').disabled, true);
  modal.querySelector('.shipit-cancel').click(); await ctx.settle(2);
});

test('one ship flow: a chain\'s Create PR defaults to stacked, has no Release row and posts to the chain route', async () => {
  const chainMember = (k, o = {}) => ({ ticketId: k > 1 ? `t${k}` : null, pipelineId: `r${k}`, title: `R${k}`, state: 'done', prUrl: null,
    historyKey: 'pk', projectKey: 'pk', workspaceId: null, projectDir: '/tmp/pk', after: k > 1 ? k - 1 : null, ...o });
  let chains = [{ id: 'p:r1', title: 'R1', members: [chainMember(1), chainMember(2)] }];
  const posts = [];
  const server = featureServer(); server.groups = [];
  const base = server.fetchHandler;
  const fetchHandler = (url, opts) => {
    if (url.startsWith('/api/schedules')) return res(200, { schedules: [], tickets: [], chains, counts: {} });
    if (url.startsWith('/api/chains/')) { posts.push({ url, body: JSON.parse(opts.body) }); return res(200, { ok: true, mode: 'stacked', prs: [] }); }
    return base(url, opts);
  };
  const ctx = await bootApp({ fetchHandler });
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({ type: 'hello', runs: [] });
  await ctx.settle();
  ctx.go(`group/${encodeURIComponent('p:r1')}`);
  await ctx.settle(6);
  const doc = ctx.window.document;
  const page = doc.querySelector('#group-detail');
  page.querySelector('.gpage-card .rd-pr-slot button').click();
  await ctx.settle(4);
  const modal = doc.getElementById('shipit-modal');
  assert.equal(modal.classList.contains('hidden'), false);
  assert.ok(server.fetchLog.some((u) => u.startsWith('/api/pr/remotes?') && u.includes('id=r2') && u.includes('projectKey=pk')));
  assert.equal(modal.querySelector('.shipit-prs input[value="stacked"]').checked, true, 'a chain defaults to stacked');
  assert.equal(modal.querySelector('.shipit-ok').textContent, 'Create 2 PRs');
  assert.equal(modal.querySelector('.shipit-base').textContent, "dev, then each run's branch");
  assert.equal(modal.querySelector('.shipit-release').hidden, true, 'no Release row for a chain');
  modal.querySelector('.shipit-ok').click();
  await ctx.settle(4);
  assert.deepEqual(posts, [{ url: '/api/chains/p%3Ar1/ship', body: { mode: 'stacked' } }]);
  // A partly shipped chain: View PR ▾ on the status line and a Create PR head button, busy while the dialog loads.
  chains = [{ id: 'p:r1', title: 'R1', members: [chainMember(1, { prUrl: 'https://github.com/o/r/pull/1' }), chainMember(2)] }];
  ctx.dispatch({ type: 'schedules-changed' });
  await ctx.settle(6);
  const head = page.querySelector('.gpage-card .rd-head-acts [data-head="ship"]');
  assert.ok(head, 'Create PR stays as a head button');
  assert.equal(page.querySelector('.gpage-card .rd-pr-slot').dataset.state, 'view');
  head.click();
  assert.deepEqual([head.disabled, head.getAttribute('aria-busy')], [true, 'true']);
  await ctx.settle(4);
  assert.equal(modal.querySelector('.shipit-prs input[value="one"]').disabled, true);
  assert.equal(modal.querySelector('.shipit-prs-stacked-label').textContent, '1 more');
  modal.querySelector('.shipit-cancel').click(); await ctx.settle(2);
  assert.equal(doc.activeElement, head, 'Cancel: back on the head button');
});

test('one ship flow: after a chain ship focus is on the repainted View PR control even while its History rows carry no PR yet', async () => {
  const chainMember = (k, o = {}) => ({ ticketId: k > 1 ? `t${k}` : null, pipelineId: `r${k}`, title: `R${k}`, state: 'done', prUrl: null,
    historyKey: 'pk', projectKey: 'pk', workspaceId: null, projectDir: '/tmp/pk', after: k > 1 ? k - 1 : null, ...o });
  const PR = 'https://github.com/o/r/pull/9';
  let chains = [{ id: 'p:r1', title: 'R1', members: [chainMember(1), chainMember(2)] }];
  // The History rows exist but lag behind the ship: their reload has not answered with the PR yet.
  const hist = [1, 2].map((k) => ({ id: `r${k}`, projectKey: 'pk', status: 'done', title: `R${k}`, pr: null }));
  const server = featureServer(); server.groups = [];
  const base = server.fetchHandler;
  const fetchHandler = (url, opts) => {
    if (url.startsWith('/api/history')) return res(200, { pipelines: hist, ghAvailable: true });
    if (url.startsWith('/api/schedules')) return res(200, { schedules: [], tickets: [], chains, counts: {} });
    if (url.startsWith('/api/chains/')) {
      chains = [{ id: 'p:r1', title: 'R1', members: [chainMember(1, { prUrl: PR }), chainMember(2, { prUrl: PR })] }];
      return res(200, { ok: true, mode: 'one', prs: [PR] });
    }
    return base(url, opts);
  };
  const ctx = await bootApp({ fetchHandler });
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({ type: 'hello', runs: [] });
  await ctx.settle();
  ctx.go(`group/${encodeURIComponent('p:r1')}`);
  await ctx.settle(6);
  const doc = ctx.window.document;
  const page = doc.querySelector('#group-detail');
  page.querySelector('.gpage-card .rd-pr-slot button').click();
  await ctx.settle(4);
  const modal = doc.getElementById('shipit-modal');
  change(ctx, modal.querySelector('.shipit-prs input[value="one"]'));
  modal.querySelector('.shipit-ok').click();
  await ctx.settle(6);
  const slot = page.querySelector('.gpage-card .rd-pr-slot');
  assert.equal(slot.dataset.state, 'view', 'the chain\'s stored PR shows, not Ready to ship');
  assert.ok(slot.contains(doc.activeElement) && doc.activeElement.matches('button, a'), 'focus is on View PR, not <body>');
  ctx.dispatch({ type: 'pipelines-changed' });           // the late History reload repaints the page
  await ctx.settle(6);
  assert.equal(page.querySelector('.gpage-card .rd-pr-slot').dataset.state, 'view');
  assert.ok(page.querySelector('.gpage-card .rd-pr-slot').contains(doc.activeElement), 'focus survives the late repaint');
});

// ---- Shaper small runs C1 (R-ux-2): the Prototype step's working moments on the one card ---------------------------

test('C1: the one card draws the building moment from the card\'s saved state (the Lead row, no empty well), follows it to reviewing, and draws nothing once the run ended', async () => {
  const ctx = await bootApp({ fetchHandler: () => null });
  ctx.wsBox.ws.dispatch('open', {});
  const RUN = { runId: 'run-pb', pipelineId: 'p-pb', title: 'Email templates', projectDir: '/tmp/p', status: 'running', kind: 'run',
    startedAt: '2026-01-01T00:00:00Z', shaping: { perspectives: [], rounds: [], approved: null, savedTo: null } };
  ctx.dispatch({ type: 'hello', runs: [RUN] });
  await ctx.settle();
  const { createChatRunCard } = await import('../ui/public/chat/run-card.mjs');
  const doc = ctx.window.document;
  const proto = (state, o = {}) => ({ state, screenIds: ['R-ux-1'], designId: 'd_1', buildId: 'b_1', costUsd: 0, findings: [], remarks: 0, rebuilt: false,
    reviewRounds: 0, screens: [{ section: 'editor', name: 'Template editor', ids: ['R-ux-1'] }], ...o });
  const snap = (p) => ({ source: 'live', status: 'running', runId: 'run-pb', pipelineId: 'p-pb', title: 'Email templates', shaping: RUN.shaping,
    shaper: { card: { pipelineId: 'p-pb', smallRuns: true, care: { position: 'balanced' }, log: [{ key: 'l1', text: 'Requirements agreed' }], prototype: p }, snaps: {} } });
  const card = createChatRunCard({ doc, win: ctx.window, ctx: {}, controls: ctx.window.__np.chatRunControls, ident: { cardId: 'c-pb', pipelineId: 'p-pb', runId: 'run-pb' },
    snapshot: snap(proto('building')) });
  doc.body.appendChild(card.el);
  await ctx.settle();
  const q = () => card.el.querySelector('.qpanel');
  assert.ok(q() && !q().classList.contains('hidden'), 'the step body is drawn on the card');
  assert.equal(q().querySelector('.ask-mcard-title').textContent, "Design's agents are building");
  const rows = [...q().querySelectorAll('.proto-rows .plan-check-row')].map((r) => r.textContent);
  assert.match(rows[0], /Lead/);
  assert.equal(q().querySelector('.proto-well'), null, 'item 7: no empty preview well while the Lead plans');
  assert.equal(q().querySelectorAll('button').length, 0, 'nothing to answer while Design builds');
  card.update(snap(proto('reviewing', { reviewRounds: 1 })));
  await ctx.settle();
  assert.equal(q().querySelector('.ask-mcard-title').textContent, 'Design and Product check the prototype');
  // A stopped run's saved state draws nothing.
  card.update({ ...snap(proto('building')), status: 'stopped', terminal: true });
  await ctx.settle();
  assert.ok(!card.el.querySelector('.qpanel .proto-body'), 'no working moment for an ended run');
  card.destroy();
});

test('C1: a shape-prototype frame re-reads its planning run\'s card', async () => {
  const gets = [];
  const ctx = await bootApp({ fetchHandler: (url) => (url === '/api/shape/pipelines/p-pb/card' ? (gets.push(url), res(200, { pipelineId: 'p-pb', log: [] })) : null) });
  ctx.wsBox.ws.dispatch('open', {});
  ctx.window.__shapeFeature.shaperCard('p-pb');
  await ctx.settle(5);
  ctx.dispatch({ type: 'shape-prototype', pipelineId: 'p-pb' });
  await ctx.settle(5);
  ctx.dispatch({ type: 'shape-prototype', pipelineId: 'other' });
  await ctx.settle(5);
  assert.equal(gets.length, 2);
});

test('R-po-6: a shape-care-saved frame re-reads its planning run\'s card', async () => {
  // a planning run of its own: app.js keeps each run's Shaper card, and earlier tests read other ids
  const url = '/api/shape/pipelines/p-care-saved/card';
  const gets = [];
  const ctx = await bootApp({ fetchHandler: (u) => (u === url ? (gets.push(u), res(200, { pipelineId: 'p-care-saved', log: [] })) : null) });
  ctx.wsBox.ws.dispatch('open', {});
  ctx.window.__shapeFeature.shaperCard('p-care-saved');
  await ctx.settle(5);
  assert.equal(gets.length, 1, 'fixture: the card was read once');
  ctx.dispatch({ type: 'shape-care-saved', pipelineId: 'p-care-saved' });
  await ctx.settle(5);
  assert.equal(gets.length, 2, 'the frame re-reads the card');
  ctx.dispatch({ type: 'shape-care-saved', pipelineId: 'other' });
  await ctx.settle(5);
  assert.equal(gets.length, 2, 'another pipeline\'s frame reads nothing more');
});

test('C1: the run page draws the building moment in its step area from the planning run\'s saved card, and drops it once an ask opens', async () => {
  // a planning run of its own: app.js keeps each run's Shaper card, and earlier tests read p-pb's
  const card = { pipelineId: 'p-pb-page', smallRuns: true, care: { position: 'balanced' }, log: [],
    prototype: { state: 'building', screenIds: ['R-ux-1', 'R-ux-2'], designId: 'd_1', buildId: 'b_1', costUsd: 0, findings: [], remarks: 0, rebuilt: false,
      reviewRounds: 0, screens: [{ section: 'editor', name: 'Template editor', ids: ['R-ux-1'] }, { section: 'prefs', name: 'Email preferences', ids: ['R-ux-2'] }] } };
  const ctx = await bootApp({ fetchHandler: (url) => (url === '/api/shape/pipelines/p-pb-page/card' ? res(200, card) : null) });
  ctx.wsBox.ws.dispatch('open', {});
  const RUN = { runId: 'run-pb', pipelineId: 'p-pb-page', title: 'Email templates', projectDir: '/tmp/p', status: 'running', kind: 'run',
    startedAt: '2026-01-01T00:00:00Z', shaping: { perspectives: [], rounds: [], approved: null, savedTo: null } };
  ctx.dispatch({ type: 'hello', runs: [RUN] });
  ctx.go('running/run-pb');
  await ctx.settle(6);
  const host = ctx.window.document.querySelector('#run-detail .rd-questions');
  assert.equal(host.hidden, false, 'the step area shows');
  assert.equal(host.querySelector('.qpanel .ask-mcard-title').textContent, "Design's agents are building");
  const lead = [...host.querySelectorAll('.proto-rows .plan-check-row')].map((r) => r.textContent);
  assert.equal(lead.length, 1);
  assert.match(lead[0], /Lead/);
  // Design's frames reach the run page's rows through the same subscription as the Chat card's.
  let seq = 0;
  const fr = (type, over) => ({ type, designId: 'd_1', buildId: 'b_1', seq: ++seq, ts: 0, ...over });
  ctx.dispatch(fr('design-build', { status: 'building' }));
  ctx.dispatch(fr('design-plan', { planRev: 1, sections: [{ id: 'editor', job: 'Template editor', status: 'planned', parts: ['html'] },
    { id: 'prefs', job: 'Email preferences', status: 'planned', parts: ['html'] }] }));
  await ctx.settle(3);
  const rows = [...host.querySelectorAll('.proto-rows .plan-check-row')].map((r) => r.textContent);
  assert.equal(rows.length, 3, rows.join(' | '));
  assert.match(rows[0], /Lead/);
  assert.match(rows[1], /Template editor/);
  assert.match(rows[2], /Email preferences/);
  assert.equal(host.querySelectorAll('.qpanel button').length, 0, 'nothing to answer while Design builds');
  ctx.dispatch({ type: 'question', runId: 'run-pb', id: 'proto-2', kind: 'prototype', prototype: { moment: 'built',
    offer: { primary: 'confirm' }, screens: card.prototype.screens, costUsd: 1, designId: 'd_1', findings: [] } });
  await ctx.settle(6);
  assert.ok(host.querySelector('.qpanel .proto-open'), 'the built ask replaces the working moment');
});

// Small runs C3 (D11, D12): a stop is answered on every surface with the flag on; with it off the run side panel and
// the run page show only its findings.
const C3_GATE_STOP = { id: 'gate-w9-3', kind: 'gate', wireId: 'w9', nodeId: 'n_review', deliveryNo: 3,
  issues: [{ severity: 'major', title: 'Token leaks', detail: 'in logs' }],
  stop: { reason: 'objection', run: 8, pick: 'another', head: 'Run 8 · Security objects', text: 'Security: Token leaks. Still open after 3 fix cycles.',
    node: 'n_review', findingsLine: '1 finding open', options: [
      { value: 'another', label: 'Run another cycle', sub: 'One more fix cycle for Security', go: 'Run another cycle', short: 'another cycle', payload: { decision: 'another' } },
      { value: 'continue', label: 'Accept as is', sub: 'Carries on', go: 'Accept as is', short: 'accepted as is', payload: { decision: 'continue' } }] } };
const C3_PLAN_STOP = { id: 'plan-n_refine-2', kind: 'plan', nodeId: 'n_refine', plan: { round: 2, file: 'p.md', check: { ok: false, passed: 3, total: 5, items: [{ label: 'Has tests', pass: false }] } },
  stop: { ...C3_GATE_STOP.stop, reason: 'check', pick: 'revise', head: 'Run 4 · the plan check did not pass', text: 'The plan passes 3 of 5 checks.', options: [
    { value: 'revise', label: 'Re-plan', sub: 'The Planner fixes it', go: 'Re-plan', short: 're-plan', payload: { decision: 'revise', feedback: 'fix', source: 'check' } },
    { value: 'approve', label: 'Approve as is', sub: 'Builds it', go: 'Approve as is', short: 'approved as is', payload: { decision: 'approve' } }] } };

test('C3, flag off: stop in the panel: no question, no buttons, no bar answer, exactly one findings list', async () => {
  for (const pq of [C3_GATE_STOP, C3_PLAN_STOP]) {
    const { screen, bar } = await openPanelRun(pq);
    assert.equal(screen.dataset.presentation, 'panel');
    const q = screen.querySelector('.qpanel');
    assert.equal(visiblePrimaries(q).length, 0, pq.kind);
    assert.equal(q.querySelectorAll('button, .qopt').length, 0);
    assert.equal(q.textContent.includes(pq.stop.text), false);
    assert.equal(barAnswer(bar), null, 'no bar answer');
    assert.equal(q.querySelectorAll('.issues, .plan-checks').length, 1);
  }
});

test('C3, flag off: the run page draws a stop as the panel does: findings only, no question, no buttons', async () => {
  for (const pq of [C3_GATE_STOP, C3_PLAN_STOP]) {
    const { screen, bar } = await openPanelRun(pq, 'running/run-rr');
    assert.notEqual(screen.dataset.presentation, 'panel');
    const q = screen.querySelector('.qpanel');
    assert.equal(q.querySelectorAll('button, .qopt').length, 0, pq.kind);
    assert.equal(q.textContent.includes(pq.stop.text), false);
    assert.equal(q.textContent.includes(pq.stop.head), false, 'the run is not repeated');
    assert.equal(barAnswer(bar), null, 'no bar answer');
    assert.equal(q.querySelectorAll('.issues, .plan-checks').length, 1);
  }
});

/** Stop cards post through /api/answer (stepPost → postAnswer with no plan): record them, answer with `reply()`. */
const stopAnswers = (posts, next = () => null, reply = () => res(200, { ok: true })) => (url, opts) => {
  if (url === '/api/answer') { posts.push(JSON.parse(opts.body)); return reply(); }
  return next(url, opts);
};
/** Open run-rr on `route` with the flag on; `slice` answers the slice info. */
async function openStopRun(pq, route, { slice = { featureId: 'feat-1', index: 4, stop: { held: false } }, reply } = {}) {
  const { applyFlags } = await import('../ui/public/flags.mjs');
  const posts = [];
  const info = { current: slice };
  const sliceGet = (url) => (url === `/api/shape/pipelines/${PRR}/slice` ? res(200, info.current) : null);
  const ctx = await bootApp({ fetchHandler: stopAnswers(posts, sliceGet, reply) });
  applyFlags({ shaperSmallRuns: true }, ctx.window.document);
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({ type: 'hello', runs: [reqRun(pq)] });
  ctx.go(route);
  await ctx.settle(8);
  const doc = ctx.window.document;
  const screen = route.startsWith('chat/') ? doc.querySelector('[data-chat-panel] .crp-host > .rd') : doc.querySelector('#run-detail');
  const off = () => applyFlags({ shaperSmallRuns: false }, doc);
  return { ctx, doc, screen, bar: screen.querySelector('.rd-actions'), q: () => screen.querySelector('.qpanel'), posts, info, off };
}

// The plan-check stop is drawn from the shared description: one anatomy, no tiles.
test('flag on: the run page and the run side panel draw the plan-check stop\'s four parts; main posts the revise payload, the other posts approve', async () => {
  const pq = { ...C3_PLAN_STOP, stop: { ...C3_PLAN_STOP.stop, run: 4, node: 'n_refine' } };
  const payloadOf = (value) => pq.stop.options.find((o) => o.value === value).payload;
  for (const route of ['running/run-rr', 'chat/new/run/run-rr']) {
    for (const [button, value] of [['.stopa-main', 'revise'], ['.stopa-other', 'approve']]) {
      const { ctx, q, bar, posts, off } = await openStopRun(pq, route);
      const label = `${route} ${button}`;
      try {
        assert.equal(q().querySelectorAll('.qopt').length, 0, label);
        assert.equal(q().querySelector('.ask-mcard-title').textContent, 'Your turn: run 4\'s plan failed 2 of 5 checks', label);
        assert.equal(q().textContent.includes(pq.stop.text), false, `${label}: the title already says it`);
        assert.equal(q().querySelectorAll('.stopa-main').length, 1, label);
        assert.equal(q().querySelectorAll('.stopa-other').length, 1, label);
        assert.equal(q().querySelector('.stopa-then').textContent, 'Then: the Planner rewrites the plan, then the run builds.', label);
        assert.deepEqual(visiblePrimaries(q()).map((b) => b.textContent), ['Re-plan run 4 for the 2 failed checks'], label);
        assert.equal(q().querySelector('.stopa-other').textContent, 'Build run 4\'s plan as it is', label);
        assert.ok(q().querySelector('.ask-mcard-head[data-stop]'), `${label}: the one-column marker`);
        assert.equal(q().querySelectorAll('a.rd-fact-link, .stop-home').length, 0, label);
        assert.equal(barAnswer(bar), null, `${label}: the card's primary is the one primary`);
        click(ctx, q().querySelector(button));
        await ctx.settle(4);
        assert.deepEqual(posts, [{ runId: 'run-rr', id: pq.id, payload: payloadOf(value) }], label);
      } finally { off(); }
    }
  }
});

/** C3_GATE_STOP as the one anatomy draws it: the shared description's title, main (the pick) and other. */
const C3_GATE_WORDS = { title: 'Your turn: Security objects in run 8', main: 'Run one more fix cycle for Security',
  other: 'Accept run 8 with 1 finding open' };
/** The action buttons of a described stop, in the order drawn: the other, then the main. */
const stopButtons = (root) => [...root.querySelectorAll('.stopa-actions button')].map((b) => b.textContent);

test('flag on: the run page and the run side panel draw the stop\'s card: every option, one primary naming the pick, which posts it', async () => {
  for (const route of ['running/run-rr', 'chat/new/run/run-rr']) {
    for (const pq of [C3_GATE_STOP]) {
      const { ctx, q, bar, posts, off } = await openStopRun(pq, route);
      const label = `${route} ${pq.id}`;
      assert.equal(q().querySelectorAll('.stopa-main').length, 1, label);
      assert.equal(q().querySelectorAll('.stopa-other').length, 1, label);
      assert.deepEqual(stopButtons(q()), [C3_GATE_WORDS.other, C3_GATE_WORDS.main], label);
      assert.equal(stopButtons(q()).length, pq.stop.options.length, `${label}: every option has its button`);
      const pick = pq.stop.options.find((o) => o.value === pq.stop.pick);
      const prim = visiblePrimaries(q());
      assert.equal(prim.length, 1, label);
      assert.equal(prim[0].textContent, C3_GATE_WORDS.main, label);
      assert.ok(prim[0].classList.contains('stopa-main'), label);
      assert.ok(q().textContent.includes(C3_GATE_WORDS.title), label);
      assert.ok(q().querySelector('.ask-mcard-head[data-stop]'), `${label}: the one-column marker`);
      assert.equal(q().querySelectorAll('a.rd-fact-link, .stop-home').length, 0, label);
      assert.equal(barAnswer(bar), null, `${label}: the card's primary is the one primary`);
      click(ctx, prim[0]);
      await ctx.settle(4);
      assert.deepEqual(posts, [{ runId: 'run-rr', id: pq.id, payload: pick.payload }], label);
      off();
    }
  }
});

test('flag on: the Verifier\'s stop on the run page is interactive', async () => {
  const pq = { ...C3_GATE_STOP, id: 'verify-9' };
  const { q, off } = await openStopRun(pq, 'running/run-rr', { slice: { verifier: true, featureId: 'feat-1', threadId: null } });
  assert.ok(q().textContent.includes(C3_GATE_WORDS.title));
  assert.equal(q().querySelectorAll('.stopa-main').length, 1);
  assert.equal(q().querySelectorAll('.stopa-other').length, 1);
  assert.equal(visiblePrimaries(q()).length, 1);
  assert.equal(q().querySelector('a.rd-fact-link'), null);
  off();
});

test('flag on: a held answer repaints the run page live to the one answered row', async () => {
  const { ctx, q, info, off } = await openStopRun(C3_GATE_STOP, 'running/run-rr',
    { slice: { featureId: 'feat-1', index: 8, stop: { reason: 'objection', held: false } }, reply: () => res(200, { ok: true, held: true }) });
  click(ctx, visiblePrimaries(q())[0]);
  await ctx.settle(4);
  info.current = { featureId: 'feat-1', index: 8, stop: { reason: 'objection', held: true, value: 'another', after: 7 } };
  ctx.dispatch({ type: 'shape-feature', id: 'feat-1' });
  await ctx.settle(6);
  const panel = ctx.window.document.querySelector('#run-detail .qpanel');
  assert.equal(panel.querySelectorAll('.chat-rc-log-row').length, 1);
  assert.equal(panel.querySelector('.chat-rc-log-text').textContent, 'Started another review cycle');
  assert.equal(panel.dataset.held, '', 's8: the run page draws the receipt alone');
  assert.equal(panel.querySelectorAll('.qpanel-head').length, 0);
  assert.equal(panel.querySelectorAll('button, .qopt').length, 0);
  off();
});

test('slice 3, flag on: a held answer refused at delivery reopens the stop on the run page with "Not sent: …"', async () => {
  const slice = (stop) => ({ featureId: 'feat-1', index: 8, stop: { reason: 'objection', ...stop } });
  const { ctx, q, info, off } = await openStopRun(C3_GATE_STOP, 'running/run-rr',
    { slice: slice({ held: false }), reply: () => res(200, { ok: true, held: true }) });
  click(ctx, visiblePrimaries(q())[0]);
  await ctx.settle(4);
  const frame = async (stop) => { info.current = slice(stop); ctx.dispatch({ type: 'shape-feature', id: 'feat-1' }); await ctx.settle(6); };
  await frame({ held: true, value: 'another', after: 7 });
  assert.equal(q().querySelectorAll('.stopa-main, .stopa-other, .qopt').length, 0, 'held');
  await frame({ held: false, refused: 'runs 2 and 3 clash in src/a.mjs' });
  assert.equal(q().dataset.held, undefined, 's8: a reopened stop is framed again');
  assert.equal(q().querySelectorAll('.stopa-main').length, 1, 'the stop is open again');
  assert.equal(stopButtons(q()).length, C3_GATE_STOP.stop.options.length, 'the stop is open again: every option');
  assert.deepEqual([...q().querySelectorAll('.plan-err:not([hidden])')].map((e) => e.textContent), ['Not sent: runs 2 and 3 clash in src/a.mjs']);
  off();
});

test('flag on: a delivered answer (question-resolved) clears the stop on the run page and on the feature card', async () => {
  const { ctx, doc, off } = await openStopRun(C3_GATE_STOP, 'running/run-rr');
  const built = chatCardBuilder('progress')(
    { kind: 'card', id: 'c-stop', state: 'tracked', card: { type: 'progress', pipelineId: PRR, runId: 'run-rr', projectKey: 'p', title: 'Stop' } },
    { doc, win: ctx.window, fetch: (...a) => ctx.window.fetch(...a), openRunPanel() {}, openArtifact() {}, announce() {} });
  doc.body.appendChild(built.el);
  await ctx.settle(6);
  assert.equal(built.el.querySelectorAll('.qpanel .stopa-main').length, 1, 'the feature card draws the same stop');
  assert.deepEqual(stopButtons(built.el.querySelector('.qpanel')), [C3_GATE_WORDS.other, C3_GATE_WORDS.main], 'with both options');
  assert.equal(doc.querySelectorAll('#run-detail .qpanel .stopa-main').length, 1);
  assert.equal(doc.querySelectorAll('#run-detail .qpanel .stopa-actions button').length, 2);
  ctx.dispatch({ type: 'question-resolved', runId: 'run-rr', id: C3_GATE_STOP.id });
  await ctx.settle(6);
  assert.equal(doc.querySelectorAll('#run-detail .qpanel .stopa-main, #run-detail .qpanel .stopa-actions button').length, 0, 'the run page');
  assert.equal(built.el.querySelectorAll('.qpanel .stopa-main, .qpanel .stopa-actions button').length, 0, 'the feature card');
  built.dispose();
  off();
});

test('flag on: a stop already answered elsewhere: the run page card says so and keeps its options', async () => {
  const { ctx, q, off } = await openStopRun(C3_GATE_STOP, 'running/run-rr',
    { reply: () => res(409, { error: 'this stop is already answered', code: 'STOP_ANSWERED' }) });
  click(ctx, visiblePrimaries(q())[0]);
  await ctx.settle(6);
  assert.deepEqual([...q().querySelectorAll('.plan-err:not([hidden])')].map((e) => e.textContent), ['Not sent: this stop is already answered']);
  assert.deepEqual(stopButtons(q()), [C3_GATE_WORDS.other, C3_GATE_WORDS.main], 'the options are drawn again');
  assert.equal(q().querySelectorAll('.stopa-main').length, 1);
  off();
});

// ---- run 10 (D6): a stopped run's page and panel name the stop and link to it, with no answer controls ---------------
const STOPPED_SLICE = (over = {}) => ({ featureId: 'feat-1', threadId: 'ask_1', index: 4, total: 5, sliceTitle: 'Part four', state: 'stopped',
  owns: [], startsFrom: { kind: 'feature', branch: 'main', text: 'the feature branch: nothing is finished yet' }, ...over });
const ANSWER_CONTROLS = '.stopa-actions, .stopa-main, .stopa-other, .qopt, [data-qpanel-submit]';
function assertStopHome(screen, { href, link }, where) {
  const lines = screen.querySelectorAll('.stop-home');
  assert.equal(lines.length, 1, `${where}: one stop line`);
  assert.ok(lines[0].textContent.includes('Your turn: run 4 stopped'), `${where}: ${lines[0].textContent}`);
  const links = lines[0].querySelectorAll('a.rd-fact-link');
  assert.equal(links.length, 1, where);
  assert.equal(links[0].getAttribute('href'), href, where);
  assert.equal(links[0].textContent, link, where);
  assert.equal(lines[0].querySelectorAll('button, input, textarea, select').length, 0, `${where}: no control in the line`);
  assert.equal(screen.querySelectorAll(ANSWER_CONTROLS).length, 0, `${where}: no answer controls`);
  const facts = screen.querySelector('.run-facts');
  assert.ok(facts, `${where}: the run's facts`);
  assert.ok(lines[0].compareDocumentPosition(facts) & 4, `${where}: the stop line comes before the facts`);
}
const IN_CHAT = { href: '#chat/ask_1', link: 'Answer it on the feature\'s card in Chat' };
const ON_PAGE = { href: '#feature/feat-1', link: 'Answer it on the feature page' };

/** A stopped (or failed) live run on `route`, its `/slice` answer `slice`. */
async function openStoppedRun(route, slice, { flag = true, status = 'stopped' } = {}) {
  const { applyFlags } = await import('../ui/public/flags.mjs');
  const sliceGet = (url) => (url === `/api/shape/pipelines/${PRR}/slice` ? res(200, slice) : null);
  const ctx = await bootApp({ fetchHandler: recordAnswers('run-rr', [], sliceGet) });
  applyFlags({ shaperSmallRuns: flag }, ctx.window.document);
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({ type: 'hello', runs: [rrRun({ status, pendingQuestion: null })] });
  ctx.go(route);
  await ctx.settle(10);
  const doc = ctx.window.document;
  const screen = route.startsWith('chat/') ? doc.querySelector('[data-chat-panel] .crp-host > .rd') : doc.querySelector('#run-detail');
  return { ctx, doc, screen, off: () => applyFlags({ shaperSmallRuns: false }, doc) };
}

test('run 10 (R-qa-10): flag on, a stopped or failed run\'s page and panel show its stop title and one link, with no answer controls', async () => {
  for (const [state, status, thread, want] of [['stopped', 'stopped', 'ask_1', IN_CHAT], ['error', 'error', null, ON_PAGE],
    ['failed', 'error', 'ask_1', IN_CHAT]]) {
    for (const route of ['running/run-rr', 'chat/new/run/run-rr']) {
      PRR = app.uid('p-stop-');
      const { screen, off } = await openStoppedRun(route, STOPPED_SLICE({ state, threadId: thread }), { status });
      try { assertStopHome(screen, want, `${route} ${state}`); } finally { off(); }
    }
  }
});

test('run 10: no stop line for a run that is not stopped, with the flag off, or for a run that asks', async () => {
  for (const [name, slice, opts] of [['paused', STOPPED_SLICE({ state: 'paused' }), { status: 'paused' }],
    ['running', STOPPED_SLICE({ state: 'running' }), { status: 'running' }], ['flag off', STOPPED_SLICE(), { flag: false }]]) {
    PRR = app.uid('p-stop-');
    const { screen, off } = await openStoppedRun('running/run-rr', slice, opts);
    try { assert.equal(screen.querySelectorAll('.stop-home').length, 0, name); } finally { off(); }
  }
  PRR = app.uid('p-stop-');
  const { screen, q, off } = await openStopRun(C3_GATE_STOP, 'running/run-rr',
    { slice: STOPPED_SLICE({ state: 'questions', index: 8, stop: { reason: 'objection', held: false } }) });
  try {
    assert.equal(screen.querySelectorAll('.stop-home').length, 0, 'a question stop is answered here');
    assert.equal(q().querySelectorAll('.stopa-main').length, 1);
  } finally { off(); }
});

test('run 10 (R-qa-10): flag on, a saved stopped run\'s page shows the same line and no answer controls; flag off none', async () => {
  const { applyFlags } = await import('../ui/public/flags.mjs');
  for (const [flag, status] of [[true, 'stopped'], [true, 'error'], [false, 'stopped']]) {
    const ctx = await detailOn(app).detail({
      rows: [{ ...ROW, status }], detail: { ...DETAIL, state: { ...DETAIL.state, status } },
      arms: (url) => (url.endsWith(`/api/shape/pipelines/${ROW.id}/slice`) ? res(200, STOPPED_SLICE({ state: status })) : null),
    });
    const doc = ctx.window.document;
    applyFlags({ shaperSmallRuns: flag }, doc);
    try {
      // The app keeps a pipeline's /slice answer across resets, and every saved page here has the one id.
      ctx.wsBox.ws.dispatch('message', { data: JSON.stringify({ type: 'schedules-changed' }) });
      await app.settle(4);
      await openDetail(ctx, 'details/overview');
      await app.settle(10);
      const screen = doc.querySelector('#hist-detail');
      if (flag) assertStopHome(screen, IN_CHAT, `saved ${status}`);
      else assert.equal(screen.querySelectorAll('.stop-home').length, 0, 'flag off');
    } finally { applyFlags({ shaperSmallRuns: false }, doc); }
  }
});

test('C3: a plan-kind stop is drawn by the gate card on the feature card: one primary naming the pick', async () => {
  const ctx = await bootApp({ fetchHandler: recordAnswers('run-rr', []) });
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({ type: 'hello', runs: [reqRun(C3_PLAN_STOP)] });
  await ctx.settle();
  const doc = ctx.window.document;
  const built = chatCardBuilder('progress')(
    { kind: 'card', id: 'c-stop', state: 'tracked', card: { type: 'progress', pipelineId: PRR, runId: 'run-rr', projectKey: 'p', title: 'Stop' } },
    { doc, win: ctx.window, fetch: (...a) => ctx.window.fetch(...a), openRunPanel() {}, openArtifact() {}, announce() {} });
  doc.body.appendChild(built.el);
  await ctx.settle();
  const q = built.el.querySelector('.qpanel');
  assert.equal(q.querySelector('.ask-mcard-title').textContent, 'Run 4 · the plan check did not pass');
  const prim = visiblePrimaries(q);
  assert.equal(prim.length, 1);
  assert.equal(prim[0].textContent, 'Re-plan');
  assert.equal(q.querySelectorAll('.qopt').length, 2);
  assert.equal(barAnswer(built.el), null, 'the card foot draws no Answer beside the stop\'s own primary');
  built.dispose();
});

test('C3: a shape-feature frame keeps an open stop\'s pick and focus; only a held answer repaints it', async () => {
  const info = { featureId: 'feat-1', index: 8, stop: { reason: 'objection', held: false } };   // a slice's answer always has its index
  let gets = 0;
  const slice = (url) => (url === `/api/shape/pipelines/${PRR}/slice` ? (gets++, res(200, { ...info })) : null);
  const ctx = await bootApp({ fetchHandler: recordAnswers('run-rr', [], slice) });
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({ type: 'hello', runs: [reqRun(C3_GATE_STOP)] });
  await ctx.settle();
  const doc = ctx.window.document;
  const built = chatCardBuilder('progress')(
    { kind: 'card', id: 'c-stop', state: 'tracked', card: { type: 'progress', pipelineId: PRR, runId: 'run-rr', projectKey: 'p', title: 'Stop' } },
    { doc, win: ctx.window, fetch: (...a) => ctx.window.fetch(...a), openRunPanel() {}, openArtifact() {}, announce() {} });
  doc.body.appendChild(built.el);
  await ctx.settle(6);
  const q = () => built.el.querySelector('.qpanel');
  const tile = (v) => [...q().querySelectorAll('.qopt')].find((t) => t.dataset.value === v);
  const primary = () => visiblePrimaries(q())[0];
  click(ctx, tile('continue'));
  tile('continue').focus();
  assert.equal(primary().textContent, 'Accept as is');
  const before = gets;
  ctx.dispatch({ type: 'shape-feature', id: 'feat-1' });
  await ctx.settle(6);
  assert.ok(gets > before, 'the slice was re-read');
  assert.ok(tile('continue').classList.contains('sel'), 'the person\'s pick stays');
  assert.equal(primary().textContent, 'Accept as is');
  assert.equal(doc.activeElement, tile('continue'), 'focus stays on the picked tile');
  // An unchanged held state never rebuilds; a change of held state repaints with the pick carried.
  assert.equal(barAnswer(built.el), null, 'open stop: no Answer in the card foot');
  const kept = tile('continue');
  ctx.dispatch({ type: 'shape-feature', id: 'other' });
  await ctx.settle(6);
  assert.equal(tile('continue'), kept, 'another feature\'s frame leaves the panel alone');
  info.stop = { reason: 'objection', held: true, value: 'continue', after: 7 };
  ctx.dispatch({ type: 'shape-feature', id: 'feat-1' });
  await ctx.settle(6);
  assert.equal(q().querySelectorAll('.qopt').length, 0, 'the held answer draws its answered line');
  assert.equal(q().querySelector('.chat-rc-log-run').textContent, 'Run 8');
  assert.equal(q().querySelector('.chat-rc-log-text').textContent, 'Accepted the review as it is');
  assert.equal(q().dataset.held, undefined, 's8: the Chat card keeps its card');
  assert.equal(q().querySelectorAll('.step-head, .chat-rc-receipt').length, 0, 'one answered row: no head, no box');
  assert.equal(barAnswer(built.el), null, 'held stop: no Answer in the card foot');
});

// ---- R-ux-4: a stop's findings list shows on every surface where the stop can be answered ----------------------------
const R3_ISSUES = [
  { severity: 'major', title: 'A chart link opens for a visitor who is not a member', detail: 'GET /c/:id skips the member check' },
  { severity: 'major', title: 'The export drops empty charts', detail: 'an empty chart has no rows to write' },
  { severity: 'major', title: 'Token leaks into the logs', detail: 'the request line is logged whole' },
];
const R3_GATE_STOP = { ...C3_GATE_STOP, id: 'gate-r3-1', issues: R3_ISSUES, stop: gateStop({ run: 8, issues: R3_ISSUES, fixCycles: 3, nodeId: 'n_review' }) };
const R3_CHECK = { ok: false, passed: 1, total: 4, items: [{ label: 'Has tests', pass: false }, { label: 'Names the files', pass: false },
  { label: 'States the goal', pass: false }, { label: 'Lists open questions', pass: true }] };
const R3_PLAN_STOP = { ...C3_PLAN_STOP, id: 'plan-r3-1', plan: { round: 2, file: 'p.md', check: R3_CHECK }, stop: planStop({ run: 4, check: R3_CHECK }) };
const featureCard = (ctx, doc) => {
  const built = chatCardBuilder('progress')(
    { kind: 'card', id: 'c-r3', state: 'tracked', card: { type: 'progress', pipelineId: 'p-rr', runId: 'run-rr', projectKey: 'p', title: 'Stop' } },
    { doc, win: ctx.window, fetch: (...a) => ctx.window.fetch(...a), openRunPanel() {}, openArtifact() {}, announce() {} });
  doc.body.appendChild(built.el);
  return built;
};
/** The one findings list of the stop under `root`: its row titles, and one primary beside it. */
function threeFindings(root, pq, where) {
  const q = root.querySelector('.qpanel');
  assert.ok(q, `${where}: the stop's card`);
  const gate = pq.kind === 'gate';
  const rows = [...root.querySelectorAll(gate ? '.qpanel .issues > li.issue' : '.qpanel .plan-checks .plan-check-row')];
  assert.equal(rows.length, 3, `${where}: 3 findings`);
  assert.deepEqual(rows.map((r) => r.querySelector(gate ? '.issue-title' : '.plan-check-label').textContent),
    gate ? R3_ISSUES.map((i) => i.title) : ['Has tests', 'Names the files', 'States the goal'], where);
  assert.equal(root.querySelectorAll('.qpanel .issues, .qpanel .plan-checks').length, 1, `${where}: one findings list`);
  assert.equal(visiblePrimaries(q).length, 1, `${where}: one primary`);
}

test('R-ux-4: a stop with 3 findings lists all 3 on the run page, the Chat run panel and the Chat feature card (flag on)', async () => {
  for (const route of ['running/run-rr', 'chat/new/run/run-rr']) {
    for (const pq of [R3_GATE_STOP, R3_PLAN_STOP]) {
      const { ctx, doc, screen, off } = await openStopRun(pq, route);
      let built = null;
      try {
        threeFindings(screen, pq, `${route} ${pq.id}`);
        built = featureCard(ctx, doc);
        await ctx.settle(6);
        threeFindings(built.el, pq, `the feature card beside ${route} ${pq.id}`);
      } finally { built?.dispose(); off(); }
    }
  }
});

test('R-ux-4, flag off: the feature card\'s stop draws no findings list', async () => {
  const ctx = await bootApp({ fetchHandler: recordAnswers('run-rr', []) });
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({ type: 'hello', runs: [reqRun(R3_GATE_STOP)] });
  await ctx.settle();
  const built = featureCard(ctx, ctx.window.document);
  await ctx.settle(6);
  const q = built.el.querySelector('.qpanel');
  assert.equal(q.querySelectorAll('.qopt').length, 2, 'the stop is drawn');
  assert.equal(q.querySelectorAll('.issues, .plan-checks').length, 0);
  assert.equal(visiblePrimaries(q).length, 1);
  built.dispose();
});

// ── Slice 7 (D11, D12, R-arch-4): a feature with no chat points to its feature page ─────────────────────────────
test('s7: homeForRun reads the slice route; featureId only for a run with `owns` (a marked feature, flag on)', async () => {
  const infos = {
    plain: { featureId: 'feat_1', threadId: null },
    marked: { featureId: 'feat_1', threadId: null, owns: [] },
    chatted: { featureId: 'feat_1', threadId: 't-1', owns: [] },
    // s19: a Verifier run is no slice, so its answer carries `verifier`, never `owns`.
    verifier: { verifier: true, featureId: 'feat_1', threadId: null },
    verifierChatted: { verifier: true, featureId: 'feat_1', threadId: 't-2' },
    verifierOff: { verifier: false, featureId: 'feat_1', threadId: null },
  };
  const ctx = await bootApp({ fetchHandler: (url) => {
    const m = /^\/api\/shape\/pipelines\/([^/]+)\/slice$/.exec(url);
    return m && infos[m[1]] ? res(200, infos[m[1]]) : null;
  } });
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({ type: 'hello', runs: [] });
  await ctx.settle();
  const seam = ctx.window.__shapeFeature;
  assert.equal(typeof seam.homeForRun, 'function', 'the app-side builder sits beside threadForRun');
  assert.deepEqual(await seam.homeForRun({ pipelineId: 'plain' }), { threadId: null, featureId: null });
  assert.deepEqual(await seam.homeForRun({ pipelineId: 'marked' }), { threadId: null, featureId: 'feat_1' });
  const before = ctx.calls.filter((c) => c.url === '/api/shape/pipelines/chatted/slice').length;
  assert.equal((await seam.homeForRun({ pipelineId: 'chatted' })).threadId, 't-1');
  assert.equal(ctx.calls.filter((c) => c.url === '/api/shape/pipelines/chatted/slice').length, before + 1, 'one GET');
  assert.deepEqual(await seam.homeForRun({ pipelineId: 'verifier' }), { threadId: null, featureId: 'feat_1' }, 's19 R-arch-4: a Verifier\'s run names its feature');
  assert.equal((await seam.homeForRun({ pipelineId: 'verifierChatted' })).threadId, 't-2', 's19: its chat is still the first home');
  assert.deepEqual(await seam.homeForRun({ pipelineId: 'verifierOff' }), { threadId: null, featureId: null }, 's19: only verifier === true counts');
});

test('s7 R-arch-4: the run panel\'s Prototype stop of a chat-less feature run links to its feature page', async () => {
  let n = 0;
  const open = async (info) => {
    const pid = `p-rr${n += 1}`;                    // the shared app remembers a run's home: each case asks for its own
    const ctx = await bootApp({ fetchHandler: (url) => (url === `/api/shape/pipelines/${pid}/slice` ? res(info ? 200 : 404, info || {}) : null) });
    ctx.wsBox.ws.dispatch('open', {});
    ctx.dispatch({ type: 'hello', runs: [{ ...reqRun({ id: 'proto-1', kind: 'prototype', prototype: { moment: 'offered',
      offer: { primary: 'build', menu: 'skip', review: false }, requirements: [{ id: 'R-ux-1', text: 'The editor shows a preview' }] } }), pipelineId: pid }] });
    ctx.go('chat/new/run/run-rr');
    await ctx.settle(14);
    const screen = ctx.window.document.querySelector('[data-chat-panel] .crp-host > .rd');
    assert.ok(screen.querySelector('.qpanel .proto-body'), 'the step is drawn');
    return [...screen.querySelectorAll('.qpanel a.link')].map((a) => a.getAttribute('href'));
  };
  assert.deepEqual(await open({ featureId: 'feat_1', threadId: null, owns: [] }), ['#feature/feat_1']);
  assert.deepEqual(await open({ featureId: 'feat_1', threadId: 't-1', owns: [] }), [], 'a feature with a chat answers on its card there');
  assert.deepEqual(await open(null), [], 'no known home: no link');
});

// ---- Slice 17 (R-po-6): app.js hands the Create PR dialog its follow-ups, and the ship's toast names an unlisted one ----

const FOLLOW_UP_FEATURE = (extra = {}) => {
  const f = SHIP_FEATURE();
  return { ...f, ship: { ...f.ship, smallRuns: { confirmed: [], owned: [], waiting: [], blocked: false, reason: null, met: { met: 3, total: 3 },
    care: { choice: 'Balanced', outcome: null, line: 'Effort: Balanced' }, base: 'dev',
    order: [1, 2, 3].map((index) => ({ index, pipelineId: `p${index}`, title: `S${index}`, pr: null, onto: null })), ...extra } } };
};
/** Dismisses every toast by its own button, which clears its timer too. */
const dismissToasts = (doc) => doc.querySelectorAll('#toasts > .toast .toast-x').forEach((b) => b.click());
/** The feature page's Create PR dialog, open over `feature`. */
async function openFollowUpDialog(feature, postHandler = null) {
  const server = featureServer(); server.groups = doneGroup(); server.features.set('feat_1', feature);
  if (postHandler) server.postHandler = postHandler;
  const { ctx, page } = await openFeaturePage({ server });
  const doc = ctx.window.document;
  dismissToasts(doc);
  // The flag is on while the dialog opens (One is offered, as in the app); the page itself was painted without it.
  const had = doc.documentElement.dataset.flags;
  doc.documentElement.dataset.flags = 'shaperSmallRuns';
  try {
    page.querySelector('.gpage-card .rd-pr-slot button').click();
    await ctx.settle(4);
  } finally {
    if (had === undefined) delete doc.documentElement.dataset.flags; else doc.documentElement.dataset.flags = had;
  }
  const modal = doc.getElementById('shipit-modal');
  assert.equal(modal.classList.contains('hidden'), false, 'the fixture: the dialog is open');
  assert.equal(modal.querySelector('.shipit-prs input[value="one"]').disabled, false, 'the fixture: One is offered');
  return { ctx, doc, modal, server };
}
const followUpRow = (modal) => {
  const zone = modal.querySelector('.shipit-follow-ups');
  return zone ? [...zone.children].map((c) => c.textContent) : null;
};

test('s17 D12: the feature\'s Create PR dialog shows its Follow-ups row, and says where Stacked cannot list them', async () => {
  const { ctx, modal } = await openFollowUpDialog(FOLLOW_UP_FEATURE({ followUps: ['Translate the emails'], followUpsStackedOff: true }));
  change(ctx, modal.querySelector('.shipit-prs input[value="one"]'));
  assert.deepEqual(followUpRow(modal), ['Follow-ups', '1 follow-up is listed in the pull request']);
  change(ctx, modal.querySelector('.shipit-prs input[value="stacked"]'));
  assert.deepEqual(followUpRow(modal), ['Follow-ups', '1 follow-up cannot be listed in stacked pull requests here; choose One to list it']);
  modal.querySelector('.shipit-cancel').click(); await ctx.settle(2);
  assert.equal(modal.querySelector('.shipit-follow-ups'), null, 'closing removes the row');
});

test('s17 D12: a feature with no follow-up opens a dialog without the row', async () => {
  const { ctx, modal } = await openFollowUpDialog(FOLLOW_UP_FEATURE());
  assert.equal(followUpRow(modal), null);
  modal.querySelector('.shipit-cancel').click(); await ctx.settle(2);
});

test('s17 D23: a ship that could not list a follow-up ends in a warning toast naming it', async () => {
  const warning = 'slice 3: follow-ups not listed in its pull request: <img src=x onerror=alert(1)>';
  const { ctx, doc, modal } = await openFollowUpDialog(FOLLOW_UP_FEATURE({ followUps: ['<img src=x onerror=alert(1)>'] }),
    () => res(200, { ok: true, mode: 'stacked', warnings: [warning] }));
  modal.querySelector('.shipit-ok').click();
  await ctx.settle(6);
  const toast = doc.querySelector('#toasts > .toast.warn');
  assert.ok(toast, 'a warning toast');
  assert.equal(toast.querySelector('.tt').textContent, 'PR created');
  assert.equal(toast.querySelector('.td').textContent, warning, 'literal text');
  assert.equal(toast.querySelector('img'), null);
  assert.equal(doc.querySelector('#toasts > .toast.ok'), null, 'one toast');
  dismissToasts(doc);
});

test('s17 R-qa-12: a ship with no follow-up warning keeps the "PR created" toast', async () => {
  const { ctx, doc, modal } = await openFollowUpDialog(FOLLOW_UP_FEATURE(),
    () => res(200, { ok: true, mode: 'stacked', warnings: ['slice 2: links not refreshed'] }));
  modal.querySelector('.shipit-ok').click();
  await ctx.settle(6);
  const toasts = [...doc.querySelectorAll('#toasts > .toast')];
  assert.deepEqual(toasts.map((t) => [t.classList.contains('ok'), t.querySelector('.tt').textContent, t.querySelector('.td')]), [[true, 'PR created', null]]);
  dismissToasts(doc);
});

// ---- Edits on the first step's Story: the re-emitted frame repaints the card, and the focus and the new head follow ---

const SL = GUIDE_CHECK_LABELS.technical;
const storyPart = (id, text, by = 'refiner') => ({ id, label: SL[id], text, by });
const openPart = (id) => ({ id, label: SL[id], by: 'person' });
const STORY_V1 = { revision: 1, register: 'technical',
  parts: [storyPart('who', 'Team leads.'), storyPart('trigger', 'Every Monday'), storyPart('limits', 'Their own runs')], removed: [] };
const careAsk = (story) => ({ id: 'care-1', kind: 'care', care: { pick: { position: 'thorough', reason: 'r' }, story } });
/** The frame the engine re-emits after an edit: the same ask, versioned by the story's revision. */
const repaintFrame = (story) => ({ type: 'question', runId: 'run-rr', ...careAsk(story), version: story.revision, storyEdit: true });

/** run-rr waiting at its first step with `story`, on the chat card or the run page. Each write is recorded in `posts`;
 *  its answer stays back until `answer(body)`. */
async function openStoryStep(story, surface) {
  const { applyFlags } = await import('../ui/public/flags.mjs');
  const posts = [];
  const gates = [];
  const url = `/api/shape/pipelines/${PRR}/story`;
  const ctx = await bootApp({ fetchHandler: recordAnswers('run-rr', [], (u, opts) => {
    if (u !== url) return null;
    posts.push(JSON.parse(opts.body));
    return new Promise((resolve) => gates.push(resolve));
  }) });
  const doc = ctx.window.document;
  applyFlags({ shaperSmallRuns: true }, doc);
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({ type: 'hello', runs: [reqRun(careAsk(story))] });
  let built = null;
  if (surface === 'chat') {
    await ctx.settle();
    built = chatCardBuilder('progress')(
      { kind: 'card', id: ctx.uid('c-story-'), state: 'tracked', card: { type: 'progress', pipelineId: PRR, runId: 'run-rr', projectKey: 'p', title: 'Story' } },
      { doc, win: ctx.window, fetch: (...a) => ctx.window.fetch(...a), openRunPanel() {}, openArtifact() {}, announce() {} });
    doc.body.appendChild(built.el);
  } else ctx.go('running/run-rr');
  await ctx.settle(6);
  const q = () => (built ? built.el.querySelector('.qpanel') : runPanel(ctx));
  assert.ok(q()?.querySelector('.care-story'), `${surface}: the first step with its Story`);
  return {
    ctx, doc, posts, q,
    pencil: (id) => q().querySelector(`.care-story button[aria-label="Change: ${SL[id]}"]`),
    x: (id) => q().querySelector(`.care-story button[aria-label="Remove: ${SL[id]}"]`),
    fill: () => [...q().querySelectorAll('.care-story button')].find((b) => b.textContent.trim() === 'Fill in again'),
    said: () => q().querySelector('.care-story-status[role="status"]')?.textContent ?? null,
    press(el) { assert.ok(el, 'the control is on the card'); el.focus(); click(ctx, el); },
    async answer(body) {
      for (const resolve of gates.splice(0)) resolve({ ok: true, status: 200, json: async () => body });
      await ctx.settle(6);
    },
    async frame(next) { ctx.dispatch(repaintFrame(next)); await ctx.settle(6); },
    focused(el, what) {
      assert.ok(el, `${what} is on the card`);
      const now = doc.activeElement;
      assert.ok(now === el, `focus on ${what}, not on ${now?.tagName} ${now?.getAttribute('aria-label') || ''}`);
    },
    done() { built?.dispose(); built?.el.remove(); applyFlags({ shaperSmallRuns: false }, doc); },
  };
}
/** Runs `step` twice over: the frame before the POST answer resolves, or after it. */
async function inOrder(order, step, next, body) {
  if (order === 'frame first') { await step.frame(next); await step.answer(body); } else { await step.answer(body); await step.frame(next); }
}
const WITHOUT_WHO = { ...STORY_V1, revision: 2, parts: STORY_V1.parts.slice(1), removed: [openPart('who')] };

async function removesRowOne(order) {
  const step = await openStoryStep(STORY_V1, 'chat');
  try {
    step.press(step.x('who'));
    await step.ctx.settle();
    assert.deepEqual(step.posts, [{ revision: 1, action: 'remove', id: 'who' }]);
    await inOrder(order, step, WITHOUT_WHO, { ok: true, revision: 2 });
    assert.equal(step.x('who'), null, 'painted at revision 2');
    step.focused(step.pencil('trigger'), 'row 2\'s pencil');
    assert.equal(step.said(), storyHead(WITHOUT_WHO), 'the rebuilt status line says the new head');
    // A reconnect replays every care-1 version in order: the last one stays painted.
    step.ctx.dispatch({ type: 'question', runId: 'run-rr', ...careAsk(STORY_V1) });
    step.ctx.dispatch(repaintFrame(WITHOUT_WHO));
    await step.ctx.settle(6);
    assert.equal(step.q().querySelector('.care-story .plan-fold-text').textContent, storyHead(WITHOUT_WHO));
    assert.equal(step.x('who'), null);
  } finally { step.done(); }
}
test('Chat card: a removal repainted by the version 2 frame before the POST answer focuses row 2\'s pencil and says the new head',
  () => removesRowOne('frame first'));
test('Chat card: a removal repainted by the version 2 frame after the POST answer focuses row 2\'s pencil and says the new head',
  () => removesRowOne('answer first'));

async function savesOnRunPage(order) {
  const step = await openStoryStep(STORY_V1, 'run page');
  try {
    step.press(step.pencil('trigger'));
    const field = step.q().querySelector('.care-story input');
    assert.ok(field, 'a field is open');
    field.value = 'Each Friday';
    field.dispatchEvent(new step.ctx.window.Event('input', { bubbles: true }));
    field.dispatchEvent(new step.ctx.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await step.ctx.settle();
    assert.deepEqual(step.posts, [{ revision: 1, action: 'change', id: 'trigger', text: 'Each Friday' }]);
    const next = { ...STORY_V1, revision: 2,
      parts: STORY_V1.parts.map((p) => (p.id === 'trigger' ? storyPart('trigger', 'Each Friday', 'person') : p)) };
    await inOrder(order, step, next, { ok: true, revision: 2 });
    assert.equal(step.q().querySelector('.care-story input'), null, 'painted at revision 2');
    assert.match(step.q().querySelector('.care-story .plan-fold-text').textContent, /1 changed by you/);
    step.focused(step.pencil('trigger'), 'the row\'s pencil');
  } finally { step.done(); }
}
test('run page: Enter, repainted by the version 2 frame before the POST answer, returns the focus to the row\'s pencil',
  () => savesOnRunPage('frame first'));
test('run page: Enter, repainted by the version 2 frame after the POST answer, returns the focus to the row\'s pencil',
  () => savesOnRunPage('answer first'));

async function fillsAgain(order) {
  const open = { ...STORY_V1, parts: [storyPart('trigger', 'Every Monday')], removed: [openPart('who'), openPart('done')] };
  const step = await openStoryStep(open, 'chat');
  try {
    step.press(step.fill());
    await step.ctx.settle();
    assert.deepEqual(step.posts, [{ revision: 1, action: 'fill' }]);
    const next = { ...open, revision: 2, parts: [...open.parts, storyPart('who', 'Team leads.')], removed: [openPart('done')] };
    await inOrder(order, step, next, { ok: true, revision: 2, filled: 1 });
    step.focused(step.pencil('who'), 'the first filled pencil');
    assert.equal(step.said(), storyHead(next));
    assert.ok(step.fill(), 'one part is still open');
  } finally { step.done(); }
}
test('Chat card: Fill in again, repainted before the POST answer, focuses the first filled pencil and says the new head',
  () => fillsAgain('frame first'));
test('Chat card: Fill in again, repainted after the POST answer, focuses the first filled pencil and says the new head',
  () => fillsAgain('answer first'));


// ── Slice 9 of the small runs (D5, D7, D8): app.js carries the Verifier round's facts to the Runs list ───────────────
const S9_CHECKING = 'The Verifier is checking the result against the story criteria';
const S9_KEY = 'chain:feat_s9';
/** A flag-started feature, 2 runs done, round 1 found gaps and round `2` checks after 4 fix runs, as GET /api/run-groups
 *  sends it. */
const s9Group = (over = {}) => ({ id: 'feat_s9', kind: 'feature', title: 'Sign-up', smallRuns: true, projectKey: null, planning: null,
  members: [groupMember(1, 'ps91'), groupMember(2, 'ps92')], cost: { usd: 3, byPipeline: { ps91: 1, ps92: 1, ps9v2: 1 } },
  checks: [{ round: 1, pipelineId: 'ps9v1', at: '2026-01-01T00:00:00Z', state: 'gaps', gaps: 4, fixRuns: 0 },
    { round: 2, pipelineId: 'ps9v2', at: '2026-01-01T01:00:00Z', state: 'verifying', gaps: null, fixRuns: 4 }], ...over });
const S9_STEPPER = { version: 2, template: { id: 'wf_shape_verify', name: 'Verify' }, graph: { nodes: [
  { id: 'n_plan', kind: 'agent', key: 'planner', label: 'Planner', progressStage: 'plan', ports: { inputs: [], outputs: [], await: true } },
  { id: 'n_verify', kind: 'agent', key: 'featureVerifier', label: 'Verifier', progressStage: 'review', ports: { inputs: [], outputs: [], await: true } },
], wires: [] } };
const s9Steps = () => [
  { key: 'x:n_plan:1', executionId: 'x:n_plan:1', nodeId: 'n_plan', ordinal: 1, kind: 'cycle', cycle: 1, status: 'done' },
  { key: 'x:n_verify:1', executionId: 'x:n_verify:1', nodeId: 'n_verify', ordinal: 1, kind: 'cycle', cycle: 1, status: 'start' },
];

/** The Verifier run before its check began: only its Planner step runs. */
const s9Planning = () => ({ steps: [{ ...s9Steps()[0], status: 'start' }], active: [{ nodeId: 'n_plan', executionId: 'x:n_plan:1' }] });
const s9Checking = () => ({ steps: s9Steps(), active: [{ nodeId: 'n_verify', executionId: 'x:n_verify:1' }] });
/** The same feature at its first round: every run done, round 1 checking. */
const s9RoundOne = () => s9Group({ cost: { usd: 3, byPipeline: { ps91: 1, ps92: 1, ps9v2: 1 } },
  checks: [{ round: 1, pipelineId: 'ps9v2', at: '2026-01-01T01:00:00Z', state: 'verifying', gaps: null, fixRuns: 0 }] });

/** The Runs list over `group`, open, with the newest round's Verifier run live at `frame`. */
async function openChecking(group = s9Group(), frame = s9Checking()) {
  const server = featureServer();
  server.groups = [group];
  const ctx = await bootApp({ fetchHandler: server.fetchHandler });
  const { applyFlags } = await import('../ui/public/flags.mjs');
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({ type: 'hello', flags: { shaperSmallRuns: true }, runs: [{ runId: 'rs9', pipelineId: 'ps9v2', title: 'Verifier · Sign-up · round 2',
    projectDir: '/tmp/p', status: 'running', kind: 'run', startedAt: '2026-01-01T01:00:00Z', pendingQuestion: null }] });
  applyFlags({ shaperSmallRuns: true }, ctx.window.document);
  ctx.go('runs');
  await ctx.settle(4);
  ctx.dispatch({ type: 'state', runId: 'rs9', id: 'ps9v2', status: 'running', stepper: S9_STEPPER, ...frame });
  ctx.dispatch({ type: 'run-groups-changed' });
  await ctx.settle(8);
  const doc = ctx.window.document;
  const item = () => doc.querySelector(`#runs-list .runs-item[data-row-key="${S9_KEY}"]`);
  assert.ok(item(), 'the feature row');
  const expand = item().querySelector(':scope > .runs-row-tail .runs-expand');
  if (expand.getAttribute('aria-expanded') !== 'true') { click(ctx, expand); await ctx.settle(4); }
  return { ctx, server, doc, item, done: () => applyFlags({ shaperSmallRuns: false }, ctx.window.document),
    link: () => item().querySelector(':scope > a.runs-row'),
    line: () => item().querySelector(':scope > a.runs-row > .runs-row-prog'),
    check: () => [...item().querySelectorAll(':scope > .runs-members > .runs-item[data-level="check"]')].at(-1) };
}

test('s9 app wiring: the Verifier check items carry the round\'s fix runs and its live run: the row\'s line and the stage block', async () => {
  const w = await openChecking();
  try {
    assert.ok(w.link().querySelector(':scope > .runs-row-sub').textContent.startsWith(`${S9_CHECKING} · round 2 · after 4 fix runs`),
      w.link().querySelector(':scope > .runs-row-sub').textContent);
    assert.equal(w.check().querySelector('.runs-stage'), null, 'no stage block on the checking round');
    assert.ok(w.check().querySelector('.vmark.is-pulse'));
  } finally { w.done(); }
});

test('s9 app wiring: a changed fix-run count alone repaints the feature row', async () => {
  const w = await openChecking();
  try {
    const group = s9Group();
    group.checks[1].fixRuns = 1;
    w.server.groups = [group];
    w.ctx.dispatch({ type: 'run-groups-changed' });
    await w.ctx.settle(8);
    const sub = w.link().querySelector(':scope > .runs-row-sub').textContent;
    assert.ok(sub.startsWith(`${S9_CHECKING} · round 2 · after 1 fix run`) && !sub.includes('fix runs'), sub);
  } finally { w.done(); }
});

test('s9 R-arch-2 app wiring: repainting a flag-started row with every run done and round 1 checking never fills its line', async () => {
  const w = await openChecking(s9RoundOne());
  try {
    const below = (when) => {
      const line = w.line();
      assert.ok(line, `${when}: the row's line`);
      const width = Number.parseFloat(line.querySelector('i').style.width);
      assert.ok(width < 100, `${when}: ${width}%`);
      assert.equal(line.getAttribute('role'), 'progressbar', when);
      assert.ok(Number(line.getAttribute('aria-valuenow')) < Number(line.getAttribute('aria-valuemax')), when);
      assert.equal(line.getAttribute('aria-valuetext'), 'All 2 runs done · the Verifier is checking', when);
    };
    below('first paint');
    const line = w.line();
    // A frame that changes no row text: the list is not rebuilt, the in-place repaint runs.
    w.ctx.dispatch({ type: 'state', runId: 'rs9', id: 'ps9v2', status: 'running', steps: s9Steps(), active: [{ nodeId: 'n_verify', executionId: 'x:n_verify:1' }] });
    await w.ctx.settle(6);
    assert.equal(w.line(), line, 'the same line node');
    below('repaint');
  } finally { w.done(); }
});

// Slice 12 (D17): the Away answers caption of a marked run reads "Story criteria": every paintAwayAnswers call in app.js
// passes `criteria` in place (flag AND marker on the same line), and the painter hands it to askShort.
test('s12 (D17) app wiring: every paintAwayAnswers call passes criteria in place, and the painter passes it to askShort', () => {
  const src = readFileSync(new URL('../ui/public/app.js', import.meta.url), 'utf8');
  const lines = src.split('\n');
  const calls = lines.filter((l) => /\bpaintAwayAnswers\(/.test(l) && !/function paintAwayAnswers\(/.test(l) && !/^\s*(\/\/|\*)/.test(l));
  assert.equal(calls.length, 2, 'the History run page and the feature page Decisions');
  for (const l of calls) {
    assert.match(l, /paintAwayAnswers\([^;]*\bcriteria\b/, l.trim());
    assert.match(l, /flagOn\('shaperSmallRuns'\)/, `the live flag, in place: ${l.trim()}`);
    assert.match(l, /smallRuns/, `and the marker: ${l.trim()}`);
  }
  const def = lines.find((l) => /function paintAwayAnswers\(/.test(l));
  assert.match(def, /\bcriteria\b/, 'the painter takes criteria');
  const start = src.indexOf(def);
  const body = src.slice(start, src.indexOf('\n}\n', start));
  assert.match(body, /askShort\(d, \{[^}]*\bcriteria\b/, 'and hands it to askShort');
});

// ---- one refresh per burst of shape-feature frames ----------------------------------------------------------------

test('W1: the shape-feature handler keeps its held-stop bookkeeping immediate and hands the GETs to the burst pass', () => {
  const src = readFileSync(new URL('../ui/public/app.js', import.meta.url), 'utf8');
  const block = (from) => { const i = src.indexOf(from); assert.ok(i > 0, from); return src.slice(i, src.indexOf('\n  }\n', i)); };
  const h = block("if (msg.type === 'shape-feature') {");
  assert.match(h, /shapeFeatureBurst\.add\(msg\.id\)/);
  const at = (needle) => h.indexOf(needle);
  assert.ok(at('openStopsHeld(') < at('SLICE_INFO.clear()') && at('openResumesOf(') < at('SLICE_INFO.clear()'));
  assert.ok(at('SLICE_INFO.clear()') < at('repaintHeldStops('));
  for (const call of ['refreshShapeFeatures(', 'refreshGroupFeatureLock(', 'loadRunGroups(', 'refreshShaperCards(']) {
    assert.ok(!h.includes(call), `the handler itself does not call ${call}`);
  }
  const i = src.indexOf('function shapeFeaturePass(');
  const pass = src.slice(i, src.indexOf('\n}\n', i));
  for (const call of ['refreshShapeFeatures(id)', 'refreshGroupFeatureLock(id)', 'loadRunGroups(', 'refreshShaperCards(']) {
    assert.ok(pass.includes(call), `the pass calls ${call}`);
  }
  assert.match(pass, /ids === null\) \{ refreshShapeFeatures\(\);/);
  assert.match(block("if (msg.type === 'schedules-changed') {"), /refreshShapeFeatures\(\);/);
  const gathered = [
    ["if (msg.type === 'round-changed') {", /gatherShaperCards\(\)/],
    ["if (msg.type === 'run-groups-changed')", /gatherRunGroups\(\)/],
    ["if (msg.type === 'pipelines-changed') {", /gatherRunGroups\(\)/],
    ["if (msg.type === 'schedules-changed') {", /gatherRunGroups\(\)[\s\S]*gatherShaperCards\(\)/],
    ["if (msg.type === 'shape-prototype')", /gatherShaperCards\(msg\.pipelineId\)/],
    ["if (msg.type === 'shape-care-saved')", /gatherShaperCards\(msg\.pipelineId\)/],
  ];
  for (const [from, want] of gathered) {
    const i0 = src.indexOf(from); assert.ok(i0 > 0, from);
    const end = from.endsWith('{') ? src.indexOf('\n    return;\n  }', i0) : src.indexOf('\n', i0);
    const b = src.slice(i0, end);
    assert.match(b, want, from);
    for (const call of ['loadRunGroups(', 'refreshShaperCards(', 'refreshShaperCardsOf(']) assert.ok(!b.includes(call), `${from} does not call ${call}`);
  }
  const hello = src.slice(src.indexOf('function onHello('), src.indexOf('function onHello(') + 12000);
  assert.ok(hello.includes('loadRunGroups('), 'onHello stays immediate');
});

test('W2: three frames back to back (A, A, B) give one GET per feature and one card GET', async () => {
  const server = featureServer(); server.features.set('A', FEATURE('A')); server.features.set('B', FEATURE('B'));
  const cardGets = [];
  const base = server.fetchHandler;
  server.fetchHandler = (url, opts) => {
    if (url === '/api/shape/pipelines/p1/card') { cardGets.push(url); return res(200, { pipelineId: 'p1', log: [], feature: FEATURE('A') }); }
    return base(url, opts);
  };
  const { ctx, seam, host } = await bootFeature({ server });
  seam.mount(host(), 'A'); seam.mount(host(), 'B');
  seam.shaperCard('p1', () => {});
  await ctx.settle(5);
  server.gets.length = 0; cardGets.length = 0;
  ctx.dispatch({ type: 'shape-feature', id: 'A' });
  ctx.dispatch({ type: 'shape-feature', id: 'A' });
  ctx.dispatch({ type: 'shape-feature', id: 'B' });
  await ctx.settle(5);
  assert.deepEqual(server.gets.sort(), ['A', 'B']);
  assert.equal(cardGets.length, 1);
});

// #1067: a top-level live run (no group) draws the 3px line; paintRunsProgress moves it in place, since the row's
// signature carries the stage and label but not the fraction.
test('a top-level live run\'s line moves in place when only its fraction changes', async () => {
  const ctx = await bootApp({ fetchHandler: featureServer().fetchHandler });
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({ type: 'hello', runs: [{ runId: 'rt1', pipelineId: 'pt1', title: 'Top run', projectDir: '/tmp/p', status: 'running',
    kind: 'run', startedAt: '2026-01-01T01:00:00Z', pendingQuestion: null }] });
  ctx.go('runs');
  await ctx.settle(4);
  const stepper = { version: 2, template: { id: 'wf_t', name: 'T' }, graph: { nodes: [
    { id: 'n_a', kind: 'agent', key: 'planner', label: 'A', progressStage: 'plan', ports: { inputs: [], outputs: [], await: true } },
    { id: 'n_b', kind: 'agent', key: 'implementer', label: 'B', progressStage: 'plan', ports: { inputs: [], outputs: [], await: true } },
  ], wires: [] } };
  const frame = (aStatus, bStatus) => ({ type: 'state', runId: 'rt1', id: 'pt1', status: 'running', stepper,
    steps: [{ key: 'x:n_a:1', executionId: 'x:n_a:1', nodeId: 'n_a', ordinal: 1, kind: 'cycle', cycle: 1, status: aStatus },
      { key: 'x:n_b:1', executionId: 'x:n_b:1', nodeId: 'n_b', ordinal: 1, kind: 'cycle', cycle: 1, status: bStatus }],
    active: [{ nodeId: aStatus === 'done' ? 'n_b' : 'n_a', executionId: aStatus === 'done' ? 'x:n_b:1' : 'x:n_a:1' }] });
  ctx.dispatch(frame('start', 'pending'));
  await ctx.settle(6);
  const doc = ctx.window.document;
  const line = () => doc.querySelector('#runs-list .runs-item[data-row-key="live:rt1"] > a.runs-row > .runs-row-prog');
  assert.ok(line(), 'the top-level row draws the line');
  const w0 = Number.parseFloat(line().querySelector('i').style.width);
  ctx.dispatch(frame('done', 'start'));
  await ctx.settle(6);
  assert.ok(Number.parseFloat(line().querySelector('i').style.width) > w0, `moved from ${w0}%`);
});

test('a card:null answer is a miss: never re-read; a burst of frames sends at most one request and one follow-up', async () => {
  const gets = [];
  const ctx = await bootApp({ fetchHandler: (url) => {
    if (url === '/api/shape/pipelines/p-plain-null/card') { gets.push(url); return res(200, { card: null }); }
    if (url === '/api/shape/pipelines/p-burst/card') { gets.push(url); return res(200, { pipelineId: 'p-burst', log: [] }); }
    return null;
  } });
  ctx.wsBox.ws.dispatch('open', {});
  ctx.window.__shapeFeature.shaperCard('p-plain-null');
  await ctx.settle(5);
  ctx.dispatch({ type: 'shape-feature', id: 'f' });
  ctx.dispatch({ type: 'schedules-changed' });
  await ctx.settle(5);
  assert.equal(gets.filter((u) => u.includes('p-plain-null')).length, 1, 'an empty 200 is a miss, like a 404');
  ctx.window.__shapeFeature.shaperCard('p-burst');
  await ctx.settle(5);
  const before = gets.filter((u) => u.includes('p-burst')).length;
  ctx.dispatch({ type: 'shape-feature', id: 'f' });
  ctx.dispatch({ type: 'shape-feature', id: 'f' });
  ctx.dispatch({ type: 'schedules-changed' });
  await ctx.settle(8);
  assert.ok(gets.filter((u) => u.includes('p-burst')).length - before <= 2, 'a request in flight plus at most one follow-up for the whole burst');
});

test('a burst of frames sends exactly one run-groups GET and one card GET; a burst during the flight adds exactly one follow-up', async () => {
  let groupGets = 0; let cardGets = 0; let release = null; let hold = false;
  const ctx = await bootApp({ fetchHandler: (url) => {
    if (url === '/api/shape/pipelines/p-flight/card') { cardGets += 1; return res(200, { pipelineId: 'p-flight', log: [] }); }
    if (url.startsWith('/api/run-groups')) {
      groupGets += 1;
      if (hold && groupGets === 1) return new Promise((resolve) => { release = () => resolve(res(200, { groups: [] })); });
    }
    return null;
  } });
  ctx.wsBox.ws.dispatch('open', {});
  ctx.window.__shapeFeature.shaperCard('p-flight');
  await ctx.settle(5);
  groupGets = 0; cardGets = 0; hold = true;
  const burst = () => {
    // `shape-feature` is left out on purpose: the spread test below covers it.
    for (const msg of [{ type: 'schedules-changed' }, { type: 'round-changed', origin: 'p-flight' },
      { type: 'pipelines-changed' }, { type: 'pipelines-changed' }]) ctx.dispatch(msg);
  };
  burst();
  await ctx.settle(5);
  assert.equal(groupGets, 1, 'one run groups request for the whole burst (the first answer is held)');
  assert.equal(cardGets, 1, 'one card GET for the mounted card');
  burst();
  await ctx.settle(5);
  assert.equal(groupGets, 1, 'a burst during the flight waits for it');
  release();
  await ctx.settle(8);
  assert.equal(groupGets, 2, 'exactly one follow-up after the flight');
});

// ---- one gathered refresh at a run finish ----

async function gatherBoot() {
  const c = { groups: 0, cards: 0 };
  const ctx = await bootApp({ fetchHandler: (url) => {
    if (url === '/api/shape/pipelines/p-flight/card') { c.cards += 1; return res(200, { pipelineId: 'p-flight', log: [] }); }
    if (url.startsWith('/api/run-groups')) { c.groups += 1; return res(200, { groups: [] }); }
    return null;
  } });
  ctx.wsBox.ws.dispatch('open', {});
  ctx.window.__shapeFeature.shaperCard('p-flight');
  await ctx.settle(5);
  c.groups = 0; c.cards = 0;
  ctx.window.__shapeFeatureBurstMs = undefined;
  return { ctx, c };
}

test('frames spread over 500 ms at a run finish give one run-groups GET and one card GET', async (t) => {
  const { ctx, c } = await gatherBoot();
  const timers = useAppTimers(t);
  try {
    for (const msg of [{ type: 'pipelines-changed' }, { type: 'schedules-changed' }, { type: 'run-groups-changed' },
      { type: 'round-changed', origin: 'p-flight' }, { type: 'shape-feature', id: 'f' }]) {
      ctx.dispatch(msg); await timers.advance(120);
    }
    await timers.advance(129);
    assert.deepEqual([c.groups, c.cards], [0, 0]);
    await timers.advance(1);
    assert.deepEqual([c.groups, c.cards], [1, 1]);
    await timers.advance(2000);
    assert.deepEqual([c.groups, c.cards], [1, 1]);
  } finally { t.mock.timers.reset(); }
});

test('a steady stream longer than the cap still refreshes', async (t) => {
  const { ctx, c } = await gatherBoot();
  const timers = useAppTimers(t);
  try {
    for (let i = 0; i < 12; i++) { ctx.dispatch({ type: 'run-groups-changed' }); await timers.advance(200); }
    assert.ok(c.groups >= 2, `groups GETs ${c.groups}`);
  } finally { t.mock.timers.reset(); }
});

test('a direct call still fetches at once while a gathered frame waits', async (t) => {
  const { ctx, c } = await gatherBoot();
  const timers = useAppTimers(t);
  try {
    ctx.dispatch({ type: 'run-groups-changed' });
    await timers.settle();
    assert.equal(c.groups, 0);
    ctx.window.location.hash = '#runs';
    ctx.dispatch({ type: 'hello', runs: [], features: {} });   // onHello reloads the groups directly in the Runs view
    await timers.settle();
    assert.equal(c.groups, 1);
    await timers.advance(1300);
    assert.ok(c.groups <= 2);
  } finally { t.mock.timers.reset(); }
});
