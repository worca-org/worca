import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { rm } from 'node:fs/promises';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { _resetForTests as closeDbForTests, getDb } from '../src/core/db.mjs';
import { projectKey } from '../src/core/store.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
let mod, srv, base;
const tmpDirs = [];
before(async () => {
  mod = await import('../ui/server.mjs');
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => {
  mod._testing.ctx.runs.clear();
  if (srv) await Promise.race([new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); }), new Promise((r) => { const t = setTimeout(r, 500); t.unref?.(); })]);
  closeDbForTests();
  for (const d of tmpDirs) await rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => {});
});
async function makeProjectDir() { const d = tmpDir('worca-cc-ask-runs-'); tmpDirs.push(d); return d; }
function makeEntry(overrides = {}) {
  return { id: 'uuid-AAAA', orch: new EventEmitter(), projectDir: '/tmp/x', title: 't', status: 'starting', startedAt: new Date().toISOString(), events: [], pendingQuestion: null, ...overrides };
}

test('GET /api/ask/runs/:id: a finished pipeline by id alone, 404 for an unknown one, 400 for a bad id', async () => {
  const dir = await makeProjectDir();
  const { id } = await seedPipeline(dir, { title: 'Seeded', status: 'done', totalCostUsd: 1.5, totalActiveMs: 120000, steps: [] });
  const r = await fetch(`${base}/api/ask/runs/${id}`);
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.state.id, id);
  assert.equal(body.state.status, 'done');
  assert.equal(body.state.projectKey, projectKey(dir));
  assert.equal(body.state.totalCostUsd, 1.5);
  assert.equal(body.state.totalActiveMs, 120000);
  assert.ok(Array.isArray(body.state.steps));
  assert.equal(body.live, null);
  assert.equal((await fetch(`${base}/api/ask/runs/00000000`)).status, 404);
  assert.equal((await fetch(`${base}/api/ask/runs/x`)).status, 400, 'neither 8 hex nor a run-id shape');
});

test('GET /api/ask/runs/:id: a soft-deleted pipeline answers 404, so the chat card reads "This run was deleted"', async () => {
  const dir = await makeProjectDir();
  const { id } = await seedPipeline(dir, { title: 'Gone', status: 'done', steps: [] });
  getDb().prepare('UPDATE pipelines SET deleted_at = ? WHERE id = ?').run(new Date().toISOString(), id);
  assert.equal((await fetch(`${base}/api/ask/runs/${id}`)).status, 404);
});

test('GET /api/ask/runs/:id: a live runId or pipeline id resolves through the runs Map and reports the live entry', async () => {
  const dir = await makeProjectDir();
  const { id } = await seedPipeline(dir, { title: 'Live', status: 'running', steps: [] });
  const stale = makeEntry({ id: 'uuid-STALE', pipelineId: id, status: 'error' });
  const entry = makeEntry({ id: 'uuid-LIVE', pipelineId: id, status: 'running' });
  mod._testing.ctx.runs.set(stale.id, stale);
  mod._testing.ctx.runs.set(entry.id, entry);
  try {
    for (const key of ['uuid-LIVE', id]) {
      const body = await (await fetch(`${base}/api/ask/runs/${key}`)).json();
      assert.equal(body.state.id, id);
      assert.deepEqual(body.live, { runId: 'uuid-LIVE', status: 'running', activity: {}, asking: null, error: null, setupStage: null,
        execEnvWaiting: null, lastAction: null, pauseReason: null, limitResetAt: null, elapsedMs: null, elapsedSince: null },
      `${key}: the live lineage, not the settled twin inserted first`);
    }
  } finally { mod._testing.ctx.runs.delete(entry.id); mod._testing.ctx.runs.delete(stale.id); }
});
