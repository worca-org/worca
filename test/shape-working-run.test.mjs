// test/shape-working-run.test.mjs — Shaper small runs, slice 7 (R-arch-1, R-qa-2): the one description of a working run
// (src/shared/shape/working-run.mjs), stage then detail, and the guard that walks every working step of the slice
// graph: the stage word is the stage bar's, the run page agrees, and a row beside a bar never repeats the bar in words.
import { test, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { runProgress, STAGE_LABEL } from '../src/shared/run-progress.mjs';
import { liveRoleRows } from '../src/shared/shape/role-review.mjs';
import * as runAgents from '../src/shared/shape/run-agents.mjs';
import { memberStatusOf } from '../src/shared/shape/run-status.mjs';
import { buildRunsModel, groupRow, renderRunsList } from '../ui/public/runs-list.mjs';
import { paintStateLine, sliceHeadModel } from '../ui/public/run-status-card.mjs';
import { AGENT_NODES, WALK, NOW, workingGroup, historyOf, snapOf, runState, row } from './helpers/shape-working-states.mjs';
import { cardHost, pageHost, pageStatus, runPageStatus } from './helpers/shape-surfaces.mjs';
import { featureOf } from './helpers/shape-overview-card.mjs';

useTempHome(after, 'worca-shape-working-run-');
const trackDom = useDomRelease(afterEach);
const doc = () => trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
/** The module under test, loaded per test: each test fails on its own while it is missing. */
const load = () => import('../src/shared/shape/working-run.mjs');

/** One input in the module's whole shape. */
const input = (stage, step, { fixing = null, fixingBy = [], roleRound = null, ...over } = {}) => ({
  stage, step, detail: { fixing, fixingBy, roleRound }, held: false, verifierRound: null, form: 'technical',
  run: { index: 9, title: 'Retry logic' }, ...over,
});

// ── the module's contract ──────────────────────────────────────────────────
test('WORKING_STAGES is plan, build, review', async () => {
  const { WORKING_STAGES } = await load();
  assert.deepEqual([...WORKING_STAGES], ['plan', 'build', 'review']);
});

test('describeWorkingRun returns stage, stageLabel, detail, line, featureLine and sentence', async () => {
  const { describeWorkingRun } = await load();
  assert.deepEqual(describeWorkingRun(input('review', 'n_impl', { fixing: 1, fixingBy: ['Correctness'] })), {
    stage: 'review', stageLabel: 'Review', detail: 'fixing 1 finding', line: 'Review · fixing 1 finding',
    featureLine: 'Run 9 · Review · fixing 1 finding', sentence: 'Fixing 1 finding from Correctness',
  });
  assert.equal(describeWorkingRun({ stage: 'review', step: 'n_impl', detail: { fixing: 1 } }).line, 'Review · fixing 1 finding',
    'the stage, step and count are enough');
});

test('the detail table: what each step does, under its stage; no word the stage bar already says', async () => {
  const { describeWorkingRun } = await load();
  const rows = [
    ['plan', 'n_clarify', {}, 'Plan'],
    ['plan', 'n_plan', {}, 'Plan · writing the plan'],
    ['plan', 'n_refine', {}, 'Plan · writing the plan'],
    ['plan', 'n_refine', { fixing: 1 }, 'Plan · fixing 1 finding'],
    ['plan', 'n_refine', { fixing: 3 }, 'Plan · fixing 3 findings'],
    ['plan', 'n_roles', {}, 'Plan · reviewing the plan'],
    ['plan', 'n_roles', { roleRound: 1 }, 'Plan · reviewing the plan'],
    ['plan', 'n_roles', { roleRound: 2 }, 'Plan · reviewing the plan, round 2'],
    ['plan', null, {}, 'Plan'],                                    // a handoff frame
    ['build', 'n_tests', {}, 'Build · writing tests'],
    ['build', 'n_impl', {}, 'Build'],
    ['build', null, {}, 'Build'],
    ['review', 'n_impl', { fixing: 1 }, 'Review · fixing 1 finding'],
    ['review', 'n_impl', { fixing: 2 }, 'Review · fixing 2 findings'],
    ['review', 'n_impl', {}, 'Review · fixing'],                   // the count is unknown
    ['review', 'n_tests', {}, 'Review · fixing'],                  // a node of an earlier stage runs
    ['review', 'n_review', {}, 'Review'],
    ['review', 'n_check', {}, 'Review'],
    ['review', 'n_webui', {}, 'Review'],
    ['review', null, {}, 'Review'],
  ];
  for (const [stage, step, detail, line] of rows) {
    const out = describeWorkingRun(input(stage, step, detail));
    const where = `${stage} ${step} ${JSON.stringify(detail)}`;
    assert.equal(out.line, line, where);
    assert.equal(out.stageLabel, STAGE_LABEL[stage], where);
    assert.equal(out.detail ? `${out.stageLabel} · ${out.detail}` : out.stageLabel, out.line, `${where}: stage leads`);
  }
});

test('a held run, a Verifier round below 1 and a stage that is not working return null: the caller keeps today\'s words (s8)', async () => {
  const { describeWorkingRun } = await load();
  const ok = input('review', 'n_impl', { fixing: 1 });
  assert.ok(describeWorkingRun(ok), 'the positive control');
  assert.equal(describeWorkingRun({ ...ok, held: true }), null, 'held');
  for (const verifierRound of [0, -1]) assert.equal(describeWorkingRun({ ...ok, verifierRound }), null, `round ${verifierRound}`);
  assert.ok(describeWorkingRun({ ...ok, held: 'yes' }), 'only held === true holds');
  assert.ok(describeWorkingRun({ ...ok, verifierRound: '1' }), 'only an integer round');
  for (const stage of ['ready', 'done', null, undefined, '']) assert.equal(describeWorkingRun({ ...ok, stage }), null, String(stage));
  for (const bad of [null, undefined, 'review', 7]) assert.equal(describeWorkingRun(bad), null, String(bad));
});

// ── slice 9 (G7): the Verifier branch, one checking sentence with its round ────────────────────────────────────────
const CHECKING = 'The Verifier is checking the result against the story criteria';

test('s9 VERIFIER_CHECKING is the one checking sentence', async () => {
  const { VERIFIER_CHECKING } = await load();
  assert.equal(VERIFIER_CHECKING, CHECKING);
});

test('s9 verifierRoundText: the round, from round 2 the fix runs of the round before; unknown or 0: the round alone', async () => {
  const { verifierRoundText } = await load();
  assert.equal(typeof verifierRoundText, 'function', 'working-run.mjs exports verifierRoundText');
  for (const [round, fixRuns, text] of [
    [1, 0, 'round 1'], [1, null, 'round 1'], [1, 4, 'round 1'], [2, 4, 'round 2 · after 4 fix runs'], [2, 1, 'round 2 · after 1 fix run'],
    [3, 2, 'round 3 · after 2 fix runs'], [2, 0, 'round 2'], [2, null, 'round 2'], [2, undefined, 'round 2'], [2, -1, 'round 2'],
    [2, 1.5, 'round 2'], [2, '4', 'round 2']]) {
    assert.equal(verifierRoundText(round, fixRuns), text, `${round} ${fixRuns}`);
  }
  for (const round of [0, -1, 1.5, '1', null, undefined]) assert.equal(verifierRoundText(round, 4), null, `round ${round}`);
});

test('s9 R-po-6: a Verifier round reads the checking sentence and its round, the same in plain and technical wording', async () => {
  const { describeWorkingRun } = await load();
  const one = describeWorkingRun({ verifierRound: 1 });
  assert.deepEqual(one, { stage: 'verify', stageLabel: 'Verifier', detail: 'round 1', line: `${CHECKING} · round 1`,
    featureLine: `${CHECKING} · round 1`, sentence: CHECKING });
  const two = describeWorkingRun({ verifierRound: 2, fixRuns: 4, form: 'technical', run: { index: 9, title: 'Retry logic' } });
  assert.deepEqual([two.detail, two.line, two.featureLine, two.sentence],
    ['round 2 · after 4 fix runs', `${CHECKING} · round 2 · after 4 fix runs`, `${CHECKING} · round 2 · after 4 fix runs`, CHECKING]);
  assert.deepEqual(describeWorkingRun({ verifierRound: 2, fixRuns: 4, form: 'plain', run: { index: 9, title: 'Retry logic' } }), two,
    'no run number, no title, no id: both wordings alike');
  assert.equal(describeWorkingRun({ verifierRound: 2, fixRuns: 0 }).line, `${CHECKING} · round 2`);
  assert.equal(describeWorkingRun({ verifierRound: 2, fixRuns: 1 }).line, `${CHECKING} · round 2 · after 1 fix run`);
  assert.equal(describeWorkingRun({ verifierRound: 3, fixRuns: 2 }).line, `${CHECKING} · round 3 · after 2 fix runs`);
});

test('s9 the Verifier branch needs no stage, wins over one, and a held run still returns null', async () => {
  const { describeWorkingRun } = await load();
  const ok = input('review', 'n_impl', { fixing: 1, verifierRound: 2 });
  assert.equal(describeWorkingRun(ok)?.line, `${CHECKING} · round 2`);
  assert.equal(describeWorkingRun({ ...ok, held: true }), null, 'held wins');
});

test('describeWorkingRun never throws on a partial input', async () => {
  const { describeWorkingRun } = await load();
  for (const partial of [{}, { stage: 'plan' }, { stage: 'plan', detail: null, run: null }, { stage: 'review', step: 'n_impl' }]) {
    assert.doesNotThrow(() => describeWorkingRun(partial), JSON.stringify(partial));
  }
  assert.equal(describeWorkingRun({ stage: 'plan' }).line, 'Plan');
  assert.equal(describeWorkingRun({ stage: 'plan' }).featureLine, 'Plan', 'no run index: the line alone');
});

test('the two forms: the technical feature line names the run number, the plain one its title', async () => {
  const { describeWorkingRun } = await load();
  const at = (over) => describeWorkingRun({ ...input('review', 'n_impl', { fixing: 1 }), ...over });
  assert.equal(at({}).featureLine, 'Run 9 · Review · fixing 1 finding');
  assert.equal(at({ run: { index: null, title: 'Retry logic' } }).featureLine, 'Review · fixing 1 finding');
  assert.equal(at({ form: 'plain' }).featureLine, 'Retry logic · Review · fixing 1 finding');
  assert.equal(at({ form: 'plain', run: { index: 9, title: '' } }).featureLine, 'Review · fixing 1 finding');
  assert.equal(at({ form: 'plain' }).detail, at({}).detail, 'the detail is the same in both forms');
  assert.equal(at({ form: 'plain' }).line, at({}).line);
});

test('the sentence: the run page\'s fuller wording, from the same count', async () => {
  const { describeWorkingRun } = await load();
  const sentence = (stage, step, detail) => describeWorkingRun(input(stage, step, detail)).sentence;
  assert.equal(sentence('plan', 'n_refine', { fixing: 2, fixingBy: ['UX', 'Architect'] }), 'Fixing 2 findings from UX and Architect');
  assert.equal(sentence('plan', 'n_refine', { fixing: 3, fixingBy: ['UX', 'Architect', 'QA'] }), 'Fixing 3 findings from UX, Architect and QA');
  assert.equal(sentence('review', 'n_impl', { fixing: 1, fixingBy: ['Correctness'] }), 'Fixing 1 finding from Correctness');
  assert.equal(sentence('build', 'n_tests', {}), 'Writing tests');
  assert.equal(sentence('review', 'n_impl', {}), 'Fixing');
  assert.equal(sentence('build', 'n_impl', {}), '');
});

test('R-arch-6: the module imports only run-progress.mjs and builds no markup', () => {
  const src = readFileSync(new URL('../src/shared/shape/working-run.mjs', import.meta.url), 'utf8');
  const froms = [...src.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(froms)], ['../run-progress.mjs']);
  assert.doesNotMatch(src, /\bdocument\b|createElement|innerHTML/);
});

