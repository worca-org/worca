// Small runs C2 (Step 6): one word source for a marked run's card row and its Agents rows, read from the snapshot shape
// of snapshotFromState (ui/public/ask-run-card.mjs).
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runShortWord, runAgentRows, agentDetail, cardShortWord, memberShortWord } from '../src/shared/shape/run-agents.mjs';
// Slice 7: a namespace read, so a missing new export fails only its own test, not the whole file.
import * as RA from '../src/shared/shape/run-agents.mjs';
import { careRunPlan } from '../src/shared/shape/feature-record.mjs';
import { gateStop } from '../src/shared/shape/run-stops.mjs';
import { snapshotFromState } from '../ui/public/ask-run-card.mjs';
// Slice 10: the working states of a marked slice run, and the one boot of the app for its Agents tab and linking line.
import { WALK, runState, snapOf, reviewFix as reviewFixState } from './helpers/shape-working-states.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { applyFlags } from '../ui/public/flags.mjs';
import { applyLevel, levelAtLeast, minLevelFor } from '../ui/public/ui-level.mjs';
import { _resetAnswerer } from '../ui/public/answerer.mjs';

const app = useSharedApp({ before, beforeEach, after });

const agent = (id, key) => ({ id, kind: 'agent', key, x: 0, y: 0, label: key, color: '',
  ports: { inputs: [{ id: 'plan', type: 'md', loop: false }], outputs: [{ id: 'out', type: 'md', when: 'always' }], await: true } });
const NODES = [['n_clarify', 'clarify'], ['n_plan', 'planner'], ['n_refine', 'refiner'], ['n_impl', 'implementer'], ['n_review', 'reviewer'],
  ['n_roles', 'planReviewer'], ['n_tests', 'testWriter']];
const manifest = (careRun, { tests = true } = {}) => ({
  version: 2, template: { id: 'wf_shape_slice_req', name: 'Shaper' },
  graph: { nodes: [{ id: 'n_task', kind: 'task', x: 0, y: 0, label: 'Task', ports: { inputs: [], outputs: [] } },
    ...NODES.filter(([id]) => tests || id !== 'n_tests').map(([id, key]) => agent(id, key)),
    { id: 'n_end', kind: 'end', x: 0, y: 0, label: 'End', ports: { inputs: [{ id: 'result', type: 'any' }], outputs: [] } }], wires: [] },
  ...(careRun ? { careRun } : {}),
});
const row = (nodeId, status = 'done', n = 1) => ({ key: `x:${nodeId}:${n}`, executionId: `x:${nodeId}:${n}`, nodeId, ordinal: n, cycle: n, status,
  startedAt: `2026-11-21T10:00:0${n}Z`, activeMs: 10 });
const FLOW = ['n_clarify', 'n_plan', 'n_roles', 'n_refine', 'n_tests', 'n_impl', 'n_review'];
/** A live state: every flow node before `at` done, `at` active (its row in flight). */
function liveAt(at, careRun = careRunPlan('balanced', { runRoles: ['product', 'architect'] }), over = {}) {
  const before = FLOW.slice(0, FLOW.indexOf(at)).filter((id) => careRun.testWriter || id !== 'n_tests');
  return snapshotFromState({ id: 'p2', status: 'running', stepper: manifest(careRun, { tests: careRun.testWriter }),
    steps: [...before.map((id) => row(id)), row(at, 'start')], active: [{ nodeId: at, executionId: `x:${at}:1` }], ...over });
}

test('runShortWord: one word per agent node, with every row of the active node live with that word', () => {
  const WORD = { n_clarify: 'planning', n_plan: 'planning', n_roles: 'reviewing plan', n_refine: 'planning', n_tests: 'writing tests', n_impl: 'building', n_review: 'reviewing' };
  for (const [id, word] of Object.entries(WORD)) {
    const snap = liveAt(id);
    assert.equal(runShortWord(snap), word, id);
    const live = runAgentRows(snap).filter((r) => r.mark === 'live');
    assert.ok(live.length >= 1, `${id} drives a row`);
    for (const r of live) assert.equal(r.word, word, `${id}: ${r.name}`);
  }
});

test('runShortWord: a handoff (active: []) keeps the last finished agent node\'s word; planning before any', () => {
  const careRun = careRunPlan('balanced', { runRoles: ['product'] });
  const st = (steps) => snapshotFromState({ id: 'p2', status: 'running', stepper: manifest(careRun), steps, active: [] });
  assert.equal(runShortWord(st([])), 'planning');
  assert.equal(runShortWord(st([row('n_clarify'), row('n_plan'), row('n_roles'), row('n_refine'), row('n_tests')])), 'writing tests');
  assert.equal(runShortWord(st([row('n_clarify'), row('n_plan'), row('n_roles'), row('n_refine'), row('n_tests'), row('n_impl'), row('n_review')])), 'reviewing');
  assert.equal(runAgentRows(st([row('n_clarify'), row('n_plan')])).filter((r) => r.mark === 'live').length, 0);
});

test('runShortWord: null without careRun, and for paused, ask, error and stopped; done reads done', () => {
  assert.equal(runShortWord(snapshotFromState({ id: 'p', status: 'running', stepper: manifest(null), steps: [row('n_plan', 'start')], active: [{ nodeId: 'n_plan' }] })), null);
  assert.equal(runShortWord(null), null);
  for (const status of ['paused', 'error', 'stopped']) assert.equal(runShortWord(liveAt('n_impl', undefined, { status })), null, status);
  assert.equal(runShortWord({ ...liveAt('n_impl'), pendingQuestion: { id: 'q', kind: 'plan' } }), null, 'ask');
  assert.equal(runShortWord(liveAt('n_review', undefined, { status: 'done', active: [] })), 'done');
});

