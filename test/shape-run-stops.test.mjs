// test/shape-run-stops.test.mjs — Shaper small runs C3 (D1): the stop model, its options and every stop word.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gateStop, planStop, concernStop, stopAnswerOk, stopOptionOf, stopDoneText, checkFeedback, settledLine, heldRefusal,
  reviewerStopWord, runStopWord, waitsForRunWord, STOP_REASONS, STOP_DONE_RE } from '../src/shared/shape/run-stops.mjs';
import { gateAnswer } from '../src/core/orchestrator.mjs';
import { validatePlanAnswer } from '../src/core/shape/run.mjs';
import { concernFeedbackSection } from '../src/shared/review/plan-concern.mjs';
import { planRequirementChange } from '../src/core/shape/changes.mjs';
import { changeRuleRows } from '../src/shared/shape/req-change.mjs';
import { isPlainLead } from '../src/shared/answerer.mjs';
import { runStatus } from '../src/shared/shape/run-status.mjs';

const MAJOR = { severity: 'major', title: 'Token leaks' };
const MINOR = { severity: 'minor', title: 'Naming' };
const RR = { rounds: [{ pass: 1, round: 1, node: 'n_review', target: 'code', roles: [
  { key: 'security', label: 'Security', findings: [{ id: 'f1', severity: 'major', status: 'open', title: 'Token leaks' }] },
  { key: 'correctness', label: 'Correctness', findings: [] },
] }] };
const FAIL = { ok: false, passed: 3, total: 5, items: [{ label: 'Has tests', pass: false, detail: 'no test list' }, { label: 'Has steps', pass: true }] };
const CONCERN = { title: 'Store jobs in the DB', detail: 'A restart loses them.' };
const REQ = { title: 'Members only is too strict', kind: 'requirement', requirements: ['R-arch-2'] };

const shapeOk = (s) => {
  assert.ok(STOP_REASONS.includes(s.reason));
  assert.equal(s.options.length, 2);
  assert.ok(s.options.some((o) => o.value === s.pick));
};

test('gateStop: minor-only settles (null); a major or severity-less issue is an objection picking another', () => {
  assert.equal(gateStop({ run: 8, issues: [MINOR, { severity: 'suggestion' }], fixCycles: 3 }), null);
  const s = gateStop({ run: 8, issues: [MAJOR, MINOR], roleReviews: RR, fixCycles: 3, nodeId: 'n_review' });
  shapeOk(s);
  assert.equal(s.reason, 'objection');
  assert.equal(s.pick, 'another');
  assert.equal(s.head, 'Run 8 · Security objects');
  assert.equal(s.text, 'Security: Token leaks. Still open after 3 fix cycles.');
  assert.deepEqual(s.options.map((o) => [o.label, o.go, o.short]), [['Run another cycle', 'Run another cycle', 'another cycle'],
    ['Accept as is', 'Accept as is', 'accepted as is']]);
  assert.equal(s.options[0].sub, 'One more fix cycle for Security');
  assert.equal(s.options[1].sub, 'Carries on; the finding stays in the panel');
  const bare = gateStop({ run: 2, issues: [{ title: 'no severity' }], fixCycles: 1 });
  assert.equal(bare.reason, 'objection');
  assert.equal(bare.head, 'Run 2 · Code review objects');
  // The engine's severity rule (verdict.mjs normalizeSeverity): aliases and unknown words block, 'low' settles.
  for (const severity of ['High', 'P1', 'medium', 'Critical ']) {
    assert.equal(gateStop({ run: 2, issues: [{ severity, title: 'x' }], fixCycles: 1 })?.reason, 'objection', severity);
  }
  assert.equal(gateStop({ run: 2, issues: [{ severity: 'Low' }, { severity: 'nit' }, { severity: 'info' }], fixCycles: 1 }), null);
});

test('gateStop: the question names the objecting role and its first open finding in one line, with no ids', () => {
  const rr = { rounds: [{ pass: 1, round: 1, node: 'n_review', target: 'code', roles: [
    { key: 'correctness', label: 'Correctness', findings: [
      { id: 'correctness-1-1', severity: 'minor', status: 'open', title: 'Naming' },
      { id: 'correctness-1-2', severity: 'major', status: 'open', title: 'correctness-1-2: the export drops the last row' }] },
  ] }] };
  const one = gateStop({ run: 8, issues: [MAJOR], roleReviews: rr, fixCycles: 3, nodeId: 'n_review' });
  assert.equal(one.text, 'Correctness: the export drops the last row. Still open after 3 fix cycles.');
  assert.doesNotMatch(one.text, /correctness-1-\d/);
  // No role reviews: the issue's own role, else the objecting reviewer; a leading requirement id is dropped.
  const own = gateStop({ run: 2, issues: [{ severity: 'major', role: 'Security', title: '[R-ux-4] Token leaks' }, MAJOR, MAJOR], fixCycles: 1 });
  assert.equal(own.text, 'Security: Token leaks and 2 more. Still open after 1 fix cycle.');
  const bare = gateStop({ run: 2, issues: [{ severity: 'major', title: 'R-po-4 · not covered by the diff', section: 'ui/x.mjs:9' }], fixCycles: 1 });
  assert.equal(bare.text, 'Code review: not covered by the diff. Still open after 1 fix cycle.');
});

test('planStop: requirement for a concern or an outline change (it wins over check); check for check.ok !== true; null when clean', () => {
  assert.equal(planStop({ run: 4, check: { ok: true } }), null);
  const c = planStop({ run: 4, check: FAIL });
  shapeOk(c);
  assert.equal(c.reason, 'check');
  assert.equal(c.pick, 'revise');
  assert.equal(c.head, 'Run 4 · the plan check did not pass');
  assert.equal(planStop({ run: 4, check: null }).reason, 'check');
  const r = planStop({ run: 5, check: FAIL, concern: REQ });
  shapeOk(r);
  assert.equal(r.reason, 'requirement');
  assert.equal(r.pick, 'keep');
  assert.equal(r.head, 'Run 5 · R-arch-2 would have to change');
  assert.equal(planStop({ run: 5, check: { ok: true }, outlineChange: 'The split no longer fits.' }).reason, 'requirement');
});

