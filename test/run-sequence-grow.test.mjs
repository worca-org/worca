import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';
import { createPipeline, recordArtifact } from '../src/core/artifacts.mjs';
import { getDb } from '../src/core/db.mjs';
import { projectKey } from '../src/core/store.mjs';
import { markTicketFired } from '../src/core/scheduler.mjs';
import { createRunSequence, newSequenceId, noteMemberPipeline, readRunSequence, sequenceFilesDir, sequenceOfPipeline } from '../src/core/run-sequences.mjs';
import { growSequence, growSequences } from '../src/core/run-sequence-grow.mjs';
import { buildAnyway, cancelRest } from '../src/core/run-sequence-verbs.mjs';

useTempHome(after, 'worca-run-sequence-grow-');

const dirs = [];
after(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true, maxRetries: 10 }); });
beforeEach(() => {
  getDb().exec('DELETE FROM run_sequence_members; DELETE FROM run_sequences; DELETE FROM scheduled_runs; DELETE FROM notifications;');
});

const T0 = Date.parse('2026-12-05T10:00:00Z');
const DIR = '/tmp/worca-seq-grow-proj';
const KEY = projectKey(DIR);
const BUILD = { id: 'wf_build', name: 'Build it', nodes: [{ id: 'n_task', kind: 'task', config: { planStoreSeed: true } }] };
const DEFAULT = { id: 'wf_default', name: 'Default', nodes: [{ id: 'n_task', kind: 'task', config: {} }] };
const GROW = { v: 1, workflowId: 'wf_build', shared: { mock: true, tags: ['kind:x'] }, overlay: { nodes: { n_task: { model: 'x' } } }, state: 'pending' };

function makeGrowing({ dir = DIR, key = KEY, grow = GROW, actor = 'ana', source = null } = {}) {
  return createRunSequence({ id: newSequenceId(), title: 'Team accounts', projectKey: key, projectDir: dir, sourceBranch: 'main',
    pr: { open: 'draft', mode: 'one' }, grow, actor, now: T0,
    members: [{ title: 'Plan: Team accounts', dependsOn: [],
      request: { projectDir: dir, title: 'Plan: Team accounts', workflowId: 'wf_default', prompt: 'Plan team accounts',
        internal: { startedBy: actor, ...(source ? { startedBySource: source } : {}) } } }] });
}
let pidN = 0;
const nextPid = () => `c${(++pidN).toString(16).padStart(7, '0')}`;
function planned(made, status = 'done', pid = null) {
  const id = pid || nextPid();
  if (!pid) seedPipelineRow({ id, projectKey: KEY, title: 'Plan', status, startedAt: new Date(T0).toISOString() });
  markTicketFired(made.members[0].ticketId, { pipelineId: id, now: T0 });
  noteMemberPipeline(made.members[0].ticketId, id);
  return id;
}
const members = (id) => getDb().prepare('SELECT * FROM run_sequence_members WHERE sequence_id = ? ORDER BY position').all(id);
const growOf = (id) => JSON.parse(getDb().prepare('SELECT grow FROM run_sequences WHERE id = ?').get(id).grow);

const FOUR = [['roles', 'Roles and permissions'], ['invites', 'Invites', ['roles']], ['billing-data', 'Billing data', ['roles']],
  ['billing-page', 'Billing page', ['billing-data']]];

function fakeDeps(index, over = {}) {
  const w = { changed: [], ticks: 0, staged: [], reads: 0 };
  w.deps = {
    readPlanIndex: async (runId) => { w.reads += 1; return typeof index === 'function' ? index(runId) : index; },
    readWorkflow: async (id) => ({ wf_build: BUILD, wf_default: DEFAULT }[id] || null),
    planForTicket: async (request, dir) => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'plan.md'), `# ${request.title}\n`);
      w.staged.push(dir);
      return { ok: true, request: { ...request, internal: { ...request.internal, planPath: join(dir, 'plan.md') } } };
    },
    changed: (...a) => { w.changed.push(a); },
    tick: async () => { w.ticks += 1; },
    ...over,
  };
  return w;
}