test('held: the last active node\'s rows read paused with the paused mark; finished rows check, later rows wait', () => {
  const careRun = careRunPlan('balanced', { runRoles: ['product', 'architect'] });
  const snap = snapshotFromState({ id: 'p2', status: 'paused', stepper: manifest(careRun),
    steps: ['n_clarify', 'n_plan', 'n_roles', 'n_refine'].map((id) => row(id)).concat(row('n_tests', 'paused')), active: [] });
  const rows = runAgentRows(snap);
  const by = Object.fromEntries(rows.map((r) => [r.name, r]));
  assert.deepEqual([by['Test writer'].mark, by['Test writer'].word], ['paused', 'paused']);
  assert.deepEqual([by.Planner.mark, by.Planner.word], ['check', 'done']);
  assert.deepEqual([by['Plan review · Architect'].mark, by['Plan review · Architect'].word], ['check', 'done']);
  assert.deepEqual([by.Implementer.mark, by.Implementer.word], ['wait', 'waits']);
  // Only a paused run reads paused; an asking, failed or stopped run keeps the wait mark on those rows (C3 words them).
  const asking = runAgentRows({ ...liveAt('n_impl'), pendingQuestion: { id: 'q' } });
  assert.deepEqual(['mark', 'word'].map((k) => asking.find((r) => r.name === 'Implementer')[k]), ['wait', 'waits']);
  for (const status of ['error', 'stopped']) {
    const rows2 = runAgentRows(liveAt('n_impl', undefined, { status }));
    assert.equal(rows2.find((r) => r.name === 'Implementer').mark, 'wait', status);
  }
});

test('rows: Lean names "Tests · the Implementer" (it follows n_impl); Thorough lists the Challenger; order and code reviewers', () => {
  const lean = runAgentRows(liveAt('n_impl', careRunPlan('lean', { runRoles: ['product', 'security'] })));
  assert.deepEqual(lean.map((r) => r.name), ['Planner', 'Plan review · Product', 'Plan review · Security', 'Tests · the Implementer', 'Implementer',
    'Code review · Correctness', 'Code review · Security', 'Code review · Project fit', 'Code review · Requirements']);
  assert.equal(lean.find((r) => r.name === 'Tests · the Implementer').mark, 'live');
  assert.equal(lean.find((r) => r.name === 'Tests · the Implementer').word, 'building');
  const thorough = runAgentRows(liveAt('n_tests', careRunPlan('thorough', { runRoles: ['product', 'ux'] })));
  assert.deepEqual(thorough.slice(0, 6).map((r) => r.name), ['Planner', 'Plan review · Product', 'Plan review · UX', 'Plan review · Challenger', 'Test writer', 'Implementer']);
  assert.equal(new Set(thorough.map((r) => r.key)).size, thorough.length, 'keys are unique');
  assert.deepEqual(runAgentRows(liveAt('n_plan', undefined, { stepper: manifest(null) })), [], 'no careRun, no rows');
});

