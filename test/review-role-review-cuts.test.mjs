// test/review-role-review-cuts.test.mjs — plan 08 (08-1, C2): the three cuts in src/shared/review/role-review.mjs,
// which change no output, and the stubs at the old paths, which give the same objects as the new homes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roleSummaries, liveRoleRows, fixingFacts, REQUIREMENTS_ROLE_CHECKLIST } from '../src/shared/review/role-review.mjs';
import { describeWorkingRun } from '../src/shared/shape/working-run.mjs';
import { requirementRoundPlan } from '../src/shared/shape/requirements.mjs';
import { GraphOrchestrator } from '../src/core/orchestrator.mjs';

const open = (severity) => ({ id: `f-${severity}`, severity, status: 'open', title: 't' });
const role = (key, label, findings = []) => ({ key, label, findings, checklist: [] });

test('labels replaces criteria', () => {
  const roles = [role('correctness', 'Correctness'), role('requirements', 'Requirements', [open('major')])];
  const reviews = { rounds: [{ pass: 1, round: 1, roles }] };
  const stored = JSON.stringify(reviews);
  assert.deepEqual(roleSummaries(reviews, { labels: { requirements: 'Story criteria' } }).map((r) => [r.key, r.label, r.text]),
    [['correctness', 'Correctness', 'Correctness · no findings'], ['requirements', 'Story criteria', 'Story criteria · 1 open']]);
  assert.deepEqual(roleSummaries(reviews).map((r) => r.label), ['Correctness', 'Requirements']);
  assert.deepEqual(roleSummaries(reviews, { labels: {} }).map((r) => r.label), ['Correctness', 'Requirements']);
  assert.equal(JSON.stringify(reviews), stored, 'the stored labels are untouched');
  // Only the labels' own keys count: `constructor` is a valid role key.
  const ctor = { rounds: [{ pass: 1, round: 1, roles: [role('constructor', 'Builder')] }] };
  assert.equal(roleSummaries(ctor, { labels: {} })[0].label, 'Builder');
  assert.equal(roleSummaries(ctor, { labels: { constructor: 'Maker' } })[0].label, 'Maker');
  const landed = { status: 'running', progressFacts: { roleReview: { nodeId: 'n_checks', round: 1 } },
    roleReviews: { rounds: [{ pass: 1, round: 1, node: 'n_checks', target: 'diff', roles }] }, active: [], steps: [] };
  assert.deepEqual(liveRoleRows(landed, { stage: 'review', labels: { requirements: 'Story criteria' } }).rows.map((x) => x.label),
    ['Correctness', 'Story criteria']);
  assert.deepEqual(liveRoleRows(landed, { stage: 'review' }).rows.map((x) => x.label), ['Correctness', 'Requirements']);
});

test('the fix sentence is written in place', () => {
  const fixing = (roles) => ({ status: 'running', progressFacts: { roleReview: { nodeId: 'n_checks', round: 1 } },
    roleReviews: { rounds: [{ pass: 1, round: 1, node: 'n_checks', target: 'diff', roles }] },
    active: [{ nodeId: 'n_fix', executionId: 'n_fix:1' }], steps: [] });
  const cases = [
    [[role('security', 'Security', [open('major')]), role('ux', 'UX')], 'Fixing 1 finding from Security'],
    [[role('correctness', 'Correctness', [open('major')]), role('security', 'Security', [open('critical')])],
      'Fixing 2 findings from Correctness and Security'],
    [[role('correctness', 'Correctness', [open('major')]), role('security', 'Security', [open('critical')]),
      role('ux', 'UX', [open('major'), { ...open('minor'), id: 'f-x' }])], 'Fixing 3 findings from Correctness, Security and UX'],
  ];
  for (const [roles, sentence] of cases) {
    const run = fixing(roles);
    const fix = fixingFacts(run, { stage: 'review' });
    const today = describeWorkingRun({ stage: 'review', step: 'n_fix', detail: { fixing: fix.count, fixingBy: fix.by },
      held: false, verifierRound: null }).sentence;
    assert.equal(today, sentence);
    assert.deepEqual(liveRoleRows(run, { stage: 'review' }), { rows: [], refine: sentence });
    assert.equal(liveRoleRows(run, { stage: 'plan' }).refine, sentence, 'the plan stage writes the same sentence');
  }
});

test('the moved requirements provider has no roundPlan', () => {
  assert.equal(Object.hasOwn(REQUIREMENTS_ROLE_CHECKLIST, 'roundPlan'), false);
  assert.equal(typeof REQUIREMENTS_ROLE_CHECKLIST.brief, 'function');
  const picked = ['product', 'ux', 'qa'];
  const orch = (position, slice) => ({ _shapeRec: { smallRuns: true, care: { position } }, runShape: { lead: 'ux', ...(slice ? { slice } : {}) },
    _runPickedRoles: () => picked });
  const plan = (o, spec) => GraphOrchestrator.prototype._requirementRoundPlan.call(o, spec);
  for (const position of ['lean', 'balanced', 'thorough']) {
    assert.deepEqual(plan(orch(position), { checklist: 'requirements' }), requirementRoundPlan(position, { picked, lead: 'ux' }));
  }
  assert.deepEqual(plan(orch('lean'), { checklist: 'requirements' }), { rounds: 1, roles: ['ux', 'product'] });
  assert.equal(plan(orch('lean'), { checklist: 'perspectives' }), null);
  assert.equal(plan(orch('lean'), { checklist: 'coverage' }), null);
  assert.equal(plan(orch('lean'), null), null);
  assert.equal(plan(orch('lean', 2), { checklist: 'requirements' }), null, 'a slice run takes no round plan');
});

test('the stubs give the same objects', async () => {
  const pairs = [
    ['../src/shared/shape/perspectives.mjs', '../src/shared/review/perspectives.mjs', 'PERSPECTIVES'],
    ['../src/shared/shape/role-review.mjs', '../src/shared/review/role-review.mjs', 'PERSPECTIVE_ROLE_CHECKLIST'],
    ['../src/shared/shape/requirements.mjs', '../src/shared/review/role-review.mjs', 'REQUIREMENTS_ROLE_CHECKLIST'],
    ['../src/core/shape/rounds.mjs', '../src/core/run-rounds.mjs', 'roundsOf'],
    ['../src/core/shape/run.mjs', '../src/shared/ask-kinds.mjs', 'PLAN_ASK_KIND'],
    ['../src/core/shape/ship.mjs', '../src/shared/ship-modes.mjs', 'SHIP_MODES'],
    ['../src/shared/shape/run-facts.mjs', '../src/shared/plan-version.mjs', 'planVersionOf'],
    ['../src/shared/shape/checklist.mjs', '../src/shared/review/checklist.mjs', 'extractChecklist'],
    ['../src/shared/shape/review-checklist.mjs', '../src/shared/review/checklist.mjs', 'normalizeReviewChecklist'],
  ];
  for (const [from, to, name] of pairs) {
    const [a, b] = await Promise.all([import(from), import(to)]);
    assert.ok(b[name] !== undefined, `${to} exports ${name}`);
    assert.equal(a[name], b[name], `${name} is the same from ${from} and ${to}`);
  }
});
