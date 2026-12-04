// test/ui-shape-proposal.test.mjs — the run card's Shape it first parts (spec §3.2): chips on a shaped card,
// a stored nudge is ignored.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { cssRules } from './helpers/css-rules.mjs';
import { shapeCardExtras, shapeWhatHappens, shapeAdvancedSummary } from '../ui/public/shape/proposal.mjs';
// A namespace read, so a missing new export (sentShapeRole) fails only its own tests.
import * as PROPOSAL from '../ui/public/shape/proposal.mjs';
import { INTENT_LEADS } from '../src/shared/intent-leads.mjs';
import { SHAPE_ATTENTION } from '../ui/public/shape/plan-text.mjs';
import { _resetAnswerer } from '../ui/public/answerer.mjs';
import { resolveShapeRequest } from '../src/core/shape/run.mjs';
import { SHAPE_REQ_WORKFLOW_IDS } from '../src/core/graph/builtin-workflows.mjs';

const doc = () => new JSDOM('<!doctype html><body></body>').window.document;
const est = (planningUsd, buildUsd, minutes) => ({ costUsd: planningUsd + buildUsd, planningUsd, buildUsd, minutes, samples: 4 });
const nudge = (over = {}) => ({
  reason: 'decisions', size: 'large', openDecisions: ['Storage engine', 'Auth model'], perspectives: ['architect'],
  estimates: { asIs: est(0.5, 1, 12), shaped: est(1.25, 1, 9) }, asIsAuto: false, ...over,
});
const texts = (el, sel) => [...el.querySelectorAll(sel)].map((e) => e.textContent);

test('no shape and no nudge → null', () => {
  assert.equal(shapeCardExtras(doc(), {}), null);
  assert.equal(shapeCardExtras(doc(), null), null);
  assert.equal(shapeCardExtras(doc(), { title: 'Fix it', workflowId: 'wf_default' }), null);
});

test('a nudge-only card → null (the ordinary card)', () => {
  assert.equal(shapeCardExtras(doc(), { nudge: nudge() }), null);
  assert.equal(shapeCardExtras(doc(), { nudge: nudge({ size: 'small' }) }), null);
});

test('a shaped card has chips but no choices; body() reflects a chip toggle', () => {
  const ui = shapeCardExtras(doc(), { shape: { perspectives: ['product', 'qa'] } });
  assert.equal(ui.el.querySelector('.shape-choices'), null);
  assert.ok(ui.el.querySelector('.shape-facts'));
  assert.ok(ui.el.querySelector('.shape-chips'));
  assert.deepEqual(ui.body(), { workflowId: 'wf_shape', shape: { perspectives: ['product', 'qa'] } });
  ui.el.querySelector('.shape-chip[data-perspective="qa"]').click();
  assert.deepEqual(ui.body(), { workflowId: 'wf_shape', shape: { perspectives: ['product'] } });
  ui.el.querySelector('.shape-chip-more').click();
  ui.el.querySelector('.shape-chip[data-perspective="ux"]').click();
  assert.deepEqual(ui.body(), { workflowId: 'wf_shape', shape: { perspectives: ['product', 'ux'] } });
});

test('a shaped card body() carries its perspectives and size', () => {
  const ui = shapeCardExtras(doc(), { shape: nudge() });
  assert.deepEqual(ui.body(), { workflowId: 'wf_shape', shape: { perspectives: ['product', 'architect'], size: 'large' } });
});

test('a shaped card body() sends the slices and size of card.shape', () => {
  const ui = shapeCardExtras(doc(), { shape: { perspectives: ['product', 'qa'], slices: 'off', size: 'medium' } });
  assert.deepEqual(ui.body(), { workflowId: 'wf_shape', shape: { perspectives: ['product', 'qa'], slices: 'off', size: 'medium' } });
});

test('shapeWhatHappens: the questions and the approval; slices only when suggested', () => {
  assert.equal(shapeWhatHappens({ perspectives: ['product'] }), 'Up to 3 questions, then a plan you approve.');
  assert.equal(shapeWhatHappens({ likelySlices: 3 }), 'Up to 3 questions, then a plan you approve. Likely 3 slices, one PR each.');
  assert.equal(shapeWhatHappens({ likelySlices: 1 }), 'Up to 3 questions, then a plan you approve.');
  assert.equal(shapeWhatHappens(null), 'Up to 3 questions, then a plan you approve.');
});

test('shapeAdvancedSummary', () => {
  assert.equal(shapeAdvancedSummary({ engine: 'Claude', guardrails: 'Normal', agents: 7 }),
    'Advanced · Claude · Normal guardrails · 7 agents on workflow defaults');
  assert.equal(shapeAdvancedSummary({ engine: 'Claude', guardrails: 'Normal', agents: 7, overrides: 2 }),
    'Advanced · Claude · Normal guardrails · 7 agents, 2 changed from workflow defaults');
  assert.equal(shapeAdvancedSummary({ engine: 'Codex', guardrails: 'Strict' }), 'Advanced · Codex · Strict guardrails');
  assert.equal(shapeAdvancedSummary(), 'Advanced');
});

// Requirements first: one facts line and the sentence "You lead as … supported by …".
const realFetch = globalThis.fetch;
let puts;
let profile;
function stubAnswerer({ lead = null, fail = false, putFails = false } = {}) {
  puts = [];
  profile = { lead };
  globalThis.fetch = async (url, init = {}) => {
    if (url !== '/api/answerer') throw new Error(`unexpected ${url}`);
    if (init.method === 'PUT') {
      puts.push(JSON.parse(init.body));
      if (putFails) return { ok: false, status: 500, json: async () => ({ error: { message: 'disk full' } }) };
      return { ok: true, status: 200, json: async () => JSON.parse(init.body) };
    }
    return fail ? { ok: false, status: 500, json: async () => null } : { ok: true, status: 200, json: async () => profile };
  };
}
beforeEach(() => { _resetAnswerer(); });
afterEach(() => { globalThis.fetch = realFetch; });
const tick = () => new Promise((r) => setTimeout(r, 0));
const flagDoc = (flags = '') => {
  const win = new JSDOM(`<!doctype html><html data-flags="${flags}"><body></body></html>`).window;
  return win.document;
};
const keyOn = (el, key) => { const e = new el.ownerDocument.defaultView.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }); el.dispatchEvent(e); return e; };
const menuItems = (d) => [...d.querySelectorAll('.wfv-menu [role^="menuitem"]')];
async function reqCard(over = {}, { lead = 'architect', flags } = {}) {
  stubAnswerer({ lead });
  const d = flagDoc(flags);
  const ui = shapeCardExtras(d, { shape: nudge({ perspectives: ['architect', 'qa', 'security'], ...over }) });
  d.body.appendChild(ui.el);
  await tick();
  return { d, ui, triggers: () => [...ui.el.querySelectorAll('.shape-lead-pick')] };
}

test('large: one facts line, the sentence with two pickers, no choices and no chips row', async () => {
  const { ui, triggers } = await reqCard();
  assert.equal(ui.requirements, true);
  assert.deepEqual(texts(ui.el, '.shape-facts'), ['Large task · ≈ $2 · ~9 min']);
  assert.equal(ui.el.querySelector('.shape-choice'), null);
  assert.equal(ui.el.querySelector('.shape-chips'), null);
  assert.equal(ui.el.querySelector('.shape-nudge-list'), null);
  assert.deepEqual(triggers().map((b) => b.textContent), ['Engineering', 'QA and Security']);
  assert.equal(ui.el.querySelector('.shape-lead-line').textContent, 'You lead as Engineering, supported by QA and Security.');
  assert.equal(ui.blocked(), false);
});

test('no estimate → "no estimate yet"; a card without a size reads "This task"', async () => {
  const a = await reqCard({ estimates: null });
  assert.deepEqual(texts(a.ui.el, '.shape-facts'), ['Large task · no estimate yet']);
  const b = await reqCard({ size: null, estimates: { asIs: null, shaped: est(30, 1, 84) } });
  assert.deepEqual(texts(b.ui.el, '.shape-facts'), ['This task · ≈ $31 · ~84 min']);
  assert.equal(b.ui.requirements, false);
});

test('first time (no saved lead, or the profile fetch fails): "pick a role", nothing checked, blocked until a pick', async () => {
  for (const setup of [{ lead: null }, { fail: true }]) {
    stubAnswerer(setup);
    _resetAnswerer();
    const d = flagDoc();
    const ui = shapeCardExtras(d, { shape: nudge() });
    d.body.appendChild(ui.el);
    assert.equal(ui.blocked(), true, 'blocked before the profile loads');
    assert.equal(ui.el.querySelector('.shape-lead-pick'), null, 'the sentence paints after the profile');
    await tick();
    const [lead] = [...ui.el.querySelectorAll('.shape-lead-pick')];
    assert.equal(lead.textContent, 'pick a role');
    assert.equal(ui.blocked(), true);
    lead.click();
    assert.equal(menuItems(d).filter((i) => i.getAttribute('aria-checked') === 'true').length, 0);
    menuItems(d)[2].click();
    assert.equal(ui.blocked(), false);
    assert.equal(lead.textContent, 'Design');
  }
});

test('the lead menu: six labelled radios, the saved lead says "you, last time", keys move, Escape returns focus', async () => {
  const { d, triggers } = await reqCard({}, { lead: 'qa' });
  const [lead] = triggers();
  lead.click();
  const items = menuItems(d);
  assert.deepEqual(items.map((i) => i.getAttribute('role')), Array(6).fill('menuitemradio'));
  assert.deepEqual(items.map((i) => i.querySelector('.wfv-menu-l').textContent), ['Product', 'Engineering', 'Design', 'QA', 'Security', 'DevOps']);
  assert.deepEqual(items.map((i) => i.getAttribute('aria-checked')), ['false', 'false', 'false', 'true', 'false', 'false']);
  assert.deepEqual(items.map((i) => i.querySelector('.wfv-menu-hint')?.textContent ?? null), [null, null, null, 'you, last time', null, null]);
  assert.equal(d.activeElement, items[0]);
  keyOn(items[0], 'ArrowDown');
  assert.equal(d.activeElement, items[1]);
  keyOn(items[1], 'End');
  assert.equal(d.activeElement, items[5]);
  keyOn(items[5], 'Home');
  assert.equal(d.activeElement, items[0]);
  keyOn(items[0], 'Escape');
  assert.equal(d.querySelector('.wfv-menu'), null);
  assert.equal(d.activeElement, lead);
  assert.equal(puts.length, 0, 'moving through a menu saves nothing');
});

test('the supporters menu: switch rows without Product or the lead; a toggle keeps it open; emptied reads "no one else"', async () => {
  const { d, ui, triggers } = await reqCard();
  const [, supp] = triggers();
  supp.click();
  const rows = menuItems(d);
  assert.deepEqual(rows.map((r) => r.getAttribute('role')), Array(rows.length).fill('menuitemcheckbox'));
  assert.deepEqual(rows.map((r) => r.querySelector('b').textContent), ['QA', 'Design', 'Security', 'DevOps', 'Release', "Devil's advocate"]);
  assert.equal(rows.some((r) => /Product|Engineering/.test(r.textContent)), false);
  assert.deepEqual(rows.map((r) => r.getAttribute('aria-checked')), ['true', 'false', 'true', 'false', 'false', 'false']);
  rows[0].click();
  rows[2].click();
  assert.ok(d.querySelector('.wfv-menu'), 'the menu stays open');
  assert.equal(supp.textContent, 'no one else');
  assert.deepEqual(ui.body().shape.perspectives, ['product', 'architect']);
  rows[1].click();
  assert.equal(supp.textContent, 'Design');
  assert.equal(puts.length, 0);
});

test('body(): lead, the size, and the perspectives product + lead + supporters in list order', async () => {
  const { ui, triggers } = await reqCard();
  assert.deepEqual(ui.body(), { workflowId: 'wf_shape', shape: { lead: 'architect', perspectives: ['product', 'architect', 'qa', 'security'], size: 'large' } });
  triggers()[0].click();
  menuItems(triggers()[0].ownerDocument)[0].click();                       // lead → Product
  assert.deepEqual(ui.body().shape, { lead: 'product', perspectives: ['product', 'architect', 'qa', 'security'], size: 'large' });
});

test('commit(): saves a lead that differs from the profile once; the same lead saves nothing; a failed save raises the error toast', async () => {
  const { d, ui, triggers } = await reqCard();
  ui.commit();
  await tick();
  assert.equal(puts.length, 0, 'the saved lead is the picked one');
  triggers()[0].click();
  menuItems(d)[3].click();                                                // QA
  assert.equal(puts.length, 0, 'a pick alone does not save');
  ui.commit();
  await tick();
  assert.deepEqual(puts, [{ lead: 'qa' }]);
  ui.commit();
  await tick();
  assert.equal(puts.length, 1, 'now the profile holds it');
  const f = await reqCard({}, { lead: null });
  stubAnswerer({ lead: null, putFails: true });
  f.triggers()[0].click();
  menuItems(f.d)[1].click();
  f.ui.commit();
  await tick(); await tick();
  assert.match(f.d.querySelector('.toast.err .tt')?.textContent ?? '', /Could not save your lead role\. It is used for this run only\./);
});

