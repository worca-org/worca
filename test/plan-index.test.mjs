import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { link, mkdir, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { patchFs } from './helpers/fs-gate.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { createPipeline, recordArtifact } from '../src/core/artifacts.mjs';
import { getDb } from '../src/core/db.mjs';
import { PLAN_INDEX_FILE, PLAN_INDEX_MAX_BYTES, readPlanIndex, membersFromIndex, openPlansOf } from '../src/core/plan-index.mjs';

useTempHome(after, 'worca-plan-index-');

const dirs = [];
after(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true, maxRetries: 10 }); });

const setRow = (id, sql, ...args) => getDb().prepare(`UPDATE pipelines SET ${sql} WHERE id = ?`).run(...args, id);

const WF25 = () => ({
  task: 'Team accounts: roles, invites, billing.',
  plans: [
    { id: 'p1t1', order: 1, title: 'Roles and permissions', file: 'p1t1-plan.md', dependsOn: [], status: 'ready' },
    { id: 'p2t1', order: 2, title: 'Invites', file: 'p2t1-plan.md', dependsOn: ['p1t1'], status: 'ready' },
    { id: 'p2t2', order: 3, title: 'Billing data', file: 'p2t2-plan.md', dependsOn: ['p1t1'], status: 'ready' },
    { id: 'p3t1', order: 4, title: 'Billing page', file: 'p3t1-plan.md', dependsOn: ['p2t2'], status: 'ready',
      attachments: ['team-accounts.fig'] },
  ],
  sweep: {
    changed: [{ plan: 'p3t1', what: 'Top role renamed owner to admin, to match p1t1.' }],
    open: [],
  },
});

async function planningRun({ index = WF25(), rel = PLAN_INDEX_FILE } = {}) {
  const dir = gitDir('plan-index');
  dirs.push(dir);
  const p = await createPipeline(dir, { prompt: 'Plan team accounts', title: 'Plan team accounts' });
  setRow(p.id, 'status = ?', 'done');
  for (const id of ['p1t1', 'p2t1', 'p2t2', 'p3t1']) {
    await writeFile(join(p.dir, `${id}-plan.md`), `# ${id}\n\nBuild ${id}.\n`);
    recordArtifact(p.id, 'plan', `${id}-plan.md`);
  }
  if (index !== null) {
    const at = join(p.dir, rel);
    await mkdir(join(at, '..'), { recursive: true });
    await writeFile(at, typeof index === 'string' ? index : JSON.stringify(index, null, 2));
    recordArtifact(p.id, 'index', rel);
    recordArtifact(p.id, 'result', rel);
  }
  return p;
}

const cannot = (id, why) => ({ ok: false, error: `The plan index of run ${id} cannot be read: ${why}.` });

test('the page\'s index reads: 4 plans in order, positions [], [1], [1], [3]', async () => {
  assert.equal(PLAN_INDEX_FILE, 'plans.json');
  assert.equal(PLAN_INDEX_MAX_BYTES, 262144);
  const shuffled = WF25();
  shuffled.plans.reverse();
  delete shuffled.plans[1].status;
  const run = await planningRun({ index: shuffled });
  const index = await readPlanIndex(run.id);
  assert.equal(index.ok, true, JSON.stringify(index));
  assert.equal(index.runId, run.id);
  assert.equal(index.runTitle, 'Plan team accounts');
  assert.equal(index.task, 'Team accounts: roles, invites, billing.');
  assert.deepEqual(index.plans.map((p) => p.id), ['p1t1', 'p2t1', 'p2t2', 'p3t1'], 'by order, not as listed');
  assert.deepEqual(index.plans[0], { id: 'p1t1', order: 1, title: 'Roles and permissions', file: 'p1t1-plan.md', dependsOn: [],
    status: 'ready', attachments: [] }, 'attachments missing is []');
  assert.equal(index.plans[2].status, 'ready');
  assert.deepEqual(index.sweep, { changed: [{ plan: 'p3t1', what: 'Top role renamed owner to admin, to match p1t1.' }], open: [] });
  const members = membersFromIndex(index);
  assert.deepEqual(members.map((m) => m.dependsOn), [[], [1], [1], [3]]);
  assert.deepEqual(members.map((m) => m.title), ['Roles and permissions', 'Invites', 'Billing data', 'Billing page']);
  assert.deepEqual(members[0].plan, { artifact: { run: run.id, path: 'p1t1-plan.md' }, files: [] });
  assert.deepEqual(members[3], { title: 'Billing page', plan: { artifact: { run: run.id, path: 'p3t1-plan.md' },
    files: ['team-accounts.fig'] }, dependsOn: [3] });
  const between = WF25();
  between.sweep.open = [{ plan: null, what: 'Who pays for a seat added mid-month?' }];
  const read = await readPlanIndex((await planningRun({ index: between })).id);
  assert.deepEqual(read.sweep.open, [{ plan: null, what: 'Who pays for a seat added mid-month?' }]);
});

