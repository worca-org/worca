import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, join } from 'node:path';
import { app, _testing } from '../ui/server.mjs';
import { _resetForTests, getDb } from '../src/core/db.mjs';
import { seedPipeline, seedWorkspacePipeline } from './helpers/db-seed.mjs';
import { addProject, removeProject, worcaHome } from '../src/core/projects.mjs';
import { projectKey } from '../src/core/store.mjs';
import { checkoutRun, withRunLock } from '../src/core/checkout.mjs';
import { createWorktree, removeWorktree } from '../src/core/worktree.mjs';
import { claimForArchive } from '../src/core/runs/run-ownership.mjs';
import { gateOpen } from './helpers/fs-gate.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const { runs } = _testing.ctx;

let srv, base, home, prevHome, PROJECT;

async function post(path, body) {
  const r = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
}

before(async () => {
  home = tmpDir('worca-cc-bulk-api-');
  prevHome = process.env.WORCA_HOME; process.env.WORCA_HOME = home;
  _resetForTests();
  PROJECT = tmpDir('worca-cc-bulk-proj-');
  await addProject({ name: 'bulk-proj', path: PROJECT });
  srv = appServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
afterEach(() => runs.clear());
function listen() {
  const frames = [];
  const ws = { OPEN: 1, readyState: 1, send: (t) => frames.push(JSON.parse(t)) };
  _testing.sockets.add(ws);
  return { frames, close: () => _testing.sockets.delete(ws) };
}
after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  runs.clear();
  _resetForTests();
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  await rm(home, { recursive: true, force: true });
  if (PROJECT) await rm(PROJECT, { recursive: true, force: true });
});

test('API: Archive skips a live run and names it; restore (Undo) brings the archived run back', async () => {
  const done = (await seedPipeline(PROJECT, { status: 'done', title: 'Done run' })).id;
  runs.set('r2', { id: 'r2', pipelineId: 'p-busy', status: 'running', title: 'Busy run', orch: { stop() {} } });
  const r = await post('/api/runs/bulk', { action: 'archive', targets: [{ pipelineId: done }, { runId: 'r2', pipelineId: 'p-busy' }] });
  assert.deepEqual(r.body.done.map((d) => d.id), [done]);
  assert.deepEqual(r.body.skipped.map((s) => [s.title, s.reason]), [['Busy run', 'still running']]);
  assert.ok(getDb().prepare('SELECT archived_at FROM pipelines WHERE id = ?').get(done).archived_at);
  const u = await post('/api/runs/bulk', { action: 'restore', targets: [{ pipelineId: done }] });
  assert.deepEqual(u.body.done.map((d) => d.id), [done]);
  assert.equal(getDb().prepare('SELECT archived_at FROM pipelines WHERE id = ?').get(done).archived_at, null);
});

test('API: Delete skips a live run ("stop it first") and stamps a finished one; a bad action or target is 400', async () => {
  const done = (await seedPipeline(PROJECT, { status: 'done', title: 'Old run' })).id;
  runs.set('r3', { id: 'r3', pipelineId: 'p-busy', status: 'running', title: 'Busy run', orch: { stop() {} } });
  const d = await post('/api/runs/bulk', { action: 'delete', targets: [{ pipelineId: done }, { runId: 'r3' }] });
  assert.deepEqual(d.body.skipped.map((s) => s.reason), ['still running; stop it first']);
  assert.ok(getDb().prepare('SELECT deleted_at FROM pipelines WHERE id = ?').get(done).deleted_at);
  assert.equal((await post('/api/runs/bulk', { action: 'explode' })).status, 400);
  assert.equal((await post('/api/runs/bulk', { action: 'stop', targets: [null] })).status, 400);
});

