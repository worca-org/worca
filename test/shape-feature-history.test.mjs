// test/shape-feature-history.test.mjs — the server side of the feature log's record (src/core/shape/feature-history.mjs):
// who answered, the chat's "Not now", and featureView's `history` key read from the database: which runs' audit rows it
// reads, its gate (flag on, a feature started with it), and that today's `log` stays byte-identical.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';
import { getDb } from '../src/core/db.mjs';
import { projectKey } from '../src/core/store.mjs';
import { createSliceFeature, featureView } from '../src/core/shape/features.mjs';
import * as LOG from '../src/shared/shape/feature-log.mjs';
import { settledLine } from '../src/shared/shape/run-stops.mjs';
import { reqChangeLogText } from '../src/shared/shape/req-change.mjs';
import { writeStepQuestions } from '../src/core/artifacts.mjs';
import { LOG_ROWS, CHANGE_RECORD, NOTE_VERIFY, metaTextOf } from './helpers/feature-log-rows.mjs';

// Loaded per test, so a missing module fails each test that needs it by name instead of the whole file at once.
const load = () => import('../src/core/shape/feature-history.mjs');

useTempHome(after, 'worca-shape-feature-history-');
const root = mkdtempSync(join(tmpdir(), 'worca-shape-feature-history-proj-'));
after(() => rmSync(root, { recursive: true, force: true }));
before(() => { getDb(); });

const slice = (n) => ({ id: `s${n}`, title: `Slice ${n}`, goal: `Goal ${n}`, inScope: [`do ${n}`], outOfScope: [], acceptance: [`ok ${n}`],
  dependsOn: [], estimate: 'M' });
let seq = 0;
const pipe = () => {
  const id = `hist${String(++seq).padStart(6, '0')}`;
  seedPipelineRow({ id, projectKey: projectKey(root), status: 'done', title: id });
  return id;
};
function withSmallRuns(on, fn) {
  const prev = process.env.WORCA_FLAGS;
  try {
    if (on) process.env.WORCA_FLAGS = 'shaperSmallRuns'; else delete process.env.WORCA_FLAGS;
    return fn();
  } finally {
    if (prev === undefined) delete process.env.WORCA_FLAGS; else process.env.WORCA_FLAGS = prev;
  }
}
/** A 2-run feature plus one Verifier round: its pipelines are the origin (run 1), run 2 and the round's own. */
function seeded({ marked = true } = {}) {
  const origin = pipe();
  getDb().prepare('UPDATE pipelines SET shape_stats = ? WHERE id = ?').run(JSON.stringify(marked ? { smallRuns: true } : {}), origin);
  const f = createSliceFeature({ pipelineId: origin, projectDir: root, title: 'Run tags', outline: { why: 'w', slices: [1, 2].map(slice) },
    perspectives: ['product'], workflowId: 'wf_shape', startedBy: 'ann', smallRuns: marked });
  const run2 = pipe();
  getDb().prepare('UPDATE shape_feature_slices SET pipeline_id = ? WHERE feature_id = ? AND idx = 2').run(run2, f.id);
  const verifier = pipe();
  const at = '2026-11-29T09:00:00.000Z';
  getDb().prepare(`INSERT INTO scheduled_runs (id, status, pipeline_id, request, run_at, created_at, updated_at, title)
    VALUES (?, 'fired', ?, ?, ?, ?, ?, 'Verifier')`).run(`ticket-${verifier}`, verifier,
    JSON.stringify({ workflowId: 'wf_shape_verify', shape: { verify: { featureId: f.id, round: 1 } } }), at, at, at);
  return { id: f.id, 1: origin, 2: run2, null: verifier };
}
const TS = (n) => `2026-11-29T10:${String(n).padStart(2, '0')}:00.000Z`;
/** One audit row; returns its id. */
const event = (pid, n, text, meta = null, actor = null) => Number(getDb()
  .prepare('INSERT INTO pipeline_events (pipeline_id, ts, text, actor, meta) VALUES (?, ?, ?, ?, ?)')
  .run(pid, TS(n), text, actor, meta).lastInsertRowid);
