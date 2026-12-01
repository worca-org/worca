// test/ui-shape-planning-step.test.mjs — the planning run's open step, before its feature exists (R-po-4): a marked
// Start, Requirements, Prototype or Split ask gives the Runs list the title of the shared stop description, the one its
// step card paints. Every other ask gives nothing, so its row keeps today's line.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { planningStepNext } from '../ui/public/shape/planning-step.mjs';
import { renderCareStart } from '../ui/public/shape/proposal.mjs';
import { renderPlanBody } from '../ui/public/shape/plan-body.mjs';
import { renderPrototypeBody } from '../ui/public/shape/prototype-body.mjs';
import { renderOutlineBody } from '../ui/public/shape/outline-body.mjs';
import { closeMenus } from '../ui/public/workflows/menu.mjs';
import { _resetAnswerer } from '../ui/public/answerer.mjs';
import { gateStop } from '../src/shared/shape/run-stops.mjs';

const trackDom = useDomRelease(afterEach);
afterEach(() => { closeMenus(); _resetAnswerer(); });

// ---- the asks, as the orchestrator sends them ------------------------------------------------------------------------

const CARE = () => ({ id: 'care-1', kind: 'care', care: {
  size: 'large', facts: { touches: ['payments'], requirements: 16, subsystems: [], screens: false, size: 'large' },
  pick: { position: 'thorough', reason: 'Worca picks Thorough: it touches payments' },
  positions: { lean: { description: 'Lean does', estimate: null }, balanced: { description: 'Balanced does', estimate: null },
    thorough: { description: 'Thorough does', estimate: null } },
  estimateCap: null,
  history: { lean: { enough: false, features: 0, line: 'Lean: not enough history yet' }, balanced: { enough: false, features: 0, line: 'Balanced: not enough history yet' },
    thorough: { enough: false, features: 0, line: 'Thorough: not enough history yet' } },
  names: { everyday: 'Sonnet', strong: 'Opus', second: 'GPT' }, modelsLine: null } });

/** The Start ask of a run that holds a story; `over` changes the stored record. */
const STORIED = (over = {}) => {
  const pq = CARE();
  pq.care.story = { revision: 1, register: 'technical', parts: [{ id: 'who', text: 'Team leads.', by: 'refiner' }], removed: [], ...over };
  return pq;
};

const FOUR_REQS = [['R-po-1', 'A person can export their own runs as CSV'], ['R-arch-1', 'The export reads the stored runs only'],
  ['R-sec-1', 'The export never includes secrets'], ['R-ux-1', 'The export button says what it downloads']];
/** The criteria check: every id passes, and each id in `failing` also has a failing item (one failing row). */
const criteria = ({ failing = [] } = {}) => {
  const items = FOUR_REQS.map(([id, text]) => ({ id, label: `${id} · ${text}`, pass: true, example: `case for ${id}` }));
  for (const id of failing) items.push({ id, label: `${id} · listed twice`, pass: false });
  return { ok: !failing.length, passed: FOUR_REQS.length, total: items.length, items, criteria: FOUR_REQS.map(([id, text]) => ({ id, text })) };
};
const REQUIREMENTS = (over = {}) => ({ id: 'q-req-1', kind: 'plan', nodeId: 'requirements', executionId: 'e1',
  plan: { file: '/x/requirements.md', round: 1, revisable: true, nodeId: 'requirements', smallRuns: true, roleNode: 'n_reqroles', criteria: criteria(), decisions: [], lead: 'architect', ...over } });

const REQS = [{ id: 'R-ux-1', text: 'The template editor shows a preview' }, { id: 'R-ux-2', text: 'The preview shows light mode' }];
const SCREENS = [{ section: 'editor', name: 'Template editor', ids: ['R-ux-1'], pieces: [{ tag: 'h1', text: 'Editor' }] },
  { section: 'preview', name: 'Preview', ids: ['R-ux-2'], pieces: [{ tag: 'h1', text: 'Preview' }] }];