test('API: an interrupted run archives and deletes, resume point or not; Stop still skips it', async () => {
  const rp = { v: 2, nodeId: 'n1' };
  const dead = (await seedPipeline(PROJECT, { status: 'interrupted', title: 'Dead run', resumePoint: null })).id;
  const parked = (await seedPipeline(PROJECT, { status: 'interrupted', title: 'Parked run', resumePoint: rp })).id;
  const gone = (await seedPipeline(PROJECT, { status: 'interrupted', title: 'Gone run', resumePoint: rp })).id;
  const h = await fetch(`${base}/api/history`).then((r) => r.json());
  const listed = Object.fromEntries(h.pipelines.filter((p) => p.id === dead || p.id === parked).map((p) => [p.id, p.resumable]));
  assert.deepEqual(listed, { [dead]: false, [parked]: true });
  const st = await post('/api/runs/bulk', { action: 'stop', targets: [{ pipelineId: parked }] });
  assert.deepEqual(st.body.skipped.map((s) => [s.title, s.reason]), [['Parked run', 'interrupted; resume it first']]);
  runs.set('r-parked', { id: 'r-parked', pipelineId: parked, projectDir: PROJECT, status: 'interrupted', title: 'Parked run' });
  const tab = listen();
  const r = await post('/api/runs/bulk', { action: 'archive', targets: [{ pipelineId: dead }, { pipelineId: parked }] });
  tab.close();
  assert.deepEqual([r.body.done.map((d) => d.id), r.body.skipped], [[dead, parked], []]);
  for (const id of [dead, parked]) assert.ok(getDb().prepare('SELECT archived_at FROM pipelines WHERE id = ?').get(id).archived_at);
  assert.equal(runs.has('r-parked'), false);
  assert.deepEqual(tab.frames.filter((f) => f.type === 'pipelines-changed').map((f) => f.removedRunIds), [['r-parked']]);
  await post('/api/runs/bulk', { action: 'restore', targets: [{ pipelineId: parked }] });
  assert.equal(getDb().prepare('SELECT resume_point FROM pipelines WHERE id = ?').get(parked).resume_point, null);
  const h2 = await fetch(`${base}/api/history`).then((r) => r.json());
  assert.deepEqual(h2.pipelines.filter((p) => p.id === parked).map((p) => p.resumable), [false]);
  const del = await post('/api/runs/bulk', { action: 'delete', targets: [{ pipelineId: gone }] });
  assert.deepEqual([del.body.done.map((d) => d.id), del.body.skipped], [[gone], []]);
  assert.ok(getDb().prepare('SELECT deleted_at FROM pipelines WHERE id = ?').get(gone).deleted_at);
});

test('API: the run\'s own Archive (DELETE /api/runs/:id) takes an interrupted run that could still resume', async () => {
  const id = (await seedPipeline(PROJECT, { status: 'interrupted', title: 'Parked one', resumePoint: { v: 2, nodeId: 'n1' } })).id;
  runs.set('r-one', { id: 'r-one', pipelineId: id, projectDir: PROJECT, status: 'interrupted', title: 'Parked one' });
  const tab = listen();
  const one = await fetch(`${base}/api/runs/${id}?projectKey=${projectKey(PROJECT)}`, { method: 'DELETE' });
  tab.close();
  assert.equal(one.status, 200, await one.text());
  assert.ok(getDb().prepare('SELECT archived_at FROM pipelines WHERE id = ?').get(id).archived_at);
  assert.equal(runs.has('r-one'), false);
  assert.deepEqual(tab.frames.filter((f) => f.type === 'pipelines-changed').map((f) => f.removedRunIds), [['r-one']]);
});

test('API: an interrupted run whose project was removed lists as not resumable, archives and deletes; Resume says why', async () => {
  const gone = tmpDir('worca-cc-bulk-gone-');
  try {
    await addProject({ name: 'calculator', path: gone });
    const rp = { version: 2, nodeId: 'n1' };
    const a = (await seedPipeline(gone, { status: 'interrupted', title: 'Calc one', resumePoint: rp })).id;
    const b = (await seedPipeline(gone, { status: 'interrupted', title: 'Calc two', resumePoint: rp })).id;
    const c = (await seedPipeline(gone, { status: 'interrupted', title: 'Calc three', resumePoint: rp })).id;
    await removeProject('calculator', { pruneWaitMs: 0 });
    const h = await fetch(`${base}/api/history`).then((r) => r.json());
    assert.deepEqual(h.pipelines.filter((p) => p.id === a).map((p) => p.resumable), [false]);
    const res = await post('/api/resume', { pipelineId: a });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /not onboarded on this machine/);
    const ar = await post('/api/runs/bulk', { action: 'archive', targets: [{ pipelineId: a }] });
    assert.deepEqual([ar.body.done.map((d) => d.id), ar.body.skipped], [[a], []]);
    assert.ok(getDb().prepare('SELECT archived_at FROM pipelines WHERE id = ?').get(a).archived_at);
    const del = await post('/api/runs/bulk', { action: 'delete', targets: [{ pipelineId: b }] });
    assert.deepEqual([del.body.done.map((d) => d.id), del.body.skipped], [[b], []]);
    const one = await fetch(`${base}/api/runs/${c}?projectKey=${projectKey(gone)}`, { method: 'DELETE' });
    assert.equal(one.status, 200, await one.text());
    assert.ok(getDb().prepare('SELECT archived_at FROM pipelines WHERE id = ?').get(c).archived_at);
  } finally { await rm(gone, { recursive: true, force: true }); }
});

