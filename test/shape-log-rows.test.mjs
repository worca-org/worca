// test/shape-log-rows.test.mjs — Shaper slice 5 (E1-E5): the pure model of a marked feature's Log tab
// (src/shared/shape/log-rows.mjs): its top sentence and waiting sentence, one plain sentence per event, run, round,
// Verifier check and re-plan, never a decision, newest first, a time only where one is stored, and the cap of 20.
// The module is imported inside each test, so each behaviour fails on its own until it exists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildDecisionLog } from '../src/shared/shape/feature-log.mjs';
import { SKIP_LINES } from '../src/shared/shape/prototype.mjs';
import { decisionTabModel } from '../src/shared/shape/decision-rows.mjs';

const load = () => import('../src/shared/shape/log-rows.mjs');

const LEAD = 'What happened while this feature was built, the newest first. Nothing here needs you.';
const R_ID = /R-[a-z]+-\d+/;
const SLICES = [
  { index: 1, title: 'Store tags', state: 'done', pipelineId: 'p1' },
  { index: 2, title: 'Email service and queue', state: 'done', pipelineId: 'p2' },
  { index: 3, title: 'Cache the test runner', state: 'running', pipelineId: 'p3' },
];
const NO_FACTS = Object.freeze({ runs: [], rounds: [], checks: [] });
const view = ({ history = [], logFacts = NO_FACTS, slices = SLICES, ...over } = {}) => ({
  id: 'f1', title: 'Billing', status: 'active', total: slices.length, done: 0, slices, history, logFacts, log: [], ...over,
});
const T = (hm) => `2026-11-28T${hm}:00.000Z`;
const ctx = ({ titles = null, ...over } = {}) => ({
  plain: false,
  runTitleOf: (n) => (titles || Object.fromEntries(SLICES.map((s) => [s.index, s.title])))[n] || '',
  // The page's clock: an unreadable time would show as 99:99.
  timeOf: (at) => (Number.isNaN(Date.parse(at)) ? '99:99' : String(at).slice(11, 16)),
  waiting: { stops: [], question: null, ship: false },
  ...over,
});
const model = async (f, c = ctx()) => (await load()).logTabModel(f, c);
const textsOf = (m) => m.rows.map((r) => r.text);
const keysOf = (m) => m.rows.map((r) => r.key);
const rowOf = (m, key) => m.rows.find((r) => r.key === key);
/** The sentences of one entry set, keyed by key. */
const sentences = async (history, c = ctx()) => Object.fromEntries((await model(view({ history }), c)).rows.map((r) => [r.key, r.text]));

/** A recorded event entry of featureView's `history`. */
const ev = (key, source, text, over = {}) => ({ key, run: 3, at: T('10:00'), kind: 'event', by: 'worca', source, text, ...over });
const rec = (key, source, text, over = {}) => ({ key, run: 1, at: T('10:00'), kind: 'decision', by: 'you', source, text, ...over });
/** An older entry: no record, so no kind, who or time. */
const old = (key, text, over = {}) => ({ key, run: 3, text, ...over });
const MERGED = 'Base `dev` moved: merged into `worca/c-3` (3 commits).';
const CONFLICTS = (n) => `Base \`dev\` moved: conflicts in ${n} ${n === 1 ? 'file' : 'files'}.`;

// ── Words and shape ──────────────────────────────────────────────────────────────────────────────────────────────────
test('E1: the lead, the cap of 20 and the closed list of event sources', async () => {
  const L = await load();
  assert.equal(L.LOG_LEAD, LEAD);
  assert.equal(L.LOG_CAP, 20);
  assert.deepEqual([...L.LOG_EVENT_SOURCES].sort(), ['asked', 'base', 'prototype']);
  const m = await model(view());
  assert.equal(m.lead, LEAD);
  assert.equal(m.waiting, null, 'nothing waits: no second sentence');
  assert.deepEqual([m.rows, m.total, m.cap], [[], 0, 20]);
});

test('R-arch-6: no model without a feature; missing history, logFacts and slices read as empty', async () => {
  const L = await load();
  for (const f of [null, undefined, 'f1', 7]) assert.equal(L.logTabModel(f, ctx()), null, String(f));
  assert.deepEqual(L.logTabModel({ id: 'f1' }, ctx()).rows, []);
  assert.deepEqual(L.logTabModel({ id: 'f1' }).rows, [], 'no ctx either');
});

