import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { rm } from 'node:fs/promises';
import { app, _testing } from '../ui/server.mjs';
import { writeStoreMeta } from '../src/core/artifacts.mjs';
import { _resetForTests } from '../src/core/db.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const { runs } = _testing.ctx;

let srv, base, home, prevHome;
const KEY = 'beta-00000002';
const OLD = new Date(Date.now() - 60 * 60 * 1000).toISOString();

before(async () => {
  home = tmpDir('worca-cc-hist-recon-');
  prevHome = process.env.WORCA_HOME; process.env.WORCA_HOME = home;
  _resetForTests();
  writeStoreMeta(KEY, 'project', { key: KEY, name: 'Beta', path: '/repo/beta' });
  seedPipelineRow({ id: 'pp', projectKey: KEY, title: 'Stuck', status: 'running',
                    startedAt: OLD, updatedAt: OLD });
  srv = appServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  runs.clear(); _resetForTests();
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  await rm(home, { recursive: true, force: true });
});

test('GET /api/history reconciles a stale running row to interrupted, which then deletes with 200', async () => {
  await checkRows([
    { name: 'GET /api/history reconciles a stale running row to interrupted', run: async () => {
      const res = await fetch(`${base}/api/history`);
      assert.equal(res.status, 200);
      const { pipelines } = await res.json();
      const row = pipelines.find((p) => p.id === 'pp');
      assert.ok(row, 'the seeded row is listed');
      assert.equal(row.status, 'interrupted');
    } },
    { name: 'the reconciled record is now deletable (200, not 409)', run: async () => {
      await fetch(`${base}/api/history`);
      const res = await fetch(`${base}/api/runs/pp?projectKey=${KEY}`, { method: 'DELETE' });
      assert.equal(res.status, 200);
    } },
  ]);
});
