import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { StatementSync } from 'node:sqlite';
import { appServer } from './helpers/app-server.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

let homeDir, srv, base, prevHome;

const realAll = StatementSync.prototype.all;
let armed = null;
let armedSql = /FROM projects ORDER BY/;
StatementSync.prototype.all = function all(...args) {
  if (armed && armedSql.test(this.sourceSQL)) { const err = armed; armed = null; throw err; }
  return realAll.apply(this, args);
};

before(async () => {
  homeDir = tmpDir('worca-cc-route-errors-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  process.env.WORCA_MOCK = '1';
  const { app } = await import('../ui/server.mjs');
  srv = appServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});

after(async () => {
  StatementSync.prototype.all = realAll;
  if (srv) await new Promise((r) => srv.close(r));
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  delete process.env.WORCA_MOCK;
  await rm(homeDir, { recursive: true, force: true });
});

const get = async (path, err, sql = /FROM projects ORDER BY/) => {
  armed = err ?? null;
  armedSql = sql;
  try {
    const r = await fetch(base + path);
    return { status: r.status, body: await r.json() };
  } finally { armed = null; }
};
const NO_CATCH = '/api/mcp/projects/demo-0123abcd/mcpjson';

test('a store error on a route answers one scrubbed JSON 500, and the server keeps serving', async () => {
  await checkRows([
    { name: 'a plain route: the credential in the message is hidden', run: async () => {
      const r = await get('/api/projects', new Error('boom https://u:tok@host'));
      assert.equal(r.status, 500);
      assert.deepEqual(r.body, { error: 'boom https://***@host' });
      const again = await get('/api/projects');
      assert.equal(again.status, 200, 'the next request is served');
      assert.ok(Array.isArray(again.body.projects));
    } },
    { name: 'a sync route answers the same scrubbed 500', run: async () => {
      const r = await get('/api/sync/projects', new Error('boom https://u:tok@host'));
      assert.equal(r.status, 500);
      assert.deepEqual(r.body, { error: 'boom https://***@host' });
      assert.equal((await get('/api/sync/projects')).status, 200);
    } },
    { name: 'a route with no catch of its own answers the same', run: async () => {
      const r = await get(NO_CATCH, new Error('boom https://u:tok@host'));
      assert.equal(r.status, 500);
      assert.deepEqual(r.body, { error: 'boom https://***@host' });
    } },
    { name: 'a route whose catch keeps its own 4xx answers its 500 through the same rule', run: async () => {
      const r = await get('/api/stats', new Error('boom https://u:tok@host'), /FROM pipelines/);
      assert.equal(r.status, 500);
      assert.deepEqual(r.body, { error: 'boom https://***@host' });
      const fs = await get('/api/stats', Object.assign(new Error("EACCES: permission denied, open '/srv/secret/x'"), { syscall: 'open', code: 'EACCES' }), /FROM pipelines/);
      assert.deepEqual([fs.status, fs.body], [500, { error: 'the data could not be read or saved (EACCES)', code: 'EACCES' }]);
      assert.equal((await get('/api/stats?range=nope')).status, 400, 'its own 4xx stays');
    } },
  ]);
});