// ── the adapter from the snapshot (run-agents.mjs) ─────────────────────────
test('STEP_STAGE names each slice-graph agent node\'s progressStage, as agents/*.meta.json declare it', () => {
  assert.ok(runAgents.STEP_STAGE, 'run-agents.mjs exports STEP_STAGE');
  assert.ok(AGENT_NODES.length >= 9, 'the slice graph\'s agent nodes');
  assert.deepEqual({ ...runAgents.STEP_STAGE }, Object.fromEntries(AGENT_NODES.map((n) => [n.id, n.progressStage])));
});

test('runWorking describes a snapshot in the form, run number and title it is given', () => {
  const snap = snapOf(WALK.find((w) => w.name === 'review fix').state);
  assert.equal(runAgents.runWorking(snap).line, 'Review · fixing 1 finding');
  assert.equal(runAgents.runWorking(snap).sentence, 'Fixing 1 finding from Correctness');
  assert.equal(runAgents.runWorking(snap, { index: 9 }).featureLine, 'Run 9 · Review · fixing 1 finding');
  assert.equal(runAgents.runWorking(snap, { form: 'plain', index: 9, title: 'Retry logic' }).featureLine, 'Retry logic · Review · fixing 1 finding');
});

test('runWorking is null for a held run: paused, asking, failed or stopped', () => {
  const snap = snapOf(WALK.find((w) => w.name === 'review fix').state);
  assert.ok(runAgents.runWorking(snap), 'the positive control');
  for (const status of ['paused', 'error', 'stopped', 'interrupted']) assert.equal(runAgents.runWorking({ ...snap, status }), null, status);
  assert.equal(runAgents.runWorking({ ...snap, pendingQuestion: { id: 'q', kind: 'plan' } }), null, 'asking');
});