test('openPlansOf: the open plans in order', async () => {
  const open = WF25();
  open.plans[3].status = 'open';
  open.plans[1].status = 'open';
  const index = await readPlanIndex((await planningRun({ index: open })).id);
  assert.deepEqual(openPlansOf(index), [{ id: 'p2t1', title: 'Invites' }, { id: 'p3t1', title: 'Billing page' }]);
  assert.deepEqual(openPlansOf(await readPlanIndex((await planningRun()).id)), [], 'the WF25 example as written: all ready');
});

test('refusals', async () => {
  const none = await planningRun({ index: null });
  assert.deepEqual(await readPlanIndex(none.id), { ok: false, error: `Run ${none.id} left no plan index (plans.json).` });
  assert.deepEqual(await readPlanIndex('ffffffff'), { ok: false, error: 'Run ffffffff left no plan index (plans.json).' });
  assert.deepEqual(await readPlanIndex('../etc'), { ok: false, error: 'Run ../etc left no plan index (plans.json).' });

  const big = await planningRun({ index: `${JSON.stringify(WF25())}${' '.repeat(PLAN_INDEX_MAX_BYTES)}` });
  assert.deepEqual(await readPlanIndex(big.id), cannot(big.id, 'it is larger than 256 KB'));
  const atLimit = JSON.stringify(WF25());
  const fits = await planningRun({ index: atLimit + ' '.repeat(PLAN_INDEX_MAX_BYTES - Buffer.byteLength(atLimit)) });
  assert.equal((await readPlanIndex(fits.id)).ok, true, 'exactly 256 KB is read');
  const notJson = await planningRun({ index: '{ "plans": [' });
  assert.deepEqual(await readPlanIndex(notJson.id), cannot(notJson.id, 'it is not valid JSON'));
  for (const index of [{ task: 'x' }, { plans: 'p1t1' }, [WF25()]]) {
    const r = await planningRun({ index });
    assert.deepEqual(await readPlanIndex(r.id), cannot(r.id, 'it has no plans list'), JSON.stringify(index));
  }
  const empty = await planningRun({ index: { ...WF25(), plans: [] } });
  assert.deepEqual(await readPlanIndex(empty.id), { ok: false, error: `The plan index of run ${empty.id} lists no plans.` });

  const one = async (edit, why) => {
    const index = WF25();
    edit(index.plans);
    const r = await planningRun({ index });
    assert.deepEqual(await readPlanIndex(r.id), cannot(r.id, why), why);
  };
  await one((p) => { delete p[1].id; }, 'plan 2 has no id');
  await one((p) => { p[0].id = 'P1 T1'; }, 'plan 1 has no id');
  await one((p) => { p[2].title = ''; }, 'plan p2t2 has no title');
  await one((p) => { p[2].title = 'x'.repeat(201); }, 'plan p2t2 has no title');
  await one((p) => { delete p[3].file; }, 'plan p3t1 has no file');
  await one((p) => { p[3].file = 'p9t9-plan.md'; }, 'plan p3t1 names a file the run does not have ("p9t9-plan.md")');
  await one((p) => { p[3].attachments = Array.from({ length: 9 }, (_, i) => `f${i}.png`); }, 'plan p3t1 has more than 8 attachments');

  const order = async (edit, label) => {
    const index = WF25();
    edit(index.plans);
    const r = await planningRun({ index });
    assert.deepEqual(await readPlanIndex(r.id), { ok: false, error: `The plan index of run ${r.id} is not in a valid build order.` }, label);
  };
  await order((p) => { p[3].order = 5; }, 'an order with a gap');
  await order((p) => { p[2].order = 2; }, 'an order repeated');
  await order((p) => { p[0].order = 0; p[3].order = 1; p[3].dependsOn = []; }, 'an order from 0');
  await order((p) => { p[1].dependsOn = ['p3t1']; }, 'a dependsOn on a later plan');
  await order((p) => { p[1].dependsOn = ['p2t1']; }, 'a dependsOn on itself');
  await order((p) => { p[1].dependsOn = ['p9t9']; }, 'a dependsOn on an unknown plan');
  await order((p) => { p[3].id = 'p2t2'; p[3].dependsOn = ['p1t1']; }, 'an id twice');
});

