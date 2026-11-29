// test/shape-next-step.test.mjs — one next step per feature (R-po-5, D1, D4, D5, D11): src/shared/shape/next-step.mjs
// picks the first open stop in run order and words it from the shared stop description. Pure: parts are the fields
// featureView builds, and questionOf(pipelineId) is the live ask's {stop, check}.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitStepStop } from '../src/shared/shape/step-stops.mjs';
import { planStop } from '../src/shared/shape/run-stops.mjs';
import { verifyStop } from '../src/shared/shape/verifier.mjs';
import { describeStop, stoppedRunStop } from '../src/shared/shape/stop-description.mjs';

// Loaded inside each test, so each case fails on its own while the module is missing.
const load = () => import('../src/shared/shape/next-step.mjs');

const CHECK = { passed: 3, total: 5, ok: false, items: [] };
const PLAN_Q = (run) => ({ stop: planStop({ run, check: CHECK, node: 'n_refine' }), check: CHECK });
const SPLIT_Q = (n) => ({ stop: splitStepStop({ n }), check: null });

const slice = (index, state = 'running', over = {}) => ({ index, title: `Slice ${index}`, state, pipelineId: `p${index}`, ...over });
const ask = (index, over = {}) => ({ index, runId: `r${index}`, pipelineId: `p${index}`, id: `q${index}`, kind: 'plan', reason: 'check', failed: false, holdsUp: [], ...over });
const failedAsk = (index) => ask(index, { runId: null, id: null, kind: null, reason: null, failed: true });

const SHIP_OFF = { ready: false, mode: null };
/** A ready Ship step: `marks` confirmed rows waiting, `needsReason` more missing a reason, `notes` open, `prs` new PRs. */
const shipReady = ({ marks = 0, needsReason = 0, confirmed = 0, notes = 0, prs = 3 } = {}) => ({
  ready: true, mode: null,
  smallRuns: {
    confirmed: [
      ...Array.from({ length: marks }, (_, i) => ({ id: `R-ux-${i + 1}`, state: 'waiting' })),
      ...Array.from({ length: needsReason }, (_, i) => ({ id: `R-qa-${i + 1}`, state: 'needs-reason' })),
      ...Array.from({ length: confirmed }, (_, i) => ({ id: `R-po-${i + 1}`, state: 'confirmed' })),
    ],
    newPrs: prs,
    order: Array.from({ length: prs }, (_, i) => ({ index: i + 1 })),
    ...(notes ? { findings: { items: [], open: notes } } : {}),
  },
});

const parts = (over = {}) => ({ status: 'active', asks: [], slices: [], halted: null, held: null, replan: null, verify: undefined, ship: SHIP_OFF, ...over });
const questions = (map) => (pid) => map[pid] || null;

const stopped3 = () => parts({
  slices: [slice(1, 'done'), slice(2, 'done'), slice(3, 'stopped', { title: 'Store tags' }), slice(4, 'planned', { pipelineId: null })],
  halted: { index: 3, state: 'stopped', waiting: [4] },
});

// ── The order of the candidates (D4) ─────────────────────────────────────────────────────────────────────────────────
test('order: a question on run 3 beats a held run 4', async () => {
  const { pickNextStop } = await load();
  const p = parts({ asks: [ask(3)], slices: [slice(3, 'approval'), slice(4, 'held', { pipelineId: null })], held: { index: 4, ticketId: 't4' } });
  const pick = pickNextStop(p, { questionOf: questions({ p3: PLAN_Q(3) }) });
  assert.deepEqual([pick.kind, pick.key], ['stop', 'run-3']);
});

test('order: a failed run 2 beats a question on run 5', async () => {
  const { pickNextStop } = await load();
  const p = parts({ asks: [failedAsk(2), ask(5)], slices: [slice(2, 'error'), slice(5, 'approval')], halted: { index: 2, state: 'error', waiting: [] } });
  const pick = pickNextStop(p, { questionOf: questions({ p5: PLAN_Q(5) }) });
  assert.deepEqual([pick.kind, pick.key], ['stop', 'run-2']);
});

