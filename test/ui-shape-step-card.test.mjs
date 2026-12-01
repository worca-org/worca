// test/ui-shape-step-card.test.mjs — the one chrome every Shaper step card shares (shaper-cards D2–D4, D12, D13, D15):
// kind chips, titles, the gate and recovery cards that bind their own buttons, and stepSender's failure rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { readStyleCss } from '../src/core/read-style-css.mjs';
import { SEND_FAILED, answerFieldOpen, smallRunsAsk, stepChip, stepTitle, stepKind, isStepCard, isRequirementsAsk, stepSender, stepHead, renderGateCard, renderRecoveryCard, questionFocusTarget, plainAsk, plainFormDrawn }
  from '../ui/public/shape/step-card.mjs';
import { gateStop, planStop, concernStop } from '../src/shared/shape/run-stops.mjs';

const doc = new JSDOM('<!doctype html><body></body>').window.document;
const flush = () => new Promise((r) => setTimeout(r, 0));

const PLAN = { id: 'p1', kind: 'plan', plan: { round: 1 } };
const SPLIT = { id: 'o1', kind: 'plan', plan: { round: 1, outline: { why: '', slices: [] } } };
const GATE = { id: 'g1', kind: 'gate', issues: [{ severity: 'major', title: 'Flaky test', detail: 'retries', location: 'a.mjs:3' }] };
const recovery = (options) => ({ id: 'r1', kind: 'recovery', recovery: { cls: 'auth', message: 'token expired', options } });
const CLARIFY = { id: 'c1', kind: 'questions', questions: [] };
const SHAPING = { shaping: { rounds: [] } };

test('stepChip: Plan · run k once the run belongs to a split feature, else the kind\'s chip', () => {
  assert.equal(stepChip(PLAN, { shaping: { feature: { id: 'f', index: 2, total: 3 } } }), 'Plan · run 2');
  assert.equal(stepChip(PLAN, { shaping: { feature: { id: 'f', index: 1, total: 3 } } }), 'Plan · run 1');
  assert.equal(stepChip(PLAN, SHAPING), 'Plan');
  assert.equal(stepChip(PLAN, null), 'Plan');
  assert.equal(stepChip(SPLIT, { shaping: { feature: { id: 'f', index: 1, total: 3 } } }), 'Runs');
  assert.equal(stepChip(GATE, {}), 'Gate');
  assert.equal(stepChip(recovery([]), {}), 'Recovery');
  assert.equal(stepChip(CLARIFY, SHAPING), 'Clarify');
});

test('stepTitle and stepKind name each step', () => {
  assert.equal(stepKind(SPLIT), 'outline');
  assert.equal(stepKind(PLAN), 'plan');
  assert.equal(stepTitle(CLARIFY), 'A few questions before the plan');
  assert.equal(stepTitle(PLAN), 'Your turn: approve the plan');
  assert.equal(stepTitle(SPLIT), 'Your turn: approve the runs');
  assert.equal(stepTitle(GATE, 'Review'), 'Review needs a decision');
  assert.equal(stepTitle(GATE), 'A decision is needed');
  assert.equal(stepTitle(recovery([]), 'Build'), 'Build failed');
  assert.equal(stepTitle(recovery([])), 'A step failed');
  assert.equal(stepTitle({ id: 'f', kind: 'form' }), '');
});

test('isStepCard: plan, gate and recovery always; Clarify only for a shaping run with the gate on', () => {
  assert.equal(isStepCard(PLAN, {}, false), true);
  assert.equal(isStepCard(GATE, {}, false), true);
  assert.equal(isStepCard(recovery([]), {}, false), true);
  assert.equal(isStepCard(CLARIFY, SHAPING, true), true);
  assert.equal(isStepCard(CLARIFY, SHAPING, false), false);
  assert.equal(isStepCard(CLARIFY, {}, true), false, 'a non-shaping Clarify');
  assert.equal(isStepCard({ id: 'f', kind: 'form' }, SHAPING, true), false);
});

test('stepHead: the metrics card head, title + kind chip', () => {
  const head = stepHead(doc, 'Your turn: approve the plan', 'Plan');
  assert.ok(head.classList.contains('ask-mcard-head'));
  assert.equal(head.querySelector('.ask-mcard-title').textContent, 'Your turn: approve the plan');
  assert.equal(head.querySelector('.ask-mcard-kind').textContent, 'Plan');
});

function mount(render, pq, submit = async () => true) {
  const parent = doc.createElement('div');
  const panel = doc.createElement('div');
  panel.className = 'qpanel';
  parent.appendChild(panel);
  doc.body.appendChild(parent);
  const posts = [];
  const parentClicks = [];
  parent.addEventListener('click', () => parentClicks.push(1));
  render(panel, pq, { doc, title: 'Review needs a decision', chip: 'Gate', wireCopy: ' on A → B (w1)', tagLevel: (el, l) => { el.dataset.minLevel = l; },
    submit: (p) => { posts.push(p); return submit(p); } });
  return { panel, posts, parentClicks, $: (s) => panel.querySelector(s), $$: (s) => [...panel.querySelectorAll(s)] };
}

test('the gate card: head, intro twins, issues, and its own Accept as is / Run another cycle (A14)', async () => {
  const { $, $$, posts, parentClicks } = mount(renderGateCard, GATE);
  assert.equal($('.ask-mcard-kind').textContent, 'Gate');
  assert.equal($('.ask-mcard-title').textContent, 'Review needs a decision');
  assert.match($$('.gate-intro')[0].textContent, /reached its limit on A → B \(w1\) with open issues/);
  assert.equal($$('.gate-intro')[0].dataset.minLevel, 'advanced');
  assert.equal($$('.gate-intro')[1].dataset.maxLevel, 'simple');
  assert.equal($$('.issues .issue.sev-major').length, 1);
  assert.equal($('.issue-loc').textContent, 'a.mjs:3');
  assert.deepEqual($$('.qpanel-foot button').map((b) => b.textContent), ['Accept as is', 'Run another cycle']);
  assert.ok($('.gate-continue').classList.contains('btn-quiet'));
  assert.ok($('.gate-another').classList.contains('btn-primary'));
  assert.equal($$('.qpanel-foot').length, 1, 'the Simple-mode twin reads the same two buttons');
  assert.match($$('.gate-intro')[0].textContent, /Run another cycle to keep iterating, or accept the result as is\./);
  $('.gate-continue').click();
  await flush();
  $('.gate-another').click();
  await flush();
  assert.deepEqual(posts, [{ decision: 'continue' }, { decision: 'another' }]);
  assert.equal(parentClicks.length, 0, 'the click never reaches a host delegate');
});

test('the recovery card shows Abort when the options name abort, else Pause — never both', async () => {
  const a = mount(renderRecoveryCard, recovery([{ id: 'retry' }, { id: 'abort' }]));
  assert.deepEqual(a.$$('.qpanel-foot button').map((b) => b.textContent), ['Abort', 'Retry']);
  assert.equal(a.$('.recovery-pause'), null);
  assert.match(a.$('.issue-detail').textContent, /token expired/);
  a.$('.recovery-abort').click();
  await flush();
  assert.deepEqual(a.posts, [{ decision: 'abort' }]);
  assert.equal(a.parentClicks.length, 0);

  const p = mount(renderRecoveryCard, recovery([{ id: 'retry' }, { id: 'pause' }]));
  assert.deepEqual(p.$$('.qpanel-foot button').map((b) => b.textContent), ['Pause', 'Retry']);
  assert.equal(p.$('.recovery-abort'), null);
  p.$('.recovery-pause').click();
  await flush();
  p.$('.recovery-retry').click();
  await flush();
  assert.deepEqual(p.posts, [{ decision: 'pause' }, { decision: 'retry' }]);

  const old = mount(renderRecoveryCard, recovery(undefined));
  assert.deepEqual(old.$$('.qpanel-foot button').map((b) => b.textContent), ['Pause', 'Retry']);
});

test('the recovery card keeps the network note', () => {
  const pq = recovery([{ id: 'retry' }, { id: 'pause' }]);
  pq.recovery.network = { host: 'api.example.com', until: Date.now() + 60_000 };
  const { $ } = mount(renderRecoveryCard, pq);
  assert.match($('.recovery-network').textContent, /api\.example\.com is unreachable/);
});

function sender(submit) {
  const err = doc.createElement('div');
  err.hidden = true;
  const btn = doc.createElement('button');
  doc.body.append(btn, err);
  return { err, btn, send: stepSender({ doc, submit }, err) };
}

test('stepSender: a reason string reads "Not sent: …"; false reads SEND_FAILED; true hides the line', async () => {
  const s = sender(async () => 'this question is no longer pending');
  assert.equal(await s.send({ decision: 'approve' }), false);
  assert.equal(s.err.hidden, false);
  assert.equal(s.err.textContent, 'Not sent: this question is no longer pending');

  const f = sender(async () => false);
  await f.send({});
  assert.equal(f.err.textContent, SEND_FAILED);

  const ok = sender(async () => true);
  assert.equal(await ok.send({}), true);
  assert.equal(ok.err.hidden, true);
});

test('stepSender: a synchronous throw shows SEND_FAILED and the next click is accepted', async () => {
  let n = 0;
  const s = sender(() => { n += 1; if (n === 1) throw new Error('boom'); return Promise.resolve(true); });
  assert.equal(await s.send({}), false);
  assert.equal(s.err.textContent, SEND_FAILED);
  assert.equal(await s.send({}), true);
  assert.equal(n, 2);
});

