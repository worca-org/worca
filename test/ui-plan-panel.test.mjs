// test/ui-plan-panel.test.mjs — Shape it first (spec §3.4, D10, S4): the `plan` ask on the run page. The approve
// posts the run's own plan route (/api/runs/:id/answer).
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { runPageOn, runPanel } from './helpers/run-page-boot.mjs';
import { readStyleCss } from '../src/core/read-style-css.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const app = useSharedApp({ before, beforeEach, after });
const bootApp = runPageOn(app);

const RUN_ID = 'run-plan';
const PLAN_Q = {
  id: 'plan-q-1',
  kind: 'plan',
  plan: {
    round: 1, file: 'plans/demo-plan.md', revisable: true, perspectives: ['ux'],
    check: { ok: true, passed: 3, total: 4, items: [{ key: 'a', label: 'Has goals', pass: true }], grounding: [] },
  },
};
const PLAN_TEXT = '# Demo\n\n## Goals\n\nShip it.\n';

const click = (ctx, el) => el.dispatchEvent(new ctx.window.Event('click', { bubbles: true }));
const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });

function recorder({ gated = () => ok({ ok: true }), legacy = () => ok({ ok: true }) } = {}) {
  const posts = [];
  const fetchHandler = (url, opts) => {
    if (url === `/api/runs/${RUN_ID}/answer`) { posts.push({ url, body: JSON.parse(opts.body) }); return gated(); }
    if (url === '/api/answer') { posts.push({ url, body: JSON.parse(opts.body) }); return legacy(); }
    if (url.startsWith(`/api/runs/${RUN_ID}/plan`)) return ok({ name: 'demo-plan.md', text: PLAN_TEXT });
    return null;
  };
  return { posts, fetchHandler };
}

function runRow(extra = {}) {
  return { runId: RUN_ID, title: 'Plan demo', projectDir: '/tmp/p', status: 'running', kind: 'run',
    startedAt: '2026-01-01T00:00:00Z',
    pendingQuestion: PLAN_Q, ...extra };
}

async function openPlan({ row = {}, ...rec } = {}) {
  const r = recorder(rec);
  const ctx = await bootApp({ fetchHandler: r.fetchHandler });
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({ type: 'hello', runs: [runRow(row)] });
  ctx.go(`running/${RUN_ID}`);
  await ctx.settle();
  return { ctx, panel: runPanel(ctx), ...r };
}

const doc = (ctx) => ctx.window.document;
const glance = (ctx) => doc(ctx).querySelector('#run-detail .rd-glance');
// One level: a waiting question sits in Details, right after its header and above the tabs body.
const assertQuestionAboveTabs = (ctx) => {
  const details = doc(ctx).querySelector('#run-detail .rd-details');
  const q = details.querySelector(':scope > .rd-questions');
  assert.ok(q, 'the question lives in Details');
  assert.equal(q.previousElementSibling, details.querySelector(':scope > .rd-header'));
  assert.equal(q.nextElementSibling, details.querySelector(':scope > .rd-body'));
  assert.equal(glance(ctx).querySelector('.rd-questions'), null, 'never moved into the run card');
};
const menuLabels = (ctx) => [...doc(ctx).querySelectorAll('.wfv-menu .wfv-menu-item')].map((b) => b.querySelector('.wfv-menu-l').textContent);

// A step in flight: the one run model reads a running run with no step as Starting, which offers no Pause (slice 4).
async function working(ctx) {
  ctx.dispatch({ type: 'state', runId: RUN_ID, status: 'running', steps: [{ executionId: 'x:n_plan:1', nodeId: 'n_plan', ordinal: 1, cycle: 1,
    kind: 'cycle', status: 'start', startedAt: '2026-01-01T00:00:00Z' }], active: [{ nodeId: 'n_plan', executionId: 'x:n_plan:1' }] });
  await ctx.settle();
}

test('once answered the run page is back to today\'s order, nothing folded (no Answered for you section)', async () => {
  const { ctx } = await openPlan();
  ctx.dispatch({ type: 'hello', runs: [runRow({ pendingQuestion: null })] });
  await ctx.settle();
  await working(ctx);
  const g = glance(ctx);
  assert.equal(g.querySelector('.rd-wait-more'), null);
  assertQuestionAboveTabs(ctx);
  assert.equal(doc(ctx).querySelector('#run-detail .rd-night-sec'), null, 'away answers live in the Q&A tab');
  assert.equal(doc(ctx).querySelector('#run-detail .rd-pause').hidden, false);
});

