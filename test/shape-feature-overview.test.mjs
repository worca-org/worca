// test/shape-feature-overview.test.mjs — what the feature page's Overview card reads from the server
// (src/core/shape/feature-overview.mjs and featureView's `overview` key): the Goal (the stored goal, else the request's
// first sentence), the latest finished run's work branch, the branch the feature started from, and Worca's stored
// reason for its Effort pick. The key exists only with the flag on for a feature started with it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';
import { getDb } from '../src/core/db.mjs';
import { projectKey } from '../src/core/store.mjs';
import { shaperSmallRunsOn } from '../src/core/shape/small-runs.mjs';
import { createSliceFeature, featureView } from '../src/core/shape/features.mjs';

// Loaded per test, so a missing module fails each helper test by name instead of the whole file at once.
const load = () => import('../src/core/shape/feature-overview.mjs');

useTempHome(after, 'worca-shape-feature-overview-');
const root = mkdtempSync(join(tmpdir(), 'worca-shape-feature-overview-proj-'));
after(() => rmSync(root, { recursive: true, force: true }));
before(() => { getDb(); });

// ── firstSentence ────────────────────────────────────────────────────────────────────────────────────────────────────
test('firstSentence: the first sentence, its stop kept, only where the stop ends a word', async () => {
  const { firstSentence } = await load();
  assert.equal(firstSentence('Add run tags. Then export them.'), 'Add run tags.');
  assert.equal(firstSentence('Can people tag runs? Yes.'), 'Can people tag runs?');
  assert.equal(firstSentence('Tag runs! Now.'), 'Tag runs!');
  assert.equal(firstSentence('Upgrade to v1.2 of the API. Then ship.'), 'Upgrade to v1.2 of the API.');
  assert.equal(firstSentence('Add run tags.'), 'Add run tags.');
  assert.equal(firstSentence('Add   run\ttags.  More.'), 'Add run tags.', 'whitespace collapsed');
});

test('firstSentence: heading, bullet, fence, no stop, cap', async () => {
  const { firstSentence } = await load();
  assert.equal(firstSentence('# Run tags\n\nPeople tag runs.'), 'Run tags');
  assert.equal(firstSentence('\n\n  - Add tags! Then more.'), 'Add tags!');
  assert.equal(firstSentence('* Add tags. Then more.'), 'Add tags.');
  assert.equal(firstSentence('> Quote the request. Then more.'), 'Quote the request.');
  assert.equal(firstSentence('---\ntitle: Tags\n---\n\nShip tags today. Later.'), 'Ship tags today.', 'front matter skipped');
  assert.equal(firstSentence('```js\nconst a = 1;\n```\nAdd tags. More.'), 'Add tags.', 'a code fence skipped');
  assert.equal(firstSentence('Add tags to runs\nAnd a second line.'), 'Add tags to runs', 'no stop: the whole line');
  assert.equal(firstSentence('a'.repeat(240)), 'a'.repeat(240), '240 characters fit');
  const long = firstSentence('a'.repeat(300));
  assert.ok(long.endsWith('…') && long.startsWith('a'.repeat(239)) && long.length <= 241, `${long.length} characters`);
});

test('firstSentence: a non-string or an empty input is \'\'', async () => {
  const { firstSentence } = await load();
  for (const x of [undefined, null, 7, {}, ['a.'], '', '   \n  ']) assert.equal(firstSentence(x), '', JSON.stringify(x));
});

// ── featureOverviewOf ────────────────────────────────────────────────────────────────────────────────────────────────
test('featureOverviewOf: the stored goal wins, else the request\'s first sentence, else nothing', async () => {
  const { featureOverviewOf } = await load();
  assert.equal(featureOverviewOf({ why: '  People tag runs.  And more.  ', prompt: 'Another. Text.' }).goal, 'People tag runs.  And more.');
  assert.equal(featureOverviewOf({ why: '   ', prompt: 'Add run tags. Then export them.' }).goal, 'Add run tags.');
  assert.equal(featureOverviewOf({ why: undefined, prompt: 'Add run tags.' }).goal, 'Add run tags.');
  assert.equal(featureOverviewOf({ why: '', prompt: null }).goal, '');
});

test('featureOverviewOf: the last finished branch, the start branch and the reason, or their empty forms', async () => {
  const { featureOverviewOf } = await load();
  const full = featureOverviewOf({ why: 'W', finished: [{ index: 1, branch: 'feat/a' }, { index: 2, branch: 'feat/b' }, { index: 3, branch: null }],
    started: '  dev ', reason: 'it touches payments' });
  assert.deepEqual({ ...full }, { goal: 'W', branch: 'feat/b', started: 'dev', reason: 'it touches payments' });
  assert.ok(Object.isFrozen(full), 'frozen');
  const empty = { goal: '', branch: null, started: null, reason: '' };
  assert.deepEqual({ ...featureOverviewOf({}) }, empty);
  assert.deepEqual({ ...featureOverviewOf({ why: 7, prompt: 7, finished: [], started: '  ', reason: null }) }, empty);
  assert.deepEqual({ ...featureOverviewOf({ finished: [{ index: 1, branch: '' }], started: null, reason: 7 }) }, empty);
});

