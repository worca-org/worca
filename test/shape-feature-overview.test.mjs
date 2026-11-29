// test/shape-feature-overview.test.mjs — what the feature page's Overview card reads from the server
// (src/core/shape/feature-overview.mjs and featureView's `overview` key): the Goal (the request's first sentence, never
// the Planner's split reason), the latest finished run's work branch, the branch the feature started from, Worca's stored reason for
// its Effort pick, and the span of the time tile (the feature's start, and its ship time once shipped). The key exists
// only with the flag on for a feature started with it.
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
import { createSliceFeature, featureView, recordShip, clearShip } from '../src/core/shape/features.mjs';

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
test('featureOverviewOf: the Goal is the request\'s first sentence; `why` never decides it', async () => {
  const { featureOverviewOf } = await load();
  assert.equal(featureOverviewOf({ why: '  People tag runs.  And more.  ', prompt: 'Another. Text.' }).goal, 'Another.');
  assert.equal(featureOverviewOf({ why: 'Five small runs: s1, s2.', prompt: null }).goal, '');
  assert.equal(featureOverviewOf({ prompt: 'Add run tags. Then export them.' }).goal, 'Add run tags.');
  for (const why of ['Five small runs: s1, s2.', '', undefined, 7]) {
    assert.equal(featureOverviewOf({ why, prompt: 'Add run tags. Then export them.' }).goal, 'Add run tags.', `why ${JSON.stringify(why)}`);
    for (const prompt of ['', '```\ncode\n```', null]) {
      assert.equal(featureOverviewOf({ why, prompt }).goal, '', `why ${JSON.stringify(why)}, no sentence in ${JSON.stringify(prompt)}`);
    }
  }
});

test('featureOverviewOf: the last finished branch, the start branch and the reason, or their empty forms', async () => {
  const { featureOverviewOf } = await load();
  const full = featureOverviewOf({ prompt: 'W.', finished: [{ index: 1, branch: 'feat/a' }, { index: 2, branch: 'feat/b' }, { index: 3, branch: null }],
    started: '  dev ', reason: 'it touches payments' });
  assert.deepEqual({ ...full }, { goal: 'W.', branch: 'feat/b', started: 'dev', reason: 'it touches payments', since: null, until: null });
  assert.ok(Object.isFrozen(full), 'frozen');
  const empty = { goal: '', branch: null, started: null, reason: '', since: null, until: null };
  assert.deepEqual({ ...featureOverviewOf({}) }, empty);
  assert.deepEqual({ ...featureOverviewOf({ why: 7, prompt: 7, finished: [], started: '  ', reason: null }) }, empty);
  assert.deepEqual({ ...featureOverviewOf({ finished: [{ index: 1, branch: '' }], started: null, reason: 7 }) }, empty);
});

test('featureOverviewOf: since and until are the given times, last in the key order, or null', async () => {
  const { featureOverviewOf } = await load();
  const spanned = featureOverviewOf({ createdAt: '2026-11-28T10:00:00.000Z', shippedAt: '2026-11-28T11:30:00.000Z' });
  assert.equal(spanned.since, '2026-11-28T10:00:00.000Z');
  assert.equal(spanned.until, '2026-11-28T11:30:00.000Z');
  assert.deepEqual(Object.keys(spanned), ['goal', 'branch', 'started', 'reason', 'since', 'until']);
  for (const none of [undefined, null, '', 7, {}]) {
    const o = featureOverviewOf({ createdAt: none, shippedAt: none });
    assert.deepEqual([o.since, o.until], [null, null], JSON.stringify(none));
  }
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
const featureRow = (id) => getDb().prepare('SELECT created_at, shipped_at, ship_mode FROM shape_features WHERE id = ?').get(id);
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
  assert.deepEqual({ ...view.overview }, { goal: 'Add run tags.', branch: `feat/${f.runs[1]}`, started: 'dev', reason: REASON,
    since: featureRow(f.id).created_at, until: null });
});

/** The Goal featureView sends for a marked feature seeded with this split reason and this request. */
const goalOf = (seed) => {
  const f = seeded(seed);
  return withSmallRuns(true, () => featureView(f.id)).overview.goal;
};

test('featureView: a split reason that names small runs and slice ids never reaches the Goal', () => {
  const goal = goalOf({ why: 'Five small runs: s1 stores tags, s2 shows them.', prompt: 'Add run tags. Then export them.' });
  assert.equal(goal, 'Add run tags.');
  assert.doesNotMatch(goal, /small runs|\bs\d\b/);
});

test('featureView: a request of the real dispatch shape shows its own first sentence', () => {
  const goal = goalOf({ why: 'Seventeen small runs: s1 renames Care, s2 adds the Effort line.',
    prompt: 'Build "Overview and stops" as a Shaper feature, planned in small runs.\n\nEverything is behind the flag.' });
  assert.equal(goal, 'Build "Overview and stops" as a Shaper feature, planned in small runs.');
  assert.doesNotMatch(goal, /\bs1\b/);
});

test('featureView: no sentence in the request gives no Goal', () => {
  assert.equal(goalOf({ prompt: '```\ncode\n```' }), '');
});

test('featureView: with no stored goal the origin run\'s request gives the Goal; with no finished run no branch; with no stored care no reason', () => {
  const f = seeded({ why: '', care: null });
  getDb().prepare("UPDATE pipelines SET status = 'running' WHERE id IN (?, ?)").run(f.runs[0], f.runs[1]);
  const view = withSmallRuns(true, () => featureView(f.id));
  assert.deepEqual({ ...view.overview }, { goal: 'Add run tags.', branch: null, started: 'dev', reason: '',
    since: featureRow(f.id).created_at, until: null });
});

test('featureView: since is the stored created_at; until is the ship time while a ship is recorded, and null again once it is cleared', () => {
  const f = seeded();
  const overview = () => withSmallRuns(true, () => featureView(f.id)).overview;
  const { created_at: created } = featureRow(f.id);
  assert.ok(Number.isFinite(Date.parse(created)), 'the fixture: a stored start time');
  assert.deepEqual([overview().since, overview().until], [created, null], 'before Ship');
  assert.equal(recordShip(f.id, { mode: 'stacked', now: Date.parse(created) + 3_600_000 }), true);
  const shipped = featureRow(f.id).shipped_at;
  assert.equal(shipped, new Date(Date.parse(created) + 3_600_000).toISOString(), 'the fixture');
  assert.deepEqual([overview().since, overview().until], [created, shipped], 'shipped');
  assert.equal(clearShip(f.id), true);
  assert.deepEqual([overview().since, overview().until], [created, null], 'the ship withdrawn');
  // Only a recorded ship ends the span: a left-over time with no ship mode does not.
  getDb().prepare('UPDATE shape_features SET shipped_at = ? WHERE id = ?').run(shipped, f.id);
  assert.equal(overview().until, null);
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