test('the shared module imports nothing from src/core and nothing from ui', () => {
  const src = readFileSync(new URL('../src/shared/shape/run-agents.mjs', import.meta.url), 'utf8');
  const froms = [...src.matchAll(/^import .* from '(.*)';$/gm)].map((m) => m[1]);
  assert.ok(froms.length > 0);
  for (const f of froms) assert.ok(!/core\/|ui\//.test(f), f);
});

// Small runs C3 (D12): the reviewer a stop names reads `objects` with the paused mark and no count; the rest keep C2.
test('C3: runAgentRows words the stopped reviewer objects (mark paused, no count); runShortWord reads waiting for you', () => {
  const base = liveAt('n_review');
  const snap = { ...base, pendingQuestion: { id: 'gate-w9-3', kind: 'gate', stop: { reason: 'objection', run: 2, node: 'n_review', head: 'Run 2 · Security objects' } } };
  const rows = runAgentRows(snap);
  const obj = rows.filter((r) => r.word === 'objects');
  assert.deepEqual(obj.map((r) => [r.name, r.mark]), [['Code review · Security', 'paused']]);
  assert.ok(rows.every((r) => !/\d/.test(r.word)), 'no count in any row word');
  assert.equal(runShortWord(snap), 'waiting for you');
  const any = runAgentRows({ ...snap, pendingQuestion: { ...snap.pendingQuestion, stop: { ...snap.pendingQuestion.stop, head: 'Run 2 · Code review objects' } } });
  assert.ok(any.filter((r) => r.word === 'objects').length >= 2, 'no role named: every code reviewer of the node objects');
  assert.equal(runAgentRows(base).some((r) => r.word === 'objects'), false);
});

// ── Shaper small runs D2 (D13): a done row's detail, from stored records only ──
test('D2 agentDetail: plan vN (· after the plan review from v2), T of T tests pass on the Implementer only, else null', () => {
  const done = (key) => ({ key, name: key, word: 'done', mark: 'check' });
  const stored = { planVersion: 2, planReviewed: true, tests: { passed: 12, total: 12 } };
  assert.equal(agentDetail(done('planner'), stored), 'plan v2 · after the plan review');
  assert.equal(agentDetail(done('planner'), { planVersion: 1, planReviewed: true }), 'plan v1');
  assert.equal(agentDetail(done('planner'), { planVersion: 2, planReviewed: false }), 'plan v2');
  assert.equal(agentDetail({ key: 'planner', name: 'Planner', word: 'planning', mark: 'live' }, stored), null, 'a live row has no detail');
  assert.equal(agentDetail(done('planner'), { planVersion: null, planReviewed: true }), null);
  assert.equal(agentDetail(done('implementer'), stored), '12 of 12 tests pass');
  assert.equal(agentDetail(done('tests-implementer'), stored), null, 'the count shows once, on the Implementer');
  assert.equal(agentDetail(done('implementer'), { tests: { passed: 11, total: 12 } }), null);
  assert.equal(agentDetail(done('code-review-correctness'), stored), null);
  for (const key of ['planner', 'implementer', 'test-writer']) {
    assert.equal(agentDetail(done(key), null), null);
    assert.equal(agentDetail(done(key), undefined), null);
  }
});

test('memberShortWord is cardShortWord of a member with the snapshot and slice it carries', () => {
  const stop = { status: 'running', pendingQuestion: { stop: { reason: 'check' } } };
  for (const mb of [
    { model: { state: 'needs-you' }, run: {}, snap: stop },
    { model: { state: 'working' }, run: {}, snap: { status: 'running', stepper: { careRun: {} }, active: [{ nodeId: 'n_impl' }] } },
    { model: { state: 'working' }, run: {}, snap: stop, slice: { stop: { held: true, after: 9 } } },
    { model: { state: 'waiting' }, run: { ticket: {} }, slice: { waitsFor: 8 } },
    { model: { state: 'ready' }, run: {} }, { model: { state: 'needs-you' }, run: {} }]) {
    assert.equal(memberShortWord(mb), cardShortWord(mb, mb.snap || null, mb.slice || null));
  }
  assert.deepEqual([memberShortWord({ model: { state: 'needs-you' }, run: {}, snap: stop }), memberShortWord({ model: { state: 'working' }, run: {}, slice: { stop: { held: true, after: 9 } } }),
    memberShortWord({ model: { state: 'waiting' }, run: {}, slice: { waitsFor: 8 } }), memberShortWord({ model: { state: 'ready' }, run: {} })],
  ['waiting for you', 'Answered · continues after run 9', 'waits for run 8', 'done']);
});

// ── Shaper small runs slice 7 (G1-G4): `{ working: true }` says the stage, then what the run does; the default stays ──
const WORKING = { working: true };
const LEAN = () => careRunPlan('lean', { runRoles: ['product', 'security'] });
/** The review fix: code review is done with one open blocking finding and the Implementer runs again. */
function reviewFix(careRun = careRunPlan('balanced', { runRoles: ['product', 'architect'] }), over = {}) {
  const before = FLOW.filter((id) => careRun.testWriter || id !== 'n_tests');
  return snapshotFromState({ id: 'p2', status: 'running', stepper: manifest(careRun, { tests: careRun.testWriter }),
    steps: [...before.map((id) => row(id)), row('n_impl', 'start', 2)], active: [{ nodeId: 'n_impl', executionId: 'x:n_impl:2' }],
    progressFacts: { roleReview: { nodeId: 'n_review', round: 1 } },
    roleReviews: { rounds: [{ pass: 1, round: 1, node: 'n_review', target: 'diff', plan: 'p', roles: [
      { key: 'correctness', label: 'Correctness', skipped: false, checklist: [], findings: [{ id: 'correctness-1-1', severity: 'major', status: 'open' }] }] }] },
    ...over });
}
const liveRows = (snap, opts) => runAgentRows(snap, opts).filter((r) => r.mark === 'live');

test('s7 runShortWord with working: the stage, then what the step does', () => {
  const LINE = { n_clarify: 'Plan', n_plan: 'Plan · writing the plan', n_roles: 'Plan · reviewing the plan', n_refine: 'Plan · writing the plan',
    n_tests: 'Build · writing tests', n_impl: 'Build', n_review: 'Review' };
  for (const [id, line] of Object.entries(LINE)) assert.equal(runShortWord(liveAt(id), null, WORKING), line, id);
});

test('s7 the review fix step reads "Review · fixing 1 finding", never "building"', () => {
  for (const careRun of [careRunPlan('balanced', { runRoles: ['product', 'architect'] }), LEAN()]) {
    const snap = reviewFix(careRun);
    assert.equal(runShortWord(snap, null, WORKING), 'Review · fixing 1 finding', careRun.position);
    const live = liveRows(snap, WORKING);
    assert.ok(live.some((r) => r.name === 'Implementer'), 'the Implementer row is live');
    for (const r of live) assert.equal(r.word, 'fixing', r.name);
    assert.deepEqual(runAgentRows(snap, WORKING).filter((r) => r.word === 'building'), []);
  }
});

test('s7 Agents rows with working keep their per-role word: "building" in Build, "writing tests" for the Test writer', () => {
  assert.deepEqual(liveRows(liveAt('n_impl'), WORKING).map((r) => [r.name, r.word]), [['Implementer', 'building']]);
  assert.deepEqual(liveRows(liveAt('n_tests'), WORKING).map((r) => [r.name, r.word]), [['Test writer', 'writing tests']]);
  for (const id of ['n_plan', 'n_roles', 'n_review']) assert.deepEqual(runAgentRows(liveAt(id), WORKING), runAgentRows(liveAt(id)), id);
});

test('s7 without working (flag off, an unmarked run) the review fix reads today\'s words', () => {
  const snap = reviewFix();
  for (const opts of [undefined, {}, { working: false }]) {
    assert.equal(runShortWord(snap, null, opts), 'building');
    for (const r of liveRows(snap, opts)) assert.equal(r.word, 'building', r.name);
  }
});

test('s7 with working, done, every null path and a stop word are today\'s (G5); a held run is not described', () => {
  const done = liveAt('n_review', undefined, { status: 'done', active: [] });
  assert.equal(runShortWord(done, null, WORKING), 'done');
  assert.equal(runShortWord(null, null, WORKING), null);
  const noCare = snapshotFromState({ id: 'p', status: 'running', stepper: manifest(null), steps: [row('n_plan', 'start')], active: [{ nodeId: 'n_plan' }] });
  assert.equal(runShortWord(noCare, null, WORKING), null);
  for (const status of ['paused', 'error', 'stopped']) assert.equal(runShortWord(reviewFix(undefined, { status }), null, WORKING), null, status);
  const asking = { ...reviewFix(), pendingQuestion: { id: 'q', kind: 'plan' } };
  assert.equal(runShortWord(asking, null, WORKING), runShortWord(asking));
  assert.equal(runShortWord(reviewFix(), { stop: { held: true, after: 9 } }, WORKING), 'Answered · continues after run 9');
  const paused = reviewFix(undefined, { status: 'paused' });
  assert.deepEqual(runAgentRows(paused, WORKING), runAgentRows(paused), 'a held run\'s rows are unchanged');
});

test('s7 a handoff with working reads the stage alone; a run on an unknown node keeps today\'s word', () => {
  const careRun = careRunPlan('balanced', { runRoles: ['product'] });
  const st = (steps, active = []) => snapshotFromState({ id: 'p2', status: 'running', stepper: manifest(careRun), steps, active });
  assert.equal(runShortWord(st([row('n_clarify'), row('n_plan'), row('n_roles'), row('n_refine'), row('n_tests')]), null, WORKING), 'Build');
  assert.equal(runShortWord(st([row('n_clarify'), row('n_plan'), row('n_roles'), row('n_refine'), row('n_tests'), row('n_impl'), row('n_review')]), null, WORKING), 'Review');
  assert.equal(typeof RA.runWorking, 'function');
  const unknown = st([row('n_custom', 'start')], [{ nodeId: 'n_custom', executionId: 'x:n_custom:1' }]);
  assert.equal(RA.runWorking(unknown), null, 'no known stage');
  assert.equal(runShortWord(unknown, null, WORKING), runShortWord(unknown));
});

test('s7 cardShortWord and memberShortWord pass working through', () => {
  const mb = { model: { state: 'working' }, run: {}, snap: reviewFix() };
  assert.equal(cardShortWord(mb, mb.snap, null, WORKING), 'Review · fixing 1 finding');
  assert.equal(memberShortWord(mb, WORKING), 'Review · fixing 1 finding');
  assert.equal(memberShortWord(mb), 'building');
  assert.equal(cardShortWord(mb, mb.snap, null), 'building');
  const waiting = { model: { state: 'waiting' }, run: {}, slice: { waitsFor: 8 } };
  assert.equal(memberShortWord(waiting, WORKING), memberShortWord(waiting), 'a not-working word is unchanged');
});

// ── Shaper small runs slice 10 (R-ux-2, I1-I6): the one "who is working now" line (runAgentsNow, D7-D10) ─────────────
const CODE_FOUR = 'Correctness reviewer and 3 more';
/** Who each working step of WALK names (D9): a fix step the reviewers whose findings are fixed, else the live rows. */
const WHO = Object.freeze({
  'clarify': 'Planner', 'plan': 'Planner',
  'plan review, round 1': 'Product plan reviewer and 1 more', 'plan review, round 2': 'Product plan reviewer and 1 more',
  'refine with open findings': 'UX plan reviewer and 1 more', 'refine without open findings': 'Planner',
  'tests': 'Test writer', 'build': 'Implementer',
  'code review': CODE_FOUR, 'checklist': CODE_FOUR, 'web UI test': CODE_FOUR, 'two parallel nodes': CODE_FOUR,
  'review fix': 'Correctness reviewer', 'resumed fix': 'Implementer',
});
const anyLive = (snap) => runAgentRows(snap, WORKING).some((r) => r.mark === 'live');

test('R-qa-8 runAgentsNow on the review fix: "Review · fixing 1 finding · Correctness reviewer", with its stage and detail', () => {
  const now = RA.runAgentsNow(snapOf(reviewFixState()));
  assert.equal(now.line, 'Review · fixing 1 finding · Correctness reviewer');
  assert.equal(now.who, 'Correctness reviewer', 'the reviewer whose finding is fixed, not the Implementer (D9)');
  assert.equal(now.stageLabel, 'Review');
  assert.equal(now.detail, 'fixing 1 finding');
});

test('R-qa-10 runAgentsNow tooltip: plain names the run by title with no id, technical by number, neither is the line', () => {
  const snap = snapOf(reviewFixState());
  const line = 'Review · fixing 1 finding · Correctness reviewer';
  const plain = RA.runAgentsNow(snap, { form: 'plain', index: 9, title: 'Retry logic' });
  assert.equal(plain.tip, `Retry logic · ${line}`);
  assert.doesNotMatch(plain.tip, /R-[a-z]*-?\d|Run 9/);
  assert.equal(plain.line, line, 'the visible line repeats neither the number nor the title');
  const technical = RA.runAgentsNow(snap, { form: 'technical', index: 9, title: 'Retry logic' });
  assert.equal(technical.tip, `Run 9 · ${line}`);
  assert.equal(technical.line, line);
  for (const opts of [undefined, {}, { form: 'plain' }]) assert.equal(RA.runAgentsNow(snap, opts).tip, line, 'before the /slice answer');
});

test('D9 runAgentsNow: every working step with a live role reads the run\'s working line, then who works', () => {
  const seen = [];
  for (const { name, state, line } of WALK) {
    const snap = snapOf(state);
    if (!anyLive(snap)) continue;
    seen.push(name);
    const now = RA.runAgentsNow(snap);
    assert.ok(now, name);
    assert.equal(now.who, WHO[name], name);
    assert.equal(now.line, `${line} · ${WHO[name]}`, name);
    // Slice 7's guard: the stage and detail are the ones the stage bar's word and runWorking say.
    const work = RA.runWorking(snap);
    assert.deepEqual([now.stageLabel, now.detail], [work.stageLabel, work.detail], name);
    assert.ok(now.line.startsWith(`${work.line} · `), name);
  }
  assert.deepEqual(seen, Object.keys(WHO).sort((a, b) => WALK.findIndex((e) => e.name === a) - WALK.findIndex((e) => e.name === b)),
    'every step with a live role was checked');
});

test('R-qa-13 several live or fixing roles read "{first} and {n} more"; duplicates are one; a plan reviewer says so', () => {
  const finding = (id) => ({ id, severity: 'major', status: 'open' });
  const role = (key, label, findings = []) => ({ key, label, skipped: false, checklist: [], findings });
  const codeFix = (roles) => ({ ...reviewFixState(), roleReviews: { rounds: [{ pass: 1, round: 1, node: 'n_review', target: 'diff', plan: 'p', roles }] } });
  assert.equal(RA.runAgentsNow(snapOf(codeFix([role('correctness', 'Correctness', [finding('c-1')]), role('security', 'Security', [finding('s-1')])]))).line,
    'Review · fixing 2 findings · Correctness reviewer and 1 more');
  assert.equal(RA.runAgentsNow(snapOf(codeFix([role('correctness', 'Correctness', [finding('c-1'), finding('c-2')])]))).who,
    'Correctness reviewer', 'two findings of one role name it once');
  // A plan review with UX and Architect as its reviewers.
  const base = runState({ done: ['n_clarify', 'n_plan'], active: ['n_roles'], facts: { roleReview: { nodeId: 'n_roles', round: 1 } } });
  const uxArchitect = { ...base, stepper: { ...base.stepper, careRun: { ...base.stepper.careRun, planReviewers: ['ux', 'architect'] } } };
  assert.equal(RA.runAgentsNow(snapOf(uxArchitect)).line, 'Plan · reviewing the plan · UX plan reviewer and 1 more');
  // Without a test writer the live rows are "Tests · the Implementer" and "Implementer": one name.
  const build = runState({ done: ['n_clarify', 'n_plan', 'n_roles', 'n_refine'], active: ['n_impl'] });
  const lean = { ...build, stepper: { ...build.stepper, careRun: LEAN(),
    graph: { ...build.stepper.graph, nodes: build.stepper.graph.nodes.filter((n) => n.id !== 'n_tests') } } };
  assert.deepEqual(liveRows(snapOf(lean), WORKING).map((r) => r.name), ['Tests · the Implementer', 'Implementer'], 'the fixture: two live rows');
  assert.equal(RA.runAgentsNow(snapOf(lean)).who, 'Implementer');
});

test('R-qa-9 runAgentsNow is null between agents, paused, asking, held, failed, stopped, done, unmarked and without a run', () => {
  const fix = () => reviewFixState();
  const asking = (pendingQuestion) => ({ ...snapOf(fix()), pendingQuestion });
  const stop = { reason: 'objection', run: 9, node: 'n_review', head: 'Run 9 · Security objects' };
  const noCare = (({ careRun, ...stepper }) => stepper)(fix().stepper);
  const done = runState({ done: ['n_clarify', 'n_plan', 'n_roles', 'n_refine', 'n_tests', 'n_impl', 'n_review', 'n_check'], status: 'done' });
  assert.ok(RA.runAgentsNow(snapOf(fix())), 'the working run these cases vary has a line');
  const handoffs = WALK.filter((e) => e.name.startsWith('handoff '));
  assert.equal(handoffs.length, 8, 'the handoff frames');
  const NONE = [
    ...handoffs.map((e) => [e.name, snapOf(e.state)]),
    ['paused on the fix step', snapOf({ ...fix(), status: 'paused' })],
    ['failed', snapOf({ ...fix(), status: 'error' })],
    ['stopped', snapOf({ ...fix(), status: 'stopped' })],
    ['an open stop', asking({ id: 'gate-w9-3', kind: 'gate', stop })],
    ['a held answer', asking({ id: 'gate-w9-3', kind: 'gate', stop: { ...stop, held: true, after: 7 } })],
    ['a clarify question', asking({ id: 'q1', kind: 'clarify', questions: [] })],
    ['done', snapOf(done)],
    ['a run without careRun', snapOf({ ...fix(), stepper: noCare })],
    ['null', null], ['undefined', undefined], ['an empty snapshot', {}],
    ['a malformed snapshot', { status: 'running', stepper: { careRun: {} }, active: [null, {}] }],
  ];
  for (const [name, snap] of NONE) assert.equal(RA.runAgentsNow(snap), null, name);
});

// ── Slice 10: the run page and the run panel of a flag-started run (ui/public/app.js) ───────────────────────────────
const LINE = 'Review · fixing 1 finding · Correctness reviewer';
const APP_SUBS = Object.freeze([
  { id: 'a1', label: 'Explore repo', nodeId: 'n_impl', cycle: 2, status: 'running', startedAt: '2026-11-21T10:02:00Z' },
  { id: 'a2', label: 'Read the tests', nodeId: 'n_tests', cycle: 1, status: 'finished', durationMs: 1000 },
]);
const reply = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });
const sliceAnswer = () => ({ featureId: 'feat_s10', title: 'Charts', index: 9, total: 10, sliceTitle: 'Retry logic', state: 'running', next: null, threadId: null,
  owns: [], startsFrom: { kind: 'run', run: 8, branch: 'f/8', text: 'the latest finished run (run 8)' }, stored: { planVersion: 1, planReviewed: false, tests: null } });