// 08-7b: the Shaper's folded wait left with the old Shaper; every run waiting on its plan reads as today's.
test('a run waiting on its plan: today\'s top bar and layout, the card never folded', async () => {
  const { ctx } = await openPlan();
  const g = glance(ctx);
  assert.equal(g.dataset.shaperWait, undefined);
  assertQuestionAboveTabs(ctx);
  assert.equal(doc(ctx).querySelector('#run-detail .rd-questions').hidden, false);
  assert.equal(doc(ctx).querySelector('#run-detail .rd-night-sec'), null);
  const bar = doc(ctx).querySelector('#run-detail .rd-bar-end');   // the bar's controls, at the end of the header's title row
  assert.equal(bar.hasAttribute('data-shaped'), false);
  // Run 3 (D13): every run page's bar folds its secondary controls into ⋯, shaped or not.
  assert.equal(bar.querySelector('.rd-bar-more').hidden, false);
  // The plan still waits: the one run model's Needs you actions (slice 4) less Answer (the card is right under the
  // header), so Stop, and no Pause.
  assert.deepEqual([...bar.querySelectorAll('[data-model-action]')].filter((b) => !b.hidden).map((b) => b.dataset.modelAction), ['stop']);
  assert.equal(bar.querySelector('.rd-pause').hidden, true);
  const barMore = bar.querySelector('.rd-bar-more');
  click(ctx, barMore);
  const labels = menuLabels(ctx);
  assert.equal(labels.at(-1), 'Terminal');
  click(ctx, barMore);                                    // the second click closes it
  doc(ctx).querySelector('#run-detail > .rd').dataset.presentation = 'panel';   // as presentRunScreenInPanel sets it
  click(ctx, barMore);
  assert.ok(!menuLabels(ctx).includes('Terminal'), 'the Chat panel has no terminal');
  click(ctx, barMore);
});

test('wide pane: the card splits 70:30; the live graph is a column item', () => {
  const css = readStyleCss();
  const at = css.indexOf('@container rd (min-width: 960px)');
  assert.ok(at > -1, 'a wide pane splits the card');
  const wide = css.slice(at, css.indexOf('\n}\n', at));
  const rules = wide.match(/\.rd-glance[^{]*\{/g) || [];
  assert.ok(rules.length, 'the wide rules key on the glance');
  // 08-7b: no run's card folds while it waits, so the wide rules place every card.
  for (const r of rules) assert.match(r, /^\.rd-glance > \.rd-sheet/, r);
  assert.match(wide, /grid-template-columns:minmax\(0,7fr\) minmax\(0,3fr\)/);
  // No Live view switch or layout state: the live graph is a plain item of the card's right column (.rd-sheet-nav),
  // so it hides with the card.
  assert.doesNotMatch(css, /data-live=/);
  assert.doesNotMatch(css, /rd-live-switch|rd-live-row/);
  assert.match(css, /\.rd-live\{cursor:pointer;/);
  // The Chat run panel keeps the live graph once it is wide enough for two columns; a narrow panel has no room for it.
  assert.match(css, /@container rd \(max-width: 959\.98px\)\{ \.rd\[data-presentation="panel"\] \.rd-live\{display:none;\} \}/);
  // The title keeps a readable width: the header row wraps the controls under it instead of squeezing it to "Merg…".
  assert.match(css, /:is\(\.rd-row1,\.hd-row1\):has\(> \.rd-bar-end\)\{flex-wrap:wrap;/);
  // 330px: the unboxed header is 50px wider than the boxed one was, so a lower basis would keep the controls beside a
  // title too narrow to read.
  assert.match(css, /:is\(\.rd-row1 > \.rd-title,\.hd-row1 > \.hd-title\)\{flex:1 1 330px;\}/);
});

test('the Away mode select is not repainted while a change posts (a ⋯ pick leaves focus on ⋯)', async () => {
  const { ctx } = await openPlan();
  const ns = doc(ctx).querySelector('#run-detail .rd-night');
  ns.disabled = true; ns.value = 'off';               // as the change handler leaves it mid-POST
  ctx.dispatch({ type: 'hello', runs: [runRow()] });   // night.override still unset
  await ctx.settle();
  assert.equal(ns.value, 'off');
  ns.disabled = false;
  ctx.dispatch({ type: 'hello', runs: [runRow()] });
  await ctx.settle();
  assert.equal(ns.value, 'auto', 'repainted again once the POST is done');
});

test('a failing check row wraps on a narrow card: the detail keeps a real width instead of shrinking under Fix (390 px)', () => {
  const css = readStyleCss();
  const rule = (sel) => (new RegExp(`^${sel.replace(/\./g, '\\.')}\\{([^}]*)\\}`, 'm').exec(css) || [])[1] || '';
  assert.match(rule('.plan-check-bad'), /flex-wrap:wrap/);
  assert.match(rule('.plan-check-detail'), /flex:1 1 \d+(?:\.\d+)?em/, 'a basis that pushes the detail to its own line');
});

