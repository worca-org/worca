import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { readMarketplaces, writeMarketplaces } from '../src/core/marketplaces.mjs';
import { readPluginsLock, writePluginsLock } from '../src/core/plugins-lock.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const run = promisify(execFile);

let srv, base;
const JSONH = { 'Content-Type': 'application/json' };
const get = (p) => fetch(`${base}${p}`);
const post = (p, b) => fetch(`${base}${p}`, { method: 'POST', headers: JSONH, body: JSON.stringify(b) });
const del = (p, b) => fetch(`${base}${p}`, {
  method: 'DELETE', ...(b ? { headers: JSONH, body: JSON.stringify(b) } : {}),
});

before(async () => {
  const { app } = await import('../ui/server.mjs');
  srv = appServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
});

async function makeMarketRepo() {
  const dir = tmpDir('worca-cc-mktrepo-');
  const plug = (name) => JSON.stringify({
    name, version: '0.1.0', description: `${name} fixture`,
    taskSources: [{ id: 'main', displayName: name, module: './index.mjs',
      configSchema: [{ key: 'token', type: 'text', label: 'Token', secret: true }],
      inputs: [{ key: 'task', type: 'task-browser', label: 'Task' }] }],
  });
  await mkdir(join(dir, 'plugins', 'aa'), { recursive: true });
  await mkdir(join(dir, 'plugins', 'bb'), { recursive: true });
  await writeFile(join(dir, 'worca-cc-marketplace.json'),
    JSON.stringify({ name: 'API Fixture Market', description: 'x', plugins: ['plugins/aa', 'plugins/bb'] }));
  await writeFile(join(dir, 'plugins', 'aa', 'worca-cc-plugin.json'), plug('aa'));
  await writeFile(join(dir, 'plugins', 'aa', 'index.mjs'), 'export default () => ({ async validateConfig(){return {ok:true};} });\n');
  await writeFile(join(dir, 'plugins', 'bb', 'worca-cc-plugin.json'), plug('bb'));
  await writeFile(join(dir, 'plugins', 'bb', 'index.mjs'), 'export default () => ({ async validateConfig(){return {ok:true};} });\n');
  const git = (...args) => run('git', ['-C', dir, ...args]);
  await run('git', ['init', '-q', '-b', 'main', dir]);
  await git('config', 'user.email', 't@t');
  await git('config', 'user.name', 't');
  await git('add', '-A');
  await git('commit', '-q', '-m', 'fixture market');
  const { stdout } = await git('rev-parse', 'HEAD');
  return { dir, sha: stdout.trim() };
}

test('marketplace lifecycle: add -> list -> install (consent snapshot) -> remove keeps the install', async () => {
  const { dir, sha } = await makeMarketRepo();

  let r = await post('/api/marketplaces', { url: dir });
  const addBody = await r.text();
  assert.equal(r.status, 200, addBody);
  const { marketplace } = JSON.parse(addBody);
  assert.equal(marketplace.name, 'API Fixture Market');
  assert.equal(marketplace.lastSync.sha, sha);
  assert.equal(marketplace.plugins.length, 2);
  assert.equal(marketplace.plugins[0].inventory.taskSources[0].secrets[0], 'token');

  r = await post('/api/marketplaces', { url: dir });
  assert.deepEqual([r.status, await r.json()], [409, { error: `marketplace already added: ${dir}`, code: 'EXISTS',
    existing: { id: marketplace.id, name: 'API Fixture Market' } }], 'CONTRACT §2.1: EXISTS names the marketplace');
  assert.equal((await post('/api/marketplaces', { url: join(tmpdir(), 'nope-does-not-exist') })).status, 400);

  r = await get('/api/marketplaces');
  let list = (await r.json()).marketplaces;
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].plugins.map((p) => p.installed), [false, false]);

  r = await post('/api/plugins/install', {
    repoUrl: dir, subdir: 'plugins/aa', name: 'aa', sha, marketplace: marketplace.id,
  });
  const installBody = await r.text();
  assert.equal(r.status, 200, installBody);

  r = await get('/api/plugins');
  const row = (await r.json()).plugins.find((p) => p.name === 'aa');
  assert.equal(row.repo, dir);
  assert.equal(row.subdir, 'plugins/aa');
  assert.equal(row.marketplaceName, 'API Fixture Market');

  list = (await (await get('/api/marketplaces')).json()).marketplaces;
  assert.deepEqual(list[0].plugins.map((p) => [p.name, p.installed]), [['aa', true], ['bb', false]]);

  const one = await (await post(`/api/marketplaces/${marketplace.id}/refresh`, {})).json();
  assert.ok(one.marketplace && !Array.isArray(one.marketplace), ':id refresh -> single {marketplace}');
  const all = await (await post('/api/marketplaces/refresh', {})).json();
  assert.ok(Array.isArray(all.marketplaces), 'refresh-all -> {marketplaces[]}');
  assert.equal(all.marketplaces[0].plugins.find((p) => p.name === 'aa').installed, true,
    'refresh-all merges installed flags via withInstalled');

  assert.equal((await del(`/api/marketplaces/${marketplace.id}`)).status, 200);
  assert.equal((await (await get('/api/marketplaces')).json()).marketplaces.length, 0);
  r = await get('/api/plugins');
  assert.ok((await r.json()).plugins.find((p) => p.name === 'aa'), 'installed plugin survives');
  const upd = await post('/api/plugins/aa/update', {});
  assert.equal(upd.status, 200, 'update preview still works from lock provenance');

  assert.equal((await del('/api/marketplaces/ghost')).status, 404);
});

