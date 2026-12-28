import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { app, _testing } from '../ui/server.mjs';
import { _resetForTests, getDb } from '../src/core/db.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { addProject, worcaHome } from '../src/core/projects.mjs';
import { changeLabels, editRunLabels, readRunLabels } from '../src/core/run-labels-store.mjs';
import { checkoutRun } from '../src/core/checkout.mjs';
import { createWorktree, removeWorktree } from '../src/core/worktree.mjs';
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
  assert.deepEqual(r.body.skipped.map((s) => s.title), ['Busy run']);
  assert.ok(getDb().prepare('SELECT archived_at FROM pipelines WHERE id = ?').get(done).archived_at);
  const u = await post('/api/runs/bulk', { action: 'restore', targets: [{ pipelineId: done }] });
  assert.deepEqual(u.body.done.map((d) => d.id), [done]);
  assert.equal(getDb().prepare('SELECT archived_at FROM pipelines WHERE id = ?').get(done).archived_at, null);
  editRunLabels(done, ['first']);
  changeLabels([done], { add: ['second'] });
  assert.deepEqual(readRunLabels(done), ['first', 'second'], 'a label for many runs joins the ones a run has');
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
  const left = (r, lost) => [[], [[r.id, lost]]];
  const told = ({ done, skipped }) => [done.map((d) => d.id), skipped.map((s) => [s.id, s.lost])];
  const refused = ({ status, body }) => [status, body.code, body.lost];
  const one = (r, more = '') => fetch(`${base}/api/runs/${r.id}?projectKey=${r.key}${more}`, { method: 'DELETE' }).then(async (res) => ({ status: res.status, body: await res.json() }));
  const bulk = (action) => async (r, ...kinds) => (await post('/api/runs/bulk', { action, targets: [{ pipelineId: r.id }], ...Object.fromEntries(kinds.map((kind) => [kind, [r.id]])) })).body;
  await checkRows(['archive', 'delete'].map((action) => ({ name: `bulk ${action}`, run: async () => {
    const r = await cutShort(`worca-cc/cut-${action}`);
    const out = await bulk(action)(r);
    assert.deepEqual(told(out), left(r, ['uncommitted']));
    assert.ok(existsSync(join(r.worktreeDir, 'work.txt')));
    assert.deepEqual((await bulk(action)(r, 'uncommitted')).done.map((d) => d.id), [r.id], 'one that was asked about goes');
    assert.equal(existsSync(r.worktreeDir), false);
    const [named, other] = [await cutShort(`worca-cc/cut-named-${action}`), await cutShort(`worca-cc/cut-other-${action}`)];
    const both = (await post('/api/runs/bulk', { action, targets: [{ pipelineId: named.id }, { pipelineId: other.id }], uncommitted: [named.id] })).body;
    assert.deepEqual([both.done, both.skipped].map((list) => list.map((d) => d.id)), [[named.id], [other.id]], 'a yes for one run is no yes for another');
    assert.ok(existsSync(join(other.worktreeDir, 'work.txt')));
  } })).concat([{ name: 'the run\'s own Archive', run: async () => {
    const r = await cutShort('worca-cc/cut-own');
    assert.deepEqual(refused(await one(r)), [409, 'UNAPPLIED_CHANGES', ['uncommitted']]);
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
    const ask = async (...kinds) => {
      if (way !== 'own') { const { done, skipped: [s] } = await bulk(way)(r, ...kinds); return s ? s.lost : done.map((d) => d.id); }
      const { status, body } = await fetch(`${base}/api/runs/${r.id}?workspaceId=wks-cut-0000aaaa${kinds.map((kind) => `&${kind}=1`).join('')}`, { method: 'DELETE' }).then(async (res) => ({ status: res.status, body: await res.json() }));
      return status === 409 ? body.lost : [body.id];
    };
    assert.deepEqual(await ask(), ['unapplied', 'uncommitted']);
    assert.deepEqual(await ask('unapplied'), ['uncommitted']);
    assert.deepEqual(await ask('uncommitted'), ['unapplied']);
    assert.deepEqual([existsSync(join(r.worktreeDir, 'work.txt')), existsSync(copyDir)], [true, true]);
    assert.deepEqual(await ask('unapplied', 'uncommitted'), [r.id]);
    assert.deepEqual([existsSync(r.worktreeDir), existsSync(copyDir)], [false, false]);
  } }))).concat([{ name: 'a clean checkout of a project whose config Worca refuses: git cannot tell', run: async () => {
    const r = await cutShort('worca-cc/cut-untold');
    for (const args of [['add', '-A'], ['commit', '-qm', 'work'], ['config', 'remote.origin.uploadpack', 'touch x; git-upload-pack']]) assert.equal(spawnSync('git', args, { cwd: r.worktreeDir }).status, 0);
    try {
      assert.deepEqual(told(await bulk('archive')(r)), left(r, ['uncommitted']));
      assert.deepEqual(refused(await one(r)), [409, 'UNAPPLIED_CHANGES', ['uncommitted']]);
      assert.ok(existsSync(r.worktreeDir));
    } finally { spawnSync('git', ['config', '--unset', 'remote.origin.uploadpack'], { cwd: repo }); }
  } }, ...(process.platform === 'win32' || process.getuid?.() === 0 ? [] : ['archive', 'delete', 'own']).map((way) => ({ name: `all work committed, but in a folder that git may not open nobody can tell (${way})`, run: async () => {
    const r = await cutShort(`worca-cc/cut-shut-${way}`);
    for (const args of [['add', '-A'], ['commit', '-qm', 'work']]) assert.equal(spawnSync('git', args, { cwd: r.worktreeDir }).status, 0);
    const shut = join(r.worktreeDir, 'notes');
    await mkdir(shut);
    await writeFile(join(shut, 'only-copy.txt'), 'x');
    await chmod(shut, 0);
    try {
      if (way === 'own') assert.deepEqual(refused(await one(r)), [409, 'UNAPPLIED_CHANGES', ['uncommitted']]);
      else assert.deepEqual(told(await bulk(way)(r)), left(r, ['uncommitted']));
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
    assert.equal((await one(r)).status, 409);
    assert.ok(existsSync(join(m.worktreeDir, 'theirs.txt')));
    await rm(join(m.worktreeDir, 'theirs.txt'));
    assert.equal(spawnSync('git', ['config', 'remote.origin.uploadpack', 'touch x; git-upload-pack'], { cwd: repo }).status, 0);
    try {
      assert.equal((await one(r)).status, 409);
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
    assert.equal((await one(r)).status, 409);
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

