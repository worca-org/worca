// test/shape-care-start.test.mjs — Shaper small runs B2 (src/core/shape/care-start.mjs): the Start step's ask (size, Worca's
// pick, estimates, History, model names, the models line) and the answer validator. Every DB and settings read is a seam.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { renderCareStart } from '../ui/public/shape/proposal.mjs';
import { careStartAsk, careAnswerValidator } from '../src/core/shape/care-start.mjs';
import { GRAPH_SHAPE_WORKFLOW } from '../src/core/graph/builtin-workflows.mjs';
import { NIGHT_ACTOR } from '../src/core/night/config.mjs';
import { careRecordLine, careFactsOf, worcaCarePick } from '../src/shared/shape/feature-record.mjs';
// A namespace read, so a missing new export (careStartResized) fails only its own tests.
import * as CARE_START from '../src/core/shape/care-start.mjs';

const AGENTS = [...new Set(GRAPH_SHAPE_WORKFLOW.nodes.filter((n) => n.kind === 'agent').map((n) => n.key))];
const historyOf = (n) => () => new Map(AGENTS.map((a) => [a, { cost: Array(n).fill(1), ms: Array(n).fill(60_000) }]));
const thin = (care, n) => ({ care, features: n, enough: false, note: 'not enough history yet' });
const rich = (care, n) => ({ care, features: n, enough: true, figures: { changesAfterShip: 2.1, costPerFeature: 36 } });
const figuresOf = (n) => () => Object.fromEntries(['lean', 'balanced', 'thorough'].map((c) => [c, n >= 3 ? rich(c, n) : thin(c, n)]));
const NAMES = { everyday: 'Sonnet 5', deep: 'Opus 5.5', second: 'GPT 5' };
const deps = (over = {}) => ({ history: historyOf(3), figures: figuresOf(3), roleModel: async (_e, role) => NAMES[role] || null, ...over });
const ask = (over = {}, depsOver = {}) => careStartAsk({ prompt: 'take payments', size: 'large', projectDir: '/p', engine: 'claude', fillNotes: null, ...over, deps: deps(depsOver) });

test('the ask: size, facts, Worca\'s pick, names and a description per position', async () => {
  const s = await ask();
  assert.equal(s.size, 'large');
  assert.equal(s.facts.requirements, 16);
  assert.equal(s.pick.position, 'thorough');
  assert.deepEqual(s.names, { everyday: 'Sonnet 5', strong: 'Opus 5.5', second: 'GPT 5' });
  assert.deepEqual(Object.keys(s.positions), ['lean', 'balanced', 'thorough']);
  assert.ok(s.positions.lean.description.endsWith('1 fix cycle'));
  assert.equal(s.modelsLine, null);
});

test('estimates: null for every position with 2 samples per agent, a figure for each with 3', async () => {
  const two = await ask({}, { history: historyOf(2) });
  for (const p of ['lean', 'balanced', 'thorough']) assert.equal(two.positions[p].estimate, null, p);
  assert.equal(two.estimateCap, null);
  const three = await ask();
  for (const p of ['lean', 'balanced', 'thorough']) assert.ok(three.positions[p].estimate && three.positions[p].estimate.costUsd > 0, p);
  assert.equal(three.positions.thorough.estimate.costUsd, 8 * three.positions.thorough.estimate.perRun);
});

test('estimateCap names Lean and Balanced when their figures are equal; all three without a size', async () => {
  const s = await ask();
  assert.equal(s.estimateCap, 'Lean and Balanced differ in fix cycles and models, which recorded step costs do not show yet');
  const none = await ask({ size: null });
  assert.equal(none.estimateCap, 'Lean, Balanced and Thorough differ in fix cycles and models, which recorded step costs do not show yet');
});

test('History: enough false with 2 features, true with 3; the line per position', async () => {
  const two = await ask({}, { figures: figuresOf(2) });
  assert.deepEqual(two.history.lean, { enough: false, features: 2, line: 'Lean: not enough history yet' });
  const three = await ask();
  assert.deepEqual(three.history.thorough, { enough: true, features: 3, line: 'Thorough · 2.1 changes after ship per feature · ≈ $36 each · 3 features' });
});

test('the models line from fixture B\'s fillNotes (3 project, 1 run, 1 slot), and null for none', async () => {
  const fillNotes = { source: 'care', filled: ['n_review'], kept: { run: ['n_roles'], project: ['n_clarify', 'n_plan', 'n_refine'], slot: ['n_impl'] } };
  assert.equal((await ask({ fillNotes })).modelsLine,
    "Models: your picks for this run are kept for 1 agent · your project's picks are kept for 3 agents · your step models are kept for 1 agent");
  assert.equal((await ask({ fillNotes: { source: 'care', filled: [], kept: { run: [], project: [], slot: [] } } })).modelsLine, null);
});