test('concernStop: settles a first plain concern, objects after a decided one, requirement for a requirement concern', () => {
  assert.equal(concernStop({ run: 3, concern: CONCERN, decidedBefore: false }), null);
  const o = concernStop({ run: 3, concern: CONCERN, nodeId: 'n_impl', decidedBefore: true });
  shapeOk(o);
  assert.equal(o.reason, 'objection');
  assert.equal(o.pick, 'approve');
  assert.deepEqual(o.options.map((x) => [x.label, x.short]), [['Re-plan', 're-plan'], ['Build the plan', 'build the plan']]);
  assert.equal(o.options[0].payload.feedback, concernFeedbackSection(CONCERN));
  const r = concernStop({ run: 3, concern: REQ, decidedBefore: false });
  assert.equal(r.reason, 'requirement');
  assert.deepEqual(r.options.map((x) => [x.label, x.short, x.payload.decision]), [['Keep it', 'keep', 'approve'], ['Change it', 'change', 'stop']]);
});

test('every option payload passes dev\'s validators unchanged; stopAnswerOk is membership only', () => {
  const gate = gateStop({ run: 8, issues: [MAJOR], fixCycles: 3 });
  for (const o of gate.options) assert.deepEqual(gateAnswer(o.payload), o.payload);
  const plans = [planStop({ run: 4, check: FAIL }), planStop({ run: 5, concern: REQ }), concernStop({ run: 3, concern: CONCERN, decidedBefore: true })];
  for (const s of plans) {
    for (const o of s.options) {
      const v = validatePlanAnswer(o.payload, { revisable: true });
      assert.ok(v.ok, JSON.stringify(v));
    }
  }
  assert.equal(stopAnswerOk(gate, { decision: 'another' }), true);
  assert.equal(stopAnswerOk(gate, { decision: 'stop' }), false);
  assert.equal(stopAnswerOk(gate, { decision: 'another', extra: 1 }), false);
  assert.equal(stopOptionOf(gate, { decision: 'continue' }).value, 'continue');
  // The option is found on its decision: validatePlanAnswer trims the concern Re-plan's feedback.
  const concern = plans[2];
  const validated = validatePlanAnswer(concern.options[0].payload, { revisable: true }).payload;
  assert.notEqual(validated.feedback, concern.options[0].payload.feedback);
  assert.equal(stopOptionOf(concern, validated).value, 'revise');
  assert.equal(stopDoneText(concern, validated), 'Run 3: re-plan · decided by you');
  assert.equal(stopOptionOf(gate, {}), null);
  assert.equal(stopAnswerOk(concern, validated), false);
});

test('done text, settled lines, refusal and row words read exactly', () => {
  const gate = gateStop({ run: 8, issues: [MAJOR], fixCycles: 3 });
  assert.equal(stopDoneText(gate, { decision: 'another' }), 'Run 8: another cycle · decided by you');
  assert.equal(stopDoneText(gate, { decision: 'continue' }), 'Run 8: accepted as is · decided by you');
  assert.equal(stopDoneText(planStop({ run: 5, concern: REQ }), { decision: 'stop' }), 'Run 5: change · decided by you');
  assert.match(stopDoneText(gate, { decision: 'another' }), STOP_DONE_RE);
  assert.equal(settledLine('gate', 2), 'Review loop ran out with 2 minor issue(s): accepted · settled by the agents.');
  assert.match(settledLine('notes'), /settled by the agents\.$/);
  assert.match(settledLine('concern'), /settled by the agents\.$/);
  assert.equal(heldRefusal(9), 'this stop is already answered: it continues after run 9');
  assert.equal(reviewerStopWord(gate), 'objects');
  assert.equal(reviewerStopWord(planStop({ run: 4, check: FAIL })), null);
  assert.equal(runStopWord({ slice: { stop: { reason: 'objection', held: false } } }), 'waiting for you');
  assert.equal(runStopWord({ slice: { stop: { reason: 'objection', held: true, after: 9 } } }), 'Answered · continues after run 9');
  assert.equal(runStopWord({ slice: { waitsFor: 8 } }), 'waits for run 8');
  assert.equal(runStopWord({ slice: { waitsFor: [], kind: 'change', state: 'planned', cannotStart: { run: 3, reason: 'was canceled' } } }), null);
  assert.equal(waitsForRunWord(2), 'waits for run 2');
  assert.equal(runStopWord({ snap: { pendingQuestion: { stop: gate } } }), 'waiting for you');
  assert.equal(runStopWord({ slice: {} }), null);
  assert.match(checkFeedback(FAIL), /Has tests: no test list/);
});

test('C4 (D18): a due change run reads "next · small change run"; once it runs, C2\'s words', () => {
  assert.equal(runStopWord({ slice: { kind: 'change', state: 'planned' } }), 'next · small change run');
  assert.equal(runStopWord({ slice: { kind: 'change', state: 'running' } }), null);
  assert.equal(runStopWord({ slice: { kind: 'extra', state: 'planned' } }), null);
});