test('commit() twice before the save settles sends one PUT; after it settles the same lead sends none, another lead one', async () => {
  const { d, ui, triggers } = await reqCard();
  triggers()[0].click();
  menuItems(d)[3].click();                                                // QA
  ui.commit();
  ui.commit();
  assert.equal(puts.length, 1, 'a double click on Shape sends one PUT');
  await tick();
  ui.commit();
  await tick();
  assert.equal(puts.length, 1, 'the saved lead is not sent again');
  triggers()[0].click();
  menuItems(d)[2].click();                                                // Design
  ui.commit();
  await tick();
  assert.deepEqual(puts, [{ lead: 'qa' }, { lead: 'ux' }]);
});

test('the lead menu: ArrowUp wraps from the first item to the last and moves up; Enter and Space on a trigger are left to native activation, which opens the menu on the first item', async () => {
  const { d, triggers } = await reqCard();
  const [lead] = triggers();
  assert.equal(lead.tagName, 'BUTTON');
  assert.equal(lead.hasAttribute('aria-disabled'), false);
  for (const key of ['Enter', ' ']) assert.equal(keyOn(lead, key).defaultPrevented, false, `${JSON.stringify(key)} reaches the native button`);
  lead.click();
  const items = menuItems(d);
  assert.equal(d.activeElement, items[0]);
  keyOn(items[0], 'ArrowUp');
  assert.equal(d.activeElement, items[5], 'wraps to the last');
  keyOn(items[5], 'ArrowUp');
  assert.equal(d.activeElement, items[4]);
  lead.click();
  assert.equal(d.querySelector('.wfv-menu'), null, 'a second activation closes it');
});

test('the supporters menu: Escape after a toggle closes it and returns focus to the supporters trigger', async () => {
  const { d, triggers } = await reqCard();
  const [, supp] = triggers();
  supp.click();
  const rows = menuItems(d);
  rows[0].click();
  assert.ok(d.querySelector('.wfv-menu'));
  keyOn(rows[0], 'Escape');
  assert.equal(d.querySelector('.wfv-menu'), null);
  assert.equal(d.activeElement, supp);
});

test('shape-lead-change fires when the sentence paints and when the lead is picked', async () => {
  stubAnswerer({ lead: null });
  const d = flagDoc();
  const ui = shapeCardExtras(d, { shape: nudge() });
  let n = 0;
  ui.el.addEventListener('shape-lead-change', () => { n += 1; });
  await tick();
  assert.equal(n, 1);
  ui.el.querySelector('.shape-lead-pick').click();
  menuItems(d)[1].click();
  assert.equal(n, 2);
});

test('small: the facts line and today\'s chips; no sentence; today\'s body', async () => {
  stubAnswerer({ lead: 'qa' });
  const d = flagDoc();
  const ui = shapeCardExtras(d, { shape: nudge({ size: 'small', openDecisions: ['a', 'b'] }) });
  await tick();
  assert.equal(ui.requirements, false);
  assert.deepEqual(texts(ui.el, '.shape-facts'), ['Small task · ≈ $2 · ~9 min']);
  assert.ok(ui.el.querySelector('.shape-chips'));
  assert.equal(ui.el.querySelector('.shape-lead-pick'), null);
  assert.equal(ui.el.querySelector('.shape-choice'), null);
  assert.equal(ui.blocked(), false);
  assert.deepEqual(ui.body(), { workflowId: 'wf_shape', shape: { perspectives: ['product', 'architect'], size: 'small' } });
});

// Literal, captured before the direct-card change: with the flag off this card must never change, byte for byte.
const GOLDEN_DIRECT_CARD = `<div class="shape-card"><div class="shape-chips" role="group" aria-label="Perspectives"><button type="button" class="shape-chip on" data-perspective="product" title="Problem, goal, users, success criteria, out of scope." aria-pressed="true" disabled="" data-locked="1">Product</button><button type="button" class="shape-chip on" data-perspective="qa" title="Acceptance criteria as testable checks, a test plan with file names." aria-pressed="true">QA</button><button type="button" class="shape-chip on" data-perspective="security" title="Trust boundaries, inputs, secrets, permissions, abuse cases." aria-pressed="true">Security</button><button type="button" class="shape-chip-more">+ 5 more</button></div></div>`;

// A direct Shaper card (card.shape): the same card as a nudged one when the run will use the
// requirements workflow, the small rule otherwise. It has no estimates.
async function directCard(shape, { lead = 'architect', flags } = {}) {
  stubAnswerer({ lead });
  const d = flagDoc(flags);
  const ui = shapeCardExtras(d, { shape });
  d.body.appendChild(ui.el);
  await tick();
  return { d, ui };
}

test('direct card, large: the requirements layout', async () => {
  const { ui } = await directCard({ perspectives: ['qa', 'security'], size: 'large' });
  assert.equal(ui.requirements, true);
  assert.deepEqual(texts(ui.el, '.shape-facts'), ['Large task · no estimate yet']);
  assert.equal(ui.el.querySelector('.shape-lead-line').textContent, 'You lead as Engineering, supported by QA and Security.');
  assert.equal(ui.el.querySelector('.shape-chips'), null);
  assert.equal(ui.chipsEl, undefined);
});

test('direct card body: the picks, slices and size', async () => {
  const large = await directCard({ perspectives: ['qa', 'security'], slices: 'off', size: 'large' });
  assert.deepEqual(large.ui.body(), { workflowId: 'wf_shape', shape: { lead: 'architect', perspectives: ['product', 'architect', 'qa', 'security'], slices: 'off', size: 'large' } });
  const medium = await directCard({ perspectives: ['qa'], size: 'medium' });
  assert.equal(medium.ui.requirements, true);
  assert.deepEqual(medium.ui.body().shape, { lead: 'architect', perspectives: ['product', 'architect', 'qa'], size: 'medium' });
  const fit = await directCard({ perspectives: ['fit', 'qa'], size: 'large' });
  assert.ok(fit.ui.body().shape.perspectives.includes('fit'), 'a pick of fit stays in the body');
});

test('direct card, small: the facts line and chipsEl; no lead in the body', async () => {
  const { ui } = await directCard({ perspectives: ['qa'], size: 'small' }, { lead: 'qa' });
  assert.equal(ui.requirements, false);
  assert.deepEqual(texts(ui.el, '.shape-facts'), ['Small task · no estimate yet']);
  assert.ok(ui.chipsEl.matches('.shape-chips'));
  assert.equal(ui.el.querySelector('.shape-lead-pick'), null);
  assert.equal(ui.blocked(), false);
  assert.deepEqual(ui.body(), { workflowId: 'wf_shape', shape: { perspectives: ['product', 'qa'], size: 'small' } });
});

test('direct card, no size: "This task", the same as small', async () => {
  const { ui } = await directCard({ perspectives: ['qa'] }, { lead: 'qa' });
  assert.equal(ui.requirements, false);
  assert.deepEqual(texts(ui.el, '.shape-facts'), ['This task · no estimate yet']);
  assert.ok(ui.chipsEl.matches('.shape-chips'));
  assert.deepEqual(ui.body(), { workflowId: 'wf_shape', shape: { perspectives: ['product', 'qa'] } });
});

test('card and run agree for every size', async () => {
  for (const size of [undefined, 'small', 'medium', 'large']) {
    for (const perspectives of [['qa'], ['ux', 'qa']]) {
      const { ui } = await directCard({ perspectives, ...(size ? { size } : {}) });
      const res = resolveShapeRequest(ui.body());
      assert.equal(res.ok, true, res.error);
      assert.equal(SHAPE_REQ_WORKFLOW_IDS.includes(res.workflowId), ui.requirements, `${size} ${perspectives}`);
      assert.match(res.workflowId, perspectives.includes('ux') ? /^wf_shape_ux/ : /^wf_shape(_req)?$/);
    }
  }
});

// ── Shaper small runs B2: the Start step's body (renderCareStart) ──
import { renderCareStart } from '../ui/public/shape/proposal.mjs';
import { questionFocusTarget } from '../ui/public/shape/step-card.mjs';
import { CARE_TABLE, careGivesUp, careGivesUpSentence, careFactsOf, worcaCarePick } from '../src/shared/shape/feature-record.mjs';
// A namespace read, so a missing new export (careRunCount) fails only its own tests.
import * as SLICES from '../src/shared/shape/slices.mjs';

const careEst = (costUsd) => ({ costUsd, minutes: 10, perRun: costUsd });
const CARE_PQ = (over = {}) => ({ id: 'care-1', kind: 'care', care: {
  size: 'large', facts: { touches: ['payments'], requirements: 16, subsystems: [], screens: false, size: 'large' },
  pick: { position: 'thorough', reason: 'Worca picks Thorough: it touches payments' },
  positions: { lean: { description: 'Lean does', estimate: careEst(18) }, balanced: { description: 'Balanced does', estimate: careEst(18) }, thorough: { description: 'Thorough does', estimate: careEst(24) } },
  estimateCap: 'Lean and Balanced differ in fix cycles and models, which recorded step costs do not show yet',
  history: { lean: { enough: true, features: 6, line: 'Lean · 2.1 changes after ship per feature · ≈ $36 each · 6 features' },
    balanced: { enough: false, features: 1, line: 'Balanced: not enough history yet' }, thorough: { enough: false, features: 0, line: 'Thorough: not enough history yet' } },
  names: { everyday: 'Sonnet', strong: 'Opus', second: 'GPT' }, modelsLine: null, ...over } });
/** The body inside a `.qpanel` in a fresh document, as the run card hosts it. */
function careBody(pq = CARE_PQ(), deps = {}, { flags } = {}) {
  const d = flagDoc(flags);
  const panel = d.createElement('div'); panel.className = 'qpanel';
  d.body.appendChild(panel);
  const posted = [];
  const r = renderCareStart(d, pq, { title: 'Your turn: how much care?', chip: 'Start', submit: (p) => { posted.push(p); return true; }, ...deps });
  r.render(panel);
  return { d, panel, r, posted, row: (k) => panel.querySelector(`.rd-kv-row[data-fact="${k}"]`) };
}
const seg = (panel) => [...panel.querySelector('.care-start > .rd-kv .seg').children];
/** The Effort line's three radios (shaperSmallRuns on: the Start card's picker). */
const radios = (panel) => [...panel.querySelectorAll('.care-start > .rd-kv [role="radiogroup"] [role="radio"]')];
const checkedOf = (panel) => radios(panel).map((r) => r.getAttribute('aria-checked'));
const click = (b) => b.dispatchEvent(new b.ownerDocument.defaultView.MouseEvent('click', { bubbles: true }));
const settle = () => new Promise((r) => setTimeout(r, 0));

test('B2 renderCareStart: one .seg with 3 buttons, the pick pressed with data-preset, under the chip Start', () => {
  const { panel, row } = careBody();
  assert.equal(panel.querySelectorAll('.seg').length, 1);
  const bs = seg(panel);
  assert.deepEqual(bs.map((b) => b.textContent), ['Lean', 'Balanced', 'Thorough']);
  assert.deepEqual(bs.map((b) => b.getAttribute('aria-pressed')), ['false', 'false', 'true']);
  assert.equal(bs[2].dataset.preset, '1');
  assert.equal(panel.querySelector('.ask-mcard-kind').textContent, 'Start');
  const segEl = panel.querySelector('.seg');
  assert.equal(segEl.getAttribute('aria-labelledby'), row('care').querySelector('.rd-kv-k').id);
  assert.equal(row('care').querySelector('.rd-kv-k').textContent, 'Care');
  assert.equal(row('size').querySelector('.rd-kv-v').textContent, 'Large · about 16 requirements');
  assert.equal(row('care').querySelector('.cap').textContent, 'Worca picks Thorough: it touches payments');
  assert.equal(row('gives').hidden, true, 'at the pick: no Gives up row');
  assert.equal(row('models').hidden, true, 'no modelsLine: no Models row');
  assert.equal(row('does').querySelector('.rd-kv-v').textContent, 'Thorough does');
});

test('B2 renderCareStart: below the pick one Gives up sentence with "Recorded as your choice", the rest in a closed "All N differences" fold; back at the pick none', () => {
  const { panel, row } = careBody();
  const bs = seg(panel);
  click(bs[0]);
  const line = row('gives').querySelector('.care-gives');
  assert.equal(line.firstChild.textContent, careGivesUpSentence('lean', 'thorough'));
  assert.equal(line.querySelector('.cap').textContent.trim(), 'Recorded as your choice', 'the cap sits on the same line');
  assert.equal(row('gives').querySelectorAll('.cap').length, 1);
  const b = row('gives').querySelector('.plan-fold');
  assert.equal(b.querySelector('.plan-fold-text').textContent, 'All 8 differences');
  assert.equal(b.getAttribute('aria-expanded'), 'false');
  const rows = row('gives').querySelector('.plan-checks');
  assert.equal(rows.hidden, true, 'the fold is closed by default');
  click(b);
  assert.equal(rows.hidden, false);
  assert.deepEqual([...rows.children].map((x) => x.textContent), careGivesUp('lean', 'thorough', { everyday: 'Sonnet', strong: 'Opus', second: 'GPT' }));
  click(bs[1]);
  assert.equal(row('gives').querySelector('.plan-fold-text').textContent, 'All 7 differences');
  assert.equal(row('gives').querySelector('.plan-checks').hidden, false, 'the fold stays as the person left it');
  click(bs[0]);
  assert.equal(bs[2].dataset.preset, undefined, 'data-preset removed below the pick');
  assert.equal(row('does').querySelector('.rd-kv-v').textContent, 'Lean does');
  assert.equal(panel.querySelector('.care-fold .plan-fold-text').textContent, 'What Lean does');
  assert.equal(row('estimate').querySelector('b').textContent, 'Lean ≈ $18');
  click(bs[2]);
  assert.equal(row('gives').hidden, true);
  assert.equal(bs[2].dataset.preset, '1');
});