test('install rejects a junk subdir (option-injection) and drops a junk marketplace id (A4, E12)', async () => {
  const { dir, sha } = await makeMarketRepo();
  await post('/api/marketplaces', { url: dir });
  assert.equal((await post('/api/plugins/install',
    { repoUrl: dir, subdir: '--output=/tmp/x', name: 'aa', sha })).status, 400);
  assert.equal((await post('/api/plugins/install',
    { repoUrl: dir, subdir: '-x', name: 'aa', sha })).status, 400,
  'dash-leading segment rejected — install guard is as strict as the manifest parser');
  assert.equal((await post('/api/plugins/install',
    { repoUrl: dir, subdir: 'plugins/bb', name: 'bb', sha, marketplace: 'a b' })).status, 200);
  const row = (await (await get('/api/plugins')).json()).plugins.find((p) => p.name === 'bb');
  assert.equal(row.marketplace, null, 'junk marketplace id not persisted');
});

test('marketplace id cannot reach Object.prototype (no pollution, 404 not 200) (A5, E11)', async () => {
  assert.equal((await post('/api/marketplaces/__proto__/refresh', {})).status, 404);
  assert.equal((await post('/api/marketplaces/constructor/refresh', {})).status, 404);
  assert.equal((await del('/api/marketplaces/__proto__')).status, 404);
  assert.equal((await del('/api/marketplaces/a b')).status, 404);
  assert.equal(({}).warnings, undefined, 'Object.prototype not polluted');
});

test('GET /api/plugins and GET /api/marketplaces name a manifest-less marketplace owner/repo, never its hashed id (G6)', async () => {
  const id = 'github.com-acme-nameless-0000aaaa';
  const st = readMarketplaces();
  st.marketplaces[id] = { id, url: 'https://github.com/acme/nameless', name: id, description: '', addedAt: '2026-09-03T00:00:00.000Z', lastSync: null, plugins: [], warnings: [] };
  writeMarketplaces(st);
  const lock = readPluginsLock();
  writePluginsLock({ ...lock, 'ghost-nameless': { repo: 'https://github.com/acme/nameless', subdir: '', pinnedSha: 'a'.repeat(40), version: '0.1.0', enabled: true, installedAt: '2026-09-03T00:00:00.000Z', marketplace: id } });
  try {
    const row = (await (await get('/api/plugins')).json()).plugins.find((p) => p.name === 'ghost-nameless');
    assert.equal(row.marketplaceName, 'acme/nameless');
    const listed = (await (await get('/api/marketplaces')).json()).marketplaces.find((m) => m.id === id);
    assert.deepEqual([listed.name, listed.lastError], ['acme/nameless', null]);
  } finally {
    writePluginsLock(lock);
    const back = readMarketplaces();
    delete back.marketplaces[id];
    writeMarketplaces(back);
  }
});