test('never throws: a failing estimate or figures read gives null / not enough history, and warns', async () => {
  const warned = [];
  const s = await ask({}, { history: () => { throw new Error('db gone'); }, figures: () => { throw new Error('db gone'); }, warn: (m) => warned.push(m) });
  for (const p of ['lean', 'balanced', 'thorough']) {
    assert.equal(s.positions[p].estimate, null);
    assert.equal(s.history[p].enough, false);
  }
  assert.equal(warned.length, 1);
  assert.match(warned[0], /^Care: estimate: db gone; history: db gone$/);
});

test('flag on (effort): the failing-read warn is worded Effort', async () => {
  const warned = [];
  await ask({ effort: true }, { history: () => { throw new Error('db gone'); }, warn: (m) => warned.push(m) });
  assert.deepEqual(warned, ['Effort: estimate: db gone']);
});

test('careAnswerValidator: the server\'s pick, reason and facts whatever the payload carries; a bad position is refused', async () => {
  const start = await ask();
  const v = careAnswerValidator(start);
  const out = v({ care: { position: 'lean', worcaPick: 'lean', chosenBy: 'default', reason: 'mine', facts: {} } });
  assert.equal(out.ok, true);
  assert.deepEqual({ ...out.payload, at: null }, { position: 'lean', chosenBy: 'person', worcaPick: 'thorough', reason: start.pick.reason, facts: start.facts, at: null });
  assert.ok(!Number.isNaN(Date.parse(out.payload.at)));
  assert.equal(v({ care: { position: 'thorough' } }).payload.chosenBy, 'default');
  for (const bad of [null, {}, { care: { position: 'max' } }, { care: 'lean' }]) {
    assert.deepEqual(v(bad), { ok: false, errors: [{ field: 'care', message: 'Care must be Lean, Balanced or Thorough.' }] });
  }
});

test('careAnswerValidator { sizedAt }: a Start drawn from a frame before the last size is refused; that frame or a later one, or no version, is recorded', async () => {
  const start = await ask();
  const v = careAnswerValidator(start, { sizedAt: () => '2.1' });
  const refused = { ok: false, errors: [{ field: 'care', message: 'Refiner sized the feature again. Check the new size, then start.' }] };
  for (const old of [1, 2, '1.4', '2.0', 'x', null]) assert.deepEqual(v({ care: { position: 'lean', version: old } }), refused, String(old));
  for (const seen of ['2.1', '2.3', 3, '3.1']) assert.equal(v({ care: { position: 'lean', version: seen } }).ok, true, String(seen));
  assert.equal(v({ care: { position: 'lean' } }).ok, true, 'an answer without a version is not checked');
  assert.equal(careAnswerValidator(start)({ care: { position: 'lean', version: 1 } }).ok, true, 'no size yet: any version');
  assert.equal(careAnswerValidator(start, { sizedAt: () => 2 })({ care: { position: 'lean', version: 2 } }).ok, true, 'an edit frame\'s own size');
});

test('careAnswerValidator { storyAt }: a Start drawn from a frame before the last story edit, or with no frame version, is refused in story words; that frame or a later one is recorded', async () => {
  const start = await ask();
  const v = careAnswerValidator(start, { storyAt: () => 3 });
  const refused = { ok: false, errors: [{ field: 'care', message: 'The story changed. Check it, then start.' }] };
  for (const old of [2, '2.4', 'x']) assert.deepEqual(v({ care: { position: 'lean', version: old } }), refused, String(old));
  for (const seen of [3, '3.1', 4]) assert.equal(v({ care: { position: 'lean', version: seen } }).ok, true, String(seen));
  assert.deepEqual(v({ care: { position: 'lean' } }), refused, 'once an edit was sent, an answer without a version is older');
  assert.equal(careAnswerValidator(start)({ care: { position: 'lean' } }).ok, true, 'no edit yet: an answer without a version is not checked');
  assert.equal(v({ care: { position: 'lean' } }, { by: NIGHT_ACTOR }).ok, true, 'Away mode renders no card: its answer is not checked');
  assert.deepEqual(v({ care: { position: 'lean' } }, { by: 'person:x' }), refused, 'any other answerer still is');
});

// ── Effort in place of Care (R-po-3): the validator's refusal and the receipt of a kept pick ──
test('careAnswerValidator { effort: true }: an unknown level is refused on field care in Effort words; off, today\'s text', async () => {
  const start = await ask();
  const bad = { care: { position: 'max' } };
  assert.deepEqual(careAnswerValidator(start, { effort: true })(bad),
    { ok: false, errors: [{ field: 'care', message: 'Effort must be Lean, Balanced or Thorough.' }] });
  assert.deepEqual(careAnswerValidator(start, { effort: false })(bad),
    { ok: false, errors: [{ field: 'care', message: 'Care must be Lean, Balanced or Thorough.' }] });
});