test('a file named plans.json under a folder is not the index', async () => {
  const r = await planningRun({ rel: 'x/plans.json' });
  assert.deepEqual(await readPlanIndex(r.id), { ok: false, error: `Run ${r.id} left no plan index (plans.json).` });
});

test('a deleted run or a test try left no index; an archived one says its files are gone', async () => {
  const r = await planningRun();
  setRow(r.id, 'is_test = 1');
  assert.deepEqual(await readPlanIndex(r.id), { ok: false, error: `Run ${r.id} left no plan index (plans.json).` });
  setRow(r.id, 'is_test = NULL, deleted_at = ?', new Date().toISOString());
  assert.deepEqual(await readPlanIndex(r.id), { ok: false, error: `Run ${r.id} left no plan index (plans.json).` });
  setRow(r.id, 'deleted_at = NULL, archived_at = ?', new Date().toISOString());
  assert.deepEqual(await readPlanIndex(r.id), { ok: false, error: `Run ${r.id} was archived and its files are gone.` });
  setRow(r.id, 'archived_at = NULL');
  assert.equal((await readPlanIndex(r.id)).ok, true);
});

test('an index the run\'s agent swapped for a link or a hard link is not read', async () => {
  const secretDir = gitDir('plan-index-secret');
  dirs.push(secretDir);
  const secret = join(secretDir, 'secret.json');
  await writeFile(secret, JSON.stringify(WF25()));
  const linked = await planningRun();
  await unlink(join(linked.dir, PLAN_INDEX_FILE));
  await symlink(secret, join(linked.dir, PLAN_INDEX_FILE));
  assert.deepEqual(await readPlanIndex(linked.id), { ok: false, error: `Run ${linked.id} left no plan index (plans.json).` });
  const hard = await planningRun();
  await unlink(join(hard.dir, PLAN_INDEX_FILE));
  await link(secret, join(hard.dir, PLAN_INDEX_FILE));
  assert.deepEqual(await readPlanIndex(hard.id), { ok: false, error: `Run ${hard.id} left no plan index (plans.json).` });
});

async function whenOpened(run, onOpen) {
  const restore = patchFs('open', (real) => async (p, ...a) => (String(p) === join(run.dir, PLAN_INDEX_FILE) ? onOpen(() => real(p, ...a)) : real(p, ...a)));
  try { return await readPlanIndex(run.id); } finally { restore(); }
}

test('an index that is swapped for a link right before it is opened is not read', async () => {
  const run = await planningRun();
  const file = join(run.dir, PLAN_INDEX_FILE);
  const secret = join(tmpDir('plan-index-swap-'), 'secret.json');
  await writeFile(secret, JSON.stringify(WF25()));
  let swapped = 0;
  const got = await whenOpened(run, async (open) => { swapped += 1; await unlink(file); await symlink(secret, file); return open(); });
  assert.equal(swapped, 1, 'precondition: it was swapped');
  assert.deepEqual(got, { ok: false, error: `Run ${run.id} left no plan index (plans.json).` });
});

test('of an index over the limit no more than the limit and one byte is read', async () => {
  const run = await planningRun({ index: ' '.repeat(PLAN_INDEX_MAX_BYTES * 3) });
  let bytes = 0;
  const got = await whenOpened(run, async (open) => {
    const fh = await open();
    const read = fh.read.bind(fh);
    fh.read = async (...a) => { const r = await read(...a); bytes += r.bytesRead; return r; };
    return fh;
  });
  assert.deepEqual(got, cannot(run.id, 'it is larger than 256 KB'));
  assert.equal(bytes, PLAN_INDEX_MAX_BYTES + 1);
});
