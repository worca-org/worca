// test/ui-shape-stop-surfaces.test.mjs — one description, every surface: the plan-check stop on the feature's chat card,
// the feature page's opened stop line and the run side panel reads its title from the shared description, so changing it
// there changes all three.
// Harness: one boot of the real app.js (test/helpers/shared-app-boot.mjs) with small runs on.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { runPageOn } from './helpers/run-page-boot.mjs';
import { chatCardBuilder } from '../ui/public/chat/extensions.mjs';
import { planStop } from '../src/shared/shape/run-stops.mjs';

const json = (b, status = 200) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => b });
const app = useSharedApp({ before, beforeEach, after }, {
  flags: { shaperSmallRuns: true },
  fetchHandler: (url) => (url.startsWith('/api/run-groups') ? json({ groups: [] })
    : url.startsWith('/api/shape/features/') ? json({ error: 'unknown feature' }, 404) : null),
});
const openRunPage = runPageOn(app);

// The feature page's stop line hides an undescribed stop's step head (it is the head there), never a described one's.
const HIDE_STEP_HEAD = (() => {
  const css = readFileSync(new URL('../ui/public/shape/shape-it.css', import.meta.url), 'utf8');
  const m = css.match(/(?<![^}\n])(\.chat-rc-stop-q [^{}]*\.step-head)\{display:none;\}/);
  return m ? m[1] : '';
})();
test('the feature page\'s stop-line hide of the step head is scoped to stops without the action row', () => {
  assert.equal(HIDE_STEP_HEAD, '.chat-rc-stop-q .qpanel:not(:has(.stopa-actions)) .step-head');
});

const CHECK = { ok: false, passed: 3, total: 5, items: [{ label: 'Has tests', pass: false }, { label: 'Names the files', pass: false }, { label: 'Has steps', pass: true }] };
const RUN_TITLE = 'Run 3 · Secrets and the CI send check';

/** One marked feature whose run 3 waits on a failed plan check, drawn fresh on the three surfaces: their stop titles.
 *  Fresh ids each time: the app keeps slice answers and mounted panels for the life of the page. */