const PROTO = (prototype) => ({ id: 'proto-1', kind: 'prototype', prototype });
const OFFERED = (primary = 'build') => ({ moment: 'offered', offer: { primary, menu: primary === 'skip' ? 'build' : 'skip', review: false }, requirements: REQS, screenIds: ['R-ux-1', 'R-ux-2'] });
const FAILED = { moment: 'failed', findings: [{ role: 'design', text: 'the build timed out', objection: false }] };
const BUILT = { moment: 'built', offer: { primary: 'build', menu: 'skip', review: false }, screens: SCREENS, costUsd: 2.8, designId: 'd_1', findings: [] };
const REMARK = { moment: 'remark', remark: { id: 'R-ux-2', text: 'show dark mode',
  proposed: { text: 'The preview shows dark mode', example: 'Dark theme: dark preview', was: 'The preview shows light mode' } } };

const slice = (id, requirements, dependsOn = []) => ({ id, title: `Slice ${id}`, goal: `Make ${id} possible for people`, inScope: ['a'], outOfScope: ['b'],
  acceptance: ['GET /api/x returns 200'], dependsOn, requirements, estimate: 'medium' });
const AGREED = ['R-po-1', 'R-po-2', 'R-qa-1', 'R-sec-1'].map((id) => ({ id, text: `text of ${id}` }));
const SPLIT_REQS = AGREED.map((a) => ({ ...a, example: `example of ${a.id}`, role: a.id.startsWith('R-qa') ? 'QA' : a.id.startsWith('R-sec') ? 'Security' : 'Product' }));
const outline = (slices, confirmed = []) => ({ why: 'w', slices, agreed: AGREED, leftOut: [], confirmed });
const FOUR = outline([slice('s1', ['R-po-1']), slice('s2', ['R-po-2'], ['s1']), slice('s3', ['R-qa-1'], ['s2']), slice('s4', ['R-sec-1'], ['s3'])]);
const TWO_SLICES = [slice('s1', ['R-po-1', 'R-po-2']), slice('s2', ['R-qa-1'], ['s1'])];
const ONE = outline([slice('s1', ['R-po-1', 'R-po-2', 'R-qa-1', 'R-sec-1'])]);
/** A confirm by a role that cannot confirm: a rule nobody can waive. */
const ROLE_BROKEN = outline(TWO_SLICES, [{ id: 'R-sec-1', role: 'Legal' }]);
const finding = (id) => ({ id, severity: 'major', section: 'split', fix: `Too many runs for one export (${id})`, status: 'open', ids: [] });
const challenge = (open = []) => ({ roles: [{ key: 'product', label: 'Product', findings: [] }, { key: 'devil', label: 'Challenger', findings: open }], challenger: true, rounds: 1, open: open.length });
const SPLIT = (o, over = {}) => ({ id: 'q-split-1', kind: 'plan', nodeId: 'plan', executionId: 'e1',
  plan: { port: 'plan', round: 1, revisable: true, nodeId: 'plan', outline: o, smallRuns: true, care: 'balanced', runSize: 3, requirements: SPLIT_REQS, challenge: challenge(), ...over } });

// ---- the step cards ---------------------------------------------------------------------------------------------------

function cardTitle(render, { plain = false } = {}) {
  const doc = trackDom(new JSDOM('<!doctype html><html data-flags="shaperSmallRuns design"><body></body></html>', { pretendToBeVisual: true })).window.document;
  const root = doc.body.appendChild(doc.createElement('div'));
  const panel = root.appendChild(doc.createElement('div'));
  panel.className = 'qpanel';
  render(doc, panel, { doc, run: {}, extras: true, fetchPlan: async () => null, title: 'the host\'s own title', describe: true, plain,
    submit: () => Promise.resolve(true), confirm: async () => true });
  return panel.querySelector('.ask-mcard-title')?.textContent ?? null;
}
const careCard = (doc, panel, deps, pq) => renderCareStart(doc, pq, { ...deps, chip: 'Start' }).render(panel);
const planCard = (doc, panel, deps, pq) => renderPlanBody(panel, pq, { ...deps, chip: 'Requirements' });
const protoCard = (doc, panel, deps, pq) => renderPrototypeBody(panel, pq, { ...deps, chip: 'Prototype' });
const splitCard = (doc, panel, deps, pq) => renderOutlineBody(panel, pq, { ...deps, chip: 'Runs' });