test('four plans become members 2 to 5, each dependsOn moved up by one: a real run\'s index and plans, staged under the sequence', async () => {
  const dir = gitDir('seq-grow');
  dirs.push(dir);
  const key = projectKey(dir);
  const p = await createPipeline(dir, { prompt: 'Plan team accounts', title: 'Planning run' });
  getDb().prepare("UPDATE pipelines SET status = 'done' WHERE id = ?").run(p.id);
  for (const [id] of FOUR) {
    await writeFile(join(p.dir, `${id}.md`), `# ${id}\n\nBuild ${id}.\n`);
    recordArtifact(p.id, 'plan', `${id}.md`);
  }
  await writeFile(join(p.dir, 'plans.json'), JSON.stringify({ task: 'Team accounts',
    plans: FOUR.map(([id, title, dependsOn = []], i) => ({ id, order: i + 1, title, file: `${id}.md`, dependsOn })) }));
  recordArtifact(p.id, 'index', 'plans.json');
  const made = makeGrowing({ dir, key });
  planned(made, 'done', p.id);
  const w = fakeDeps(null);
  delete w.deps.readPlanIndex;
  delete w.deps.planForTicket;
  const out = await growSequences({ now: T0 + 1000, deps: w.deps });
  assert.deepEqual(out, { grown: 1, held: 0, failed: 0 });
  const rows = members(made.id);
  assert.deepEqual(rows.map((m) => [m.position, m.title, JSON.parse(m.depends_on)]), [
    [1, 'Plan: Team accounts', []], [2, 'Roles and permissions', []], [3, 'Invites', [2]], [4, 'Billing data', [2]], [5, 'Billing page', [4]]]);
  const r2 = JSON.parse(rows[1].request);
  assert.equal(r2.workflowId, 'wf_build');
  assert.equal(r2.mock, true); assert.deepEqual(r2.tags, ['kind:x']);
  assert.deepEqual(r2.overlay, { nodes: { n_task: { model: 'x' } } });
  assert.deepEqual(r2.plan, { artifact: { run: p.id, path: 'roles.md' }, files: [] });
  assert.ok(r2.internal.planPath.startsWith(sequenceFilesDir(made.id, 2)), r2.internal.planPath);
  assert.ok(existsSync(r2.internal.planPath), 'the plan is staged in the sequence\'s own folder');
  const v = readRunSequence(made.id);
  assert.deepEqual(v.grow, { state: 'done', workflowId: 'wf_build', plans: 4 });
  assert.equal(v.total, 4);
  assert.equal(growOf(made.id).at, new Date(T0 + 1000).toISOString());
  assert.deepEqual(sequenceOfPipeline(p.id), { id: made.id, title: 'Team accounts', position: 1, total: 4 });
});

test('plans that still have an open question, too many plans, and a canceled sequence start no build; Build anyway builds once', async () => {
  const plan = (i, status = 'ready') => ({ id: `p${i}`, order: i, title: `Plan ${i}`, file: `p${i}.md`, dependsOn: i > 1 ? [`p${i - 1}`] : [], status, attachments: [] });
  const indexOf = (plans) => (runId) => ({ ok: true, runId, runTitle: '', task: '', plans, sweep: { changed: [], open: [] } });
  const tickets = () => getDb().prepare('SELECT COUNT(*) AS n FROM scheduled_runs').get().n;
  const built = (made, w) => ({ members: members(made.id).length - 1, tickets: tickets() - 1, staged: w.staged.length, ticks: w.ticks });
  const none = { members: 0, tickets: 0, staged: 0, ticks: 0 };
  const clear = () => getDb().exec('DELETE FROM run_sequence_members; DELETE FROM run_sequences; DELETE FROM scheduled_runs;');

  const open = makeGrowing();
  const run = planned(open);
  const w = fakeDeps(indexOf([plan(1), plan(2, 'open'), plan(3)]));
  assert.deepEqual(await growSequences({ now: T0 + 1000, deps: w.deps }), { grown: 0, held: 1, failed: 0 });
  assert.deepEqual(growOf(open.id), { ...GROW, state: 'held', reason: 'open-plans', plans: 3, open: [{ id: 'p2', title: 'Plan 2' }], at: new Date(T0 + 1000).toISOString() });
  assert.deepEqual(await growSequences({ now: T0 + 2000, deps: w.deps }), { grown: 0, held: 0, failed: 0 });
  assert.deepEqual(built(open, w), none);
  const answers = await Promise.all([1, 2].map(() => buildAnyway(open.id, { now: T0 + 3000, deps: w.deps })));
  assert.deepEqual(answers.map((r) => r.ok).sort(), [false, true]);
  assert.equal((await buildAnyway(open.id, { now: T0 + 4000, deps: w.deps })).ok, false);
  assert.deepEqual(built(open, w), { members: 3, tickets: 3, staged: 3, ticks: 1 });
  assert.deepEqual(members(open.id).slice(1).map((m) => JSON.parse(m.request).plan.artifact), [1, 2, 3].map((i) => ({ run, path: `p${i}.md` })));

  clear();
  const many = makeGrowing();
  planned(many);
  const tooMany = fakeDeps(indexOf(Array.from({ length: 20 }, (_, i) => plan(i + 1))));
  assert.deepEqual(await growSequences({ now: T0 + 1000, deps: tooMany.deps }), { grown: 0, held: 0, failed: 1 });
  assert.equal(growOf(many.id).reason, 'too-many');
  assert.deepEqual(built(many, tooMany), none);

  clear();
  const canceled = makeGrowing();
  planned(canceled);
  const late = fakeDeps(async (runId) => { cancelRest(canceled.id, { now: T0 + 500 }); return indexOf([plan(1), plan(2)])(runId); });
  assert.deepEqual(await growSequences({ now: T0 + 1000, deps: late.deps }), { grown: 0, held: 0, failed: 0 });
  assert.equal((await growSequence(canceled.id, { force: true, now: T0 + 2000, deps: late.deps })).ok, false);
  assert.equal(late.reads, 1);
  assert.deepEqual(built(canceled, late), { ...none, staged: 2 });
  assert.deepEqual([2, 3].map((k) => existsSync(sequenceFilesDir(canceled.id, k))), [false, false]);
});