test('API: an interrupted workspace run whose workspace is gone lists as not resumable, archives, and Resume says why', async () => {
  const members = [{ projectKey: projectKey(PROJECT), projectDir: PROJECT, projectName: 'bulk-proj' }];
  const { id } = await seedWorkspacePipeline(PROJECT, 'wks-gone-0000aaaa', { status: 'interrupted', title: 'WS run', resumePoint: { version: 2, nodeId: 'n1' }, projects: members }, members);
  const h = await fetch(`${base}/api/history`).then((r) => r.json());
  assert.deepEqual(h.pipelines.filter((p) => p.id === id).map((p) => p.resumable), [false]);
  const res = await post('/api/resume', { pipelineId: id });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /workspace for this pipeline .* not onboarded on this machine/);
  const ar = await post('/api/runs/bulk', { action: 'archive', targets: [{ pipelineId: id }] });
  assert.deepEqual([ar.body.done.map((d) => d.id), ar.body.skipped], [[id], []]);
});

const stamps = (id) => ({ ...getDb().prepare('SELECT archived_at, deleted_at FROM pipelines WHERE id = ?').get(id) });
const answered = (promise, ms = 300) => Promise.race([promise.then(() => 'answered'), new Promise((r) => setTimeout(() => r('waiting'), ms))]);

test('API: bulk Archive, Delete and Restore, and one run\'s own Archive, Restore and Discard, each wait for the run lock', async () => {
  const seed = async ({ archived = false } = {}) => {
    const run = await seedPipeline(PROJECT, { status: 'done', title: 'Locked run' });
    if (archived) getDb().prepare("UPDATE pipelines SET archived_at = '2026-12-01T00:00:00.000Z' WHERE id = ?").run(run.id);
    return run;
  };
  const scope = `projectKey=${projectKey(PROJECT)}`;
  const one = async (method, path) => { const r = await fetch(`${base}${path}`, { method }); assert.equal(r.status, 200, await r.text()); };
  const bulk = (action) => async ({ id }) => { const r = await post('/api/runs/bulk', { action, targets: [{ pipelineId: id }] }); assert.deepEqual(r.body.done.map((d) => d.id), [id]); };
  await checkRows([
    { name: 'bulk archive', ask: bulk('archive') },
    { name: 'bulk delete', ask: bulk('delete') },
    { name: 'bulk restore', ask: bulk('restore'), archived: true },
    { name: 'Archive of one run, named by its folder', ask: ({ dir }) => one('DELETE', `/api/runs/${basename(dir)}?${scope}`) },
    { name: 'Restore of one run', ask: ({ id }) => one('POST', `/api/runs/${id}/restore?${scope}`), archived: true },
    { name: 'Discard of one run\'s kept worktree', ask: ({ id }) => one('POST', `/api/runs/${id}/discard-worktree?${scope}`), stamped: false },
  ].map(({ name, ask, archived, stamped = true }) => ({ name, run: async () => {
    const run = await seed({ archived });
    const before = stamps(run.id);
    let done;
    await withRunLock(run.id, async () => {
      done = ask(run);
      assert.equal(await answered(done), 'waiting', name);
      assert.deepEqual(stamps(run.id), before, `${name}: nothing happens before its turn`);
    });
    await done;
    if (stamped) assert.notDeepEqual(stamps(run.id), before, name);
  } })));
});

test('API: a Check out while bulk Archive or Delete looks at the run comes after it, and never loses a file to it', { timeout: 30_000 }, async () => {
  const repo = templateRepo('bulk-checkout', { branch: 'main', user: true, files: { 'README.md': '# hi\n' } });
  await addProject({ name: 'bulk-checkout', path: repo });
  await checkRows(['archive', 'delete'].map((action) => ({ name: action, run: async () => {
    const feature = `worca-cc/bulk-${action}`;
    assert.equal(spawnSync('git', ['branch', feature], { cwd: repo }).status, 0);
    const { id, key, dir } = await seedPipeline(repo, { status: 'done', title: 'Raced run',
      branch: { source: 'main', feature, runRootMode: 'detached', worktreeRemoved: true, branchKept: true } });
    await writeFile(join(dir, 'overview.json'), '{}');
    const look = gateOpen((p) => p === join(dir, 'overview.json'));
    let checkout;
    try {
      const bulk = post('/api/runs/bulk', { action, targets: [{ pipelineId: id }] });
      await look.atGate;
      checkout = post(`/api/runs/${id}/checkout?projectKey=${key}`, {});
      if (await answered(checkout, 1000) === 'answered') await writeFile(join((await checkout).body.members[0].worktreeDir, 'mine.txt'), 'my work\n');
      look.release();
      assert.deepEqual((await bulk).body.done.map((d) => d.id), [id]);
    } finally { look.release(); look.restore(); }
    assert.equal((await checkout).status, 404, 'the run is archived: no checkout was given and then taken away');
  } })));
});

