import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import express from 'express';
import { useTempHome } from './helpers/temp-home.mjs';
import { emptySpec } from '../src/core/requirements/spec.mjs';
import { createFeature, updateFeature, appendTurn, listStarts } from '../src/core/requirements/store.mjs';
import { registerRequirementsRoutes } from '../src/core/requirements/routes.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after, 'worca-req-start-');
const prevFlags = process.env.WORCA_FLAGS;
process.env.WORCA_FLAGS = 'requirements';

const scratch = [];
let srv; let base; let projKey; let projDir;
const calls = [];
let runImpl = async () => ({ status: 200, body: {} });
let summaryImpl = () => null;

before(async () => {
  const { addProject } = await import('../src/core/projects.mjs');
  projDir = tmpDir('req-start-shop-'); scratch.push(projDir);
  projKey = (await addProject({ name: 'shop', path: projDir })).find((p) => p.name === 'shop').key;
  const app = express();
  app.use(express.json());
  registerRequirementsRoutes(app, { broadcast: () => {}, deps: {
    startRun: async (body, opts) => { calls.push({ body, opts }); return runImpl(body, opts); },
    runSummary: (q) => summaryImpl(q),
    interviewModel: async () => ({ model: 'start-model', effort: null, source: 'settings' }),
  } });
  srv = app.listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => {
  srv?.closeAllConnections?.();
  if (srv) await Promise.race([new Promise((r) => srv.close(r)), new Promise((r) => setTimeout(r, 500))]);
  if (prevFlags === undefined) delete process.env.WORCA_FLAGS; else process.env.WORCA_FLAGS = prevFlags;
  for (const d of scratch) rmSync(d, { recursive: true, force: true });
});

const call = async (method, path, body) => {
  const r = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: r.status, json: await r.json().catch(() => null) };
};

const readySpec = () => ({ ...emptySpec(), goal: { text: 'Customers cancel', measure: 'fewer calls' },
  criteria: [{ id: 'R-po-1', text: 'Cancel while unpaid' }, { id: 'R-po-2', text: 'Refund in 3 days' }],
  assumptions: [{ id: 'A-1', text: 'Full refund', status: 'confirmed' }] });

function readyFeature({ scopeType = 'project', scopeKey = projKey, title = 'Cancel order' } = {}) {
  const f = createFeature({ scopeType, scopeKey, title, description: 'Before it ships' });
  appendTurn(f.seq, { kind: 'round', payload: { questions: [], done: true } });
  return updateFeature(f.seq, { status: 'done', criteriaSeq: 2, assumptionSeq: 1, spec: readySpec() });
}
const ok = (runId) => async (_b, opts) => ({ status: 200, body: { runId: runId || opts.runId } });
const reset = () => { calls.length = 0; runImpl = ok(); summaryImpl = () => null; };

test('a second start is version 2; two concurrent starts: one succeeds, one is BUSY', async () => {
  reset();
  const f = readyFeature();
  assert.equal((await call('POST', `/api/requirements/${f.seq}/start`, {})).json.version, 1);
  assert.equal((await call('POST', `/api/requirements/${f.seq}/start`, {})).json.version, 2);
  assert.deepEqual(listStarts(f.seq).map((s) => s.version), [2, 1]);
  reset();
  const g = readyFeature();
  let release;
  const gate = new Promise((res) => { release = res; });
  runImpl = async (_b, o) => { await gate; return { status: 200, body: { runId: o.runId } }; };
  const first = call('POST', `/api/requirements/${g.seq}/start`, {});
  for (let i = 0; calls.length === 0; i += 1) {
    if (i >= 1000) { release(); assert.fail('the first start never reached the run handler (5 s)'); }
    await new Promise((r) => setTimeout(r, 5));
  }
  const second = await call('POST', `/api/requirements/${g.seq}/start`, {});
  assert.equal(second.status, 409);
  release();
  assert.equal((await first).status, 201);
  assert.equal(calls.length, 1);
  assert.equal(listStarts(g.seq).length, 1);
  runImpl = ok();
  assert.equal((await call('POST', `/api/requirements/${g.seq}/start`, {})).json.version, 2, 'the in-flight mark is released');
});