test('stepSender: a second click while busy posts nothing', async () => {
  let release;
  const calls = [];
  const s = sender((p) => { calls.push(p); return new Promise((r) => { release = r; }); });
  const first = s.send({ a: 1 });
  assert.equal(await s.send({ a: 2 }), false);
  release(true);
  assert.equal(await first, true);
  assert.deepEqual(calls, [{ a: 1 }]);
});

test('stepSender: a 422 that already painted the line keeps it', async () => {
  const s = sender(async () => { s.err.hidden = false; s.err.textContent = 'feedback: too short'; return false; });
  await s.send({});
  assert.equal(s.err.textContent, 'feedback: too short');
});

// Chromium blurs a focused button when it is disabled (focus-after-disable); jsdom does not, so mimic it.
function blurOnDisable(btn) {
  const proto = Object.getPrototypeOf(btn);
  const desc = Object.getOwnPropertyDescriptor(proto, 'disabled') || Object.getOwnPropertyDescriptor(Object.getPrototypeOf(proto), 'disabled');
  Object.defineProperty(btn, 'disabled', {
    configurable: true,
    get() { return desc.get.call(this); },
    set(v) { desc.set.call(this, v); if (v) this.blur(); },
  });
}

test('after a failed send the pressed button has the focus again', async () => {
  const { $, panel } = mount(renderGateCard, GATE, async () => {
    for (const b of panel.querySelectorAll('button')) b.disabled = true;     // setPanelBusy(r, true)
    await flush();
    for (const b of panel.querySelectorAll('button')) b.disabled = false;    // the failure re-enables
    return 'the server answered 500';
  });
  const another = $('.gate-another');
  blurOnDisable(another);
  another.focus();
  another.click();
  await flush(); await flush();
  assert.equal($('.plan-err').textContent, 'Not sent: the server answered 500');
  assert.equal(doc.activeElement, another);
});

test('the step head is the only title in every host: the old .qpanel-head is hidden on the chat card, run page and feature page (style.css)', async () => {
  const { readFile } = await import('node:fs/promises');
  const css = await readStyleCss();
  assert.match(css, /\.chat-rc-q \.qpanel-head\{display:none;\}/);
  assert.match(css, /\.rd-details > \.rd-questions \.qpanel-head\{display:none;\}/);   // the question sits above the tabs
  assert.match(css, /\.shape-feature-ask \.qpanel:has\(\.step-head\) \.qpanel-head\{display:none;\}/);
});

test('run 4 D4: a waiting card takes the focus on its primary, never on a row ⋯', () => {
  const { window: w } = new JSDOM(`<div id="h"><div class="qpanel"><ol><li><button class="outline-row-more" aria-haspopup="menu">⋯</button></li></ol>
    <div class="plan-actions"><button class="plan-ask-changes">Ask for changes</button><button class="btn-primary outline-approve">Approve 2 runs</button></div></div></div>
    <div id="c"><div class="qpanel"><button class="qopt">Postgres</button><button class="btn-go">Answer</button></div></div>`);
  const d = w.document;
  assert.equal(questionFocusTarget(d.getElementById('h')).textContent, 'Approve 2 runs');
  assert.equal(questionFocusTarget(d.getElementById('c')).textContent, 'Postgres', 'a Clarify card: its first option');
  assert.equal(questionFocusTarget(null), null);
  const m = new JSDOM('<div id="m"><div class="qpanel"><button aria-haspopup="menu" tabindex="0">⋯</button><div tabindex="0" id="t">row</div></div></div>').window.document;
  assert.equal(questionFocusTarget(m.getElementById('m')).id, 't', 'a menu trigger with a tabindex is skipped too');
});

test('U10: a requirements ask (plan.criteria or plan.error) is titled "Your turn: agree the requirements", chipped Requirements, and still a plan kind', () => {
  const REQ = { id: 'r1', kind: 'plan', plan: { round: 1, criteria: { ok: true, passed: 1, total: 1, items: [], criteria: [] }, decisions: [] } };
  const ERR = { id: 'r2', kind: 'plan', plan: { round: 1, error: { message: 'boom' } } };
  for (const pq of [REQ, ERR]) {
    assert.equal(isRequirementsAsk(pq), true);
    assert.equal(stepKind(pq), 'plan');
    assert.equal(stepTitle(pq), 'Your turn: agree the requirements');
    assert.equal(stepChip(pq, { shaping: { feature: { id: 'f', index: 2, total: 3 } } }), 'Requirements');
    assert.equal(isStepCard(pq, null, false), true);
  }
  for (const pq of [PLAN, SPLIT, GATE, CLARIFY, null]) assert.equal(isRequirementsAsk(pq), false);
  assert.equal(stepTitle(PLAN), 'Your turn: approve the plan');
  assert.equal(stepChip(PLAN, SHAPING), 'Plan');
});

test('B2: the care ask is a step card: chip Start, title "Your turn: how much care?"', () => {
  const CARE = { id: 'care-1', kind: 'care', care: { pick: { position: 'balanced' } } };
  assert.equal(isStepCard(CARE, {}, false), true);
  assert.equal(stepChip(CARE, {}), 'Start');
  assert.equal(stepTitle(CARE), 'Your turn: how much care?');
  assert.equal(stepKind(CARE), 'care');
});

test('Effort: the care ask\'s title is "Your turn: pick the effort" with the flag on, today\'s with it off', () => {
  const CARE = { id: 'care-1', kind: 'care', care: { pick: { position: 'balanced' } } };
  const had = Object.hasOwn(globalThis, 'document');
  const prev = globalThis.document;
  try {
    // stepTitle takes no document: it reads the page's.
    globalThis.document = new JSDOM('<!doctype html><html data-flags="shaperSmallRuns"><body></body></html>').window.document;
    assert.equal(stepTitle(CARE), 'Your turn: pick the effort');
    assert.equal(stepChip(CARE, {}), 'Start');
    globalThis.document = new JSDOM('<!doctype html><body></body>').window.document;
    assert.equal(stepTitle(CARE), 'Your turn: how much care?');
  } finally { if (had) globalThis.document = prev; else delete globalThis.document; }
});

test('smallRunsAsk: the small-runs marker is read from the open ask alone (Care, or a plan stamped smallRuns)', () => {
  assert.equal(smallRunsAsk({ kind: 'care' }), true);
  assert.equal(smallRunsAsk({ kind: 'plan', plan: { smallRuns: true } }), true);
  assert.equal(smallRunsAsk({ kind: 'plan', plan: {} }), false);
  assert.equal(smallRunsAsk({ kind: 'clarify', questions: [] }), false);
  assert.equal(smallRunsAsk(null), false);
  assert.equal(smallRunsAsk(undefined), false);
});

test('C1: the prototype chip and titles; a prototype ask is a step card and a small-runs ask', () => {
  const pq = (moment) => ({ id: 'proto-1', kind: 'prototype', prototype: { moment } });
  assert.equal(stepChip(pq('offered'), {}), 'Prototype');
  assert.equal(isStepCard(pq('offered'), {}, false), true);
  assert.equal(smallRunsAsk(pq('built')), true);
  assert.deepEqual(['offered', 'built', 'remark', 'failed'].map((m) => stepTitle(pq(m))),
    ['Prototype the screens first?', 'Your turn: look, remark, confirm', 'Change the requirement?', 'The prototype did not build']);
});

// ── Small runs C3 (D11–D13): a stop is one question on the card, its findings only in the panel ──────────────────
const G_STOP = { ...GATE, id: 'gate-w9-3', stop: gateStop({ run: 8, issues: GATE.issues, fixCycles: 3, nodeId: 'n_review' }) };
const P_STOP = { id: 'plan-n_refine-2', kind: 'plan', plan: { round: 2, check: { ok: false, passed: 3, total: 5, items: [{ label: 'Has tests', pass: false, detail: 'none' }, { label: 'Ok', pass: true }] } },
  stop: planStop({ run: 4, check: { ok: false, passed: 3, total: 5, items: [] } }) };
const C_STOP = { id: 'plan-concern-n_impl-c2', kind: 'plan', concern: { title: 'Use the DB' }, plan: { round: 2 },
  stop: concernStop({ run: 5, concern: { title: 'Use the DB' }, decidedBefore: true }) };
function mountStop(pq, extra = {}, submit = async () => true) {
  const parent = doc.createElement('div');
  const panel = doc.createElement('div');
  panel.className = 'qpanel';
  parent.appendChild(panel);
  doc.body.appendChild(parent);
  const posts = [];
  renderGateCard(panel, pq, { doc, title: stepTitle(pq), chip: stepChip(pq), tagLevel: () => {}, submit: (p) => { posts.push(p); return submit(p); }, ...extra });
  return { panel, posts, $: (s) => panel.querySelector(s), $$: (s) => [...panel.querySelectorAll(s)] };
}
const runCount = (panel) => {
  // Per text node: the log row's run span and text sit side by side, so the whole textContent reads "Run 8another …".
  const walk = panel.ownerDocument.createTreeWalker(panel, 4);
  let n = 0;
  for (let t = walk.nextNode(); t; t = walk.nextNode()) n += (t.data.match(/Run 8\b/g) || []).length;
  return n;
};

test('C3: a stop title is its head and its chip names no run, for a gate and a plan stop', () => {
  assert.equal(stepTitle(G_STOP, 'Review'), 'Run 8 · Code review objects');
  assert.equal(stepChip(G_STOP, { shaping: { feature: { id: 'f', index: 8 } } }), 'Gate');
  assert.equal(stepTitle(P_STOP), 'Run 4 · the plan check did not pass');
  assert.equal(stepChip(P_STOP, { shaping: { feature: { id: 'f', index: 4 } } }), 'Plan');
  assert.ok(smallRunsAsk(G_STOP));
});

