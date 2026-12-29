import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { _resetForTests } from '../src/core/db.mjs';
import { snapshotAskFiles } from '../src/core/ask-files.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { tmpDir } from './helpers/tmp.mjs';


let srv, base, runs, prevHome, homeDir, proj, id, dir;

before(async () => {
  homeDir = tmpDir('worca-cc-askfilesapi-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  process.env.WORCA_MOCK = '1';
  _resetForTests();
  proj = tmpDir('worca-cc-askfilesapi-proj-');
  ({ id, dir } = await seedPipeline(proj, { title: 'A', status: 'done' }));
  const work = await mkdtemp(join(homeDir, 'wt-'));
  await writeFile(join(work, 'a.txt'), 'a');
  await writeFile(join(work, 'b.txt'), 'b');
  await writeFile(join(work, 'c.txt'), 'c');
  const snap = await snapshotAskFiles({
    refs: [{ path: 'data.a', rel: 'a.txt', accept: [] }, { path: 'data.b', rel: 'b.txt', accept: [] },
      { path: 'data.c', rel: 'c.txt', accept: [] }],
    roots: [work], destDir: join(dir, 'ask-files', 'ask1'),
  });
  assert.deepEqual(snap.errors, []);
  const mod = await import('../ui/server.mjs');
  runs = mod._testing.ctx.runs; srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  runs.clear();
  _resetForTests();
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  delete process.env.WORCA_MOCK;
  await rm(homeDir, { recursive: true, force: true, maxRetries: 3 });
  await rm(proj, { recursive: true, force: true, maxRetries: 3 });
});

test('a link or a pipe an agent plants among the answer files is a 404, never another file and never a wait', { skip: process.platform === 'win32' }, async () => {
  const files = join(dir, 'ask-files');
  const away = await mkdtemp(join(homeDir, 'private-'));
  await writeFile(join(away, '2.txt'), 'private settings');
  const get = async (url) => { const r = await fetch(base + url, { signal: AbortSignal.timeout(5000) }); return [r.status, (await r.text()).includes('private')]; };
  const planted = [
    ['the file', join(files, 'ask1', '2.txt'), (at) => symlink(join(away, '2.txt'), at)],
    ['the answer\'s folder', join(files, 'ask1'), async (at) => { await writeFile(join(away, 'manifest.json'), JSON.stringify({ files: [{ index: 2, stored: '2.txt', mime: 'text/plain' }] })); await symlink(away, at); }],
    ['a pipe for the list', join(files, 'ask1', 'manifest.json'), (at) => assert.equal(spawnSync('mkfifo', [at]).status, 0)],
    ['a pipe for the file', join(files, 'ask1', '2.txt'), (at) => assert.equal(spawnSync('mkfifo', [at]).status, 0)],
  ];
  for (const [name, at, plant] of planted) {
    await rename(at, `${at}.kept`);
    try {
      await plant(at);
      assert.deepEqual(await get(`/api/runs/${id}/ask-files/ask1/2`), [404, false], name);
    } finally { await rm(at, { force: true }); await rename(`${at}.kept`, at); }
  }
  assert.equal((await fetch(`${base}/api/runs/${id}/ask-files/ask1/2`)).status, 200, 'the real file is served again');
});