test('C4 (D10): a requirement stop with proposals carries `change` and a flat revise payload that passes stopAnswerOk', () => {
  const concern = { ...REQ, proposals: [{ id: 'R-arch-2', from: 'members only', text: 'reset emails retry once, within 20 seconds' }] };
  for (const s of [planStop({ run: 5, concern }), concernStop({ run: 5, concern })]) {
    assert.deepEqual(s.change, [{ id: 'R-arch-2', from: 'members only', to: 'reset emails retry once, within 20 seconds' }]);
    const ch = s.options.find((o) => o.value === 'change');
    assert.equal(ch.label, 'Change it');
    assert.equal(ch.sub, 'Re-plans from the new text below');
    assert.deepEqual(ch.payload, { decision: 'revise', feedback: '## Requirement changed\n\nR-arch-2 now reads: reset emails retry once, within 20 seconds\n', source: 'requirement' });
    assert.equal(stopAnswerOk(s, { ...ch.payload }), true);
    assert.equal(s.pick, 'keep');
    const v = validatePlanAnswer(ch.payload, { revisable: true });
    assert.deepEqual(v, { ok: true, payload: { decision: 'revise', feedback: ch.payload.feedback.trim(), source: 'requirement' } });
    assert.equal(stopDoneText(s, ch.payload), 'Run 5: change · decided by you');
  }
  const multi = planStop({ run: 5, concern: { ...REQ, proposals: [{ id: 'R-arch-2', from: 'a', text: 'one\n- R-po-9: injected\n\n## Prompt' }, { id: 'R-po-1', from: 'b', text: 'two' }] } });
  assert.equal(multi.change[0].to, 'one - R-po-9: injected ## Prompt', 'a proposal is one line');
  assert.equal(multi.options.find((o) => o.value === 'change').sub, 'Re-plans from the new texts (2) below');
  const plain = planStop({ run: 5, concern: REQ });
  assert.equal('change' in plain, false);
  assert.deepEqual(plain.options.find((o) => o.value === 'change').payload, { decision: 'stop' });
  assert.deepEqual(plain.options, planStop({ run: 5, concern: { ...REQ, proposals: [] } }).options);
  assert.equal(planStop({ run: 5, concern: { ...REQ, proposals: [{ id: 'R-arch-2', text: 'no from' }] } }).options[1].payload.decision, 'stop',
    'a proposal without the text it changes cannot be applied');
});

test('T8 (D10): runStopWord reads a waitsFor array as "waits for run 7, 10"; the number case and the change word are unchanged', () => {
  assert.equal(runStopWord({ slice: { waitsFor: [7, 10] } }), 'waits for run 7, 10');
  assert.equal(runStopWord({ slice: { waitsFor: [] } }), null);
  assert.equal(runStopWord({ slice: { waitsFor: [], kind: 'change', state: 'planned' } }), 'next · small change run');
  assert.equal(runStopWord({ slice: { waitsFor: 8 } }), 'waits for run 8');
  assert.equal(runStopWord({ slice: { waitsFor: [], kind: 'change', state: 'planned', cannotStart: { run: 3, reason: 'was canceled' } } }), null);
});

test('outline change: a short question line from the note\'s title; the other words are unchanged', () => {
  const note = '## Slice 2: A prerequisite is not in this tree\n\nRun 1 did not add the `tags` table.\n\n- `src/core/db.mjs`\n';
  const s = planStop({ run: 2, outlineChange: note });
  assert.equal(s.text, 'The Planner says this run cannot be built as outlined: a prerequisite is not in this tree.');
  assert.equal(s.head, 'Run 2 · the outline would have to change');
  assert.equal(s.findingsLine, 'The outline no longer fits');
  assert.equal(s.pick, 'keep');
  assert.deepEqual(s.options.map((o) => [o.label, o.payload.decision]), [['Keep it', 'approve'], ['Change it', 'stop']]);
  assert.deepEqual(Object.keys(s).sort(), ['findingsLine', 'head', 'node', 'options', 'pick', 'reason', 'run', 'text'], 'no field added');
});

test('outline change: no usable first line (121 characters, empty, a list first) ends the question at "outlined."', () => {
  const FALLBACK = 'The Planner says this run cannot be built as outlined.';
  for (const outlineChange of [`${'a'.repeat(121)}\nMore.`, '  \n', '- the tags table\n- the route']) {
    assert.equal(planStop({ run: 2, outlineChange }).text, FALLBACK, JSON.stringify(outlineChange.slice(0, 20)));
  }
});

test('concern, check and objection stop texts are unchanged', () => {
  assert.equal(planStop({ run: 5, concern: REQ, outlineChange: 'A note' }).text,
    'A reviewer wants R-arch-2 changed: Members only is too strict.');
  assert.equal(planStop({ run: 4, check: FAIL }).text, 'The plan passes 3 of 5 checks.');
  assert.equal(planStop({ run: 4, check: null }).text, 'The plan check could not run.');
  assert.equal(concernStop({ run: 3, concern: CONCERN, decidedBefore: true }).text,
    'The Implementer still objects after a re-plan: Store jobs in the DB.');
});

test('R-arch-1: the shared description reads the plan-check stop as a title in the technical and the plain wording', async () => {
  const { describeStop } = await import('../src/shared/shape/stop-description.mjs');
  const stop = planStop({ run: 3, check: FAIL });
  assert.equal(describeStop(stop, { check: FAIL }).title, 'Your turn: run 3\'s plan failed 2 of 5 checks');
  assert.equal(describeStop(stop, { check: FAIL, plain: true, runTitle: 'Run 3 · Secrets and the CI send check' }).title,
    'Your turn: the plan of Secrets and the CI send check failed 2 of 5 checks');
});

// ── Slice 8 (R-qa-2, brief D7): the remaining run stops on the shared description ───────────────────────────────────
// Every row, and every variant of its Then cell, pinned as title · main · Then · other in the technical and the plain
// wording. The description module is imported inside each test, so each behaviour fails on its own until it exists.
const shared = () => import('../src/shared/shape/stop-description.mjs');

const D7_TITLE = 'Secrets and the CI send check';
const D7_RUN_TITLE = `Run 5 · ${D7_TITLE}`;
const D7_PROPOSAL = { id: 'R-arch-2', from: 'only members open a chart', text: 'anyone with the link opens a chart' };
const D7_REQ = { title: 'Members only is too strict', kind: 'requirement', requirements: ['R-arch-2'] };
const D7_OUTLINE_NOTE = '## Slice 2: A prerequisite is not in this tree\n\nRun 1 did not add the `tags` table.\n';

