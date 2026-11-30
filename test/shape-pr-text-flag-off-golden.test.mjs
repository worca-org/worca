// test/shape-pr-text-flag-off-golden.test.mjs — Shaper small runs J8 (D16): with the flag off for a marked feature,
// and for its unmarked twin with the flag on, every pull request and issue text is byte-identical to the checkpoint
// d03cac3eb, taken before the note answer words changed. Both features hold one accepted note, one on Later and one on
// Fix with its run added, so a word that leaks out of the flag shows here.
//
// Captured per case: the one pull request's body, a slice pull request's preamble and body refresh, the finisher's hold
// text, the issue body of the feature's first run, and the feature log's records. `format` pins the "Follow-ups:" block
// itself, which neither case's real path writes.
//
// The fixture was generated ONCE, on the untouched checkpoint, before any word change:
//   UPDATE_SHAPER_PR_TEXT_GOLDEN=1 node tools/test.mjs test/shape-pr-text-flag-off-golden.test.mjs
// Do NOT regenerate it on a later tree: it is the proof that flag-off and unmarked text never moved.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';
import { getDb } from '../src/core/db.mjs';
import { projectKey } from '../src/core/store.mjs';
import { createSliceFeature, featureView, featureShipInput, slicePrPreamble, refreshedSliceBody, acceptanceRefusal } from '../src/core/shape/features.mjs';
import { shipFeature } from '../src/core/shape/ship.mjs';
import { createPrAutoFinisher } from '../src/core/pr-auto-finish.mjs';
import { buildRunReport, renderIssueBodyFull } from '../src/core/run-report.mjs';

const FIXTURE = new URL('./fixtures/shaper/pr-text-flag-off-golden.json', import.meta.url);
const CAPTURED_AT = 'd03cac3eb';
const UPDATE = process.env.UPDATE_SHAPER_PR_TEXT_GOLDEN === '1';
if (UPDATE && process.env.CI) throw new Error('the flag-off PR text golden is never regenerated on CI');
const golden = UPDATE
  ? { capturedAt: CAPTURED_AT, note: 'captured at d03cac3eb, do not regenerate', cases: {} }
  : JSON.parse(readFileSync(FIXTURE, 'utf8'));

useTempHome(after, 'worca-pr-text-golden-');
const app = useSharedApp({ before, beforeEach, after });
after(() => { if (UPDATE) writeFileSync(FIXTURE, `${JSON.stringify(golden, null, 2)}\n`); });

const check = (name, value) => {
  if (UPDATE) { golden.cases[name] = value; return; }
  assert.ok(name in golden.cases, `${name} is in the golden`);
  assert.deepEqual(value, golden.cases[name], name);
};

const withFlag = async (on, fn) => {
  const prev = process.env.WORCA_FLAGS;
  try { if (on) process.env.WORCA_FLAGS = 'shaperSmallRuns'; else delete process.env.WORCA_FLAGS; return await fn(); }
  finally { if (prev === undefined) delete process.env.WORCA_FLAGS; else process.env.WORCA_FLAGS = prev; }
};

const TEXTS = ['the import test takes 40 s', 'Translate the emails', 'no retry on export'];
const BY = { by: 'ann', at: '2026-11-27T14:02:00.000Z' };
const CHECK = { round: 1, ticketId: null, pipelineId: null, head: null, headSha: 'sha1', state: 'clean',
  result: { held: ['R-po-1'], gaps: [], findings: TEXTS.map((text, i) => ({ id: `note-${i + 1}`, text })) },
  gapRuns: [], extra: 0, fixCycles: 1, at: '2026-11-27T11:00:00.000Z',
  acks: { 'note-1': BY },
  noteAnswers: { 'note-2': { answer: 'later', ...BY }, 'note-3': { answer: 'fix', run: 13, ...BY } } };
const slice = (n) => ({ id: `s${n}`, title: `Slice ${n}`, goal: `Goal ${n}`, inScope: [], outOfScope: [], acceptance: [`ok ${n}`],
  dependsOn: [], estimate: 'M', ...(n === 1 ? { requirements: ['R-po-1'] } : {}) });
const OUTLINE = { why: 'because', slices: [1, 2].map(slice), leftOut: [], agreed: [{ id: 'R-po-1', text: 'People see it' }] };
const OLD_BODY = 'Part of Old: slice 1 of 2\nEffort: x\n\n- Slice 2, Old: not opened yet\n\n## Tail\nkept';
const AT = '2026-11-27T12:00:00.000Z';

/** A ready-to-ship feature of two done runs whose latest check holds the three answered notes. Created with the flag
 *  off, so neither case gets an Effort record; `marked` sets the origin run's marker. */
async function seedFeature(marked) {
  const project = mkdtempSync(join(tmpdir(), 'worca-pr-text-golden-proj-'));
  const ids = [app.uid('goldrun'), app.uid('goldrun')];
  for (const id of ids) {
    seedPipelineRow({ id, projectKey: projectKey(project), status: 'done', title: 'Golden run', startedAt: AT, updatedAt: AT,
      branch: { source: 'main', feature: `feat/${id}` } });
  }
  if (marked) getDb().prepare('UPDATE pipelines SET shape_stats = ? WHERE id = ?').run(JSON.stringify({ smallRuns: true }), ids[0]);
  const { id } = await withFlag(false, () => createSliceFeature({ pipelineId: ids[0], projectDir: project, title: 'Feature gold',
    outline: OUTLINE, perspectives: ['product'], workflowId: 'wf_shape', startedBy: 'ann' }));
  const { ticket_id: ticket } = getDb().prepare('SELECT ticket_id FROM shape_feature_slices WHERE feature_id = ? AND idx = 2').get(id);
  getDb().prepare("UPDATE scheduled_runs SET status = 'fired', pipeline_id = ? WHERE id = ?").run(ids[1], ticket);
  const outline = JSON.parse(getDb().prepare('SELECT outline FROM shape_features WHERE id = ?').get(id).outline);
  getDb().prepare('UPDATE shape_features SET outline = ? WHERE id = ?').run(JSON.stringify({ ...outline, verify: { checks: [CHECK] } }), id);
  return { id, ids, project };
}

