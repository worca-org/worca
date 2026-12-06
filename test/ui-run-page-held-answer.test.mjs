// test/ui-run-page-held-answer.test.mjs — Shaper small runs, slice 8 (R-po-5: G11, G12): the run page and the run
// side panel of a run whose answer is held for another run's turn. They show one receipt line in a full sentence and no
// question frame, the head reads the held words, and the run status line stands on the step the run stopped in, as a
// paused step, never an asking one (run page restyle: the Progress card took the status block's place, so its headline,
// its row that needs you and the Now card are read here where dev's status block and stage bar were).
// Harness: the REAL app.js under jsdom, one boot for the file (test/helpers/shared-app-boot.mjs).
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { runPageOn } from './helpers/run-page-boot.mjs';
import { cssRules } from './helpers/css-rules.mjs';
import { runState, row } from './helpers/shape-working-states.mjs';
import { applyFlags } from '../ui/public/flags.mjs';
import { _resetAnswerer } from '../ui/public/answerer.mjs';
import { planStop, concernStop, gateStop } from '../src/shared/shape/run-stops.mjs';

const res = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body });
const app = useSharedApp({ before, beforeEach, after }, {
  fetchHandler: (url) => (url.startsWith('/api/run-groups') ? res(200, { groups: [] })
    : url.startsWith('/api/shape/features/') ? res(404, { error: 'unknown feature' }) : null),
});
const openRunPage = runPageOn(app);

// Run 9 ("Retry logic") stopped; its answer waits for run 7 ("Auth setup"). Each test has its own run and pipeline
// ids: app.js keeps a pipeline's slice answer for the life of the app.
const CHANGE = { kind: 'requirement', title: 'The timeout is too short', requirements: ['R-ux-4'],
  proposals: [{ id: 'R-ux-4', from: 'The 30-second timeout.', text: 'A 60-second timeout', landsAs: 'running', landsRun: 9 }] };
const ISSUES = [{ severity: 'major', title: 'Token leaks' }];
const BUILT = ['n_clarify', 'n_plan', 'n_roles', 'n_refine', 'n_tests'];

/** A stop held in Plan (the plan approval), in Build (the Implementer's concern) and in Review (the review gate). */
const HELD = Object.freeze({
  plan: {
    value: 'keep',
    pq: { id: 'plan-n_refine-2', kind: 'plan', nodeId: 'n_refine', plan: { round: 2, file: 'p.md' }, concern: CHANGE,
      stop: planStop({ run: 9, concern: CHANGE, node: 'n_refine' }) },
    state: runState({ done: ['n_clarify', 'n_plan', 'n_roles', 'n_refine'] }),
    receipt: 'Kept the 30-second timeout · R-ux-4',
  },
  build: {
    value: 'keep',
    pq: { id: 'plan-concern-n_impl-c1', kind: 'plan', nodeId: 'n_impl', plan: { round: 2, file: 'p.md' }, concern: CHANGE,
      stop: concernStop({ run: 9, concern: CHANGE, nodeId: 'n_impl' }) },
    state: runState({ done: [...BUILT, row('n_impl', 'start')] }),
    receipt: 'Kept the 30-second timeout · R-ux-4',
  },
  review: {
    value: 'another',
    pq: { id: 'gate-w9-3', kind: 'gate', wireId: 'w9', nodeId: 'n_review', deliveryNo: 3, issues: ISSUES,
      stop: gateStop({ run: 9, issues: ISSUES, fixCycles: 3, nodeId: 'n_review' }) },
    state: runState({ done: [...BUILT, 'n_impl', row('n_review', 'start')] }),
    receipt: 'Started another review cycle',
  },
});

const WORD = 'Answered · continues after run 7';
const member = (position, title, pipelineId, slice) => ({ position, title, pipelineId, ticketId: null, status: 'running',
  pr: null, ticket: null, adhoc: false, after: null, slice: { index: position, kind: null, waitsFor: [], buildsOn: [], ...slice } });

/**
 * Open run 9 on its run page or in the run side panel (`panel`), with the flag on and its stop open; `hold()` makes the
 * server hold the answer, as the two frames that follow it do. `held: true` opens with the answer already held.
 */