test('order: a halted run before the first question wins; a held run counts only when nothing is halted', async () => {
  const { pickNextStop } = await load();
  const halted = parts({ asks: [ask(5)], slices: [slice(3, 'stopped'), slice(5, 'approval')], halted: { index: 3, state: 'stopped', waiting: [] } });
  assert.equal(pickNextStop(halted, { questionOf: questions({ p5: PLAN_Q(5) }) }).key, 'run-3');
  const held = parts({ slices: [slice(1, 'done'), slice(2, 'held', { pipelineId: null })], held: { index: 2, ticketId: 't2' } });
  assert.deepEqual([pickNextStop(held).kind, pickNextStop(held).key], ['stop', 'run-2']);
});

test('order: the re-plan\'s Split ask is the next step of a re-planning feature', async () => {
  const { nextStepOf } = await load();
  const p = parts({ status: 'replanning', asks: undefined, slices: [slice(1, 'done'), slice(2, 'canceled', { pipelineId: null })],
    replan: { ticketId: 't9', pipelineId: 'rp1', runId: 'r-rp' } });
  const next = nextStepOf(p, { questionOf: questions({ rp1: SPLIT_Q(4) }) });
  assert.deepEqual([next.kind, next.key], ['stop', 'replan']);
  assert.equal(next.technical.title, 'Your turn: approve 4 runs');
  assert.equal(next.technical.detail, 'Approve 4 runs');
  assert.deepEqual([next.technical.main.go, next.technical.main.run], ['stop', null]);
});

test('order: a re-plan\'s Split with open objections reads its own title; a refused one has no main button', async () => {
  const { nextStepOf } = await load();
  const of = (facts) => nextStepOf(parts({ status: 'replanning', asks: undefined, slices: [slice(1, 'done')],
    replan: { ticketId: 't9', pipelineId: 'rp1', runId: 'r-rp' } }),
  { questionOf: questions({ rp1: { stop: splitStepStop({ n: 4, revisable: true, ...facts }), check: null } }) });
  const open = of({ objections: 2 });
  const refused = of({ refused: true });
  for (const wording of ['technical', 'plain']) {
    assert.equal(open[wording].title, 'Your turn: 2 objections are open', wording);
    assert.deepEqual(open[wording].main, { label: 'Start 4 runs and keep the split', value: 'approve', go: 'stop', run: null }, wording);
    assert.equal(refused[wording].title, 'Your turn: fix the split', wording);
    assert.equal(refused[wording].main, null, wording);
  }
});

test('order: with no run stop, a halted Verifier is the next step, and its main posts the Verifier\'s Resume', async () => {
  const { nextStepOf } = await load();
  const p = parts({ slices: [slice(1, 'done')], verify: { state: 'halted', pipelineId: 'pv' }, ship: shipReady() });
  const next = nextStepOf(p);
  assert.deepEqual([next.kind, next.key], ['stop', 'verifier']);
  assert.equal(next.technical.title, 'Your turn: the Verifier stopped');
  assert.deepEqual(next.technical.main, { label: 'Run the Verifier check again', value: 'resume', go: 'act', run: null });
  assert.equal(next.technical.word, 'Needs you');
});

test('order: the Verifier\'s live question is the next step; its main opens the stop', async () => {
  const { nextStepOf } = await load();
  const stop = verifyStop({ gaps: [{ id: 'R-po-1', why: 'not built' }] });
  const p = parts({ slices: [slice(1, 'done')], verify: { state: 'asking', pipelineId: 'pv' } });
  const next = nextStepOf(p, { questionOf: questions({ pv: { stop, check: null } }) });
  assert.deepEqual([next.kind, next.key], ['stop', 'verifier']);
  assert.equal(next.technical.title, 'Your turn: answer 1 gap');
  assert.equal(next.technical.main.go, 'stop');
});