test('a kept Thorough pick\'s receipt reads "Effort: Thorough · Worca\'s pick"', async () => {
  const start = await ask();
  const out = careAnswerValidator(start, { effort: true })({ care: { position: 'thorough' } });
  assert.equal(out.ok, true);
  assert.equal(careRecordLine(out.payload, { effort: true }), "Effort: Thorough · Worca's pick");
});

// ── The Effort line (R-ux-1): the level the Start card's picker posts is what the validator stores ──
test('the Start card\'s Effort line: Worca picked Thorough, Left chooses Balanced, and the validator stores balanced as the person\'s choice', async () => {
  const start = await ask({ effort: true });
  assert.equal(start.pick.position, 'thorough', 'fixture: Worca\'s pick');
  const win = new JSDOM('<!doctype html><html data-flags="shaperSmallRuns"><body></body></html>').window;
  const card = renderCareStart(win.document, { id: 'care-1', kind: 'care', care: start }, { submit: () => true });
  card.render(win.document.body);
  const radios = [...win.document.querySelectorAll('[role="radiogroup"] [role="radio"]')];
  assert.equal(radios.length, 3, 'the picker is a radiogroup of three');
  radios[2].focus();
  radios[2].dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
  const payload = card.collect();
  assert.deepEqual(payload, { care: { position: 'balanced' } });
  const out = careAnswerValidator(start, { effort: true })(payload);
  assert.equal(out.ok, true);
  assert.deepEqual([out.payload.position, out.payload.chosenBy, out.payload.worcaPick], ['balanced', 'person', 'thorough']);
});

// ── Sized again: the size-derived fields of the open Start ask, worked out again for a new size ───────────────────
const resized = (start, over = {}) => {
  assert.equal(typeof CARE_START.careStartResized, 'function', 'care-start.mjs exports careStartResized');
  return CARE_START.careStartResized(start, { prompt: 'add a weekly digest', size: 'medium', deps: deps(), ...over });
};

test('careStartResized from large to medium: the facts, each estimate, the cap and Worca\'s pick and reason follow the size', async () => {
  const large = await ask({ prompt: 'add a weekly digest' });
  assert.equal(large.facts.requirements, 16, 'fixture');
  const was = structuredClone(large);
  const medium = await ask({ prompt: 'add a weekly digest', size: 'medium' });
  const out = resized(large);
  assert.equal(typeof out.then, 'undefined', 'sync');
  assert.deepEqual(Object.keys(out).sort(), ['estimateCap', 'facts', 'pick', 'positions', 'size']);
  assert.equal(out.size, 'medium');
  assert.deepEqual(out.facts, careFactsOf({ prompt: 'add a weekly digest', size: 'medium' }));
  assert.equal(out.facts.requirements, medium.facts.requirements);
  assert.deepEqual(out.pick, worcaCarePick(out.facts));
  assert.notEqual(out.pick.reason, large.pick.reason, 'fixture: the reason moves with the size');
  for (const p of ['lean', 'balanced', 'thorough']) {
    assert.deepEqual(out.positions[p].estimate, medium.positions[p].estimate, `${p}: re-priced`);
    assert.notDeepEqual(out.positions[p].estimate, large.positions[p].estimate, `${p}: not the old price`);
    assert.equal(out.positions[p].description, large.positions[p].description, `${p}: the description is kept`);
  }
  assert.equal(out.estimateCap, medium.estimateCap);
  assert.deepEqual(large, was, 'the start it was given is not changed');
  const merged = Object.assign(structuredClone(large), out);
  for (const k of ['names', 'history', 'modelsLine']) assert.deepEqual(merged[k], large[k], k);
});

test('careStartResized keeps each description it was given, whatever the install names now', async () => {
  const start = await ask({ prompt: 'add a weekly digest' });
  for (const p of ['lean', 'balanced', 'thorough']) start.positions[p].description = `${p} as shown`;
  const out = resized(start);
  assert.deepEqual(Object.values(out.positions).map((p) => p.description), ['lean as shown', 'balanced as shown', 'thorough as shown']);
});

test('careStartResized never throws: a failing estimate gives null estimates, no cap and one warn', async () => {
  const start = await ask({ prompt: 'add a weekly digest' });
  const warned = [];
  const out = resized(start, { deps: deps({ history: () => { throw new Error('db gone'); }, warn: (m) => warned.push(m) }) });
  for (const p of ['lean', 'balanced', 'thorough']) assert.equal(out.positions[p].estimate, null, p);
  assert.equal(out.estimateCap, null);
  assert.equal(out.facts.requirements, 8, 'the size still moves');
  assert.equal(warned.length, 1);
  assert.match(warned[0], /db gone/);
});

test('no model id literal in the module', () => {
  const src = readFileSync(new URL('../src/core/shape/care-start.mjs', import.meta.url), 'utf8');
  assert.ok(!/claude-|gpt-|opus|sonnet|haiku|gemini/i.test(src));
});