async function openStopRun(name, { panel = false, held = false, plain = false, shaping = false } = {}) {
  const f = HELD[name];
  const runId = app.uid('run-held-');
  const pid = app.uid('p-held-');
  const openStop = { reason: f.pq.stop.reason, held: false };
  const heldStop = { reason: f.pq.stop.reason, held: true, value: f.value, after: 7 };
  let stop = held ? heldStop : openStop;
  const groups = () => ({ groups: [{ id: 'feat-1', kind: 'feature', title: 'Charts', smallRuns: true, projectKey: null,
    planning: null, cost: { usd: 0, byPipeline: {} }, members: [
      member(7, 'R-po-1 · Auth setup', `${pid}-seven`, { state: 'running' }),
      member(9, 'R-po-3 · Retry logic', pid, { state: 'approval', stop }),
    ] }] });
  if (plain) _resetAnswerer();
  const ctx = await openRunPage({ fetchHandler: (url) => {
    if (url.startsWith('/api/run-groups')) return res(200, groups());
    if (url === `/api/shape/pipelines/${pid}/slice`) return res(200, { featureId: 'feat-1', index: 9, stop });
    if (plain && url === '/api/answerer') return res(200, { lead: 'product' });
    return null;
  } });
  const doc = ctx.window.document;
  applyFlags({ shaperSmallRuns: true }, doc);
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({ type: 'hello', runs: [{ runId, pipelineId: pid, title: 'R-po-3 · Retry logic', projectDir: '/tmp/p',
    status: 'running', kind: 'run', startedAt: '2026-11-21T10:00:00Z', pendingQuestion: f.pq }] });
  ctx.dispatch({ type: 'state', runId, ...f.state, id: pid, ...(shaping ? { shaping: { approved: true } } : {}) });
  ctx.dispatch({ type: 'run-groups-changed' });
  ctx.go(panel ? `chat/new/run/${runId}` : `running/${runId}`);
  await ctx.settle(10);
  const screen = doc.querySelector(panel ? '[data-chat-panel] .crp-host > .rd' : '#run-detail');
  assert.ok(screen, 'the run screen');
  const head = () => ({
    lead: screen.querySelector('.rd-glance .rov-lead'),                     // the Progress card
    bar: screen.querySelector('.rd-glance .rov-lead > .rov-line > .rl'),    // its run status line
    line: screen.querySelector('.run-state-line'),
  });
  return {
    ctx, doc, screen, head, receipt: f.receipt,
    q: () => screen.querySelector('.qpanel'),
    current: () => (head().bar?.querySelector('.rl-pill.is-cur')?.title || '').split(' · ')[0] || null,
    async hold() {
      stop = heldStop;
      ctx.dispatch({ type: 'shape-feature', id: 'feat-1' });
      ctx.dispatch({ type: 'run-groups-changed' });
      await ctx.settle(10);
    },
    async refuse(reason) {
      stop = { ...openStop, refused: reason };
      ctx.dispatch({ type: 'shape-feature', id: 'feat-1' });
      ctx.dispatch({ type: 'run-groups-changed' });
      await ctx.settle(10);
    },
    off: () => applyFlags({ shaperSmallRuns: false }, doc),
  };
}

/** What `el` shows: its text without its hidden parts (a hidden row keeps its last words). */
const shownText = (el) => {
  const copy = el.cloneNode(true);
  for (const h of copy.querySelectorAll('[hidden]')) h.remove();
  return copy.textContent;
};

/** The panel of a held answer: its one receipt row and nothing of a question frame. */
function assertReceiptOnly(q, receipt, where) {
  assert.ok(q, `${where}: the panel`);
  assert.equal(q.querySelectorAll('li.chat-rc-log-row').length, 1, `${where}: one receipt line`);
  const text = q.querySelector('li.chat-rc-log-row .chat-rc-log-text').textContent;
  assert.equal(text, receipt, `${where}: the full sentence`);
  assert.doesNotMatch(q.textContent, /\bkeep\b|decided by you/, `${where}: never the bare option word`);
  assert.equal(q.querySelectorAll('.qpanel-head, .step-head, .qopt, button').length, 0, `${where}: no question frame`);
  assert.equal(q.dataset.held, '', `${where}: the panel carries data-held`);
  assert.equal(q.children.length, 1, `${where}: the list is the panel's only child`);
  const log = q.firstElementChild;
  assert.ok(log.matches('ol.chat-rc-log'), `${where}: the step log`);
  assert.equal(log.getAttribute('aria-label'), 'Steps', `${where}: a screen reader reads it as the steps list`);
  assert.ok(log.textContent.includes(receipt), where);
}