async function titlesOnEverySurface() {
  const pid = app.uid('p-stop-');
  const runId = app.uid('r-stop-');
  const fid = app.uid('feat_stop_');
  const pq = { id: app.uid('plan-stop-'), kind: 'plan', nodeId: 'n_refine', plan: { round: 2, file: 'p.md', check: CHECK },
    stop: planStop({ run: 3, check: CHECK, node: 'n_refine' }) };
  const slice = { index: 3, title: 'Slice 3', state: 'approval', pipelineId: pid, ticketId: 't3', pr: null, kind: 'build', waitsFor: [], buildsOn: [],
    nextTurn: false, cannotStart: false, stop: { reason: 'check', held: false } };
  const feature = { id: fid, title: 'Run tags', projectKey: 'acme', status: 'active', approveEach: false, total: 1, done: 0, halted: null, open: true,
    replacedBy: null, replan: null, log: [], slices: [slice],
    asks: [{ index: 3, runId, pipelineId: pid, id: pq.id, kind: 'plan', reason: 'check', failed: false, holdsUp: [] }], ask: null,
    ship: { ready: false, mode: null, prUrl: null, suggested: 'one', linesAdded: 0,
      smallRuns: { owned: [], confirmed: [], waiting: [], blocked: false, reason: null, order: [], care: null } } };
  const groups = { groups: [{ id: fid, kind: 'feature', title: 'Run tags', projectKey: null, planning: null, smallRuns: true, cost: { usd: 0, byPipeline: {} },
    members: [{ position: 3, title: 'Slice 3', pipelineId: pid, projectKey: 'acme', ticketId: null, status: 'running', pr: null, ticket: null, adhoc: false, after: null, slice }] }] };
  const ctx = await openRunPage({ fetchHandler: (url) => (url.startsWith('/api/run-groups') ? json(groups)
    : url.startsWith(`/api/shape/features/${fid}`) ? json(feature)
      : url === `/api/shape/pipelines/${pid}/slice` ? json({ featureId: fid, index: 3, stop: { held: false } }) : null) });
  ctx.dispatch({ type: 'hello', runs: [{ runId, pipelineId: pid, title: RUN_TITLE, projectDir: '/tmp/p', status: 'running', kind: 'run',
    startedAt: '2026-01-01T00:00:00Z', pendingQuestion: pq }] });
  ctx.dispatch({ type: 'run-groups-changed' });
  await ctx.settle(6);
  const doc = ctx.window.document;
  const titleIn = (root, where) => {
    const t = root?.querySelectorAll('.qpanel .ask-mcard-title') || [];
    assert.equal(t.length, 1, `${where}: the stop's one title`);
    return t[0].textContent;
  };

  // 1. the feature's chat card (no route of its own)
  const built = chatCardBuilder('progress')(
    { kind: 'card', id: app.uid('card-stop-'), state: 'tracked', card: { type: 'progress', pipelineId: pid, runId, projectKey: 'p', title: 'Stop' } },
    { doc, win: ctx.window, fetch: (...a) => ctx.window.fetch(...a), openRunPanel() {}, openArtifact() {}, announce() {} });
  doc.body.appendChild(built.el);
  try {
    await ctx.settle(8);
    const card = titleIn(built.el, 'the chat card');
    // 2. the feature page's stop line, opened
    ctx.go(`feature/${fid}`);
    await ctx.settle(12);
    const line = () => doc.querySelector('#runs-pane #group-detail .gpage .gpage-panel[data-tab="runs"] > ol.chat-rc-stops > li.chat-rc-stop[data-run="3"]');
    assert.ok(line()?.querySelector('button.chat-rc-stop-line'), 'the feature page lists run 3\'s stop');
    line().querySelector('button.chat-rc-stop-line').click();
    await ctx.settle(8);
    const page = titleIn(line().querySelector('.chat-rc-stop-q'), 'the feature page\'s open stop');
    // The stop line's step-head hide (shape-it.css) skips a described stop: its title is the visible head.
    const head = line().querySelector('.chat-rc-stop-q .qpanel .step-head');
    assert.ok(head.closest('.qpanel').querySelector('.stopa-actions'), 'the feature page\'s open stop is described');
    assert.equal(head.matches(HIDE_STEP_HEAD), false, 'the feature page\'s open stop shows its title');
    // 3. the run side panel (leaving the feature page closes it)
    ctx.go(`chat/new/run/${runId}`);
    await ctx.settle(12);
    const screen = doc.querySelector('[data-chat-panel] .crp-host > .rd');
    assert.equal(screen?.dataset.presentation, 'panel');
    const panel = titleIn(screen, 'the run panel');
    return { card, page, panel };
  } finally { built.dispose(); built.el.remove(); }
}

test('R-arch-1 (R-qa-9): the plan-check stop\'s title comes from the shared description on the chat card, the feature page and the run panel: swap it there and all three change', async () => {
  const { describeStop, STOP_DESCRIBERS } = await import('../src/shared/shape/stop-description.mjs');
  const title = describeStop(planStop({ run: 3, check: CHECK }), { check: CHECK, plain: false, runTitle: RUN_TITLE }).title;
  assert.equal(title, 'Your turn: run 3\'s plan failed 2 of 5 checks');
  assert.deepEqual(await titlesOnEverySurface(), { card: title, page: title, panel: title });
  const original = STOP_DESCRIBERS.get('plan-check');
  STOP_DESCRIBERS.set('plan-check', { match: original.match, describe: (...args) => ({ ...original.describe(...args), title: 'Your turn: swapped' }) });
  try {
    assert.deepEqual(await titlesOnEverySurface(), { card: 'Your turn: swapped', page: 'Your turn: swapped', panel: 'Your turn: swapped' });
  } finally { STOP_DESCRIBERS.set('plan-check', original); }
});

