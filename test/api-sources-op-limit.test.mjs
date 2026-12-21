// test/api-sources-op-limit.test.mjs — the source panel's wait point: POST /api/sources/call runs an op under the
// source's manifest `timeoutMs`, with nothing in front of callSource giving up sooner. A file of its own: only a real
// child killed at that value proves it, and api-sources.test.mjs runs in mock mode, where no timer is armed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { appServer } from './helpers/app-server.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { linkPlugin } from '../src/core/plugin-store.mjs';

useTempHome(after);
const prevMock = process.env.WORCA_MOCK;
delete process.env.WORCA_MOCK;

const MANIFEST = {
  name: 'slow-src',
  version: '0.1.0',
  taskSources: [{ id: 'main', module: './connector/index.mjs', timeoutMs: 5000, inputs: [{ key: 'task', type: 'task-browser' }] }],
};
const CONNECTOR = 'export default () => ({ listTasks() { return new Promise(() => {}); }, listProjects() { return []; } });\n';
// The list ops have a 60 s floor of their own, too long to wait out: read the armed kill timer instead.
const ROOMY = { name: 'roomy-src', version: '0.1.0', taskSources: [{ id: 'main', module: './connector/index.mjs', timeoutMs: 90_000,
  inputs: [{ key: 'project', type: 'remote-select', optionsFrom: 'listProjects' }, { key: 'task', type: 'task-browser' }] }] };

let srv; let base; let pluginDir; let roomyDir; let spyFile;

before(async () => {
  pluginDir = await mkdtemp(join(tmpdir(), 'worca-cc-slowsrc-'));
  await writeFile(join(pluginDir, 'worca-cc-plugin.json'), JSON.stringify(MANIFEST));
  await mkdir(join(pluginDir, 'connector'));
  await writeFile(join(pluginDir, 'connector', 'index.mjs'), CONNECTOR);
  await linkPlugin('slow-src', pluginDir);
  roomyDir = await mkdtemp(join(tmpdir(), 'worca-cc-roomysrc-'));
  await writeFile(join(roomyDir, 'worca-cc-plugin.json'), JSON.stringify(ROOMY));
  await mkdir(join(roomyDir, 'connector'));
  await writeFile(join(roomyDir, 'connector', 'index.mjs'), CONNECTOR);
  await linkPlugin('roomy-src', roomyDir);
  spyFile = join(roomyDir, 'timer-spy.mjs');
  await writeFile(spyFile, 'const real = globalThis.setTimeout;\n'
    + "globalThis.setTimeout = (fn, ms, ...a) => { if (ms >= 60_000) process.stderr.write(`armed ${ms}\\n`); return real(fn, ms, ...a); };\n");
  const { app } = await import('../ui/server.mjs'); // imported => no port bind
  srv = appServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  if (prevMock !== undefined) process.env.WORCA_MOCK = prevMock;
  for (const d of [pluginDir, roomyDir]) await rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

test("POST /api/sources/call: a source's timeoutMs is the op's limit (the panel waits for it)", async () => {
  const t0 = Date.now();
  const r = await fetch(`${base}/api/sources/call`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ plugin: 'slow-src', sourceId: 'main', op: 'listTasks' }),
  });
  const body = await r.json();
  const elapsed = Date.now() - t0;
  assert.equal(r.status, 200);
  assert.deepEqual([body.ok, body.error?.kind], [false, 'timeout'], JSON.stringify(body));
  assert.match(body.error.message, /exceeded 5000ms/);
  assert.ok(elapsed >= 4500 && elapsed < 20_000, `answered at the source's 5 s: ${elapsed} ms`);
});

test("POST /api/sources/call listProjects: a source's longer timeoutMs raises the list's 60 s", async (t) => {
  const spy = t.mock.method(globalThis, 'setTimeout');
  const r = await fetch(`${base}/api/sources/call`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ plugin: 'roomy-src', sourceId: 'main', op: 'listProjects' }),
  });
  assert.deepEqual(await r.json(), { ok: true, result: [] });
  const armed = spy.mock.calls.map((c) => c.arguments[1]).filter((ms) => ms === 60_000 || ms === 90_000);
  assert.deepEqual(armed, [90_000]);
});

test("worca plugin exec: a list op runs under the source's longer timeoutMs", async () => {
  const cli = fileURLToPath(new URL('../src/cli/worca-cc.mjs', import.meta.url));
  const { stderr } = await promisify(execFile)(process.execPath,
    ['--import', pathToFileURL(spyFile).href, cli, 'plugin', 'exec', 'roomy-src', 'main', 'listProjects'], { env: process.env });
  assert.match(stderr, /^armed 90000$/m);
  assert.doesNotMatch(stderr, /^armed 60000$/m);
});