test('API: Archive and Delete leave a run alone whose work was never committed, until the person was asked about just that', async () => {
  const repo = templateRepo('bulk-uncommitted', { branch: 'main', user: true, files: { 'README.md': '# hi\n' } });
  await addProject({ name: 'bulk-uncommitted', path: repo });
  const cutShort = async (feature) => {
    const { id, key } = await seedPipeline(repo, { status: 'done', title: 'Cut short' });
    const { worktreeDir } = await createWorktree({ projectDir: repo, pipelineId: id, sourceBranch: 'main', featureBranch: feature, baseDir: join(worcaHome(), 'runs', id, 'repos'), checkoutName: 'm' });
    getDb().prepare('UPDATE pipelines SET branch = ? WHERE id = ?').run(JSON.stringify({ source: 'main', feature, runRootMode: 'detached', worktreeDir }), id);
    await writeFile(join(worktreeDir, 'work.txt'), 'x');
    return { id, key, worktreeDir };
  };
  const one = (r, more = '') => fetch(`${base}/api/runs/${r.id}?projectKey=${r.key}${more}`, { method: 'DELETE' }).then(async (res) => ({ status: res.status, body: await res.json() }));
  const bulk = (action) => async (r, ...told) => (await post('/api/runs/bulk', { action, targets: [{ pipelineId: r.id }], ...Object.fromEntries(told.map((kind) => [kind, [r.id]])) })).body;
  await checkRows(['archive', 'delete'].map((action) => ({ name: `bulk ${action}`, run: async () => {
    const r = await cutShort(`worca-cc/cut-${action}`);
    const out = await bulk(action)(r);
    assert.deepEqual([out.done, out.skipped], [[], [{ id: r.id, title: 'Cut short', reason: `it has uncommitted changes in ${r.worktreeDir}`, lost: ['uncommitted'] }]]);
    assert.ok(existsSync(join(r.worktreeDir, 'work.txt')));
    assert.deepEqual((await bulk(action)(r, 'uncommitted')).done.map((d) => d.id), [r.id], 'one that was asked about goes');
    assert.equal(existsSync(r.worktreeDir), false);
    const [named, other] = [await cutShort(`worca-cc/cut-named-${action}`), await cutShort(`worca-cc/cut-other-${action}`)];
    const both = (await post('/api/runs/bulk', { action, targets: [{ pipelineId: named.id }, { pipelineId: other.id }], uncommitted: [named.id] })).body;
    assert.deepEqual([both.done, both.skipped].map((list) => list.map((d) => d.id)), [[named.id], [other.id]], 'a yes for one run is no yes for another');
    assert.ok(existsSync(join(other.worktreeDir, 'work.txt')));
  } })).concat([{ name: 'the run\'s own Archive', run: async () => {
    const r = await cutShort('worca-cc/cut-own');
    assert.deepEqual(await one(r), { status: 409, body: { error: `Changes in ${r.worktreeDir} were never committed. Archive deletes them for good.`, code: 'UNAPPLIED_CHANGES', lost: ['uncommitted'] } });
    assert.ok(existsSync(join(r.worktreeDir, 'work.txt')));
    assert.equal((await one(r, '&uncommitted=1')).status, 200);
    assert.equal(existsSync(r.worktreeDir), false);
  } }]).concat(['archive', 'delete', 'own'].map((way) => ({ name: `a run that would also lose Folder changes (${way}): a yes to one of the two is no yes to the other`, run: async () => {
    const r = await cutShort(`worca-cc/cut-both-${way}`);
    const copyDir = join(worcaHome(), 'runs', r.id, 'repos', 'k2');
    mkdirSync(copyDir);
    const branches = { [r.key]: { source: 'main', feature: `worca-cc/cut-both-${way}`, worktreeDir: r.worktreeDir }, k2: { copyDir } };
    getDb().prepare("UPDATE pipelines SET target = 'workspace', workspace_key = 'wks-cut-0000aaaa', workspace_meta = ? WHERE id = ?")
      .run(JSON.stringify({ projects: [{ projectKey: r.key, projectDir: repo, workMode: 'git' }, { projectKey: 'k2', projectDir: repo, workMode: 'folder' }], branches }), r.id);
    const [copy, dirty] = way === 'own' ? ['The run holds changes that were not applied to your folder.', `Changes in ${r.worktreeDir} were never committed.`]
      : ['it holds changes that were not applied', `it has uncommitted changes in ${r.worktreeDir}`];
    const ask = async (...told) => {
      if (way !== 'own') { const { done, skipped: [s] } = await bulk(way)(r, ...told); return s ? [s.reason, s.lost] : done.map((d) => d.id); }
      const { status, body } = await fetch(`${base}/api/runs/${r.id}?workspaceId=wks-cut-0000aaaa${told.map((kind) => `&${kind}=1`).join('')}`, { method: 'DELETE' }).then(async (res) => ({ status: res.status, body: await res.json() }));
      return status === 409 ? [body.error.replace(' Archive deletes them for good.', ''), body.lost] : [body.id];
    };
    assert.deepEqual(await ask(), [[copy, dirty].join(way === 'own' ? ' ' : ' and '), ['unapplied', 'uncommitted']]);
    assert.deepEqual(await ask('unapplied'), [dirty, ['uncommitted']]);
    assert.deepEqual(await ask('uncommitted'), [copy, ['unapplied']]);
    assert.deepEqual([existsSync(join(r.worktreeDir, 'work.txt')), existsSync(copyDir)], [true, true]);
    assert.deepEqual(await ask('unapplied', 'uncommitted'), [r.id]);
    assert.deepEqual([existsSync(r.worktreeDir), existsSync(copyDir)], [false, false]);
  } }))).concat([{ name: 'a clean checkout of a project whose config Worca refuses: git cannot tell, and that is what is said', run: async () => {
    const r = await cutShort('worca-cc/cut-untold');
    for (const args of [['add', '-A'], ['commit', '-qm', 'work'], ['config', 'remote.origin.uploadpack', 'touch x; git-upload-pack']]) assert.equal(spawnSync('git', args, { cwd: r.worktreeDir }).status, 0);
    try {
      const why = `git cannot tell whether all changes in ${r.worktreeDir} are committed`;
      assert.deepEqual((await bulk('archive')(r)).skipped, [{ id: r.id, title: 'Cut short', reason: why, lost: ['uncommitted'] }]);
      assert.deepEqual(await one(r), { status: 409, body: { error: `G${why.slice(1)}. If not, Archive deletes them for good.`, code: 'UNAPPLIED_CHANGES', lost: ['uncommitted'] } });
      const copyDir = join(worcaHome(), 'runs', r.id, 'repos', 'k2');
      mkdirSync(copyDir);
      const branches = { [r.key]: { source: 'main', feature: 'worca-cc/cut-untold', worktreeDir: r.worktreeDir }, k2: { copyDir } };
      getDb().prepare("UPDATE pipelines SET target = 'workspace', workspace_key = 'wks-cut-0000aaaa', workspace_meta = ? WHERE id = ?")
        .run(JSON.stringify({ projects: [{ projectKey: r.key, projectDir: repo, workMode: 'git' }, { projectKey: 'k2', projectDir: repo, workMode: 'folder' }], branches }), r.id);
      const both = await fetch(`${base}/api/runs/${r.id}?workspaceId=wks-cut-0000aaaa`, { method: 'DELETE' }).then((res) => res.json());
      assert.deepEqual([both.error, both.lost], [`The run holds changes that were not applied to your folder. Archive deletes them for good. G${why.slice(1)}. If not, Archive deletes them for good.`, ['unapplied', 'uncommitted']]);
      assert.ok(existsSync(r.worktreeDir));
    } finally { spawnSync('git', ['config', '--unset', 'remote.origin.uploadpack'], { cwd: repo }); }
  } }, ...(process.platform === 'win32' || process.getuid?.() === 0 ? [] : ['archive', 'delete', 'own']).map((way) => ({ name: `all work committed, but in a folder that git may not open nobody can tell (${way})`, run: async () => {
    const r = await cutShort(`worca-cc/cut-shut-${way}`);
    for (const args of [['add', '-A'], ['commit', '-qm', 'work']]) assert.equal(spawnSync('git', args, { cwd: r.worktreeDir }).status, 0);
    const shut = join(r.worktreeDir, 'notes');
    await mkdir(shut);
    await writeFile(join(shut, 'only-copy.txt'), 'x');
    await chmod(shut, 0);
    const why = `git cannot tell whether all changes in ${r.worktreeDir} are committed`;
    try {
      if (way === 'own') assert.deepEqual(await one(r), { status: 409, body: { error: `G${why.slice(1)}. If not, Archive deletes them for good.`, code: 'UNAPPLIED_CHANGES', lost: ['uncommitted'] } });
      else assert.deepEqual(await bulk(way)(r).then(({ done, skipped }) => [done, skipped]), [[], [{ id: r.id, title: 'Cut short', reason: why, lost: ['uncommitted'] }]]);
      assert.ok(existsSync(join(r.worktreeDir, 'README.md')), 'nothing went before the question');
    } finally { await chmod(shut, 0o755); }
    assert.ok(existsSync(join(shut, 'only-copy.txt')));
    if (way === 'own') assert.equal((await one(r, '&uncommitted=1')).status, 200);
    else assert.deepEqual((await bulk(way)(r, 'uncommitted')).done.map((d) => d.id), [r.id]);
    assert.equal(existsSync(r.worktreeDir), false);
  } })), { name: 'a person\'s own edits in a checkout they asked for: nobody can say that these may go', run: async () => {
    const r = await cutShort('worca-cc/cut-person');
    for (const args of [['add', '-A'], ['commit', '-qm', 'work']]) assert.equal(spawnSync('git', args, { cwd: r.worktreeDir }).status, 0);
    const { members: [m] } = await checkoutRun({ id: r.id });
    await writeFile(join(m.worktreeDir, 'theirs.txt'), 'x');
    assert.deepEqual(await one(r), { status: 409, body: { error: `cannot archive: the checkout at ${m.worktreeDir} has uncommitted changes; commit or discard them first` } });
    assert.ok(existsSync(join(m.worktreeDir, 'theirs.txt')));
    await rm(join(m.worktreeDir, 'theirs.txt'));
    assert.equal(spawnSync('git', ['config', 'remote.origin.uploadpack', 'touch x; git-upload-pack'], { cwd: repo }).status, 0);
    try {
      assert.deepEqual(await one(r), { status: 409, body: { error: `cannot archive: git cannot tell whether all changes in the checkout at ${m.worktreeDir} are committed; look there, then discard the checkout first` } });
      assert.ok(existsSync(m.worktreeDir));
    } finally { spawnSync('git', ['config', '--unset', 'remote.origin.uploadpack'], { cwd: repo }); }
  } }, { name: 'a person\'s checkout that came back after the run was archived, with no edits in it: a second Archive leaves it too', run: async () => {
    const r = await cutShort('worca-cc/cut-back');
    for (const args of [['add', '-A'], ['commit', '-qm', 'work']]) assert.equal(spawnSync('git', args, { cwd: r.worktreeDir }).status, 0);
    const { members: [m] } = await checkoutRun({ id: r.id });
    const root = join(worcaHome(), 'runs', r.id);
    renameSync(root, `${root}-away`);
    assert.equal((await one(r)).status, 200);
    renameSync(`${root}-away`, root);
    assert.deepEqual(await one(r), { status: 409, body: { error: `cannot archive: ${m.worktreeDir} came back after the run was archived, and may hold work that is nowhere else; restore the run, then discard its checkout` } });
    assert.ok(existsSync(m.worktreeDir));
  } }, { name: 'one whose work was committed, and whose agent left a program that writes into its folder: nothing to ask', run: async () => {
    const r = await cutShort('worca-cc/cut-late');
    for (const args of [['add', '-A'], ['commit', '-qm', 'work']]) assert.equal(spawnSync('git', args, { cwd: r.worktreeDir }).status, 0);
    await removeWorktree({ projectDir: repo, worktreeDir: r.worktreeDir, force: true });
    getDb().prepare("UPDATE pipelines SET branch = json_set(branch, '$.worktreeRemoved', json('true'), '$.workSettled', json('true')) WHERE id = ?").run(r.id);
    await mkdir(r.worktreeDir, { recursive: true });
    await writeFile(join(r.worktreeDir, 'server.log'), 'x');
    assert.deepEqual((await bulk('archive')(r)).done.map((d) => d.id), [r.id]);
    assert.equal(existsSync(r.worktreeDir), false);
  } }, { name: 'one that was committed by hand meanwhile', run: async () => {
    const r = await cutShort('worca-cc/cut-clean');
    for (const args of [['add', '-A'], ['commit', '-qm', 'work']]) assert.equal(spawnSync('git', args, { cwd: r.worktreeDir }).status, 0);
    assert.equal((await one(r)).status, 200);
  } }]));
});