// ── slice 9 (R-po-4): the step stops, drawn by the real app on every surface ────────────────────────────────────────
const AGREED = ['R-po-1', 'R-po-2', 'R-qa-1', 'R-sec-1'].map((id) => ({ id, text: `text of ${id}` }));
const OUTLINE = { why: 'w', agreed: AGREED, leftOut: [], confirmed: [], slices: AGREED.map((a, i) => ({ id: `s${i + 1}`, title: `Part ${i + 1}`,
  goal: `Make part ${i + 1} possible for people`, inScope: ['a'], outOfScope: ['b'], acceptance: ['GET /api/x returns 200'], dependsOn: i ? [`s${i}`] : [],
  requirements: [a.id], estimate: 'medium' })) };
const splitAsk = (marked = true) => ({ id: app.uid('split-step-'), kind: 'plan', nodeId: 'plan', plan: { port: 'plan', round: 1, revisable: true, nodeId: 'plan',
  outline: OUTLINE, ...(marked ? { smallRuns: true, care: 'balanced', requirements: AGREED, challenge: { roles: [], challenger: true, rounds: 1, open: 0 } } : {}) } });

/** A feature whose planning run asks `pq`, with that run's answers recorded. */
async function stepRun(pq) {
  const pid = app.uid('p-step-');
  const runId = app.uid('r-step-');
  const fid = app.uid('feat_step_');
  const posts = [];
  const feature = { id: fid, title: 'Run tags', projectKey: 'acme', status: 'active', approveEach: false, total: 0, done: 0, halted: null, open: true,
    replacedBy: null, replan: null, log: [], slices: [], asks: [], ask: null, originPipelineId: pid, ship: { ready: false, mode: null } };
  const groups = { groups: [{ id: fid, kind: 'feature', title: 'Run tags', projectKey: null, smallRuns: true, cost: { usd: 0, byPipeline: {} }, planning: null,
    members: [{ position: 1, title: 'Planning', pipelineId: pid, projectKey: 'acme', ticketId: null, status: 'running', pr: null, ticket: null, adhoc: false, after: null }] }] };
  const ctx = await openRunPage({ fetchHandler: (url, opts) => {
    if (url === `/api/runs/${runId}/answer`) { posts.push(JSON.parse(opts.body)); return json({ ok: true }); }
    return url.startsWith('/api/run-groups') ? json(groups) : url.startsWith(`/api/shape/features/${fid}`) ? json(feature) : null;
  } });
  const run = { runId, pipelineId: pid, title: 'Run tags', projectDir: '/tmp/p', status: 'running', kind: 'run', startedAt: '2026-01-01T00:00:00Z', pendingQuestion: pq };
  ctx.dispatch({ type: 'hello', runs: [run] });
  ctx.dispatch({ type: 'run-groups-changed' });
  await ctx.settle(6);
  const chatCard = () => {
    const doc = ctx.window.document;
    const built = chatCardBuilder('progress')(
      { kind: 'card', id: app.uid('card-step-'), state: 'tracked', card: { type: 'progress', pipelineId: pid, runId, projectKey: 'p', title: 'Run tags' } },
      { doc, win: ctx.window, fetch: (...a) => ctx.window.fetch(...a), openRunPanel() {}, openArtifact() {}, announce() {} });
    doc.body.appendChild(built.el);
    return built;
  };
  return { ctx, runId, fid, posts, chatCard };
}
/** What the one question panel under `root` reads: title, main, Then and the ⋯ items. */
async function stepOn(ctx, root, where) {
  const panel = root?.querySelector('.qpanel');
  assert.ok(panel?.querySelector('.ask-mcard-title'), `${where}: the step card is drawn`);
  const read = (s) => panel.querySelector(s)?.textContent ?? null;
  const more = panel.querySelector('.plan-more');
  let menu = null;
  if (more) {
    more.click();
    menu = [...ctx.window.document.querySelectorAll('.wfv-menu .wfv-menu-item')].map((b) => b.textContent);
    more.click();
    await ctx.settle(1);
  }
  return { title: read('.ask-mcard-title'), main: read('.stopa-main'), then: read('.stopa-then'), menu };
}