const metaOf = (fields) => JSON.stringify(LOG.logMeta(fields));
const eventsOf = (pid) => getDb().prepare('SELECT text, actor, meta FROM pipeline_events WHERE pipeline_id = ? ORDER BY id').all(pid).map((r) => ({ ...r }));
const addOutline = (id, patch) => {
  const outline = JSON.parse(getDb().prepare('SELECT outline FROM shape_features WHERE id = ?').get(id).outline);
  getDb().prepare('UPDATE shape_features SET outline = ? WHERE id = ?').run(JSON.stringify({ ...outline, ...patch }), id);
};

// ── logBy ────────────────────────────────────────────────────────────────────────────────────────────────────────────
test('logBy: Away mode, the person, or Worca', async () => {
  const { logBy } = await load();
  assert.equal(logBy('night-mode'), 'away');
  assert.equal(logBy('night-mode', { auto: true }), 'away');
  assert.equal(logBy('worca (network watch)'), 'worca');
  assert.equal(logBy('local'), 'you');
  assert.equal(logBy('ada@example.com', { auto: true }), 'you');
  assert.equal(logBy(null, { auto: true }), 'worca', '--yes');
  assert.equal(logBy(null), 'you', 'a CLI answer has no name');
});

// ── featureView history ──────────────────────────────────────────────────────────────────────────────────────────────
test('D7: featureView history holds each source kind\'s kind, by and at, from the origin, run 2 and a Verifier round', () => {
  const f = seeded();
  const ids = LOG_ROWS.map((r, i) => event(f[r.run], i + 1, r.text, metaTextOf(LOG.logMeta, r), r.actor));
  addOutline(f.id, { changes: [CHANGE_RECORD], verify: NOTE_VERIFY });
  const { history } = withSmallRuns(true, () => featureView(f.id));
  assert.ok(Array.isArray(history), 'the view carries history');
  LOG_ROWS.forEach((r, i) => {
    const e = history.find((x) => x.key === `e-${ids[i]}`);
    assert.ok(e, `${r.name}: an entry`);
    assert.deepEqual({ kind: e.kind, by: e.by, at: e.at, source: e.source, run: e.run, text: e.text },
      { kind: r.kind, by: r.by, at: TS(i + 1), source: r.source, run: r.run, text: r.text }, r.name);
  });
  const change = history.find((e) => e.source === 'change');
  assert.deepEqual([change.kind, change.by, change.at, change.text], ['decision', 'you', CHANGE_RECORD.at, reqChangeLogText(CHANGE_RECORD)]);
  const note = history.find((e) => e.source === 'note');
  assert.deepEqual([note.kind, note.by, note.at, note.text], ['decision', 'you', '2026-11-27T14:02:00.000Z', 'Note 1 → Follow-up · decided by you']);
  assert.equal(history.length, LOG_ROWS.length + 2);
});

test('D7: an accepted note joins history', () => {
  const f = seeded();
  const check = NOTE_VERIFY.checks[0];
  const acks = { 'note-1': { by: 'ann', at: '2026-11-27T15:00:00.000Z' } };
  addOutline(f.id, { verify: { checks: [{ ...check, noteAnswers: undefined, acks }] } });
  const { history } = withSmallRuns(true, () => featureView(f.id));
  assert.deepEqual(history.map((e) => [e.source, e.at, e.text]), [['note', '2026-11-27T15:00:00.000Z', 'Note 1 → Accepted · decided by you']]);
});

test('D7: history reads older rows without kind, by or at, and skips the lines today\'s log does not read', () => {
  const f = seeded();
  const a = event(f[1], 1, 'Plan approval **approve** by night-mode.', null, 'night-mode');
  event(f[1], 2, 'Paused.');
  const b = event(f[2], 3, 'Run 2: another cycle · decided by you', null, 'local');
  const { history } = withSmallRuns(true, () => featureView(f.id));
  assert.deepEqual(history.map((e) => ({ ...e })), [
    { key: `e-${a}`, run: 1, text: 'Plan approval **approve** by night-mode.', rounds: 0 },
    { key: `e-${b}`, run: 2, text: 'Run 2: another cycle · decided by you' },
  ]);
});