// ── R-qa-2: the guard walk ─────────────────────────────────────────────────
const NEVER_A_DETAIL = new Set(['building', 'planning', 'reviewing', 'done', ...Object.values(STAGE_LABEL)]);
/** What a barred row may never show: a stage word, `building` or `done`. */
const BAR_SAYS = /\b(?:Plan|Build|Review|Ready)\b|\bbuilding\b|\bdone\b/;

/** The Runs list, the feature open, over one marked feature group. */
function runsList(d, group, over = {}) {
  const host = d.createElement('div');
  host.append(...renderRunsList(d, buildRunsModel({ history: historyOf(group), groups: [group],
    toggled: new Map([[`chain:${group.id}`, true]]), now: NOW, ...over })));
  return host;
}
/** The live run's member row in the Runs list: its sub-line, its bar and every title outside the bar. */
function barredRow(group) {
  const host = runsList(doc(), group);
  const item = [...host.querySelectorAll('.runs-item[data-level="member"]')]
    .find((i) => i.querySelector(':scope > a.runs-row > .runs-row-title').textContent.startsWith('9 · '));
  assert.ok(item, 'run 9 has a member row');
  const bar = item.querySelector(':scope > a.runs-row > .runs-stage');
  const titles = [item, ...item.querySelectorAll('*')].filter((e) => !e.closest('.runs-stage'))
    .map((e) => e.getAttribute('title')).filter(Boolean);
  return { item, bar, sub: item.querySelector(':scope > a.runs-row > .runs-row-sub')?.textContent ?? '', titles };
}
/** The bar-less Chat card row of the same run. */
function cardWord(group) {
  const slices = group.members.map((m) => m.slice);
  const snaps = new Map(group.members.filter((m) => m.snap).map((m) => [m.pipelineId, m.snap]));
  const host = cardHost(doc(), slices, snaps);
  const word = host.root.querySelector('.run-member[data-key="p9"] .run-member-state')?.textContent ?? null;
  host.dispose();
  return word;
}
/** The run page head of run 9, painted as paintRunHead paints it: the card head and the header's state line. */
function runPage(group) {
  const members = groupRow(group, { now: NOW }).members;
  const member = members.find((m) => m.position === 9);
  const work = runAgents.runWorking(member.snap);
  const head = runPageStatus(doc(), member, members, work);
  const line = doc().createElement('div');
  paintStateLine(line, sliceHeadModel(member.model, memberStatusOf(members, { working: true })(member), work), { stageBar: true });
  return { head, line: line.dataset.text, members };
}