// ── featureView ──────────────────────────────────────────────────────────────────────────────────────────────────────
const slice = (n) => ({ id: `s${n}`, title: `Slice ${n}`, goal: `Goal ${n}`, inScope: [`do ${n}`], outOfScope: [], acceptance: [`ok ${n}`],
  dependsOn: [], estimate: 'M' });
const outlineOf = (why) => ({ why, slices: [1, 2, 3, 4].map(slice) });
const REASON = 'Worca picks Thorough: it touches payments';
const START_CARE = { position: 'balanced', chosenBy: 'person', worcaPick: 'thorough', reason: REASON,
  facts: { touches: ['payments'], requirements: 3, subsystems: [], screens: false, size: 'small' }, at: '2026-11-21T10:00:00.000Z' };
let seq = 0;
const pipe = (status, extra = {}) => {
  const id = `ovw${String(++seq).padStart(6, '0')}`;
  seedPipelineRow({ id, projectKey: projectKey(root), status, title: id, branch: { source: 'dev', feature: `feat/${id}` }, ...extra });
  return id;
};
function withSmallRuns(on, fn) {
  const prev = process.env.WORCA_FLAGS;
  try {
    if (on) process.env.WORCA_FLAGS = 'shaperSmallRuns'; else delete process.env.WORCA_FLAGS;
    assert.equal(shaperSmallRunsOn(), on);
    return fn();
  } finally {
    if (prev === undefined) delete process.env.WORCA_FLAGS; else process.env.WORCA_FLAGS = prev;
  }
}
/** A 4-run feature, runs 1 and 2 done and run 3 started. `marked`: started with the flag (the origin run's shape_stats). */
function seeded({ marked = true, why = 'People tag runs and filter by tag.', prompt = 'Add run tags. Then export them.', care = START_CARE } = {}) {
  getDb().prepare("UPDATE scheduled_runs SET status = 'canceled' WHERE status = 'scheduled'").run();
  const origin = pipe('done', { prompt });
  getDb().prepare('UPDATE pipelines SET shape_stats = ? WHERE id = ?').run(JSON.stringify(marked ? { smallRuns: true, ...(care ? { care } : {}) } : {}), origin);
  const f = createSliceFeature({ pipelineId: origin, projectDir: root, title: 'Run tags', outline: outlineOf(why), perspectives: ['product'],
    workflowId: 'wf_shape', startedBy: 'ann', smallRuns: marked });
  const runs = [origin];
  for (const [index, status] of [[2, 'done'], [3, 'running']]) {
    const id = pipe(status);
    getDb().prepare('UPDATE shape_feature_slices SET pipeline_id = ? WHERE feature_id = ? AND idx = ?').run(id, f.id, index);
    runs.push(id);
  }
  return { id: f.id, runs };
}

test('featureView: a marked feature with the flag on carries overview: goal, latest finished branch, start branch, reason', () => {
  const f = seeded();
  const view = withSmallRuns(true, () => featureView(f.id));
  assert.deepEqual(view.slices.map((s) => s.state), ['done', 'done', 'starting', 'planned'], 'the fixture: runs 1 and 2 done');
  assert.deepEqual({ ...view.overview }, { goal: 'People tag runs and filter by tag.', branch: `feat/${f.runs[1]}`, started: 'dev', reason: REASON });
});

test('featureView: with no stored goal the origin run\'s request gives the Goal; with no finished run no branch; with no stored care no reason', () => {
  const f = seeded({ why: '', care: null });
  getDb().prepare("UPDATE pipelines SET status = 'running' WHERE id IN (?, ?)").run(f.runs[0], f.runs[1]);
  const view = withSmallRuns(true, () => featureView(f.id));
  assert.deepEqual({ ...view.overview }, { goal: 'Add run tags.', branch: null, started: 'dev', reason: '' });
});

/** featureView's keys at checkpoint ddd47b1f8 for this feature with the flag off. */
const FLAG_OFF_KEYS = ['approveEach', 'ask', 'care', 'done', 'halted', 'held', 'id', 'log', 'notes', 'open', 'originPipelineId', 'projectKey',
  'replacedBy', 'replan', 'requirementKinds', 'ship', 'slices', 'status', 'title', 'total'];

test('flag off: no overview key, and the key list is today\'s', () => {
  const f = seeded();
  const view = withSmallRuns(false, () => featureView(f.id));
  assert.equal('overview' in view, false);
  assert.deepEqual(Object.keys(view).sort(), FLAG_OFF_KEYS);
});

test('flag on, a feature started without it: no overview key', () => {
  const f = seeded({ marked: false });
  const view = withSmallRuns(true, () => featureView(f.id));
  assert.equal('overview' in view, false);
});