const ANSWER_MS = 20_000;
const askArchive = async (way, { id, scope, told = [] }) => {
  const signal = AbortSignal.timeout(ANSWER_MS);
  if (way === 'own') return (await fetch(`${base}/api/runs/${id}?${scope}${told.map((kind) => `&${kind}=1`).join('')}`, { method: 'DELETE', signal })).status === 200;
  const r = await fetch(`${base}/api/runs/bulk`, { method: 'POST', signal, headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'archive', targets: [{ pipelineId: id }], ...Object.fromEntries(told.map((kind) => [kind, [id]])) }) });
  return (await r.json()).done.length === 1;
};

test('API: Archive of a checked-out run answers and takes the checkout along, although both steps need the run lock', async () => {
  const repo = templateRepo('bulk-out', { branch: 'main', user: true, files: { 'README.md': '# hi\n' } });
  await checkRows(['bulk', 'own'].map((way) => ({ name: way, run: async () => {
    const feature = `worca-cc/out-${way}`;
    assert.equal(spawnSync('git', ['branch', feature], { cwd: repo }).status, 0);
    const { id, key } = await seedPipeline(repo, { status: 'done', title: 'Checked out',
      branch: { source: 'main', feature, runRootMode: 'detached', worktreeRemoved: true, branchKept: true } });
    const { members: [m] } = await checkoutRun({ id });
    assert.equal(await askArchive(way, { id, scope: `projectKey=${key}` }), true);
    assert.deepEqual([existsSync(m.worktreeDir), !!stamps(id).archived_at], [false, true]);
  } })));
});