test('R-qa-2: the walk covers every agent node of the slice graph', () => {
  const walked = new Set(WALK.flatMap((w) => w.state.active.map((a) => a.nodeId)));
  assert.deepEqual(AGENT_NODES.map((n) => n.id).filter((id) => !walked.has(id)), []);
});

for (const w of WALK) {
  test(`R-qa-2 ${w.name}: the stage word is the bar's, on every surface`, () => {
    const progress = runProgress(w.state);
    const snap = snapOf(w.state);
    const work = runAgents.runWorking(snap);
    assert.equal(work.stageLabel, progress.label, 'the description\'s stage is the bar\'s');
    const { stageProgress, ...bare } = snap;
    assert.ok(stageProgress, 'the fixture has a stage bar');
    assert.equal(runAgents.runWorking(bare).stageLabel, progress.label, 'without stageProgress: from the ledger');
    assert.equal(work.line, w.line);
    assert.ok(!NEVER_A_DETAIL.has(work.detail), `the detail "${work.detail}"`);

    const group = workingGroup(w.state);
    // Beside the bar: the detail only, or no word.
    const barred = barredRow(group);
    assert.ok(barred.bar, 'the member row draws its stage bar');
    assert.equal(barred.sub, work.detail, 'the barred row says the detail alone');
    assert.doesNotMatch(barred.sub, BAR_SAYS);
    assert.ok(barred.titles.some((t) => t.includes(w.line)), `a title keeps "${w.line}": ${JSON.stringify(barred.titles)}`);
    // No bar: the stage leads.
    for (const [name, word] of [['Chat card', cardWord(group)], ['Runs tab', pageStatus(doc(), groupRow(group, { now: NOW }).members).get(9).word]]) {
      assert.ok(String(word).startsWith(progress.label), `${name}: "${word}" starts with ${progress.label}`);
      assert.equal(word, w.line, name);
    }
    // The run page agrees.
    const page = runPage(group);
    assert.equal(page.head.word, progress.label, 'the run page head\'s word');
    const [head, ...rest] = page.line.split(' · ');
    assert.equal(head, progress.label, 'the header\'s state line');
    assert.ok(!rest.includes(progress.label), `the stage is said once: "${page.line}"`);
    if (work.detail) assert.equal(page.line, `${progress.label} · ${work.detail}`);
    assert.doesNotMatch(page.line, /\bbuilding\b/);
    // On a fix step the row and the Refine line read one count.
    if (w.refine !== undefined) {
      const refine = liveRoleRows(w.state, { stage: progress.stage })?.refine || '';
      assert.equal(refine, w.refine || '');
      if (w.refine) assert.equal(work.detail.match(/\d+/)[0], refine.match(/\d+/)[0], 'the same count');
    }
  });
}

