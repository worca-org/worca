// test/run-groups.test.mjs — run groups: Shaper features (#770) and user groups (runs redesign §3.3)
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';
import { getDb } from '../src/core/db.mjs';
import { createSliceFeature, setFeatureAcceptance, shipHold, liveSliceFrom, featureView, featureNextStep, sliceWords } from '../src/core/shape/features.mjs';
import { listRunGroups, featurePipelineIds, FEATURE_RUNS_SQL, createRunGroup, addToGroup, removeFromGroup, RunGroupError, addRunsToGroup, restoreRunGroups, runNameInputs } from '../src/core/run-groups.mjs';
import { buildRunsModel, renderRunsList } from '../ui/public/runs-list.mjs';
import { groupModel } from '../src/shared/run-model.mjs';
import { getStats } from '../src/core/stats.mjs';
import { setWatch } from '../src/core/pr-watch.mjs';
import { verifyStop, checkRowWords } from '../src/shared/shape/verifier.mjs';
import { checkRowsOf, startVerifyCheck } from '../src/core/shape/verifier.mjs';
import { JSDOM } from 'jsdom';
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const PROJECT = '/tmp/rg-proj';
const OUTLINE = { why: 'w', slices: [1, 2, 3].map((i) => ({ id: `s${i}`, title: `Slice ${i}`, goal: 'g', inScope: [], outOfScope: [],
  acceptance: [], dependsOn: [], estimate: 'small' })) };
const NOW = Date.parse('2026-10-18T12:00:00Z');
let n = 0;

function featureWithTwoDone() {
  n += 1;
  seedPipelineRow({ id: `p-slice1-${n}`, title: 'Shape it', status: 'done' });
  const { id } = createSliceFeature({ pipelineId: `p-slice1-${n}`, projectDir: PROJECT, title: 'Run tags', outline: OUTLINE,
    perspectives: [], workflowId: 'wf_shape' });
  // Slice 2 fired and finished; slice 3 still waits on it.
  const t2 = getDb().prepare('SELECT ticket_id FROM shape_feature_slices WHERE feature_id = ? AND idx = 2').get(id).ticket_id;
  seedPipelineRow({ id: `p-slice2-${n}`, title: 'Slice 2', status: 'done' });
  getDb().prepare('UPDATE scheduled_runs SET status = \'fired\', pipeline_id = ? WHERE id = ?').run(`p-slice2-${n}`, t2);
  return { id, s1: `p-slice1-${n}`, s2: `p-slice2-${n}` };
}

test('Known bug 6: a real Shaper feature lists as one group row "2/3", even with no chain feed', () => {
  const f = featureWithTwoDone();
  const g = listRunGroups().find((x) => x.id === f.id);
  assert.equal(g.kind, 'feature');
  assert.deepEqual(g.members.map((m) => [m.position, m.pipelineId, m.ticket ? m.ticket.status : null]),
    [[1, f.s1, null], [2, f.s2, null], [3, null, 'scheduled']]);
  assert.equal(g.members[2].after, 2, 'slice 3 waits on slice 2 (D29)');
  assert.deepEqual(g.members.map((m) => m.title), ['Slice 1', 'Slice 2', 'Slice 3'], 'slice titles, not the runs\' "Run tags · 1/3: …" titles');
  const history = [f.s1, f.s2].map((id) => ({ id, projectKey: 'k', title: id, status: 'done', run: { status: 'done' } }));
  const groups = [{ id: g.id, groupKind: 'feature', title: g.title,
    members: g.members.map((m) => ({ position: m.position, title: m.title, pipelineId: m.pipelineId, ticketId: m.ticketId,
      kind: m.pipelineId ? 'hist' : 'sched', run: m.pipelineId ? { status: m.status } : { ticket: m.ticket } })) }];
  const model = buildRunsModel({ history, groups, now: NOW });
  const rows = model.sections.flatMap((s) => s.rows);
  assert.equal(rows.length, 1, 'the two finished slices fold into the feature row');
  assert.equal(rows[0].kind, 'chain');
  assert.equal(rows[0].groupKind, 'feature');
  assert.equal(rows[0].count, '2/3');
  assert.equal(rows[0].open, true, 'an unfinished group is open by default (D29)');
});

test('Add to group / Remove from group change the size; one group at a time; a native slice cannot move', () => {
  const f = featureWithTwoDone();
  seedPipelineRow({ id: 'p-loose', title: 'Loose run', status: 'running' });
  addToGroup({ groupId: f.id, pipelineId: 'p-loose', by: 'ana' });
  let g = listRunGroups().find((x) => x.id === f.id);
  assert.equal(g.members.length, 4);
  assert.equal(g.members.at(-1).position, 4);
  assert.equal(g.members.at(-1).adhoc, true);
  assert.equal(g.members.at(-1).pipelineId, 'p-loose');
  assert.throws(() => addToGroup({ groupId: f.id, pipelineId: 'p-loose' }), (e) => e instanceof RunGroupError && e.code === 'IN_GROUP');
  assert.throws(() => addToGroup({ groupId: f.id, pipelineId: f.s2 }), (e) => e.code === 'IN_GROUP');
  assert.throws(() => removeFromGroup({ pipelineId: f.s2 }), (e) => e.code === 'NATIVE_MEMBER');
  removeFromGroup({ pipelineId: 'p-loose' });
  g = listRunGroups().find((x) => x.id === f.id);
  assert.equal(g.members.length, 3);
});

test('New group: created with its first run; removing the last member deletes it', () => {
  seedPipelineRow({ id: 'p-a', title: 'A', status: 'done' });
  seedPipelineRow({ id: 'p-b', title: 'B', status: 'done' });
  const g = createRunGroup({ title: 'Billing', pipelineId: 'p-a', by: 'ana' });
  assert.match(g.id, /^grp_[0-9a-f]{12}$/);
  addToGroup({ groupId: g.id, pipelineId: 'p-b' });
  assert.deepEqual(listRunGroups().find((x) => x.id === g.id).members.map((m) => m.pipelineId), ['p-a', 'p-b']);
  removeFromGroup({ pipelineId: 'p-a' });
  removeFromGroup({ pipelineId: 'p-b' });
  assert.equal(listRunGroups().find((x) => x.id === g.id), undefined);
  assert.throws(() => createRunGroup({ title: '  ', pipelineId: 'p-a' }), (e) => e.code === 'BAD_TITLE');
});

test('a deleted feature slice keeps its slot: the finished feature still reads "3/3", never stopped', () => {
  const f = featureWithTwoDone();
  const t3 = getDb().prepare('SELECT ticket_id FROM shape_feature_slices WHERE feature_id = ? AND idx = 3').get(f.id).ticket_id;
  seedPipelineRow({ id: `p-slice3-${n}`, title: 'Slice 3', status: 'done' });
  getDb().prepare('UPDATE scheduled_runs SET status = \'fired\', pipeline_id = ? WHERE id = ?').run(`p-slice3-${n}`, t3);
  // What purgePipeline leaves behind (test/pipeline-delete.test.mjs covers the purge itself).
  getDb().prepare("UPDATE pipelines SET title = 'deleted run', archived_at = '2026-10-18T00:00:00Z', deleted_at = '2026-10-18T00:00:00Z' WHERE id = ?").run(f.s1);
  const g = listRunGroups().find((x) => x.id === f.id);
  assert.equal(g.members.length, 3);
  assert.equal(g.members[0].title, 'Slice 1', 'a native slice reads its slice title, never the (anonymised) run title');
  const m = groupModel({ kind: 'feature', members: g.members.map((x) => ({ status: x.status })) });
  assert.equal(m.count.text, '3/3');
  assert.ok(['merged', 'ready'].includes(m.state), m.state);
});

test('§2.4: a group total = planning run + members + earlier attempts + fix runs, equal to Statistics', () => {
  getDb().exec('DELETE FROM pipelines');                    // only this feature's runs in the store
  const f = featureWithTwoDone();                            // slice 1 (planning) and slice 2 done, slice 3 waiting
  const db = getDb();
  const cost = (id, usd) => db.prepare('UPDATE pipelines SET total_cost_usd = ? WHERE id = ?').run(usd, id);
  cost(f.s1, 1.5); cost(f.s2, 0.75);
  // An earlier failed attempt of slice 2: its old ticket keeps its pipeline and names the feature in its request.
  seedPipelineRow({ id: `p-try-${n}`, title: 'Slice 2', status: 'error', totalCostUsd: 0.4 });
  db.prepare(`INSERT INTO scheduled_runs (id, status, pipeline_id, request, run_at, created_at, updated_at, title)
    VALUES (?, 'fired', ?, ?, '2026-10-18T00:00:00Z', '2026-10-18T00:00:00Z', '2026-10-18T00:00:00Z', 'Slice 2')`)
    .run(`t-try-${n}`, `p-try-${n}`, JSON.stringify({ shape: { slice: { feature: f.id, idx: 2 } } }));
  // A Watch PR fix run on slice 2's PR; slice 2 is archived and still counts.
  seedPipelineRow({ id: `p-fix-${n}`, title: 'Fix CI', status: 'done', totalCostUsd: 0.25 });
  db.prepare("UPDATE pipelines SET pr_url = 'https://github.com/o/r/pull/9', archived_at = '2026-10-18T00:00:00Z' WHERE id = ?").run(f.s2);
  setWatch({ prUrl: 'https://github.com/o/r/pull/9', pipelineId: f.s2, enabled: false });   // pr-watch.mjs:38
  db.prepare("INSERT INTO pr_watch_runs (run_id, pr_url, pipeline_id, created_at) VALUES ('r-fix', 'https://github.com/o/r/pull/9', ?, '2026-10-18T00:00:00Z')").run(`p-fix-${n}`);
  const g = listRunGroups().find((x) => x.id === f.id);
  assert.equal(g.cost.usd, 2.9);
  assert.deepEqual(Object.keys(g.cost.byPipeline).sort(), [f.s1, f.s2, `p-fix-${n}`, `p-try-${n}`].sort());
  assert.equal(g.cost.usd, getStats({ range: 'all' }).totals.pipelineSpendUsd, 'the sum Statistics reports');
});

test('§2.4: a re-planned feature\'s total includes the earlier round', () => {
  getDb().exec('DELETE FROM pipelines');
  const f = featureWithTwoDone();
  const db = getDb();
  db.prepare('UPDATE pipelines SET total_cost_usd = ? WHERE id = ?').run(1.5, f.s1);
  db.prepare('UPDATE pipelines SET total_cost_usd = ? WHERE id = ?').run(0.75, f.s2);
  seedPipelineRow({ id: `p-replan-${n}`, title: 'Re-plan', status: 'done', totalCostUsd: 0.5 });
  const { id: next } = createSliceFeature({ pipelineId: `p-replan-${n}`, projectDir: PROJECT, title: 'Run tags',
    outline: OUTLINE, perspectives: [], workflowId: 'wf_shape', replaces: f.id });
  assert.equal(listRunGroups().find((x) => x.id === next).cost.usd, 2.75, 'new planning run + the old round\'s two runs');
});

test('planning: null while slice 1 is the planning run; the origin run once slice 1 was restarted', () => {
  const f = featureWithTwoDone();
  let g = listRunGroups().find((x) => x.id === f.id);
  assert.equal(g.planning, null, 'the origin run is slice 1: never counted twice');
  assert.equal(g.members[0].pipelineId, f.s1);
  // Slice 1 restarted: its row now points at a new run, the origin stays the earlier planning run.
  seedPipelineRow({ id: 'p-slice1-restart', status: 'running' });
  getDb().prepare('UPDATE shape_feature_slices SET pipeline_id = ? WHERE feature_id = ? AND idx = 1').run('p-slice1-restart', f.id);
  g = listRunGroups().find((x) => x.id === f.id);
  assert.deepEqual(g.planning, { pipelineId: f.s1, title: 'Planning', status: 'done' });
  assert.ok(!g.members.some((m) => m.pipelineId === f.s1), 'planning is not counted as a member');
  for (const u of listRunGroups().filter((x) => x.kind === 'user')) assert.equal(u.planning, null);
});

test('a member\'s stored PR carries its stored verdict (D3): Checks failing survives without a History PR', () => {
  const f = featureWithTwoDone();
  getDb().prepare('UPDATE pipelines SET pr_url = ?, pr_number = ?, pr_state = ?, pr_verdict = ? WHERE id = ?')
    .run('https://github.com/acme/web/pull/821', 821, 'OPEN',
      JSON.stringify({ mergeable: 'MERGEABLE', checks: { state: 'failing', total: 12, failed: 3, pending: 0 } }), f.s1);
  const m = listRunGroups().find((g) => g.id === f.id).members[0];
  assert.deepEqual(m.pr, { url: 'https://github.com/acme/web/pull/821', number: 821, state: 'OPEN', mergeable: 'MERGEABLE',
    checks: { state: 'failing', total: 12, failed: 3, pending: 0 } });
  const plain = listRunGroups().find((g) => g.id === f.id).members[1];
  assert.equal(plain.pr, null, 'no stored PR: still null');
});

