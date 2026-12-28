import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { rm } from 'node:fs/promises';

import { useTempHome } from './helpers/temp-home.mjs';
import { prepare } from '../src/core/db.mjs';
import { loadAgentRegistry } from '../src/core/agent-registry.mjs';
import { registryPortsFn } from '../src/core/graph/registry-ports.mjs';
import { validateGraph } from '../src/shared/graph/validate.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

let homeDir, srv, base, prevHome;

before(async () => {
  homeDir = tmpDir('worca-cc-wfgraphapi-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  process.env.WORCA_MOCK = '1';
  const { app } = await import('../ui/server.mjs');
  srv = appServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});

after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  delete process.env.WORCA_MOCK;
  await rm(homeDir, { recursive: true, force: true });
});

const api = async (method, path, body) => {
  const res = await fetch(`${base}${path}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
};

const GOOD = {
  version: 2, name: 'Api Graph', domain: 'coding',
  nodes: [{ id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
    { id: 'n_plan', kind: 'agent', key: 'planner', x: 300, y: 0, config: {} },
    { id: 'n_end', kind: 'end', x: 600, y: 0, config: {} }],
  wires: [{ id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_plan', port: 'task' } },
    { id: 'w2', from: { node: 'n_plan', port: 'plan' }, to: { node: 'n_end', port: 'result' } }],
};

test('an invalid graph is 422 with the SHARED validator issues, byte for byte', async () => {
  const bad = { ...GOOD, wires: [...GOOD.wires,
    { id: 'w3', from: { node: 'n_task', port: 'task' }, to: { node: 'n_end', port: 'result' } }] };
  const saved = () => prepare('SELECT count(*) AS n FROM workflows').get().n;
  const before = saved();
  const r = await api('POST', '/api/workflows', bad);
  assert.equal(r.status, 422);
  const portsFn = registryPortsFn(loadAgentRegistry(undefined, { userAgentsDir: null }));
  const expected = validateGraph({ ...bad, id: '', name: bad.name }, portsFn);
  assert.deepEqual(r.body.errors, expected.errors);
  assert.deepEqual(r.body.warnings, expected.warnings);
  assert.equal(r.body.errors[0].code, 'V7', "the single-wire rule is what n_end.result's second wire trips");
  assert.equal(saved(), before, 'nothing was written');
});