test('C3: the stop card: one primary naming the pick, two option rows with sub, the pick preset and recommended, focus on the primary', () => {
  for (const pq of [G_STOP, P_STOP, C_STOP]) {
    const { panel, $, $$ } = mountStop(pq);
    const prim = $$('.btn-primary');
    assert.equal(prim.length, 1, pq.id);
    const pick = pq.stop.options.find((o) => o.value === pq.stop.pick);
    assert.equal(prim[0].textContent, pick.go);
    assert.equal($$('.qopt').length, 2);
    assert.equal($$('.chat-q-opt-sub').length, 2);
    assert.deepEqual($$('.qopt[data-preset="1"]').map((t) => t.dataset.value), [pq.stop.pick]);
    assert.deepEqual($$('.qopt .qrec').map((r) => r.closest('.qopt').dataset.value), [pq.stop.pick]);
    assert.equal(questionFocusTarget(panel), prim[0]);
    const other = $$('.qopt').find((t) => t.dataset.value !== pq.stop.pick);
    other.click();
    assert.equal(prim[0].textContent, pq.stop.options.find((o) => o.value === other.dataset.value).go);
    assert.equal($('.qanswered').textContent, '1 of 1 answered');
  }
});

test('C3: picking Accept as is posts continue; the card says run, finding and cycles once', async () => {
  const { panel, $, $$, posts } = mountStop(G_STOP);
  assert.equal(runCount(panel), 1);
  assert.equal((panel.textContent.match(/3 fix cycles/g) || []).length, 1);
  assert.equal((panel.textContent.match(/Code review: Flaky test/g) || []).length, 1, 'who objects to what, once');
  $$('.qopt').find((t) => t.dataset.value === 'continue').click();
  $('.btn-primary').click();
  await flush();
  assert.deepEqual(posts, [{ decision: 'continue' }]);
});

test('C3: a refused answer re-enables the tiles and primary and shows the reason once', async () => {
  const { $, $$ } = mountStop(G_STOP, {}, async () => 'not one of the options');
  $('.btn-primary').click();
  await flush(); await flush();
  const err = $('.chat-rc-q-err');
  assert.equal(err.hidden, false);
  assert.equal(err.textContent, 'Not sent: not one of the options');
  assert.equal($$('.chat-rc-q-err:not([hidden])').length, 1);
  assert.ok($$('.qopt').every((t) => !t.disabled));
  assert.equal($('.btn-primary').disabled, false);
});

test('C3: a held answer draws the one answered line as a finished-step row: no head, chip, box or control', () => {
  const { $$, panel } = mountStop(G_STOP, { held: { value: 'another' } });
  assert.equal($$('button').length, 0);
  assert.equal($$('.step-head, .ask-mcard-head, .ask-mcard-chip').length, 0, 'no head and no chip');
  assert.equal($$('.chat-rc-receipt').length, 0, 'no receipt box');
  const rows = $$('ol.chat-rc-log > li.chat-rc-log-row');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].querySelector('.chat-rc-log-run').textContent, 'Run 8');
  assert.equal(rows[0].querySelector('.chat-rc-log-text').textContent, 'Started another review cycle', 'the answer as a full sentence');
  assert.doesNotMatch(panel.textContent, /decided by you/);
  assert.equal(runCount(panel), 1, 'the row is the only "Run 8" in the stop area');
});

// ── Shaper small runs slice 8 (R-po-5, G12, D4, D5): a held answer is one receipt line, in a full sentence ─────────
/** A stop of run 8 whose requirement has an agreed text. */
const K_STOP = { id: 'plan-concern-n_impl-k1', kind: 'plan', concern: { title: 'Too short' }, plan: { round: 2 },
  stop: concernStop({ run: 8, nodeId: 'n_impl', concern: { kind: 'requirement', title: 'Too short', requirements: ['R-ux-4'],
    proposals: [{ id: 'R-ux-4', from: 'The 30-second timeout.', text: 'A 60-second timeout', landsAs: 'running', landsRun: 8 }] } }) };
/** The panel as app.js renderQpanel hands it over: its head already built. */
function mountHeld(pq, extra) {
  const panel = doc.createElement('div');
  panel.className = 'qpanel';
  const head = panel.appendChild(doc.createElement('div'));
  head.className = 'qpanel-head';
  doc.body.appendChild(panel);
  renderGateCard(panel, pq, { doc, title: stepTitle(pq), chip: stepChip(pq), tagLevel: () => {}, submit: async () => true, ...extra });
  return panel;
}

test('s8 G12: a held keep reads "Kept …", never the bare "keep"; plain wording drops the id', () => {
  for (const [plain, want] of [[false, 'Kept the 30-second timeout · R-ux-4'], [true, 'Kept the 30-second timeout']]) {
    const { $$, panel } = mountStop(K_STOP, { held: { value: 'keep' }, plain });
    assert.deepEqual($$('ol.chat-rc-log > li.chat-rc-log-row .chat-rc-log-text').map((e) => e.textContent), [want], `plain ${plain}`);
    assert.doesNotMatch(panel.textContent, /\bkeep\b|decided by you/, `plain ${plain}`);
  }
});

test('s8 G12: on the run page and side panel a held answer leaves the panel with the step list alone, marked data-held', () => {
  for (const extra of [{ runPage: true }, { runPage: true, describe: true, findings: true }]) {
    const panel = mountHeld(K_STOP, { ...extra, held: { value: 'keep' } });
    assert.equal(panel.children.length, 1, 'the head renderQpanel built is gone');
    assert.ok(panel.firstElementChild.matches('ol.chat-rc-log'));
    assert.equal(panel.firstElementChild.getAttribute('aria-label'), 'Steps');
    assert.equal(panel.dataset.held, '');
    assert.equal(panel.querySelectorAll('li.chat-rc-log-row').length, 1);
    assert.equal(panel.querySelector('.chat-rc-log-text').textContent, 'Kept the 30-second timeout · R-ux-4');
    assert.equal(panel.querySelectorAll('.qpanel-head, .step-head, .qopt, button').length, 0);
  }
});

test('s8 G12: the Chat card (no runPage) keeps its card: the row, and no data-held', () => {
  const panel = mountHeld(K_STOP, { held: { value: 'keep' } });
  assert.equal(panel.querySelector('.chat-rc-log-text').textContent, 'Kept the 30-second timeout · R-ux-4');
  assert.equal(panel.dataset.held, undefined);
  assert.ok(panel.querySelector(':scope > .qpanel-head'), 'its own frame is left alone');
});

test('s8: an open stop and a held value that is no option of the stop carry no data-held', () => {
  for (const extra of [{ runPage: true }, { runPage: true, held: { value: 'nope' } }]) {
    const panel = mountHeld(K_STOP, extra);
    assert.equal(panel.dataset.held, undefined, JSON.stringify(extra));
    assert.equal(panel.querySelectorAll('li.chat-rc-log-row').length, 0, 'no empty row');
    assert.equal(panel.querySelectorAll('.qopt').length, K_STOP.stop.options.length, 'the stop as open');
  }
});

test('C3: readOnly (the side panel) draws 0 buttons, no question and exactly one findings list', () => {
  for (const pq of [G_STOP, P_STOP, C_STOP]) {
    const { $$, panel } = mountStop(pq, { readOnly: true });
    assert.equal($$('button').length, 0, pq.id);
    assert.equal($$('.qopt').length, 0);
    assert.equal(panel.textContent.includes(pq.stop.text), false, 'no question text');
    assert.equal($$('.issues, .plan-checks').length, 1);
    assert.equal(runCount(panel), 0, 'the run number is on the card');
  }
});

test('C5: readOnly (the side panel) draws the Verifier stop\'s gaps as its one findings list', async () => {
  const { verifyStop } = await import('../src/shared/shape/verifier.mjs');
  const gaps = [{ id: 'R-po-2', why: 'sign-up never calls the email service' }, { id: 'R-po-3', why: 'the export skips empty charts' }];
  const pq = { id: 'verify-3', kind: 'gate', nodeId: 'n_verify', issues: [], stop: verifyStop({ gaps, round: 3, fixCycles: 2 }) };
  const { $$ } = mountStop(pq, { readOnly: true });
  assert.equal($$('button').length, 0);
  assert.equal($$('.issues, .plan-checks').length, 1);
  assert.deepEqual($$('.verify-gaps .plan-check-id').map((e) => e.textContent), ['R-po-2', 'R-po-3']);
});