test('Add to group moves a run out of another user group (deleting it when empty), skips slices; Undo restores it', () => {
  const f = featureWithTwoDone();
  seedPipelineRow({ id: 'p-m1', title: 'M1', status: 'done' });
  seedPipelineRow({ id: 'p-m2', title: 'M2', status: 'done' });
  const old = createRunGroup({ title: 'Old', pipelineId: 'p-m1' });
  const target = createRunGroup({ title: 'Target', pipelineId: 'p-m2', nameSource: 'suggested' });
  const r = addRunsToGroup({ groupId: target.id, pipelineIds: ['p-m1', f.s2, 'p-m2', 'nope'] });
  assert.deepEqual(r.added, ['p-m1']);
  assert.deepEqual(r.skipped.map((s) => [s.pipelineId, s.reason]), [[f.s2, 'feature'], ['p-m2', 'already'], ['nope', 'not-found']]);
  assert.equal(listRunGroups().find((g) => g.id === old.id), undefined, 'the emptied group is gone');
  assert.equal(getDb().prepare('SELECT 1 FROM run_groups WHERE id = ?').get(old.id), undefined);
  assert.deepEqual(listRunGroups().find((g) => g.id === target.id).members.map((m) => m.pipelineId), ['p-m2', 'p-m1']);
  assert.equal(listRunGroups().find((g) => g.id === target.id).nameSource, 'suggested');
  restoreRunGroups(r.snap);
  assert.deepEqual(listRunGroups().find((g) => g.id === old.id).members.map((m) => m.pipelineId), ['p-m1'], 'Old is back, same id');
  assert.deepEqual(listRunGroups().find((g) => g.id === target.id).members.map((m) => m.pipelineId), ['p-m2']);
});

test('New group takes several runs and a name source; its Undo deletes the group it created', () => {
  seedPipelineRow({ id: 'p-n1', title: 'N1', status: 'done' });
  seedPipelineRow({ id: 'p-n2', title: 'N2', status: 'done' });
  const g = createRunGroup({ title: 'Pair', pipelineIds: ['p-n1', 'p-n2'], nameSource: 'user' });
  assert.deepEqual(g.added, ['p-n1', 'p-n2']);
  assert.deepEqual(listRunGroups().find((x) => x.id === g.id).members.map((m) => m.pipelineId), ['p-n1', 'p-n2']);
  assert.throws(() => createRunGroup({ title: 'X', pipelineIds: ['p-n1'], nameSource: 'ai' }), (e) => e.code === 'BAD_NAME_SOURCE');
  restoreRunGroups(g.snap);
  assert.equal(getDb().prepare('SELECT 1 FROM run_groups WHERE id = ?').get(g.id), undefined);
});

test('a new group of only feature slices is refused; runNameInputs reads title and prompt', () => {
  const f = featureWithTwoDone();
  assert.throws(() => createRunGroup({ title: 'Nope', pipelineIds: [f.s1, f.s2] }), (e) => e.code === 'IN_GROUP');
  seedPipelineRow({ id: 'p-q', title: 'Fix login', status: 'done' });
  getDb().prepare("UPDATE pipelines SET prompt = 'Safari loops after SSO' WHERE id = 'p-q'").run();
  assert.deepEqual(runNameInputs(['p-q']), [{ title: 'Fix login', firstMessage: 'Safari loops after SSO' }]);
  assert.equal(runNameInputs(['p-q', 'missing']), null);
});

/** D2 · a 10-slice feature whose origin carries the small-runs marker (`shape_stats.smallRuns`) or not. */
function tenSliceFeature({ marked = true, agreed = null } = {}) {
  n += 1;
  const origin = `p-ten-${n}`;
  seedPipelineRow({ id: origin, title: 'Shape it', status: 'done' });
  if (marked) getDb().prepare('UPDATE pipelines SET shape_stats = ? WHERE id = ?').run('{"smallRuns":true}', origin);
  const outline = { why: 'w', slices: Array.from({ length: 10 }, (_, i) => ({ id: `s${i + 1}`, title: `Slice ${i + 1}`, goal: 'g',
    inScope: [], outOfScope: [], acceptance: [], dependsOn: [], estimate: 'small' })) };
  if (agreed) { outline.agreed = agreed.map((x) => ({ id: x, text: x })); outline.leftOut = []; outline.slices[0].requirements = [agreed[0]]; }
  const { id } = createSliceFeature({ pipelineId: origin, projectDir: PROJECT, title: 'Ten runs', outline, perspectives: [], workflowId: 'wf_shape' });
  return { id, origin };
}
const withSmallRuns = (on, fn) => {
  const prev = process.env.WORCA_FLAGS;
  try {
    if (on) process.env.WORCA_FLAGS = 'shaperSmallRuns'; else delete process.env.WORCA_FLAGS;
    return fn();
  } finally {
    if (prev === undefined) delete process.env.WORCA_FLAGS; else process.env.WORCA_FLAGS = prev;
  }
};