test('D7: a plan approved after a re-plan answered at a stop, or a settled one, reads rounds >= 1 on the view; a plain one 0', () => {
  const passed = (pid, n) => event(pid, n, 'Plan approval **approve** (the plan passed its checks).',
    metaOf({ kind: 'decision', by: 'worca', source: 'plan', facts: { decision: 'approve' } }));
  const f = seeded();
  event(f[1], 1, 'Run 1: re-plan · decided by you', metaOf({ kind: 'decision', by: 'you', source: 'stop', run: 1,
    facts: { option: 'revise', short: 're-plan', ask: 'plan', plan: 'revise' } }), 'local');
  const atStop = passed(f[1], 2);
  event(f[2], 3, settledLine('concern'), metaOf({ kind: 'decision', by: 'worca', source: 'settled', facts: { settled: 'concern' } }));
  const settled = passed(f[2], 4);
  const g = seeded();
  const plain = passed(g[2], 5);
  const roundsOf = (id, n) => withSmallRuns(true, () => featureView(id)).history.find((e) => e.key === `e-${n}`).rounds;
  assert.deepEqual([roundsOf(f.id, atStop), roundsOf(f.id, settled), roundsOf(g.id, plain)], [1, 1, 0]);
});

test('D7: history is only for a feature started with the flag, with the flag on', () => {
  const f = seeded();
  event(f[1], 1, 'Gate **another**.', metaOf({ kind: 'decision', by: 'you', source: 'gate', run: 1 }), 'local');
  assert.equal('history' in withSmallRuns(false, () => featureView(f.id)), false, 'flag off');
  const unmarked = seeded({ marked: false });
  event(unmarked[1], 2, 'Gate **another**.', null, 'local');
  assert.equal('history' in withSmallRuns(true, () => featureView(unmarked.id)), false, 'unmarked, flag on');
  assert.equal(withSmallRuns(true, () => featureView(f.id)).history.length, 1);
});

test('D7: featureView log is equal with meta on its rows, and byte-identical with the new lines before them', () => {
  const f = seeded();
  const log = () => withSmallRuns(true, () => featureView(f.id)).log;
  const plain = seeded();
  const rows = [[1, 'Run 1: another cycle · decided by you'], [2, 'Plan approval **approve**.']];
  for (const [n, text] of rows) event(plain[1], n, text);
  const today = JSON.stringify(withSmallRuns(true, () => featureView(plain.id)).log);
  assert.match(today, /another cycle · decided by you.*Plan approved/, 'the fixture: both rows are in today\'s log');
  event(f[1], 1, 'Run 1: stopped to ask', metaOf({ kind: 'event', by: 'worca', source: 'asked', run: 1, qid: 'gate-1' }));
  event(f[1], 2, 'Chat: Ship card · not now', metaOf({ kind: 'decision', by: 'you', source: 'not-now' }), 'local');
  const stop = event(f[1], 3, rows[0][1], metaOf({ kind: 'decision', by: 'you', source: 'stop', run: 1 }), 'local');
  event(f[1], 4, rows[1][1], metaOf({ kind: 'decision', by: 'you', source: 'plan', run: 1 }), 'local');
  assert.equal(JSON.stringify(log()), today, 'keys included');
  getDb().prepare('UPDATE pipeline_events SET meta = NULL WHERE id = ?').run(stop);
  assert.equal(JSON.stringify(log()), today, 'an older row reads the same');
  // The new lines are still entries of history.
  const { history } = withSmallRuns(true, () => featureView(f.id));
  assert.deepEqual(history.filter((e) => e.source === 'asked' || e.source === 'not-now').map((e) => e.text),
    ['Run 1: stopped to ask', 'Chat: Ship card · not now']);
});

test('D7: a row with unreadable meta never breaks the view', () => {
  const f = seeded();
  event(f[1], 1, 'Gate **another**.', '{');
  const view = withSmallRuns(true, () => featureView(f.id));
  assert.equal(view.log.length, 1);
  assert.deepEqual(view.history.map((e) => Object.keys(e).sort()), [['key', 'run', 'text']]);
});