test('API: an Archive that is refused for changes not applied leaves the checkout of the run\'s Git project in place', async () => {
  const repo = templateRepo('bulk-mixed', { branch: 'main', user: true, files: { 'README.md': '# hi\n' } });
  await checkRows(['bulk', 'own'].map((way) => ({ name: way, run: async () => {
    const feature = `worca-cc/mixed-${way}`;
    assert.equal(spawnSync('git', ['branch', feature], { cwd: repo }).status, 0);
    const { id, key } = await seedPipeline(repo, { status: 'done', title: 'Mixed run' });
    const copyDir = join(worcaHome(), 'runs', id, 'repos', 'k2');
    mkdirSync(copyDir, { recursive: true });
    const branches = { [key]: { source: 'main', feature, runRootMode: 'detached', worktreeRemoved: true, branchKept: true }, k2: { copyDir } };
    getDb().prepare("UPDATE pipelines SET target = 'workspace', workspace_key = 'wks-mixed-0000aaaa', workspace_meta = ? WHERE id = ?")
      .run(JSON.stringify({ projects: [{ projectKey: key, projectDir: repo, workMode: 'git' }, { projectKey: 'k2', projectDir: repo, workMode: 'folder' }], branches }), id);
    const { members: [m] } = await checkoutRun({ id, members: [key] });
    const run = { id, scope: 'workspaceId=wks-mixed-0000aaaa' };
    assert.equal(await askArchive(way, run), false);
    assert.ok(existsSync(join(m.worktreeDir, 'README.md')));
    assert.equal(await askArchive(way, { ...run, told: ['unapplied'] }), true);
    assert.equal(existsSync(m.worktreeDir), false);
  } })));
});