/**
 * Open a live slice run at `level` on its run page, or in the run panel (`panel`). `care: false` is a run of a feature
 * started without the flag (no `stepper.careRun`); `flag: false` turns the live flag off. `slice` answers /slice,
 * `lead` is the answerer's (a plain-register lead words plainly).
 */
async function openAgentsRun({ level = 'simple', flag = true, care = true, panel = false, runId = app.uid('r-s10-'), lead = null,
  slice = () => reply(sliceAnswer()), subAgents = APP_SUBS } = {}) {
  const pid = app.uid('p-s10-');
  _resetAnswerer();                         // the profile is cached per page load: this test's own read
  await app.fresh({ level, fetchHandler: (url) => (url.endsWith(`/api/shape/pipelines/${pid}/slice`) ? slice()
    : url === '/api/answerer' ? reply({ lead }) : null) });
  const doc = app.document;
  applyFlags({ shaperSmallRuns: flag }, doc);
  await app.settle(5);
  const base = reviewFixState();
  const { careRun, ...unmarked } = base.stepper;
  const stepper = care ? base.stepper : unmarked;
  app.dispatch({ type: 'hello', runs: [{ runId, pipelineId: pid, title: 'Retry logic', projectDir: '/tmp/p', status: 'running', kind: 'run', startedAt: base.startedAt }] });
  const send = async (over = {}) => {
    app.dispatch({ type: 'state', runId, ...base, stepper, subAgents, ...over, id: pid });
    await app.settle(6);
  };
  await send();
  app.go(panel ? `chat/new/run/${runId}` : `running/${runId}`);
  await app.settle(12);
  const screen = doc.querySelector(panel ? '[data-chat-panel] .crp-host > .rd' : '#run-detail');
  assert.ok(screen, 'the run screen');
  const tab = () => screen.querySelector('.rd-tab[data-sec="agents"]');
  const sec = (key = 'agents') => screen.querySelector(`.rd-sec[data-sec="${key}"]`);
  const lines = () => [...screen.querySelectorAll('.run-agents-now')];
  /** On screen at the page's level: neither `hidden` (itself or an ancestor) nor gated above the level. */
  const shown = (el) => !!el && !el.closest('[hidden]') && levelAtLeast(minLevelFor(el), doc);
  const click = async (el, init = {}) => {
    el.dispatchEvent(new app.window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init }));
    await app.settle(4);
  };
  return { doc, screen, runId, pid, send, base, stepper, tab, sec, lines, shown, click };
}

