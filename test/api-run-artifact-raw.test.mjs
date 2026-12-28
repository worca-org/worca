import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { _resetForTests } from '../src/core/db.mjs';
import { recordArtifact } from '../src/core/artifacts.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { tmpDir } from './helpers/tmp.mjs';


let homeDir, srv, base, prevHome, proj, id, dir;

before(async () => {
  homeDir = tmpDir('worca-rawart-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  _resetForTests();
  proj = tmpDir('worca-rawart-proj-');
  ({ id, dir } = await seedPipeline(proj, { title: 'A', status: 'done' }));
  await mkdir(join(dir, 'deck'), { recursive: true });
  await writeFile(join(dir, 'deck', 'deck.html'), '<!DOCTYPE html><deck-stage></deck-stage>', 'utf8');
  await writeFile(join(dir, 'deck', 'deck-stage.js'), '/* kit */\n', 'utf8');
  recordArtifact(id, 'deck', 'deck/deck.html');
  recordArtifact(id, 'deck-asset', 'deck/deck-stage.js');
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

async function raw(path) {
  const res = await fetch(`${base}${path}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const headers = Object.fromEntries(res.headers.entries());
  return { status: res.status, headers, body: buf, text: buf.toString('utf8') };
}

test('html is served with a sandboxing CSP and its relative siblings stream too', async () => {
  const r = await raw(`/api/runs/${id}/artifact-raw/deck/deck.html`);
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(r.headers['content-security-policy'], 'sandbox allow-scripts');
  const js = await raw(`/api/runs/${id}/artifact-raw/deck/deck-stage.js`);
  assert.equal(js.status, 200);
  assert.equal(js.headers['content-type'], 'text/plain; charset=utf-8');
});