test('G12: an answered question renders one receipt line reading "Kept …" (never the bare "keep") and no question frame element', async () => {
  const r = await openStopRun('plan');
  try {
    assert.ok(r.q().querySelector('.qpanel-head'), 'the fixture: the open stop is framed');
    assert.ok(r.q().querySelectorAll('button').length > 0, 'the fixture: the open stop is answerable');
    await r.hold();
    assertReceiptOnly(r.q(), r.receipt, 'run page');
    assert.match(r.q().querySelector('.chat-rc-log-text').textContent, /^Kept /);
  } finally { r.off(); }
});

test('G12: the run side panel shows the same one receipt line and no question frame', async () => {
  const r = await openStopRun('plan', { panel: true, held: true });
  try {
    assert.equal(r.screen.dataset.presentation, 'panel');
    assertReceiptOnly(r.q(), r.receipt, 'side panel');
  } finally { r.off(); }
});

for (const [name, step] of [['plan', 'refiner'], ['build', 'implementer'], ['review', 'reviewer']]) {
  test(`G11: a held run's status line has no pulse and no asking step, and stays on the step it will continue in (held in ${name})`, async () => {
    const r = await openStopRun(name);
    try {
      assert.equal(r.current(), step, 'the fixture: the open stop\'s step');
      assert.equal(r.head().bar.dataset.tone, 'asking', 'an open stop\'s line asks');
      await r.hold();
      const { lead, bar, line } = r.head();
      assert.equal(bar.parentElement.hidden, false, 'the line is drawn');
      assert.equal(bar.dataset.tone, 'paused', 'no open question on the line');
      assert.equal(bar.querySelector('.is-pulse'), null);
      assert.equal(bar.querySelectorAll('.rl-pill.is-cur').length, 1);
      assert.equal(r.current(), step, 'the held answer does not move the step');
      assert.equal(bar.querySelector('.rl-pill.is-cur').title, `${step} · paused`);
      // The head reads the held words, in the header and as the card's headline, on a dot that does not pulse.
      assert.equal(lead.querySelector('.rov-headline').textContent, WORD);
      assert.equal(lead.dataset.tone, 'paused');
      assert.equal(line.dataset.text, WORD);
      assert.equal(lead.querySelectorAll('.status-dot.is-pulse').length + line.querySelectorAll('.status-dot.is-pulse').length, 0);
      assert.ok(line.querySelector('.status-dot').classList.contains('is-dashed-ring'), 'the dashed ring');
      assert.equal(lead.querySelector(':scope > .rov-need').hidden, true, 'no row that needs you');
      assert.doesNotMatch(`${shownText(lead)} ${line.textContent}`, /waiting for you|needs you|\basking\b|(?<!continues )after run 7/i);
      for (const el of r.screen.querySelectorAll('.rov-lead [title], .rov-lead [aria-label], .run-state-line, .run-state-line [title], .run-state-line [aria-label]')) {
        if (el.closest('[hidden]')) continue;
        for (const text of [el.getAttribute('title'), el.getAttribute('aria-label')]) {
          if (text && /after run 7/.test(text)) assert.match(text, /continues after run 7/, 'no bare "after run 7" left in a title or name');
          if (text && el.closest('.rov-lead')) assert.doesNotMatch(text, /\basking\b|needs you/i, 'no asking step or dot left in the card');
        }
      }
      assertReceiptOnly(r.q(), r.receipt, `held in ${name}`);
      // The review's fit-2-1: the Overview never calls a held answer an open question. The Now card reads as a parked
      // run's (hidden when no step was in flight).
      const now = r.screen.querySelector('.rov-pair > .rov-now');
      assert.ok(now, 'the Now card');
      if (!now.hidden) {
        assert.equal(now.querySelector('.rov-title').textContent, 'Paused here');
        assert.doesNotMatch(now.textContent, /asking/i);
        assert.equal(now.querySelector('.status-dot[data-state="ask"]'), null);
      }
      assert.equal(now.hidden, name === 'plan', 'the plan stop has no step in flight');
    } finally { r.off(); }
  });
}