test('R-po-4 (R-qa-9): the Split reads the same title, main and Then, with "Stop" in its menu, on the chat card, the feature page, the run page and the run panel', async () => {
  const want = { title: 'Your turn: approve 4 runs', main: 'Start 4 runs, one after another',
    then: 'Then: run 1 starts now, the rest follow. Pause and Stop stay.', menu: ['Don\'t split (plan it as one)', 'Stop'] };
  const { ctx, runId, fid, posts, chatCard } = await stepRun(splitAsk());
  const doc = ctx.window.document;
  const built = chatCard();
  try {
    await ctx.settle(8);
    assert.deepEqual(await stepOn(ctx, built.el, 'the chat card'), want, 'the chat card');
    ctx.go(`feature/${fid}`);
    await ctx.settle(12);
    assert.deepEqual(await stepOn(ctx, doc.querySelector('#runs-pane #group-detail .gpage .gpage-question'), 'the feature page'), want, 'the feature page');
    ctx.go(`running/${runId}`);
    await ctx.settle(12);
    assert.deepEqual(await stepOn(ctx, doc.querySelector('#run-detail .rd-questions'), 'the run page'), want, 'the run page');
    ctx.go(`chat/new/run/${runId}`);
    await ctx.settle(12);
    const screen = doc.querySelector('[data-chat-panel] .crp-host > .rd');
    assert.equal(screen?.dataset.presentation, 'panel');
    assert.deepEqual(await stepOn(ctx, screen, 'the run panel'), want, 'the run panel');
    // The posted answer is today's: the main approves the split.
    screen.querySelector('.qpanel .stopa-main').click();
    await ctx.settle(6);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].decision, 'approve');
    assert.equal(posts[0].feedback, undefined);
  } finally { built.dispose(); built.el.remove(); }
});

for (const [name, pq, title] of [
  ['Start', () => ({ id: app.uid('care-step-'), kind: 'care', care: { facts: { requirements: 16 }, pick: { position: 'thorough', reason: 'r' } } }), 'Your turn: pick the effort'],
  ['Requirements', () => ({ id: app.uid('req-step-'), kind: 'plan', nodeId: 'requirements', plan: { round: 1, revisable: true, nodeId: 'requirements', smallRuns: true, lead: 'architect', decisions: [],
    criteria: { ok: true, passed: 1, total: 1, items: [{ id: 'R-po-1', label: 'R-po-1 · Export', pass: true, example: 'e' }], criteria: [{ id: 'R-po-1', text: 'Export' }] } } }), 'Your turn: agree 1 requirement'],
  ['Prototype', () => ({ id: app.uid('proto-step-'), kind: 'prototype', prototype: { moment: 'offered', offer: { primary: 'build', menu: 'skip', review: false },
    requirements: [{ id: 'R-ux-1', text: 'The editor shows a preview' }] } }), 'Your turn: prototype the screens first?'],
]) {
  test(`R-po-4: the app draws the described ${name} stop on the chat card`, async () => {
    const { ctx, chatCard } = await stepRun(pq());
    const built = chatCard();
    try {
      await ctx.settle(8);
      const got = await stepOn(ctx, built.el, 'the chat card');
      assert.equal(got.title, title);
      assert.ok(got.main, 'the described main button');
      assert.match(got.then || '', /^Then: /);
    } finally { built.dispose(); built.el.remove(); }
  });
}

test('R-arch-8: the app describes a marked ask only: an unmarked Split keeps today\'s card, and so does every ask with the flag off', async () => {
  const { applyFlags } = await import('../ui/public/flags.mjs');
  for (const [name, marked, flag] of [['marked, flag on', true, true], ['unmarked', false, true], ['marked, flag off', true, false]]) {
    const { ctx, chatCard } = await stepRun(splitAsk(marked));
    applyFlags({ shaperSmallRuns: flag }, ctx.window.document);
    const built = chatCard();
    try {
      await ctx.settle(8);
      assert.ok(built.el.querySelector('.qpanel .outline-body'), `${name}: the Split is drawn`);
      assert.equal(!!built.el.querySelector('.qpanel .stopa-actions'), marked && flag, name);
    } finally { built.dispose(); built.el.remove(); applyFlags({ shaperSmallRuns: true }, ctx.window.document); }
  }
});