// The run page of a stopped run (flag on): the same interactive card as the feature card, with the one-column head marker.
test('the run page (runPage, not readOnly): the stop\'s head with data-stop, then the question with every option, Worca\'s pick preset and one primary naming it', async () => {
  const { verifyStop } = await import('../src/shared/shape/verifier.mjs');
  const V_STOP = { id: 'verify-3', kind: 'gate', nodeId: 'n_verify', issues: [],
    stop: verifyStop({ gaps: [{ id: 'R-po-2', why: 'no email' }], round: 3, fixCycles: 2, texts: { 'R-po-2': 'Sign-up sends mail' } }) };
  for (const pq of [G_STOP, P_STOP, C_STOP]) {
    const { panel, $$, $ } = mountStop(pq, { runPage: true });
    assert.equal($('.ask-mcard-title').textContent, pq.stop.head, pq.id);
    assert.equal($$('.ask-mcard-title').length, 1);
    assert.ok([...panel.children][0].matches('.ask-mcard-head[data-stop]'), 'the head carries the one-column marker (shape-it.css)');
    assert.equal($$('.qopt').length, pq.stop.options.length);
    assert.deepEqual($$('.qopt[data-preset="1"]').map((t) => t.dataset.value), [pq.stop.pick]);
    const prim = $$('.btn-primary');
    assert.equal(prim.length, 1);
    assert.equal(prim[0].textContent, pq.stop.options.find((o) => o.value === pq.stop.pick).go);
    assert.equal(panel.textContent.includes(pq.stop.text), true, 'the question text');
    assert.equal($$('.stop-home, a.rd-fact-link').length, 0, 'no line to elsewhere: the stop is answered here');
  }
  // Slice 8: the Verifier's stop is the gap question, with the same head marker; its gaps are the questions, not a list.
  const gate = mountStop(V_STOP, { runPage: true });
  assert.equal(gate.$('.ask-mcard-title').textContent, V_STOP.stop.head);
  assert.ok([...gate.panel.children][0].matches('.ask-mcard-head[data-stop]'));
  assert.equal(gate.$$('.qpanel[data-kind="gaps"] .qblock').length, 1);
  assert.equal(gate.$$('.verify-gaps').length, 0);
  assert.deepEqual(gate.$$('.btn-primary').map((b) => b.textContent), ['Send answers']);
  assert.equal(mountStop(P_STOP, {}).panel.querySelector(':scope > [data-stop]'), null, 'no marker off the run screen');
  const held = mountStop(G_STOP, { runPage: true, held: { value: 'another' } });
  assert.equal(held.$$('.ask-mcard-title, .stop-home, button, .qopt').length, 0, 'held: no head and no control');
  assert.equal(held.$$('.chat-rc-log-row').length, 1);
  assert.equal(held.$('.chat-rc-log-text').textContent, 'Started another review cycle');
});

// Slice 11 of the small-runs story (H1, D12, D13): the open gaps stop says why the Verifier runs, off the run page.
test('H1: the described Verifier gaps stop says why once, before its body; the run page and an undescribed card do not', async () => {
  const { verifyStop } = await import('../src/shared/shape/verifier.mjs');
  const WHY = 'All runs are done, so the result is checked against the requirements.';
  const pq = { id: 'verify-why-1', kind: 'gate', nodeId: 'n_verify', issues: [],
    stop: verifyStop({ gaps: [{ id: 'R-po-2', why: 'no email' }], round: 1, fixCycles: 2, texts: { 'R-po-2': 'Sign-up sends mail' } }) };
  const times = (panel, text) => panel.textContent.split(text).length - 1;
  for (const plain of [false, true]) {
    const { panel, $$ } = mountStop(pq, { describe: true, plain });
    assert.equal(times(panel, WHY), 1, `plain ${plain}`);
    assert.equal($$('.qpanel[data-kind="gaps"] .qwhy')[0].textContent, WHY, `plain ${plain}: before the body line`);
    assert.equal(times(panel, pq.stop.text), 1, `plain ${plain}: the body once`);
  }
  assert.equal(times(mountStop(pq, { describe: true, runPage: true }).panel, WHY), 0, 'the run page');
  assert.equal(times(mountStop(pq, {}).panel, WHY), 0, 'the flag off');
});

test('the run page: the primary posts the pick; a stop already answered elsewhere shows "Not sent" and keeps the options', async () => {
  const ok = mountStop(G_STOP, { runPage: true });
  ok.$('.btn-primary').click();
  await flush();
  assert.deepEqual(ok.posts, [G_STOP.stop.options.find((o) => o.value === G_STOP.stop.pick).payload]);
  const refused = mountStop(G_STOP, { runPage: true }, async () => 'this stop is already answered');
  refused.$('.btn-primary').click();
  await flush(); await flush();
  assert.equal(refused.$('.chat-rc-q-err').textContent, 'Not sent: this stop is already answered');
  assert.equal(refused.$$('.qopt').length, G_STOP.stop.options.length);
  assert.ok(refused.$$('.qopt').every((t) => !t.disabled));
});

// Slice 3 (D11): a held answer the take-in refused is gone; the open stop says why, above its options.
test('slice 3: a refused stop shows one "Not sent: …" alert above the options and keeps its options; otherwise none', () => {
  const reason = 'runs 2 and 3 clash in src/a.mjs';
  const refused = mountStop(G_STOP, { refused: reason });
  const alerts = refused.$$('.plan-err:not([hidden])');
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].getAttribute('role'), 'alert');
  assert.equal(alerts[0].textContent, `Not sent: ${reason}`);
  assert.ok(alerts[0].compareDocumentPosition(refused.$('.qpanel-foot')) & 4, 'the line comes before the foot');
  assert.equal(refused.$$('.qopt').length, G_STOP.stop.options.length);
  assert.ok(refused.$$('.qopt').every((t) => !t.disabled));
  assert.equal(mountStop(G_STOP).$$('.plan-err:not([hidden])').length, 0, 'no refusal, no line');
  assert.equal(mountStop(G_STOP, { refused: reason, held: { value: 'another' } }).$$('.plan-err:not([hidden])').length, 0, 'a held answer shows its own row');
});

test('C3: a gate without stop still draws the two dev buttons; renderRecoveryCard is unchanged', () => {
  const { $$ } = mountStop(GATE);
  assert.deepEqual($$('.qpanel-foot button').map((b) => b.textContent), ['Accept as is', 'Run another cycle']);
});

// ── An outline change: a short question line, then the Planner's note as a formatted, folding body ───────────────────
const FIRST = 'A prerequisite is not in this tree';
const NOTE = [`## Slice 2: ${FIRST}`, '', 'Run 1 did not add the tags table. '.repeat(8), '', 'The list route reads it. '.repeat(11), '',
  'Missing:', '', '- `src/core/db.mjs`', '- `src/core/tags.mjs`', '- `ui/public/tags.mjs`', '- `test/tags.test.mjs`', '- `docs/tags.md`',
  '- `ui/server.mjs`'].join('\n');
const outlineStop = (id, outlineChange = NOTE) => ({ id, kind: 'plan', plan: { round: 1, outlineChange }, stop: planStop({ run: 2, outlineChange }) });

test('outline stop: the question line, then the note body, then the options', () => {
  const { panel, $, $$ } = mountStop(outlineStop('plan-outline-1'));
  assert.equal($('.qtext-t').textContent, 'The Planner says this run cannot be built as outlined: a prerequisite is not in this tree.');
  assert.deepEqual([...$('.qblock').children].map((c) => c.classList[0]), ['qtext', 'note-body', 'qopts']);
  assert.equal($$('.note-body').length, 1);
  assert.equal($('.note-body').textContent.includes(FIRST), false, 'the title is in the question line only');
  assert.equal((panel.textContent.match(/prerequisite is not in this tree/gi) || []).length, 1);
  assert.equal($$('.qopt').length, 2);
  assert.equal($$('.btn-primary').length, 1);
  assert.equal($('.btn-primary').textContent, 'Keep it');
  assert.equal($('.note-toggle').textContent, 'Show the full note');
});

test('opening the note keeps the person\'s pick', () => {
  const { $, $$, posts } = mountStop(outlineStop('plan-outline-2'));
  $$('.qopt').find((t) => t.dataset.value === 'change').click();
  for (const open of ['true', 'false']) {
    $('.note-toggle').click();
    assert.equal($('.note-toggle').getAttribute('aria-expanded'), open);
    assert.deepEqual($$('.qopt.sel').map((t) => [t.dataset.value, t.getAttribute('aria-pressed')]), [['change', 'true']]);
    assert.equal($('.btn-primary').textContent, 'Change it');
  }
  assert.deepEqual(posts, [], 'folding never answers');
});

test('a repaint keeps the note open', () => {
  const pq = outlineStop('plan-outline-3');
  mountStop(pq).$('.note-toggle').click();
  const again = mountStop(pq);
  assert.equal(again.$('.note-toggle').getAttribute('aria-expanded'), 'true');
  assert.equal(again.$('.note-body li[hidden]:not(.note-more)'), null);
  assert.equal(mountStop(outlineStop('plan-outline-4')).$('.note-toggle').getAttribute('aria-expanded'), 'false');
});

test('a note that is only its title adds no body; a note with no usable title shows whole under the short question', () => {
  assert.equal(mountStop(outlineStop('plan-outline-5', 'The split is stale')).$('.note-body'), null);
  const { $ } = mountStop(outlineStop('plan-outline-6', '- the tags table\n- the route'));
  assert.equal($('.qtext-t').textContent, 'The Planner says this run cannot be built as outlined.');
  assert.deepEqual([...$('.note-body').querySelectorAll('li')].map((li) => li.textContent), ['the tags table', 'the route']);
});

test('readOnly outline stop: the note\'s title is the finding title, the rest is the body; no title → "The outline no longer fits"', () => {
  const { $, $$ } = mountStop(outlineStop('plan-outline-7'), { readOnly: true });
  assert.equal($$('.issues, .plan-checks').length, 1);
  assert.deepEqual($$('.issues > li.issue > .issue-head > .issue-title').map((t) => t.textContent), [FIRST]);
  assert.ok($('li.issue > .note-body'));
  assert.equal($('.issue-detail'), null);
  assert.equal($('.note-body').textContent.includes(FIRST), false);
  assert.deepEqual($$('button').map((b) => b.className), ['btn btn-sm btn-quiet note-toggle'], 'the fold is its only control');
  const long = `${'a'.repeat(121)}\n\nMore.`;
  const bare = mountStop(outlineStop('plan-outline-8', long), { readOnly: true });
  assert.equal(bare.$('.issue-title').textContent, 'The outline no longer fits');
  assert.deepEqual(bare.$$('.note-body p').map((p) => p.textContent), ['a'.repeat(121), 'More.']);
  const only = mountStop(outlineStop('plan-outline-9', 'The split is stale'), { readOnly: true });
  assert.equal(only.$('.issue-title').textContent, 'The split is stale');
  assert.equal(only.$('.note-body'), null);
});

