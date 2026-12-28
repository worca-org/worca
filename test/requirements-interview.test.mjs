import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { checkRows } from './helpers/rows.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { createFeature, getFeature, listTurns, updateFeature, setContext } from '../src/core/requirements/store.mjs';
import { startOrientation, submitAnswers, retry, settled, recoverInterrupted } from '../src/core/requirements/interview.mjs';
import { requirementsWindowedSpendUsd } from '../src/core/cost-budget.mjs';
import { applyRound } from '../src/core/requirements/round.mjs';
import { emptySpec } from '../src/core/requirements/spec.mjs';
import { removeCriterion } from '../src/core/requirements/edits.mjs';
import { _setRoleAuthForTests, _resetRoleAuthForTests } from '../src/core/config.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
beforeEach(() => {
  delete process.env.WORCA_MOCK; delete process.env.ORCH_MOCK;
  setContext('project', 'shop-1234abcd', { lookAtCode: true });
  _setRoleAuthForTests('signed-in', Date.now() + 3_600_000);
});
after(() => _resetRoleAuthForTests());

const ROUND1 = { spec: { goal: { text: 'Cancel before shipping', measure: 'fewer calls' } },
  criteria: [{ id: null, text: 'A customer can cancel an unpaid order' }],
  questions: [{ id: 'who', question: 'Who may cancel?', options: ['Customers', 'Support'], recommended: 'Customers', why: 'w' }],
  done: false, note: 'One question.' };
const ROUND2 = { spec: { actors: ['Customer'] }, criteria: [{ id: 'R-po-1', text: 'A customer can cancel an unpaid order' }],
  assumptions: [{ id: null, text: 'Refunds are full' }], questions: [], done: true, note: 'Done.' };

function fakeRunner(replies) {
  const calls = [];
  const runClaudeImpl = async (opts) => {
    calls.push(opts);
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    const text = typeof reply === 'string' ? reply : JSON.stringify(reply);
    opts.onEvent?.({ type: 'result', raw: { type: 'result', total_cost_usd: 0.1, result: text }, costUsd: 0.1 });
    return { text };
  };
  return { calls, runClaudeImpl };
}
const repoDir = tmpDir('req-int-repo-');
function deps(runner, extra = {}) {
  const closed = [];
  return {
    closed,
    runClaudeImpl: runner.runClaudeImpl,
    listModels: async () => [{ id: 'claude-sonnet-5' }, { id: 'claude-opus-5-5[1m]' }, { id: 'claude-opus-5-5' }],
    listProjects: async () => [{ key: 'shop-1234abcd', name: 'shop', path: repoDir, exists: true }],
    workspaceTarget: async () => null,
    openLook: async () => ({ cwd: repoDir, close: async () => { closed.push('look'); } }),
    openWorkspaceLook: async () => null,
    onChange: () => {},
    interviewSlot: () => ({}),
    userSignIn: () => false,
    ...extra,
  };
}
const newFeature = () => createFeature({ scopeType: 'project', scopeKey: 'shop-1234abcd', title: 'Cancel order', description: 'Before it ships' });

test('an unreadable reply is retried once, then an error turn; the spec is unchanged; retry recovers', async () => {
  const f = newFeature();
  const r = fakeRunner([{ summary: '' }, 'not json', 'still not json', ROUND1]);
  const d = deps(r);
  await startOrientation(f.seq, {}, d);
  await settled(f.seq);
  let g = getFeature(f.seq);
  assert.equal(g.status, 'your_turn');
  assert.equal(g.rounds, 0);
  assert.equal(listTurns(f.seq).at(-1).kind, 'error');
  await retry(f.seq, {}, d);
  await settled(f.seq);
  g = getFeature(f.seq);
  assert.equal(g.rounds, 1);
  assert.equal(listTurns(f.seq).at(-1).kind, 'round');
});