// ── auditNotNow, auditStoppedToAsk ───────────────────────────────────────────────────────────────────────────────────
test('auditNotNow: one line on the origin run of a marked feature, recorded as the person\'s decision', async () => {
  const { auditNotNow } = await load();
  const f = seeded();
  assert.equal(auditNotNow(f.id, 'req-change', 'ada@example.com'), true);
  const rows = eventsOf(f[1]);
  assert.deepEqual(rows.map((r) => [r.text, r.actor]), [['Chat: Requirement change card · not now', 'ada@example.com']]);
  assert.deepEqual(JSON.parse(rows[0].meta), { v: 1, kind: 'decision', by: 'you', source: 'not-now', run: null, facts: { card: 'req-change' } });
  assert.deepEqual(eventsOf(f[2]), []);
});

test('auditNotNow: an unmarked feature, an unknown one or an unknown card writes nothing', async () => {
  const { auditNotNow } = await load();
  const unmarked = seeded({ marked: false });
  assert.equal(auditNotNow(unmarked.id, 'ship', 'local'), false);
  const f = seeded();
  assert.equal(auditNotNow('feat_000000000000', 'ship', 'local'), false);
  assert.equal(auditNotNow(f.id, 'other', 'local'), false);
  assert.deepEqual([...eventsOf(unmarked[1]), ...eventsOf(f[1])], []);
});

test('auditStoppedToAsk: once per question id on a run, and the same id on another run writes its own line', async () => {
  const { auditStoppedToAsk } = await load();
  const f = seeded();
  assert.equal(auditStoppedToAsk(f[1], { qid: 'gate-9', stop: { run: 1 } }), true);
  assert.equal(auditStoppedToAsk(f[1], { qid: 'gate-9', stop: { run: 1 } }), false);
  assert.equal(auditStoppedToAsk(f[2], { qid: 'gate-9', stop: { run: 2 } }), true);
  assert.deepEqual([eventsOf(f[1]).map((r) => r.text), eventsOf(f[2]).map((r) => r.text)], [['Run 1: stopped to ask'], ['Run 2: stopped to ask']]);
});

// ── Shaper slice 4: every try of a run counts: a restarted slice keeps the decisions of its earlier tries ─────────────
/** An earlier try of slice `index`: a fired ticket of `feature` with its own pipeline, made at `at`. */
function earlierTry(feature, index, at) {
  const id = pipe();
  getDb().prepare(`INSERT INTO scheduled_runs (id, status, pipeline_id, request, run_at, created_at, updated_at, title)
    VALUES (?, 'fired', ?, ?, ?, ?, ?, 'Earlier try')`).run(`ticket-${id}`, id,
    JSON.stringify({ workflowId: 'wf_shape_slice_req', shape: { slice: { feature, index, total: 2 } } }), at, at, at);
  return id;
}

test('every try: a restarted slice\'s earlier tries are in history under its run, oldest try first, before the current one', () => {
  const f = seeded();
  const other = seeded();
  const second = earlierTry(f.id, 2, '2026-11-28T11:00:00.000Z');
  const first = earlierTry(f.id, 2, '2026-11-28T09:00:00.000Z');
  const foreign = earlierTry(other.id, 2, '2026-11-28T10:00:00.000Z');
  // Written in the opposite order of the tries, so only the tries' order can put them right.
  const now = event(f[2], 4, 'Run 2: another cycle · decided by you', metaOf({ kind: 'decision', by: 'you', source: 'stop', run: 2 }), 'local');
  const later = event(second, 3, 'Run 2: accepted as is · decided by you', null, 'local');
  const kept = event(first, 1, 'Run 2: keep · decided by you', metaOf({ kind: 'decision', by: 'you', source: 'stop', run: 2, qid: 'plan-1',
    facts: { option: 'keep', short: 'keep', ask: 'concern', plan: 'approve', reason: 'requirement', ids: ['R-ux-4'] } }), 'local');
  event(foreign, 2, 'Run 2: keep · decided by you', null, 'local');
  const view = withSmallRuns(true, () => featureView(f.id));
  assert.deepEqual(view.history.map((e) => [e.key, e.run]), [[`e-${kept}`, 2], [`e-${later}`, 2], [`e-${now}`, 2]]);
});

