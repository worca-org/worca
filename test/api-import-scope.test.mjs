// test/api-import-scope.test.mjs — the covered-projects routes of a connection that limits what Requirements imports
// (src/core/import-scope-routes.mjs), on the real server in mock mode with the `ticketUpdates` flag OFF: an admin can save the
// list in a default install. A fixture source declares importScope: "projects"; jira-source does not.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { useTempHome } from './helpers/temp-home.mjs';
import { linkPlugin } from '../src/core/plugin-store.mjs';
import { createProfile, writePluginConfig, readImportScope } from '../src/core/plugin-config.mjs';
import { chosenProjects } from '../src/core/import-scope.mjs';
import { setMockSourceResponses, PluginOpError } from '../src/core/plugin-shim.mjs';

useTempHome(after, 'worca-scope-api-');
const prev = { flags: process.env.WORCA_FLAGS, mock: process.env.WORCA_MOCK };
process.env.WORCA_FLAGS = '-ticketUpdates';
process.env.WORCA_MOCK = '1';
const JIRA = fileURLToPath(new URL('../plugins/jira-source', import.meta.url));
const SCHEMA = [{ key: 'token', type: 'text', label: 'Token', secret: true, required: true }];
const FIXTURE = { name: 'scope-fixture', version: '0.1.0', taskSources: [{ id: 'main', displayName: 'Fixture', module: './connector/index.mjs',
  importScope: 'projects', configSchema: SCHEMA, inputs: [{ key: 'task', type: 'task-browser', label: 'Task' }] }] };
const NEW_FIXTURE = { ...FIXTURE, name: 'scope-new' };
let srv; let base; const dirs = [];

const fixture = async (manifest) => {
  const dir = await mkdtemp(join(tmpdir(), 'worca-scope-fixture-'));
  dirs.push(dir);
  await writeFile(join(dir, 'worca-cc-plugin.json'), JSON.stringify(manifest, null, 2));
  await mkdir(join(dir, 'connector'), { recursive: true });
  await writeFile(join(dir, 'connector', 'index.mjs'),
    'export default () => ({ async validateConfig() { return { ok: true }; }, async listTasks() { return { tasks: [] }; }, async getTask(id) { return { id }; }, async reportResult() {} });\n');
  await linkPlugin(manifest.name, dir);
};