test('B2 renderCareStart: the fold lists the 8 table rows and ends with the "In every position" cap', () => {
  const { panel } = careBody();
  const b = panel.querySelector('.care-fold');
  assert.equal(b.getAttribute('aria-expanded'), 'false');
  click(b);
  assert.equal(b.getAttribute('aria-expanded'), 'true');
  const body = panel.querySelector('.care-fold-body');
  assert.equal(body.querySelectorAll('.rd-kv-row:not([hidden])').length, 8);
  assert.match(body.lastElementChild.textContent, /^In every position: every requirement is owned by one run or confirmed by a person/);
  assert.equal(body.lastElementChild.className, 'cap');
});

test('B2 renderCareStart: estimates, the cap, History; null and thin cells read "not enough history yet", all-null rows collapse', () => {
  const { row } = careBody();
  const e = row('estimate').querySelector('.rd-kv-v').textContent;
  assert.match(e, /^Lean ≈ \$18 · Balanced ≈ \$18 · Thorough ≈ \$24/);
  assert.match(e, /the whole build, from recorded step costs/);
  assert.match(e, /Lean and Balanced differ/);
  const h = [...row('history').querySelectorAll('.rd-kv-v > div > div')].map((x) => x.textContent);
  assert.deepEqual(h, ['Lean · 2.1 changes after ship per feature · ≈ $36 each · 6 features', 'Balanced: not enough history yet', 'Thorough: not enough history yet']);
  const thin = careBody(CARE_PQ({ size: null, positions: { lean: { description: 'l', estimate: null }, balanced: { description: 'b', estimate: careEst(3) }, thorough: { description: 't', estimate: null } },
    estimateCap: null, history: {} }));
  assert.equal(thin.row('size').querySelector('.rd-kv-v').textContent, 'Size not known yet');
  assert.match(thin.row('estimate').textContent, /Lean: not enough history yet · Balanced ≈ \$3\.00 · Thorough: not enough history yet/);
  assert.match(thin.row('estimate').textContent, /one run, from recorded step costs/);
  assert.equal(thin.row('history').querySelector('.rd-kv-v').textContent, 'Quality figures per position: not enough history yet');
  const none = careBody(CARE_PQ({ positions: { lean: { description: 'l', estimate: null }, balanced: { description: 'b', estimate: null }, thorough: { description: 't', estimate: null } } }));
  assert.equal(none.row('estimate').querySelector('.rd-kv-v').textContent, 'not enough history yet');
});

test('B2 renderCareStart: the models line shows only with modelsLine', () => {
  const { row } = careBody(CARE_PQ({ modelsLine: "Models: your project's picks are kept for 3 agents" }));
  assert.equal(row('models').hidden, false);
  assert.equal(row('models').querySelector('.rd-kv-v').textContent, "your project's picks are kept for 3 agents");
});

test('B2 renderCareStart: exactly one btn-primary "Start requirements" in .plan-actions; questionFocusTarget returns it; it posts the position', async () => {
  const { d, panel, posted } = careBody();
  const prim = panel.querySelectorAll('.btn-primary');
  assert.equal(prim.length, 1);
  assert.equal(prim[0].textContent, 'Start requirements');
  assert.ok(prim[0].closest('.plan-actions'));
  assert.equal(questionFocusTarget(d.body), prim[0]);
  click(seg(panel)[1]);
  click(prim[0]);
  await settle();
  assert.deepEqual(posted, [{ care: { position: 'balanced' } }]);
});

test('B2 renderCareStart: a 422 shows in .plan-err role=alert, keeps the selection, and returns focus to the button', async () => {
  let r = null;
  const deps = { submit: () => { r.setErrors([{ field: 'care', message: 'Care must be Lean, Balanced or Thorough.' }]); return false; } };
  const body = careBody(CARE_PQ(), deps);
  r = body.r;
  const { d, panel } = body;
  // Chromium blurs a focused button when it is disabled (focus-after-disable): blur first, then set.
  const proto = d.defaultView.HTMLButtonElement.prototype;
  const desc = Object.getOwnPropertyDescriptor(proto, 'disabled');
  Object.defineProperty(proto, 'disabled', { configurable: true, get: desc.get, set(v) { if (v) this.blur(); desc.set.call(this, v); } });
  click(seg(panel)[0]);
  const go = panel.querySelector('.btn-primary');
  go.focus();
  click(go);
  assert.equal(go.disabled, true, 'sending: the button is disabled');
  await settle(); await settle();
  const err = panel.querySelector('.plan-err');
  assert.equal(err.getAttribute('role'), 'alert');
  assert.equal(err.hidden, false);
  assert.equal(err.textContent, 'Care must be Lean, Balanced or Thorough.');
  assert.ok(err.closest('.rd-kv-row[data-fact="care"]'), 'under the dial');
  assert.equal(seg(panel)[0].getAttribute('aria-pressed'), 'true', 'the selection is kept');
  assert.equal(go.disabled, false);
  assert.equal(d.activeElement, go);
  assert.deepEqual(r.collect(), { care: { position: 'lean' } });
});

// Small runs B3 (D21, D22): the flag adds Compliance to the chips and the lead menu; the lead is asked once, then kept.
test('small runs flag: off, the chips and the lead menu list 0 Compliance; on, 1 each', async () => {
  for (const [flags, n] of [['', 0], ['shaperSmallRuns', 1]]) {
    stubAnswerer({ lead: 'architect' });
    _resetAnswerer();
    const d = flagDoc(flags);
    const small = shapeCardExtras(d, { shape: nudge({ size: 'small', perspectives: ['architect'] }) });
    d.body.appendChild(small.el);
    const more = small.el.querySelector('.shape-chip-more');
    if (more) more.click();
    assert.equal([...small.el.querySelectorAll('.shape-chip')].filter((c) => c.dataset.perspective === 'compliance').length, n, `chips, flags "${flags}"`);
    const { d: d2, triggers } = await reqCard({}, { flags });
    triggers()[0].click();
    assert.equal(menuItems(d2).filter((i) => i.querySelector('.wfv-menu-l').textContent === 'Compliance').length, n, `lead menu, flags "${flags}"`);
  }
});

test('small runs flag: a first pick is saved once (1 PUT); the next card shows the saved lead, sends nothing and never blocks', async () => {
  const first = await reqCard({}, { lead: null, flags: 'shaperSmallRuns' });
  const [lead] = first.triggers();
  assert.equal(lead.textContent, 'pick a role');
  assert.equal(first.ui.blocked(), false, 'under the flag a missing role never blocks');
  lead.click();
  menuItems(first.d).find((i) => i.querySelector('.wfv-menu-l').textContent === 'Compliance').click();
  assert.equal(first.ui.blocked(), false);
  first.ui.commit();
  await tick();
  assert.deepEqual(puts, [{ lead: 'compliance' }]);
  const next = await reqCard({}, { lead: 'compliance', flags: 'shaperSmallRuns' });
  assert.equal(next.triggers()[0].textContent, 'Compliance');
  assert.equal(next.ui.blocked(), false);
  next.ui.commit();
  await tick();
  assert.deepEqual(puts, [], 'the next card sends 0 PUTs');
  assert.equal(next.ui.body().shape.lead, 'compliance', 'the body sends the lead the card shows');
});

// ── Shaper ask screens, slice 2: the card reads the sent role (flag shaperSmallRuns) ──
const SHAPE_LEAD = INTENT_LEADS.shape;
const sentText = (role, body = 'Add export') => (role ? `${SHAPE_LEAD}\n\nAsking as: ${role}.\n\n${body}` : `${SHAPE_LEAD}\n\n${body}`);
const userRow = (text, blocks = []) => ({ role: 'user', text, blocks });
const answerRow = (blocks = [], text = 'ok') => ({ role: 'assistant', text, blocks });
const cardBlock = (id) => ({ kind: 'card', id, state: 'proposed' });
const noticeRow = (over = {}) => ({ role: 'user', text: '[worca event] the person acted on a card',
  blocks: [{ kind: 'notice', synthetic: true, text: 'Done', ...over }] });
const sentRoleOf = (rows, id) => {
  assert.equal(typeof PROPOSAL.sentShapeRole, 'function', 'proposal.mjs exports sentShapeRole');
  return PROPOSAL.sentShapeRole(rows, id);
};

test('R-arch-13 sentShapeRole: the role of the user message the card answers', () => {
  const rows = [userRow(sentText('compliance')), answerRow([cardBlock('card_1')])];
  assert.equal(sentRoleOf(rows, 'card_1'), 'compliance');
  assert.equal(sentRoleOf([userRow(`${SHAPE_LEAD}\n\nAsking as: qa.`), answerRow([cardBlock('card_1')])], 'card_1'), 'qa', 'the lead and the role line alone');
  assert.equal(sentRoleOf([userRow(sentText('architect')), answerRow([], 'thinking'), answerRow([cardBlock('card_1')])], 'card_1'), 'architect',
    'the nearest earlier user row, past an assistant row');
});

test('R-arch-13 sentShapeRole: null with no role line, an ordinary message, a missing card or no user row', () => {
  const answered = (text) => [userRow(text), answerRow([cardBlock('card_1')])];
  assert.equal(sentRoleOf(answered(sentText(null)), 'card_1'), null, 'no role paragraph');
  assert.equal(sentRoleOf(answered('Asking as: compliance.\n\nAdd export'), 'card_1'), null, 'not a Shaper message');
  assert.equal(sentRoleOf(answered('Add export'), 'card_1'), null, 'an ordinary message');
  assert.equal(sentRoleOf(answered(sentText('admin')), 'card_1'), null, 'not a lead key');
  assert.equal(sentRoleOf(answered(sentText('compliance')), 'card_9'), null, 'a block id that is not there');
  assert.equal(sentRoleOf([answerRow([cardBlock('card_1')]), userRow(sentText('compliance'))], 'card_1'), null, 'only a LATER user row');
  assert.equal(sentRoleOf([], 'card_1'), null);
});

test('R-arch-13 sentShapeRole: a synthetic notice row is skipped; a card in a later turn reads its own turn\'s message', () => {
  for (const notice of [noticeRow(), noticeRow({ quiet: true })]) {
    const rows = [userRow(sentText('compliance')), answerRow(), notice, answerRow([cardBlock('card_1')])];
    assert.equal(sentRoleOf(rows, 'card_1'), 'compliance');
  }
  const later = [userRow(sentText('compliance')), answerRow([cardBlock('card_1')]), userRow('and a second one'), answerRow([cardBlock('card_2')])];
  assert.equal(sentRoleOf(later, 'card_2'), null, 'the later message carries no role');
  assert.equal(sentRoleOf(later, 'card_1'), 'compliance');
  const turns = [userRow(sentText('compliance')), answerRow([cardBlock('card_1')]), userRow(sentText('qa')), answerRow([cardBlock('card_2')])];
  assert.equal(sentRoleOf(turns, 'card_2'), 'qa');
});

/** A card under the flag, built with `sentRole` through its own fetch. `calls` records that fetch AND the page's. */
function flagCard({ sentRole = null, lead = null, card = null, flags = 'shaperSmallRuns' } = {}) {
  _resetAnswerer();
  stubAnswerer({ lead });
  const stub = globalThis.fetch;
  const calls = [];
  const spy = (url, init = {}) => { calls.push(`${init.method || 'GET'} ${url}`); return stub(url, init); };
  globalThis.fetch = spy;
  const d = flagDoc(flags);
  const ui = shapeCardExtras(d, card || { shape: nudge({ perspectives: ['architect', 'qa', 'security'] }) }, { fetch: spy, sentRole });
  d.body.appendChild(ui.el);
  return { d, ui, calls };
}
const factRows = (ui) => [...ui.el.querySelectorAll('.rd-kv-row')];
const factKey = (r) => r.querySelector('.rd-kv-k').textContent;
const factValue = (r) => r.querySelector('.rd-kv-v');
const menuLabel = (i) => (i.querySelector('.wfv-menu-l') || i.querySelector('b')).textContent;
const sorted = (a) => [...a].sort();