test('R-qa-2 the review fix never reads "building" while the bar is on Review', () => {
  const fix = WALK.find((w) => w.name === 'review fix');
  assert.equal(runProgress(fix.state).label, 'Review', 'the bar is on Review');
  const group = workingGroup(fix.state);
  const barred = barredRow(group);
  assert.equal(barred.sub, 'fixing 1 finding');
  assert.equal(cardWord(group), 'Review · fixing 1 finding');
  for (const text of [barred.sub, cardWord(group), runPage(group).line]) assert.doesNotMatch(text, /building/);
});

// The requirement's own example, in one place. Beside its stage bar a row says the detail alone (the owner's rule: a
// row never says in words what its bar says); a row with no bar says stage and detail.
test('R-po-5 example: run 9 fixing a review finding reads "Review · fixing 1 finding" on its row and "Run 9 · Review · fixing 1 finding" on the feature row; its run page says "Fixing 1 finding from Correctness"; nothing says "building"', () => {
  const fix = WALK.find((w) => w.name === 'review fix');
  const group = workingGroup(fix.state);
  const barred = barredRow(group);
  assert.equal(barred.sub, 'fixing 1 finding', 'beside its bar');
  assert.ok(barred.titles.some((t) => t.includes('Review · fixing 1 finding')), 'the row\'s title keeps the stage');
  assert.equal(cardWord(group), 'Review · fixing 1 finding', 'the row with no bar');
  assert.equal(pageStatus(doc(), groupRow(group, { now: NOW }).members).get(9).word, 'Review · fixing 1 finding');
  const featureRow = runsList(doc(), group).querySelector('.runs-item[data-row-key="chain:feat_1"] > a.runs-row > .runs-row-sub');
  assert.equal(featureRow.textContent, 'Run 9 · Review · fixing 1 finding', 'the feature row');
  assert.equal(liveRoleRows(fix.state, { stage: 'review' })?.refine, 'Fixing 1 finding from Correctness', 'the run page\'s line');
  for (const text of [barred.sub, ...barred.titles, cardWord(group), featureRow.textContent, runPage(group).line]) assert.doesNotMatch(text, /building/i);
});

