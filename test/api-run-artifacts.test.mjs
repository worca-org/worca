import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { _resetForTests } from '../src/core/db.mjs';
import { recordArtifact } from '../src/core/artifacts.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

let homeDir, srv, base, prevHome, proj, id, dir;

before(async () => {
  homeDir = tmpDir('worca-run-artifacts-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  _resetForTests();
  proj = tmpDir('worca-run-artifacts-proj-');
  ({ id, dir } = await seedPipeline(proj, { title: 'A', status: 'done' }));
  await writeFile(join(dir, 'plan.md'), 'hi', 'utf8');
  recordArtifact(id, 'plan', 'plan.md', { stepKey: 'exec-1', nodeId: 'planner', cycle: 0 });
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

test('GET /api/runs/:id/artifacts lists attributed artifacts and an uncapped list reports truncated: false', async () => {
  const res = await fetch(`${base}/api/runs/${id}/artifacts`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.runId, id);
  assert.ok(Array.isArray(body.artifacts));
  const plan = body.artifacts.find((a) => a.relPath === 'plan.md');
  assert.ok(plan, 'plan.md artifact present');
  assert.equal(plan.stepKey, 'exec-1');
  assert.equal(plan.nodeId, 'planner');
  assert.equal(plan.cycle, 0);
  assert.equal(plan.bytes, 2);
  assert.equal(body.truncated, false, 'an uncapped list reports truncated: false');
});

test('GET /api/runs/:id/artifacts 404s an unknown run', async () => {
  const res = await fetch(`${base}/api/runs/00000000/artifacts`);
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: 'pipeline not found' });
});

test('GET /api/runs/:id/artifacts flags a truncated list instead of silently cutting it', async () => {
  const { id: big } = await seedPipeline(proj, { title: 'Big', status: 'done' });
  for (let i = 0; i < 205; i++) {
    recordArtifact(big, 'deck-shot', `shots/s${String(i).padStart(3, '0')}.png`, { stepKey: 'x:n_audit:1', nodeId: 'n_audit', cycle: 1 });
  }
  const res = await fetch(`${base}/api/runs/${big}/artifacts`);
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.artifacts.length, 200, 'still capped at the shared ceiling');
  assert.equal(body.truncated, true, 'and it says so');
});

test('the row budget is spent on artifacts the viewer will actually show', async () => {
  const { id: big } = await seedPipeline(proj, { title: 'Deck', status: 'done' });
  for (let i = 0; i < 250; i++) {
    recordArtifact(big, 'deck-asset', `deck/font-${String(i).padStart(3, '0')}.woff2`, { cycle: 1 });
  }
  for (const rel of ['deck/deck.pdf', 'deck/deck.standalone.html', 'deck-review-cycle2.md']) {
    recordArtifact(big, rel.endsWith('.md') ? 'deck-review' : 'deck', rel, { cycle: 2 });
  }

  const body = await (await fetch(`${base}/api/runs/${big}/artifacts`)).json();
  const rels = body.artifacts.map((a) => a.relPath);
  for (const rel of ['deck/deck.pdf', 'deck/deck.standalone.html', 'deck-review-cycle2.md']) {
    assert.ok(rels.includes(rel), `${rel} was cut by rows nobody sees (${body.artifacts.length} returned)`);
  }
});

test('GET /api/runs/:id/artifacts pages past the cap with ?offset', async () => {
  const { id: big2 } = await seedPipeline(proj, { title: 'Big2', status: 'done' });
  for (let i = 0; i < 205; i++) {
    recordArtifact(big2, 'deck-shot', `p/s${String(i).padStart(3, '0')}.png`, { stepKey: 'x:n_audit:1', nodeId: 'n_audit', cycle: 1 });
  }
  const first = await (await fetch(`${base}/api/runs/${big2}/artifacts`)).json();
  assert.equal(first.truncated, true);
  assert.equal(first.nextOffset, 200, 'a truncated page says where the next one starts');

  const next = await (await fetch(`${base}/api/runs/${big2}/artifacts?offset=${first.nextOffset}`)).json();
  assert.equal(first.artifacts.length, 200, 'the first page is a full page');
  assert.equal(next.artifacts.length, 6, 'the remaining rows');
  assert.equal(next.truncated, false, 'the last page is not truncated');
  assert.equal(next.nextOffset, undefined, 'and carries no cursor');

  const seen = new Set([...first.artifacts, ...next.artifacts].map((a) => a.relPath));
  assert.equal(seen.size, 206, 'the two pages cover every row, with no overlap');
});

test('GET /api/runs/:id/artifacts clamps a junk or absurd offset instead of 500ing', async () => {
  await checkRows([
    { name: 'GET /api/runs/:id/artifacts rejects a junk offset rather than 500ing', run: async () => {
      const res = await fetch(`${base}/api/runs/${id}/artifacts?offset=-5`);
      assert.equal(res.status, 200, 'a bad offset is clamped, not fatal');
      const body = await res.json();
      assert.ok(body.artifacts.find((a) => a.relPath === 'plan.md'), 'and still lists from the start');
    } },
    { name: 'GET /api/runs/:id/artifacts survives an absurd offset instead of 500ing', run: async () => {
      for (const bad of ['1e20', '9007199254740992', '99999999999999999999']) {
        const res = await fetch(`${base}/api/runs/${id}/artifacts?offset=${bad}`);
        assert.equal(res.status, 200, `offset=${bad} must not be a server error`);
        const body = await res.json();
        assert.deepEqual(body.artifacts, [], 'an offset past the end is simply an empty page');
      }
    } },
  ]);
});