test('R-qa-7: a message sent as Compliance renders "Compliance" as the first fact, no role sentence, and "Supported by" is the only control', async () => {
  const { ui, calls } = flagCard({ sentRole: 'compliance' });
  await tick();
  assert.equal(ui.requirements, true);
  assert.deepEqual(texts(ui.el, '.shape-facts'), ['Large task · ≈ $2 · ~9 min'], 'the facts line stays');
  assert.equal(ui.el.querySelectorAll('.shape-lead-line').length, 0);
  assert.doesNotMatch(ui.el.textContent, /You lead as|pick a role/);
  assert.ok(ui.el.querySelector('dl.rd-kv.shape-lead-facts'), 'the app\'s fact rows');
  const rows = factRows(ui);
  assert.deepEqual(rows.map(factKey), ['Your role', 'Supported by']);
  assert.deepEqual(rows.map((r) => r.hidden), [false, false]);
  assert.equal(factValue(rows[0]).textContent, 'Compliance');
  assert.equal(factValue(rows[0]).querySelector('button'), null, 'the sent role is plain text');
  assert.ok(rows[0].querySelector('.rd-kv-v[title="Sent with your message"], .rd-kv-v [title="Sent with your message"]'));
  const pickers = [...ui.el.querySelectorAll('.shape-lead-pick')];
  assert.equal(pickers.length, 1, 'one control');
  assert.equal(pickers[0].dataset.menu, 'shape-supporters');
  assert.ok(rows[1].contains(pickers[0]));
  assert.equal(pickers[0].textContent, 'Engineering, QA and Security');
  assert.equal(rows[0].querySelector('.rd-kv-k').id, ui.labelId);
  assert.ok(ui.labelId);
  assert.equal(ui.blocked(), false);
  assert.deepEqual(calls, [], 'R-arch-9: a card with a sent role reads no profile');
});

test('R-qa-8: the sent role leads the run even with the profile cleared; no /api/answerer read at all and nothing written back', async () => {
  const { ui, calls } = flagCard({ sentRole: 'compliance', lead: null });
  assert.equal(ui.blocked(), false, 'at once');
  assert.equal(ui.body().shape.lead, 'compliance', 'at once: nothing is awaited');
  await tick();
  const body = ui.body();
  assert.equal(body.workflowId, 'wf_shape');
  assert.equal(body.shape.lead, 'compliance');
  assert.equal(body.shape.size, 'large');
  assert.deepEqual(sorted(body.shape.perspectives), sorted(['product', 'compliance', 'architect', 'qa', 'security']));
  const res = resolveShapeRequest(body, { smallRuns: true });
  assert.equal(res.ok, true, res.error);
  assert.equal(res.shape.lead, 'compliance');
  ui.commit();
  await tick();
  assert.deepEqual(calls, [], 'a sent role is never read or written back');
  assert.deepEqual(puts, []);
});

test('R-arch-5: the sent role wins over the profile for the card\'s whole life, on a direct card too', async () => {
  const { ui, calls } = flagCard({ sentRole: 'compliance', lead: 'qa', card: { shape: { perspectives: ['qa'], size: 'medium' } } });
  await tick();
  assert.equal(factValue(factRows(ui)[0]).textContent, 'Compliance');
  assert.equal(ui.body().shape.lead, 'compliance');
  assert.deepEqual(sorted(ui.body().shape.perspectives), sorted(['product', 'compliance', 'qa']));
  assert.deepEqual(calls, []);
});

test('under the flag the sent role is never offered as a supporter, and is listed once in the body', async () => {
  for (const [role, label, perspectives] of [['compliance', 'Compliance', ['compliance', 'qa']], ['architect', 'Engineering', ['architect', 'qa']]]) {
    const { d, ui } = flagCard({ sentRole: role, card: { shape: nudge({ perspectives }) } });
    await tick();
    const supp = ui.el.querySelector('.shape-lead-pick[data-menu="shape-supporters"]');
    assert.ok(supp, 'the supporters picker');
    assert.equal(supp.textContent, 'QA', `${label} is not named as its own supporter`);
    supp.click();
    const names = menuItems(d).map(menuLabel);
    assert.ok(names.includes('QA'));
    assert.equal(names.includes(label), false, `${label} is not offered`);
    assert.deepEqual(sorted(ui.body().shape.perspectives), sorted(['product', role, 'qa']));
    menuItems(d).find((i) => menuLabel(i) === 'QA').click();
    assert.equal(supp.textContent, 'no one else');
    assert.deepEqual(sorted(ui.body().shape.perspectives), sorted(['product', role]));
  }
});

test('R-qa-9: no role sent, no saved lead: the picker is the first fact row, nothing blocks and the body names no lead', async () => {
  const { ui, calls } = flagCard({ lead: null });
  assert.equal(ui.blocked(), false, 'enabled before the profile lands');
  const early = factRows(ui);
  assert.deepEqual(early.map(factKey), ['Your role', 'Supported by'], 'the rows paint at once');
  assert.equal(factValue(early[0]).querySelector('.shape-lead-pick')?.textContent, 'pick a role');
  await tick();
  const rows = factRows(ui);
  assert.deepEqual(rows.map((r) => r.hidden), [false, false]);
  const lead = factValue(rows[0]).querySelector('.shape-lead-pick');
  assert.equal(lead.dataset.menu, 'shape-lead');
  assert.equal(lead.textContent, 'pick a role');
  assert.ok(factValue(rows[1]).querySelector('.shape-lead-pick[data-menu="shape-supporters"]'));
  assert.equal(ui.el.querySelectorAll('.shape-lead-line').length, 0);
  assert.equal(ui.el.querySelectorAll('.shape-lead-pick').length, 2);
  assert.equal(ui.blocked(), false);
  assert.equal('lead' in ui.body().shape, false);
  assert.deepEqual(sorted(ui.body().shape.perspectives), sorted(['product', 'architect', 'qa', 'security']));
  ui.commit();
  await tick();
  assert.deepEqual(puts, [], 'no pick: nothing saved');
  assert.deepEqual(calls, ['GET /api/answerer'], 'R-arch-9: read once, at build');
});

test('no role sent: the saved lead presets the picker ("you, last time") and the body sends the lead the card shows', async () => {
  const { d, ui, calls } = flagCard({ lead: 'architect' });
  await tick();
  const lead = factValue(factRows(ui)[0]).querySelector('.shape-lead-pick');
  assert.equal(lead.textContent, 'Engineering');
  _resetAnswerer(); stubAnswerer({ lead: null });
  assert.equal(ui.body().shape.lead, 'architect', 'the profile cleared after the build: the run still leads as the shown role');
  assert.deepEqual(sorted(ui.body().shape.perspectives), sorted(['product', 'architect', 'qa', 'security']), 'the shown lead is listed once, not as a supporter');
  ui.commit();
  await tick();
  assert.deepEqual(puts, []);
  const supp = ui.el.querySelector('.shape-lead-pick[data-menu="shape-supporters"]');
  assert.equal(supp.textContent, 'QA and Security', 'the shown lead is not its own supporter');
  supp.click();
  assert.equal(menuItems(d).map(menuLabel).includes('Engineering'), false);
  supp.click();
  lead.click();
  const hinted = menuItems(d).filter((i) => i.querySelector('.wfv-menu-hint'));
  assert.deepEqual(hinted.map((i) => [menuLabel(i), i.querySelector('.wfv-menu-hint').textContent]), [['Engineering', 'you, last time']]);
  assert.deepEqual(calls, ['GET /api/answerer']);
});

test('no role sent: a QA pick on the card leads the body, is saved by commit() with 1 PUT, and repaints the gate', async () => {
  const { d, ui, calls } = flagCard({ lead: 'architect' });
  let changes = 0;
  ui.el.addEventListener('shape-lead-change', () => { changes += 1; });
  await tick();
  const before = changes;
  const lead = factValue(factRows(ui)[0]).querySelector('.shape-lead-pick');
  lead.click();
  menuItems(d).find((i) => menuLabel(i) === 'QA').click();
  assert.equal(changes, before + 1, 'shape-lead-change on a pick');
  assert.equal(lead.textContent, 'QA');
  assert.equal(ui.blocked(), false);
  assert.equal(ui.body().shape.lead, 'qa');
  assert.deepEqual(sorted(ui.body().shape.perspectives), sorted(['product', 'qa', 'architect', 'security']));
  assert.deepEqual(puts, [], 'a pick alone does not save');
  ui.commit();
  await tick();
  assert.deepEqual(puts, [{ lead: 'qa' }]);
  assert.deepEqual(calls, ['GET /api/answerer', 'PUT /api/answerer'], 'R-arch-8: commit reads nothing');
});

test('R-arch-1: flag off, a sent role is ignored: the sentence, the block and the body are today\'s', async () => {
  const { ui } = flagCard({ sentRole: 'compliance', lead: null, flags: '' });
  assert.equal(ui.blocked(), true);
  await tick();
  assert.equal(ui.el.querySelector('.shape-lead-facts'), null);
  assert.equal(ui.el.querySelector('.shape-lead-line').textContent, 'You lead as pick a role, supported by Engineering, QA and Security.');
  assert.equal(ui.blocked(), true);
  const saved = flagCard({ sentRole: 'compliance', lead: 'architect', flags: '' });
  await tick();
  assert.equal(saved.ui.body().shape.lead, 'architect');
  assert.deepEqual(saved.calls, ['GET /api/answerer']);
});

test('flag on, a small card: a sent role changes nothing (chips, no picker, no lead)', async () => {
  const { ui } = flagCard({ sentRole: 'compliance', card: { shape: nudge({ size: 'small', perspectives: ['architect'] }) } });
  await tick();
  assert.equal(ui.requirements, false);
  assert.ok(ui.el.querySelector('.shape-chips'));
  assert.equal(ui.el.querySelector('.shape-lead-pick'), null);
  assert.equal(ui.el.querySelector('.rd-kv'), null);
  assert.equal(ui.blocked(), false);
  assert.equal('lead' in ui.body().shape, false);
});

// ── Effort in place of Care (R-po-3, R-qa-9): the Start card's row label and its own title, by the live flag ──
test('Effort, flag on: the Start card\'s row reads "Effort" (it still names the dial) and the title "Your turn: pick the effort"', () => {
  const { panel, row } = careBody(CARE_PQ(), { title: undefined }, { flags: 'shaperSmallRuns' });
  assert.equal(row('care').querySelector('.rd-kv-k').textContent, 'Effort');
  assert.equal(row('care').querySelector('[role="radiogroup"]').getAttribute('aria-labelledby'), row('care').querySelector('.rd-kv-k').id);
  assert.equal(panel.querySelector('.ask-mcard-title').textContent, 'Your turn: pick the effort');
});

test('Effort, flag off: the Start card\'s row reads "Care" and the title "Your turn: how much care?", also after a flag-on render', () => {
  careBody(CARE_PQ(), { title: undefined }, { flags: 'shaperSmallRuns' });
  const { panel, row } = careBody(CARE_PQ(), { title: undefined });
  assert.equal(row('care').querySelector('.rd-kv-k').textContent, 'Care');
  assert.equal(panel.querySelector('.ask-mcard-title').textContent, 'Your turn: how much care?');
});

// ── The Start ask's fixtures. With shaperSmallRuns on, the size, the requirements and the runs are said by the one sentence
// under the step title, and the pick reason leaves the requirement count to it. With the flag off the Size row says them.
const FLAG = { flags: 'shaperSmallRuns' };
/** The Start ask for `requirements` at Worca's pick `position`. */
const pickPQ = (position, requirements, { size = 'large', reason = `Worca picks ${position}`, subsystems = [] } = {}) => CARE_PQ({
  size, facts: { touches: [], requirements, subsystems, screens: false, size }, pick: { position, reason } });
/** The Start ask as the real facts and the real pick build it for a prompt of a Shaper size. */
const realPQ = (prompt, size) => {
  const facts = careFactsOf({ prompt, size });
  return CARE_PQ({ size: facts.size, facts, pick: worcaCarePick(facts) });
};
const sizeText = (body) => body.row('size').querySelector('.rd-kv-v').textContent;
const reasonText = (body) => body.row('care').querySelector('.cap').textContent;
/** Flag on: the reason is only in the Effort line's tooltip. */
const tipText = (body) => body.row('care').querySelector('.effort-line')?.getAttribute('title');
test('slice 9 renderCareStart: the reason drops the requirement count, so it shows once', () => {
  for (const [facts, original, flagOnTip] of [
    [{ requirements: 16, subsystems: [] },
      'Worca picks Balanced: it touches nothing sensitive, about 16 requirements',
      'Medium task: it touches nothing sensitive. Worca suggested Balanced (≈ $18). You chose it.'],
    [{ requirements: 3, subsystems: ['server'] },
      'Worca picks Lean: about 3 requirements in one part (the server), no screen',
      'Simple task: in one part (the server), no screen. Worca suggested Lean (≈ $18). You chose it.'],
    [{ requirements: 3, subsystems: [] },
      'Worca picks Lean: about 3 requirements, nothing sensitive, no screen',
      'Simple task: nothing sensitive, no screen. Worca suggested Lean (≈ $18). You chose it.'],
  ]) {
    const size = facts.requirements === 16 ? 'large' : 'small';
    const pick = worcaCarePick({ touches: [], screens: false, size, ...facts });
    assert.equal(pick.reason, original, 'fixture: the reason Worca really writes');
    const pq = CARE_PQ({ size, facts: { touches: [], screens: false, size, ...facts }, pick });
    const on = careBody(pq, {}, FLAG);
    assert.equal(tipText(on), flagOnTip);
    assert.deepEqual(texts(on.row('care'), '.cap'), ['fixed after Start'], 'flag on: no visible reason line');
    const count = new RegExp(`about ${facts.requirements} story criteria`, 'g');
    assert.equal((on.panel.textContent.match(count) || []).length, 1, `${original}: "about N story criteria" shows once`);
    assert.match(whyOf(on.panel) || '', count, `${original}: in the sentence`);
    assert.equal(pq.care.pick.reason, original, 'the recorded reason is not changed');
    assert.equal(reasonText(careBody(pq)), original, 'flag off: the reason as today');
  }
});