/** The description a row must give: the stop's own text is its body, nothing is off. */
const row = (key, stop, [title, main, mainValue, then, other, otherValue]) => ({
  key, title, body: stop.text, main: { label: main, value: mainValue }, then,
  other: { label: other, value: otherValue }, offReason: null,
});
/** Plain wording carries no requirement id and no run number. */
const assertPlain = (d) => {
  for (const part of [d.title, d.main?.label, d.then, d.other?.label].filter(Boolean)) {
    assert.doesNotMatch(part, /R-[a-z]+-\d/, part);
    assert.doesNotMatch(part, /\brun \d/i, part);
  }
};
/** Describe `stop` in both wordings and compare with the two expected rows. */
async function assertRow(key, stop, technical, plain, label = key) {
  const { describeStop } = await shared();
  assert.deepEqual(describeStop(stop, { runTitle: D7_RUN_TITLE }), row(key, stop, technical), `${label}: technical`);
  const p = describeStop(stop, { plain: true, runTitle: D7_RUN_TITLE });
  assert.deepEqual(p, row(key, stop, plain), `${label}: plain`);
  assertPlain(p);
}

/** featureView's slices, ten runs: run 5 asks and owns R-po-5; `owners` places other requirements by run and state. */
const featureSlices = (owners = {}) => Array.from({ length: 10 }, (_, i) => {
  const index = i + 1;
  const own = owners[index] || (index === 5 ? { state: 'running', ids: ['R-po-5'] } : { state: 'planned', ids: [`R-po-${index}`] });
  return { index, state: own.state, pipelineId: ['planned'].includes(own.state) ? null : `p${index}`, requirements: { ids: own.ids } };
});
/** Each proposal as the engine's _changeFrom records it: where it lands (`landsAs`) and which run takes it
 *  (`landsRun`), read from the pure planner the change path itself uses. */
function landed(slices, proposals, asker = 5) {
  return proposals.map((p) => {
    const { plan } = planRequirementChange(slices, [{ id: p.id, from: p.from, to: p.text }], { asker });
    const e = plan.entries[0];
    return { ...p, landsAs: e.case, landsRun: e.self ? asker : (e.added ?? e.run ?? asker), added: e.added };
  });
}
/** Run 5's requirement stop for one proposal whose owner is `owner` = [run, state] ([5, …]: itself; null: no owner). */
function changeStop(owner) {
  const slices = featureSlices(owner ? { [owner[0]]: { state: owner[1], ids: ['R-arch-2'] } } : {});
  const [p] = landed(slices, [D7_PROPOSAL]);
  const { added: _added, ...proposal } = p;
  return { stop: planStop({ run: 5, concern: { ...D7_REQ, proposals: [proposal] } }), proposal: p };
}
const CHANGE_TECH = (then) => ['Your turn: change R-arch-2?', 'Change R-arch-2 and re-plan run 5', 'change', then, 'Keep R-arch-2 as agreed', 'keep'];
const CHANGE_PLAIN = (then) => ['Your turn: change the requirement?', 'Change it and re-plan', 'change', then, 'Keep it as agreed', 'keep'];
const THEN_THIS = ['R-arch-2 changes now; run 5 plans from the new text. No undo.', 'the requirement changes now; this run plans from the new text. No undo.'];
const thenOwnerPlans = (n) => [`R-arch-2 changes now; run ${n} plans from the new text. No undo.`, 'the requirement changes now; the run that owns it plans from the new text. No undo.'];
const THEN_STOPS = ['R-arch-2 changes now; run 7 stops and re-plans. No undo.', 'the requirement changes now; the run that owns it stops and re-plans. No undo.'];
const THEN_ADDED = ['R-arch-2 changes now; run 11 is added. No undo.', 'the requirement changes now; one run is added. No undo.'];

// [name, owner [run, state] | null, landsAs, landsRun, Then [technical, plain], the fold row that is marked]
const LANDINGS = [
  ['this run owns it', [5, 'running'], 'waiting', 5, THEN_THIS, 'Not started'],
  ['no run owns it', null, 'none', 5, THEN_THIS, null],
  ['the owning run is planned', [7, 'planned'], 'not-started', 7, thenOwnerPlans(7), 'Not started'],
  ['the owning run is paused', [7, 'paused'], 'waiting', 7, thenOwnerPlans(7), 'Not started'],
  ['the owning run is stopped', [7, 'stopped'], 'waiting', 7, thenOwnerPlans(7), 'Not started'],
  ['the owning run failed', [7, 'error'], 'waiting', 7, thenOwnerPlans(7), 'Not started'],
  ['the owning run waits for plan approval', [7, 'approval'], 'waiting', 7, thenOwnerPlans(7), 'Not started'],
  ['the owning run waits at a question', [7, 'questions'], 'waiting', 7, thenOwnerPlans(7), 'Not started'],
  ['the owning run is running: it stops and re-plans', [7, 'running'], 'running', 7, THEN_STOPS, 'Running'],
  ['the owning run is finished: run 11 is added', [3, 'done'], 'finished', 11, THEN_ADDED, 'Finished'],
];

test('D7 run stops: requirement with a text, each Then variant, in both wordings', async () => {
  for (const [name, owner, , , [technical, plain]] of LANDINGS) {
    const { stop } = changeStop(owner);
    await assertRow('requirement-change', stop, CHANGE_TECH(technical), CHANGE_PLAIN(plain), name);
  }
});

test('landsRun per case: the stop carries the planner\'s run, and the fold marks the row the Then line names', () => {
  for (const [name, owner, landsAs, landsRun, , marked] of LANDINGS) {
    const { stop, proposal } = changeStop(owner);
    assert.equal(proposal.landsAs, landsAs, name);
    assert.equal(proposal.landsRun, landsRun, name);
    if (landsAs === 'finished') assert.equal(proposal.landsRun, proposal.added, `${name}: the appended run's number`);
    assert.equal(stop.landsAs, landsAs, name);
    assert.equal(stop.landsRun, landsRun, `${name}: copied onto the stop`);
    assert.deepEqual(changeRuleRows(stop.landsAs).filter((r) => r.mark === 'check').map((r) => r.id), marked ? [marked] : [], name);
  }
});