test('the card and the finding of one ask remember their own fold', () => {
  const pq = outlineStop('plan-outline-10');
  mountStop(pq).$('.note-toggle').click();
  assert.equal(mountStop(pq, { readOnly: true }).$('.note-toggle').getAttribute('aria-expanded'), 'false');
});

test('a concern requirement stop draws no .note-body, and its text and finding are unchanged', () => {
  const concern = { kind: 'requirement', title: 'Members only is too strict', detail: 'R-arch-2: too strict', requirements: ['R-arch-2'] };
  const pq = { id: 'plan-concern-9', kind: 'plan', concern, plan: { round: 1, outlineChange: NOTE }, stop: planStop({ run: 2, concern, outlineChange: NOTE }) };
  const card = mountStop(pq);
  assert.equal(card.$('.qtext-t').textContent, 'A reviewer wants R-arch-2 changed: Members only is too strict.');
  assert.equal(card.$('.note-body'), null);
  const panel = mountStop(pq, { readOnly: true });
  assert.equal(panel.$('.issue-title').textContent, concern.title);
  assert.equal(panel.$('.issue-detail').textContent, concern.detail);
  assert.equal(panel.$('.note-body'), null);
});

// ── R-ux-4: an answerable stop lists its findings (`findings`: set by stopDeps with small runs on) ───────────────────
const THREE = [
  { severity: 'major', title: 'A chart link opens for a visitor who is not a member', detail: 'GET /c/:id skips the member check', location: 'src/charts.mjs:12' },
  { severity: 'major', title: 'The export drops empty charts', detail: 'an empty chart has no rows to write' },
  { severity: 'major', title: 'Token leaks into the logs', detail: 'the request line is logged whole' },
];
const G3_STOP = { id: 'gate-r3-1', kind: 'gate', nodeId: 'n_review', issues: THREE, stop: gateStop({ run: 8, issues: THREE, fixCycles: 3, nodeId: 'n_review' }) };
const ANSWERABLE = [{ findings: true }, { findings: true, runPage: true }];   // the feature card and page; the run page and panel
const texts = (els) => els.map((e) => e.textContent);
/** True when `a` comes before `b` in the document. */
const precedes = (a, b) => !!(a.compareDocumentPosition(b) & 4);

test('R-ux-4: an answerable gate stop with 3 findings lists the 3 on the feature card and the run page', () => {
  for (const deps of ANSWERABLE) {
    const where = JSON.stringify(deps);
    const { $, $$ } = mountStop(G3_STOP, deps);
    assert.equal($$('.issues > li.issue').length, 3, where);
    assert.deepEqual(texts($$('.issues > li.issue .issue-title')), THREE.map((i) => i.title), where);
    assert.equal($$('.issues, .plan-checks').length, 1, `${where}: one findings list`);
    assert.ok(precedes($('.issues'), $('.qpanel-foot')), `${where}: the list comes before the foot`);
    assert.equal($$('.btn-primary').length, 1, where);
  }
});

test('R-ux-4: an answerable plan-check stop lists its 3 failing checks', () => {
  const items = [{ label: 'Has tests', pass: false, detail: 'none' }, { label: 'Names the files', pass: false }, { label: 'States the goal', pass: false },
    { label: 'Lists open questions', pass: true }];
  const check = { ok: false, passed: 1, total: 4, items };
  const pq = { id: 'plan-r3-checks', kind: 'plan', plan: { round: 2, check }, stop: planStop({ run: 4, check }) };
  for (const deps of ANSWERABLE) {
    const where = JSON.stringify(deps);
    const { $, $$ } = mountStop(pq, deps);
    assert.equal($$('.plan-check-row').length, 3, where);
    assert.equal($$('.plan-check-row.ok').length, 0, `${where}: no passing row`);
    assert.deepEqual(texts($$('.plan-check-row .plan-check-label')), ['Has tests', 'Names the files', 'States the goal'], where);
    assert.equal($$('.issues, .plan-checks').length, 1, `${where}: one findings list`);
    assert.ok(precedes($('.plan-checks'), $('.qpanel-foot')), `${where}: the list comes before the foot`);
    assert.equal($$('.btn-primary').length, 1, where);
  }
});

test('R-ux-4: a concern stop\'s row carries its detail, not its title again', () => {
  const concern = { kind: 'requirement', title: 'Members only is too strict', detail: 'A shared chart link must open for a visitor', requirements: ['R-arch-2'],
    proposals: [{ id: 'R-arch-2', from: 'only members open a chart', text: 'anyone with the link opens a chart', landsAs: 'finished' }] };
  const pq = { id: 'plan-concern-r3', kind: 'plan', concern, plan: { round: 2 }, stop: planStop({ run: 2, concern }) };
  for (const deps of ANSWERABLE) {
    const where = JSON.stringify(deps);
    const { panel, $, $$ } = mountStop(pq, deps);
    assert.equal($$('.issue').length, 1, where);
    assert.equal($$('.issue-title').length, 0, `${where}: the question already names the title`);
    assert.equal($('.issue .issue-detail').textContent, concern.detail, where);
    assert.equal(panel.textContent.split(concern.title).length - 1, 1, `${where}: the title once on the card`);
    assert.ok(precedes($('.issue'), $('.req-change-texts')), `${where}: the detail reads before the change it proposes`);
    assert.ok(precedes($('.req-change-texts'), $('.qpanel-foot')), `${where}: the change texts stay before the foot`);
  }
  const bare = { kind: 'requirement', title: concern.title, requirements: ['R-arch-2'] };
  const noDetail = mountStop({ ...pq, id: 'plan-concern-r3-bare', concern: bare, stop: planStop({ run: 2, concern: bare }) }, { findings: true });
  assert.equal(noDetail.$$('.issues, .plan-checks').length, 0, 'no detail, no list');
});

test('a form gaps stop renders the gap question and no .verify-gaps list, on every answerable surface', async () => {
  const { verifyStop } = await import('../src/shared/shape/verifier.mjs');
  const gaps = [{ id: 'R-po-2', why: 'sign-up never calls the email service' }, { id: 'R-po-3', why: 'the export skips empty charts' }];
  const texts3 = { 'R-po-2': 'Sign-up sends mail', 'R-po-3': 'Charts export' };
  for (const [i, deps] of [{}, { runPage: true }, ...ANSWERABLE].entries()) {
    const pq = { id: `verify-gate-${i}`, kind: 'gate', nodeId: 'n_verify', issues: [], stop: verifyStop({ gaps, round: 1, fixCycles: 2, texts: texts3 }) };
    const where = JSON.stringify(deps);
    const { panel, $$, posts } = mountStop(pq, deps);
    assert.equal($$('.qpanel[data-kind="gaps"]').length, 1, where);
    assert.equal($$('.qpanel[data-kind="gaps"] .qblock').length, 2, where);
    assert.equal($$('.verify-gaps').length, 0, where);
    for (const g of gaps) assert.equal(panel.textContent.split(g.why).length - 1, 1, `${where}: ${g.id}'s why once`);
    assert.deepEqual(texts($$('.btn-primary')), ['Send answers'], where);
    $$('.btn-primary')[0].click();
    await flush();
    assert.deepEqual(posts, [{ decision: 'answer', answers: [{ id: 'R-po-2', answer: 'fix' }, { id: 'R-po-3', answer: 'fix' }] }], where);
  }
});

test('R-ux-4: an outline-change stop draws its note once and no extra list', () => {
  for (const [i, deps] of ANSWERABLE.entries()) {
    const { $$ } = mountStop(outlineStop(`plan-outline-r3-${i}`), deps);
    assert.equal($$('.note-body').length, 1, JSON.stringify(deps));
    assert.equal($$('.issues, .plan-checks').length, 0, JSON.stringify(deps));
  }
});

test('R-ux-4: a held answer draws no findings list', () => {
  for (const deps of ANSWERABLE) {
    const { $$ } = mountStop(G3_STOP, { ...deps, held: { value: 'another' } });
    assert.equal($$('.issues, .plan-checks').length, 0, JSON.stringify(deps));
    assert.equal($$('.chat-rc-log-row').length, 1, JSON.stringify(deps));
  }
});

test('R-ux-4: without `findings` (flag off) the answerable gate stop draws 0 issue lists', () => {
  const { $$ } = mountStop(G3_STOP);
  assert.equal($$('.issues, .plan-checks').length, 0);
  assert.equal($$('.btn-primary').length, 1);
});

// ── A described stop (the plan check): one anatomy from the shared description, only when the host asks (`describe`) ──
const P_TITLE = 'Your turn: run 4\'s plan failed 2 of 5 checks';
const P_PLAIN = { describe: true, findings: true, plain: true, runTitle: 'Run 4 · Secrets and the CI send check' };
const payloadOf = (pq, value) => pq.stop.options.find((o) => o.value === value).payload;

test('a described plan stop: the description title heads the card, then the findings list and the action row; no tiles, no question text', () => {
  const { panel, $, $$ } = mountStop(P_STOP, { describe: true, findings: true });
  assert.equal($$('.ask-mcard-title').length, 1);
  assert.equal($('.ask-mcard-title').textContent, P_TITLE, 'the counts are pq.plan.check\'s: 3 of 5, however many items fail');
  assert.equal($('.ask-mcard-kind').textContent, 'Plan');
  assert.equal($$('.qopt').length, 0);
  assert.equal(panel.textContent.includes(P_STOP.stop.text), false, 'the title already says it');
  assert.deepEqual(texts($$('.plan-check-row .plan-check-label')), ['Has tests']);
  assert.equal($$('.stopa-actions').length, 1);
  assert.ok(precedes($('.step-head'), $('.plan-checks')) && precedes($('.plan-checks'), $('.stopa-actions')), 'head, findings, action row');
  assert.equal($('.stopa-then').textContent, 'Then: the Planner rewrites the plan, then the run builds.');
  assert.deepEqual(texts($$('button')), ['Build run 4\'s plan as it is', 'Re-plan run 4 for the 2 failed checks']);
  assert.deepEqual(texts($$('.btn-primary')), ['Re-plan run 4 for the 2 failed checks']);
  assert.equal(questionFocusTarget(panel), $('.stopa-main'));
});