test('H7 renderCareStart: a pick reason counting criteria shows the same Effort reason as one counting requirements', () => {
  for (const [position, requirements, oldReason, newReason, size] of [
    ['lean', 4, 'Worca picks Lean: about 4 requirements in one part (the server), no screen',
      'Worca picks Lean: about 4 criteria in one part (the server), no screen', 'small'],
    ['lean', 1, 'Worca picks Lean: about 1 requirements, nothing sensitive, no screen',
      'Worca picks Lean: about 1 criterion, nothing sensitive, no screen', 'small'],
    ['balanced', 16, 'Worca picks Balanced: it touches nothing sensitive, about 16 requirements',
      'Worca picks Balanced: it touches nothing sensitive, about 16 criteria', 'large'],
  ]) {
    const tipOf = (reason) => tipText(careBody(pickPQ(position, requirements, { size, reason }), {}, FLAG));
    const was = tipOf(oldReason);
    assert.ok(was && !was.includes(`about ${requirements} `), `fixture: the old count is cut (${was})`);
    assert.equal(tipOf(newReason), was, newReason);
  }
});

test('R-qa-4 renderCareStart: flag on, a pick reason holding the old security words shows "security or compliance rules" in the Effort tooltip; flag off, as saved', () => {
  for (const [prompt, want] of [['meet SOC 2 compliance requirements', 'security or compliance rules'],
    ['take payments and meet SOC 2 compliance requirements', 'payments and security or compliance rules']]) {
    const pq = realPQ(prompt, 'medium');   // picked without the gate: the old words, as saved before the new ones
    const saved = pq.care.pick.reason;
    assert.match(saved, /security or compliance requirements$/, 'fixture: a reason in the old words');
    const on = careBody(pq, {}, FLAG);
    assert.ok((tipText(on) || '').includes(`: it touches ${want}. Worca suggested Thorough`), tipText(on));
    // No copy of the reason on the card keeps the old words: text, tooltip or screen-reader description.
    const strings = [on.panel.textContent, ...[...on.panel.querySelectorAll('*')]
      .flatMap((el) => ['title', 'aria-label', 'aria-description', 'data-tooltip'].map((a) => el.getAttribute(a) || ''))];
    assert.deepEqual(strings.filter((s) => s.includes('security or compliance requirements')), []);
    assert.equal(pq.care.pick.reason, saved, 'the recorded reason is not changed');
    assert.equal(reasonText(careBody(pq)), saved, 'flag off: the reason as saved');
  }
});

test('slice 9 renderCareStart: flag off, the Size row is today\'s and names no run', () => {
  for (const [position, requirements, size, want] of [
    ['thorough', 16, 'large', 'Large · about 16 requirements'],
    ['balanced', 3, 'small', 'Small · about 3 requirements'],
    ['lean', 3, 'small', 'Small · about 3 requirements'],
    ['balanced', null, null, 'Size not known yet'],
  ]) {
    const body = careBody(pickPQ(position, requirements, { size }));
    assert.equal(sizeText(body), want, `${position} ${size}`);
    assert.doesNotMatch(sizeText(body), /\bruns?\b/);
  }
});

// ── The Effort line on the Start card (R-ux-1): drawn only while shaperSmallRuns is on; with the flag off the card stays
// today's, the three-way control and the visible reason line included, also for a feature started with the flag. ──
/** The acceptance example's ask: 8 requirements, Worca's pick Thorough, no history. */
const EXAMPLE_PQ = () => CARE_PQ({ facts: { touches: ['payments'], requirements: 8, subsystems: [], screens: false, size: 'large' },
  positions: { lean: { description: 'Lean does', estimate: null }, balanced: { description: 'Balanced does', estimate: null }, thorough: { description: 'Thorough does', estimate: null } },
  estimateCap: null });
