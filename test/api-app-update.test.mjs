import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { readUpdateRecord } from '../src/core/ui-update.mjs';
const HOME_DIR = useTempHome(after);
process.env.HOME = HOME_DIR; process.env.USERPROFILE = HOME_DIR;

const DOC = { 'dist-tags': { latest: '9.1.0', rc: '9.2.0-rc.1' }, versions: { '1.13.1': {}, '9.0.0': {}, '9.1.0': {}, '9.2.0-rc.1': {} }, time: {} };
let srv; let base; let T; let port;

before(async () => {
  process.env.WORCA_MOCK = '1';
  const mod = await import('../ui/server.mjs');
  T = mod._testing;
  srv = appServer(mod.app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  port = srv.address().port; base = `http://127.0.0.1:${port}`;
});
after(async () => { if (srv) await new Promise((r) => srv.close(r)); delete process.env.WORCA_MOCK; });

let shutdowns;
function eligibleRig() {
  shutdowns = [];
  T.setSourceBuild(false);
  T.setUpdateDeployment('local');
  T.setVersionsFetcher(async () => (await import('../src/core/update-check.mjs')).parseVersionList(DOC));
  T.setNpmProbe(() => ({ root: '/g', underRoot: true, writable: true, unwritable: [] }));
  T.setUpdateMockOverride(false);
  T.uiControl.token = 'a'.repeat(64);
  T.uiControl.onShutdown = (why) => shutdowns.push(why);
  process.env.WORCA_UI_SUPERVISOR = String(process.ppid);
}
afterEach(() => {
  T.setUpdateDeployment(null); T.setVersionsFetcher(null); T.setChangelogFetcher(null); T.setNpmProbe(null); T.setUpdateMockOverride(null);
  T.setSourceBuild(null);
  T.resetUpdateRequest();
  T.uiControl.token = null; T.uiControl.onShutdown = null;
  for (const k of ['WORCA_UI_SUPERVISOR', 'WORCA_IDENTITY_HEADER', 'WORCA_AGENT_USER', 'WORCA_AGENT_HOME']) delete process.env[k];
});

const post = (body, headers = {}) => fetch(`${base}/api/app/update`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

test('shared (container deployment or WORCA_IDENTITY_HEADER) → GET says shared, POST 403 UPDATE_DISABLED, nothing written', async () => {
  for (const setup of [() => T.setUpdateDeployment('container'), () => T.setUpdateDeployment('hosted'), () => { process.env.WORCA_IDENTITY_HEADER = 'X-User'; }]) {
    eligibleRig(); setup();
    const g = await (await fetch(`${base}/api/app/update`)).json();
    assert.deepEqual([g.canUpdate, g.reason], [false, 'shared']);
    const r = await post({ version: '9.1.0' });
    assert.equal(r.status, 403);
    assert.equal((await r.json()).code, 'UPDATE_DISABLED');
    assert.deepEqual(shutdowns, []);
    T.setUpdateDeployment(null); delete process.env.WORCA_IDENTITY_HEADER;
  }
});

test('possible agent caller → 403 AGENT_CALLER_BLOCKED', async () => {
  eligibleRig();
  process.env.WORCA_AGENT_USER = 'worca-agent';
  process.env.WORCA_AGENT_HOME = join(process.env.WORCA_HOME, 'agent');
  const r = await post({ version: '9.1.0' });
  assert.deepEqual([r.status, (await r.json()).code], [403, 'AGENT_CALLER_BLOCKED']);
});

test('POST ok → 202, record written as requested, onShutdown("update"); a second POST is refused', async () => {
  eligibleRig();
  const r = await post({ version: 'v9.1.0' });
  assert.equal(r.status, 202);
  const j = await r.json();
  assert.deepEqual([j.target, j.autoRestart], ['9.1.0', true]);
  await new Promise((res) => setImmediate(res)); await new Promise((res) => setImmediate(res));
  assert.deepEqual(shutdowns, ['update']);
  const rec = readUpdateRecord();
  assert.deepEqual([rec.state, rec.to, rec.from], ['requested', '9.1.0', T.pkgVersion]);
  assert.equal((await post({ version: '9.0.0' })).status, 503);
});