test('API: an archive the server stopped in is finished by the next Archive, and by Delete', async () => {
  await checkRows([
    { name: 'archive', action: 'archive' },
    { name: 'delete', action: 'delete' },
  ].map(({ name, action }) => ({ name, run: async () => {
    const { id, dir } = await seedPipeline(PROJECT, { status: 'done', title: 'Cut short' });
    await writeFile(join(dir, 'prompt.md'), 'secret plan\n');
    const claim = claimForArchive(id);
    const r = await post('/api/runs/bulk', { action, targets: [{ pipelineId: id }] });
    assert.deepEqual([r.body.done.map((d) => d.id), existsSync(dir)], [[id], false]);
    assert.equal(stamps(id).archived_at, claim);
    assert.equal(!!stamps(id).deleted_at, action === 'delete');
  } })));

  const { id } = await seedPipeline(PROJECT, { status: 'done', title: 'Archived long ago' });
  for (const action of ['archive', 'delete', 'delete']) await post('/api/runs/bulk', { action, targets: [{ pipelineId: id }] });
  const said = getDb().prepare('SELECT text FROM pipeline_events WHERE pipeline_id = ?').all(id).map((e) => e.text).filter((t) => /^Run (archived|deleted)/.test(t));
  assert.deepEqual(said.map((t) => t.split(' ')[1].replace(/\W/g, '')), ['archived', 'deleted'], 'deleting a run that was archived is said, once');
});