/** Reads whether the app claimed each click (then claims it, so jsdom follows no link). */
function clickClaims(t) {
  const seen = [];
  const read = (e) => { seen.push(e.defaultPrevented); e.preventDefault(); };
  app.window.addEventListener('click', read);
  t.after(() => app.window.removeEventListener('click', read));
  return seen;
}

test('R-ux-2 example: at Simple a flag-started run shows an Agents tab with role rows; a run started without the flag has no Agents tab at Simple', async () => {
  const p = await openAgentsRun({ level: 'simple' });
  assert.ok(p.shown(p.tab()), 'flag-started: the Agents tab shows at Simple');
  assert.equal(p.tab().dataset.minLevel, 'simple');
  await p.click(p.tab());
  assert.ok(p.tab().classList.contains('active'));
  assert.ok(p.shown(p.sec()), 'its section is on screen');
  const lists = p.sec().querySelectorAll('.run-agents');
  assert.equal(lists.length, 1, 'one list of role rows');
  assert.ok(p.shown(lists[0]), 'the role rows show at Simple');
  // Today's rows: same words (a flag-started run names its coverage role "Story criteria", slice 12), and a done row's
  // stored detail (the /slice answer's) in place of "done".
  const expected = runAgentRows(snapOf(p.base), { ...WORKING, criteria: true }).map((r) => [r.name, agentDetail(r, sliceAnswer().stored) || r.word]);
  assert.ok(expected.length >= 4, 'the fixture has role rows');
  assert.deepEqual([...lists[0].querySelectorAll('.plan-check-row')]
    .map((r) => [r.querySelector('.plan-check-label').textContent, r.querySelector('.plan-check-detail').textContent]), expected);
  assert.deepEqual(expected.find(([name]) => name === 'Implementer'), ['Implementer', 'fixing']);
  assert.equal(p.shown(p.sec().querySelector('.run-agents-sessions-title')), false, 'no "Sub-agents" title at Simple');
  assert.equal(p.shown(p.sec().querySelector('.rd-run-subagents')), false, 'no sessions at Simple');
  assert.equal(p.shown(p.tab().querySelector('.rd-tab-badge')), false, 'no count on the tab at Simple');
  // A run of a feature started without the flag (no careRun) keeps the Expert-only tab.
  const dev = await openAgentsRun({ level: 'simple', care: false });
  assert.equal(dev.shown(dev.tab()), false, 'unmarked: no Agents tab at Simple');
  assert.equal(dev.lines().length, 0, 'and no linking line');
  // The same marked run with the live flag off, too.
  const off = await openAgentsRun({ level: 'simple', flag: false });
  assert.equal(off.shown(off.tab()), false, 'flag off: no Agents tab at Simple');
  assert.equal(off.lines().length, 0);
});