test('order: a ready Ship step is the next step only when no stop is open', async () => {
  const { pickNextStop } = await load();
  const ready = parts({ status: 'done', slices: [slice(1, 'done')], ship: shipReady({ marks: 2 }) });
  assert.deepEqual([pickNextStop(ready).kind, pickNextStop(ready).key], ['ship', 'ship']);
  const notReady = parts({ slices: [slice(1, 'done'), slice(2)], ship: { ...shipReady({ marks: 2 }), ready: false } });
  assert.equal(pickNextStop(notReady).kind, 'working');
});

test('order: an open stop wins over a paused run; a paused run or Verifier alone is paused; nothing open is working', async () => {
  const { pickNextStop } = await load();
  const both = parts({ asks: [ask(3)], slices: [slice(2, 'paused'), slice(3, 'approval')], halted: { index: 2, state: 'paused', waiting: [] } });
  assert.deepEqual([pickNextStop(both, { questionOf: questions({ p3: PLAN_Q(3) }) }).kind], ['stop']);
  const paused = parts({ slices: [slice(1, 'done'), slice(2, 'paused')], halted: { index: 2, state: 'paused', waiting: [] } });
  assert.deepEqual(pickNextStop(paused), { kind: 'paused', key: null });
  assert.deepEqual(pickNextStop(parts({ slices: [slice(1, 'done')], verify: { state: 'paused', pipelineId: 'pv' } })), { kind: 'paused', key: null });
  assert.deepEqual(pickNextStop(parts({ slices: [slice(1, 'done'), slice(2)] })), { kind: 'working', key: null });
});

// ── Ship: the summarised rows (D5, brief D7) ─────────────────────────────────────────────────────────────────────────
test('2 marks and 1 note: "Needs you · Mark 2 requirements", main go mark, the same in both wordings', async () => {
  const { nextStepOf } = await load();
  const next = nextStepOf(parts({ status: 'done', slices: [slice(1, 'done')], ship: shipReady({ marks: 1, needsReason: 1, confirmed: 1, notes: 1 }) }));
  assert.deepEqual([next.kind, next.key], ['ship', 'ship']);
  for (const wording of ['technical', 'plain']) {
    const s = next[wording];
    assert.deepEqual([s.kind, s.key], ['ship', 'ship'], wording);
    assert.equal(s.title, 'Your turn: mark 2 requirements', wording);
    assert.equal(s.word, 'Needs you', wording);
    assert.equal(s.detail, 'Mark 2 requirements', wording);
    assert.deepEqual(s.main, { label: 'Mark 2 requirements', value: 'mark', go: 'mark', run: null }, wording);
    assert.equal(s.offReason, null, `${wording}: the summary is never off`);
  }
});

test('0 marks and 1 note: "Answer 1 note", main go answer, in both wordings', async () => {
  const { nextStepOf } = await load();
  const next = nextStepOf(parts({ status: 'done', slices: [slice(1, 'done')], ship: shipReady({ confirmed: 2, notes: 1 }) }));
  for (const wording of ['technical', 'plain']) {
    const s = next[wording];
    assert.equal(s.title, 'Your turn: answer 1 note', wording);
    assert.deepEqual([s.word, s.detail], ['Needs you', 'Answer 1 note'], wording);
    assert.deepEqual(s.main, { label: 'Answer 1 note', value: 'answer', go: 'answer', run: null }, wording);
    assert.equal(s.offReason, null, wording);
  }
});