test('every try: the current try is read once, also when its ticket names its pipeline', () => {
  const f = seeded();
  const ticket = getDb().prepare('SELECT ticket_id AS id FROM shape_feature_slices WHERE feature_id = ? AND idx = 2').get(f.id).id;
  assert.ok(ticket, 'the fixture: slice 2 has a ticket');
  getDb().prepare("UPDATE scheduled_runs SET status = 'fired', pipeline_id = ? WHERE id = ?").run(f[2], ticket);
  const old = earlierTry(f.id, 2, '2026-11-28T09:00:00.000Z');
  const a = event(old, 1, 'Gate **another**.', metaOf({ kind: 'decision', by: 'you', source: 'gate', run: 2 }), 'local');
  const b = event(f[2], 2, 'Gate **continue**.', metaOf({ kind: 'decision', by: 'you', source: 'gate', run: 2 }), 'local');
  const view = withSmallRuns(true, () => featureView(f.id));
  assert.deepEqual(view.history.map((e) => e.key), [`e-${a}`, `e-${b}`]);
});

// ── Shaper slice 5 (E2, R-arch-8): featureView's `logFacts`, the stored times the Log tab's run, round and check lines read ─
const EMPTY_FACTS = { runs: [], rounds: [], checks: [] };
const stamp = (id, startedAt, finishedAt = null) => getDb().prepare('UPDATE pipelines SET started_at = ?, finished_at = ?, updated_at = ? WHERE id = ?')
  .run(startedAt, finishedAt, '2026-11-29T23:59:00.000Z', id);
/** The slices as featureView hands them to the history reads: the index, the current pipeline and its rounds. */
const viewSlices = (f, rounds = []) => [{ index: 1, pipelineId: f[1], rounds: [] }, { index: 2, pipelineId: f[2], rounds }];
const facts = async (f, { slices = viewSlices(f), checks = [] } = {}) => {
  const M = await load();
  assert.equal(typeof M.featureLogFacts, 'function', 'featureLogFacts is exported');
  const row = getDb().prepare('SELECT * FROM shape_features WHERE id = ?').get(f.id);
  return M.featureLogFacts({ ...row, outline: { ...JSON.parse(row.outline), verify: { checks } } }, slices);
};

test('slice 5: featureLogFacts gives the origin as run 1 and each later slice\'s current pipeline, with the raw stored times', async () => {
  const f = seeded();
  stamp(f[1], '2026-11-28T08:00:00.000Z', '2026-11-28T09:00:00.000Z');
  stamp(f[2], '2026-11-29T08:00:00.000Z');
  const got = await facts(f);
  assert.deepEqual(got.runs, [
    { run: 1, startedAt: '2026-11-28T08:00:00.000Z', finishedAt: '2026-11-28T09:00:00.000Z' },
    { run: 2, startedAt: '2026-11-29T08:00:00.000Z', finishedAt: null },
  ]);
  assert.deepEqual([got.rounds, got.checks], [[], []]);
});

test('slice 5: a time that is not stored stays null, never updated_at; a slice without a stored pipeline row gives no run', async () => {
  const f = seeded();
  stamp(f[1], null, null);
  const slices = [{ index: 1, pipelineId: f[1], rounds: [] }, { index: 2, pipelineId: 'gone00000001', rounds: [] },
    { index: 3, pipelineId: null, rounds: [] }];
  assert.deepEqual((await facts(f, { slices })).runs, [{ run: 1, startedAt: null, finishedAt: null }]);
});

test('slice 5: rounds carry their run, round number, request and the round pipeline\'s started_at', async () => {
  const f = seeded();
  const first = pipe();
  const second = pipe();
  stamp(first, '2026-11-29T12:00:00.000Z');
  stamp(second, null);
  const rounds = [{ round: 2, pipelineId: first, status: 'done', request: 'tighten the copy' }, { round: 3, pipelineId: second, status: 'running', request: '' }];
  assert.deepEqual((await facts(f, { slices: viewSlices(f, rounds) })).rounds, [
    { run: 2, round: 2, request: 'tighten the copy', startedAt: '2026-11-29T12:00:00.000Z' },
    { run: 2, round: 3, request: '', startedAt: null },
  ]);
});

