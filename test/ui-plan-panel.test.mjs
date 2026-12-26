import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { runPageOn, runPanel } from './helpers/run-page-boot.mjs';
import { readStyleCss } from '../src/core/read-style-css.mjs';
import { cssRules } from './helpers/css-rules.mjs';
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
const assertQuestionAboveTabs = (ctx) => {
  const details = doc(ctx).querySelector('#run-detail .rd-details');
  const q = details.querySelector(':scope > .rd-questions');
  assert.ok(q, 'the question lives in Details');
  assert.equal(q.previousElementSibling, details.querySelector(':scope > .rd-header'));
  assert.equal(q.nextElementSibling, details.querySelector(':scope > .rd-body'));
  assert.equal(glance(ctx).querySelector('.rd-questions'), null, 'never moved into the run card');
};
const menuLabels = (ctx) => [...doc(ctx).querySelectorAll('.wfv-menu .wfv-menu-item')].map((b) => b.querySelector('.wfv-menu-l').textContent);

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

test('a run waiting on its plan: today\'s top bar and layout, the card never folded', async () => {
  const { ctx } = await openPlan();
  const g = glance(ctx);
  assert.equal(g.dataset.shaperWait, undefined);
  assertQuestionAboveTabs(ctx);
  assert.equal(doc(ctx).querySelector('#run-detail .rd-questions').hidden, false);
  assert.equal(doc(ctx).querySelector('#run-detail .rd-night-sec'), null);
  const bar = doc(ctx).querySelector('#run-detail .rd-bar-end');
  assert.equal(bar.querySelector('.rd-bar-more').hidden, false);
  assert.deepEqual([...bar.querySelectorAll('[data-model-action]')].filter((b) => !b.hidden).map((b) => b.dataset.modelAction), ['stop']);
  assert.equal(bar.querySelector('.rd-pause').hidden, true);
  const barMore = bar.querySelector('.rd-bar-more');
  click(ctx, barMore);
  const labels = menuLabels(ctx);
  const away = labels.indexOf('As set up');
  assert.deepEqual(labels.slice(away, away + 3), ['As set up', 'Answer for me now', 'Never on this run']);
  assert.ok(labels.slice(0, away).every((l) => l === 'Save as preset' || l === 'Rerun'), labels.join(', '));
  assert.ok(!labels.includes('Terminal'), 'a wide page lists no tool');
  click(ctx, barMore);
  const rd = doc(ctx).querySelector('#run-detail > .rd');
  rd.getBoundingClientRect = () => ({ width: 700, height: 600, top: 0, left: 0, right: 700, bottom: 600 });
  click(ctx, barMore);
  assert.ok(!menuLabels(ctx).includes('Terminal'), 'a narrow full page lists no tool either: its bar shows them');
  click(ctx, barMore);
});

test('every width: the card is one column of stretched cards (run 06: no 70:30 split), no fogged graphic', () => {
  const css = readStyleCss();
  const card = cssRules(css).filter((r) => /\.rd-glance\b/.test(r.sel) && /\.rd-sheet\b/.test(r.sel));
  for (const r of card) {
    assert.doesNotMatch(r.body, /(^|;)\s*display:grid\s*(;|$)/, `${r.media} ${r.sel}`);
    assert.doesNotMatch(r.body, /(^|;)\s*align-items:center\s*(;|$)/, `${r.media} ${r.sel}`);
  }
  assert.ok(cssRules(css).some((r) => r.sel === '.rov-pair' && r.media === '' && /(^|;)\s*flex-wrap:wrap\s*(;|$)/.test(r.body)), '.rov-pair wraps');
  assert.doesNotMatch(css, /data-live=/);
  assert.doesNotMatch(css, /rd-live/, 'no .rd-live rule left');
  assert.doesNotMatch(css, /data-shaper-wait/);
  assert.doesNotMatch(css, /\.rwf\b/, 'no workflow card rule left');
  assert.match(css, /:is\(\.rd-row1,\.hd-row1\):has\(> \.rd-bar-end\)\{flex-wrap:wrap;/);
  assert.match(css, /:is\(\.rd-row1 > \.rd-title,\.hd-row1 > \.hd-title\)\{flex:1 1 330px;\}/);
});

test('the Away mode select is not repainted while a change posts (a ⋯ pick leaves focus on ⋯)', async () => {
  const { ctx } = await openPlan();
  const ns = doc(ctx).querySelector('#run-detail .rd-night');
  ns.disabled = true; ns.value = 'off';
  ctx.dispatch({ type: 'hello', runs: [runRow()] });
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

