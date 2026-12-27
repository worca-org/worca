import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, renameSync, readdirSync, statSync, lstatSync, symlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, basename } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { ENGINES } from './helpers/engines.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';
import { NO_PROJECT_KEY } from '../src/shared/no-project.mjs';
import { addProject, worcaHome } from '../src/core/projects.mjs';
import { getDb } from '../src/core/db.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { checkRows } from './helpers/rows.mjs';

useTempHome(after);
const dirs = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
let srv, base;
before(async () => {
  const { app } = await import('../ui/server.mjs');
  srv = appServer(app); await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => { if (srv) await new Promise((r) => srv.close(r)); });
const api = async (method, path, body) => {
  const r = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const okVerifier = async () => ({ status: 'ok', issues: [], review: { issues: [] }, summary: '' });
const defaultEdit = (c) => {
  writeFileSync(join(c, 'notes.txt'), 'hello world\n'); writeFileSync(join(c, 'new.txt'), 'new\n');
  rmSync(join(c, 'old.txt'), { force: true }); rmSync(join(c, 'docs'), { recursive: true, force: true });
};
async function finished(edit = defaultEdit, seed = {}) {
  const dir = tmpDir('worca-fapply-'); dirs.push(dir);
  writeFileSync(join(dir, 'notes.txt'), 'hello\n'); writeFileSync(join(dir, 'old.txt'), 'old\n');
  mkdirSync(join(dir, 'docs')); writeFileSync(join(dir, 'docs', 'a.md'), '# A\n');
  for (const [p, body] of Object.entries(seed)) writeFileSync(join(dir, p), body);
  await addProject({ name: basename(dir), path: dir });
  let orch;
  orch = ENGINES[0].create({ projectDir: dir, workMode: 'folder', prompt: 'demo', auto: true, claude: { mock: true },
    runners: { producer: async () => { await edit(orch.runCwd); return { status: 'ok' }; }, verifier: okVerifier } });
  assert.equal((await orch.run()).status, 'done');
  return { dir, id: orch.state.id, pdir: orch.pipeline.dir, copy: orch.getState().branch.copyDir };
}

test('Apply writes added and updated files, deletes removed ones, keeps the folder\'s own edit, saves the skipped version, releases the copy; a second Apply is refused', async () => {
  const { dir, id, pdir } = await finished();
  writeFileSync(join(dir, 'notes.txt'), 'mine\n');
  const r = await api('POST', `/api/runs/${id}/apply`);
  assert.deepEqual([r.status, r.body], [200, { applied: 3, skipped: [{ path: 'notes.txt', reason: 'changed-in-folder' }] }]);
  assert.equal(readFileSync(join(dir, 'new.txt'), 'utf8'), 'new\n');
  assert.equal(readFileSync(join(dir, 'notes.txt'), 'utf8'), 'mine\n');
  assert.deepEqual([existsSync(join(dir, 'old.txt')), existsSync(join(dir, 'docs'))], [false, false]);
  assert.equal(readFileSync(join(pdir, 'skipped', 'notes.txt'), 'utf8'), 'hello world\n');
  assert.equal(existsSync(join(worcaHome(), 'runs', id)), false);
  const after = (await api('GET', `/api/runs/${id}/changes`)).body;
  assert.equal(after.state, 'applied'); assert.equal(typeof after.appliedAt, 'string');
  assert.deepEqual(after.skipped, [{ path: 'notes.txt', reason: 'changed-in-folder' }]);
  assert.equal(JSON.parse(readFileSync(join(pdir, 'changes.json'), 'utf8')).state, 'applied', 'readChangesFile carries the state');
  writeFileSync(join(dir, 'new.txt'), 'user edit\n');
  const again = await api('POST', `/api/runs/${id}/apply`);
  assert.deepEqual([again.status, again.body.code, again.body.state], [409, 'CHANGES_SETTLED', 'applied']);
  assert.equal(readFileSync(join(dir, 'new.txt'), 'utf8'), 'user edit\n', 'a second apply writes nothing');
});



const copyIsGone = async (id) => {
  for (const [method, verb] of [['GET', 'apply-plan'], ['POST', 'apply']]) {
    const { status, body } = await api(method, `/api/runs/${id}/${verb}`);
    assert.deepEqual([status, body.code], [409, 'COPY_MISSING'], verb);
  }
};

test('a forged manifest key climbing out of the folder refuses the whole manifest: 409 COPY_MISSING on apply-plan and Apply; the outside file stays, its text never reaches changes.patch, nothing is written', async () => {
  const f = await finished();
  const out = tmpDir('worca-fapply-out-'); dirs.push(out);
  writeFileSync(join(out, 'outside.txt'), 'precious\n');
  const key = `../${basename(out)}/outside.txt`;
  const st = statSync(join(out, 'outside.txt'));
  const mfPath = join(f.pdir, 'folder-manifest.json');
  const mf = JSON.parse(readFileSync(mfPath, 'utf8'));
  mf.files[key] = { sha1: createHash('sha1').update('precious\n').digest('hex'), size: st.size, mtimeMs: st.mtimeMs, mode: st.mode & 0o777 };
  writeFileSync(mfPath, JSON.stringify(mf) + '\n');
  await copyIsGone(f.id);
  assert.equal(readFileSync(join(out, 'outside.txt'), 'utf8'), 'precious\n');
  assert.doesNotMatch(readFileSync(join(f.pdir, 'changes.patch'), 'utf8'), /precious/);
  assert.deepEqual([readFileSync(join(f.dir, 'notes.txt'), 'utf8'), existsSync(join(f.dir, 'old.txt')), existsSync(join(f.dir, 'new.txt'))], ['hello\n', true, false]);
});

const filesHolding = (dir, needle) => readdirSync(dir, { recursive: true }).map((r) => join(dir, String(r)))
  .filter((p) => lstatSync(p).isFile() && readFileSync(p, 'utf8').includes(needle));

test('Archive and Delete leave a run alone whose changes were not applied, unless the person was asked about them', async () => {
  const { _testing: T } = await import('../ui/server.mjs');
  const orig = T.terminals.closeWhere;
  const refusal = async (path) => { const { status, body } = await api('DELETE', path); return [status, body.code, body.lost]; };
  const bulk = (action) => async ({ id }, more = {}) => {
    const { status, body } = await api('POST', '/api/runs/bulk', { action, targets: [{ pipelineId: id }], ...more });
    assert.equal(status, 200);
    return body;
  };
  await checkRows([
    ['bulk Archive', bulk('archive')], ['bulk Delete', bulk('delete')],
    ['bulk Archive of the group it is in', async ({ id }, more = {}) => (await api('POST', '/api/runs/bulk', { action: 'archive', groups: [{ kind: 'chain', id: 'g', members: [{ pipelineId: id }] }], ...more })).body],
  ].map(([name, ask]) => ({ name, run: async () => {
    const run = await finished(); const other = await finished();
    const closed = [];
    T.terminals.closeWhere = function (pred, ...rest) { closed.push(pred({ runId: run.id, member: null })); return orig.call(this, pred, ...rest); };
    try {
      for (const more of [{}, { unapplied: [other.id] }, { uncommitted: [run.id] }]) {
        const out = await ask(run, more);
        assert.deepEqual([out.done, out.skipped.map((s) => s.id)], [[], [run.id]]);
      }
    } finally { T.terminals.closeWhere = orig; }
    assert.deepEqual([existsSync(run.copy), closed], [true, []], 'its copy stays, and no terminal closes');
    assert.equal(getDb().prepare('SELECT archived_at FROM pipelines WHERE id = ?').get(run.id).archived_at, null);
    assert.deepEqual((await ask(run, { unapplied: [run.id] })).done.map((d) => d.id), [run.id]);
    assert.equal(existsSync(run.copy), false);
  } })).concat([{ name: 'the run\'s own Archive', run: async () => {
    const { id, dir, copy } = await finished();
    const path = `/api/runs/${id}?projectDir=${encodeURIComponent(dir)}`;
    assert.deepEqual(await refusal(path), [409, 'UNAPPLIED_CHANGES', ['unapplied']]);
    assert.equal((await api('DELETE', `${path}&uncommitted=1`)).status, 409, 'a yes to something else');
    assert.ok(existsSync(copy));
    assert.equal((await api('DELETE', `${path}&unapplied=1`)).status, 200);
  } }, { name: 'files of a run without a project that are nowhere else', run: async () => {
    const id = 'cafe0001'; const work = join(worcaHome(), 'runs', id, 'work');
    seedPipelineRow({ id, projectKey: NO_PROJECT_KEY, title: 'notes', baseName: 'notes', datePrefix: '01-01-26', branch: { workMode: 'none' } });
    mkdirSync(work, { recursive: true }); writeFileSync(join(work, 'report.md'), 'x\n');
    assert.deepEqual(await refusal(`/api/runs/${id}?projectKey=${NO_PROJECT_KEY}`), [409, 'UNAPPLIED_CHANGES', ['unapplied']]);
    for (const action of ['archive', 'delete']) assert.deepEqual((await bulk(action)({ id })).skipped.map((s) => s.id), [id]);
    assert.ok(existsSync(join(work, 'report.md')));
    assert.equal((await api('DELETE', `/api/runs/${id}?projectKey=${NO_PROJECT_KEY}&unapplied=1`)).status, 200);
    assert.equal(existsSync(work), false);
  } }, { name: 'a run that ends while its Archive is at work', run: async () => {
    const { withRunLock } = await import('../src/core/checkout.mjs');
    const { id, dir, copy } = await finished();
    const status = (s) => getDb().prepare('UPDATE pipelines SET status = ? WHERE id = ?').run(s, id);
    status('running');
    let asked; let ended;
    await withRunLock(id, async () => {
      asked = api('DELETE', `/api/runs/${id}?projectDir=${encodeURIComponent(dir)}`);
      await new Promise((r) => setTimeout(r, 300));
      ended = withRunLock(id, async () => status('done'));
    });
    await ended;
    const { status: code, body } = await asked;
    assert.deepEqual([code, body.code, existsSync(copy)], [409, 'UNAPPLIED_CHANGES', true]);
  } }, { name: 'a run that was applied has nothing to lose', run: async () => {
    const run = await finished();
    assert.equal((await api('POST', `/api/runs/${run.id}/apply`)).status, 200);
    assert.deepEqual((await bulk('archive')(run)).done.map((d) => d.id), [run.id]);
  } }]));
});

const canaryDir = (over = {}) => {
  const d = tmpDir('worca-fapply-canary-'); dirs.push(d);
  for (const n of ['notes.txt', 'new.txt', 'secret.txt']) writeFileSync(join(d, n), over[n] ?? 'CANARY\n');
  return d;
};
const snapDir = (d) => readdirSync(d, { recursive: true }).map(String).sort()
  .map((r) => [r, lstatSync(join(d, r)).isFile() ? readFileSync(join(d, r), 'utf8') : null]);

test('POSIX: a copy (or repos/) swapped for a link after the run answers 409 COPY_MISSING on apply-plan and Apply: the folder gains no file, the link target is untouched', { skip: process.platform === 'win32' }, async () => {
  for (const shape of ['copy', 'repos']) {
    const f = await finished();
    const canary = canaryDir();
    const at = shape === 'copy' ? f.copy : join(f.copy, '..');
    if (shape === 'repos') { mkdirSync(join(canary, basename(f.copy))); for (const n of ['notes.txt', 'new.txt']) writeFileSync(join(canary, basename(f.copy), n), 'CANARY\n'); }
    const before = snapDir(canary);
    renameSync(at, `${at}-moved`); symlinkSync(canary, at);
    await copyIsGone(f.id);
    assert.deepEqual([readFileSync(join(f.dir, 'notes.txt'), 'utf8'), existsSync(join(f.dir, 'old.txt')), existsSync(join(f.dir, 'new.txt')), existsSync(join(f.dir, 'secret.txt'))], ['hello\n', true, false, false], shape);
    assert.deepEqual(filesHolding(f.pdir, 'CANARY'), [], `${shape}: nothing of the link target reaches the pipeline dir`);
    assert.deepEqual(snapDir(canary), before, `${shape}: the link target is untouched`);
  }
});