before(async () => {
  await linkPlugin('jira-source', JIRA);
  createProfile('jira-source', 'acme', 'Acme');
  await writePluginConfig('jira-source', JSON.parse(readFileSync(join(JIRA, 'worca-cc-plugin.json'), 'utf8')).taskSources[0].configSchema,
    { baseUrl: 'https://acme.atlassian.net', email: 'ann@example.test', token: 'tok-SECRET-1234' }, 'acme');
  await fixture(FIXTURE);
  await writePluginConfig('scope-fixture', SCHEMA, { token: 'tok-1' });
  await fixture(NEW_FIXTURE);   // no saved connection
  ({ server: srv } = await import('../ui/server.mjs'));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => {
  srv?.closeAllConnections?.();
  if (srv) await new Promise((r) => srv.close(r));
  for (const [k, v] of [['WORCA_FLAGS', prev.flags], ['WORCA_MOCK', prev.mock]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  setMockSourceResponses(null);
  for (const d of dirs) await rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

const call = async (method, path, body) => {
  const r = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const raw = await r.text();
  let json = null;
  try { json = JSON.parse(raw); } catch { json = null; }
  return { status: r.status, json, raw };
};
const S = '/api/plugins/scope-fixture/import-scope';
const Q = '?sourceId=main';

test('saves with the ticketUpdates flag off; GET returns it and chosenProjects reads it', async () => {
  let r = await call('GET', `${S}${Q}`);
  assert.deepEqual(r.json, { available: true, connection: 'saved', profile: null, saved: false, projects: [] });
  assert.deepEqual(chosenProjects('scope-fixture', 'main', null), [], 'none chosen covers nothing');
  r = await call('PUT', S, { sourceId: 'main', projects: [{ value: 'octo/hello', label: 'octo/hello' }, { value: 'Octo/Hello' }, { value: 'octo/world' }] });
  assert.deepEqual([r.status, r.json], [200, { ok: true }]);
  r = await call('GET', `${S}${Q}`);
  assert.deepEqual(r.json.projects, [{ value: 'octo/hello', label: 'octo/hello' }, { value: 'octo/world', label: 'octo/world' }], 'a case-insensitive duplicate is dropped');
  assert.equal(r.json.saved, true);
  assert.deepEqual(chosenProjects('scope-fixture', 'main', null), ['octo/hello', 'octo/world']);
  const rec = readImportScope('scope-fixture', 'default', 'main');
  assert.ok(rec.savedAt && rec.savedBy, 'who and when');
  assert.equal((await call('GET', `/api/plugins/scope-fixture/ticket-updates${Q}`)).status, 404, 'Ticket updates stays behind its flag');
});

test('a source that does not limit what it brings in: available false, projects 409, save 409', async () => {
  const r = await call('GET', '/api/plugins/jira-source/import-scope?sourceId=jira&profile=acme');
  assert.deepEqual(r.json, { available: false, connection: 'saved', profile: 'acme', saved: false, projects: [] });
  const p = await call('GET', '/api/plugins/jira-source/import-scope/projects?sourceId=jira&profile=acme');
  assert.deepEqual([p.status, p.json], [409, { error: 'This connection does not limit what it brings in.' }]);
  const w = await call('PUT', '/api/plugins/jira-source/import-scope', { sourceId: 'jira', profile: 'acme', projects: [] });
  assert.deepEqual([w.status, w.json], [409, { error: 'This connection does not limit what it brings in.' }]);
});

test('PUT: validation 400s, the 200 cap, an unsaved connection 409, guards', async () => {
  const bad = (projects) => call('PUT', S, { sourceId: 'main', projects });
  assert.equal((await call('PUT', S, { sourceId: 'main' })).status, 400);
  assert.equal((await bad([{ value: '' }])).status, 400);
  assert.equal((await bad([{ value: 'a\\b' }])).status, 400);
  assert.equal((await bad([{ value: 'a/b/c' }])).status, 400);
  assert.equal((await bad([{ value: '../x' }])).status, 400);
  const many = await bad(Array.from({ length: 201 }, (_, i) => ({ value: `o/r${i}` })));
  assert.deepEqual([many.status, many.json], [400, { error: 'Choose at most 200 repositories.' }]);
  assert.equal((await bad(Array.from({ length: 200 }, (_, i) => ({ value: `o/r${i}` })))).status, 200);
  const unsaved = await call('PUT', '/api/plugins/scope-new/import-scope', { sourceId: 'main', projects: [] });
  assert.deepEqual([unsaved.status, unsaved.json.error], [409, 'Save this connection first. The covered repositories are read through Fixture.']);
  assert.equal((await call('GET', '/api/plugins/no-such-plugin/import-scope?sourceId=main')).status, 404);
  assert.equal((await call('GET', `${S}?sourceId=nope`)).status, 400);
});

test('projects: all of them through the saved connection; a failure is 502 with the redacted first line and the disabled sentence', async () => {
  let asked = null;
  setMockSourceResponses({ listProjects: (args) => { asked = args; return [{ value: 'octo/hello', label: 'octo/hello', name: 'hello' }, { value: 7 }, null]; } });
  const r = await call('GET', `/api/plugins/scope-fixture/import-scope/projects${Q}`);
  assert.deepEqual(r.json, { projects: [{ value: 'octo/hello', label: 'octo/hello', name: 'hello' }, { value: '7', label: '7' }] });
  assert.deepEqual(asked, { all: true });
  const logged = [];
  const realError = console.error;
  console.error = (...a) => { logged.push(a.map(String).join(' ')); };
  try {
    const ghp = 'ghp_' + 'FAKE'.repeat(9);
    setMockSourceResponses({ listProjects: () => { throw new PluginOpError('network', `GitHub unreachable ${ghp}\nsecond line`); } });
    const f = await call('GET', `/api/plugins/scope-fixture/import-scope/projects${Q}`);
    assert.deepEqual([f.status, f.json.kind], [502, 'network']);
    assert.ok(logged.length === 1 && !logged[0].includes(ghp) && !logged[0].includes('second line'), 'redacted first line');
    setMockSourceResponses({ listProjects: () => { throw new PluginOpError('plugin', 'plugin "scope-fixture" is disabled — enable it'); } });
    assert.deepEqual((await call('GET', `/api/plugins/scope-fixture/import-scope/projects${Q}`)).json,
      { error: 'Worca could not reach Fixture: the Fixture plugin is disabled.', kind: 'plugin' });
  } finally { console.error = realError; setMockSourceResponses(null); }
});