test('R-ux-8 Advanced shows the tab without sessions or count; Expert shows the role rows, "Sub-agents", the sessions and the count', async () => {
  const advanced = await openAgentsRun({ level: 'advanced' });
  assert.ok(advanced.shown(advanced.tab()), 'Advanced: the tab');
  await advanced.click(advanced.tab());
  assert.ok(advanced.shown(advanced.sec().querySelector('.run-agents')));
  assert.equal(advanced.shown(advanced.sec().querySelector('.run-agents-sessions-title')), false);
  assert.equal(advanced.shown(advanced.sec().querySelector('.rd-run-subagents')), false);
  assert.equal(advanced.shown(advanced.tab().querySelector('.rd-tab-badge')), false, 'Advanced: no count');

  const p = await openAgentsRun({ level: 'expert' });
  assert.ok(p.shown(p.tab()), 'Expert: the tab');
  const badge = p.tab().querySelector('.rd-tab-badge');
  assert.ok(p.shown(badge), 'Expert: the count');
  assert.equal(badge.textContent, '2', 'today\'s sub-agent count (I6)');
  assert.equal(badge.dataset.minLevel, 'expert');
  await p.click(p.tab());
  const rows = p.sec().querySelector('.run-agents');
  const title = rows?.nextElementSibling;
  assert.equal(title?.textContent, 'Sub-agents', 'the short label under the rows');
  assert.ok(p.shown(title));
  const sessions = title.nextElementSibling;
  assert.ok(sessions?.classList.contains('rd-run-subagents'), 'then the sessions');
  assert.ok(p.shown(sessions));
  assert.ok(sessions.querySelector('.rd-ag-group'), 'dev\'s own sub-agent groups');
  assert.match(sessions.textContent, /Explore repo/);
});