test('slice 5: checks with a result carry their counts, added runs and their Verifier run\'s finished_at; others give no check', async () => {
  const f = seeded();
  const done = pipe();
  stamp(done, '2026-11-29T13:00:00.000Z', '2026-11-29T13:30:00.000Z');
  const result = (held, gaps) => ({ held: Array.from({ length: held }, (_, i) => `R-po-${i}`), gaps: Array.from({ length: gaps }, (_, i) => ({ id: `R-ux-${i}`, why: 'x' })) });
  const got = await facts(f, { checks: [
    { round: 1, state: 'gaps', pipelineId: done, result: result(3, 1), gapRuns: [6] },
    { round: 2, state: 'accepted', pipelineId: null, result: result(3, 2), gapRuns: [] },
    { round: 3, state: 'clean', pipelineId: 'gone00000002', result: result(5, 0), gapRuns: [] },
    { round: 4, state: 'verifying', pipelineId: done, result: null, gapRuns: [] },
  ] });
  assert.deepEqual(got.checks, [
    { round: 1, state: 'gaps', held: 3, total: 4, gaps: 1, added: [6], at: '2026-11-29T13:30:00.000Z' },
    { round: 2, state: 'accepted', held: 3, total: 5, gaps: 2, added: [], at: null },
    { round: 3, state: 'clean', held: 5, total: 5, gaps: 0, added: [], at: null },
  ]);
});

test('R-arch-8: featureView carries logFacts only under the history gate, with the origin\'s raw times', () => {
  const f = seeded();
  stamp(f[1], '2026-11-28T08:00:00.000Z', '2026-11-28T09:00:00.000Z');
  assert.equal('logFacts' in withSmallRuns(false, () => featureView(f.id)), false, 'flag off');
  const unmarked = seeded({ marked: false });
  assert.equal('logFacts' in withSmallRuns(true, () => featureView(unmarked.id)), false, 'unmarked, flag on');
  const view = withSmallRuns(true, () => featureView(f.id));
  assert.ok(view.logFacts, 'a marked feature with the flag on');
  assert.deepEqual(view.logFacts.runs.find((r) => r.run === 1),
    { run: 1, startedAt: '2026-11-28T08:00:00.000Z', finishedAt: '2026-11-28T09:00:00.000Z' });
  assert.ok(view.logFacts.runs.some((r) => r.run === 2));
});

test('slice 5: a DB error gives three empty lists and never throws', async () => {
  const M = await load();
  assert.equal(typeof M.featureLogFacts, 'function', 'featureLogFacts is exported');
  const db = getDb();
  db.prepare = () => { throw new Error('database is broken'); };
  try {
    assert.deepEqual(M.featureLogFacts({ id: 'f', origin_pipeline_id: 'p1', outline: { verify: { checks: [] } } },
      [{ index: 1, pipelineId: 'p1', rounds: [] }]), EMPTY_FACTS);
  } finally { delete db.prepare; }
});

// ── Slice 18 (R-arch-3, D8): an older feature's Verifier and Clarify answers are in history ─────────────────────────
const QUESTIONS = [{ id: 'q1', question: 'Where is it stored?' }, { id: 'q2', question: 'Which format?' }];
const ANSWERS = [{ id: 'q1', choice: 'Redis' }, { id: 'q2', choice: 'JSON' }];
const AWAY_GAP = 'Verifier: Gap R-po-1 → fix · decided by Away mode';
const SUMMARY = 'Verifier: 1 fix run · 1 changed requirement · decided by you';
/** The clarify row of a run, as the clarifier saves it; `extra` joins the answers object (answeredBy, night). */
const clarify = (pid, extra = {}, { questions = QUESTIONS, answers = ANSWERS } = {}) => getDb()
  .prepare('INSERT INTO clarify (pipeline_id, questions, answers) VALUES (?, ?, ?)')
  .run(pid, JSON.stringify({ questions }), JSON.stringify({ answers, ...extra }));