// The review's requirements-1-1: a shaped run waiting on its plan folds the status card away (D30, shape-it.css
// `.rd-glance[data-shaper-wait] > .rd-sheet`). A held answer is one receipt line, not a question, so the card and its
// line stay on screen.
test('G11: a shaped run\'s held plan answer keeps the status card and its line (no Shaper wait fold)', async () => {
  for (const panel of [false, true]) {
    const r = await openStopRun('plan', { shaping: true, panel });
    const where = panel ? 'side panel' : 'run page';
    try {
      const glance = () => r.screen.querySelector('.rd-glance');
      assert.equal(glance().dataset.shaperWait, 'plan', `${where}, the fixture: an open plan stop folds the card`);
      await r.hold();
      assertReceiptOnly(r.q(), r.receipt, where);
      assert.equal(glance().dataset.shaperWait, undefined, `${where}: no fold over a held answer`);
      assert.equal(r.head().bar.parentElement.hidden, false, `${where}: the line is drawn`);
      assert.equal(r.head().bar.dataset.tone, 'paused', `${where}: and asks nothing`);
      await r.refuse('runs 2 and 3 clash in src/a.mjs');
      assert.equal(glance().dataset.shaperWait, 'plan', `${where}: a refused answer is a question again, folded as before`);
    } finally { r.off(); }
  }
});

test('G11: a held answer refused at delivery reopens the stop, framed as before, with no data-held', async () => {
  const r = await openStopRun('review', { held: true });
  try {
    await r.refuse('runs 2 and 3 clash in src/a.mjs');
    assert.equal(r.q().dataset.held, undefined);
    assert.ok(r.q().querySelector('.qpanel-head'), 'the frame is back');
    assert.equal(r.q().querySelectorAll('.stopa-main').length, 1, 'the stop is answerable again');
  } finally { r.off(); }
});

const sheet = (name) => cssRules(readFileSync(new URL(`../ui/public/runs/${name}`, import.meta.url), 'utf8'));

test('G12 styles: .qpanel[data-held] has no wash, no border and no padding', () => {
  const rules = sheet('questions-panel.css').filter((r) => /\.qpanel\[data-held\]/.test(r.sel) && !r.media);
  assert.ok(rules.length, 'a .qpanel[data-held] rule');
  const body = rules.map((r) => r.body).join(';');
  assert.match(body, /(?:^|;)\s*background(?:-color)?\s*:\s*(?:none|transparent)\s*(?:;|$)/, 'no wash');
  assert.match(body, /(?:^|;)\s*border(?:-width)?\s*:\s*(?:0|none)\s*(?:;|$)/, 'no border');
  assert.match(body, /(?:^|;)\s*padding\s*:\s*0\s*(?:;|$)/, 'no padding');
});

test('G11 styles: a still bar\'s fill has no transition, and under reduced motion the fill stays still', () => {
  const rules = sheet('running-detail-bar.css');
  const still = rules.find((r) => !r.media && /\.run-prog\[data-still="on"\] \.run-prog-fill/.test(r.sel));
  assert.ok(still, 'a data-still rule');
  assert.match(still.body, /transition\s*:\s*none/);
  const reduced = rules.find((r) => /prefers-reduced-motion:\s*reduce/.test(r.media) && r.sel.split(',').some((s) => s.trim() === '.run-prog-fill'));
  assert.ok(reduced, 'the reduced-motion rule still lists .run-prog-fill');
  assert.match(reduced.body, /transition\s*:\s*none/);
});

// Last: the plain-register lead stays with the app once read.
test('G11 plain wording: the held head names the run it continues after by its title, and the receipt shows no id', async () => {
  const r = await openStopRun('plan', { held: true, plain: true });
  try {
    await r.ctx.settle(10);
    const { lead, line, bar } = r.head();
    assert.equal(lead.querySelector('.rov-headline').textContent, 'Answered · continues after Auth setup');
    assert.equal(line.dataset.text, 'Answered · continues after Auth setup');
    assert.doesNotMatch(`${lead.querySelector('.rov-headline').textContent} ${bar.querySelector('.rl-say').textContent} ${line.textContent}`, /R-[a-z]+-\d+|run 7/);
    assert.equal(bar.dataset.tone, 'paused');
    assertReceiptOnly(r.q(), 'Kept the 30-second timeout', 'plain');
  } finally { r.off(); _resetAnswerer(); }
});