test('ready with nothing left: "Ready to ship" with Create 3 PRs (go create); one PR reads Create PR', async () => {
  const { nextStepOf } = await load();
  const of = (prs) => nextStepOf(parts({ status: 'done', slices: [slice(1, 'done')], ship: shipReady({ confirmed: 2, prs }) }));
  for (const wording of ['technical', 'plain']) {
    const three = of(3)[wording];
    assert.deepEqual([three.word, three.title, three.detail], ['Ready to ship', 'Your turn: create 3 PRs', 'Create 3 PRs'], wording);
    assert.deepEqual(three.main, { label: 'Create 3 PRs', value: 'create', go: 'create', run: null }, wording);
    const one = of(1)[wording];
    assert.deepEqual([one.word, one.title, one.detail], ['Ready to ship', 'Your turn: create the PR', 'Create the PR'], wording);
    assert.deepEqual(one.main, { label: 'Create PR', value: 'create', go: 'create', run: null }, wording);
  }
});

test('the Ship step counts newPrs, else the listed order', async () => {
  const { nextStepOf } = await load();
  const ship = shipReady({ prs: 4 });
  delete ship.smallRuns.newPrs;
  assert.equal(nextStepOf(parts({ status: 'done', ship })).technical.main.label, 'Create 4 PRs');
  const fewer = shipReady({ prs: 4 });
  fewer.smallRuns.newPrs = 2;
  assert.equal(nextStepOf(parts({ status: 'done', ship: fewer })).technical.main.label, 'Create 2 PRs');
});

// Slice 16 (D10): with only fix runs to add, the next step adds them.
test('s16: Fix now notes with no run: "Needs you", "Add {a} fix run(s), then check again", main go fix-runs, in both wordings', async () => {
  const { nextStepOf } = await load();
  for (const a of [1, 2]) {
    const ship = shipReady({ confirmed: 2 });
    ship.smallRuns.findings = { items: Array.from({ length: a }, (_, i) => ({ id: `note-${i + 1}`, text: 'x', ack: null, answer: 'fix' })), open: a };
    const next = nextStepOf(parts({ status: 'done', slices: [slice(1, 'done')], ship }));
    const runs = a === 1 ? '1 fix run' : '2 fix runs';
    const label = `Add ${runs}, then check again`;
    assert.deepEqual([next.kind, next.key], ['ship', 'ship']);
    for (const wording of ['technical', 'plain']) {
      const s = next[wording];
      assert.deepEqual([s.word, s.title], ['Needs you', `Your turn: add ${runs}`], wording);
      assert.deepEqual(s.main, { label, value: 'fix-runs', go: 'fix-runs', run: null }, wording);
      assert.equal(s.offReason, null, wording);
    }
  }
});

// ── Run stops (D1, D6) ───────────────────────────────────────────────────────────────────────────────────────────────
test('stopped run 3: "Your turn: run 3 stopped", detail "Run 3 stopped", main Resume run 3 (go act); plain names the run\'s title', async () => {
  const { nextStepOf } = await load();
  const next = nextStepOf(stopped3());
  assert.deepEqual([next.kind, next.key], ['stop', 'run-3']);
  const t = next.technical;
  assert.deepEqual([t.title, t.word, t.detail], ['Your turn: run 3 stopped', 'Needs you', 'Run 3 stopped']);
  assert.deepEqual(t.main, { label: 'Resume run 3', value: 'resume', go: 'act', run: 3 });
  assert.equal(t.offReason, null);
  const p = next.plain;
  assert.deepEqual([p.title, p.detail], ['Your turn: Store tags stopped', 'Store tags stopped']);
  assert.deepEqual(p.main, { label: 'Resume the run', value: 'resume', go: 'act', run: 3 });
  assert.doesNotMatch(JSON.stringify([p.title, p.detail, p.main.label]), /run 3/i, 'plain: no run number');
});

test('a failed run the view lists reads the same stopped stop', async () => {
  const { nextStepOf } = await load();
  const p = parts({ asks: [failedAsk(2)], slices: [slice(1, 'done'), slice(2, 'error')], halted: { index: 2, state: 'error', waiting: [] } });
  const next = nextStepOf(p);
  assert.equal(next.technical.title, 'Your turn: run 2 stopped');
  assert.deepEqual(next.technical.main, { label: 'Resume run 2', value: 'resume', go: 'act', run: 2 });
});

