// test/shape-landing.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { landingFor } from '../src/shared/shape/landing.mjs';

const RUN = { pipelineId: 'aaaa0002', title: 'Add a chart', label: 'Run 2', projectDir: '/p', finished: true,
  branch: { source: 'dev', feature: 'worca/charts-2' }, pr: { number: 41, url: 'https://x/pull/41', state: 'OPEN' }, rounds: 1 };
const S = (index, state, over = {}) => ({ index, state, pipelineId: `p${index}`, title: `Part ${index}`,
  branch: { source: index === 1 ? 'dev' : `worca/c-${index - 1}`, feature: `worca/c-${index}` }, pr: null, rounds: 1, ...over });
const FEAT = (slices, over = {}) => ({ id: 'feat-1', title: 'Charts', base: 'dev', slices, shipPr: null, ...over });

// The plain run's landings are in test/run-landing.test.mjs (plan 08, 08-3).

test('feature with runs to go → into the next run\'s plan', () => {
  const l = landingFor({ run: RUN, feature: FEAT([S(1, 'done'), S(2, 'running'), S(3, 'planned')]) });
  assert.equal(l.kind, 'next-plan');
  assert.equal(l.title, "Changes to Charts · into Run 3's plan");
  assert.equal(l.start, "Add to Run 3's plan");
  assert.deepEqual(l.target, { featureId: 'feat-1', index: 3 });
});

test('feature still running its last run → one more run after it', () => {
  const l = landingFor({ feature: FEAT([S(1, 'done'), S(2, 'running')]) });
  assert.equal(l.kind, 'extra-run');
  assert.equal(l.title, 'Changes to Charts · as Run 3 after Run 2');
  assert.equal(l.start, 'Add Run 3');
});

test('feature done, not shipped → a round on the last run\'s branch', () => {
  const pr = { number: 52, url: 'https://x/pull/52', state: 'OPEN' };
  const l = landingFor({ feature: FEAT([S(1, 'done'), S(2, 'done'), S(3, 'done', { pr })]) });
  assert.equal(l.kind, 'round');
  assert.equal(l.title, 'Changes to Run 3 · same branch, before Ship');
  assert.equal(l.target.sourceBranch, 'worca/c-3');
  assert.equal(l.target.roundOf, 'p3');
  assert.equal(l.target.pr.number, 52);
});

test('canceled runs are skipped: done + canceled rest → a round on the last done run', () => {
  const l = landingFor({ feature: FEAT([S(1, 'done'), S(2, 'done'), S(3, 'canceled')]) });
  assert.equal(l.kind, 'round');
  assert.equal(l.target.roundOf, 'p2');
});

test('a halted feature has no landing: resume or re-plan it first', () => {
  assert.equal(landingFor({ feature: FEAT([S(1, 'done'), S(2, 'stopped'), S(3, 'planned')]) }), null);
});

test('already merged → a follow-up run from dev, added to the same feature, own PR', () => {
  const merged = { number: 52, url: 'https://x/pull/52', state: 'MERGED' };
  const l = landingFor({ feature: FEAT([S(1, 'done'), S(2, 'done', { pr: merged })], { shipPr: merged }) });
  assert.equal(l.kind, 'follow-up');
  assert.equal(l.title, 'Follow-up to Charts · Run 3 from dev, own PR');
  assert.equal(l.start, 'Start Run 3');
  assert.deepEqual(l.target, { featureId: 'feat-1', sourceBranch: 'dev', index: 3 });
  assert.equal('roundOf' in l.target, false, 'a follow-up is a new member, not a round');
});

test('a feature whose last run\'s branch was dropped as unchanged: never a round on it, one more run after it', () => {
  const dropped = { source: 'worca/c-1', feature: 'worca/c-2', branchKept: false, branchDeleted: { reason: 'unchanged', at: 't' } };
  const l = landingFor({ feature: FEAT([S(1, 'done'), S(2, 'done', { branch: dropped })]) });
  assert.equal(l.kind, 'extra-run');
  assert.equal(l.title, 'Changes to Charts · as Run 3 after Run 2');
  assert.equal(l.start, 'Add Run 3');
  assert.deepEqual(l.target, { featureId: 'feat-1', index: 3 });
  assert.doesNotMatch(JSON.stringify(l), /worca\/c-2/, 'the dropped name is never a target');
  // A run that worked on its source branch keeps its rounds there.
  const onSource = { source: 'dev', feature: 'worca/c-2', sameAsSource: true, branchDeleted: { reason: 'unchanged', at: 't' } };
  const r = landingFor({ feature: FEAT([S(1, 'done'), S(2, 'done', { branch: onSource })]) });
  assert.equal(r.kind, 'round');
  assert.equal(r.target.sourceBranch, 'dev');
});