// The same example once a role on the Overview card narrows the runs table: the role's ids, then the row's own words.
test('R-po-5 example, narrowed to a role: run 9\'s row reads "R-ux-9 · Review · fixing 1 finding"; nothing in the table says "building" or "built"', () => {
  const fix = WALK.find((w) => w.name === 'review fix');
  const members = groupRow(workingGroup(fix.state), { now: NOW }).members;
  const runs = members.map((_, i) => (i < 8 ? 'done' : i === 8 ? 'working' : 'scheduled'));
  const feature = featureOf({ runs, ledger: [{ id: 'R-ux-8', run: 8, built: true }, { id: 'R-ux-9', run: 9 }],
    slices: runs.map((_, i) => ({ requirements: { ids: i === 7 || i === 8 ? [`R-ux-${i + 1}`] : [] } })) });
  const host = pageHost(doc(), members, { feature });
  const design = host.root.querySelector('.gpage-card > .gpage-labels button.ov-role[data-role="design"]');
  assert.ok(design, 'the Design role button');
  design.click();
  const table = host.root.querySelector('.gpage-runs');
  assert.deepEqual([...table.querySelectorAll('.run-member')].map((li) => [li.querySelector('.run-member-num').textContent,
    li.querySelector('.run-member-state')?.textContent]), [['8', 'R-ux-8'], ['9', 'R-ux-9 · Review · fixing 1 finding']]);
  const said = [table.textContent, ...[...table.querySelectorAll('[title], [aria-label]')]
    .flatMap((e) => [e.getAttribute('title') || '', e.getAttribute('aria-label') || ''])];
  for (const text of said) assert.doesNotMatch(text, /\bbuil(t|ding)\b/i);
  host.dispose();
});

test('a bar ahead of the snapshot (the list\'s memo on Review, the snapshot in Build): the barred row shows the detail alone', () => {
  for (const [state, detail] of [[runState({ done: ['n_clarify', 'n_plan', 'n_roles', 'n_refine'], active: ['n_tests'] }), 'writing tests'],
    [runState({ done: ['n_clarify', 'n_plan', 'n_roles', 'n_refine', row('n_tests')], active: ['n_impl'] }), '']]) {
    const group = workingGroup(state, { memo: { fraction: 0.6, stage: 2 } });
    assert.equal(groupRow(group, { now: NOW }).members[8].model.progress.label, 'Review', 'the fixture: the bar is ahead');
    assert.equal(group.members[8].snap.stageProgress.label, 'Build', 'the fixture: the snapshot is in Build');
    const barred = barredRow(group);
    assert.ok(barred.bar);
    assert.equal(barred.sub, detail);
  }
});