const noPickPQ = () => CARE_PQ({ pick: null });
const arrow = (n, k) => n.dispatchEvent(new n.ownerDocument.defaultView.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
const filledCount = (panel) => panel.querySelectorAll('.effort-stretch.is-filled').length;

test('Effort line, flag on: the care row shows one .effort-line and no .seg; a radiogroup "Effort" of Lean, Balanced and Thorough with one tab stop', () => {
  const { panel, row } = careBody(CARE_PQ(), {}, FLAG);
  assert.equal(row('care').querySelectorAll('.effort-line').length, 1);
  assert.equal(panel.querySelectorAll('.effort-line').length, 1);
  assert.equal(panel.querySelector('.seg'), null);
  assert.deepEqual(texts(row('care'), '.cap'), ['fixed after Start'], 'the reason is never a visible line');
  assert.doesNotMatch(panel.textContent, /Worca picks/);
  const group = row('care').querySelector('[role="radiogroup"]');
  const label = panel.ownerDocument.getElementById(group.getAttribute('aria-labelledby'));
  assert.equal(label, row('care').querySelector('.rd-kv-k'));
  assert.equal(label.textContent, 'Effort');
  assert.deepEqual(radios(panel).map((r) => r.getAttribute('aria-label')), ['Lean', 'Balanced', 'Thorough']);
  assert.deepEqual(radios(panel).map((r) => r.getAttribute('tabindex')), ['-1', '-1', '0']);
});

test('Effort line, flag on: Worca\'s pick is preselected with data-preset; below it the Gives up row shows and the preset goes, back at it both return', () => {
  const { panel, row } = careBody(CARE_PQ(), {}, FLAG);
  assert.deepEqual(checkedOf(panel), ['false', 'false', 'true']);
  const pickRadio = radios(panel)[2];
  assert.equal(pickRadio.dataset.preset, '1');
  assert.equal(panel.querySelectorAll('[data-preset]').length, 1);
  assert.equal(row('gives').hidden, true);
  click(radios(panel)[0]);
  assert.deepEqual(checkedOf(panel), ['true', 'false', 'false']);
  assert.equal(pickRadio.dataset.preset, undefined);
  assert.equal(row('gives').querySelector('.care-gives').firstChild.textContent, careGivesUpSentence('lean', 'thorough'));
  assert.equal(row('does').querySelector('.rd-kv-v').textContent, 'Lean does');
  assert.equal(row('estimate').querySelector('b').textContent, 'Lean ≈ $18');
  assert.equal(panel.querySelector('.care-fold .plan-fold-text').textContent, 'Estimate and what Lean does');
  assert.equal(filledCount(panel), 3, 'the fill stays at Worca\'s pick');
  click(radios(panel)[2]);
  assert.equal(pickRadio.dataset.preset, '1');
  assert.equal(row('gives').hidden, true);
});

test('Effort line, flag on: the upper label shows the estimate and the runs at the chosen level', () => {
  const { panel, row } = careBody(CARE_PQ(), {}, FLAG);
  const label = () => panel.querySelector('.effort-label')?.textContent;
  assert.equal(label(), 'Thorough · ≈ $24 · 8 runs');
  click(radios(panel)[1]);
  assert.equal(label(), 'Balanced · ≈ $18 · 6 runs');
  assert.deepEqual(radios(panel).map((r) => r.getAttribute('aria-description')), ['≈ $18 · 6 runs', '≈ $18 · 6 runs', '≈ $24 · 8 runs']);
  assert.equal(whyOf(panel), whySentence('large', 16, 'about 6 runs'), 'the sentence reads the runs at the chosen level');
});

test('Effort line, flag on: Worca picked Thorough, Left chooses Balanced, no history; Start posts care=balanced', async () => {
  const { panel, posted } = careBody(EXAMPLE_PQ(), {}, FLAG);
  radios(panel)[2].focus();
  arrow(radios(panel)[2], 'ArrowLeft');
  assert.deepEqual(checkedOf(panel), ['false', 'true', 'false']);
  assert.equal(panel.ownerDocument.activeElement, radios(panel)[1]);
  assert.equal(filledCount(panel), 3);
  assert.equal(panel.querySelector('.effort-label').textContent, 'Balanced · 3 runs');
  assert.equal(panel.querySelector('.effort-word').textContent, 'Complex task');
  assert.equal(panel.querySelector('.effort-lower').dataset.at, 'thorough');
  const tip = panel.querySelector('.effort-line').getAttribute('title');
  assert.ok(tip.endsWith('No estimate: not enough history yet.'), tip);
  assert.equal(panel.querySelector('[role="radiogroup"]').getAttribute('aria-description'), tip);
  click(panel.querySelector('.btn-primary'));
  await settle();
  assert.deepEqual(posted, [{ care: { position: 'balanced' } }]);
});

test('Effort line, flag on: Start posts exactly {care:{position}} for every level, and onPick hears each change', async () => {
  for (const [i, position] of [[0, 'lean'], [1, 'balanced'], [2, 'thorough']]) {
    const picks = [];
    const { panel, posted, r } = careBody(CARE_PQ(), { onPick: (p) => picks.push(p) }, FLAG);
    click(radios(panel)[i]);
    assert.deepEqual(r.collect(), { care: { position } });
    click(panel.querySelector('.btn-primary'));
    await settle();
    assert.deepEqual(posted, [{ care: { position } }]);
    assert.deepEqual(picks, position === 'thorough' ? [] : [position]);
  }
});

test('Effort line, flag on: with no pick the track is unfilled with no lower arrow or word, no data-preset and no Gives up row at any level', async () => {
  for (const pq of [noPickPQ(), CARE_PQ({ pick: { position: 'max', reason: 'r' } })]) {
    const { panel, row, posted } = careBody(pq, {}, FLAG);
    assert.deepEqual(checkedOf(panel), ['false', 'true', 'false'], 'Balanced is preselected, as today');
    for (const i of [1, 0, 2]) {
      click(radios(panel)[i]);
      assert.equal(filledCount(panel), 0);
      assert.equal(panel.querySelector('.effort-lower'), null);
      assert.equal(panel.querySelector('.effort-word'), null);
      assert.equal(panel.querySelector('[data-preset]'), null);
      assert.equal(row('gives').hidden, true, 'no Gives up row');
    }
    assert.match(panel.querySelector('.effort-line').getAttribute('title'), /^Worca made no suggestion\. You chose Thorough/);
    click(panel.querySelector('.btn-primary'));
    await settle();
    assert.deepEqual(posted, [{ care: { position: 'thorough' } }]);
  }
});

test('state: busy', async () => {
  let release = null;
  const picks = [];
  const { panel, r } = careBody(CARE_PQ(), { onPick: (p) => picks.push(p), submit: () => new Promise((res) => { release = res; }) }, FLAG);
  const go = panel.querySelector('.btn-primary');
  click(go);
  await settle();
  assert.equal(go.disabled, true);
  assert.equal(panel.querySelector('[role="radiogroup"]').getAttribute('aria-disabled'), 'true');
  assert.deepEqual(radios(panel).map((x) => x.getAttribute('aria-disabled')), ['true', 'true', 'true']);
  radios(panel)[2].focus();
  arrow(radios(panel)[2], 'ArrowLeft');
  click(radios(panel)[0]);
  assert.deepEqual(checkedOf(panel), ['false', 'false', 'true'], 'a key or a click changes nothing');
  assert.deepEqual(picks, []);
  assert.deepEqual(r.collect(), { care: { position: 'thorough' } });
  release(true);
  await settle(); await settle();
  assert.equal(go.disabled, false);
  assert.deepEqual(radios(panel).map((x) => x.getAttribute('aria-disabled') === 'true'), [false, false, false]);
  arrow(radios(panel)[2], 'ArrowLeft');
  assert.deepEqual(checkedOf(panel), ['false', 'true', 'false']);
});

test('state: 422', async () => {
  let r = null;
  const deps = { submit: () => { r.setErrors([{ field: 'care', message: 'Effort must be Lean, Balanced or Thorough.' }]); return false; } };
  const body = careBody(CARE_PQ(), deps, FLAG);
  r = body.r;
  const { d, panel } = body;
  // Chromium blurs a focused button when it is disabled (focus-after-disable): blur first, then set.
  const proto = d.defaultView.HTMLButtonElement.prototype;
  const desc = Object.getOwnPropertyDescriptor(proto, 'disabled');
  Object.defineProperty(proto, 'disabled', { configurable: true, get: desc.get, set(v) { if (v) this.blur(); desc.set.call(this, v); } });
  click(radios(panel)[0]);
  const go = panel.querySelector('.btn-primary');
  go.focus();
  click(go);
  assert.equal(go.disabled, true);
  await settle(); await settle();
  const err = panel.querySelector('.plan-err');
  assert.equal(err.hidden, false);
  assert.equal(err.textContent, 'Effort must be Lean, Balanced or Thorough.');
  assert.ok(err.closest('.rd-kv-row[data-fact="care"]'), 'under the line');
  assert.deepEqual(checkedOf(panel), ['true', 'false', 'false'], 'the selection is kept');
  assert.deepEqual(radios(panel).map((x) => x.getAttribute('aria-disabled') === 'true'), [false, false, false]);
  assert.equal(go.disabled, false);
  assert.equal(d.activeElement, go);
  assert.deepEqual(r.collect(), { care: { position: 'lean' } });
});

test('flag off: the Start card stays today\'s, also for a feature started with the flag: the three-way control, the visible reason line and no Effort line', async () => {
  careBody(CARE_PQ(), {}, FLAG); // the flag is read at each render, also after a flag-on card
  const pq = realPQ('Add card payments to checkout', 'large');
  const { panel, row, posted } = careBody(pq);
  assert.equal(panel.querySelector('.effort-line'), null);
  assert.equal(panel.querySelector('[role="radiogroup"], [role="radio"]'), null);
  assert.equal(panel.querySelectorAll('.seg').length, 1);
  assert.deepEqual(seg(panel).map((b) => b.textContent), ['Lean', 'Balanced', 'Thorough']);
  assert.deepEqual(seg(panel).map((b) => b.getAttribute('aria-pressed')), ['false', 'false', 'true']);
  assert.equal(reasonText({ row }), pq.care.pick.reason, 'the reason is a visible line, as today');
  assert.equal(row('care').querySelector('.rd-kv-k').textContent, 'Care');
  click(seg(panel)[1]);
  click(panel.querySelector('.btn-primary'));
  await settle();
  assert.deepEqual(posted, [{ care: { position: 'balanced' } }]);
  // The same ask with the flag on draws the line instead.
  const on = careBody(pq, {}, FLAG);
  assert.equal(on.panel.querySelectorAll('.effort-line').length, 1);
  assert.equal(on.panel.querySelector('.seg'), null);
});

// ── The Story on the first step (R-ux-4, R-sec-1, R-ux-5): the fold sits under the head, above the facts table ──────
const STORY = (over = {}) => ({ revision: 1, size: 'large', register: 'plain',
  parts: [{ id: 'who', label: 'Who is it for', text: 'Team leads.', by: 'refiner' },
    { id: 'trigger', label: 'What starts it', text: 'Every Monday', by: 'refiner' }],
  removed: [{ id: 'limits', label: 'Limits', by: 'refiner' }], ...over });
const STORY_HEAD = 'Story · Refiner filled in 2 parts your message left open · 1 open';
const hadObserver = Object.hasOwn(globalThis, 'ResizeObserver');
const realObserver = globalThis.ResizeObserver;
afterEach(() => { if (hadObserver) globalThis.ResizeObserver = realObserver; else delete globalThis.ResizeObserver; });
class QuietObserver { observe() {} unobserve() {} disconnect() {} }
/** The Start body in a `.qpanel` of `width` px (when given), with a ResizeObserver as every browser has. */
function storyBody(story, { width, flags = 'shaperSmallRuns', deps = {} } = {}) {
  const d = flagDoc(flags);
  d.defaultView.ResizeObserver = globalThis.ResizeObserver = QuietObserver;
  const panel = d.createElement('div'); panel.className = 'qpanel';
  if (width !== undefined) Object.defineProperty(panel, 'clientWidth', { configurable: true, get: () => width });
  d.body.appendChild(panel);
  const posted = [];
  const pq = CARE_PQ(story === undefined ? {} : { story });
  const r = renderCareStart(d, pq, { chip: 'Start', submit: (p) => { posted.push(p); return true; }, ...deps });
  r.render(panel);
  return { d, panel, r, posted, fold: panel.querySelector('.care-story'),
    head: panel.querySelector('.care-story button.plan-check-line') };
}
/** The panel's markup, with the per-render id counter taken out. */
const markup = (body) => body.panel.innerHTML.replace(/care-k-\d+/g, 'care-k-N');

test('Story: with the flag and a story the fold sits right under the sentence and above the facts table', () => {
  const { panel, fold: story, head } = storyBody(STORY());
  assert.ok(story, 'the fold is drawn');
  assert.equal(panel.querySelectorAll('.care-story').length, 1);
  assert.equal(story.parentElement, panel.querySelector('.care-start'));
  assert.ok(story.previousElementSibling.matches('p.care-why'), 'under the sentence');
  assert.ok(story.previousElementSibling.previousElementSibling.classList.contains('step-head'), 'the sentence under the head');
  assert.ok(story.nextElementSibling.matches('.rd-kv'), 'above the facts');
  assert.ok(story.nextElementSibling.querySelector(':scope > .rd-kv-row[data-fact="care"]'), 'the Start facts table');
  assert.equal(head.querySelector('.plan-fold-text').textContent, STORY_HEAD);
  assert.deepEqual([...story.querySelectorAll('.care-story-text')].map((e) => e.textContent), ['Team leads.', 'Every Monday']);
});

test('Story, R-qa-6: the step measures its own panel: shut and narrow at 520px, open and not narrow at 521px', () => {
  for (const [width, expanded, narrow] of [[520, 'false', true], [521, 'true', false]]) {
    const { fold: story, head } = storyBody(STORY(), { width });
    assert.ok(head, `${width}px: the fold is drawn`);
    assert.equal(head.getAttribute('aria-expanded'), expanded, `${width}px`);
    assert.equal(story.querySelector('.plan-checks').hidden, expanded === 'false', `${width}px: the rows`);
    assert.equal(story.classList.contains('is-narrow'), narrow, `${width}px: narrow`);
  }
});

test('Story: with the flag off a stored story changes nothing on the Start card, also after a flag-on render', () => {
  storyBody(STORY({ intro: true }));
  const off = storyBody(STORY({ intro: true }), { flags: '' });
  assert.equal(off.panel.querySelector('.care-story'), null);
  assert.equal(off.panel.querySelector('.ask-mcard-title').textContent, 'Your turn: how much care?');
  assert.equal(markup(off), markup(storyBody(undefined, { flags: '' })), 'the same markup as a run with no story');
});

test('Story: with the flag on and no story, or a record that is none, the Start card is the one without a story', () => {
  const without = markup(storyBody(undefined));
  for (const story of [null, 'text', STORY({ revision: 0 }), STORY({ parts: [], removed: [] })]) {
    const body = storyBody(story);
    assert.equal(body.panel.querySelector('.care-story'), null, JSON.stringify(story));
    assert.equal(markup(body), without, JSON.stringify(story));
  }
});

test('Story: with the flag and a story the step is titled "Your turn: check the story and start", also from the shared description', () => {
  for (const deps of [{}, { describe: true }, { describe: true, plain: true }]) {
    const { panel } = storyBody(STORY(), { deps });
    assert.equal(panel.querySelector('.ask-mcard-title').textContent, 'Your turn: check the story and start', JSON.stringify(deps));
  }
  const allGone = storyBody(STORY({ parts: [] }), { deps: { describe: true } });
  assert.equal(allGone.panel.querySelector('.ask-mcard-title').textContent, 'Your turn: check the story and start', 'every part removed');
  assert.equal(allGone.panel.querySelector('.care-story p.plan-fold-text')?.textContent, 'Story · no parts filled in · 1 open');
});

test('Story, R-sec-1: a stored label that is markup draws the part\'s own label, and no img', () => {
  const xss = '<img src=x onerror=alert(1)>';
  const { d, panel } = storyBody(STORY({ parts: [{ id: 'who', label: xss, text: xss, by: 'refiner' }], removed: [] }));
  const row = panel.querySelector('.care-story .rd-kv-row[data-fact="who"]');
  assert.ok(row, 'the row is drawn');
  assert.equal(row.querySelector('.rd-kv-k').textContent, 'Who is it for');
  assert.deepEqual([...row.querySelectorAll('button')].map((b) => b.getAttribute('aria-label')),
    ['Change: Who is it for', 'Remove: Who is it for']);
  assert.equal(row.querySelector('.care-story-text').textContent, xss);
  assert.equal(row.querySelector('.care-story-text').title, xss);
  assert.equal(d.querySelectorAll('img').length, 0);
});

test('Story, R-ux-5: the ask\'s intro shows the once-only sentence on the step; without it there is none', () => {
  const first = storyBody(STORY({ intro: true }));
  assert.equal(first.panel.querySelector('.care-story .care-story-intro')?.textContent,
    'Refiner fills in what your message leaves open; the Refiner switch in the chat composer turns it off.');
  const later = storyBody(STORY());
  assert.ok(later.fold, 'the fold is drawn');
  assert.equal(later.panel.querySelector('.care-story-intro'), null);
});

test('Story: picking an Effort repaints the step and leaves the fold as the person set it', () => {
  const { panel, fold: story, head } = storyBody(STORY(), { width: 800 });
  assert.ok(head, 'the fold is drawn');
  click(head);
  assert.equal(head.getAttribute('aria-expanded'), 'false');
  click(radios(panel)[0]);
  assert.deepEqual(checkedOf(panel), ['true', 'false', 'false']);
  assert.equal(panel.querySelector('.care-story'), story, 'the same fold');
  assert.equal(head.getAttribute('aria-expanded'), 'false');
  assert.equal(story.querySelector('.plan-checks').hidden, true);
});

test('B2 renderCareStart: collect() still answers the card\'s own version with a story', () => {
  const { r } = careBody({ ...CARE_PQ({ story: STORY() }), version: '1.2' }, {}, { flags: 'shaperSmallRuns' });
  assert.deepEqual(r.collect(), { care: { position: 'thorough', version: '1.2' } });
});

test('Story: the pencil and X answer nothing; Start still posts the picked Effort', async () => {
  const { panel, posted } = storyBody(STORY(), { width: 800 });
  const buttons = [...panel.querySelectorAll('.care-story .rd-kv button')];
  assert.equal(buttons.length, 4);
  for (const b of buttons) click(b);
  await settle();
  assert.deepEqual(posted, []);
  click(panel.querySelector('.care-go'));
  await settle();
  assert.deepEqual(posted, [{ care: { position: 'thorough' } }]);
});

// ── While Refiner reads: a first step whose story is not ready says so, in a polite live region ──────────────────────
const NOT_READY = 'Story not ready · continue from your message.';
/** The Start body of a care ask whose `care` holds `over`. */
function startBody(over, { flags = 'shaperSmallRuns' } = {}) {
  const body = careBody(CARE_PQ(over), { title: undefined }, { flags });
  return { ...body, line: body.panel.querySelector('.care-story-missing') };
}

test('R-po-4 / R-qa-7: a story that is not ready shows exactly the one line, under the sentence where the Story would sit', async () => {
  const { panel, line } = startBody({ storyNotReady: true });
  assert.ok(line, 'the line is drawn');
  assert.equal(panel.querySelectorAll('.care-story-missing').length, 1);
  await settle();   // the text lands a task after the card is on the page
  assert.equal(line.textContent, NOT_READY);
  assert.equal(line.tagName, 'P');
  assert.ok(line.classList.contains('cap'));
  assert.equal(line.parentElement, panel.querySelector('.care-start'));
  assert.ok(line.previousElementSibling?.matches('p.care-why'), 'under the sentence');
  assert.ok(line.previousElementSibling.previousElementSibling.classList.contains('step-head'), 'the sentence under the head');
  assert.ok(line.nextElementSibling.matches('.rd-kv'), 'above the facts');
  assert.equal(panel.querySelector('.care-story'), null, 'no Story fold');
  assert.equal(panel.querySelector('.ask-mcard-title').textContent, 'Your turn: pick the effort');
});

test('R-qa-1 / R-qa-10: the line is in a polite live region', () => {
  const { line } = startBody({ storyNotReady: true });
  assert.ok(line, 'the line is drawn');
  assert.equal(line.getAttribute('role'), 'status');
  assert.equal(line.getAttribute('aria-live'), 'polite');
});

// A screen reader announces a live region's changes, not the text it was inserted with: the line is connected empty.
test('R-qa-1: the Story not ready line is connected empty and written a task later, so it is announced', async () => {
  const { panel, line } = startBody({ storyNotReady: true });
  assert.ok(line, 'the line is drawn');
  assert.equal(line.isConnected, true);
  assert.deepEqual([line.getAttribute('role'), line.getAttribute('aria-live')], ['status', 'polite']);
  assert.equal(line.textContent, '', 'connected empty, so the text that follows is announced');
  await settle();
  assert.equal(panel.querySelector('.care-story-missing'), line, 'the same element');
  assert.equal(line.textContent, NOT_READY);
});

/** The Start body of a not-ready story, rendered into a panel that is not on the page yet (the chat card's order). */
function detachedNotReady() {
  const d = flagDoc('shaperSmallRuns');
  const panel = d.createElement('div'); panel.className = 'qpanel';
  renderCareStart(d, CARE_PQ({ storyNotReady: true }), { chip: 'Start', submit: () => true }).render(panel);
  return { d, panel, line: panel.querySelector('.care-story-missing') };
}

test('R-qa-1: a card connected late writes the Story not ready line after it is on the page', async () => {
  const { d, panel, line } = detachedNotReady();
  assert.ok(line, 'the line is drawn');
  for (let i = 0; i < 3; i += 1) await settle();
  assert.equal(line.textContent, '', 'nothing is written off the page');
  d.body.appendChild(panel);
  assert.equal(line.textContent, '', 'connected empty');
  const end = Date.now() + 200;
  while (!line.textContent && Date.now() < end) await settle();
  assert.equal(line.textContent, NOT_READY, 'within 200 ms of connecting');
});

test('R-qa-1: a card never put on the page keeps the Story not ready line empty, and nothing throws', async () => {
  const { panel, line } = detachedNotReady();
  assert.ok(line, 'the line is drawn');
  // An error thrown by one of the card's later checks fails this test as an uncaught exception.
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal(panel.isConnected, false);
  assert.equal(line.textContent, '');
});

/** `ms` of mocked time in 50 ms steps, so a check scheduled by an earlier check runs too. */
const passMocked = (t, ms) => { for (let at = 0; at < ms; at += 50) t.mock.timers.tick(50); };

test('R-qa-1: a card connected 900 ms after render still writes the Story not ready line, within 50 ms', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { d, panel, line } = detachedNotReady();
  passMocked(t, 900);
  assert.equal(line.textContent, '', 'nothing is written off the page');
  d.body.appendChild(panel);
  passMocked(t, 50);
  assert.equal(line.textContent, NOT_READY);
});