// Every answerable step of a marked planning run: its ask, its card and its title (`plain` only where it differs).
const STEPS = [
  { name: 'Start', pq: CARE(), card: careCard, title: 'Your turn: pick the effort' },
  { name: 'Start with a story', pq: STORIED(), card: careCard, title: 'Your turn: check the story and start' },
  { name: 'Start with a story, every part removed', pq: STORIED({ parts: [], removed: [{ id: 'who', by: 'person' }] }), card: careCard,
    title: 'Your turn: check the story and start' },
  { name: 'Requirements, 4 agreed', pq: REQUIREMENTS(), card: planCard, title: 'Your turn: agree 4 criteria' },
  { name: 'Requirements, 2 failing', pq: REQUIREMENTS({ criteria: criteria({ failing: ['R-po-1', 'R-sec-1'] }) }), card: planCard,
    title: 'Your turn: fix 2 criteria' },
  { name: 'Prototype offered', pq: PROTO(OFFERED()), card: protoCard, title: 'Your turn: prototype the screens first?' },
  { name: 'Prototype offered, Lean', pq: PROTO(OFFERED('skip')), card: protoCard, title: 'Your turn: skip the prototype?' },
  { name: 'Prototype did not build', pq: PROTO(FAILED), card: protoCard, title: 'Your turn: the prototype did not build' },
  { name: 'Prototype built', pq: PROTO(BUILT), card: protoCard, title: 'Your turn: confirm the prototype' },
  { name: 'Prototype remark', pq: PROTO(REMARK), card: protoCard, title: 'Your turn: change R-ux-2?', plain: 'Your turn: change the criterion?' },
  { name: 'Split, 4 runs', pq: SPLIT(FOUR), card: splitCard, title: 'Your turn: approve 4 runs' },
  { name: 'Split, one run', pq: SPLIT(ONE), card: splitCard, title: 'Your turn: plan it as one?' },
  { name: 'Split, 2 objections open', pq: SPLIT(FOUR, { challenge: challenge([finding('f1'), finding('f2')]) }), card: splitCard,
    title: 'Your turn: 2 objections are open' },
  { name: 'Split, a rule nobody can waive fails', pq: SPLIT(ROLE_BROKEN), card: splitCard, title: 'Your turn: fix the split' },
  // A re-ask carries the person's edits (plan.edits): the row counts the runs the card opens with.
  { name: 'Split re-ask, 4 runs with a carried merge', pq: SPLIT(FOUR, { edits: [{ op: 'merge', id: 's1' }] }), card: splitCard,
    title: 'Your turn: approve 3 runs' },
  { name: 'Split re-ask, an edit with an unknown id', pq: SPLIT(FOUR, { edits: [{ op: 'merge', id: 's9' }] }), card: splitCard,
    title: 'Your turn: approve 4 runs' },
  { name: 'Split re-ask, an op the card does not carry', pq: SPLIT(FOUR, { edits: [{ op: 'rename', id: 's1' }] }), card: splitCard,
    title: 'Your turn: approve 4 runs' },
];

// ---- the titles -------------------------------------------------------------------------------------------------------