test('I6 a count that arrives with a later frame is shown at Expert only', async () => {
  const p = await openAgentsRun({ level: 'simple', subAgents: [] });
  assert.ok(p.shown(p.tab()), 'the tab shows at Simple');
  assert.equal(p.tab().querySelector('.rd-tab-badge'), null, 'no sub-agents, no badge');
  await p.send({ subAgents: APP_SUBS });
  const badge = p.tab().querySelector('.rd-tab-badge');
  assert.equal(badge?.textContent, '2');
  assert.equal(badge.dataset.minLevel, 'expert', 'the fresh badge is tagged too');
  assert.equal(p.shown(badge), false);
  applyLevel('expert', p.doc);
  await app.settle(4);
  assert.ok(p.shown(p.tab().querySelector('.rd-tab-badge')));
});

test('R-qa-8 the run page\'s Overview shows one line instead of the Agents section, linking to the Agents tab', async () => {
  for (const level of ['simple', 'expert']) {
    const p = await openAgentsRun({ level, runId: 'r9' });
    assert.equal(p.lines().length, 1, `${level}: one line`);
    const line = p.lines()[0];
    assert.ok(p.sec('overview').contains(line), 'on the Overview');
    assert.ok(p.shown(line), `${level}: shown`);
    assert.ok(line.closest('.rd-run-agents'), 'in the Agents place');
    assert.equal(line.tagName, 'A');
    assert.equal(line.textContent, LINE);
    assert.ok(line.getAttribute('href').endsWith('#running/r9/details/agents'), line.getAttribute('href'));
    assert.equal(line.getAttribute('title'), `Run 9 · ${LINE}`);
    assert.equal(line.getAttribute('aria-label'), `Agents: Run 9 · ${LINE}`);
    assert.equal(line.querySelector('.run-work-stage')?.textContent, 'Review', 'painted as the split work line');
    assert.match(line.querySelector('.run-work-tail')?.textContent || '', /Correctness reviewer$/);
    assert.equal(p.sec('overview').querySelector('.run-agents'), null, `${level}: no role rows on the Overview`);
    assert.equal(p.sec('overview').querySelector('.rd-run-subagents'), null, `${level}: no sessions on the Overview`);
  }
});

test('R-ux-9 Enter on the line at Simple makes the Agents tab active and focuses its tab button; a modified click is left alone', async (t) => {
  const p = await openAgentsRun({ level: 'simple' });
  const line = p.lines()[0];
  assert.ok(line, 'the line');
  const claimed = clickClaims(t);
  for (const key of ['ctrlKey', 'metaKey', 'shiftKey']) await p.click(line, { [key]: true });
  assert.deepEqual(claimed, [false, false, false], 'a modified click is the browser\'s own');
  assert.ok(p.screen.querySelector('.rd-tab[data-sec="overview"]').classList.contains('active'));
  line.focus();
  await p.click(line);                                  // Enter on a link is a click
  assert.equal(claimed.at(-1), true, 'a plain click is handled on the page');
  assert.ok(p.tab().classList.contains('active'), 'the Agents tab is active');
  assert.ok(p.shown(p.sec()), 'its section is on screen');
  assert.equal(p.doc.activeElement, p.tab(), 'focus on its tab button');
});

test('R-qa-8 the run panel shows the same line, linking to the run page\'s Agents tab, and does not intercept it', async (t) => {
  const p = await openAgentsRun({ level: 'simple', panel: true });
  assert.equal(p.lines().length, 1);
  const line = p.lines()[0];
  assert.equal(line.textContent, LINE);
  assert.ok(line.getAttribute('href').endsWith(`#running/${p.runId}/details/agents`), line.getAttribute('href'));
  assert.equal(p.sec('overview').querySelector('.run-agents'), null);
  assert.ok(p.shown(p.tab()), 'the panel has the Agents tab at Simple');
  const claimed = clickClaims(t);
  await p.click(line);
  assert.deepEqual(claimed, [false], 'the panel leaves the click to the link');
});

test('R-qa-10 in plain wording the line\'s tooltip and name give the run by its title, with no id and no run number', async () => {
  const p = await openAgentsRun({ lead: 'product' });
  const line = p.lines()[0];
  assert.ok(line, 'the line');
  assert.equal(line.textContent, LINE);
  assert.equal(line.getAttribute('title'), `Retry logic · ${LINE}`);
  assert.equal(line.getAttribute('aria-label'), `Agents: Retry logic · ${LINE}`);
  assert.doesNotMatch(`${line.getAttribute('title')} ${line.getAttribute('aria-label')}`, /R-[a-z]+-\d+|Run 9/);
});

test('before the /slice answer the line is there with the line as its tooltip; the answer then names the run', async () => {
  let release;
  const late = new Promise((r) => { release = r; });
  const p = await openAgentsRun({ slice: () => late.then(() => reply(sliceAnswer())) });
  assert.equal(p.lines()[0]?.getAttribute('title'), LINE);
  assert.equal(p.lines()[0].getAttribute('aria-label'), `Agents: ${LINE}`);
  release();
  await app.settle(10);
  assert.equal(p.lines().length, 1);
  assert.equal(p.lines()[0].getAttribute('title'), `Run 9 · ${LINE}`);
});