test('R-qa-1: the checks stop after about a second: a card connected later writes the line on its next Effort pick', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { d, panel, line } = detachedNotReady();
  passMocked(t, 1300);
  d.body.appendChild(panel);
  passMocked(t, 500);
  assert.equal(line.textContent, '', 'no check is left running');
  click(radios(panel)[0]);
  assert.equal(line.textContent, NOT_READY);
});

test('R-qa-1: an Effort pick before the timer writes the Story not ready line at once', async () => {
  const { d, panel, line } = startBody({ storyNotReady: true });
  assert.ok(line, 'the line is drawn');
  const records = [];
  const observer = new d.defaultView.MutationObserver((list) => records.push(...list));
  observer.observe(line, { childList: true, characterData: true, subtree: true });
  click(radios(panel)[0]);
  assert.equal(line.textContent, NOT_READY, 'written by the pick, before any task runs');
  await settle();
  assert.equal(panel.querySelector('.care-story-missing'), line, 'the same element');
  assert.equal(line.textContent, NOT_READY);
  records.push(...observer.takeRecords());
  observer.disconnect();
  assert.deepEqual(records.map((r) => r.type), ['childList'], 'the text is written once');
});

test('R-po-4: no line without storyNotReady, with the flag off, or beside a story (the fold only)', () => {
  assert.ok(startBody({ storyNotReady: true }).line, 'the fixture draws the line');
  for (const over of [{}, { storyNotReady: false }, { storyNotReady: 'true' }]) {
    assert.equal(startBody(over).line, null, JSON.stringify(over));
  }
  const off = startBody({ storyNotReady: true }, { flags: '' });
  assert.equal(off.line, null, 'flag off');
  assert.equal(markup(off), markup(startBody({}, { flags: '' })), 'flag off: the same markup as a run without the key');
  const d = flagDoc('shaperSmallRuns');
  d.defaultView.ResizeObserver = globalThis.ResizeObserver = QuietObserver;
  const panel = d.body.appendChild(d.createElement('div'));
  renderCareStart(d, CARE_PQ({ story: STORY(), storyNotReady: true }), { chip: 'Start', submit: () => true }).render(panel);
  assert.ok(panel.querySelector('.care-story'), 'the fold');
  assert.equal(panel.querySelector('.care-story-missing'), null);
});

test('R-po-4 (example): with the story not ready Start requirements still posts the picked Effort', async () => {
  const { panel, posted, line } = startBody({ storyNotReady: true });
  assert.ok(line, 'the line is drawn');
  const go = panel.querySelector('.care-go');
  assert.equal(go.textContent, 'Start requirements');
  assert.equal(go.disabled, false);
  click(go);
  await settle();
  assert.deepEqual(posted, [{ care: { position: 'thorough' } }]);
});

// ── The first step says why it is here (R-ux-2, R-ux-3, R-rel-1, flag shaperSmallRuns): one sentence under the title, the
// Effort row with "fixed after Start", and Does, Estimate and History in the one fold above its table ──────────────────
const WHY_UNKNOWN = 'Worca writes the story criteria down first, then builds.';
const whySentence = (size, requirements, runs) =>
  `This is a ${size} task, about ${requirements} story criteria. Worca writes them down first, then builds in ${runs}.`;
const whyOf = (panel) => panel.querySelector('.care-why')?.textContent;
const noEstimates = () => Object.fromEntries(['lean', 'balanced', 'thorough'].map((p) => [p, { description: `${p} does`, estimate: null }]));
const mainRows = (panel) => [...panel.querySelectorAll('.care-start > .rd-kv > .rd-kv-row')];
const shownFacts = (rows) => rows.filter((r) => !r.hidden).map((r) => r.dataset.fact);
const foldLabel = (panel) => panel.querySelector('.care-fold .plan-fold-text').textContent;
/** Everything the step says: its text, and every tooltip and accessible name or description. */
const saidBy = (panel) => [panel.textContent, ...[...panel.querySelectorAll('*')].flatMap((el) => ['title', 'aria-label', 'aria-description']
  .map((a) => el.getAttribute(a) || ''))].join('\n');
/** The Start body in a card whose clientWidth the test sets, with a ResizeObserver the test fires. */
function measuredBody(width, { pq = CARE_PQ(), flags = 'shaperSmallRuns', deps = {} } = {}) {
  const d = flagDoc(flags);
  const observers = [];
  class Observer {
    constructor(cb) { this.cb = cb; this.targets = new Set(); observers.push(this); }
    observe(el) { this.targets.add(el); }
    unobserve(el) { this.targets.delete(el); }
    disconnect() { this.targets.clear(); }
  }
  d.defaultView.ResizeObserver = globalThis.ResizeObserver = Observer;
  const panel = d.createElement('div'); panel.className = 'qpanel';
  let now = width;
  Object.defineProperty(panel, 'clientWidth', { configurable: true, get: () => now });
  d.body.appendChild(panel);
  renderCareStart(d, pq, { chip: 'Start', submit: () => true, ...deps }).render(panel);
  return {
    d, panel, observers, step: panel.querySelector('.care-start'),
    resize(w) { now = w; for (const o of observers.filter((x) => x.targets.has(panel))) o.cb([{ target: panel }], o); },
  };
}

test('R-ux-2: directly under the step title one sentence states the size, the requirements and the runs at the picked Effort', () => {
  const { panel } = careBody(CARE_PQ(), {}, FLAG);
  const all = panel.querySelectorAll('.care-why');
  assert.equal(all.length, 1);
  const why = all[0];
  assert.equal(why.tagName, 'P');
  assert.equal(why.parentElement, panel.querySelector('.care-start'));
  assert.ok(why.previousElementSibling.classList.contains('step-head'), 'directly under the title');
  assert.ok(why.nextElementSibling.matches('.rd-kv'), 'with no story, above the facts');
  assert.equal(why.textContent, whySentence('large', 16, 'about 8 runs'));
  assert.equal(why.closest('[aria-live], [role="status"]'), null, 'the picker already announces the pick');
});

test('R-ux-2 example: switching Effort from Thorough to Lean changes the runs in the sentence, about 8 runs to about 6', () => {
  // The requirement's own figures (9 to 5) cannot come from the one run formula: 16 requirements give 8 and 6, 18 give 9 and 6.
  for (const [requirements, thorough, lean] of [[16, 'about 8 runs', 'about 6 runs'], [18, 'about 9 runs', 'about 6 runs']]) {
    const { panel } = careBody(pickPQ('thorough', requirements), {}, FLAG);
    const why = panel.querySelector('.care-why');
    assert.equal(why?.textContent, whySentence('large', requirements, thorough));
    click(radios(panel)[0]);
    assert.equal(panel.querySelector('.care-why'), why, 'repainted in place');
    assert.equal(why.textContent, whySentence('large', requirements, lean));
    click(radios(panel)[2]);
    assert.equal(why.textContent, whySentence('large', requirements, thorough));
  }
});

test('R-ux-2: the sentence follows the arrow keys', () => {
  const { panel } = careBody(CARE_PQ(), {}, FLAG);
  radios(panel)[2].focus();
  arrow(radios(panel)[2], 'ArrowLeft');
  assert.equal(whyOf(panel), whySentence('large', 16, 'about 6 runs'));
  arrow(radios(panel)[1], 'ArrowRight');
  assert.equal(whyOf(panel), whySentence('large', 16, 'about 8 runs'));
});

test('R-ux-2: a small task reads the same sentence', () => {
  const { panel } = careBody(pickPQ('balanced', 3, { size: 'small' }), {}, FLAG);
  assert.equal(whyOf(panel), whySentence('small', 3, 'about 1 run'));
});

test('R-ux-2: the sentence reads the ask\'s size and requirement count, also beside a story that names another size', async () => {
  const pq = pickPQ('thorough', 8, { size: 'medium' });
  pq.care.story = STORY({ size: 'large' });
  const { panel } = careBody(pq, {}, FLAG);
  await settle();   // on a card with a story the text lands a task after the card is on the page
  assert.equal(whyOf(panel), whySentence('medium', 8, 'about 4 runs'));
});

test('a card with no story keeps its sentence as today: no role, and its text right after render', () => {
  for (const over of [{}, { storyNotReady: true }, { sizing: true }]) {
    const { panel } = careBody(CARE_PQ(over), {}, FLAG);
    const why = panel.querySelector('.care-why');
    assert.equal(why.textContent, whySentence('large', 16, 'about 8 runs'), JSON.stringify(over));
    assert.equal(why.hasAttribute('role'), false);
    assert.equal(why.hasAttribute('aria-live'), false);
  }
});

test('R-ux-2: at every pick the sentence and the Effort line state the same runs', () => {
  const { panel } = careBody(pickPQ('balanced', 20), {}, FLAG);
  for (const [i, position] of [[0, 'lean'], [1, 'balanced'], [2, 'thorough']]) {
    click(radios(panel)[i]);
    const runs = SLICES.careRunCount(20, position);
    assert.equal(whyOf(panel), whySentence('large', 20, `about ${runs} runs`), position);
    assert.match(panel.querySelector('.effort-label').textContent, new RegExp(` · ${runs} runs$`), position);
  }
});

test('R-ux-2: the order is title, sentence, then the Story or the "Story not ready" line', () => {
  for (const [over, next] of [[{ story: STORY() }, '.care-story'], [{ storyNotReady: true }, '.care-story-missing'], [{}, '.rd-kv']]) {
    const { panel } = careBody(CARE_PQ(over), {}, FLAG);
    const why = panel.querySelector('.care-why');
    assert.ok(why, `${next}: the sentence is drawn`);
    assert.ok(why.previousElementSibling.classList.contains('step-head'), next);
    assert.ok(why.nextElementSibling.matches(next), next);
  }
});

test('R-rel-1 example: with no size estimate the sentence leaves out the run count; with no cost estimate no price is shown', () => {
  const unsized = careBody(CARE_PQ({ size: null, facts: { touches: [], requirements: null, subsystems: [], screens: false, size: null },
    positions: noEstimates(), estimateCap: null, history: {} }), {}, FLAG);
  assert.equal(whyOf(unsized.panel), WHY_UNKNOWN);
  assert.doesNotMatch(saidBy(unsized.panel), /\$/);
  // The run count does not depend on cost history: it is still said with no estimate at all.
  const unpriced = careBody(CARE_PQ({ positions: noEstimates(), estimateCap: null, history: {} }), {}, FLAG);
  assert.equal(whyOf(unpriced.panel), whySentence('large', 16, 'about 8 runs'));
  for (const i of [0, 1, 2]) {
    click(radios(unpriced.panel)[i]);
    assert.doesNotMatch(saidBy(unpriced.panel), /\$/, `level ${i}`);
  }
});

test('R-rel-1: with no size and priced positions the sentence states no cost, and outside the Effort line only the Estimate row in the fold does', () => {
  const { panel, row } = careBody(CARE_PQ({ size: null, facts: { touches: [], requirements: null, subsystems: [], screens: false, size: null },
    estimateCap: null, history: {} }), {}, FLAG);
  assert.equal(whyOf(panel), WHY_UNKNOWN);
  assert.ok(row('estimate').closest('.care-fold-body'), 'the Estimate row is in the fold');
  assert.match(row('estimate').textContent, /\$.*one run, from recorded step costs/);
  const rest = panel.querySelector('.care-start').cloneNode(true);
  for (const e of rest.querySelectorAll('.effort-line, .care-tip, .rd-kv-row[data-fact="estimate"]')) e.remove();
  assert.doesNotMatch(rest.textContent, /\$/);
});

test('R-ux-3: the facts rows are Effort, Gives up and Models; there is no Size row', () => {
  for (const pq of [CARE_PQ(), CARE_PQ({ size: null }), CARE_PQ({ story: STORY() })]) {
    const { panel } = careBody(pq, {}, FLAG);
    assert.equal(panel.querySelectorAll('.rd-kv-row[data-fact="size"]').length, 0);
    assert.deepEqual(mainRows(panel).map((r) => r.dataset.fact), ['care', 'gives', 'models']);
  }
  const { panel } = careBody(CARE_PQ(), {}, FLAG);
  assert.deepEqual(shownFacts(mainRows(panel)), ['care'], 'at Worca\'s pick');
  click(radios(panel)[0]);
  assert.deepEqual(shownFacts(mainRows(panel)), ['care', 'gives'], '"Gives up" stays a row below the pick');
  const models = careBody(CARE_PQ({ modelsLine: 'Models: your project\'s picks are kept for 3 agents' }), {}, FLAG);
  assert.deepEqual(shownFacts(mainRows(models.panel)), ['care', 'models']);
});

test('R-ux-3: the Effort row keeps the indicator as the picker, with "fixed after Start" right after it', () => {
  const { panel, row } = careBody(CARE_PQ(), {}, FLAG);
  const line = row('care').querySelector('.care-effort');
  assert.ok(line, 'the indicator and the cap share one line box');
  assert.equal(line.children.length, 2);
  assert.ok(line.children[0].matches('.effort-line.is-picker'), 'the indicator first');
  assert.ok(line.children[1].matches('span.cap.care-fixed'), 'then the cap');
  assert.equal(line.children[1].textContent, 'fixed after Start');
  assert.equal(panel.querySelectorAll('.care-fixed').length, 1);
});