test('a described plan stop reads plain for a plain lead, with the run\'s own title and no run number or requirement id', () => {
  const { panel, $, $$ } = mountStop(P_STOP, P_PLAIN);
  assert.equal($('.ask-mcard-title').textContent, 'Your turn: the plan of Secrets and the CI send check failed 2 of 5 checks');
  assert.deepEqual(texts($$('button')), ['Build the plan as it is', 'Re-plan it for the 2 failed checks']);
  for (const el of [$('.ask-mcard-title'), $('.stopa-actions')]) {
    assert.doesNotMatch(el.textContent, /\brun \d/i);
    assert.doesNotMatch(el.textContent, /R-[a-z]+-\d/);
  }
  assert.equal(panel.querySelectorAll('.qopt').length, 0);
});

test('a described plan stop on the run page keeps the head\'s one-column marker', () => {
  const { panel } = mountStop(P_STOP, { describe: true, findings: true, runPage: true });
  assert.ok(panel.firstElementChild.matches('.ask-mcard-head[data-stop]'));
  assert.equal(panel.querySelector('.ask-mcard-title').textContent, P_TITLE);
});

test('a described plan stop whose check could not run says so, from pq.plan.check', () => {
  const pq = { id: 'plan-nocheck', kind: 'plan', plan: { round: 1, check: null }, stop: planStop({ run: 4, check: null }) };
  const { $, $$ } = mountStop(pq, { describe: true, findings: true });
  assert.equal($('.ask-mcard-title').textContent, 'Your turn: run 4\'s plan check could not run');
  assert.deepEqual(texts($$('button')), ['Build run 4\'s plan as it is', 'Re-plan run 4']);
});

test('R-arch-8: main posts the revise option\'s payload and other the approve option\'s, as today', async () => {
  for (const deps of [{ describe: true, findings: true }, P_PLAIN, { describe: true, findings: true, runPage: true }]) {
    const main = mountStop(P_STOP, deps);
    main.$('.stopa-main').click();
    await flush();
    assert.deepEqual(main.posts, [payloadOf(P_STOP, 'revise')]);
    assert.deepEqual(main.posts[0], planStop({ run: 4, check: { ok: false, passed: 3, total: 5, items: [] } }).options[0].payload);
    const other = mountStop(P_STOP, deps);
    other.$('.stopa-other').click();
    await flush();
    assert.deepEqual(other.posts, [{ decision: 'approve' }]);
  }
});

test('a described stop ignores a tile pick: there are no tiles, and main still answers with its own option', async () => {
  const { $, posts } = mountStop(P_STOP, { describe: true, findings: true, pick: 'approve' });
  assert.equal($('.stopa-main').textContent, 'Re-plan run 4 for the 2 failed checks');
  $('.stopa-main').click();
  await flush();
  assert.deepEqual(posts, [payloadOf(P_STOP, 'revise')]);
});

test('a described stop sends one answer at a time and never sets its buttons disabled meanwhile', async () => {
  let release;
  const { panel, $, posts } = mountStop(P_STOP, { describe: true, findings: true }, () => new Promise((r) => { release = r; }));
  $('.stopa-main').click();
  await flush();
  assert.deepEqual([$('.stopa-main').disabled, $('.stopa-other').disabled], [false, false]);
  $('.stopa-main').click();
  $('.stopa-other').click();
  await flush();
  assert.deepEqual(posts, [payloadOf(P_STOP, 'revise')]);
  assert.equal(panel.__stopBusy, true, 'a refused second press leaves the first post marked in flight');
  let repaints = 0;
  panel.__stopRepaint = () => { repaints += 1; };
  panel.__stopStale = true;                     // app.js repaintOpenStops skipped this panel while busy
  release(true);
  await flush();
  assert.equal(panel.__stopBusy, false);
  assert.equal(repaints, 1, 'the skipped repaint is replayed once the post settles');
  assert.equal(panel.__stopStale, false);
});

test('a described stop\'s failed send reads "Not sent: …" and keeps the focus on the pressed button', async () => {
  const proto = doc.defaultView.HTMLButtonElement.prototype;
  const desc = Object.getOwnPropertyDescriptor(proto, 'disabled');
  // Chromium blurs a focused button when it is disabled; jsdom's blur() skips a disabled one, so blur first.
  Object.defineProperty(proto, 'disabled', { configurable: true, get() { return desc.get.call(this); },
    set(v) { if (v) this.blur(); desc.set.call(this, v); } });
  try {
    for (const sel of ['.stopa-main', '.stopa-other']) {
      let panel = null;
      const card = mountStop(P_STOP, { describe: true, findings: true }, async () => {
        for (const b of panel.querySelectorAll('button')) b.disabled = true;     // setPanelBusy(r, true)
        await flush();
        for (const b of panel.querySelectorAll('button')) b.disabled = false;    // the failure re-enables
        return 'the server answered 500';
      });
      panel = card.panel;
      const pressed = card.$(sel);
      assert.ok(pressed, sel);
      pressed.focus();
      pressed.click();
      await flush(); await flush();
      assert.equal(card.$('.plan-err').textContent, 'Not sent: the server answered 500', sel);
      assert.equal(card.$('.plan-err').hidden, false);
      assert.equal(doc.activeElement, pressed, sel);
      assert.equal(card.$(sel), pressed, 'the same button, not a rebuilt one');
    }
  } finally { Object.defineProperty(proto, 'disabled', desc); }
});

test('a described stop a held answer was refused for says why, once, above its action row', () => {
  const reason = 'runs 2 and 3 clash in src/a.mjs';
  const { $, $$ } = mountStop(P_STOP, { describe: true, findings: true, refused: reason });
  const alerts = $$('.plan-err:not([hidden])');
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].getAttribute('role'), 'alert');
  assert.equal(alerts[0].textContent, `Not sent: ${reason}`);
  assert.ok(precedes(alerts[0], $('.stopa-actions')));
});

test('R-arch-9: without `describe` the same plan stop draws today\'s two tiles and the "Re-plan" go label', () => {
  for (const deps of [{}, { findings: true }, { findings: true, runPage: true }]) {
    const { panel, $, $$ } = mountStop(P_STOP, deps);
    assert.equal($$('.qopt').length, 2, JSON.stringify(deps));
    assert.deepEqual(texts($$('.btn-primary')), ['Re-plan']);
    assert.equal($('.ask-mcard-title').textContent, P_STOP.stop.head);
    assert.equal($$('.stopa-actions').length, 0);
    assert.equal(panel.textContent.includes(P_STOP.stop.text), true);
  }
});

test('slice 8: with `describe`, gate, concern and outline stops draw the anatomy: a "Your turn" title, two buttons, no tiles', () => {
  for (const pq of [G_STOP, C_STOP, outlineStop('plan-outline-described')]) {
    const { $, $$ } = mountStop(pq, { describe: true, findings: true });
    assert.equal($$('.qopt').length, 0, pq.id);
    assert.match($('.ask-mcard-title').textContent, /^Your turn: /, pq.id);
    assert.equal($$('.stopa-actions').length, 1, pq.id);
    assert.deepEqual([$$('.stopa-main').length, $$('.stopa-other').length, $$('.btn-primary').length], [1, 1, 1], pq.id);
  }
});

test('with `describe`, a held answer and the read-only panel keep their own drawing; the Verifier\'s gaps draw their anatomy', async () => {
  const held = mountStop(P_STOP, { describe: true, findings: true, held: { value: 'revise' } });
  assert.equal(held.$$('button, .ask-mcard-title, .stopa-actions').length, 0);
  assert.equal(held.$('.chat-rc-log-text').textContent, 'Sent the plan back to be re-planned');
  const readOnly = mountStop(P_STOP, { describe: true, readOnly: true });
  assert.equal(readOnly.$$('button, .ask-mcard-title, .stopa-actions').length, 0);
  assert.equal(readOnly.$$('.plan-checks').length, 1);
  const { verifyStop } = await import('../src/shared/shape/verifier.mjs');
  const pq = { id: 'verify-described', kind: 'gate', nodeId: 'n_verify', issues: [],
    stop: verifyStop({ gaps: [{ id: 'R-po-2', why: 'no email' }], round: 1, fixCycles: 2 }) };
  const gaps = mountStop(pq, { describe: true, findings: true });
  assert.equal(gaps.$$('.qpanel[data-kind="gaps"]').length, 1);
  // Run 10 (D5): one question per gap still, answered through the one anatomy.
  assert.equal(gaps.$$('.stopa-actions').length, 1);
  assert.equal(gaps.$('.ask-mcard-title').textContent, 'Your turn: answer 1 gap');
  assert.deepEqual(gaps.$$('.btn-primary').map((b) => b.textContent), ['Add 1 fix run, then check again']);
  assert.equal(gaps.$$('.stopa-other').length, 0);
  assert.equal(gaps.$$('.verify-gaps').length, 0);
});