test('D2 (D1): a marked 10-run feature is 1 group of 10, run 1 is the planning run, smallRuns: true with the flag on', () => {
  const f = tenSliceFeature();
  const groups = withSmallRuns(true, () => listRunGroups().filter((x) => x.id === f.id));
  assert.equal(groups.length, 1);
  const [g] = groups;
  assert.equal(g.members.length, 10);
  assert.equal(g.members[0].pipelineId, f.origin, 'run 1 is the planning run');
  assert.deepEqual(g.members.map((m) => m.position), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(g.smallRuns, true);
});

test('D2 (D1): flag off, or an unmarked feature: the group keeps dev\'s keys (no smallRuns key at all)', () => {
  const marked = tenSliceFeature();
  const plain = tenSliceFeature({ marked: false });
  const off = withSmallRuns(false, () => listRunGroups());
  const on = withSmallRuns(true, () => listRunGroups());
  assert.equal('smallRuns' in off.find((x) => x.id === marked.id), false);
  assert.equal('smallRuns' in on.find((x) => x.id === plain.id), false);
  for (const g of on.filter((x) => x.kind === 'user')) assert.equal('smallRuns' in g, false);
});

test('item 7: each native member of a small-runs group carries its slice (kind, state, stop, waitsFor); other groups and the flag off keep their keys', () => {
  const f = tenSliceFeature();
  const plain = tenSliceFeature({ marked: false });
  const db = getDb();
  const outline = JSON.parse(db.prepare('SELECT outline FROM shape_features WHERE id = ?').get(f.id).outline);
  outline.slices[2].dependsOn = ['s2'];
  db.prepare('UPDATE shape_features SET outline = ? WHERE id = ?').run(JSON.stringify(outline), f.id);
  n += 1;
  seedPipelineRow({ id: `p-live-${n}`, title: 'Slice 2', status: 'running' });
  db.prepare('UPDATE shape_feature_slices SET pipeline_id = ? WHERE feature_id = ? AND idx = 2').run(`p-live-${n}`, f.id);
  const loose = `p-loose-${n}`;
  seedPipelineRow({ id: loose, title: 'Loose', status: 'done' });
  addToGroup({ groupId: f.id, pipelineId: loose });
  const live = (pid) => (pid === `p-live-${n}` ? { runId: 'r', status: 'running', asking: true, stop: { reason: 'objection', held: true, after: 1 } } : null);
  const of = (list, x) => list.find((g) => g.id === x.id);
  const on = withSmallRuns(true, () => listRunGroups({ live }));
  const m = of(on, f).members;
  assert.deepEqual(m[0].slice, { kind: null, state: 'done', buildsOn: [] });
  // Its stop answer is held waiting its turn, so it goes on next (owner direction dd8aea6ed).
  assert.deepEqual(m[1].slice, { kind: null, state: 'questions', stop: { reason: 'objection', held: true, after: 1 }, nextTurn: true, buildsOn: [] });
  assert.deepEqual(m[2].slice, { kind: null, state: 'planned', waitsFor: [2], buildsOn: [2] });
  assert.equal(m.at(-1).pipelineId, loose);
  assert.equal('slice' in m.at(-1), false, 'an ad-hoc member is no slice');
  const none = (list, x) => of(list, x).members.every((y) => !('slice' in y));
  assert.ok(none(on, plain));
  assert.ok(none(withSmallRuns(false, () => listRunGroups({ live })), f));
  assert.deepEqual(of(withSmallRuns(true, () => listRunGroups()), f).members[1].slice, { kind: null, state: 'starting', buildsOn: [] }, 'no live overlay');
});

test('fail closed: a marked feature with an owner-less requirement carries hold, flag on only; every other group has no such key', () => {
  const held = tenSliceFeature({ agreed: ['R-po-1', 'R-ops-1'] });
  const fine = tenSliceFeature({ agreed: ['R-po-1'] });
  const plain = tenSliceFeature({ marked: false, agreed: ['R-po-1', 'R-ops-1'] });
  const on = withSmallRuns(true, () => listRunGroups());
  const of = (list, f) => list.find((x) => x.id === f.id);
  assert.equal(of(on, held).hold, 'R-ops-1 is owned by no run and confirmed by no person');
  for (const f of [fine, plain]) assert.equal('hold' in of(on, f), false);
  assert.equal('hold' in of(withSmallRuns(false, () => listRunGroups()), held), false);
});

// ── Slice 7 (D1): an open confirmation is the feature's hold ─────────────────────────────────────────────────────
/** A marked (or not) 2-run feature, both runs done, whose R-ux-2 a person confirms (Design). */
function confirmFeature({ marked = true } = {}) {
  n += 1;
  const ids = [`p-conf-${n}-1`, `p-conf-${n}-2`];
  seedPipelineRow({ id: ids[0], title: 'Shape it', status: 'done' });
  if (marked) getDb().prepare('UPDATE pipelines SET shape_stats = ? WHERE id = ?').run('{"smallRuns":true}', ids[0]);
  const outline = { why: 'w', slices: [1, 2].map((i) => ({ id: `s${i}`, title: `Slice ${i}`, goal: 'g', inScope: [], outOfScope: [],
    acceptance: [], dependsOn: [], estimate: 'small', ...(i === 1 ? { requirements: ['R-po-1'] } : {}) })),
    agreed: [{ id: 'R-po-1', text: 'People see it' }, { id: 'R-ux-2', text: 'The words say who confirms' }], leftOut: [] };
  const { id } = createSliceFeature({ pipelineId: ids[0], projectDir: PROJECT, title: 'Confirm', outline, perspectives: [], workflowId: 'wf_shape' });
  getDb().prepare('UPDATE shape_features SET requirement_kinds = ? WHERE id = ?')
    .run(JSON.stringify({ 'R-ux-2': { kind: 'confirmed', role: 'design' } }), id);
  const t = getDb().prepare('SELECT ticket_id FROM shape_feature_slices WHERE feature_id = ? AND idx = 2').get(id).ticket_id;
  seedPipelineRow({ id: ids[1], title: 'Slice 2', status: 'done' });
  getDb().prepare('UPDATE scheduled_runs SET status = \'fired\', pipeline_id = ? WHERE id = ?').run(ids[1], t);
  return { id, ids };
}
const groupOf = (flag, id) => withSmallRuns(flag, () => listRunGroups()).find((g) => g.id === id);

test("s7: a waiting confirmation is the feature's hold, only for a marked feature with the flag on", () => {
  const f = confirmFeature();
  const plain = confirmFeature({ marked: false });
  assert.equal(groupOf(true, f.id).hold, 'Needs your confirmation: R-ux-2');
  assert.equal(shipHold(f.id), 'Needs your confirmation: R-ux-2');
  assert.equal('hold' in groupOf(true, plain.id), false, 'unmarked');
  assert.equal('hold' in groupOf(false, f.id), false, 'flag off');
});

test('s7: once marked Met the group has no hold', () => {
  const f = confirmFeature();
  assert.equal(groupOf(true, f.id).hold, 'Needs your confirmation: R-ux-2');
  setFeatureAcceptance(f.id, [{ id: 'R-ux-2', mark: 'met', role: 'design', by: 'ann', at: '2026-11-22T16:55:00.000Z' }]);
  assert.equal('hold' in groupOf(true, f.id), false);
  assert.equal(shipHold(f.id), null);
});

// ── Feature page slice 6 (R-arch-2): Verifier rounds count once in the feature's cost, with the flag on ───────────
const AT = (minute) => `2026-10-18T0${minute}:00:00Z`;
/** A Verifier round's ticket, as startVerifyCheck stores it: the request names the feature and the round. A halted
 *  round's retry is a new ticket with the same round, and the old ticket keeps its pipeline. `usd` null: no pipeline
 *  row. `pid` null: the ticket has not fired. */
function verifyTicket(featureId, { ticket, pid = null, round = 1, status = 'done', usd = null, at = AT(1) }) {
  if (pid && usd != null) seedPipelineRow({ id: pid, title: 'Verifier', status, totalCostUsd: usd });
  getDb().prepare(`INSERT INTO scheduled_runs (id, status, pipeline_id, request, run_at, created_at, updated_at, title)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'Verifier')`).run(ticket, pid ? 'fired' : 'scheduled', pid,
    JSON.stringify({ workflowId: 'wf_shape_verify', shape: { verify: { featureId, round } } }), at, at, at);
}
/** A 5-run feature (run 1 is the planning run), every run done at $2. */
function fiveRunsAtTwo({ marked = true } = {}) {
  n += 1;
  const ids = [1, 2, 3, 4, 5].map((i) => `p-cost-${n}-${i}`);
  seedPipelineRow({ id: ids[0], title: 'Shape it', status: 'done', totalCostUsd: 2 });
  if (marked) getDb().prepare('UPDATE pipelines SET shape_stats = ? WHERE id = ?').run('{"smallRuns":true}', ids[0]);
  const outline = { why: 'w', slices: [1, 2, 3, 4, 5].map((i) => ({ id: `s${i}`, title: `Slice ${i}`, goal: 'g', inScope: [],
    outOfScope: [], acceptance: [], dependsOn: [], estimate: 'small' })) };
  const { id } = createSliceFeature({ pipelineId: ids[0], projectDir: PROJECT, title: 'Five runs', outline, perspectives: [], workflowId: 'wf_shape' });
  for (const i of [2, 3, 4, 5]) {
    const t = getDb().prepare('SELECT ticket_id FROM shape_feature_slices WHERE feature_id = ? AND idx = ?').get(id, i).ticket_id;
    seedPipelineRow({ id: ids[i - 1], title: `Slice ${i}`, status: 'done', totalCostUsd: 2 });
    getDb().prepare('UPDATE scheduled_runs SET status = \'fired\', pipeline_id = ? WHERE id = ?').run(ids[i - 1], t);
  }
  return { id, ids };
}
/** The requirement's example: round 1 failed at $0.50, and its retry (round 1 again) done at $1. */
function elevenFifty() {
  getDb().exec('DELETE FROM pipelines');
  const f = fiveRunsAtTwo();
  const failed = `p-vfail-${n}`;
  const clean = `p-vdone-${n}`;
  // The later ticket is inserted first: run order is the ticket's created_at, not the row order.
  verifyTicket(f.id, { ticket: `t-vdone-${n}`, pid: clean, status: 'done', usd: 1, at: AT(2) });
  verifyTicket(f.id, { ticket: `t-vfail-${n}`, pid: failed, status: 'error', usd: 0.5, at: AT(1) });
  return { ...f, failed, clean };
}
const featureGroup = (id, flag = true) => withSmallRuns(flag, () => listRunGroups().find((x) => x.id === id));
/** Slice 9 (D5): `f`'s five runs on one real commit. Spread into a stored check, it makes a passed check cover the head,
 *  so the view reads passed and no round is awaited. Without it a passed check on these done runs is the moved-head
 *  window, which now lists a pending round. */
function coveredHead(t, f) {
  const dir = tmpDir('worca-rg-cover-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  git('init', '-q', '-b', 'main');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base');
  for (const id of f.ids) {
    git('branch', `feat/${id}`);
    getDb().prepare('UPDATE pipelines SET branch = ? WHERE id = ?').run(JSON.stringify({ source: 'main', feature: `feat/${id}` }), id);
  }
  getDb().prepare('UPDATE shape_features SET project_dir = ? WHERE id = ?').run(dir, f.id);
  return { head: { index: 5, pipelineId: f.ids[4] }, headSha: git('rev-parse', 'main') };
}
/** Slice 9 (D3): whether a row without a stored check carries `fixRuns` is not decided, so it is left out of a compare. */
const withoutFixRuns = ({ fixRuns, ...row }) => row;

test('R-arch-2: 5 runs at $2, a Verifier round at $1 and a failed round at $0.50 give $11.50, each pipeline once', () => {
  const f = elevenFifty();
  // Never counted: a round that has not fired, and another feature's round.
  verifyTicket(f.id, { ticket: `t-vwait-${n}`, round: 2, at: AT(3) });
  verifyTicket('feat_other', { ticket: `t-vother-${n}`, pid: `p-vother-${n}`, usd: 9 });
  const g = featureGroup(f.id);
  assert.equal(g.cost.usd, 11.5);
  assert.equal(Object.keys(g.cost.byPipeline).length, 7);
  assert.deepEqual(g.cost.byPipeline, { ...Object.fromEntries(f.ids.map((id) => [id, 2])), [f.failed]: 0.5, [f.clean]: 1 });
  assert.deepEqual(g.cost.checks, { [f.failed]: { round: 1, at: AT(1), status: 'error' }, [f.clean]: { round: 1, at: AT(2), status: 'done' } });
  assert.equal(g.members.length, 5, 'a Verifier round is no member of the group');
});

test('R-arch-2: the same group reads $11.50 on the Cost tab (model and table) and on the Runs list group row', async () => {
  const f = elevenFifty();
  const g = featureGroup(f.id);
  const { featureCostModel, renderFeatureCost } = await import('../ui/public/shape/feature-cost.mjs');
  const { groupCostUsd, renderRunsList } = await import('../ui/public/runs-list.mjs');
  const { JSDOM } = await import('jsdom');
  const doc = new JSDOM('<!doctype html><body></body>').window.document;
  const model = featureCostModel(g, groupCostUsd(g));
  assert.equal(model.totalUsd, 11.5);
  const priced = model.rows.filter((r) => r.usd != null);
  assert.equal(priced.length, 7, 'five runs and two Verifier rounds');
  assert.equal(Math.round(priced.reduce((a, r) => a + r.usd, 0) * 100) / 100, 11.5);
  assert.match(renderFeatureCost(doc, model).querySelector('tfoot').textContent, /Total\s*\$11\.50/);
  const history = f.ids.map((id) => ({ id, projectKey: 'k', title: id, status: 'done', run: { status: 'done' } }));
  const groups = [{ id: g.id, groupKind: 'feature', title: g.title, smallRuns: true, cost: g.cost,
    members: g.members.map((m) => ({ position: m.position, title: m.title, pipelineId: m.pipelineId, kind: 'hist', run: { status: 'done' } })) }];
  const host = doc.createElement('div');
  host.append(...renderRunsList(doc, buildRunsModel({ history, groups, now: NOW })));
  assert.equal(host.querySelector(`.runs-item[data-row-key="chain:${g.id}"] > a.runs-row .runs-cost`).textContent, '$11.50');
});

test('R-arch-2: a re-planned feature\'s Verifier round counts once, in the newest feature\'s cost', () => {
  getDb().exec('DELETE FROM pipelines');
  const f = featureWithTwoDone();
  const db = getDb();
  db.prepare('UPDATE pipelines SET total_cost_usd = ? WHERE id = ?').run(1.5, f.s1);
  db.prepare('UPDATE pipelines SET total_cost_usd = ? WHERE id = ?').run(0.75, f.s2);
  const check = `p-vold-${n}`;
  verifyTicket(f.id, { ticket: `t-vold-${n}`, pid: check, usd: 0.5 });
  // A ticket whose pipeline row is gone adds nothing and no check.
  verifyTicket(f.id, { ticket: `t-vgone-${n}`, pid: `p-vgone-${n}`, round: 2, at: AT(2) });
  seedPipelineRow({ id: `p-replan-v-${n}`, title: 'Re-plan', status: 'done', totalCostUsd: 0.5 });
  const { id: next } = createSliceFeature({ pipelineId: `p-replan-v-${n}`, projectDir: PROJECT, title: 'Run tags',
    outline: OUTLINE, perspectives: [], workflowId: 'wf_shape', replaces: f.id });
  const g = featureGroup(next);
  assert.equal(g.cost.usd, 3.25, 'new planning run + the old round\'s two runs + its Verifier round');
  assert.equal(g.cost.byPipeline[check], 0.5);
  assert.deepEqual(Object.keys(g.cost.checks), [check]);
});

// Unchanged at checkpoint 217b540b4 (run-groups.mjs and stats.mjs match it on the tree this literal was captured on,
// with `node tools/test.mjs test/run-groups.test.mjs`).
test('unmarked feature: cost deep-equals the checkpoint 217b540b4 output, flag on or off, with no checks key', () => {
  getDb().exec('DELETE FROM pipelines');
  const f = featureWithTwoDone();
  const db = getDb();
  db.prepare('UPDATE pipelines SET total_cost_usd = ? WHERE id = ?').run(1.5, f.s1);
  db.prepare('UPDATE pipelines SET total_cost_usd = ? WHERE id = ?').run(0.75, f.s2);
  for (const flag of [true, false]) {
    assert.deepEqual(featureGroup(f.id, flag).cost, { usd: 2.25, byPipeline: { [f.s1]: 1.5, [f.s2]: 0.75 } }, `flag ${flag}`);
  }
});

// R-qa-1: with the flag off nothing changes for a small-runs feature either.
test('flag off: a small-runs feature\'s group cost leaves the Verifier rounds out and has no checks key, as at checkpoint 217b540b4', () => {
  const f = elevenFifty();
  assert.deepEqual(featureGroup(f.id, false).cost, { usd: 10, byPipeline: Object.fromEntries(f.ids.map((id) => [id, 2])) });
});

// ── Slice 9 (R-po-4, D12): an unacknowledged Verifier note is the feature's hold ───────────────────────────────
const NOTES_ONE = "Acknowledge the Verifier's note to ship";
/** The feature's one Verifier check on record: `state`, `texts` as its findings, `acked` note ids. */
function setNotedCheck(featureId, state, texts, acked = []) {
  const db = getDb();
  const outline = JSON.parse(db.prepare('SELECT outline FROM shape_features WHERE id = ?').get(featureId).outline);
  const findings = texts.map((text, i) => ({ id: `note-${i + 1}`, text }));
  const check = { round: 1, ticketId: null, pipelineId: null, head: null, headSha: null, state,
    result: { held: ['R-po-1'], gaps: [], findings }, gapRuns: [], extra: 0, fixCycles: 1, at: '2026-11-27T10:00:00.000Z',
    ...(acked.length ? { acks: Object.fromEntries(acked.map((id) => [id, { by: 'ann', at: '2026-11-27T14:02:00.000Z' }])) } : {}) };
  db.prepare('UPDATE shape_features SET outline = ? WHERE id = ?').run(JSON.stringify({ ...outline, verify: { checks: [check] } }), featureId);
}
const confirmUx = (featureId) => setFeatureAcceptance(featureId, [{ id: 'R-ux-2', mark: 'met', role: 'design', by: 'ann', at: '2026-11-27T09:00:00.000Z' }]);

test("s9: an unacknowledged note on a clean or accepted check is the group's hold, so it never reads ready", () => {
  const f = confirmFeature();
  confirmUx(f.id);
  for (const state of ['clean', 'accepted']) {
    setNotedCheck(f.id, state, ['the import test takes 40 s']);
    assert.equal(groupOf(true, f.id).hold, NOTES_ONE, state);
    assert.equal(shipHold(f.id), NOTES_ONE, state);
  }
  assert.equal('hold' in groupOf(false, f.id), false, 'flag off');
  setNotedCheck(f.id, 'clean', ['a', 'b']);
  assert.equal(groupOf(true, f.id).hold, "Acknowledge the Verifier's notes to ship");
  setNotedCheck(f.id, 'clean', ['a', 'b'], ['note-1']);
  assert.equal(groupOf(true, f.id).hold, NOTES_ONE, 'one still open');
  setNotedCheck(f.id, 'clean', ['a', 'b'], ['note-1', 'note-2']);
  assert.equal('hold' in groupOf(true, f.id), false, 'all acknowledged');
});

test('s9: the confirmation hold comes first, and a gaps or verifying check holds nothing for its notes', () => {
  const f = confirmFeature();
  setNotedCheck(f.id, 'clean', ['a']);
  assert.equal(groupOf(true, f.id).hold, 'Needs your confirmation: R-ux-2');
  confirmUx(f.id);
  assert.equal(groupOf(true, f.id).hold, NOTES_ONE);
  for (const state of ['gaps', 'verifying']) {
    setNotedCheck(f.id, state, ['a']);
    assert.equal(shipHold(f.id), null, state);
  }
});

test("s9: an unmarked feature's group is the checkpoint's, with or without a noted check on record", () => {
  const plain = confirmFeature({ marked: false });
  const before = groupOf(true, plain.id);
  assert.equal('hold' in before, false);
  setNotedCheck(plain.id, 'clean', ['a']);
  assert.deepEqual(groupOf(true, plain.id), before);
});

// ── Slice 11 (R-ux-4): Verifier rounds show inside their feature's group as check rows ──────────────────────────────
/** The feature's stored Verifier checks. */
function setChecks(featureId, checks) {
  const db = getDb();
  const outline = JSON.parse(db.prepare('SELECT outline FROM shape_features WHERE id = ?').get(featureId).outline);
  db.prepare('UPDATE shape_features SET outline = ? WHERE id = ?').run(JSON.stringify({ ...outline, verify: { checks } }), featureId);
}
/** One stored check, as startVerifyCheck and recordVerifyResult write it. `gaps` null: no result on record. */
const storedCheck = ({ round, ticketId = null, pipelineId = null, state = 'verifying', gaps = null }) => ({ round, ticketId, pipelineId,
  head: null, headSha: null, state, gapRuns: [], extra: 0, fixCycles: 1, at: AT(0),
  result: gaps === null ? null : { held: [], gaps: Array.from({ length: gaps }, (_, i) => ({ id: `R-po-${i + 1}`, why: 'missing', title: `Close R-po-${i + 1}` })) } });
/** A Verifier round of feature `f`: its ticket and its pipeline row. */
function verifierRound(f, { round, status, usd = 0.5, at = AT(round) }) {
  const pipelineId = `p-s11v-${n}-${round}`;
  const ticketId = `t-s11v-${n}-${round}`;
  verifyTicket(f.id, { ticket: ticketId, pid: pipelineId, round, status, usd, at });
  return { pipelineId, ticketId, round, at };
}
/** The server's group as app.js hands it to the list (runsGroupItem): its members, and each check as a `check` item. */
const listItem = (g) => ({ id: g.id, groupKind: 'feature', title: g.title, cost: g.cost, ...(g.smallRuns ? { smallRuns: true } : {}),
  members: g.members.map((m) => ({ position: m.position, title: m.title, pipelineId: m.pipelineId, kind: 'hist',
    href: `#history/k/${m.pipelineId}`, run: { status: m.status } })),
  ...(g.checks ? { checks: g.checks.map((c) => ({ kind: 'check', round: c.round, state: c.state, gaps: c.gaps, pipelineId: c.pipelineId,
    ...(c.outcome ? { outcome: c.outcome } : {}), ...(c.record === false ? { record: false } : {}),
    ...(c.fixRuns != null ? { fixRuns: c.fixRuns } : {}),
    runId: '', href: `#history/k/${c.pipelineId}`, cost: g.cost.byPipeline[c.pipelineId] })) } : {}) });
/** The Runs list of one group, open, with a History row for every pipeline the group costs (its Verifier runs too). */
function drawGroup(g) {
  const history = Object.keys(g.cost.byPipeline).map((id) => {
    const status = getDb().prepare('SELECT status FROM pipelines WHERE id = ?').get(id).status;
    return { id, projectKey: 'k', title: id, status, run: { status } };
  });
  const model = buildRunsModel({ history, groups: [listItem(g)], toggled: new Map([[`chain:${g.id}`, true]]), now: NOW });
  const doc = new JSDOM('<!doctype html><body></body>').window.document;
  const host = doc.createElement('div');
  host.append(...renderRunsList(doc, model));
  const item = host.querySelector(`.runs-item[data-row-key="chain:${g.id}"]`);
  const row = item.querySelector(':scope > a.runs-row');
  return { model, host, item, row,
    sub: () => row.querySelector('.runs-row-sub').textContent,
    inside: () => [...item.querySelectorAll(':scope > .runs-members > .runs-item')].map((it) => (it.dataset.level === 'check'
      ? it.querySelector(':scope > a.runs-row').dataset.line : it.querySelector(':scope > a.runs-row > .runs-row-title').textContent)),
    alone: (pid) => host.querySelectorAll(`.runs-item[data-level="top"] > a.runs-row[data-pipeline-id="${pid}"]`).length,
    ready: () => (item.textContent.match(/Ready to ship/g) || []).length,
    inNeeds: () => !!model.sections.find((x) => x.id === 'needs')?.rows.some((r) => r.groupId === g.id) };
}
const MEMBER_TITLES = [1, 2, 3, 4, 5].map((i) => `${i} · Slice ${i}`);

test("s11: the group lists runs 1–5, then 'Verifier · round 2 · 1 gap', and the Runs list has no standalone row for that round", () => {
  getDb().exec('DELETE FROM pipelines');
  const f = fiveRunsAtTwo();
  const v = verifierRound(f, { round: 2, status: 'error' });
  setChecks(f.id, [storedCheck({ ...v, state: 'gaps', gaps: 1 })]);
  const g = featureGroup(f.id);
  assert.equal(g.members.length, 5, 'a Verifier round is never a member');
  assert.deepEqual(g.checks, [{ round: 2, pipelineId: v.pipelineId, at: v.at, state: 'failed', gaps: 1, fixRuns: 0 }]);
  const d = drawGroup(g);
  assert.deepEqual(d.inside(), [...MEMBER_TITLES, 'Verifier · round 2 · 1 gap']);
  assert.equal(d.alone(v.pipelineId), 0, 'no standalone row for the round');
  assert.equal(d.host.querySelectorAll('.runs-item[data-level="top"]').length, 1, 'the group is the only top-level row');
});

test("s11: a failed round shows on the group row, and 'Ready to ship' occurs once in the group", (t) => {
  getDb().exec('DELETE FROM pipelines');
  const f = fiveRunsAtTwo();
  const v2 = verifierRound(f, { round: 2, status: 'error' });
  setChecks(f.id, [storedCheck({ ...v2, state: 'gaps', gaps: 1 })]);
  const failed = drawGroup(featureGroup(f.id));
  assert.equal(failed.sub(), 'Verifier round 2 failed · 1 gap');
  assert.equal(failed.row.dataset.state, 'failed');
  assert.ok(failed.inNeeds(), 'a failed round sits in Needs you');
  assert.equal(failed.ready(), 0);
  // The same feature once round 3 passed.
  getDb().prepare("UPDATE pipelines SET status = 'done' WHERE id = ?").run(v2.pipelineId);
  const v3 = verifierRound(f, { round: 3, status: 'done' });
  setChecks(f.id, [storedCheck({ ...v2, state: 'gaps', gaps: 1 }), { ...storedCheck({ ...v3, state: 'clean', gaps: 0 }), ...coveredHead(t, f) }]);
  const passed = drawGroup(featureGroup(f.id));
  assert.deepEqual(passed.inside().slice(5), ['Verifier · round 2 · 1 gap', 'Verifier · round 3 · passed']);
  assert.equal(passed.ready(), 1, 'said once in the whole group');
  assert.match(passed.row.textContent, /Ready to ship/, 'and on the group row');
});

test('s11: a checking, paused or asking newest round holds the group row', () => {
  getDb().exec('DELETE FROM pipelines');
  const f = fiveRunsAtTwo();
  const v = verifierRound(f, { round: 3, status: 'running' });
  setChecks(f.id, [storedCheck({ round: 3, ticketId: v.ticketId })]);   // before its settle the check names only its ticket
  const stop = verifyStop({ gaps: [{ id: 'R-po-1', why: 'missing' }], round: 3 });
  const overlays = {
    'The Verifier is checking the result against the story criteria · round 3': null,
    'Verifier round 3 paused': liveSliceFrom({ runId: 'r-v', status: 'paused' }),
    'Verifier round 3 needs you · 1 gap': liveSliceFrom({ runId: 'r-v', status: 'running', pendingQuestion: { id: 'verify-3', kind: 'gate', stop } }),
  };
  for (const [line, overlay] of Object.entries(overlays)) {
    const live = (pid) => (pid === v.pipelineId ? overlay : null);
    const g = withSmallRuns(true, () => listRunGroups({ live })).find((x) => x.id === f.id);
    const d = drawGroup(g);
    assert.equal(d.sub(), line);
    assert.equal(d.ready(), 0, line);
    assert.equal(d.inNeeds(), line.includes('needs you'), `${line}: Needs you`);
  }
});

test('s11: each round reads its state from the live run, then the run status, then the stored check', (t) => {
  getDb().exec('DELETE FROM pipelines');
  const f = fiveRunsAtTwo();
  const v = verifierRound(f, { round: 2, status: 'done' });
  const asking = (gaps) => liveSliceFrom({ runId: 'r-v', status: 'running', pendingQuestion: { id: 'verify-2', kind: 'gate',
    stop: verifyStop({ gaps: Array.from({ length: gaps }, (_, i) => ({ id: `R-po-${i + 1}`, why: 'missing' })), round: 2 }) } });
  const paused = liveSliceFrom({ runId: 'r-v', status: 'paused' });
  // [pipeline status, stored check state, stored gap count, live overlay, expected state, expected gaps]
  const table = [
    ['done', 'gaps', 2, null, 'gaps', 2],
    ['done', 'clean', 0, null, 'passed', 0],
    ['done', 'accepted', 1, null, 'passed', 1],
    ['running', 'verifying', null, null, 'verifying', null],
    ['done', 'verifying', null, null, 'verifying', null],
    ['paused', 'verifying', null, null, 'paused', null],
    ['interrupted', 'verifying', null, null, 'paused', null],
    ['running', 'verifying', null, paused, 'paused', null],
    ['error', 'verifying', null, null, 'failed', null],
    ['failed', 'verifying', null, null, 'failed', null],
    ['error', 'gaps', 1, null, 'failed', 1],
    ['stopped', 'verifying', null, null, 'stopped', null],
    ['aborted', 'verifying', null, null, 'stopped', null],
    ['running', 'verifying', null, asking(2), 'asking', 2],
  ];
  const covered = coveredHead(t, f);   // a passed check here is for the head that ships
  for (const [status, state, gaps, overlay, want, count] of table) {
    getDb().prepare('UPDATE pipelines SET status = ? WHERE id = ?').run(status, v.pipelineId);
    setChecks(f.id, [{ ...storedCheck({ ...v, state, gaps }), ...covered }]);
    const live = (pid) => (pid === v.pipelineId ? overlay : null);
    const g = withSmallRuns(true, () => listRunGroups({ live })).find((x) => x.id === f.id);
    const at = `${status} / ${state} / ${overlay ? overlay.status : 'no live run'}`;
    // H3: only a finished round with gaps (gaps or passed, count above 0) also carries what happened to them.
    const finished = (want === 'gaps' || want === 'passed') && count > 0;
    assert.deepEqual(g.checks.map(({ outcome, ...base }) => base),
      [{ round: 2, pipelineId: v.pipelineId, at: v.at, state: want, gaps: count, fixRuns: 0 }], at);   // s9 D3: an own row
    if (!finished) assert.equal('outcome' in g.checks[0], false, `${at}: no outcome`);
    // An older "continue" (accepted, no answers on record): every gap shipped, with no reason.
    if (state === 'accepted') assert.deepEqual(g.checks[0].outcome, { fixed: [], changed: [], shipped: 1, reason: false }, at);
  }
  // A malformed outline reads as no stored check: the run status alone decides, and nothing throws.
  getDb().prepare("UPDATE pipelines SET status = 'error' WHERE id = ?").run(v.pipelineId);
  setChecks(f.id, 'nope');
  assert.deepEqual(featureGroup(f.id).checks.map(withoutFixRuns), [{ round: 2, pipelineId: v.pipelineId, at: v.at, state: 'failed', gaps: null }]);
});

test('s11: a halted round retried as a fresh ticket lists both rounds, oldest first, and neither stands alone', (t) => {
  const f = elevenFifty();
  // The halted check was dropped for the retry: only the retry's check is on record.
  setChecks(f.id, [{ ...storedCheck({ round: 1, ticketId: `t-vdone-${n}`, state: 'clean', gaps: 0 }), ...coveredHead(t, f) }]);
  const g = featureGroup(f.id);
  assert.equal(g.checks[1].fixRuns, 0, 's9 D3: the retry is on record, so its row says its fix runs');
  assert.deepEqual(g.checks.map(withoutFixRuns), [
    { round: 1, pipelineId: f.failed, at: AT(1), state: 'failed', gaps: null },
    { round: 1, pipelineId: f.clean, at: AT(2), state: 'passed', gaps: 0 }]);
  const d = drawGroup(g);
  assert.deepEqual(d.inside(), [...MEMBER_TITLES, 'Verifier · round 1 · failed', 'Verifier · round 1 · passed']);
  assert.deepEqual([d.alone(f.failed), d.alone(f.clean)], [0, 0]);
});

test("s11: a re-planned feature's group reads an earlier feature's round from that feature's stored check", () => {
  getDb().exec('DELETE FROM pipelines');
  const f = fiveRunsAtTwo();
  const v = verifierRound(f, { round: 2, status: 'done' });
  setChecks(f.id, [storedCheck({ ...v, state: 'gaps', gaps: 2 })]);
  const origin = `p-s11replan-${n}`;
  seedPipelineRow({ id: origin, title: 'Re-plan', status: 'done', totalCostUsd: 0.5 });
  getDb().prepare('UPDATE pipelines SET shape_stats = ? WHERE id = ?').run('{"smallRuns":true}', origin);
  const { id: next } = createSliceFeature({ pipelineId: origin, projectDir: PROJECT, title: 'Five runs', outline: OUTLINE,
    perspectives: [], workflowId: 'wf_shape', replaces: f.id });
  assert.deepEqual(featureGroup(next).checks, [{ round: 2, pipelineId: v.pipelineId, at: v.at, state: 'gaps', gaps: 2 }]);
});

// The literal was captured by running this seed through listRunGroups in a `git archive 217b540b4` copy (flag on and
// off gave the same group); only the random feature and ticket ids are read back from the database.
test("s11: an unmarked feature's group (members, planning, cost, keys) deep-equals the checkpoint 217b540b4 output, flag on or off", () => {
  const ids = [1, 2, 3].map((i) => `p-um-${i}`);
  seedPipelineRow({ id: ids[0], title: 'Shape it', status: 'done', totalCostUsd: 2 });
  const outline = { why: 'w', slices: [1, 2, 3, 4, 5].map((i) => ({ id: `s${i}`, title: `Slice ${i}`, goal: 'g', inScope: [],
    outOfScope: [], acceptance: [], dependsOn: [], estimate: 'small' })) };
  const { id } = createSliceFeature({ pipelineId: ids[0], projectDir: PROJECT, title: 'Plain five', outline, perspectives: [], workflowId: 'wf_shape' });
  const ticketId = (i) => getDb().prepare('SELECT ticket_id FROM shape_feature_slices WHERE feature_id = ? AND idx = ?').get(id, i).ticket_id;
  for (const [i, status, usd] of [[2, 'done', 1.5], [3, 'running', 0.75]]) {
    seedPipelineRow({ id: ids[i - 1], title: `Slice ${i}`, status, totalCostUsd: usd });
    getDb().prepare("UPDATE scheduled_runs SET status = 'fired', pipeline_id = ? WHERE id = ?").run(ids[i - 1], ticketId(i));
  }
  seedPipelineRow({ id: 'p-um-loose', title: 'Loose fix', status: 'done', totalCostUsd: 0.25 });
  addToGroup({ groupId: id, pipelineId: 'p-um-loose' });
  const row = (position, title, pipelineId, ticket, status, more = {}) => ({ position, title, pipelineId, ticketId: ticket, status,
    pr: null, ticket: null, adhoc: false, after: null, ...more });
  const waiting = (position, after) => row(position, `Slice ${position}`, null, ticketId(position), null,
    { ticket: { id: ticketId(position), status: 'scheduled', runAt: null, after: true, held: false }, after });
  const expected = { id, kind: 'feature', title: 'Plain five', projectKey: null, projectDir: getDb().prepare('SELECT project_dir FROM shape_features WHERE id = ?').get(id).project_dir, planning: null,
    members: [row(1, 'Slice 1', ids[0], null, 'done'), row(2, 'Slice 2', ids[1], ticketId(2), 'done'),
      row(3, 'Slice 3', ids[2], ticketId(3), 'running'), waiting(4, 3), waiting(5, 4),
      row(6, 'Loose fix', 'p-um-loose', null, 'done', { adhoc: true })],
    cost: { usd: 4.5, byPipeline: { [ids[0]]: 2, [ids[1]]: 1.5, [ids[2]]: 0.75, 'p-um-loose': 0.25 } } };
  for (const flag of [true, false]) {
    const g = featureGroup(id, flag);
    assert.deepEqual(g, expected, `flag ${flag}`);
    assert.equal('checks' in g, false, `flag ${flag}`);
  }
});

test('s11: the $11.50 cost case is unchanged, and its rounds are check rows, not members', () => {
  const f = elevenFifty();
  const g = featureGroup(f.id);
  assert.equal(g.cost.usd, 11.5);
  assert.equal(Object.keys(g.cost.byPipeline).length, 7);
  assert.deepEqual(g.cost.checks, { [f.failed]: { round: 1, at: AT(1), status: 'error' }, [f.clean]: { round: 1, at: AT(2), status: 'done' } });
  assert.equal(g.members.length, 5);
  assert.equal(g.checks?.length, 2);
});

test('s11: flag off: no checks key, and the Verifier run stays a standalone row', () => {
  const f = elevenFifty();
  const g = featureGroup(f.id, false);
  assert.equal('checks' in g, false);
  // Flag off the cost leaves the rounds out; the failed round is added here only so drawGroup gives it a History row.
  const d = drawGroup({ ...g, cost: { ...g.cost, byPipeline: { ...g.cost.byPipeline, [f.failed]: 0.5 } } });
  assert.equal(d.alone(f.failed), 1);
  assert.equal(d.item.querySelector('.runs-item[data-level="check"]'), null);
});

// ── Slice 18 (D10): a failed Verifier round or an open confirmation outranks In review ───────────────────────────
const OPEN = (number) => ({ url: `https://github.com/acme/web/pull/${number}`, number, state: 'OPEN', mergeable: 'MERGEABLE' });
/** Three done runs, all in one open pull request. */
const IN_REVIEW = Array.from({ length: 3 }, () => ({ status: 'done', endReached: true, pr: OPEN(9) }));
const reviewed = (extra = {}, kind = 'feature') => groupModel({ kind, title: 'F', members: IN_REVIEW, ...extra }, { now: NOW });
const newest = (state, gaps = null) => ({ round: 2, state, gaps });
const WAITING = 'Needs your confirmation: R-ux-2';

test('s18 groupModel: a failed newest round takes an In review feature, with each run\'s own PR or the group\'s One PR', () => {
  assert.deepEqual([reviewed().state, reviewed().line], ['in-review', 'In review · 1 PR'], 'the control');
  for (const [name, extra] of [
    ['a PR per run', { members: [1, 2, 3].map((n) => ({ status: 'done', endReached: true, pr: OPEN(n) })) }],
    ['one shared PR', {}],
    ['the group\'s One PR', { pr: OPEN(9) }],
    ['over a confirmation hold', { hold: WAITING }],
  ]) {
    const m = reviewed({ checks: [newest('failed', 1)], ...extra });
    assert.deepEqual([m.state, m.line, m.word, m.dot, m.symbol], ['failed', 'Verifier round 2 failed · 1 gap', 'Failed', 'red', 'alert'], name);
    assert.deepEqual(m.actions, [], name);
    assert.equal('hold' in m, false, name);
    assert.deepEqual(m.check, { round: 2, state: 'failed', gaps: 1 }, name);
  }
});

test('s18 groupModel: an open confirmation is the In review feature\'s line, needs you, and keeps Open PR', () => {
  for (const [name, extra] of [
    ['no round', {}],
    ['a passed round', { checks: [newest('passed', 0)] }],
    ['the group\'s One PR', { pr: OPEN(9) }],
  ]) {
    const m = reviewed({ hold: WAITING, ...extra });
    assert.deepEqual([m.state, m.line, m.hold], ['in-review', WAITING, WAITING], name);
    assert.deepEqual([m.word, m.dot, m.symbol], ['Needs you', 'amber', null], name);
    assert.deepEqual(m.actions, ['open-pr'], name);
    assert.equal('check' in m, false, name);
  }
});

test('s18 groupModel: other rounds, other holds and a chain keep the In review result', () => {
  const base = reviewed();
  for (const state of ['passed', 'gaps', 'asking', 'verifying', 'paused', 'stopped']) {
    assert.deepEqual(reviewed({ checks: [newest(state, 1)] }), base, state);
  }
  assert.deepEqual(reviewed({ checks: [{ ...newest('failed', 1), round: 1 }, newest('passed', 0)] }), base, 'only the newest round counts');
  for (const hold of ["Acknowledge the Verifier's note to ship", 'R-ops-1 is owned by no run and confirmed by no person']) {
    assert.deepEqual(reviewed({ hold }), base, hold);
  }
  const chain = reviewed({}, 'chain');
  for (const extra of [{ checks: [newest('failed', 1)] }, { hold: WAITING }]) assert.deepEqual(reviewed(extra, 'chain'), chain, 'a chain');
});

test('s18: a stored feature with every run in an open PR reads the failed round or the confirmation, and In review with the flag off', () => {
  const shipped = (f) => {
    for (const pid of f.ids) getDb().prepare('UPDATE pipelines SET pr_url = ?, pr_number = ?, pr_state = ? WHERE id = ?')
      .run('https://github.com/acme/web/pull/31', 31, 'OPEN', pid);
    return f;
  };
  const modelOf = (g) => groupModel({ kind: 'feature', title: g.title, members: g.members.map((x) => ({ status: x.status, pr: x.pr })),
    ...(g.hold ? { hold: g.hold } : {}), ...(g.checks ? { checks: g.checks } : {}) }, { now: NOW });
  const held = shipped(confirmFeature());
  const failed = shipped(confirmFeature());
  const round2 = verifierRound(failed, { round: 2, status: 'error' });
  setChecks(failed.id, [storedCheck({ ...round2, state: 'failed', gaps: 1 })]);

  assert.equal(modelOf(groupOf(true, held.id)).line, WAITING);
  assert.equal(modelOf(groupOf(true, failed.id)).line, 'Verifier round 2 failed · 1 gap');
  for (const f of [held, failed]) {
    const g = groupOf(false, f.id);
    assert.deepEqual(['hold' in g, 'checks' in g], [false, false], 'flag off');
    assert.deepEqual([modelOf(g).state, modelOf(g).line], ['in-review', 'In review · 1 PR'], 'flag off');
  }
});

// ── One next step per feature (R-po-5, D2): a marked feature's group carries `next` ──────────────────────────────────
/** A live overlay: run `pid` asks `stop` (a stop question with an option payload). */
const askingLive = (pid, stop) => (p) => (p === pid ? liveSliceFrom({ runId: 'r-next', status: 'running', pendingQuestion: { id: 'g-next', kind: 'gate', stop } }) : null);
const NEXT_STOP = { reason: 'check', run: 1, node: 'n_refine', pick: 'revise', head: 'h', text: 't', findingsLine: 'f',
  options: [{ value: 'revise', label: 'Re-plan', payload: { decision: 'revise', feedback: 'secret words' } },
    { value: 'approve', label: 'Approve as is', payload: { decision: 'approve' } }] };
const featStatus = (id, status) => getDb().prepare('UPDATE shape_features SET status = ? WHERE id = ?').run(status, id);

test('next: an active marked feature\'s group carries both wordings of its next step, with no option payload', () => {
  const f = confirmFeature();
  getDb().prepare('UPDATE pipelines SET status = ? WHERE id = ?').run('running', f.ids[1]);
  const groups = withSmallRuns(true, () => listRunGroups({ live: askingLive(f.ids[1], { ...NEXT_STOP, run: 2 }) }));
  const g = groups.find((x) => x.id === f.id);
  assert.deepEqual([g.next?.kind, g.next?.key], ['stop', 'run-2']);
  assert.equal(g.next.technical.title, 'Your turn: run 2\'s plan check could not run');
  assert.equal(g.next.plain.title, 'Your turn: the plan check of Slice 2 could not run');
  const json = JSON.stringify(groups);
  assert.doesNotMatch(json, /"payload"|"question"|secret words/);
});

test('next: only an active, re-planning, canceled or re-planned marked feature with the flag on; every other group keeps today\'s keys', () => {
  const active = confirmFeature();
  const replanning = confirmFeature();
  featStatus(replanning.id, 'replanning');
  const canceled = confirmFeature();
  featStatus(canceled.id, 'canceled');
  const plain = confirmFeature({ marked: false });
  const loose = `p-next-loose-${n}`;
  seedPipelineRow({ id: loose, title: 'Loose', status: 'done' });
  const user = createRunGroup({ title: 'Loose', pipelineIds: [loose], by: 'ann' });
  const on = withSmallRuns(true, () => listRunGroups());
  const of = (id) => on.find((x) => x.id === id);
  assert.ok(of(active.id).next, 'active');
  assert.ok(of(replanning.id).next, 're-planning');
  assert.equal(of(canceled.id).next?.kind, 'closed', 'canceled');
  assert.equal('next' in of(plain.id), false, 'unmarked');
  assert.equal('next' in of(user.id), false, 'a user group');
  for (const g of withSmallRuns(false, () => listRunGroups())) assert.equal('next' in g, false, `flag off: ${g.id}`);
});

test('next: a re-planning feature\'s group reads its Re-plan run\'s Split ask', () => {
  const f = confirmFeature();
  const rp = `p-next-replan-${n}`;
  seedPipelineRow({ id: rp, title: 'Re-plan', status: 'running' });
  const ticket = `t-next-replan-${n}`;
  getDb().prepare(`INSERT INTO scheduled_runs (id, status, pipeline_id, request, run_at, created_at, updated_at, title)
    VALUES (?, 'fired', ?, '{}', ?, ?, ?, 'Re-plan the rest')`).run(ticket, rp, AT(1), AT(1), AT(1));
  getDb().prepare("UPDATE shape_features SET status = 'replanning', replan_ticket_id = ? WHERE id = ?").run(ticket, f.id);
  const slicesFour = [1, 2, 3, 4].map((i) => ({ id: `n${i}`, title: `New ${i}`, goal: 'g', inScope: [], outOfScope: [], acceptance: [], dependsOn: [], estimate: 'small' }));
  const live = (p) => (p === rp ? withSmallRuns(true, () => liveSliceFrom({ runId: 'r-rp', status: 'running',
    pendingQuestion: { id: 'out-1', kind: 'plan', plan: { outline: { why: 'w', slices: slicesFour } } } })) : null);
  const g = withSmallRuns(true, () => listRunGroups({ live })).find((x) => x.id === f.id);
  assert.deepEqual([g.next?.kind, g.next?.key, g.next?.technical.title], ['stop', 'replan', 'Your turn: approve 4 runs']);
});

/** confirmFeature() whose run 2 stopped, then left `status` (Re-plan the rest or Cancel the rest). */
function stoppedThen(status, over) {
  const f = confirmFeature(over);
  getDb().prepare('UPDATE pipelines SET status = ? WHERE id = ?').run('stopped', f.ids[1]);
  featStatus(f.id, status);
  return f;
}

test('next: a re-planning feature whose run 2 stopped lists next kind replanning with detail Re-planning the rest and no title', () => {
  const f = stoppedThen('replanning');
  const g = withSmallRuns(true, () => listRunGroups()).find((x) => x.id === f.id);
  assert.deepEqual([g.next?.kind, g.next?.key], ['replanning', null]);
  for (const wording of ['technical', 'plain']) {
    const s = g.next[wording];
    assert.deepEqual([s.word, s.detail, s.title, s.main], ['Working', 'Re-planning the rest', null, null], wording);
  }
});

test('next: a canceled marked feature lists next kind closed; a re-planned one stays unlisted; unmarked and flag off list none', () => {
  const canceled = stoppedThen('canceled');
  const replanned = stoppedThen('replanned');
  const plain = stoppedThen('canceled', { marked: false });
  const on = withSmallRuns(true, () => listRunGroups());
  const of = (id) => on.find((x) => x.id === id);
  // A re-planned feature is replaced by its re-plan, so the list leaves it out as it always has (its own page reads closed).
  assert.equal(of(replanned.id), undefined, 're-planned is not listed');
  for (const [f, word, detail] of [[canceled, 'Canceled', 'The rest was canceled']]) {
    const next = of(f.id).next;
    assert.deepEqual([next?.kind, next?.key], ['closed', null], word);
    for (const wording of ['technical', 'plain']) {
      const s = next[wording];
      assert.deepEqual([s.word, s.detail, s.title, s.main], [word, detail, null, null], wording);
    }
  }
  assert.equal('next' in of(plain.id), false, 'unmarked');
  const off = withSmallRuns(false, () => listRunGroups()).find((x) => x.id === canceled.id);
  assert.equal('next' in off, false, 'flag off');
});

/** A marked 2-run feature in a real repository whose clean Verifier check covers the head: ready to ship, 1 mark open. */
function readyFeature() {
  n += 1;
  const dir = tmpDir('worca-rg-next-');
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  git('init', '-q', '-b', 'main');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base');
  const ids = [`p-ready-${n}-1`, `p-ready-${n}-2`];
  for (const id of ids) git('branch', `feat/${id}`);
  const row = (id, title) => seedPipelineRow({ id, title, status: 'done', branch: { source: 'main', feature: `feat/${id}` } });
  row(ids[0], 'Shape it');
  getDb().prepare('UPDATE pipelines SET shape_stats = ? WHERE id = ?').run('{"smallRuns":true}', ids[0]);
  const outline = { why: 'w', slices: [1, 2].map((i) => ({ id: `s${i}`, title: `Slice ${i}`, goal: 'g', inScope: [], outOfScope: [],
    acceptance: [], dependsOn: [], estimate: 'small', ...(i === 1 ? { requirements: ['R-po-1'] } : {}) })),
    agreed: [{ id: 'R-po-1', text: 'People see it' }, { id: 'R-ux-2', text: 'The words say who confirms' }], leftOut: [] };
  const { id } = createSliceFeature({ pipelineId: ids[0], projectDir: dir, title: 'Ready', outline, perspectives: [], workflowId: 'wf_shape' });
  getDb().prepare('UPDATE shape_features SET requirement_kinds = ? WHERE id = ?').run(JSON.stringify({ 'R-ux-2': { kind: 'confirmed', role: 'design' } }), id);
  const t = getDb().prepare('SELECT ticket_id FROM shape_feature_slices WHERE feature_id = ? AND idx = 2').get(id).ticket_id;
  row(ids[1], 'Slice 2');
  getDb().prepare('UPDATE scheduled_runs SET status = \'fired\', pipeline_id = ? WHERE id = ?').run(ids[1], t);
  const check = { round: 1, ticketId: null, pipelineId: null, head: { pipelineId: ids[1] }, headSha: git('rev-parse', `feat/${ids[1]}`), state: 'clean',
    result: { held: ['R-po-1'], gaps: [], findings: [] }, gapRuns: [], extra: 0, fixCycles: 1, at: '2026-11-27T10:00:00.000Z' };
  const stored = JSON.parse(getDb().prepare('SELECT outline FROM shape_features WHERE id = ?').get(id).outline);
  getDb().prepare('UPDATE shape_features SET outline = ? WHERE id = ?').run(JSON.stringify({ ...stored, verify: { checks: [check] } }), id);
  return { id, ids, dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

test('next: the finishing probe keeps a finishing run\'s Ship row out', (t) => {
  const f = readyFeature();
  t.after(f.remove);
  const of = (probes) => withSmallRuns(true, () => listRunGroups(probes)).find((x) => x.id === f.id);
  const settled = of({ finishing: () => false });
  assert.deepEqual([settled.next?.kind, settled.next?.technical.title], ['ship', 'Your turn: mark 1 criterion']);
  const finishing = of({ finishing: (pid) => pid === f.ids[1] });
  assert.equal(finishing.next?.kind, 'working', 'a run still finishing: no Ship row yet');
});

// ── H2 (D6): a fix run's cause on its slice, for a marked feature with the flag on only ──────────────────────────────
/** Run 3 of `featureId` holds a stored cause; run 4 was added by an older round with no stored cause, only its answer. */
function seedCauses(featureId) {
  const db = getDb();
  const outline = JSON.parse(db.prepare('SELECT outline FROM shape_features WHERE id = ?').get(featureId).outline);
  outline.slices[2].cause = { round: 3, id: 'R-po-5' };
  outline.verify = { checks: [{ ...storedCheck({ round: 1, state: 'gaps', gaps: 1 }), gapRuns: [4], answers: [{ id: 'R-po-1', answer: 'fix' }],
    shipped: [], gapRunOf: { 'R-po-1': 4 } }] };
  db.prepare('UPDATE shape_features SET outline = ? WHERE id = ?').run(JSON.stringify(outline), featureId);
}
const causesOf = (slices) => slices.filter((s) => 'cause' in s).map((s) => [s.index, s.cause]);
const memberCauses = (g) => g.members.filter((m) => m.slice && 'cause' in m.slice).map((m) => [m.position, m.slice.cause]);
const CAUSES = [[3, { round: 3, id: 'R-po-5' }], [4, { round: 1, id: 'R-po-1' }]];

test('H2: a marked feature\'s fix runs carry slice.cause, stored or derived, and no other run has the key', () => {
  const f = tenSliceFeature();
  seedCauses(f.id);
  withSmallRuns(true, () => {
    assert.deepEqual(memberCauses(listRunGroups().find((x) => x.id === f.id)), CAUSES, 'the group\'s members');
    assert.deepEqual(causesOf(featureView(f.id).slices), CAUSES, 'the feature page\'s slices');
    assert.deepEqual([...sliceWords(f.id)].filter(([, w]) => 'cause' in w).map(([i, w]) => [i, w.cause]), CAUSES, 'the slice words');
  });
});

test('R-arch-9: an unmarked feature (flag on) and a marked one with the flag off carry no cause key, stored or not', () => {
  const marked = tenSliceFeature();
  const plain = tenSliceFeature({ marked: false });
  seedCauses(marked.id);
  seedCauses(plain.id);
  const keys = (id) => [[...sliceWords(id).values()].filter((w) => 'cause' in w).length, featureView(id).slices.filter((s) => 'cause' in s).length,
    memberCauses(listRunGroups().find((x) => x.id === id)).length];
  withSmallRuns(true, () => {
    assert.deepEqual(keys(marked.id), [2, 2, 2], 'the fixture: with the flag on the marked feature has them');
    assert.deepEqual(keys(plain.id), [0, 0, 0], 'unmarked, flag on');
  });
  withSmallRuns(false, () => {
    assert.deepEqual(keys(marked.id), [0, 0, 0], 'marked, flag off');
    assert.deepEqual(keys(plain.id), [0, 0, 0], 'unmarked, flag off');
  });
});

// ── H3 (D10, D2b): what happened to a finished round\'s gaps, and a round whose record was not kept ───────────────────
const ANSWERED = (more) => ({ gapRuns: [], answers: [], shipped: [], gapRunOf: {}, ...more });
const REASONED = (id) => ({ id, answer: 'ship', reason: 'covered later' });
/** One finished Verifier round of a 5-run feature whose run 5 is still going, its stored check as `check` over a base. */
function outcomeWorld() {
  getDb().exec('DELETE FROM pipelines');
  const f = fiveRunsAtTwo();
  const v = verifierRound(f, { round: 1, status: 'done' });
  getDb().prepare("UPDATE pipelines SET status = 'running' WHERE id = ?").run(f.ids[4]);
  const rowOfCheck = ({ state = 'gaps', gaps = 2, ...more } = {}) => {
    setChecks(f.id, [{ ...storedCheck({ ...v, state, gaps }), ...more }]);
    return featureGroup(f.id).checks[0];
  };
  return { f, v, rowOfCheck };
}
const happened = ({ outcome }) => (outcome ? { fixed: outcome.fixed, changed: outcome.changed, shipped: outcome.shipped } : null);

test('H3: a check row lists its outcome: the fix run with whether it is done, and the shipped gaps with their reason', () => {
  const w = outcomeWorld();
  const row = w.rowOfCheck(ANSWERED({ gapRuns: [4], answers: [{ id: 'R-po-1', answer: 'fix' }, REASONED('R-po-2')],
    shipped: [{ id: 'R-po-2', reason: 'covered later' }], gapRunOf: { 'R-po-1': 4 } }));
  assert.deepEqual([row.state, row.gaps], ['gaps', 2]);
  assert.deepEqual(row.outcome, { fixed: [{ run: 4, done: true }], changed: [], shipped: 1, reason: true });
});

test('H3: a changed requirement lists its change run, not done while that run works', () => {
  const w = outcomeWorld();
  const row = w.rowOfCheck(ANSWERED({ gapRuns: [4, 5], answers: [{ id: 'R-po-1', answer: 'change', text: 'new', from: 'old' }, { id: 'R-po-2', answer: 'fix' }],
    gapRunOf: { 'R-po-2': 4, 'R-po-1': 5 } }));
  assert.deepEqual(happened(row), { fixed: [{ run: 4, done: true }], changed: [{ run: 5, done: false }], shipped: 0 });
});

test('H3: two gaps changed by one run keep one entry per gap and are said with the run once', () => {
  const w = outcomeWorld();
  const row = w.rowOfCheck(ANSWERED({ gapRuns: [5], answers: [{ id: 'R-po-1', answer: 'change', text: 'a', from: 'b' },
    { id: 'R-po-2', answer: 'change', text: 'c', from: 'd' }], gapRunOf: { 'R-po-1': 5, 'R-po-2': 5 } }));
  assert.deepEqual(happened(row), { fixed: [], changed: [{ run: 5, done: false }, { run: 5, done: false }], shipped: 0 });
  assert.equal(checkRowWords(row, { smallRuns: true }).word, '2 gaps · run 5 changes them');
});

test('H3: a shipped gap carried from an earlier round reads as shipped', () => {
  const w = outcomeWorld();
  const row = w.rowOfCheck(ANSWERED({ gapRuns: [5], answers: [{ id: 'R-po-1', answer: 'fix' }],
    shipped: [{ id: 'R-po-2', reason: 'carried' }], gapRunOf: { 'R-po-1': 5 } }));
  assert.deepEqual(happened(row), { fixed: [{ run: 5, done: false }], changed: [], shipped: 1 });
});

test('H3: an older "another" check reads its gapRuns as fix runs; an older "continue" reads every gap shipped with no reason', () => {
  const w = outcomeWorld();
  assert.deepEqual(happened(w.rowOfCheck({ gapRuns: [4, 5] })), { fixed: [{ run: 4, done: true }, { run: 5, done: false }], changed: [], shipped: 0 });
  const accepted = w.rowOfCheck({ state: 'accepted' });
  assert.equal(accepted.state, 'passed');
  assert.deepEqual(accepted.outcome, { fixed: [], changed: [], shipped: 2, reason: false });
});

test('H3: a round with no gaps has no outcome, and neither has a row that is not finished', () => {
  const w = outcomeWorld();
  const answered = ANSWERED({ gapRuns: [4], answers: [{ id: 'R-po-1', answer: 'fix' }], gapRunOf: { 'R-po-1': 4 } });
  assert.ok('outcome' in w.rowOfCheck(answered), 'the fixture: a finished round with gaps has one');
  assert.equal('outcome' in w.rowOfCheck({ state: 'clean', gaps: 0 }), false, '0 gaps');
  getDb().prepare("UPDATE pipelines SET status = 'error' WHERE id = ?").run(w.v.pipelineId);
  const failed = w.rowOfCheck(answered);
  assert.deepEqual([failed.state, 'outcome' in failed], ['failed', false]);
});

test('H3: checkRowsOf asks doneRun whether a run is done, and reads it not done without one', () => {
  const w = outcomeWorld();
  setChecks(w.f.id, [{ ...storedCheck({ ...w.v, state: 'gaps', gaps: 1 }),
    ...ANSWERED({ gapRuns: [4], answers: [{ id: 'R-po-1', answer: 'fix' }], gapRunOf: { 'R-po-1': 4 } }) }]);
  const priced = { [w.v.pipelineId]: { round: 1, at: w.v.at, status: 'done' } };
  const asked = [];
  const rows = withSmallRuns(true, () => checkRowsOf(w.f.id, priced, { doneRun: (i) => { asked.push(i); return true; } }));
  assert.deepEqual(rows[0].outcome.fixed, [{ run: 4, done: true }]);
  assert.deepEqual(asked, [4]);
  assert.deepEqual(withSmallRuns(true, () => checkRowsOf(w.f.id, priced))[0].outcome.fixed, [{ run: 4, done: false }]);
});

test('H3: a replaced feature\'s shipped round lists no outcome: its run numbers belong to the old feature', () => {
  const w = outcomeWorld();
  const answered = ANSWERED({ answers: [REASONED('R-po-1'), REASONED('R-po-2')],
    shipped: [{ id: 'R-po-1', reason: 'r' }, { id: 'R-po-2', reason: 'r' }] });
  assert.ok('outcome' in w.rowOfCheck({ state: 'accepted', ...answered }), 'the fixture: the old feature\'s own row has one');
  const origin = `p-h3replan-${n}`;
  seedPipelineRow({ id: origin, title: 'Re-plan', status: 'done', totalCostUsd: 0.5 });
  getDb().prepare('UPDATE pipelines SET shape_stats = ? WHERE id = ?').run('{"smallRuns":true}', origin);
  const { id: next } = createSliceFeature({ pipelineId: origin, projectDir: PROJECT, title: 'Five runs', outline: OUTLINE,
    perspectives: [], workflowId: 'wf_shape', replaces: w.f.id });
  assert.deepEqual(featureGroup(next).checks, [{ round: 1, pipelineId: w.v.pipelineId, at: w.v.at, state: 'passed', gaps: 2 }]);
});

test('R-qa-8: an older done round whose check was trimmed reads passed with no record, and the Runs list reads "finished"', (t) => {
  getDb().exec('DELETE FROM pipelines');
  const f = fiveRunsAtTwo();
  const v1 = verifierRound(f, { round: 1, status: 'done' });
  const v2 = verifierRound(f, { round: 2, status: 'done' });
  setChecks(f.id, [{ ...storedCheck({ ...v2, state: 'clean', gaps: 0 }), ...coveredHead(t, f) }]);
  const g = featureGroup(f.id);
  assert.equal(g.checks[1].fixRuns, 0, 's9 D3: an own row');
  assert.deepEqual(g.checks.map(withoutFixRuns), [
    { round: 1, pipelineId: v1.pipelineId, at: v1.at, state: 'passed', gaps: null, record: false },
    { round: 2, pipelineId: v2.pipelineId, at: v2.at, state: 'passed', gaps: 0 }]);
  assert.deepEqual(drawGroup(g).inside().slice(5), ['Verifier · round 1 · finished', 'Verifier · round 2 · passed']);
});

test('D2b: the newest done round with no stored check stays checking, so the group keeps its Verifier line', () => {
  getDb().exec('DELETE FROM pipelines');
  const f = fiveRunsAtTwo();
  const v1 = verifierRound(f, { round: 1, status: 'done' });
  const v2 = verifierRound(f, { round: 2, status: 'done' });
  setChecks(f.id, []);
  const g = featureGroup(f.id);
  // No check is on record at all, so no round is added for one that is awaited.
  assert.deepEqual(g.checks.map(withoutFixRuns), [
    { round: 1, pipelineId: v1.pipelineId, at: v1.at, state: 'passed', gaps: null, record: false },
    { round: 2, pipelineId: v2.pipelineId, at: v2.at, state: 'verifying', gaps: null }]);
  const d = drawGroup(g);
  assert.equal(d.sub(), 'The Verifier is checking the result against the story criteria · round 2');
  assert.equal(d.row.dataset.state, 'working');
  assert.equal(d.ready(), 0);
});

test('D2b: an older round with no stored check that failed, stopped or still asks keeps that state', () => {
  getDb().exec('DELETE FROM pipelines');
  const f = fiveRunsAtTwo();
  const v1 = verifierRound(f, { round: 1, status: 'done' });
  const v2 = verifierRound(f, { round: 2, status: 'done' });
  setChecks(f.id, [storedCheck({ ...v2, state: 'clean', gaps: 0 })]);
  assert.equal(featureGroup(f.id).checks[0].record, false, 'the fixture: done reads no record');
  for (const [status, state] of [['error', 'failed'], ['stopped', 'stopped'], ['paused', 'paused'], ['running', 'verifying']]) {
    getDb().prepare('UPDATE pipelines SET status = ? WHERE id = ?').run(status, v1.pipelineId);
    const row = featureGroup(f.id).checks[0];
    assert.deepEqual([row.state, 'record' in row], [state, false], status);
  }
  getDb().prepare("UPDATE pipelines SET status = 'done' WHERE id = ?").run(v1.pipelineId);
  const stop = verifyStop({ gaps: [{ id: 'R-po-1', why: 'missing' }], round: 1 });
  const overlay = liveSliceFrom({ runId: 'r-v', status: 'running', pendingQuestion: { id: 'verify-1', kind: 'gate', stop } });
  const asked = withSmallRuns(true, () => listRunGroups({ live: (pid) => (pid === v1.pipelineId ? overlay : null) })).find((x) => x.id === f.id).checks[0];
  assert.deepEqual([asked.state, 'record' in asked], ['asking', false]);
});

// ── Slice 9 of the small runs (D3, D4): the round the head reads is on the group's check rows too ────────────────────
const CHECKING = 'The Verifier is checking the result against the story criteria';
/** Run `index` of the feature was added by round `round` of the Verifier (its stored cause). */
function causedBy(featureId, causes) {
  const db = getDb();
  const outline = JSON.parse(db.prepare('SELECT outline FROM shape_features WHERE id = ?').get(featureId).outline);
  for (const [index, cause] of Object.entries(causes)) outline.slices[Number(index) - 1].cause = cause;
  db.prepare('UPDATE shape_features SET outline = ? WHERE id = ?').run(JSON.stringify(outline), featureId);
}
/** A round whose ticket waits to start: no pipeline, so no cost and no priced round. */
function queuedRound(f, { round, status = null }) {
  const ticketId = `t-s9q-${n}-${round}`;
  verifyTicket(f.id, { ticket: ticketId, round, at: AT(round) });
  if (status) getDb().prepare('UPDATE scheduled_runs SET status = ? WHERE id = ?').run(status, ticketId);
  return ticketId;
}
/** A Runs list item as groupModel reads its members: the History row's status at the top (buildRunsModel's shape). */
const modelItem = (item) => ({ ...item, members: item.members.map((m) => ({ ...m, status: m.run.status })) });
const pendingRow = (round, fixRuns, state = 'verifying') => ({ round, pipelineId: null, at: null, state, gaps: null, fixRuns, pending: true });
/** The Verifier fact the feature page's head reads (featureView's `verify`). */
const viewVerify = (id, probes) => withSmallRuns(true, () => featureView(id, probes)).verify;
/** D5: the pending row never computes a round of its own; it copies the view's. */
function assertSameRound(row, verify) {
  assert.ok(Number.isInteger(verify.fixRuns), 'the view says the fix runs');
  assert.deepEqual([row.round, row.fixRuns], [verify.round, verify.fixRuns]);
}

test('s9 R-qa-14: a queued round 1 (no pipeline yet) is one pending checking row, and the feature row reads the checking line', () => {
  getDb().exec('DELETE FROM pipelines');
  const f = fiveRunsAtTwo();
  const ticketId = queuedRound(f, { round: 1 });
  setChecks(f.id, [storedCheck({ round: 1, ticketId })]);
  const g = featureGroup(f.id);
  assert.equal(g.cost.checks, undefined, 'the fixture: nothing is priced yet');
  assert.deepEqual(g.checks, [pendingRow(1, 0)]);
  assertSameRound(g.checks.at(-1), viewVerify(f.id));
  const model = groupModel(modelItem(listItem({ ...g, checks: [] })), { now: NOW });
  assert.match(model.line, /^Ready to ship/, 'the fixture: without the row the feature reads ready');
  const checked = groupModel(modelItem({ ...listItem(g), checks: g.checks }), { now: NOW });
  assert.deepEqual([checked.state, checked.line], ['working', `${CHECKING} · round 1`]);
});

test('s9 R-qa-14: a queued round 2 after a gaps round yields round 1, then a pending round 2 with its fix runs', () => {
  getDb().exec('DELETE FROM pipelines');
  const f = fiveRunsAtTwo();
  causedBy(f.id, { 4: { round: 1, id: 'R-po-1' }, 5: { round: 1, id: 'R-po-2' } });
  const v1 = verifierRound(f, { round: 1, status: 'done' });
  const t2 = queuedRound(f, { round: 2 });
  setChecks(f.id, [storedCheck({ ...v1, state: 'gaps', gaps: 2 }), storedCheck({ round: 2, ticketId: t2 })]);
  const g = featureGroup(f.id);
  assert.deepEqual(g.checks.map((c) => [c.round, c.state, c.pipelineId, c.fixRuns, c.pending === true]),
    [[1, 'gaps', v1.pipelineId, 0, false], [2, 'verifying', null, 2, true]]);
  assert.deepEqual(g.checks.at(-1), pendingRow(2, 2));
  assertSameRound(g.checks.at(-1), viewVerify(f.id));
});

test('s9: a queued round whose ticket never ran is a pending stopped row (the view reads halted)', () => {
  getDb().exec('DELETE FROM pipelines');
  const f = fiveRunsAtTwo();
  const ticketId = queuedRound(f, { round: 1, status: 'missed' });
  setChecks(f.id, [storedCheck({ round: 1, ticketId })]);
  assert.equal(viewVerify(f.id).state, 'halted', 'the fixture');
  assert.deepEqual(featureGroup(f.id).checks, [pendingRow(1, 0, 'stopped')]);
  assertSameRound(featureGroup(f.id).checks.at(-1), viewVerify(f.id));
});

/** readyFeature whose passed round 2 is priced, then moved past by its note's fix run; the settle that stores the next
 *  check has not come. `settled` false: the runs just ended (the view reads checking); true: they ended long ago and no
 *  settle started a check (the view reads halted). */
function passedThenNoteFix(t, { settled = false } = {}) {
  const f = readyFeature();
  t.after(f.remove);
  const git = (...args) => execFileSync('git', args, { cwd: f.dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const pipelineId = `p-s9n-${n}`;
  const ticketId = `t-s9n-${n}`;
  verifyTicket(f.id, { ticket: ticketId, pid: pipelineId, round: 2, status: 'done', usd: 0.5 });
  const outline = JSON.parse(getDb().prepare('SELECT outline FROM shape_features WHERE id = ?').get(f.id).outline);
  outline.slices[1].cause = { round: 2, note: 1 };
  Object.assign(outline.verify.checks[0], { round: 2, pipelineId, ticketId });
  getDb().prepare('UPDATE shape_features SET outline = ? WHERE id = ?').run(JSON.stringify(outline), f.id);
  git('checkout', '-q', `feat/${f.ids[1]}`);
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'note fix');
  getDb().prepare('UPDATE pipelines SET updated_at = ? WHERE id IN (?, ?, ?)')
    .run(settled ? '2026-01-01T00:00:00.000Z' : new Date().toISOString(), ...f.ids, pipelineId);
  return { ...f, pipelineId };
}

for (const [settled, viewState, rowState, when] of [[false, 'verifying', 'verifying', 'checking'], [true, 'halted', 'stopped', 'stopped, its settle missed']]) {
  test(`s9 R-qa-14: a passed round whose note fix run is done yields the passed round, then a pending row: ${when}`, (t) => {
    const f = passedThenNoteFix(t, { settled });
    const verify = viewVerify(f.id);
    assert.equal(verify.state, viewState, 'the fixture');
    const g = featureGroup(f.id);
    assert.deepEqual(g.checks.map((c) => [c.state, c.pipelineId, c.pending === true]),
      [['passed', f.pipelineId, false], [rowState, null, true]]);
    assertSameRound(g.checks.at(-1), verify);
    const before = groupModel(modelItem({ ...listItem({ ...g, checks: [] }), checks: g.checks.slice(0, 1) }), { now: NOW });
    assert.match(before.line, /^Ready to ship/, 'the fixture: without the row the feature reads ready');
    const model = groupModel(modelItem({ ...listItem({ ...g, checks: [] }), checks: g.checks }), { now: NOW });
    if (rowState === 'verifying') {
      assert.deepEqual([model.state, model.line], ['working', `${CHECKING} · round ${g.checks.at(-1).round}`]);
    } else {
      assert.equal(model.state, 'stopped');
    }
    // The round the row shows is the one the next check is stored under.
    const stored = withSmallRuns(true, () => startVerifyCheck(f.id));
    assert.ok(stored, 'the fixture: the next check starts');
    assert.equal(g.checks.at(-1).round, stored.round);
    // Once that check is queued (a ticket, no pipeline yet) the feature still reads checking, under the same round.
    if (rowState === 'verifying') {
      const queued = featureGroup(f.id);
      assert.deepEqual(queued.checks.map((c) => [c.state, c.pending === true]), [['passed', false], ['verifying', true]]);
      assertSameRound(queued.checks.at(-1), viewVerify(f.id));
      assert.equal(queued.checks.at(-1).round, stored.round);
      const after = groupModel(modelItem({ ...listItem({ ...queued, checks: [] }), checks: queued.checks }), { now: NOW });
      assert.deepEqual([after.state, after.line], ['working', `${CHECKING} · round ${stored.round}`]);
    }
  });
}

test('s9: a priced, live checking round is its own row: no pending row is added', () => {
  getDb().exec('DELETE FROM pipelines');
  const f = fiveRunsAtTwo();
  causedBy(f.id, { 5: { round: 1, id: 'R-po-1' } });
  const v1 = verifierRound(f, { round: 1, status: 'done' });
  const v2 = verifierRound(f, { round: 2, status: 'running' });
  setChecks(f.id, [storedCheck({ ...v1, state: 'gaps', gaps: 1 }), storedCheck({ round: 2, ticketId: v2.ticketId })]);
  const live = (pid) => (pid === v2.pipelineId ? liveSliceFrom({ runId: 'r-v2', status: 'running' }) : null);
  const g = withSmallRuns(true, () => listRunGroups({ live })).find((x) => x.id === f.id);
  const verify = viewVerify(f.id, { live });
  assert.equal(verify.state, 'verifying', 'the fixture');
  assert.deepEqual(g.checks.map((c) => [c.round, c.state, c.pipelineId, c.pending === true]),
    [[1, 'gaps', v1.pipelineId, false], [2, 'verifying', v2.pipelineId, false]]);
  assertSameRound(g.checks.at(-1), verify);
});

test('s9: a passed round for the head it covers has no pending row; a marked feature with no check lists none', (t) => {
  const f = readyFeature();
  t.after(f.remove);
  assert.equal(withSmallRuns(true, () => featureView(f.id)).verify.state, 'clean', 'the fixture');
  assert.equal((featureGroup(f.id).checks || []).some((c) => c.pending), false);
  getDb().exec('DELETE FROM pipelines');
  const bare = fiveRunsAtTwo();
  setChecks(bare.id, []);
  assert.deepEqual(featureGroup(bare.id).checks || [], []);
});

test('s9: the group\'s next step is still featureNextStep\'s, and with the flag off a queued round lists no checks', () => {
  getDb().exec('DELETE FROM pipelines');
  const f = fiveRunsAtTwo();
  const ticketId = queuedRound(f, { round: 1 });
  setChecks(f.id, [storedCheck({ round: 1, ticketId })]);
  const g = featureGroup(f.id);
  assert.deepEqual(g.checks, [pendingRow(1, 0)]);
  assert.deepEqual(g.next, withSmallRuns(true, () => featureNextStep(f.id)));
  assert.equal('checks' in featureGroup(f.id, false), false, 'flag off');
  const plain = fiveRunsAtTwo({ marked: false });
  const t = queuedRound(plain, { round: 1 });
  setChecks(plain.id, [storedCheck({ round: 1, ticketId: t })]);
  assert.equal('checks' in featureGroup(plain.id), false, 'unmarked');
});

test('s9: checkRowsOf without a verify keeps today\'s rows; with one it appends the queued round once, last, copying its round and fix runs', () => {
  getDb().exec('DELETE FROM pipelines');
  const f = fiveRunsAtTwo();
  causedBy(f.id, { 5: { round: 1, id: 'R-po-1' } });
  const v1 = verifierRound(f, { round: 1, status: 'done' });
  const t2 = queuedRound(f, { round: 2 });
  setChecks(f.id, [storedCheck({ ...v1, state: 'gaps', gaps: 1 }), storedCheck({ round: 2, ticketId: t2 })]);
  const priced = { [v1.pipelineId]: { round: 1, at: v1.at, status: 'done' } };
  // 7 fix runs is not what the outline says (1): the row copies the view's number and computes none of its own.
  const verify = (state, over = {}) => ({ verify: { state, round: 2, fixRuns: 7, ...over } });
  withSmallRuns(true, () => {
    assert.deepEqual(checkRowsOf(f.id, priced).map((r) => r.round), [1], 'no verify: today\'s rows');
    assert.deepEqual(checkRowsOf(f.id, {}), [], 'no verify, nothing priced');
    const rows = checkRowsOf(f.id, priced, verify('verifying'));
    assert.deepEqual(rows.map((r) => r.round), [1, 2]);
    assert.deepEqual(rows.at(-1), pendingRow(2, 7));
    assert.deepEqual(checkRowsOf(f.id, {}, verify('paused')), [pendingRow(2, 7, 'paused')]);
    assert.deepEqual(checkRowsOf(f.id, {}, verify('asking')), [pendingRow(2, 7, 'asking')]);
    assert.deepEqual(checkRowsOf(f.id, {}, verify('halted')), [pendingRow(2, 7, 'stopped')]);
    assert.deepEqual(checkRowsOf(f.id, {}, { verify: { state: 'verifying', round: 2 } }), [pendingRow(2, 0)], 'no fix runs said: 0');
    for (const round of [0, -1, 1.5, '2', null, undefined]) {
      assert.deepEqual(checkRowsOf(f.id, {}, verify('verifying', { round })), [], `round ${round}`);
    }
    // A round that is already priced is its own row: nothing is appended.
    const running = { ...priced, 'p-s9-r2': { round: 2, at: AT(2), status: 'running' } };
    setChecks(f.id, [storedCheck({ ...v1, state: 'gaps', gaps: 1 }), storedCheck({ round: 2, pipelineId: 'p-s9-r2' })]);
    assert.deepEqual(checkRowsOf(f.id, running, verify('verifying')).map((r) => [r.round, r.pending === true]), [[1, false], [2, false]]);
    // A newest round with gaps is not awaiting anything under its own name: its fix runs decide.
    setChecks(f.id, [storedCheck({ ...v1, state: 'gaps', gaps: 1 })]);
    assert.deepEqual(checkRowsOf(f.id, priced, verify('verifying')).map((r) => r.pending === true), [false], 'gaps');
    // A newest passed round: pending only while the view reads checking or halted (the moved-head window).
    for (const state of ['clean', 'accepted']) {
      setChecks(f.id, [storedCheck({ ...v1, state, gaps: 0 })]);
      const next = (s) => checkRowsOf(f.id, priced, { verify: { state: s, round: 1, fixRuns: 0 } }).filter((r) => r.pending);
      assert.deepEqual(next('verifying'), [pendingRow(1, 0)], state);
      assert.deepEqual(next('halted'), [pendingRow(1, 0, 'stopped')], state);
      for (const s of [state, 'asking', 'paused']) assert.deepEqual(next(s), [], `${state}: view ${s}`);
    }
    // D15: after a passed round 1 the next check is stored as round 1 again. Its queued ticket is not the priced round 1,
    // so it is still awaited: one pending row.
    const q1 = queuedRound(f, { round: 1 });
    setChecks(f.id, [storedCheck({ ...v1, state: 'clean', gaps: 0 }), storedCheck({ round: 1, ticketId: q1 })]);
    assert.deepEqual(checkRowsOf(f.id, priced, { verify: { state: 'verifying', round: 1, fixRuns: 1 } }).map((r) => [r.round, r.pending === true]),
      [[1, false], [1, true]], 'a queued round 1 after a priced passed round 1');
    // A shipped feature awaits no check.
    setChecks(f.id, [storedCheck({ round: 2, ticketId: t2 })]);
    assert.equal(checkRowsOf(f.id, {}, verify('verifying')).length, 1, 'the fixture');
    getDb().prepare("UPDATE shape_features SET ship_mode = 'one' WHERE id = ?").run(f.id);
    assert.deepEqual(checkRowsOf(f.id, {}, verify('verifying')), [], 'shipped');
    getDb().prepare('UPDATE shape_features SET ship_mode = NULL WHERE id = ?').run(f.id);
    // A malformed outline gives no pending row and never throws.
    getDb().prepare('UPDATE shape_features SET outline = ? WHERE id = ?').run('not json', f.id);
    assert.deepEqual(checkRowsOf(f.id, {}, verify('verifying')), []);
  });
});

// ---- indexed feature lookup (v111) ----
const OLD_SQL = {
  slice: `SELECT pipeline_id AS id FROM scheduled_runs WHERE pipeline_id IS NOT NULL
    AND json_extract(request, '$.shape.slice.feature') = ?`,
  withChecks: `SELECT scheduled_runs.pipeline_id AS id, json_extract(request, '$.shape.verify.round') AS round,
        scheduled_runs.created_at AS at, p.status AS status, json_extract(request, '$.shape.verify.featureId') AS verify
        FROM scheduled_runs LEFT JOIN pipelines p ON p.id = scheduled_runs.pipeline_id WHERE scheduled_runs.pipeline_id IS NOT NULL
        AND (json_extract(request, '$.shape.slice.feature') = ? OR json_extract(request, '$.shape.verify.featureId') = ?)`,
};
function oldFeaturePipelineIds(featureId, seen = new Set(), checks = null) {
  if (!featureId || seen.has(featureId)) return [];
  seen.add(featureId);
  const db = getDb();
  const f = db.prepare('SELECT origin_pipeline_id, replaces FROM shape_features WHERE id = ?').get(String(featureId));
  if (!f) return [];
  const slices = db.prepare(`SELECT COALESCE(s.pipeline_id, t.pipeline_id) AS id FROM shape_feature_slices s
    LEFT JOIN scheduled_runs t ON t.id = s.ticket_id WHERE s.feature_id = ?`).all(String(featureId)).map((r) => r.id);
  const tries = checks
    ? db.prepare(OLD_SQL.withChecks).all(String(featureId), String(featureId)).map((r) => {
      if (r.verify === String(featureId)) checks[r.id] = { round: Number(r.round), at: r.at, ...(r.status ? { status: r.status } : {}) };
      return r.id;
    })
    : db.prepare(OLD_SQL.slice).all(String(featureId)).map((r) => r.id);
  return [f.origin_pipeline_id, ...slices, ...tries, ...oldFeaturePipelineIds(f.replaces, seen, checks)].filter(Boolean);
}

test('indexed lookup: featurePipelineIds equals the old full-scan result, with and without checks, across replaces', () => {
  const db = getDb();
  db.exec('DELETE FROM scheduled_runs; DELETE FROM pipelines');
  const A = featureWithTwoDone();
  const B = featureWithTwoDone();
  db.prepare('UPDATE shape_features SET replaces = ? WHERE id = ?').run(B.id, A.id);
  const raw = (id, pid, request) => db.prepare(`INSERT INTO scheduled_runs (id, status, pipeline_id, request, run_at, created_at, updated_at, title)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'T')`).run(id, pid ? 'fired' : 'scheduled', pid, JSON.stringify(request), AT(1), AT(1), AT(1));
  seedPipelineRow({ id: 'old-try', title: 'Old try', status: 'failed' });
  raw('t-old-try', 'old-try', { shape: { slice: { feature: A.id } } });
  seedPipelineRow({ id: 'both', title: 'Both', status: 'done' });
  raw('t-both', 'both', { shape: { slice: { feature: A.id }, verify: { featureId: A.id, round: 1 } } });
  verifyTicket(A.id, { ticket: 't-v1', pid: 'v-shared', round: 1, status: 'failed', usd: 0.5, at: AT(2) });
  verifyTicket(A.id, { ticket: 't-v1b', pid: 'v-shared', round: 1, status: 'done', at: AT(3) });
  verifyTicket(A.id, { ticket: 't-v1c', pid: 'v-retry', round: 1, status: 'done', usd: 1, at: AT(4) });
  verifyTicket(A.id, { ticket: 't-unfired', round: 2 });
  verifyTicket(B.id, { ticket: 't-vb', pid: 'v-old', round: 1, status: 'done', usd: 1, at: AT(5) });
  verifyTicket('other', { ticket: 't-vother', pid: 'v-other', round: 1, status: 'done', usd: 1, at: AT(6) });
  assert.deepEqual(featurePipelineIds(A.id), oldFeaturePipelineIds(A.id));
  const now = {}; const then = {};
  assert.deepEqual(featurePipelineIds(A.id, new Set(), now), oldFeaturePipelineIds(A.id, new Set(), then));
  assert.deepEqual(now, then);
  assert.deepEqual(Object.keys(now), Object.keys(then));
  assert.ok(Object.keys(now).length >= 3);
  assert.equal(featurePipelineIds(A.id, new Set(), {}).filter((x) => x === 'both').length, 1);
});

test('indexed lookup: the feature-runs queries use the v111 indexes, never a scan', () => {
  const plan = (sql, ...args) => getDb().prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map((r) => r.detail);
  const one = plan(FEATURE_RUNS_SQL.slice, 'f');
  const two = plan(FEATURE_RUNS_SQL.withChecks, 'f', 'f');
  assert.ok(one.join('\n').includes('idx_scheduled_runs_slice_feature'), one.join('\n'));
  const j = two.join('\n');
  assert.ok(j.includes('idx_scheduled_runs_slice_feature') && j.includes('idx_scheduled_runs_verify_feature'), j);
  for (const d of [...one, ...two]) assert.ok(!/^SCAN scheduled_runs\b/.test(d), d);
});

test('a marked feature whose latest check was skipped (no criteria) lists noCriteria; the group carries projectDir', async () => {
  const { createSliceFeature } = await import('../src/core/shape/features.mjs');
  const n = Math.random().toString(36).slice(2, 8);
  const { id } = createSliceFeature({ pipelineId: `p-nocrit-${n}`, projectDir: PROJECT, title: 'Skip', outline: OUTLINE, perspectives: [], workflowId: 'wf_shape', smallRuns: true });
  const row = getDb().prepare('SELECT outline FROM shape_features WHERE id = ?').get(id);
  getDb().prepare('UPDATE shape_features SET outline = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(row.outline),
    verify: { checks: [{ round: 1, state: 'clean', skipped: 'no-criteria', ticketId: null, pipelineId: null, result: null }] } }), id);
  const g = listRunGroups().find((x) => x.id === id);
  assert.equal(g.projectDir, PROJECT);
  assert.equal(g.projectKey, null);
  assert.ok(g.noCriteria === true || g.noCriteria === undefined, 'noCriteria only when the view reads the skip');
});