test('landsRun with two proposals: the stop carries the first one\'s, a finished owner\'s appended run, and the Then reads it', async () => {
  const { describeStop } = await shared();
  // Run 1 owns R-po-1 by default: it gives it up here, so run 3 (finished) is the one owner.
  const slices = featureSlices({ 1: { state: 'planned', ids: [] }, 2: { state: 'done', ids: ['R-arch-2'] }, 3: { state: 'done', ids: ['R-po-1'] } });
  const both = landed(slices, [D7_PROPOSAL, { id: 'R-po-1', from: 'one', text: 'two' }]);
  assert.deepEqual(both.map((p) => [p.landsRun, p.added]), [[11, 11], [11, 11]]);
  const proposals = both.map(({ added: _a, ...p }) => p);
  proposals[1].landsRun = 12;   // only the first proposal's number may reach the stop
  const stop = planStop({ run: 5, concern: { ...D7_REQ, requirements: ['R-arch-2', 'R-po-1'], proposals } });
  assert.equal(stop.landsRun, 11);
  assert.equal(stop.landsRun, slices.length + 1);
  const d = describeStop(stop);
  assert.equal(d.then, 'R-arch-2 and R-po-1 change now; run 11 is added. No undo.');
  assert.equal(d.title, 'Your turn: change R-arch-2 and R-po-1?');
  assert.equal(d.main.label, 'Change R-arch-2 and R-po-1 and re-plan run 5');
  assert.equal(d.other.label, 'Keep R-arch-2 and R-po-1 as agreed');
});

test('R-arch-9: a requirement stop without a proposal has no landsRun, and a proposed-text stop gains only that field', () => {
  const bare = planStop({ run: 5, concern: D7_REQ });
  assert.equal('landsRun' in bare, false);
  assert.equal('landsRun' in planStop({ run: 2, outlineChange: D7_OUTLINE_NOTE }), false);
  const { stop } = changeStop([7, 'running']);
  assert.deepEqual(Object.keys(stop).sort(), ['change', 'findingsLine', 'head', 'landsAs', 'landsRun', 'node', 'options', 'pick', 'reason', 'run', 'text']);
  assert.deepEqual(stop.options.map((o) => Object.keys(o.payload).sort()), [['decision'], ['decision', 'feedback', 'source']]);
});

test('D7 run stops: requirement with no text, in both wordings', async () => {
  const stop = planStop({ run: 5, concern: D7_REQ });
  await assertRow('requirement-keep', stop,
    ['Your turn: keep R-arch-2 or stop run 5', 'Keep R-arch-2 and build run 5', 'keep', 'run 5 builds the plan as written.', 'Stop run 5 so R-arch-2 can change', 'change'],
    ['Your turn: keep the requirement or stop this run', 'Keep it and build', 'keep', 'the run builds the plan as written.', 'Stop this run so it can change', 'change']);
  const { describeStop } = await shared();
  const two = describeStop(planStop({ run: 5, concern: { ...D7_REQ, requirements: ['R-arch-2', 'R-po-1'] } }));
  assert.equal(two.title, 'Your turn: keep R-arch-2 and R-po-1 or stop run 5');
  const none = describeStop(planStop({ run: 5, concern: { ...D7_REQ, requirements: [] } }));
  assert.equal(none.title, 'Your turn: keep the requirement or stop run 5', 'no id: never a placeholder');
  assert.equal(none.main.label, 'Keep the requirement and build run 5');
});

test('D7 run stops: the outline does not fit, in both wordings', async () => {
  const stop = planStop({ run: 2, outlineChange: D7_OUTLINE_NOTE });
  await assertRow('outline', stop,
    ['Your turn: the outline does not fit run 2', 'Build run 2 as outlined', 'keep', 'the plan is built as written.', 'Stop run 2', 'change'],
    [`Your turn: the outline does not fit ${D7_TITLE}`, 'Build it as outlined', 'keep', 'the plan is built as written.', 'Stop this run', 'change']);
  const { describeStop } = await shared();
  assert.equal(describeStop(stop, { plain: true }).title, 'Your turn: the outline does not fit this run', 'no run title');
});

test('Decision 2: the outline line is one exported constant, the outline stop\'s own findings line', async () => {
  const stops = await import('../src/shared/shape/run-stops.mjs');
  assert.equal(stops.OUTLINE_FINDINGS_LINE, 'The outline no longer fits');
  assert.equal(planStop({ run: 2, outlineChange: D7_OUTLINE_NOTE }).findingsLine, stops.OUTLINE_FINDINGS_LINE);
});

const reviewsOf = (...labels) => ({ rounds: [{ pass: 1, round: 1, node: 'n_review', target: 'code', roles: labels.map((label, i) => (
  { key: label.toLowerCase(), label, findings: [{ id: `f${i}`, severity: 'major', status: 'open', title: 'Token leaks' }] })) }] });
const gateOf = (labels, n = 1) => gateStop({ run: 8, issues: Array.from({ length: n }, () => MAJOR), roleReviews: reviewsOf(...labels), fixCycles: 3, nodeId: 'n_review' });
const THEN_CYCLE = 'fixers and reviewers run once more. It can be paused.';

test('R-arch-9: the gate stop carries who objects and how many findings are open, and nothing else new', () => {
  const one = gateOf(['Security']);
  assert.deepEqual([one.who, one.open], ['Security', 1]);
  const two = gateOf(['Security', 'QA'], 2);
  assert.deepEqual([two.who, two.open], ['Security and QA', 2]);
  assert.deepEqual(Object.keys(two).sort(), ['findingsLine', 'head', 'node', 'open', 'options', 'pick', 'reason', 'run', 'text', 'who']);
  assert.equal(two.head, 'Run 8 · Security and QA object');
  assert.deepEqual(two.options.map((o) => o.payload), [{ decision: 'another' }, { decision: 'continue' }]);
});