test('a held run: its Start is a feature action (go act, value start)', async () => {
  const { nextStepOf } = await load();
  const next = nextStepOf(parts({ slices: [slice(1, 'done'), slice(2, 'held', { pipelineId: null })], held: { index: 2, ticketId: 't2' } }));
  assert.equal(next.technical.title, 'Your turn: start run 2');
  assert.deepEqual(next.technical.main, { label: 'Start run 2 now', value: 'start', go: 'act', run: 2 });
});

test('a plan-check question: the shared title, and a main that opens the stop (go stop)', async () => {
  const { nextStepOf } = await load();
  const q = PLAN_Q(3);
  const next = nextStepOf(parts({ asks: [ask(3)], slices: [slice(3, 'approval', { title: 'Store tags' })] }), { questionOf: questions({ p3: q }) });
  for (const [wording, plain] of [['technical', false], ['plain', true]]) {
    const d = describeStop(q.stop, { plain, runTitle: 'Store tags', check: q.check });
    assert.equal(next[wording].title, d.title, wording);
    assert.equal(next[wording].word, 'Needs you', wording);
    assert.deepEqual(next[wording].main, { label: d.main.label, value: d.main.value, go: 'stop', run: 3 }, wording);
  }
  assert.equal(next.technical.title, 'Your turn: run 3\'s plan failed 2 of 5 checks');
  assert.equal(next.technical.detail, 'Run 3\'s plan failed 2 of 5 checks');
});

test('a Resume held for its turn carries the description\'s off reason', async () => {
  const { nextStepOf } = await load();
  const p = parts({ slices: [slice(1, 'done'), slice(3, 'stopped', { heldResume: { after: 2 } })], halted: { index: 3, state: 'stopped', waiting: [] } });
  const next = nextStepOf(p);
  const d = describeStop(stoppedRunStop({ index: 3, state: 'stopped' }, { resumeHeld: 2 }), {});
  assert.ok(d.offReason, 'the fixture: the description is off');
  assert.equal(next.technical.offReason, d.offReason);
  assert.equal(next.technical.main.label, d.main.label);
});

test('a Resume that would wait for another run reads the description\'s label', async () => {
  const { nextStepOf } = await load();
  const p = parts({ slices: [slice(1, 'done'), slice(3, 'stopped', { resumeAfter: 2 })], halted: { index: 3, state: 'stopped', waiting: [] } });
  assert.equal(nextStepOf(p).technical.main.label, 'Resume after run 2');
});

// ── Fallbacks (D11) and the empty kinds ──────────────────────────────────────────────────────────────────────────────
test('a question no describer matches: the fallback title and no main button', async () => {
  const { nextStepOf } = await load();
  const p = parts({ asks: [ask(5, { reason: 'unheard-of' })], slices: [slice(5, 'questions', { title: 'Store tags' })] });
  const next = nextStepOf(p, { questionOf: questions({ p5: { stop: { reason: 'unheard-of', run: 5 }, check: null } }) });
  assert.deepEqual([next.kind, next.key], ['stop', 'run-5']);
  assert.deepEqual([next.technical.title, next.technical.detail, next.technical.main], ['Your turn: run 5 asks', 'Run 5 asks', null]);
  assert.deepEqual([next.plain.title, next.plain.main], ['Your turn: Store tags asks', null]);
});

test('paused: the word Paused and nothing else; working: nothing at all', async () => {
  const { nextStepOf } = await load();
  const paused = nextStepOf(parts({ slices: [slice(2, 'paused')], halted: { index: 2, state: 'paused', waiting: [] } }));
  assert.deepEqual(paused.technical, { kind: 'paused', key: null, word: 'Paused', title: null, detail: null, main: null, offReason: null });
  assert.deepEqual(paused.plain, paused.technical);
  const working = nextStepOf(parts({ slices: [slice(1)] }));
  assert.deepEqual(working.technical, { kind: 'working', key: null, word: null, title: null, detail: null, main: null, offReason: null });
});