test('run 10 (D5): a described Verifier gaps stop on the step card names the picks in the lead\'s wording and posts today\'s answer', async () => {
  const { verifyStop } = await import('../src/shared/shape/verifier.mjs');
  const stop = verifyStop({ gaps: [{ id: 'R-po-2', why: 'no email' }], round: 1, texts: { 'R-po-2': 'Sign-up sends mail' } });
  for (const [plain, changed] of [[false, 'Change R-po-2, then check again'], [true, 'Change it, then check again']]) {
    const pq = { id: `verify-words-${plain}`, kind: 'gate', nodeId: 'n_verify', issues: [], stop };
    const { $, $$, posts } = mountStop(pq, { describe: true, plain, findings: true });
    const pick = (value) => $(`.qopt[data-value="${value}"]`).click();
    pick('change');
    assert.equal($('.stopa-main')?.textContent, changed, `plain ${plain}`);
    pick('ship');
    assert.equal($('.stopa-main').textContent, 'Ship with 1 gap');
    assert.equal($('.stopa-main').getAttribute('aria-description'), 'Why it can ship as is first');
    $('.stopa-main').click();
    await flush();
    assert.deepEqual(posts, [], 'off: nothing posted');
    const reason = $$('input.input').find((el) => !el.closest('[hidden], .hidden'));
    reason.value = 'covered by a later feature';
    reason.dispatchEvent(new reason.ownerDocument.defaultView.Event('input', { bubbles: true }));
    $('.stopa-main').click();
    await flush();
    assert.deepEqual(posts, [{ decision: 'answer', answers: [{ id: 'R-po-2', answer: 'ship', reason: 'covered by a later feature' }] }]);
  }
});

// ── slice 9 (R-po-4, D8): the Split and the failing Requirements step on the one anatomy, in each of the four hosts ──
const SPLIT_AGREED = ['R-po-1', 'R-po-2', 'R-qa-1', 'R-sec-1'].map((id) => ({ id, text: `text of ${id}` }));
const splitRun = (n, id, dependsOn) => ({ id: `s${n}`, title: `Slice ${n}`, goal: `Make part ${n} possible for people`, inScope: ['a'], outOfScope: ['b'],
  acceptance: ['GET /api/x returns 200'], dependsOn, requirements: [id], estimate: 'medium' });
const FOUR_RUNS = { why: 'w', agreed: SPLIT_AGREED, leftOut: [], confirmed: [],
  slices: SPLIT_AGREED.map((a, i) => splitRun(i + 1, a.id, i ? [`s${i}`] : [])) };
const markedSplit = (outline) => ({ id: 'q-split-4', kind: 'plan', nodeId: 'plan', plan: { port: 'plan', round: 1, revisable: true, nodeId: 'plan', outline,
  smallRuns: true, care: 'balanced', requirements: SPLIT_AGREED, challenge: { roles: [], challenger: true, rounds: 1, open: 0 } } });
// How each surface wraps its question panel: the Chat card, the feature page, the run page and the run side panel.
const FOUR_HOSTS = {
  'the Chat card': (el) => { el.className = 'chat-rc-q'; },
  'the feature page': (el) => { el.className = 'shape-feature-ask'; },
  'the run page': (el) => { el.id = 'run-detail'; },
  'the run side panel': (el) => { el.dataset.presentation = 'panel'; },
};
/** `pq` drawn by its own body, described, inside a host in a fresh document with small runs on. */
async function mountDescribed(pq, wrap = () => {}) {
  const d = new JSDOM('<!doctype html><html data-flags="shaperSmallRuns design"><body></body></html>', { pretendToBeVisual: true }).window.document;
  const parent = d.body.appendChild(d.createElement('div'));
  wrap(parent);
  const panel = parent.appendChild(d.createElement('div'));
  panel.className = 'qpanel';
  const posts = [];
  const deps = { doc: d, run: {}, extras: true, describe: true, plain: false, title: stepTitle(pq), chip: stepChip(pq), confirm: async () => true,
    submit: async (p) => { posts.push(p); return true; } };
  if (pq.plan.outline) (await import('../ui/public/shape/outline-body.mjs')).renderOutlineBody(panel, pq, deps);
  else (await import('../ui/public/shape/plan-body.mjs')).renderPlanBody(panel, pq, deps);
  return { d, parent, panel, posts, $: (s) => panel.querySelector(s), $$: (s) => [...panel.querySelectorAll(s)] };
}

for (const [where, wrap] of Object.entries(FOUR_HOSTS)) {
  test(`R-qa-9: at the Split, ${where} reads "Your turn: approve 4 runs", "Start 4 runs, one after another" and the Then line, with "Stop" in the card's menu`, async () => {
    const m = await mountDescribed(markedSplit(FOUR_RUNS), wrap);
    assert.equal(m.$('.ask-mcard-title').textContent, 'Your turn: approve 4 runs');
    assert.deepEqual(m.$$('.stopa-main').map((b) => b.textContent), ['Start 4 runs, one after another']);
    assert.equal(m.$('.stopa-then')?.textContent, 'Then: run 1 starts now, the rest follow. Pause and Stop stay.');
    assert.deepEqual(m.$$('.stopa-other').map((b) => b.textContent), ['Ask for changes']);
    assert.equal(m.$$('.stopa-actions button').some((b) => b.textContent === 'Stop'), false, 'Stop is not a button of the row');
    m.$('.plan-more').click();
    const items = [...m.d.querySelectorAll('.wfv-menu .wfv-menu-item')].map((b) => b.textContent);
    (await import('../ui/public/workflows/menu.mjs')).closeMenus();
    assert.deepEqual(items, ['Don\'t split (plan it as one)', 'Stop']);
    assert.equal(answerFieldOpen(m.parent), false);
    m.$('.stopa-main').click();
    await flush();
    assert.deepEqual(m.posts, [{ decision: 'approve' }]);
  });
}

test('R-qa-10: the Split whose rule nobody can waive draws no main button, only "Ask for changes", and the host\'s bar no primary', async () => {
  const broken = { ...FOUR_RUNS, confirmed: [{ id: 'R-sec-1', role: 'Legal' }] };
  for (const [where, wrap] of Object.entries(FOUR_HOSTS)) {
    const m = await mountDescribed(markedSplit(broken), wrap);
    assert.equal(m.$$('.stopa-main').length, 0, where);
    assert.deepEqual(m.$$('.stopa-other').map((b) => b.textContent), ['Ask for changes'], where);
    assert.equal(m.$$('.stopa-then').length, 0, where);
    assert.equal(m.$$('.btn-primary').filter((b) => !b.closest('[hidden]')).length, 0, where);
    assert.equal(answerFieldOpen(m.parent), true, where);
  }
});

test('R-qa-11: while a check fails, "Agree 16 criteria" is aria-disabled with the app\'s reason as tooltip and aria-description', async () => {
  const list = Array.from({ length: 17 }, (_, i) => ({ id: `R-po-${i + 1}`, text: `The export keeps rule ${i + 1}` }));
  const items = list.map((c) => ({ id: c.id, label: `${c.id} · ${c.text}`, pass: true, example: 'case' }));
  items.push({ id: 'R-po-1', label: 'R-po-1 · no example', pass: false, code: 'no-example', detail: 'no example yet' });
  const pq = { id: 'q-req-16', kind: 'plan', nodeId: 'requirements', plan: { round: 1, revisable: true, nodeId: 'requirements', smallRuns: true, lead: 'architect', decisions: [],
    criteria: { ok: false, passed: 17, total: 18, items, criteria: list } } };
  const reason = '1 criterion has no example yet: ask for changes';
  for (const [where, wrap] of Object.entries(FOUR_HOSTS)) {
    const m = await mountDescribed(pq, wrap);
    const agree = m.$$('button').find((b) => b.textContent === 'Agree 16 criteria');
    assert.ok(agree, `${where}: "Agree 16 criteria" is drawn`);
    assert.equal(agree.getAttribute('aria-disabled'), 'true', where);
    assert.equal(agree.getAttribute('title'), reason, where);
    assert.equal(agree.getAttribute('aria-description'), reason, where);
    // The main button (Ask for changes) is on, so the Then line stays (brief D7).
    assert.equal(m.$('.stopa-main')?.textContent, 'Ask for changes to 1 criterion', where);
    assert.equal(m.$('.stopa-then')?.textContent, 'Then: the roles write another round.', where);
    agree.click();
    await flush();
    assert.deepEqual(m.posts, [], where);
  }
});

// ── One next step per feature (D7): a described stop tells its host the title it paints, for the head above it ───────
test('next step: a described Split sets data-stop-title on its question host to the title it paints', async () => {
  const m = await mountDescribed(markedSplit(FOUR_RUNS));
  assert.equal(m.$('.ask-mcard-title').textContent, 'Your turn: approve 4 runs', 'the fixture');
  assert.equal(m.parent.dataset.stopTitle, 'Your turn: approve 4 runs');
  // The attribute follows the painted title, not the asked run count alone: with an objection open the title differs.
  const objected = markedSplit(FOUR_RUNS);
  objected.plan.challenge = { ...objected.plan.challenge, open: 1,
    findings: [{ id: 'f1', role: 'qa', severity: 'major', title: 'Two runs overlap', detail: 'd', status: 'open' }] };
  const o = await mountDescribed(objected);
  assert.equal(o.$('.ask-mcard-title').textContent, 'Your turn: 1 objection is open', 'the fixture');
  assert.equal(o.parent.dataset.stopTitle, 'Your turn: 1 objection is open');
});

test('next step: a described run stop sets data-stop-title, in the wording it paints', () => {
  for (const [deps, title] of [[{ describe: true, findings: true }, P_TITLE],
    [P_PLAIN, 'Your turn: the plan of Secrets and the CI send check failed 2 of 5 checks']]) {
    const { panel } = mountStop(P_STOP, deps);
    assert.equal(panel.parentElement.dataset.stopTitle, title);
  }
});