/** Run ids, the feature id and the temp project's key differ per run of this file: each reads as a fixed name. */
function stableOf({ id, ids, project }) {
  const names = [[id, '<feature>'], [ids[0], '<run-1>'], [ids[1], '<run-2>'], [projectKey(project), '<project>'], [project, '<project-dir>']];
  return (value) => {
    let s = JSON.stringify(value ?? null);
    for (const [from, to] of names) s = s.split(from).join(to);
    return JSON.parse(s);
  };
}

/** The text the finisher logs while the notes hold the one pull request, and the outcome it records. Only the checks
 *  that stop either case before the hold are replaced (`over`); everything else it reads is the real feature. */
async function holdText(id, flag, over) {
  const logs = [];
  const outcomes = [];
  const finisher = createPrAutoFinisher({
    featurePrSetting: () => ({ open: 'draft', slices: 'one', outcome: null, createdBy: 'ann', projectDir: '/p' }),
    setFeaturePrOutcome: (_id, o) => { outcomes.push(o); return true; },
    logToRun: (_pid, level, text) => { logs.push([level, text]); },
    smallRunsOn: () => flag,
    featureThread: () => ({ threadId: 't' }), postNotice: () => {}, readState: () => null, addNotification: () => {}, changed: () => {},
    now: () => AT,
    shipFeatureNow: () => { throw new Error('a held feature is never shipped'); },
    ...over,
  });
  await finisher.maybeShipOne(id, {});
  return { logs, outcomes };
}

async function textsOf(fx, flag, finisherDeps) {
  return withFlag(flag, async () => {
    const view = featureView(fx.id);
    assert.equal(view.ship.ready, true, 'the fixture: ready to ship');
    const input = await featureShipInput(view);
    const bodies = [];
    const ok = async () => ({ ok: true });
    const shipped = await shipFeature({ feature: input, mode: 'one' }, {
      commitChangelog: ok, push: ok, adoptOnePr: ok, markReady: ok, close: ok, refreshBody: ok,
      openOnePr: async ({ title, body }) => { bodies.push({ title, body }); return { ok: true, url: 'https://github.com/o/r/pull/9' }; },
    });
    assert.equal(shipped.ok, true, JSON.stringify(shipped));
    const preamble = slicePrPreamble(fx.ids[0]);
    const report = await buildRunReport(fx.ids[0], { reason: 'something-else', now: new Date(AT) });
    // The Worca and Node versions move with releases and machines, not with this feature.
    report.app = { ...report.app, worca: '<worca>', node: '<node>', platform: '<platform>', arch: '<arch>' };
    return stableOf(fx)({
      'one PR body': bodies,
      'slice preamble': preamble,
      'slice body refresh': refreshedSliceBody(OLD_BODY, preamble, input.followUps ?? null),
      'hold text': await holdText(fx.id, flag, finisherDeps),
      'issue body': renderIssueBodyFull(report),
      'log records': featureView(fx.id).log.map((r) => ({ text: r.text, detail: r.detail ?? null })),
    });
  });
}

const noteLines = (texts) => texts['log records'].map((r) => r.text).filter((t) => /^Note \d+ →/.test(t));
const OLD_NOTE_LINES = ['Note 2 → Follow-up · decided by you', 'Note 3 → Fix run 13 added · decided by you'];

test('golden: flag-off marked feature: PR body, slice refresh, preamble, hold text, issue body and log note lines equal the golden', async () => {
  const fx = await seedFeature(true);
  try {
    // The marked feature's finisher stops before the hold with the flag off (its own recorded reason); past that check
    // it reaches the hold through the real refusal.
    const skipped = await withFlag(false, () => holdText(fx.id, false, {}));
    check('marked, flag off: finisher outcome', stableOf(fx)(skipped));
    const texts = await textsOf(fx, false, { smallRunsOfFeature: () => false, acceptanceRefusal });
    assert.match(texts['hold text'].logs[0]?.[1] || '', /waits for you to acknowledge/, 'the fixture reaches the hold');
    assert.deepEqual(noteLines(texts), OLD_NOTE_LINES, 'the old words');
    check('marked, flag off', texts);
  } finally { rmSync(fx.project, { recursive: true, force: true }); }
});

test('golden: unmarked twin with the flag on: the same texts equal the golden', async () => {
  const fx = await seedFeature(false);
  try {
    const texts = await textsOf(fx, true, {
      acceptanceRefusal: () => ({ error: 'notes wait', code: 'FINDINGS_UNACKNOWLEDGED', missing: [], notes: ['note-2', 'note-3'] }),
    });
    assert.match(texts['hold text'].logs[0]?.[1] || '', /waits for you to acknowledge/, 'the fixture reaches the hold');
    assert.deepEqual(noteLines(texts), OLD_NOTE_LINES, 'the old words');
    check('unmarked, flag on', texts);
  } finally { rmSync(fx.project, { recursive: true, force: true }); }
});

test('golden: the "Follow-ups:" block of a slice body refresh is the checkpoint\'s, byte for byte', () => {
  check('format: a refreshed slice body with follow-ups', refreshedSliceBody(OLD_BODY, 'Part of Charts: slice 1 of 2\nEffort: x\n\n- Slice 2, Slice 2: not opened yet', [TEXTS[1], TEXTS[2]]));
  if (!UPDATE) assert.equal(golden.capturedAt, CAPTURED_AT);
});
