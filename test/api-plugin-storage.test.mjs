// test/api-plugin-storage.test.mjs — POST /api/plugins/storage and /api/plugins/storage/clean.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { appServer } from './helpers/app-server.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { pluginsRoot } from '../src/core/plugins-lock.mjs';
import { withPluginActivity } from '../src/core/plugin-activity.mjs';

useTempHome(after);
let srv; let base;
const post = (p, b) => fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b ?? {}) });

before(async () => {
  const { app } = await import('../ui/server.mjs');
  srv = appServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => { if (srv) await new Promise((r) => srv.close(r)); });

const seed = () => {
  const cache = join(pluginsRoot(), '.cache', 'dead-1234.git');
  mkdirSync(cache, { recursive: true });
  writeFileSync(join(cache, 'config'), '[remote "origin"]\n\turl = https://example.com/acme/dead\n');
  mkdirSync(join(pluginsRoot(), 'ghost', 'data'), { recursive: true });
  return cache;
};

test('storage report, then clean: nothing selected 400, leftovers need confirm, unknown item 404, busy 409, success clears', async () => {
  const cache = seed();
  const rep = await (await post('/api/plugins/storage')).json();
  assert.equal(rep.caches.length, 1);
  assert.equal(rep.leftovers[0].plugin, 'ghost');
  assert.ok(!JSON.stringify(rep).includes('dead-1234'));

  assert.equal((await post('/api/plugins/storage/clean', {})).status, 400);
  assert.equal((await post('/api/plugins/storage/clean', { leftovers: true, confirm: true })).status, 400, 'a blanket leftovers flag cannot widen a confirm');
  assert.equal((await post('/api/plugins/storage/clean', { items: [{ kind: 'leftover', id: 'ghost' }] })).status, 400, 'no confirm');
  assert.equal((await post('/api/plugins/storage/clean', { items: [{ kind: 'cache', id: 'nope' }] })).status, 404);
  assert.equal((await post('/api/plugins/storage/clean', { items: [{ kind: 'bogus', id: 'x' }] })).status, 400);
  assert.ok(existsSync(cache));

  let release;
  const held = new Promise((r) => { release = r; });
  const op = withPluginActivity('sync', () => held);
  await new Promise((r) => setTimeout(r, 50));
  const busy = await post('/api/plugins/storage/clean', { caches: true });
  assert.equal(busy.status, 409);
  const body = await busy.json();
  assert.equal(body.code, 'PLUGINS_BUSY');
  assert.match(body.error, /marketplace sync is in progress/);
  release(); await op;

  const ok = await post('/api/plugins/storage/clean', { caches: true, items: [{ kind: 'leftover', id: 'ghost' }], confirm: true });
  assert.equal(ok.status, 200);
  const res = await ok.json();
  assert.equal(res.deleted.length, 2);
  assert.ok(!existsSync(cache) && !existsSync(join(pluginsRoot(), 'ghost')));
});

test('POST /api/marketplaces/:id/branch: 404 unknown id, 400 for a missing or non-string branch', async () => {
  assert.equal((await post('/api/marketplaces/not-there/branch', { branch: null })).status, 404);
  const { writeMarketplaces } = await import('../src/core/marketplaces.mjs');
  writeMarketplaces({ seededBuiltin: true, marketplaces: { m1: { id: 'm1', name: 'M', url: 'https://example.com/m', plugins: [] } } });
  assert.equal((await post('/api/marketplaces/m1/branch', {})).status, 400);
  assert.equal((await post('/api/marketplaces/m1/branch', { branch: 5 })).status, 400);
  assert.equal((await post('/api/marketplaces', { url: 'https://example.com/m', branch: 5 })).status, 400);
});