const clarifyRowOf = (pid) => ({ ...getDb().prepare('SELECT questions, answers FROM clarify WHERE pipeline_id = ?').get(pid) });
/** An older feature: audit rows with no record, the Verifier's two answers on its round's own pipeline. */
function olderFeature(extra = {}) {
  const f = seeded();
  event(f[1], 1, 'Clarify: questions answered.');
  event(f[1], 2, 'Plan approval **approve** by ann.', null, 'ann');
  const gap = event(f.null, 3, AWAY_GAP, null, 'night-mode');
  const summary = event(f.null, 4, SUMMARY, null, 'local');
  clarify(f[1], extra);
  return { ...f, gap, summary };
}
const historyOf = (id) => withSmallRuns(true, () => featureView(id)).history;

test('slice 18: an older feature\'s history leads with its Clarify answers and holds both Verifier answers', () => {
  const f = olderFeature();
  const history = historyOf(f.id);
  assert.deepEqual({ ...history[0] }, { key: 'clarify', run: null, text: 'Clarify · 2 answers' });
  assert.deepEqual([f.gap, f.summary].map((n) => ({ ...history.find((e) => e.key === `e-${n}`) })),
    [{ key: `e-${f.gap}`, run: null, text: AWAY_GAP }, { key: `e-${f.summary}`, run: null, text: SUMMARY }]);
  assert.equal(history.length, 4, 'the clarify entry, the plan approval and the two answers; the audit "Clarify:" line is none');
  for (const e of history) for (const k of ['kind', 'by', 'at']) assert.equal(k in e, false, `${e.key}: no ${k}`);
});

test('slice 18: the stored Away marks of the clarify row reach history (answeredBy night-mode, or a night object)', () => {
  for (const extra of [{ answeredBy: 'night-mode' }, { night: { choice: 'Redis', strategy: 'rule' } }]) {
    const history = historyOf(olderFeature(extra).id);
    assert.equal(history.find((e) => e.key === 'clarify')?.text, 'Clarify · 2 answers · by Away mode', JSON.stringify(extra));
  }
});

test('slice 18 R-qa-10: a recorded clarify entry on the origin run is the only clarify entry', () => {
  const f = seeded();
  const id = event(f[1], 1, 'Clarify: questions answered by ann.',
    metaOf({ kind: 'decision', by: 'you', source: 'clarify', run: 1, facts: { answers: 2 } }), 'ann');
  clarify(f[1], { answeredBy: 'ann' });
  assert.deepEqual(historyOf(f.id).map((e) => e.key), [`e-${id}`]);
});

test('slice 18: a Clarify with no answers, or answered on a later run only, adds no entry', () => {
  const unanswered = seeded();
  clarify(unanswered[1], {}, { answers: [] });
  assert.deepEqual(historyOf(unanswered.id), []);
  const later = seeded();
  clarify(later[2]);
  assert.deepEqual(historyOf(later.id), [], 'only the origin run\'s row, as the old tab read it');
});

test('slice 18 R-qa-13: featureView leaves the saved audit rows and the clarify row byte-equal, and its log as before', () => {
  const f = olderFeature({ answeredBy: 'ann' });
  const saved = () => JSON.stringify([eventsOf(f[1]), eventsOf(f.null), clarifyRowOf(f[1])]);
  const before = saved();
  const view = withSmallRuns(true, () => featureView(f.id));
  assert.ok(view.history.some((e) => e.key === 'clarify'), 'history read the clarify row');
  assert.equal(saved(), before);
  assert.deepEqual(view.log.find((l) => l.key === 'clarify'), { key: 'clarify', run: null, text: 'Clarify · 2 answers',
    detail: ['Where is it stored? → Redis', 'Which format? → JSON'] });
});

test('slice 18: a feature started without the flag reads no Clarify answers into a history', () => {
  const f = seeded({ marked: false });
  clarify(f[1]);
  assert.equal('history' in withSmallRuns(true, () => featureView(f.id)), false, 'unmarked, flag on');
  const marked = olderFeature();
  assert.equal('history' in withSmallRuns(false, () => featureView(marked.id)), false, 'flag off');
});