const off = () => setContext('project', 'shop-1234abcd', { lookAtCode: false });
const spent = () => requirementsWindowedSpendUsd(0);
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} !== ${b}`);

test('a call that throws after it cost money still books it, with the earlier attempt', async () => {
  off();
  const f = newFeature();
  const before = spent();
  const r = fakeRunner(['not json', new Error('CLI died')]);
  const run = r.runClaudeImpl;
  r.runClaudeImpl = async (opts) => {
    if (r.calls.length === 1) opts.onEvent?.({ type: 'result', raw: { type: 'result' }, costUsd: 0.1 });
    return run(opts);
  };
  await startOrientation(f.seq, {}, deps(r));
  await settled(f.seq);
  const last = listTurns(f.seq).at(-1);
  assert.equal(last.kind, 'error');
  near(last.costUsd, 0.2);
  near(getFeature(f.seq).costUsd, 0.2);
  near(spent() - before, 0.2);
});

test('what the person wrote, decided or removed stays, whatever the model answers', async () => {
  const before = { ...emptySpec(), goal: { text: 'Cancel an order', measure: '' }, actors: ['Customer'], flow: ['Open order'], edited: { actors: true },
    criteria: [{ id: 'R-po-1', text: 'Cancel while unpaid' }, { id: 'R-po-2', text: 'Refund to the card', edited: true }],
    assumptions: [{ id: 'A-1', text: 'Refunds are full', status: 'confirmed' }, { id: 'A-2', text: 'Ships same day', status: 'open' }, { id: 'A-3', text: 'Support decides', status: 'rejected' }] };
  const seqs = { criteriaSeq: 3, assumptionSeq: 3, removedCriteria: ['Customers get an email'] };
  const [free, own] = before.criteria;
  const [confirmed, open, rejected] = before.assumptions;
  const added = { criteria: [...before.criteria, { id: 'R-po-4', text: 'Stock goes back' }], assumptions: [...before.assumptions, { id: 'A-4', text: 'One currency', status: 'open' }] };
  const rows = [
    ['it rewrites everything', { spec: { goal: { text: 'New goal', measure: 'fewer calls' }, actors: ['Bot'], flow: ['a', 'b'] },
      criteria: [free, own].map((c) => ({ id: c.id, text: `${c.text}!` })), assumptions: before.assumptions.map((a) => ({ id: a.id, text: `${a.text}!` })) },
    { goal: { text: 'New goal', measure: 'fewer calls' }, flow: ['a', 'b'], criteria: [{ ...free, text: 'Cancel while unpaid!' }, own], assumptions: [confirmed, { ...open, text: 'Ships same day!' }, rejected] }],
    ['it leaves everything out', { spec: {} }, {}],
    ['it sends new entries under ids that do not exist', { spec: {}, criteria: [{ id: 'R-po-9', text: 'Stock goes back' }], assumptions: [{ id: 'A-9', text: 'One currency' }] }, added],
    ['it sends each new entry twice', { spec: {}, criteria: ['Stock goes back', 'stock goes BACK'].map((text) => ({ id: null, text })), assumptions: ['One currency', 'ONE currency'].map((text) => ({ text })) }, added],
    ['it sends what is there or was removed as new, in capitals', { spec: {}, criteria: [free.text, own.text, 'Customers get an email'].map((x) => ({ id: null, text: x.toUpperCase() })),
      assumptions: before.assumptions.map((a) => ({ id: 'A-9', text: a.text.toUpperCase() })) }, {}],
    ['it sends wrong types', { spec: { goal: null, actors: 5, flow: 7 }, criteria: [null, 5, { id: own.id, text: null }], assumptions: 'none' }, {}],
  ];
  await checkRows(rows.map(([name, reply, changed]) => ({ name, run: () => assert.deepEqual(applyRound(before, reply, seqs).spec, { ...before, ...changed }) })));
  const kept = structuredClone(before);
  for (const reply of [null, 'text', {}, { spec: 'x' }, { spec: [] }]) assert.throws(() => applyRound(before, reply, seqs));
  assert.deepEqual(before, kept);
});

test('a round never brings back a criterion the product owner removed', async () => {
  off();
  const f = newFeature();
  const d = deps(fakeRunner([ROUND1]));
  await startOrientation(f.seq, {}, d);
  await settled(f.seq);
  removeCriterion(f.seq, 'R-po-1');
  const round = listTurns(f.seq).find((t) => t.kind === 'round');
  const r = fakeRunner([{ ...ROUND2, criteria: [{ id: null, text: 'a customer can cancel an unpaid order' }, { id: null, text: 'Support is told' }] }]);
  await submitAnswers(f.seq, { roundTurnId: round.id, useRecommended: true }, {}, deps(r));
  await settled(f.seq);
  assert.deepEqual(getFeature(f.seq).spec.criteria.map((c) => c.text), ['Support is told']);
});

test('recoverInterrupted: an interrupted look on a done feature rests at done, and retry re-runs the look, not a round', async () => {
  off();
  const f = newFeature();
  await startOrientation(f.seq, {}, deps(fakeRunner([ROUND2])));
  await settled(f.seq);
  assert.equal(getFeature(f.seq).status, 'done');
  updateFeature(f.seq, { status: 'looking' });
  assert.ok(recoverInterrupted() >= 1);
  assert.equal(getFeature(f.seq).status, 'done');
  const last = listTurns(f.seq).at(-1);
  assert.equal(last.payload.code, 'INTERRUPTED');
  assert.equal(last.payload.job, 'look');
  setContext('project', 'shop-1234abcd', { lookAtCode: true });
  const r = fakeRunner([{ summary: 'again', files: [] }]);
  await retry(f.seq, {}, deps(r));
  await settled(f.seq);
  assert.equal(r.calls.length, 1);
  assert.ok(r.calls[0].tools.length > 0, 'the look call, not a paid round');
  assert.equal(getFeature(f.seq).rounds, 1);
  assert.equal(getFeature(f.seq).status, 'done');
  assert.equal(getFeature(f.seq).orientation.summary, 'again');
});