for (const step of STEPS) {
  for (const wording of ['technical', 'plain']) {
    const plain = wording === 'plain';
    const title = (plain && step.plain) || step.title;
    test(`R-po-4 (${wording}): ${step.name}: the planning row's next step reads "${title}"`, () => {
      // Slice 12: app.js passes `criteria` under the live flag, as the card is painted with it on.
      assert.deepEqual(planningStepNext(step.pq, { plain, criteria: true }), { kind: 'stop', key: 'planning', title });
    });
    test(`R-po-4 (${wording}): ${step.name}: the title is the one the step card paints`, () => {
      const painted = cardTitle((doc, panel, deps) => step.card(doc, panel, deps, step.pq), { plain });
      assert.equal(painted, title, 'the card');
      assert.equal(planningStepNext(step.pq, { plain, criteria: true })?.title, painted, 'the row');
    });
  }
}

test('R-po-4: at the Split the next step reads "Your turn: approve 4 runs", in the technical form when no wording is given', () => {
  assert.equal(planningStepNext(SPLIT(FOUR))?.title, 'Your turn: approve 4 runs');
  assert.equal(planningStepNext(PROTO(REMARK))?.title, 'Your turn: change R-ux-2?');
});

// ---- the one Split builder: what the card paints is what the server words a re-plan's Split from ----------------------

/** The shared builder's stop for a marked Split ask, described. Loaded per test, so only these fail while it is missing. */
async function builtSplit(pq, plain) {
  const { splitAskStop } = await import('../src/shared/shape/step-stops.mjs');
  assert.equal(typeof splitAskStop, 'function', 'step-stops.mjs exports splitAskStop');
  const { describeStop } = await import('../src/shared/shape/stop-description.mjs');
  return describeStop(splitAskStop(pq.plan), { plain });
}

for (const step of STEPS.filter((s) => s.card === splitCard)) {
  for (const wording of ['technical', 'plain']) {
    const plain = wording === 'plain';
    test(`R-po-4 (${wording}): ${step.name}: the Split card's painted title equals the shared builder's`, async () => {
      const painted = cardTitle((doc, panel, deps) => splitCard(doc, panel, deps, step.pq), { plain });
      assert.equal((await builtSplit(step.pq, plain))?.title, painted);
    });
  }
}

test('R-po-4 example: at the Split, the card and the shared builder read "approve 4 runs", its main and Then; "Stop" is in the card\'s menu', async () => {
  const pq = SPLIT(FOUR);
  let card = null;
  cardTitle((doc, panel, deps) => { splitCard(doc, panel, deps, pq); card = { doc, panel }; });
  const read = (s) => card.panel.querySelector(s)?.textContent ?? null;
  assert.deepEqual([read('.ask-mcard-title'), read('.stopa-main'), read('.stopa-then')],
    ['Your turn: approve 4 runs', 'Start 4 runs, one after another', 'Then: run 1 starts now, the rest follow. Pause and Stop stay.']);
  card.panel.querySelector('.plan-more').click();
  assert.ok([...card.doc.querySelectorAll('.wfv-menu .wfv-menu-item')].some((b) => b.textContent === 'Stop'), 'Stop is in the card\'s menu');
  const built = await builtSplit(pq, false);
  assert.deepEqual([built.title, built.main.label, `Then: ${built.then}`],
    [read('.ask-mcard-title'), read('.stopa-main'), read('.stopa-then')]);
});