test('next step: a flag-off card sets no data-stop-title, and takes away one an earlier paint left on the host', async () => {
  const gate = mountStop(P_STOP, { findings: true });
  assert.equal('stopTitle' in gate.panel.parentElement.dataset, false);
  // The same host and a card that paints no described stop.
  const parent = doc.body.appendChild(doc.createElement('div'));
  parent.dataset.stopTitle = P_TITLE;
  const panel = parent.appendChild(doc.createElement('div'));
  panel.className = 'qpanel';
  renderGateCard(panel, P_STOP, { doc, title: stepTitle(P_STOP), chip: stepChip(P_STOP), tagLevel: () => {}, submit: async () => true });
  assert.equal('stopTitle' in parent.dataset, false);
});

test('Story: the care ask\'s title is "Your turn: check the story and start" with the flag and a story, and today\'s with the flag off', () => {
  const story = { revision: 1, register: 'technical', parts: [{ id: 'who', text: 'Team leads.', by: 'refiner' }], removed: [] };
  const CARE = (s) => ({ id: 'care-1', kind: 'care', care: { pick: { position: 'balanced' }, story: s } });
  const had = Object.hasOwn(globalThis, 'document');
  const prev = globalThis.document;
  try {
    globalThis.document = new JSDOM('<!doctype html><html data-flags="shaperSmallRuns"><body></body></html>').window.document;
    assert.equal(stepTitle(CARE(story)), 'Your turn: check the story and start');
    assert.equal(stepTitle(CARE({ ...story, revision: 0 })), 'Your turn: pick the effort', 'a record that is no story');
    globalThis.document = new JSDOM('<!doctype html><body></body>').window.document;
    assert.equal(stepTitle(CARE(story)), 'Your turn: how much care?');
    delete globalThis.document;
    assert.equal(stepTitle(CARE(story)), 'Your turn: how much care?', 'no page: the flag reads off');
  } finally { if (had) globalThis.document = prev; else delete globalThis.document; }
});

test('plainAsk: a live ask of a run with no shaping and no small-runs marker', () => {
  const run = (pendingQuestion, over = {}) => ({ pendingQuestion, ...over });
  for (const pq of [CLARIFY, GATE, recovery([]), { id: 'f', kind: 'form' }, { id: 'w', kind: 'workflow' }]) {
    assert.equal(plainAsk(run(pq)), true, pq.kind);
  }
  assert.equal(plainAsk(null), false);
  assert.equal(plainAsk(undefined), false);
  assert.equal(plainAsk({}), false, 'no pendingQuestion');
  assert.equal(plainAsk(run(null)), false);
  assert.equal(plainAsk(run(GATE, { shaping: {} })), false, 'a Shaper run');
  for (const pq of [{ id: 'k', kind: 'care' }, { id: 't', kind: 'prototype' }, { ...GATE, stop: {} }, { ...PLAN, plan: { smallRuns: true } }]) {
    assert.equal(plainAsk(run(pq)), false, JSON.stringify(pq));
  }
});

test('plainFormDrawn: needs a plain ask, a shown root and a shown .qpanel', () => {
  const root = (cls = 'qpanel', hidden = false) => {
    const el = doc.createElement('div');
    el.hidden = hidden;
    el.innerHTML = `<div class="${cls}"></div>`;
    return el;
  };
  const r = { pendingQuestion: GATE };
  assert.equal(plainFormDrawn(root(), r), true);
  assert.equal(plainFormDrawn(root('qpanel', true), r), false, 'hidden root');
  assert.equal(plainFormDrawn(root('qpanel hidden'), r), false, 'hidden panel');
  assert.equal(plainFormDrawn(doc.createElement('div'), r), false, 'no panel');
  assert.equal(plainFormDrawn(null, r), false);
  assert.equal(plainFormDrawn(undefined, r), false);
  assert.equal(plainFormDrawn(root(), null), false);
  assert.equal(plainFormDrawn(root(), { ...r, ...SHAPING }), false, 'a Shaper run');
});

// ── Slice 12 (H2, H6, H9, D2, D6): a marked ask with the flag on names its step "Story criteria", with the tip on the chip ──
const STORY_CRITERIA_TIP = 'Story criteria: what must be true for this story to be done.';
/** Runs `fn(d)` with `d`, a page whose <html> carries `flags`, as the global document (stepChip and stepTitle read it). */
function onCriteriaPage(flags, fn) {
  const had = Object.hasOwn(globalThis, 'document');
  const prev = globalThis.document;
  const d = new JSDOM(`<!doctype html><html data-flags="${flags}"><body></body></html>`, { pretendToBeVisual: true }).window.document;
  globalThis.document = d;
  try { return fn(d); } finally { if (had) globalThis.document = prev; else delete globalThis.document; }
}
const CRITERIA_ASK = (plan = {}) => ({ id: 'q-req-h', kind: 'plan', nodeId: 'requirements', plan: { round: 1, revisable: true, nodeId: 'requirements',
  lead: 'architect', decisions: [], criteria: { ok: true, passed: 1, total: 1, items: [{ id: 'R-po-1', label: 'R-po-1 · The export keeps its rule', pass: true, example: 'case' }],
    criteria: [{ id: 'R-po-1', text: 'The export keeps its rule' }] }, ...plan } });

test('H2: flag on and marked, stepChip reads "Story criteria" and stepTitle "Your turn: agree the story criteria"; unmarked or flag off, today\'s', () => {
  const marked = CRITERIA_ASK({ smallRuns: true });
  const unmarked = CRITERIA_ASK();
  onCriteriaPage('shaperSmallRuns', () => {
    assert.equal(stepChip(marked, {}), 'Story criteria');
    assert.equal(stepTitle(marked), 'Your turn: agree the story criteria');
    assert.equal(stepChip(unmarked, {}), 'Requirements', 'an unmarked ask with the flag on');
    assert.equal(stepTitle(unmarked), 'Your turn: agree the requirements');
  });
  onCriteriaPage('', () => {
    assert.equal(stepChip(marked, {}), 'Requirements', 'a marked ask with the flag off');
    assert.equal(stepTitle(marked), 'Your turn: agree the requirements');
  });
});

test('H9: flag on, the Prototype remark moment is titled "Change the criterion?"; flag off, today\'s', () => {
  const remark = { id: 'proto-1', kind: 'prototype', prototype: { moment: 'remark' } };
  onCriteriaPage('shaperSmallRuns', () => assert.equal(stepTitle(remark), 'Change the criterion?'));
  onCriteriaPage('', () => assert.equal(stepTitle(remark), 'Change the requirement?'));
});

test('H6: on the drawn Requirements card of a marked ask with the flag on, the chip alone carries the tip as title and aria-description, with no tab stop', async () => {
  const { renderPlanBody } = await import('../ui/public/shape/plan-body.mjs');
  const draw = (flags, pq) => onCriteriaPage(flags, (d) => {
    const panel = d.body.appendChild(d.createElement('div'));
    panel.className = 'qpanel';
    renderPlanBody(panel, pq, { doc: d, run: {}, extras: true, describe: flags !== '' && pq.plan.smallRuns === true, plain: false,
      title: stepTitle(pq), chip: stepChip(pq), confirm: async () => true, submit: async () => true });
    return panel;
  });
  const on = draw('shaperSmallRuns', CRITERIA_ASK({ smallRuns: true }));
  const chip = on.querySelector('.ask-mcard-head .ask-mcard-kind');
  assert.equal(chip.textContent, 'Story criteria');
  assert.equal(chip.getAttribute('title'), STORY_CRITERIA_TIP);
  assert.equal(chip.getAttribute('aria-description'), STORY_CRITERIA_TIP);
  assert.equal(chip.hasAttribute('tabindex'), false, 'no tab stop');
  assert.equal(on.querySelectorAll(`[title="${STORY_CRITERIA_TIP}"]`).length, 1, 'no other element has the tip');
  assert.equal(on.querySelectorAll(`[aria-description="${STORY_CRITERIA_TIP}"]`).length, 1);
  assert.equal(on.querySelector('.ask-mcard-title').hasAttribute('aria-description'), false);
  for (const [flags, pq, why] of [['', CRITERIA_ASK({ smallRuns: true }), 'marked, flag off'], ['shaperSmallRuns', CRITERIA_ASK(), 'unmarked, flag on']]) {
    const off = draw(flags, pq);
    const c = off.querySelector('.ask-mcard-head .ask-mcard-kind');
    assert.equal(c.textContent, 'Requirements', why);
    assert.deepEqual([c.hasAttribute('title'), c.hasAttribute('aria-description')], [false, false], why);
  }
  const plain = stepHead(doc, 'Your turn: approve the plan', 'Plan').querySelector('.ask-mcard-kind');
  assert.deepEqual([plain.hasAttribute('title'), plain.hasAttribute('aria-description')], [false, false], 'another chip gets no tip');
});

test('H9: a described requirement stop on a page with the flag on asks "Your turn: change the criterion?" in plain words; flag off, today\'s', () => {
  const draw = (flags) => onCriteriaPage(flags, (d) => {
    const panel = d.body.appendChild(d.createElement('div'));
    panel.className = 'qpanel';
    renderGateCard(panel, K_STOP, { doc: d, title: stepTitle(K_STOP), chip: stepChip(K_STOP), tagLevel: () => {}, describe: true, plain: true,
      submit: async () => true });
    return panel;
  });
  assert.equal(draw('shaperSmallRuns').querySelector('.ask-mcard-title').textContent, 'Your turn: change the criterion?');
  assert.equal(draw('').querySelector('.ask-mcard-title').textContent, 'Your turn: change the requirement?');
});