test('nextStepOf returns both wordings of one pick, and neither carries an option payload', async () => {
  const { nextStepOf, describeNextStep, pickNextStop } = await load();
  const questionOf = questions({ p3: PLAN_Q(3) });
  const p = parts({ asks: [ask(3)], slices: [slice(3, 'approval', { title: 'Store tags' })] });
  const next = nextStepOf(p, { questionOf });
  assert.deepEqual(Object.keys(next).sort(), ['key', 'kind', 'plain', 'technical']);
  const pick = pickNextStop(p, { questionOf });
  assert.deepEqual(next.technical, describeNextStep(pick, { plain: false }));
  assert.deepEqual(next.plain, describeNextStep(pick, { plain: true }));
  assert.doesNotMatch(JSON.stringify(next), /"payload"|"options"|"question"|decision/);
});

// ── The step follows the feature's status (slice 22, D1 to D4): a feature that is not active offers no stopped run ───
/** A feature whose run 2 stopped, as the view lists it once Re-plan the rest or Cancel the rest changed `status`. */
const stoppedAtTwo = (status, over = {}) => parts({ status, slices: [slice(1, 'done'), slice(2, 'stopped')],
  halted: { index: 2, state: 'stopped', waiting: [] }, ...over });
const REPLAN = { ticketId: 't9', pipelineId: 'rp1', runId: null };
/** The whole step of a feature that waits for nothing but is not simply working: words and a run state, no action. */
const wordsOnly = (kind, word, detail, state) => ({ kind, key: null, word, title: null, detail, main: null, offReason: null, state });
const REPLANNING = wordsOnly('replanning', 'Working', 'Re-planning the rest', 'working');
const CANCELED = wordsOnly('closed', 'Canceled', 'The rest was canceled', 'stopped');
const REPLANNED = wordsOnly('closed', 'Re-planned', 'The rest was re-planned', 'stopped');
/** `next` is `want` in the pick and, word for word, in both wordings. */
const reads = (next, want, why = '') => {
  assert.deepEqual([next.kind, next.key], [want.kind, null], why);
  for (const wording of ['technical', 'plain']) assert.deepEqual(next[wording], want, `${why} ${wording}`.trim());
};

test('replanning after a stopped run 2, before its Split: kind replanning, Working · Re-planning the rest, no title or main, in either wording', async () => {
  const { nextStepOf, pickNextStop } = await load();
  const p = stoppedAtTwo('replanning', { replan: REPLAN });
  assert.deepEqual(pickNextStop(p), { kind: 'replanning', key: null });
  reads(nextStepOf(p), REPLANNING);
});

test('replanning, once its Split asks: key replan', async () => {
  const { nextStepOf } = await load();
  const next = nextStepOf(stoppedAtTwo('replanning', { replan: REPLAN }), { questionOf: questions({ rp1: SPLIT_Q(4) }) });
  assert.deepEqual([next.kind, next.key], ['stop', 'replan']);
  assert.equal(next.technical.title, 'Your turn: approve 4 runs');
});

test('replanning with a held run, a failed ask or a halted Verifier: kind replanning', async () => {
  const { nextStepOf } = await load();
  const calm = (over) => parts({ status: 'replanning', replan: REPLAN, slices: [slice(1, 'done')], ...over });
  const cases = {
    'a held run': calm({ held: { index: 2, ticketId: 't2' } }),
    'a failed ask': calm({ asks: [failedAsk(2)], slices: [slice(1, 'done'), slice(2, 'error')] }),
    'a run that asks': calm({ asks: [ask(3)], slices: [slice(1, 'done'), slice(3, 'approval')] }),
    'a halted Verifier': calm({ verify: { state: 'halted', pipelineId: 'pv' } }),
    'a ready Ship step': calm({ ship: shipReady({ marks: 2 }) }),
    'no re-plan ticket yet': calm({ replan: null, halted: { index: 2, state: 'stopped', waiting: [] } }),
  };
  // Neither a run's live question nor the Verifier's is a stop of a re-planning feature: only the re-plan run's is.
  const questionOf = questions({ p3: PLAN_Q(3), pv: { stop: verifyStop({ gaps: [{ id: 'R-po-1', why: 'not built' }] }), check: null } });
  for (const [why, p] of Object.entries(cases)) reads(nextStepOf(p, { questionOf }), REPLANNING, why);
});

