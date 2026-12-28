import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { _resetForTests } from '../src/core/db.mjs';
import { listArtifacts } from '../src/core/artifacts.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

let homeDir, srv, base, prevHome, proj, id, dir;

before(async () => {
  homeDir = tmpDir('worca-dirapi-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  _resetForTests();
  proj = tmpDir('worca-dirapi-proj-');
  ({ id, dir } = await seedPipeline(proj, { title: 'A', status: 'paused' }));
  const { app } = await import('../ui/server.mjs');
  srv = appServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});

after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  _resetForTests();
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  await rm(homeDir, { recursive: true, force: true });
  await rm(proj, { recursive: true, force: true });
});

async function post(path, body) {
  const res = await fetch(`${base}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: res.status, text: await res.text() };
}

test('POST appends a direction and answers 201 {id}; the file is indexed as an artifact', async () => {
  const r = await post(`/api/runs/${id}/directions`, { text: 'cut the roadmap section' });
  assert.equal(r.status, 201);
  const body = JSON.parse(r.text);
  assert.match(body.id, /^d[a-z0-9]+$/);
  const lines = (await readFile(join(dir, 'directions.ndjson'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(lines.map((l) => [l.id, l.source, l.text]), [[body.id, 'ui', 'cut the roadmap section']]);
  assert.ok((await listArtifacts(id)).some((a) => a.kind === 'directions' && a.relPath === 'directions.ndjson'));
});

test('validation: missing / whitespace-only text 400, wrong type 400, unknown run 404, oversize 400', async () => {
  await checkRows([
    { name: 'validation: missing text 400, wrong type 400, unknown run 404, oversize 400', run: async () => {
      assert.deepEqual(JSON.parse((await post(`/api/runs/${id}/directions`, {})).text), { error: 'text is required' });
      assert.deepEqual(JSON.parse((await post(`/api/runs/${id}/directions`, { text: 5 })).text), { error: 'text must be a string' });
      assert.equal((await post(`/api/runs/00000000/directions`, { text: 'x' })).status, 404);
      assert.equal((await post(`/api/runs/${id}/directions`, { text: 'x'.repeat(4001) })).status, 400);
    } },
    { name: 'validation: whitespace-only text is a 400, not a 500', run: async () => {
      const res = await post(`/api/runs/${id}/directions`, { text: '   \n\t ' });
      assert.equal(res.status, 400, res.text);
      assert.match(res.text, /text is required/);
    } },
  ]);
});

test('a direction for a finished run is refused, not silently accepted', async () => {
  const { id: done } = await seedPipeline(proj, { title: 'Done', status: 'done' });
  const res = await post(`/api/runs/${done}/directions`, { text: 'cut the roadmap slide' });
  assert.equal(res.status, 409, res.text);
  assert.match(res.text, /never be read/);
});

test('a finished run is refused even while its orchestrator is still parked', async () => {
  const { id: done } = await seedPipeline(proj, { title: 'Parked', status: 'done' });
  const srvMod = await import('../ui/server.mjs');
  const entry = { id: done, pipelineId: done, status: 'done', orch: { direct: async () => ({ id: 'dSHOULD_NOT' }) } };
  const runs = srvMod._testing.ctx.runs;
  if (runs && typeof runs.set === 'function') runs.set(done, entry);

  const res = await post(`/api/runs/${done}/directions`, { text: 'cut the roadmap slide' });
  assert.equal(res.status, 409, res.text);
  assert.doesNotMatch(res.text, /dSHOULD_NOT/, 'the parked orchestrator was never asked');
});

test('a direction posted with no live orchestrator still leaves a durable record', async () => {
  const { getDb } = await import('../src/core/db.mjs');
  const r = await post(`/api/runs/${id}/directions`, { text: 'trim the closing slide' });
  assert.equal(r.status, 201, r.text);
  const { id: did } = JSON.parse(r.text);

  const events = getDb().prepare('SELECT text FROM pipeline_events WHERE pipeline_id = ?')
    .all(id).map((e) => e.text || '').join('\n');
  assert.match(events, new RegExp(did), `the posting is recorded:\n${events}`);
  assert.match(events, /trim the closing slide/, 'with what was asked for');
});