test('D7 run stops: a role objects after the fix cycles, one and two roles, in both wordings', async () => {
  await assertRow('objection', gateOf(['Security']),
    ['Your turn: Security objects in run 8', 'Run one more fix cycle for Security', 'another', THEN_CYCLE, 'Accept run 8 with 1 finding open', 'continue'],
    [`Your turn: Security objects on ${D7_TITLE}`, 'Run one more fix cycle for Security', 'another', THEN_CYCLE, 'Accept it with 1 finding open', 'continue'],
    'one role');
  await assertRow('objection', gateOf(['Security', 'QA'], 2),
    ['Your turn: Security and QA object in run 8', 'Run one more fix cycle for Security and QA', 'another', THEN_CYCLE, 'Accept run 8 with 2 findings open', 'continue'],
    [`Your turn: Security and QA object on ${D7_TITLE}`, 'Run one more fix cycle for Security and QA', 'another', THEN_CYCLE, 'Accept it with 2 findings open', 'continue'],
    'two roles');
});

test('D7 run stops: the Implementer still objects, in both wordings', async () => {
  const stop = concernStop({ run: 3, concern: CONCERN, nodeId: 'n_impl', decidedBefore: true });
  await assertRow('implementer', stop,
    ['Your turn: the Implementer objects to run 3\'s plan', 'Build run 3\'s plan as written', 'approve', 'the run builds the plan as written.', 'Re-plan run 3 for this concern', 'revise'],
    [`Your turn: the Implementer objects to the plan of ${D7_TITLE}`, 'Build the plan as written', 'approve', 'the run builds the plan as written.', 'Re-plan it for this concern', 'revise']);
});

// ── the held and stopped rows: not questions; their inputs are built here and their values are feature action keys ──
const REASON = 'runs 4 and 6 clash in src/a.mjs';
async function heldRows(input, technical, plain, extra = {}) {
  const { heldRunStop, describeStop } = await shared();
  const stop = heldRunStop(input);
  const expect = (body, [title, main, then]) => ({ key: 'held', title, body, main: { label: main, value: 'start' }, then, other: null, offReason: null, ...extra });
  const body = input.reason ? `Run ${input.index} is held: ${input.reason}` : null;
  assert.deepEqual(describeStop(stop, { runTitle: `Run 7 · ${D7_TITLE}` }), expect(body, technical), 'technical');
  const p = describeStop(stop, { plain: true, runTitle: `Run 7 · ${D7_TITLE}` });
  assert.deepEqual(p, expect(body, plain), 'plain');
  assertPlain(p);
}

test('D7 run stops: held because the runs it builds on clash, in both wordings, with no other button', async () => {
  await heldRows({ index: 7, reason: REASON, runs: [4, 6] },
    ['Your turn: settle the clash in run 7', 'Start run 7 after settling the clash', 'run 7 starts once runs 4 and 6 no longer clash.'],
    [`Your turn: settle a clash before ${D7_TITLE}`, 'Start it after settling the clash', 'it starts once the two no longer clash.']);
  const { heldRunStop, describeStop } = await shared();
  const old = describeStop(heldRunStop({ index: 7, reason: REASON }));
  assert.equal(old.then, 'run 7 starts once the runs it builds on no longer clash.', 'a hold with no run numbers');
  assert.equal(describeStop(heldRunStop({ index: 7, reason: REASON }), { plain: true }).title, 'Your turn: settle a clash before this run');
});

test('D7 run stops: held by "Ask before each run", in both wordings, with no other button', async () => {
  await heldRows({ index: 7 },
    ['Your turn: start run 7', 'Start run 7 now', 'run 7 starts and the rest follow.'],
    [`Your turn: start ${D7_TITLE}`, 'Start it now', 'it starts and the rest follow.']);
});

test('heldRunStop: a held stop-shaped input with one start option; null without a run number', async () => {
  const { heldRunStop } = await shared();
  const clash = heldRunStop({ index: 7, reason: REASON, runs: [4, 6] });
  assert.deepEqual([clash.reason, clash.run, clash.clash, clash.options], ['held', 7, { runs: [4, 6] }, [{ value: 'start' }]]);
  assert.equal(heldRunStop({ index: 7 }).clash, null);
  for (const bad of [undefined, null, {}, { index: '7' }, { index: 7.5 }]) assert.equal(heldRunStop(bad), null, JSON.stringify(bad));
});

const THEN_RESUME = ['run 5 goes on and takes in finished work first.', 'the run goes on and takes in finished work first.'];
const stoppedRow = ([title, main, then], { offReason = null } = {}) => ({ key: 'stopped', title, body: null,
  main: { label: main, value: 'resume' }, then, other: { label: 'Re-plan the rest', value: 'replan' }, offReason });

test('D7 run stops: the run stopped (a stopped, an error and a failed run), in both wordings', async () => {
  const { stoppedRunStop, describeStop } = await shared();
  for (const state of ['stopped', 'error', 'failed']) {
    const stop = stoppedRunStop({ index: 5, state }, { rest: true });
    assert.deepEqual(describeStop(stop, { runTitle: D7_RUN_TITLE }), stoppedRow(['Your turn: run 5 stopped', 'Resume run 5', THEN_RESUME[0]]), state);
    const plain = describeStop(stop, { plain: true, runTitle: D7_RUN_TITLE });
    assert.deepEqual(plain, stoppedRow([`Your turn: ${D7_TITLE} stopped`, 'Resume the run', THEN_RESUME[1]]), state);
    assertPlain(plain);
  }
  assert.equal(describeStop(stoppedRunStop({ index: 5, state: 'stopped' }, { rest: true }), { plain: true }).title, 'Your turn: this run stopped');
  const noRest = describeStop(stoppedRunStop({ index: 5, state: 'stopped' }, { rest: false }));
  assert.equal(noRest.other, null, 'nothing left to re-plan');
});

test('D7 run stops: a stopped run that would wait for run 4 names it on the main button, in both wordings', async () => {
  const { stoppedRunStop, describeStop } = await shared();
  const stop = stoppedRunStop({ index: 5, state: 'stopped' }, { resumeAfter: 4, rest: true });
  for (const plain of [false, true]) {
    const d = describeStop(stop, { plain, runTitle: D7_RUN_TITLE });
    assert.deepEqual(d.main, { label: 'Resume after run 4', value: 'resume' }, String(plain));
    assert.equal(d.offReason, null);
    assert.equal(d.then, THEN_RESUME[plain ? 1 : 0]);
  }
});