// ── Slice 20 (R-po-3): a later run's agent question keeps the first Clarify, and carries its own saved answers ──────
const AGENT_LINE = 'Implementation: 2 answer(s) received by ann (round 1).';
const askMeta = (answers) => metaOf({ kind: 'decision', by: 'you', source: 'clarify', facts: { answers } });
const AGENT_ANSWERS = [{ id: 'q1', question: 'Which list?', choice: 'All of them' }, { id: 'q2', question: 'How often?', choice: '' }];
/** One answered question round of an agent, saved as the orchestrator saves it: the questions, then the answers. */
async function stepQuestions(pid, stepKey, answers = AGENT_ANSWERS) {
  const who = { agentKey: 'implementer', nodeId: 'n_ask' };
  await writeStepQuestions(pid, stepKey, 1, { ...who, questions: { questions: AGENT_ANSWERS.map(({ id, question }) => ({ id, question })) } });
  if (answers) await writeStepQuestions(pid, stepKey, 1, { ...who, answers: { answers, answeredBy: 'ann' } });
}
const stepRowsOf = (pid) => getDb().prepare('SELECT step_key, round, node_id, agent_key, questions, answers FROM step_questions WHERE pipeline_id = ? ORDER BY rowid')
  .all(pid).map((r) => ({ ...r }));

test('slice 20: an older feature\'s later-run agent question returns the clarify entry and the ask entry with its own lines; saved rows read back byte-equal', async () => {
  const f = seeded();
  event(f[1], 1, 'Clarify: questions answered.');
  clarify(f[1]);
  await stepQuestions(f[2], 'x:n_ask:1');
  const ask = event(f[2], 3, AGENT_LINE, askMeta(2), 'ann');
  const saved = () => JSON.stringify([eventsOf(f[1]), eventsOf(f[2]), clarifyRowOf(f[1]), stepRowsOf(f[2])]);
  assert.equal(stepRowsOf(f[2]).length, 1, 'the fixture: the step_questions row is saved');
  const before = saved();
  const history = historyOf(f.id);
  assert.deepEqual(history.map((e) => e.key), ['clarify', `e-${ask}`]);
  assert.deepEqual({ ...history[0] }, { key: 'clarify', run: null, text: 'Clarify · 2 answers' });
  assert.deepEqual({ ...history[1] }, { key: `e-${ask}`, run: 2, at: TS(3), kind: 'decision', by: 'you', source: 'clarify', text: AGENT_LINE,
    facts: { answers: 2 }, ask: true, asked: ['Which list? → All of them', 'How often? → —'] });
  assert.equal(saved(), before);
});

test('slice 20: a form row and an unanswered question round are not paired; the answered round beside them is', async () => {
  const f = seeded();
  const who = { agentKey: 'implementer', nodeId: 'n_form' };
  await writeStepQuestions(f[2], 'x:n_form:1', 1, { ...who, questions: { kind: 'form', form: 'pick-db', version: 1, title: 'Pick' } });
  await writeStepQuestions(f[2], 'x:n_form:1', 1, { ...who, answers: { kind: 'form', form: 'pick-db', version: 1, values: { db: 'redis' } } });
  const form = event(f[2], 1, 'Implementation: form "pick-db" answered by ann (round 1).', askMeta(1), 'ann');
  await stepQuestions(f[2], 'x:n_open:1', null);
  await stepQuestions(f[2], 'x:n_ask:1');
  const ask = event(f[2], 2, AGENT_LINE, askMeta(2), 'ann');
  assert.equal(stepRowsOf(f[2]).length, 3, 'the fixture: three saved rows');
  const history = historyOf(f.id);
  const entry = (id) => history.find((e) => e.key === `e-${id}`);
  assert.deepEqual(entry(ask).asked, ['Which list? → All of them', 'How often? → —']);
  assert.equal(entry(form).ask, true);
  assert.equal('asked' in entry(form), false, 'a form row gives no lines');
});