test('R-ux-7 no line while no agent works: between agents, paused, an open stop, a clarify question, stopped, failed and done', async () => {
  /** A working run on its own, with its line on screen. */
  const working = async (label) => {
    const p = await openAgentsRun({ level: 'expert' });
    assert.equal(p.lines().length, 1, `${label}: a working run shows the line`);
    assert.equal(p.sec('overview').querySelector('.rd-run-agents').hidden, false, label);
    return p;
  };
  const idle = (p, label) => {
    assert.equal(p.doc.querySelectorAll('.run-agents-now').length, 0, `${label}: no line`);
    const host = p.sec('overview').querySelector('.rd-run-agents');
    if (host) assert.equal(host.hidden, true, `${label}: the host is hidden`);
  };
  // Between two agents the line goes, and comes back with the next one.
  const handoff = await working('between agents');
  await handoff.send({ active: [], steps: handoff.base.steps.map((s) => (s.status === 'start' ? { ...s, status: 'done' } : s)) });
  idle(handoff, 'between agents');
  await handoff.send();
  assert.equal(handoff.lines().length, 1, 'the next agent brings it back');
  for (const q of [
    { id: 'gate-w9-3', kind: 'gate', wireId: 'w9', nodeId: 'n_review', deliveryNo: 3, issues: [{ severity: 'major', title: 'Token leaks' }],
      stop: gateStop({ run: 9, issues: [{ severity: 'major', title: 'Token leaks' }], fixCycles: 3, nodeId: 'n_review' }) },
    { id: 'clarify-s10', kind: 'clarify', questions: [{ id: 'c1', question: 'Which store?', options: [] }] },
  ]) {
    const p = await working(`a ${q.kind} question`);
    app.dispatch({ type: 'question', runId: p.runId, ...q });
    await app.settle(6);
    idle(p, `an open ${q.kind} question`);
    app.dispatch({ type: 'question-resolved', runId: p.runId, id: q.id });
    await app.settle(6);
    assert.equal(p.lines().length, 1, `${q.kind}: answered, the line is back`);
  }
  for (const [label, over] of [['paused', { status: 'paused', active: [] }], ['stopped', { status: 'stopped', active: [] }],
    ['failed', { status: 'error', active: [] }], ['done', { status: 'done', active: [], endReached: true }]]) {
    const p = await working(label);
    await p.send(over);
    idle(p, label);
  }
});

test('R-arch-10 repainting frames keep one line (the same focused link), one list of rows, one "Sub-agents" title and one session body', async () => {
  const p = await openAgentsRun({ level: 'expert' });
  const line = p.lines()[0];
  assert.ok(line, 'the line');
  line.focus();
  await p.send();
  await p.send({ subAgents: [...APP_SUBS, { id: 'a3', label: 'Check types', nodeId: 'n_impl', cycle: 2, status: 'running' }] });
  assert.equal(p.lines().length, 1);
  assert.equal(p.lines()[0], line, 'repainted in place');
  assert.equal(p.doc.activeElement, line, 'and still focused');
  await p.click(p.tab());
  await p.send();
  await p.send();
  for (const sel of ['.run-agents', '.run-agents-sessions-title', '.rd-run-subagents']) {
    assert.equal(p.screen.querySelectorAll(sel).length, 1, sel);
    assert.ok(p.sec().querySelector(sel), `${sel} is in the Agents tab`);
  }
});

test('a level change while the Agents tab is open keeps the tab; only "Sub-agents", the sessions and the count hide', async () => {
  const p = await openAgentsRun({ level: 'expert' });
  await p.click(p.tab());
  assert.ok(p.shown(p.sec().querySelector('.run-agents-sessions-title')), 'Expert shows the label');
  for (const level of ['simple', 'advanced']) {
    applyLevel(level, p.doc);
    await app.settle(6);
    assert.ok(p.tab().classList.contains('active'), `${level}: still the Agents tab`);
    assert.ok(p.shown(p.sec().querySelector('.run-agents')), `${level}: the role rows stay`);
    for (const sel of ['.run-agents-sessions-title', '.rd-run-subagents']) {
      assert.ok(p.sec().querySelector(sel), `${level}: ${sel} stays in the tab`);
      assert.equal(p.shown(p.sec().querySelector(sel)), false, `${level}: ${sel} is not shown`);
    }
    assert.equal(p.shown(p.tab().querySelector('.rd-tab-badge')), false, `${level}: the count`);
  }
});

test('s12 runAgentRows {criteria}: the coverage reviewer reads "Code review · Story criteria"; keys, words, marks and default unchanged', () => {
  for (const at of ['n_impl', 'n_review']) {
    const snap = liveAt(at, careRunPlan('lean', { runRoles: ['product', 'security'] }));
    const on = runAgentRows(snap, { criteria: true });
    const off = runAgentRows(snap);
    assert.deepEqual(on.map((r) => r.name), ['Planner', 'Plan review · Product', 'Plan review · Security', 'Tests · the Implementer', 'Implementer',
      'Code review · Correctness', 'Code review · Security', 'Code review · Project fit', 'Code review · Story criteria'], at);
    assert.equal(on.at(-1).key, 'code-review-requirements', 'the key stays');
    assert.deepEqual(on.map(({ name, ...r }) => r), off.map(({ name, ...r }) => r), `${at}: only the name changes`);
    assert.equal(off.at(-1).name, 'Code review · Requirements');
    assert.equal(runAgentRows(snap, { criteria: false }).at(-1).name, 'Code review · Requirements');
  }
});