test('R-arch-6: the model is pure: a frozen view reads the same twice', async () => {
  const L = await load();
  const freeze = (x) => { if (x && typeof x === 'object') { Object.values(x).forEach(freeze); Object.freeze(x); } return x; };
  const f = freeze(view({ history: [ev('e-1', 'base', MERGED), old('e-2', MERGED)],
    logFacts: { runs: [{ run: 1, startedAt: T('08:00'), finishedAt: T('09:00') }], rounds: [], checks: [] } }));
  const c = ctx();
  assert.deepEqual(L.logTabModel(f, c), L.logTabModel(f, c));
});

test('R-arch-6: the module imports only shared modules and reads no clock, DOM or network', async () => {
  await load();
  const src = readFileSync(new URL('../src/shared/shape/log-rows.mjs', import.meta.url), 'utf8');
  const from = [...src.matchAll(/\bfrom\s+['"]([^'"]+)['"]|\bimport\s*\(?\s*['"]([^'"]+)['"]/g)].map((x) => x[1] || x[2]);
  assert.ok(from.length > 0);
  for (const spec of from) assert.match(spec, /^(\.\/|\.\.\/(?!\.\.\/))(?!.*\b(ui|core)\/)/, spec);
  assert.doesNotMatch(src, /\bDate\.now\(|new Date\(\)|\bdocument\.|\bfetch\s*\(/);
});

// ── The sentence table (L7, L18, L19) ────────────────────────────────────────────────────────────────────────────────
test('R-qa-7: a base merge with run 3 reads "The project changed meanwhile; run 3 starts from the newest version"', async () => {
  const todayLog = buildDecisionLog({ sliced: true, runs: [{ index: 3, events: [MERGED] }] });
  assert.deepEqual(todayLog.map((l) => l.text), ['dev moved · run 3 starts from it'], 'the fixture: today\'s step log words this row');
  const want = 'The project changed meanwhile; run 3 starts from the newest version';
  const m = await model(view({ history: [ev('e-1', 'base', MERGED)], log: todayLog }));
  assert.deepEqual(m.rows, [{ key: 'e-1', run: 3, at: T('10:00'), time: '10:00', text: want }]);
  assert.equal((await sentences([old('e-1', MERGED)]))['e-1'], want, 'an older row without a record reads the same');
});

test('E2: conflicts name the number of files, and a base line without a run names none', async () => {
  const got = await sentences([
    ev('e-1', 'base', CONFLICTS(2)), ev('e-2', 'base', CONFLICTS(1)), ev('e-3', 'base', MERGED, { run: null }),
  ]);
  assert.equal(got['e-1'], 'The project changed meanwhile; run 3 has conflicts with it in 2 files');
  assert.equal(got['e-2'], 'The project changed meanwhile; run 3 has conflicts with it in 1 file');
  assert.equal(got['e-3'], 'The project changed meanwhile');
});

test('E2: an asked event reads "Run 8 stopped to ask you"; the Verifier\'s names the Verifier', async () => {
  const got = await sentences([
    ev('e-1', 'asked', 'Run 8: stopped to ask', { run: 8 }), ev('e-2', 'asked', 'Verifier: stopped to ask', { run: null }),
  ]);
  assert.equal(got['e-1'], 'Run 8 stopped to ask you');
  assert.equal(got['e-2'], 'The Verifier stopped to ask you');
});

test('L19: prototype rows take the brief\'s words with the stored count and cost', async () => {
  const history = [
    ev('e-1', 'prototype', "Prototype built by Design's agents · 3 screens · $0.42.", { run: 1 }),
    ev('e-2', 'prototype', 'Prototype rebuilt with your remark · 1 screen · $1.05.', { run: 1 }),
    old('e-3', "Prototype built by Design's agents · 2 screens · $2.80.", { run: 1 }),
  ];
  const got = await sentences(history);
  assert.equal(got['e-1'], 'Design built the prototype · 3 screens · $0.42');
  assert.equal(got['e-2'], 'Design rebuilt the prototype with your remark · 1 screen · $1.05');
  assert.equal(got['e-3'], 'Design built the prototype · 2 screens · $2.80', 'an older row too');
});

test('L19: a Worca skip keeps its stored words without the full stop', async () => {
  const causes = ['no-screens', 'lean', 'design-off'];
  const got = await sentences(causes.flatMap((c, i) => [
    ev(`e-${i}`, 'prototype', `${SKIP_LINES[c]}.`, { run: 1 }), old(`o-${i}`, `${SKIP_LINES[c]}.`, { run: 1 }),
  ]));
  causes.forEach((c, i) => assert.deepEqual([got[`e-${i}`], got[`o-${i}`]], [SKIP_LINES[c], SKIP_LINES[c]], c));
});

test('E4: every decision, care-copy and older person line draws no row', async () => {
  const history = [
    rec('d-1', 'care', "Effort **balanced** · Worca's pick **balanced** by ann."),
    rec('d-2', 'care-copy', "Effort **balanced** · Worca's pick **balanced**."),
    { ...ev('d-3', 'care-copy', MERGED) },
    rec('d-4', 'outline', 'Slice outline **approve** (round 1) by ann.', { facts: { decision: 'approve' } }),
    rec('d-5', 'plan', 'Plan approval **approve** by ann.', { rounds: 0 }),
    rec('d-6', 'requirements', 'Requirements approval **approve** by ann.'),
    rec('d-7', 'verifier', 'Verifier: Gap R-po-1 → fix · decided by Away mode', { by: 'away', run: null }),
    rec('d-8', 'note', 'Note 1 → Follow-up · decided by you', { run: null }),
    rec('d-9', 'prototype', 'Prototype **confirm** (built) by ann.', { facts: { decision: 'confirm' } }),
    rec('d-10', 'not-now', 'Chat: Ship card · not now', { run: null }),
    { key: 'change-1', run: 2, at: T('10:30'), kind: 'decision', by: 'you', source: 'change', text: 'R-po-3 changed · run 2 plans from the new text' },
    old('o-1', 'Prototype confirmed by you.', { run: 1 }),
    old('o-2', 'Prototype skipped by you.', { run: 1 }),
    old('o-3', 'Your remark: “bigger” → R-ux-2 updated.', { run: 1 }),
    old('o-4', 'Plan approval **approve** by night-mode.', { run: 1 }),
    old('o-5', 'Gate **another** by ann.', { run: 2 }),
    old('o-6', 'Run 3: keep · decided by you'),
  ];
  const m = await model(view({ history }));
  assert.deepEqual(keysOf(m), []);
});

test('R-qa-11: the Log\'s keys and the Decisions tab\'s keys are disjoint', async () => {
  const history = [
    rec('care-1', 'care', "Effort **balanced** · Worca's pick **balanced** by ann."),
    rec('e-2', 'clarify', 'Clarify: questions answered.', { facts: { answers: 3 } }),
    rec('e-3', 'outline', 'Slice outline **approve** (round 1) by ann.', { facts: { decision: 'approve' } }),
    rec('e-4', 'plan', 'Plan approval **approve** by ann.', { rounds: 0, run: 2 }),
    rec('e-5', 'plan', 'Plan approval **approve** by ann.', { rounds: 2, run: 3 }),
    rec('e-6', 'not-now', 'Chat: Ship card · not now', { run: null, facts: { card: 'ship' } }),
    ev('e-7', 'base', MERGED, { run: 2 }),
    ev('e-8', 'asked', 'Run 2: stopped to ask', { run: 2 }),
    ev('e-9', 'prototype', "Prototype built by Design's agents · 2 screens · $2.80.", { run: 1 }),
    old('e-10', 'Gate **another** by ann.'),
    old('e-11', MERGED),
    old('e-12', `${SKIP_LINES.lean}.`, { run: 1 }),
    rec('e-13', 'prototype', 'Prototype **confirm** (built) by ann.', { facts: { decision: 'confirm' } }),
  ];
  const f = view({ history, status: 'replanning', care: { position: 'balanced', chosenBy: 'default', worcaPick: 'balanced' },
    ship: { ready: false, mode: null, smallRuns: { owned: [], confirmed: [], care: { line: "Effort: Balanced · Worca's pick" },
      story: { line: 'Story: 3 parts', detail: [] } } },
    logFacts: { runs: [{ run: 1, startedAt: T('08:00'), finishedAt: T('09:00') }], rounds: [], checks: [] } });
  const log = await model(f);
  const d = decisionTabModel(f, ctx());
  const decisionKeys = [...d.groups.flatMap((g) => g.lines), ...(d.fold ? d.fold.lines : [])].map((l) => l.key);
  assert.ok(decisionKeys.length >= 5, 'the fixture: the Decisions tab draws rows');
  assert.deepEqual([...keysOf(log)].sort(), ['e-11', 'e-12', 'e-7', 'e-8', 'e-9', 'replan', 'run-1-finished', 'run-1-started']);
  assert.deepEqual(keysOf(log).filter((k) => decisionKeys.includes(k)), []);
});

// Slice 18 (R-qa-12, D9): the older answers history now admits are decisions, so the Log draws none of them.
test('slice 18: the older Verifier lines and the older clarify entry draw no Log row; the Decisions tab draws all three', async () => {
  const history = [
    old('clarify', 'Clarify · 2 answers', { run: null }),
    old('o-gap', 'Verifier: Gap R-po-1 → fix · decided by Away mode', { run: null }),
    old('o-sum', 'Verifier: 1 fix run · 1 changed requirement · decided by you', { run: null }),
  ];
  const f = view({ history, ship: { ready: false, mode: null, smallRuns: { owned: [], confirmed: [], care: { line: "Effort: Balanced · Worca's pick" } } } });
  assert.deepEqual(keysOf(await model(f)), []);
  const drawn = decisionTabModel(f, ctx()).groups.flatMap((g) => g.lines).map((l) => l.key);
  for (const key of ['clarify', 'o-gap', 'o-sum']) assert.ok(drawn.includes(key), `${key}: a Decisions row`);
});

// ── Run lines (L4, L5) ───────────────────────────────────────────────────────────────────────────────────────────────
test('E2: one "Run N started" per stored run, and "Run N finished" when a finish is stored or the slice is done', async () => {
  const slices = [
    { index: 1, title: 'Store tags', state: 'done' },
    { index: 2, title: 'Email service and queue', state: 'done' },
    { index: 3, title: 'Cache the test runner', state: 'running' },
    { index: 4, title: 'Report', state: 'planned' },
    { index: 5, title: 'Ship', state: 'approval' },
  ];
  const logFacts = { ...NO_FACTS, runs: [
    { run: 1, startedAt: T('08:00'), finishedAt: T('08:30') },
    { run: 2, startedAt: T('09:00'), finishedAt: null },
    { run: 3, startedAt: T('10:00'), finishedAt: null },
    { run: 5, startedAt: null, finishedAt: T('11:00') },
  ] };
  const m = await model(view({ slices, logFacts }));
  const got = Object.fromEntries(m.rows.map((r) => [r.key, [r.run, r.text, r.time]]));
  assert.deepEqual(got, {
    'run-1-started': [1, 'Run 1 started', '08:00'], 'run-1-finished': [1, 'Run 1 finished', '08:30'],
    'run-2-started': [2, 'Run 2 started', '09:00'], 'run-2-finished': [2, 'Run 2 finished', ''],
    'run-3-started': [3, 'Run 3 started', '10:00'],
    'run-5-started': [5, 'Run 5 started', ''], 'run-5-finished': [5, 'Run 5 finished', '11:00'],
  });
  assert.doesNotMatch(textsOf(m).join('\n'), /You started this feature/, '"Run 1 started" stands for the feature\'s start');
});

test('R-qa-10: a requirement count appears only on a finished line whose review recorded a check, singular at 1', async () => {
  const check = (passed, total) => ({ ids: [], check: { passed, total, items: [] } });
  const slices = [
    { index: 1, title: 'A', state: 'done', requirements: check(4, 5) },
    { index: 2, title: 'B', state: 'done', requirements: check(1, 1) },
    { index: 3, title: 'C', state: 'done', requirements: { ids: ['R-po-1'], check: null } },
    { index: 4, title: 'D', state: 'done', requirements: check(0, 0) },
    { index: 5, title: 'E', state: 'done' },
  ];
  const logFacts = { ...NO_FACTS, runs: [1, 2, 3, 4, 5].map((run) => ({ run, startedAt: T('08:00'), finishedAt: T('09:00') })) };
  const m = await model(view({ slices, logFacts }));
  assert.equal(rowOf(m, 'run-1-finished').text, 'Run 1 finished · 4 requirements built');
  assert.equal(rowOf(m, 'run-2-finished').text, 'Run 2 finished · 1 requirement built');
  for (const n of [3, 4, 5]) assert.equal(rowOf(m, `run-${n}-finished`).text, `Run ${n} finished`, `run ${n}: no recorded count`);
  assert.doesNotMatch(m.rows.filter((r) => r.key.endsWith('started')).map((r) => r.text).join('\n'), /built/);
});

// ── Rounds and Verifier checks (L6) ──────────────────────────────────────────────────────────────────────────────────
test('R-qa-7: a round reads "Run 2: round 2 of changes · tighten the copy" at its start time, without a tail when the request is empty', async () => {
  const logFacts = { ...NO_FACTS, rounds: [
    { run: 2, round: 2, request: 'tighten the copy', startedAt: T('12:00') },
    { run: 3, round: 3, request: '', startedAt: null },
  ] };
  const m = await model(view({ logFacts }));
  assert.deepEqual(rowOf(m, 'round-2-2'), { key: 'round-2-2', run: 2, at: T('12:00'), time: '12:00', text: 'Run 2: round 2 of changes · tighten the copy' });
  assert.equal(rowOf(m, 'round-3-3').text, 'Run 3: round 3 of changes');
  assert.equal(rowOf(m, 'round-3-3').time, '');
});

test('R-qa-7: each Verifier check reads one receipt line, timed by its run, and untimed without one', async () => {
  const check = (round, state, held, gaps, added, at = T('13:00')) => ({ round, state, held, total: held + gaps, gaps, added, at });
  const logFacts = { ...NO_FACTS, checks: [
    check(1, 'gaps', 3, 1, [6]), check(2, 'gaps', 3, 2, [6, 7]), check(3, 'gaps', 3, 1, []),
    check(4, 'accepted', 3, 1, []), check(5, 'accepted', 3, 2, []), check(6, 'clean', 5, 0, [], null),
  ] };
  const m = await model(view({ logFacts }));
  const got = Object.fromEntries(m.rows.map((r) => [r.key, r.text]));
  assert.deepEqual(got, {
    'check-1': 'The Verifier checked the feature: 3 of 4 requirements hold; run 6 was added',
    'check-2': 'The Verifier checked the feature: 3 of 5 requirements hold; runs 6 and 7 were added',
    'check-3': 'The Verifier checked the feature: 3 of 4 requirements hold',
    'check-4': 'The check ended with 1 gap open',
    'check-5': 'The check ended with 2 gaps open',
    'check-6': 'The Verifier checked the feature: all 5 requirements hold',
  });
  assert.equal(rowOf(m, 'check-1').time, '13:00');
  assert.equal(rowOf(m, 'check-6').time, '');
  const one = await model(view({ logFacts: { ...NO_FACTS, checks: [check(3, 'clean', 1, 0, []), { ...check(9, 'clean', 2, 0, []), round: undefined }] } }));
  assert.equal(rowOf(one, 'check-3').text, 'The Verifier checked the feature: the 1 requirement holds');
  assert.equal(rowOf(one, 'check-1').text, 'The Verifier checked the feature: all 2 requirements hold', 'a check without a round is keyed by its index');
  assert.doesNotMatch(textsOf(m).join('\n'), /you chose to ship/, 'the answer is a decision, drawn on the Decisions tab');
});

// ── Re-plan (L18) ────────────────────────────────────────────────────────────────────────────────────────────────────
const REPLAN_SLICES = [1, 2, 3, 4, 5, 6].map((i) => ({ index: i, title: `Slice ${i}`, state: i <= 3 ? 'done' : 'canceled' }));

test('L18: while the rest is re-planned the first row says which runs, untimed, key replan', async () => {
  for (const status of ['replanning', 'replanned']) {
    const m = await model(view({ status, slices: REPLAN_SLICES, history: [ev('e-1', 'base', MERGED, { at: T('18:00') })] }));
    assert.deepEqual(m.rows[0], { key: 'replan', run: null, at: null, time: '', text: 'The rest is being planned again (runs 4–6)' }, status);
    assert.equal(m.rows.length, 2);
  }
  const one = await model(view({ status: 'replanning', slices: REPLAN_SLICES.map((s) => ({ ...s, state: s.index <= 5 ? 'done' : 'canceled' })) }));
  assert.equal(rowOf(one, 'replan').text, 'The rest is being planned again (run 6)');
  const plain = await model(view({ status: 'replanning', slices: REPLAN_SLICES }), ctx({ plain: true }));
  assert.equal(rowOf(plain, 'replan').text, 'The rest is being planned again');
});

test('L18: an active feature, or one with nothing left to re-plan, has no re-plan row', async () => {
  assert.equal(rowOf(await model(view({ status: 'active', slices: REPLAN_SLICES })), 'replan'), undefined);
  const allDone = REPLAN_SLICES.map((s) => ({ ...s, state: 'done' }));
  assert.equal(rowOf(await model(view({ status: 'replanning', slices: allDone })), 'replan'), undefined);
});

// ── Order and time (L8, I3) ──────────────────────────────────────────────────────────────────────────────────────────
test('L8: newest first; a tie puts the later source first; untimed rows follow every timed one, later source first', async () => {
  const history = [
    ev('e-early', 'base', MERGED, { at: T('09:00') }),
    old('e-old-1', MERGED),
    ev('e-tie-1', 'asked', 'Run 3: stopped to ask', { at: T('11:00') }),
    ev('e-tie-2', 'base', CONFLICTS(1), { at: T('11:00') }),
    old('e-old-2', CONFLICTS(2)),
  ];
  const logFacts = {
    runs: [{ run: 1, startedAt: T('10:00'), finishedAt: T('10:00') }, { run: 2, startedAt: null, finishedAt: null }],
    rounds: [{ run: 2, round: 2, request: '', startedAt: T('12:00') }],
    checks: [{ round: 1, state: 'clean', held: 1, total: 1, gaps: 0, added: [], at: null }],
  };
  const m = await model(view({ history, logFacts }));
  assert.deepEqual(keysOf(m), ['round-2-2', 'e-tie-2', 'e-tie-1', 'run-1-finished', 'run-1-started', 'e-early',
    'check-1', 'run-2-finished', 'run-2-started', 'e-old-2', 'e-old-1']);
});

test('R-qa-9: a missing or unreadable time gives an empty time, never a derived one', async () => {
  const history = [ev('e-1', 'base', MERGED, { at: null }), ev('e-2', 'base', MERGED, { at: 'soon' }), old('e-3', MERGED)];
  const logFacts = { ...NO_FACTS, runs: [{ run: 1, startedAt: null, finishedAt: null }] };
  const m = await model(view({ history, logFacts, updatedAt: T('23:00') }));
  assert.ok(m.rows.length >= 4);
  for (const r of m.rows) assert.equal(r.time, '', r.key);
});

// ── Plain wording (L7) ───────────────────────────────────────────────────────────────────────────────────────────────
test('R-qa-13: plain wording shows no requirement id and names runs by title', async () => {
  const titles = { 1: 'R-po-1 · Store tags', 2: 'Email service and queue · R-po-2', 3: 'Cache the test runner' };
  const history = [ev('e-1', 'base', MERGED), ev('e-2', 'asked', 'Run 2: stopped to ask', { run: 2 }), ev('e-3', 'base', CONFLICTS(2))];
  const logFacts = {
    runs: [{ run: 1, startedAt: T('08:00'), finishedAt: T('09:00') }],
    rounds: [{ run: 2, round: 2, request: 'Meet R-po-2 first', startedAt: T('12:00') }],
    checks: [{ round: 1, state: 'gaps', held: 3, total: 4, gaps: 1, added: [6], at: T('13:00') }],
  };
  const m = await model(view({ history, logFacts, status: 'active' }), ctx({ plain: true, titles }));
  assert.doesNotMatch(textsOf(m).join('\n'), R_ID);
  assert.equal(rowOf(m, 'e-1').text, 'The project changed meanwhile; Cache the test runner starts from the newest version');
  assert.equal(rowOf(m, 'e-3').text, 'The project changed meanwhile; Cache the test runner has conflicts with it in 2 files');
  assert.equal(rowOf(m, 'e-2').text, 'Email service and queue stopped to ask you');
  assert.equal(rowOf(m, 'run-1-started').text, 'Store tags started');
  assert.equal(rowOf(m, 'run-1-finished').text, 'Store tags finished');
  assert.match(rowOf(m, 'round-2-2').text, /^Email service and queue: round 2 of changes · Meet\b.*first$/);
  const gap = await model(view({ logFacts: { ...NO_FACTS, checks: [{ round: 1, state: 'gaps', held: 2, total: 4, gaps: 2, added: [6, 7], at: T('13:00') }] } }),
    ctx({ plain: true, titles: { 6: 'Fix the gap · R-po-3', 7: '' } }));
  assert.equal(rowOf(gap, 'check-1').text, 'The Verifier checked the feature: 2 of 4 requirements hold; Fix the gap and run 7 were added');
  const technical = await model(view({ history, logFacts }), ctx({ titles }));
  assert.equal(rowOf(technical, 'e-2').text, 'Run 2 stopped to ask you');
  assert.equal(rowOf(technical, 'round-2-2').text, 'Run 2: round 2 of changes · Meet R-po-2 first', 'technical keeps the person\'s words');
});

test('L7: plain wording falls back to "Run N" when a run has no title', async () => {
  const logFacts = { ...NO_FACTS, runs: [{ run: 1, startedAt: T('08:00'), finishedAt: null }] };
  const m = await model(view({ logFacts, history: [ev('e-1', 'base', MERGED)], slices: [{ index: 1, state: 'running', title: '' }] }),
    ctx({ plain: true, titles: {} }));
  assert.equal(rowOf(m, 'run-1-started').text, 'Run 1 started');
  assert.equal(rowOf(m, 'e-1').text, 'The project changed meanwhile; run 3 starts from the newest version');
});

// ── Count and waiting (L10, L11) ─────────────────────────────────────────────────────────────────────────────────────
test('E5: the model returns every row plus the total and the cap', async () => {
  const history = Array.from({ length: 25 }, (_, i) => ev(`e-${i + 1}`, 'base', MERGED, { at: T(`10:${String(i).padStart(2, '0')}`) }));
  const m = await model(view({ history }));
  assert.deepEqual([m.total, m.cap, m.rows.length], [25, 20, 25]);
  assert.deepEqual(keysOf(m).slice(0, 3), ['e-25', 'e-24', 'e-23']);
});

test('E1: the waiting object equals the Decisions model\'s for the same input', async () => {
  const f = view({ ship: { ready: false, mode: null, smallRuns: { owned: [], confirmed: [], care: { line: "Effort: Balanced · Worca's pick" } } } });
  const cases = [{}, { stops: [{ key: 'run-1' }] }, { stops: [{ key: 'run-1' }, { key: 'run-2' }] },
    { stops: [{ key: 'run-1', failed: true }] }, { question: 'verifier' }, { question: 'replan', ship: true }, { ship: true }];
  for (const waiting of cases) {
    const c = ctx({ waiting });
    assert.deepEqual((await model(f, c)).waiting, decisionTabModel(f, c).waiting, JSON.stringify(waiting));
  }
  assert.deepEqual((await model(f, ctx({ waiting: { stops: [{ key: 'run-2' }] } }))).waiting,
    { n: 1, text: '1 decision is waiting for you', target: { kind: 'stop', key: 'run-2' } });
});

// ── Slice 12 (D8, H9): the new Prototype skip line read back, and the counts in the criteria words ─────────────────────
const NEW_SKIP = 'Prototype skipped · no criteria with a screen';

test('D8: the old and the new no-screens skip line each give a row, recorded or older, with their stored words', async () => {
  const OLD_SKIP = SKIP_LINES['no-screens'];
  const m = await model(view({ history: [
    ev('e-old', 'prototype', `${OLD_SKIP}.`, { run: 1 }), ev('e-new', 'prototype', `${NEW_SKIP}.`, { run: 1 }),
    old('o-old', `${OLD_SKIP}.`, { run: 1 }), old('o-new', `${NEW_SKIP}.`, { run: 1 }),
  ] }));
  assert.deepEqual(rowOf(m, 'o-new'), { key: 'o-new', run: 1, at: null, time: '', text: NEW_SKIP });
  assert.deepEqual(rowOf(m, 'o-old'), { key: 'o-old', run: 1, at: null, time: '', text: OLD_SKIP });
  assert.deepEqual(rowOf(m, 'e-new'), { key: 'e-new', run: 1, at: T('10:00'), time: '10:00', text: NEW_SKIP });
  assert.deepEqual(rowOf(m, 'e-old'), { key: 'e-old', run: 1, at: T('10:00'), time: '10:00', text: OLD_SKIP });
  const person = await model(view({ history: [old('p', 'Prototype skipped by you.', { run: 1 })] }));
  assert.deepEqual(person.rows, [], 'the person\'s skip stays a decision');
});

test('H9: with criteria a finished run counts "4 criteria built" / "1 criterion built"; without it today\'s words', async () => {
  const check = (passed, total) => ({ ids: [], check: { passed, total, items: [] } });
  const slices = [
    { index: 1, title: 'A', state: 'done', requirements: check(4, 5) },
    { index: 2, title: 'B', state: 'done', requirements: check(1, 1) },
    { index: 3, title: 'C', state: 'done', requirements: check(2, 2) },
  ];
  const logFacts = { ...NO_FACTS, runs: [1, 2, 3].map((run) => ({ run, startedAt: T('08:00'), finishedAt: T('09:00') })) };
  const on = await model(view({ slices, logFacts }), ctx({ criteria: true }));
  assert.deepEqual([1, 2, 3].map((n) => rowOf(on, `run-${n}-finished`).text),
    ['Run 1 finished · 4 criteria built', 'Run 2 finished · 1 criterion built', 'Run 3 finished · 2 criteria built']);
  const off = await model(view({ slices, logFacts }), ctx({ criteria: false }));
  assert.deepEqual([1, 2, 3].map((n) => rowOf(off, `run-${n}-finished`).text),
    ['Run 1 finished · 4 requirements built', 'Run 2 finished · 1 requirement built', 'Run 3 finished · 2 requirements built']);
});

test('H9: with criteria a Verifier check reads "all 29 criteria hold", "16 of 29 criteria hold", "the 1 criterion holds"', async () => {
  const check = (round, state, held, gaps, added) => ({ round, state, held, total: held + gaps, gaps, added, at: T('13:00') });
  const logFacts = { ...NO_FACTS, checks: [check(1, 'gaps', 16, 13, [6]), check(2, 'gaps', 3, 2, [6, 7]), check(3, 'gaps', 16, 13, []),
    check(4, 'clean', 29, 0, []), check(5, 'clean', 1, 0, []), check(6, 'accepted', 3, 1, [])] };
  const texts = async (c) => Object.fromEntries((await model(view({ logFacts }), c)).rows.map((r) => [r.key, r.text]));
  assert.deepEqual(await texts(ctx({ criteria: true })), {
    'check-1': 'The Verifier checked the feature: 16 of 29 criteria hold; run 6 was added',
    'check-2': 'The Verifier checked the feature: 3 of 5 criteria hold; runs 6 and 7 were added',
    'check-3': 'The Verifier checked the feature: 16 of 29 criteria hold',
    'check-4': 'The Verifier checked the feature: all 29 criteria hold',
    'check-5': 'The Verifier checked the feature: the 1 criterion holds',
    'check-6': 'The check ended with 1 gap open',
  });
  assert.deepEqual(await texts(ctx()), {
    'check-1': 'The Verifier checked the feature: 16 of 29 requirements hold; run 6 was added',
    'check-2': 'The Verifier checked the feature: 3 of 5 requirements hold; runs 6 and 7 were added',
    'check-3': 'The Verifier checked the feature: 16 of 29 requirements hold',
    'check-4': 'The Verifier checked the feature: all 29 requirements hold',
    'check-5': 'The Verifier checked the feature: the 1 requirement holds',
    'check-6': 'The check ended with 1 gap open',
  });
});

test('H9: in the plain wording with criteria the plain run names stay and only the noun changes', async () => {
  const logFacts = { ...NO_FACTS, checks: [{ round: 1, state: 'gaps', held: 2, total: 4, gaps: 2, added: [3], at: T('13:00') }] };
  const m = await model(view({ logFacts }), ctx({ plain: true, criteria: true }));
  assert.equal(rowOf(m, 'check-1').text, 'The Verifier checked the feature: 2 of 4 criteria hold; Cache the test runner was added');
});

// ── Slice 17 (R-arch-4, D3): the old stored skip line is drawn in the criteria words ──────────────────────────────────
/** The D8 world: the old and the new no-screens skip line, each as a recorded event and as an older row. */
const skipWorld = () => {
  const OLD_SKIP = SKIP_LINES['no-screens'];
  return view({ history: [
    ev('e-old', 'prototype', `${OLD_SKIP}.`, { run: 1 }), ev('e-new', 'prototype', `${NEW_SKIP}.`, { run: 1 }),
    old('o-old', `${OLD_SKIP}.`, { run: 1 }), old('o-new', `${NEW_SKIP}.`, { run: 1 }),
  ] });
};

test('R-qa-8: with criteria an old stored skip line, recorded or older, reads in the new words; the history is unchanged', async () => {
  for (const plain of [false, true]) {
    const f = skipWorld();
    const saved = structuredClone(f.history);
    const m = await model(f, ctx({ plain, criteria: true }));
    for (const key of ['e-old', 'e-new']) {
      assert.deepEqual(rowOf(m, key), { key, run: 1, at: T('10:00'), time: '10:00', text: NEW_SKIP }, `${key}, plain ${plain}`);
    }
    for (const key of ['o-old', 'o-new']) assert.deepEqual(rowOf(m, key), { key, run: 1, at: null, time: '', text: NEW_SKIP }, `${key}, plain ${plain}`);
    assert.equal(m.rows.length, 4);
    assert.deepEqual(f.history, saved, 'drawing changes no saved line');
  }
  const person = await model(view({ history: [old('p', 'Prototype skipped by you.', { run: 1 })] }), ctx({ criteria: true }));
  assert.deepEqual(person.rows, [], 'the person\'s skip stays a decision');
});

test('R-qa-8: without criteria the old stored skip line keeps its stored words', async () => {
  const m = await model(skipWorld(), ctx({ criteria: false }));
  for (const key of ['e-old', 'o-old']) assert.equal(rowOf(m, key).text, SKIP_LINES['no-screens'], key);
  for (const key of ['e-new', 'o-new']) assert.equal(rowOf(m, key).text, NEW_SKIP, key);
});
