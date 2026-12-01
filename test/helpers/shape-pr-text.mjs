// test/helpers/shape-pr-text.mjs — the pull request, issue and notice text of a ready-to-ship Shaper feature, moved out of
// test/shape-pr-text-flag-off-golden.test.mjs so the criteria words guard (test/shape-criteria-words-guard.test.mjs)
// reads the same texts. The golden calls it with the arguments it always used (`flag` false at creation): its output is
// byte-identical to the fixture captured at d03cac3eb.
//
// The caller owns the temp home (useTempHome) and the DB. Run ids come from a counter of this module.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedPipelineRow } from './db-seed.mjs';
import { getDb } from '../../src/core/db.mjs';
import { projectKey } from '../../src/core/store.mjs';
import { createSliceFeature, featureView, featureShipInput, slicePrPreamble, refreshedSliceBody } from '../../src/core/shape/features.mjs';
import { shipFeature } from '../../src/core/shape/ship.mjs';
import { createPrAutoFinisher } from '../../src/core/pr-auto-finish.mjs';
import { buildRunReport, renderIssueBodyFull } from '../../src/core/run-report.mjs';

/** Runs `fn` with WORCA_FLAGS set to shaperSmallRuns (`on`) or unset, and restores it after. */
export const withFlag = async (on, fn) => {
  const prev = process.env.WORCA_FLAGS;
  try { if (on) process.env.WORCA_FLAGS = 'shaperSmallRuns'; else delete process.env.WORCA_FLAGS; return await fn(); }
  finally { if (prev === undefined) delete process.env.WORCA_FLAGS; else process.env.WORCA_FLAGS = prev; }
};

export const TEXTS = ['the import test takes 40 s', 'Translate the emails', 'no retry on export'];
const BY = { by: 'ann', at: '2026-11-27T14:02:00.000Z' };
const CHECK = { round: 1, ticketId: null, pipelineId: null, head: null, headSha: 'sha1', state: 'clean',
  result: { held: ['R-po-1'], gaps: [], findings: TEXTS.map((text, i) => ({ id: `note-${i + 1}`, text })) },
  gapRuns: [], extra: 0, fixCycles: 1, at: '2026-11-27T11:00:00.000Z',
  acks: { 'note-1': BY },
  noteAnswers: { 'note-2': { answer: 'later', ...BY }, 'note-3': { answer: 'fix', run: 13, ...BY } } };
const slice = (n) => ({ id: `s${n}`, title: `Slice ${n}`, goal: `Goal ${n}`, inScope: [], outOfScope: [], acceptance: [`ok ${n}`],
  dependsOn: [], estimate: 'M', ...(n === 1 ? { requirements: ['R-po-1'] } : {}) });
const OUTLINE = { why: 'because', slices: [1, 2].map(slice), leftOut: [], agreed: [{ id: 'R-po-1', text: 'People see it' }] };
export const OLD_BODY = 'Part of Old: slice 1 of 2\nEffort: x\n\n- Slice 2, Old: not opened yet\n\n## Tail\nkept';
export const AT = '2026-11-27T12:00:00.000Z';

// The flag-on marked feature (the criteria words guard): 29 agreed, 16 owned by the two runs (they hold), 13 a person
// confirmed as Dropped with a reason, so the ledger reads 16 of 29 met and Ship is not blocked.
const MET = 16;
const TOTAL = 29;
const IDS = Array.from({ length: TOTAL }, (_, i) => `R-po-${i + 1}`);
const OWNED = IDS.slice(0, MET);
const DROPPED = IDS.slice(MET);
const OUTLINE_29 = { why: 'because', leftOut: [],
  slices: [1, 2].map((n) => ({ ...slice(n), requirements: OWNED.filter((_, i) => i % 2 === n - 1) })),
  agreed: IDS.map((id, i) => ({ id, text: `People see part ${i + 1}` })) };