test('D7 run stops: a run held for its turn has an off main button with its reason and no Then, in both wordings', async () => {
  const { stoppedRunStop, describeStop } = await shared();
  const stop = stoppedRunStop({ index: 5, state: 'stopped' }, { resumeAfter: 4, resumeHeld: 3, rest: true });
  for (const plain of [false, true]) {
    const d = describeStop(stop, { plain, runTitle: D7_RUN_TITLE });
    assert.equal(d.title, plain ? `Your turn: ${D7_TITLE} stopped` : 'Your turn: run 5 stopped');
    assert.deepEqual(d.main, { label: 'Waiting for its turn', value: 'resume' }, String(plain));
    assert.equal(d.offReason, 'Goes on after run 3');
    assert.ok(!d.then, `no Then line while off: ${d.then}`);
    assert.deepEqual(d.other, { label: 'Re-plan the rest', value: 'replan' });
  }
});

test('stoppedRunStop: resume and re-plan options; a paused run is not a stop', async () => {
  const { stoppedRunStop } = await shared();
  const stop = stoppedRunStop({ index: 5, state: 'stopped' }, { rest: true });
  assert.deepEqual([stop.reason, stop.run, stop.state, stop.options], ['stopped', 5, 'stopped', [{ value: 'resume' }, { value: 'replan' }]]);
  assert.deepEqual(stoppedRunStop({ index: 5, state: 'error' }, { rest: false }).options, [{ value: 'resume' }]);
  for (const state of ['paused', 'running', 'done', undefined]) assert.equal(stoppedRunStop({ index: 5, state }, { rest: true }), null, String(state));
  assert.deepEqual(STOP_REASONS, ['check', 'objection', 'requirement'], 'held and stopped are never answers the server takes');
});

test('R-arch-8: the proposed-text stop keeps Away\'s answer: pick keep, the label "Keep it" and {decision:\'approve\'}', async () => {
  const { describeStop } = await shared();
  const { stop } = changeStop([7, 'running']);
  const d = describeStop(stop);
  assert.equal(d.main.label, 'Change R-arch-2 and re-plan run 5');
  assert.equal(d.other.label, 'Keep R-arch-2 as agreed');
  assert.equal(stop.pick, 'keep');
  const keep = stop.options.find((o) => o.value === stop.pick);
  assert.equal(keep.label, 'Keep it');
  assert.deepEqual(keep.payload, { decision: 'approve' });
  assert.equal(stopDoneText(stop, keep.payload), 'Run 5: keep · decided by you');
});

test('R-arch-8: on every question stop, main and other name that stop\'s own two options', async () => {
  const { describeStop } = await shared();
  const stops = [changeStop([7, 'running']).stop, planStop({ run: 5, concern: D7_REQ }), planStop({ run: 2, outlineChange: D7_OUTLINE_NOTE }),
    gateOf(['Security']), concernStop({ run: 3, concern: CONCERN, decidedBefore: true })];
  for (const stop of stops) {
    for (const plain of [false, true]) {
      const d = describeStop(stop, { plain, runTitle: D7_RUN_TITLE });
      assert.ok(d, stop.head);
      assert.deepEqual([d.main.value, d.other.value].sort(), stop.options.map((o) => o.value).sort(), stop.head);
    }
  }
});

test('R-qa-2 example: for a Product lead the plan-check stop reads "Your turn: the plan of {title} failed 2 of 5 checks", no run number, no requirement id', async () => {
  const { describeStop } = await shared();
  const d = describeStop(planStop({ run: 5, check: FAIL }), { plain: isPlainLead('product'), runTitle: `Run 5 · R-po-1: ${D7_TITLE}`, check: FAIL });
  assert.equal(d.title, `Your turn: the plan of ${D7_TITLE} failed 2 of 5 checks`);
  assertPlain(d);
});

test('describeStop does not mutate the stop', async () => {
  const { describeStop, heldRunStop, stoppedRunStop } = await shared();
  const stops = [planStop({ run: 4, check: FAIL }), changeStop([3, 'done']).stop, planStop({ run: 5, concern: D7_REQ }),
    planStop({ run: 2, outlineChange: D7_OUTLINE_NOTE }), gateOf(['Security', 'QA'], 2), concernStop({ run: 3, concern: CONCERN, decidedBefore: true }),
    heldRunStop({ index: 7, reason: REASON, runs: [4, 6] }), stoppedRunStop({ index: 5, state: 'stopped' }, { rest: true })];
  for (const stop of stops) {
    const copy = structuredClone(stop);
    for (const plain of [false, true]) assert.ok(describeStop(stop, { plain, runTitle: D7_RUN_TITLE, check: FAIL }), stop.reason);
    assert.deepEqual(stop, copy, stop.reason);
  }
});

test('missing landsRun: a stop from an older build leaves the number out and says "the run that owns it"', async () => {
  const { describeStop } = await shared();
  const old = (landsAs) => { const { landsRun: _n, ...stop } = changeStop([7, 'running']).stop; return { ...stop, landsAs }; };
  assert.equal(describeStop(old('not-started')).then, 'R-arch-2 changes now; the run that owns it plans from the new text. No undo.');
  assert.equal(describeStop(old('running')).then, 'R-arch-2 changes now; the run that owns it stops and re-plans. No undo.');
  const finished = describeStop(old('finished')).then;
  assert.match(finished, /^R-arch-2 changes now; .+ No undo\.$/);
  assert.doesNotMatch(finished, /undefined|null|NaN|run \d/);
});

test('missing who and open: an older gate stop reads them from its head and findings line, else "as is"', async () => {
  const { describeStop } = await shared();
  const { who: _w, open: _o, ...old } = gateOf(['Security', 'QA'], 2);
  const d = describeStop(old);
  assert.equal(d.title, 'Your turn: Security and QA object in run 8');
  assert.equal(d.main.label, 'Run one more fix cycle for Security and QA');
  assert.equal(d.other.label, 'Accept run 8 with 2 findings open');
  assert.equal(describeStop({ ...old, findingsLine: '' }).other.label, 'Accept run 8 as is');
});