test('API: Delete of a run whose archive left a folder behind never takes the branch a newer run made under that name', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const repo = templateRepo('bulk-reuse', { branch: 'main', user: true, files: { 'README.md': '# hi\n' } });
  await addProject({ name: 'bulk-reuse', path: repo });
  const git = (...args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' }).stdout.trim();
  const feature = 'worca-cc/same-name';
  const run = (title) => seedPipeline(repo, { status: 'done', title, branch: { source: 'main', feature, runRootMode: 'detached', worktreeRemoved: true, branchKept: true } });
  git('branch', feature);
  const a = await run('Run A');
  const locked = join(worcaHome(), 'runs', a.id, 'locked');
  await mkdir(locked, { recursive: true }); await writeFile(join(locked, 'x'), 'x'); await chmod(locked, 0o500);
  try { assert.deepEqual((await post('/api/runs/bulk', { action: 'archive', targets: [{ pipelineId: a.id }] })).body.done.map((d) => d.id), [a.id]); }
  finally { await chmod(locked, 0o700); }
  assert.equal(git('branch', '--list', feature), '', 'precondition: the branch of A is gone');
  git('checkout', '-q', '-b', feature); git('commit', '-q', '--allow-empty', '-m', 'work of B'); git('checkout', '-q', 'main');
  const tip = git('rev-parse', feature);
  const b = await run('Run B');
  assert.deepEqual((await post('/api/runs/bulk', { action: 'delete', targets: [{ pipelineId: a.id }] })).body.done.map((d) => d.id), [a.id]);
  assert.deepEqual([git('rev-parse', feature), existsSync(join(worcaHome(), 'runs', a.id))], [tip, false]);
  assert.equal((await post(`/api/runs/${b.id}/checkout?projectKey=${b.key}`, {})).status, 200, 'run B can be checked out');
});

test('API: Archive, in bulk and of one run, waits for a run still in its teardown, then reclaims its run dir', async () => {
  await checkRows(['bulk', 'own'].map((way) => ({ name: way, run: async () => {
    const { id, dir } = await seedPipeline(PROJECT, { status: 'stopped', title: 'Finishing run' });
    const entry = { id: `r-finishing-${way}`, pipelineId: id, projectDir: PROJECT, status: 'stopped', title: 'Finishing run', settled: false };
    let wrote = false;
    entry.launch = new Promise((r) => setTimeout(r, 300))
      .then(async () => { await mkdir(dir, { recursive: true }); await writeFile(join(dir, 'run.json'), '{}'); wrote = true; })
      .finally(() => { entry.settled = true; });
    runs.set(entry.id, entry);
    assert.equal(await askArchive(way, { id, scope: `projectKey=${projectKey(PROJECT)}` }), true);
    assert.ok(wrote, 'the archive ran only after the teardown wrote its last file');
    assert.equal(existsSync(dir), false, 'the run dir is gone, not re-created by the teardown');
  } })));
});

test('API: archive and delete name removedPipelineIds with no server entry; a skipped target and restore name none', async () => {
  const seed = async (title) => (await seedPipeline(PROJECT, { status: 'stopped', title })).id;
  const [a, d, one] = [await seed('Bulk archived'), await seed('Bulk deleted'), await seed('Single archived')];
  runs.set('r-busy', { id: 'r-busy', pipelineId: 'p-busy', status: 'running', title: 'Busy run', orch: { stop() {} } });
  const tab = listen();
  const sent = () => tab.frames.filter((f) => f.type === 'pipelines-changed' && f.removedPipelineIds !== undefined).splice(0).map((f) => f.removedPipelineIds);
  const last = () => sent().at(-1);
  await post('/api/runs/bulk', { action: 'archive', targets: [{ pipelineId: a }, { runId: 'r-busy', pipelineId: 'p-busy' }] });
  assert.deepEqual(last(), [a], 'archived, not the skipped live one');
  await post('/api/runs/bulk', { action: 'restore', targets: [{ pipelineId: a }] });
  assert.deepEqual(last(), [], 'restore removes nothing');
  await post('/api/runs/bulk', { action: 'delete', targets: [{ pipelineId: d }] });
  assert.deepEqual(last(), [d]);
  await post('/api/runs/bulk', { action: 'stop', targets: [{ pipelineId: 'no-such-run' }] });
  assert.deepEqual(last(), [], 'stop removes nothing');
  const r = await fetch(`${base}/api/runs/${one}?projectKey=${projectKey(PROJECT)}`, { method: 'DELETE' });
  assert.equal(r.status, 200, await r.text());
  assert.deepEqual(last(), [one], 'the run\'s own Archive names it too');
  tab.close();
});