/** The check of the 29: it held every owned one, on the last run's branch tip (`sha`), so the Verifier reads clean. */
const check29 = (pipelineId, sha) => ({ ...CHECK, head: { pipelineId }, headSha: sha, result: { ...CHECK.result, held: OWNED } });
/** The project as a git repository whose two run branches sit on one commit: the check's head is the last run's tip. */
function gitProject(dir, ids) {
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  git('init', '-q', '-b', 'main');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base');
  for (const id of ids) git('branch', `feat/${id}`);
  return git('rev-parse', `feat/${ids[1]}`);
}
const KINDS_29 = Object.fromEntries(DROPPED.map((id) => [id, { kind: 'confirmed', role: 'product' }]));
const ACCEPTANCE_29 = DROPPED.map((id) => ({ id, mark: 'dropped', reason: 'out of scope for this feature', by: 'ann', at: AT }));
/** The figures measure.mjs would record for it: the outcome line reads its gaps and changes; met comes from the ledger. */
const FIGURES_29 = { care: 'balanced', runs: 2, costPerStep: {}, cost: { shaping: 0, building: 0, total: 0 },
  requirementsMet: { met: MET, total: TOTAL }, gapsAtEnd: 0, reviewFindings: 0, firstPassRate: null, fixRounds: 0, changesAfterShip: 0 };

let seq = 0;

/**
 * A ready-to-ship feature of two done runs whose latest check holds the three answered notes. `marked` sets the origin
 * run's marker; `flag` is the shaperSmallRuns flag at creation. The golden creates both cases with the flag off, so
 * neither gets an Effort record. `flag` and `marked` both true (the criteria words guard): the feature is created with
 * the flag on (its Effort record), its ledger reads 16 of 29 met and its figures are recorded, so the PR body carries
 * the Effort outcome line.
 */
export async function seedFeature({ marked = false, flag = false } = {}) {
  const project = mkdtempSync(join(tmpdir(), 'worca-pr-text-golden-proj-'));
  const ids = [`goldrun${++seq}`, `goldrun${++seq}`];
  for (const id of ids) {
    seedPipelineRow({ id, projectKey: projectKey(project), status: 'done', title: 'Golden run', startedAt: AT, updatedAt: AT,
      branch: { source: 'main', feature: `feat/${id}` } });
  }
  if (marked) getDb().prepare('UPDATE pipelines SET shape_stats = ? WHERE id = ?').run(JSON.stringify({ smallRuns: true }), ids[0]);
  const full = marked && flag;
  const sha = full ? gitProject(project, ids) : null;
  const { id } = await withFlag(flag, () => createSliceFeature({ pipelineId: ids[0], projectDir: project, title: 'Feature gold',
    outline: full ? OUTLINE_29 : OUTLINE, perspectives: ['product'], workflowId: 'wf_shape', startedBy: 'ann',
    ...(full ? { requirementKinds: KINDS_29 } : {}) }));
  const { ticket_id: ticket } = getDb().prepare('SELECT ticket_id FROM shape_feature_slices WHERE feature_id = ? AND idx = 2').get(id);
  getDb().prepare("UPDATE scheduled_runs SET status = 'fired', pipeline_id = ? WHERE id = ?").run(ids[1], ticket);
  const outline = JSON.parse(getDb().prepare('SELECT outline FROM shape_features WHERE id = ?').get(id).outline);
  getDb().prepare('UPDATE shape_features SET outline = ? WHERE id = ?')
    .run(JSON.stringify({ ...outline, ...(full ? { acceptance: ACCEPTANCE_29 } : {}), verify: { checks: [full ? check29(ids[1], sha) : CHECK] } }), id);
  if (full) {
    getDb().prepare('INSERT INTO shape_feature_figures (feature_id, care, figures, recorded_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, FIGURES_29.care, JSON.stringify(FIGURES_29), AT, AT);
  }
  return { id, ids, project };
}

/** Run ids, the feature id and the temp project's key differ per run of a file: each reads as a fixed name. */
export function stableOf({ id, ids, project }) {
  const names = [[id, '<feature>'], [ids[0], '<run-1>'], [ids[1], '<run-2>'], [projectKey(project), '<project>'], [project, '<project-dir>']];
  return (value) => {
    let s = JSON.stringify(value ?? null);
    for (const [from, to] of names) s = s.split(from).join(to);
    return JSON.parse(s);
  };
}

/** The text the finisher logs while the notes hold the one pull request, and the outcome it records. Only the checks
 *  that stop either case before the hold are replaced (`over`); everything else it reads is the real feature. */
export async function holdText(id, flag, over) {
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

/** Every text of `fx` with the flag `flag`: the one PR body, a slice PR's preamble and body refresh, the finisher's hold
 *  text (its deps `finisherDeps`), the issue body of the first run and the feature log's records. */
export async function textsOf(fx, flag, finisherDeps) {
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