test('R-qa-1: the indicator keeps its name and one tab stop, and is described by Worca\'s reason and "fixed after Start", also after a pick', () => {
  const { d, panel, row } = careBody(CARE_PQ(), {}, FLAG);
  const group = row('care').querySelector('[role="radiogroup"]');
  const described = () => {
    const ids = (group.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
    assert.equal(ids.length, 2, 'the reason and the cap');
    return ids.map((id) => d.getElementById(id)?.textContent ?? `(no #${id})`).join(' ');
  };
  const tooltip = () => panel.querySelector('.effort-line').getAttribute('title');
  const check = (chosen) => {
    const text = described();
    assert.match(tooltip(), /it touches payments\. Worca suggested Thorough/, 'fixture: Worca\'s reason');
    assert.ok(text.includes(tooltip()), `${chosen}: ${text}`);
    assert.ok(text.includes('fixed after Start'), `${chosen}: ${text}`);
    assert.equal(panel.querySelector('.care-tip.sr-only')?.textContent, tooltip(), `${chosen}: the reason is not a visible line`);
    assert.equal(d.getElementById(group.getAttribute('aria-labelledby')).textContent, 'Effort');
    assert.deepEqual(radios(panel).map((r) => r.getAttribute('tabindex')).filter((t) => t === '0'), ['0'], 'one tab stop');
  };
  check('Thorough');
  click(radios(panel)[0]);
  assert.match(tooltip(), /You chose Lean/);
  check('Lean');
  assert.match(radios(panel)[0].getAttribute('aria-description'), /6 runs/, 'the new count is heard with the pick');
  assert.equal(panel.querySelector('.care-start [aria-live], .care-start [role="status"]'), null, 'no live region is added');
});

test('R-qa-6: the step measures its card: narrow at 520px, so "fixed after Start" goes under the indicator, and not at 521px', () => {
  for (const [width, narrow] of [[520, true], [521, false]]) {
    const { step } = measuredBody(width);
    assert.equal(step.classList.contains('is-narrow'), narrow, `${width}px`);
  }
  const later = measuredBody(0);
  assert.equal(later.step.classList.contains('is-narrow'), false, 'no width yet');
  later.resize(520);
  assert.equal(later.step.classList.contains('is-narrow'), true);
  later.resize(521);
  assert.equal(later.step.classList.contains('is-narrow'), false);
});

test('R-qa-6: the stylesheet puts the cap beside the indicator, and under it on a narrow card, with no colour or motion of its own', () => {
  const rules = cssRules(readFileSync(new URL('../ui/public/shape/shape-it.css', import.meta.url), 'utf8'))
    .filter((r) => /\.care-(?:why|effort|fixed)(?![\w-])/.test(r.sel));
  const bodyOfRule = (selector) => rules.filter((r) => r.sel.split(',').some((s) => selector.test(s.trim())))
    .map((r) => r.body.replace(/\s+/g, '')).join(';');
  const beside = bodyOfRule(/^(?:\.care-start )?\.care-effort$/);
  assert.match(beside, /display:flex/);
  assert.match(beside, /align-items:center/);
  assert.doesNotMatch(beside, /flex-direction:column/);
  assert.match(bodyOfRule(/^\.care-start\.is-narrow \.care-effort$/), /flex-direction:column/);
  const why = bodyOfRule(/\.care-why$/);
  for (const token of ['var(--fs-body)', 'var(--lh-body)', 'var(--ink)']) assert.ok(why.includes(token), `.care-why uses ${token}`);
  for (const r of rules) {
    assert.doesNotMatch(r.body, /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|\btransition\b|\banimation\b|\bborder-radius\b/i, r.sel);
  }
});

test('R-ux-3 example: at a 500px card the cap is under the indicator, the fold reads "Estimate and what Thorough does", and the only action is "Start shaping"', () => {
  const { panel, step } = measuredBody(500, { deps: { describe: true } });
  assert.equal(step.classList.contains('is-narrow'), true);
  assert.equal(panel.querySelector('.care-effort > .care-fixed')?.textContent, 'fixed after Start');
  assert.equal(foldLabel(panel), 'Estimate and what Thorough does');
  assert.deepEqual(texts(panel, '.qpanel-foot button'), ['Start shaping']);
  assert.equal(panel.querySelector('.plan-more'), null, 'no menu');
});

test('R-ux-3: the fold follows the pick and holds Does, Estimate and History above its table', () => {
  const { panel, row } = careBody(CARE_PQ(), {}, FLAG);
  const button = panel.querySelector('.care-fold');
  const region = panel.querySelector('.care-fold-body');
  assert.equal(foldLabel(panel), 'Estimate and what Thorough does');
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  assert.equal(region.hidden, true, 'closed by default');
  assert.deepEqual(shownFacts([...region.querySelectorAll('.rd-kv-row')]), ['does', 'estimate', 'history', ...CARE_TABLE.map((r) => r.key)]);
  assert.match(region.lastElementChild.textContent, /^In every position: /);
  for (const key of ['does', 'estimate', 'history']) assert.equal(panel.querySelectorAll(`.rd-kv-row[data-fact="${key}"]`).length, 1, key);
  click(radios(panel)[0]);
  assert.equal(foldLabel(panel), 'Estimate and what Lean does');
  assert.equal(row('does').querySelector('.rd-kv-v').textContent, 'Lean does');
  assert.equal(row('estimate').querySelector('b').textContent, 'Lean ≈ $18');
});

test('R-qa-1: the fold toggles by Enter and Space on its native button, and a pick leaves it as the person set it', () => {
  const { panel } = careBody(CARE_PQ(), {}, FLAG);
  const button = panel.querySelector('.care-fold');
  const region = panel.querySelector('.care-fold-body');
  assert.equal(button.tagName, 'BUTTON');
  assert.equal(button.type, 'button');
  assert.equal(button.textContent.replace('›', ''), 'Estimate and what Thorough does', 'its accessible name');
  for (const key of ['Enter', ' ']) assert.equal(keyOn(button, key).defaultPrevented, false, `${key}: left to native activation`);
  click(button);
  assert.deepEqual([button.getAttribute('aria-expanded'), region.hidden], ['true', false]);
  click(radios(panel)[0]);
  assert.deepEqual([button.getAttribute('aria-expanded'), region.hidden], ['true', false], 'still open after a pick');
  click(button);
  click(radios(panel)[1]);
  assert.deepEqual([button.getAttribute('aria-expanded'), region.hidden], ['false', true], 'still shut after a pick');
});

test('R-rel-1: the first step never says "small runs", and Start still posts exactly the picked Effort', async () => {
  for (const [pq, deps] of [[CARE_PQ(), {}], [CARE_PQ({ story: STORY({ intro: true }) }), { describe: true, plain: true }],
    [CARE_PQ({ storyNotReady: true, modelsLine: 'Models: your picks are kept' }), { describe: true }],
    [CARE_PQ({ size: null, positions: noEstimates() }), {}]]) {
    const sent = structuredClone(pq);
    const { panel, posted } = careBody(pq, deps, FLAG);
    assert.ok(panel.querySelector('.care-why'), 'the first step with its sentence');
    await settle();
    assert.ok(panel.querySelector('.care-why').textContent, 'the sentence is written');
    for (const i of [0, 1, 2]) {
      click(radios(panel)[i]);
      assert.doesNotMatch(saidBy(panel), /small runs/i);
    }
    click(panel.querySelector('.care-go'));
    await settle();
    assert.deepEqual(posted, [{ care: { position: 'thorough' } }]);
    assert.deepEqual(pq, sent, 'the ask body is not changed');
  }
});

test('flag off: a narrow card draws no sentence and no cap, keeps today\'s rows and fold label, and nothing watches its width', () => {
  const { panel, step, observers } = measuredBody(500, { flags: '' });
  for (const sel of ['.care-why', '.care-effort', '.care-fixed', '.care-tip', '[aria-describedby]']) assert.equal(panel.querySelector(sel), null, sel);
  assert.deepEqual(mainRows(panel).map((r) => r.dataset.fact), ['size', 'care', 'does', 'estimate', 'gives', 'history', 'models']);
  assert.equal(foldLabel(panel), 'What Thorough does');
  assert.equal(step.classList.contains('is-narrow'), false);
  assert.equal(observers.length, 0);
});

test('flag off: an ask raised with a Refiner size differs from today\'s only in the Size row\'s text, and answers the same', async () => {
  const raised = CARE_PQ();   // raised with the flag on and Refiner "large": care.size large, 16 requirements
  const today = CARE_PQ({ size: 'medium', facts: { ...raised.care.facts, requirements: 8 } });
  const drawn = [raised, today].map((pq) => {
    const body = careBody(pq);
    const value = body.row('size').querySelector('.rd-kv-v');
    const size = value.textContent;
    value.textContent = '';
    return { body, size, html: body.panel.innerHTML.replace(/care-k-\d+/g, 'care-k-N') };
  });
  assert.deepEqual(drawn.map((x) => x.size), ['Large · about 16 requirements', 'Medium · about 8 requirements']);
  assert.equal(drawn[0].html, drawn[1].html);
  for (const { body } of drawn) {
    click(body.panel.querySelector('.btn-primary'));
    await settle();
    assert.deepEqual(body.posted, [{ care: { position: 'thorough' } }]);
  }
});

test('the Story on the first step writes its edits to the run\'s own pipeline', async (t) => {
  const posts = [];
  const was = globalThis.fetch;
  t.after(() => { globalThis.fetch = was; });
  globalThis.fetch = async (url, opts) => { posts.push([String(url), JSON.parse(opts.body)]); return { ok: true, status: 200, json: async () => ({ ok: true, revision: 2 }) }; };
  const story = { revision: 1, register: 'plain', parts: [{ id: 'who', text: 'Team leads.', by: 'refiner' }], removed: [] };
  const { panel } = careBody(CARE_PQ({ story }), { run: { pipelineId: 'p-wired-run' } }, FLAG);
  click(panel.querySelector('.care-story button[aria-label^="Remove: "]'));
  await settle();
  assert.deepEqual(posts, [['/api/shape/pipelines/p-wired-run/story', { revision: 1, action: 'remove', id: 'who' }]]);
});


// ── Slice 12 (H2, H3, H9): the Start card of a marked feature with the flag on says story criteria and "Start shaping" ────
test('H9: flag on, the Start sentence reads "about 16 story criteria", with no size "the story criteria", and "1 story criterion" for one', () => {
  assert.equal(whyOf(careBody(CARE_PQ(), {}, FLAG).panel),
    'This is a large task, about 16 story criteria. Worca writes them down first, then builds in about 8 runs.');
  const unsized = careBody(CARE_PQ({ size: null, facts: { touches: [], requirements: null, subsystems: [], screens: false, size: null } }), {}, FLAG);
  assert.equal(whyOf(unsized.panel), 'Worca writes the story criteria down first, then builds.');
  const one = whyOf(careBody(pickPQ('lean', 1, { size: 'small' }), {}, FLAG).panel) || '';
  assert.match(one, /^This is a small task, about 1 story criterion\. /);
  assert.doesNotMatch(one, /criterions|requirement/);
});

test('H9: flag on, the fold\'s last line reads "every criterion is owned by one run"; flag off, today\'s', () => {
  const on = careBody(CARE_PQ(), {}, FLAG).panel.querySelector('.care-fold-body');
  assert.equal(on.lastElementChild.textContent, 'In every position: every criterion is owned by one run or confirmed by a person; no agent approves its own work.');
  const off = careBody().panel.querySelector('.care-fold-body');
  assert.match(off.lastElementChild.textContent, /^In every position: every requirement is owned by one run/, 'flag off: today');
});

test('H3: flag on and described, the Start card\'s one action reads "Start shaping" and its Then "the roles write the criteria."; flag off, "Start requirements"', () => {
  const { panel } = careBody(CARE_PQ(), { describe: true }, FLAG);
  assert.deepEqual(texts(panel, '.stopa-actions button'), ['Start shaping']);
  assert.ok(panel.querySelector('.stopa-main').classList.contains('care-go'));
  assert.equal(panel.querySelector('.stopa-then')?.textContent, 'Then: the roles write the criteria.');
  assert.equal(careBody().panel.querySelector('.care-go').textContent, 'Start requirements', 'flag off: the older card (D13)');
});

test('H2: flag on, the lead picker\'s tooltip reads "The role that leads the story criteria"; the flag-off card keeps today\'s', async () => {
  const { ui } = flagCard();
  await tick();
  const lead = ui.el.querySelector('button.shape-lead-pick[data-menu="shape-lead"]');
  assert.ok(lead, 'the lead picker');
  assert.equal(lead.title, 'The role that leads the story criteria');
  assert.equal(ui.el.querySelector('button.shape-lead-pick[data-menu="shape-supporters"]').title, 'The roles that support the lead');
  const { ui: off } = await reqCard({}, { lead: null });
  assert.equal(off.el.querySelector('button.shape-lead-pick[data-menu="shape-lead"]').title, 'The role that leads the requirements', 'flag off: today');
});