test('R-arch-7: the planning row builds its Split stop with splitAskStop alone', () => {
  const src = readFileSync(new URL('../ui/public/shape/planning-step.mjs', import.meta.url), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
  assert.match(code, /\bsplitAskStop\(/);
  assert.doesNotMatch(code, /\bsplitStepStop\b|\bsplitRefused\b|\bapplyOutlineEdits\b/);
});

test('a Split with no challenge record counts no objections', () => {
  const pq = SPLIT(FOUR);
  delete pq.plan.challenge;
  assert.equal(planningStepNext(pq)?.title, 'Your turn: approve 4 runs');
});

// ---- nothing to say ---------------------------------------------------------------------------------------------------

const unmarked = (pq) => { const { smallRuns, ...plan } = pq.plan; return { ...pq, plan }; };
const STOP = gateStop({ run: 3, rounds: 2, issues: [{ severity: 'major', what: 'x' }] });

const NOTHING = [
  ['no ask', null],
  ['an undefined ask', undefined],
  ['an unmarked outline', unmarked(SPLIT(FOUR))],
  ['an unmarked Requirements ask', unmarked(REQUIREMENTS())],
  ['a plain plan approval', { id: 'q', kind: 'plan', nodeId: 'plan', plan: { file: '/x/plan.md', round: 1, revisable: true } }],
  ['a marked plan approval that is neither Requirements nor a Split', { id: 'q', kind: 'plan', nodeId: 'plan', plan: { file: '/x/plan.md', round: 1, revisable: true, smallRuns: true } }],
  ['a Clarify ask', { id: 'q', kind: 'clarify', questions: [{ id: 'c1', question: 'Where?', options: ['a', 'b'] }] }],
  ['a gate', { id: 'q', kind: 'gate', issues: [] }],
  ['a recovery ask', { id: 'q', kind: 'recovery', recovery: {} }],
  ['a run stop on a marked plan ask', { ...SPLIT(FOUR), stop: STOP }],
  ['a run stop on a care ask', { ...CARE(), stop: STOP }],
  ['Requirements with a load error', REQUIREMENTS({ error: { message: 'cannot read the file' }, criteria: null })],
  ['Requirements with a load error beside its criteria', REQUIREMENTS({ error: { message: 'cannot read the file' } })],
  ['Requirements with nothing to agree', REQUIREMENTS({ criteria: { ok: false, passed: 0, total: 0, items: [], criteria: [] } })],
  ['a Prototype being built', PROTO({ state: 'building', screenIds: ['R-ux-1'], screens: SCREENS, findings: [] })],
  ['a Prototype being reviewed', PROTO({ state: 'reviewing', screenIds: ['R-ux-1'], screens: SCREENS, findings: [] })],
  ['a Prototype matching a remark', PROTO({ state: 'matching', screenIds: ['R-ux-1'], screens: SCREENS, findings: [] })],
  // malformed asks: no throw, nothing said
  ['an outline without slices', SPLIT({})],
  ['an outline whose slices are null', SPLIT({ ...FOUR, slices: null })],
  ['a marked plan ask without criteria or outline', { id: 'q', kind: 'plan', plan: { smallRuns: true } }],
  ['a Requirements ask without criteria', REQUIREMENTS({ criteria: null, attached: { features: [] } })],
  ['a plan ask without a plan', { id: 'q', kind: 'plan' }],
  ['a prototype ask without a prototype', { id: 'q', kind: 'prototype' }],
];

for (const [name, pq] of NOTHING) {
  for (const plain of [false, true]) {
    test(`nothing to say (${plain ? 'plain' : 'technical'}): ${name} returns null`, () => {
      assert.equal(planningStepNext(pq, { plain }), null);
    });
  }
}

// ---- the helper itself ------------------------------------------------------------------------------------------------

test('pure: no DOM, no fetch and no flag are needed, and the ask is left as it was', (t) => {
  const real = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = () => { fetched += 1; throw new Error('no fetch'); };
  t.after(() => { globalThis.fetch = real; });
  assert.equal(typeof globalThis.document, 'undefined', 'the fixture: no document');
  for (const step of STEPS) {
    const pq = structuredClone(step.pq);
    assert.equal(planningStepNext(pq, { criteria: true })?.title, step.title, step.name);
    assert.deepEqual(pq, step.pq, `${step.name}: unchanged`);
  }
  assert.equal(fetched, 0);
});

test('R-arch-7, R-arch-8: the helper words nothing of its own and reads no flag', () => {
  const src = readFileSync(new URL('../ui/public/shape/planning-step.mjs', import.meta.url), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
  assert.match(code, /\bdescribeStop\(/);
  assert.doesNotMatch(code, /Your turn/);
  assert.doesNotMatch(code, /\bflagOn\b|\bonFlagChange\b|shaperSmallRuns/);
});