test('replanning whose re-plan run ended without a Split: kind closed, Stopped · The re-plan stopped, state stopped', async () => {
  const { nextStepOf, pickNextStop } = await load();
  const p = stoppedAtTwo('replanning', { replan: { ...REPLAN, ended: true } });
  assert.deepEqual(pickNextStop(p), { kind: 'closed', key: null, status: 'replan-stopped' });
  reads(nextStepOf(p), wordsOnly('closed', 'Stopped', 'The re-plan stopped', 'stopped'));
  // A live Split question still wins: the run asks, so it has not ended.
  assert.deepEqual(nextStepOf(p, { questionOf: questions({ rp1: SPLIT_Q(4) }) }).key, 'replan');
});

test('a closed status the step does not know reads a neutral Closed, never Canceled', async () => {
  const { nextStepOf } = await load();
  reads(nextStepOf(stoppedAtTwo('archived')), wordsOnly('closed', 'Closed', 'The rest is closed', 'stopped'));
});

test('canceled after a stopped run 2: kind closed, Canceled · The rest was canceled, state stopped, no title or main', async () => {
  const { nextStepOf, pickNextStop } = await load();
  const p = stoppedAtTwo('canceled');
  assert.deepEqual(pickNextStop(p), { kind: 'closed', key: null, status: 'canceled' });
  reads(nextStepOf(p), CANCELED);
});

test('replanned: kind closed, Re-planned · The rest was re-planned', async () => {
  const { nextStepOf, pickNextStop } = await load();
  const p = stoppedAtTwo('replanned', { replan: REPLAN });
  assert.deepEqual(pickNextStop(p, { questionOf: questions({ rp1: SPLIT_Q(4) }) }), { kind: 'closed', key: null, status: 'replanned' });
  reads(nextStepOf(p, { questionOf: questions({ rp1: SPLIT_Q(4) }) }), REPLANNED);
});

test('canceled with a ready Ship step or a halted Verifier: closed', async () => {
  const { nextStepOf } = await load();
  const calm = (over) => parts({ status: 'canceled', slices: [slice(1, 'done')], ...over });
  const cases = {
    'a ready Ship step': calm({ ship: shipReady({ marks: 2 }) }),
    'a halted Verifier': calm({ verify: { state: 'halted', pipelineId: 'pv' } }),
    'a held run': calm({ held: { index: 2, ticketId: 't2' } }),
    'a paused run': calm({ slices: [slice(2, 'paused')], halted: { index: 2, state: 'paused', waiting: [] } }),
  };
  for (const [why, p] of Object.entries(cases)) reads(nextStepOf(p), CANCELED, why);
});

test('a done feature, and parts with no status, keep today\'s order: the stopped run, then the Verifier', async () => {
  const { pickNextStop } = await load();
  for (const status of ['done', undefined]) {
    assert.deepEqual([pickNextStop(stoppedAtTwo(status)).kind, pickNextStop(stoppedAtTwo(status)).key], ['stop', 'run-2'], `status ${status}`);
    const verifier = parts({ status, slices: [slice(1, 'done')], verify: { state: 'halted', pipelineId: 'pv' }, ship: shipReady() });
    assert.equal(pickNextStop(verifier).key, 'verifier', `status ${status}`);
  }
});