// ── Shaper small runs slice 8 (R-po-5, G11, D1, D10): the words of a held answer ───────────────────────────────────
// A namespace read, so a missing new export fails only its own test, not the whole file.
const heldModule = () => import('../src/shared/shape/run-stops.mjs');

test('s8 D1: heldAnswerWord words a held answer: technical, plain with a name, plain without one, next and bare', async () => {
  const { heldAnswerWord } = await heldModule();
  assert.equal(typeof heldAnswerWord, 'function', 'run-stops.mjs exports heldAnswerWord');
  assert.equal(heldAnswerWord({ after: 17 }), 'Answered · continues after run 17', 'technical by default');
  assert.equal(heldAnswerWord({ after: 17, name: 'Retry logic', form: 'technical' }), 'Answered · continues after run 17');
  assert.equal(heldAnswerWord({ after: 17, name: 'Retry logic', form: 'plain' }), 'Answered · continues after Retry logic');
  for (const name of ['', '   ', undefined]) {
    assert.equal(heldAnswerWord({ after: 17, name, form: 'plain' }), 'Answered · continues after run 17', `plain with no name: ${JSON.stringify(name)}`);
  }
  for (const after of [undefined, null, '17', 1.5]) {
    assert.equal(heldAnswerWord({ after, next: true }), 'Answered · next', String(after));
    assert.equal(heldAnswerWord({ after, next: false }), 'Answered', String(after));
    assert.equal(heldAnswerWord({ after, name: 'Retry logic', form: 'plain' }), 'Answered', `no run, no name: ${after}`);
  }
  assert.equal(heldAnswerWord(), 'Answered');
});

test('s8 D2: runStopWord words a held answer in the reader\'s wording, naming the run from `names`', () => {
  const slice = { stop: { reason: 'objection', held: true, after: 9 } };
  const names = new Map([[9, 'Retry logic']]);
  assert.equal(runStopWord({ slice, names }), 'Answered · continues after run 9', 'technical by default');
  assert.equal(runStopWord({ slice, form: 'plain', names }), 'Answered · continues after Retry logic');
  assert.equal(runStopWord({ slice, form: 'plain' }), 'Answered · continues after run 9', 'no name known');
});

test('a never-started run keeps "after run {n}": a planned wait, a held resume and a run with no slice never read "Answered"', () => {
  const planned = { index: 3, state: 'planned', waitsFor: [2], buildsOn: [2] };
  const resume = { index: 4, state: 'paused', heldResume: { after: 3 } };
  const words = [
    runStatus({ slice: planned, form: 'plain', names: new Map([[2, 'Auth setup']]) }).word,
    runStatus({ slice: resume, form: 'plain', names: new Map([[3, 'Retry logic']]) }).word,
    runStatus({ slice: null }).word,
    runStopWord({ slice: { waitsFor: 2 }, form: 'plain', names: new Map([[2, 'Auth setup']]) }),
  ];
  assert.deepEqual(words, ['waits for run 2', 'after run 3', null, 'waits for run 2']);
  for (const w of words) assert.doesNotMatch(String(w), /answered/i);
  assert.deepEqual(runStatus({ slice: { index: 9, state: 'planned', nextTurn: true } }), { word: 'next', mark: 'ring' });
});

// ── Slice 12 (Step 4): a requirement stop built at ask time with { criteria: true } says criterion ───────────────────
test('slice 12: planStop and concernStop with criteria: "an agreed criterion" in the text, "the criterion" in both option subs', () => {
  const none = { ...REQ, requirements: [] };
  for (const [name, make] of [['planStop', (o) => planStop({ run: 5, concern: none, ...o })], ['concernStop', (o) => concernStop({ run: 5, concern: none, ...o })]]) {
    const on = make({ criteria: true });
    const off = make({});
    assert.equal(on.text, 'A reviewer wants an agreed criterion changed: Members only is too strict.', name);
    assert.deepEqual(on.options.map((o) => o.sub), ['The run goes on with the criterion as agreed', 'The run stops here so the criterion can change'], name);
    assert.equal(off.text, 'A reviewer wants an agreed requirement changed: Members only is too strict.', `${name}: off`);
    assert.deepEqual(off.options.map((o) => o.sub), ['The run goes on with the requirement as agreed', 'The run stops here so the requirement can change'], `${name}: off`);
    assert.deepEqual(make({ criteria: false }), off, `${name}: criteria false is today's stop`);
    // Only the words change: labels, shorts, payloads, pick and head are the same.
    assert.deepEqual(on.options.map((o) => [o.value, o.label, o.short, o.payload]), off.options.map((o) => [o.value, o.label, o.short, o.payload]), name);
    assert.deepEqual([on.reason, on.pick, on.head, on.findingsLine], [off.reason, off.pick, off.head, off.findingsLine], name);
  }
});

test('slice 12: with criteria a stop naming its ids keeps them; a proposed change keeps its agent-facing feedback', () => {
  const named = planStop({ run: 5, concern: REQ, criteria: true });
  assert.equal(named.text, 'A reviewer wants R-arch-2 changed: Members only is too strict.');
  assert.equal(named.options[0].sub, 'The run goes on with the criterion as agreed');
  const concern = { ...REQ, proposals: [{ id: 'R-arch-2', from: 'members only', text: 'reset emails retry once, within 20 seconds' }] };
  const on = planStop({ run: 5, concern, criteria: true });
  const off = planStop({ run: 5, concern });
  assert.deepEqual(on.options.map((o) => o.sub), ['The run goes on with the criterion as agreed', 'Re-plans from the new text below']);
  assert.deepEqual(on.options.map((o) => o.payload), off.options.map((o) => o.payload), 'the payload is what the agents read: unchanged');
  assert.equal(on.options[1].payload.feedback, '## Requirement changed\n\nR-arch-2 now reads: reset emails retry once, within 20 seconds\n');
});
