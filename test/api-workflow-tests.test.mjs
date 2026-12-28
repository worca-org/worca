import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { rm, rename, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
let homeDir, prevHome, srv, base, runs, store;
const JSONH = { 'Content-Type': 'application/json' };
const WF = '/api/workflows/wf_api_t/tests';
const call = async (method, p, body) => {
  const r = await fetch(`${base}${p}`, { method, headers: JSONH, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json() };
};
const graph = (name) => ({
  version: 2, id: 'wf_api_t', name, domain: 'product',
  nodes: [{ id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
    { id: 'n_plan', kind: 'agent', key: 'planner', x: 300, y: 0, config: {} },
    { id: 'n_end', kind: 'end', x: 600, y: 0, config: {} }],
  wires: [{ id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_plan', port: 'task' } },
    { id: 'w2', from: { node: 'n_plan', port: 'plan' }, to: { node: 'n_end', port: 'result' } }],
});
async function finished(runId, ms = 240000) {
  const t0 = Date.now();
  for (;;) {
    const p = await call('GET', `${WF}/runs/${runId}`);
    if (p.body.run.status !== 'running') return p.body;
    if (Date.now() - t0 > ms) throw new Error(`test ${runId} is still running`);
    await new Promise((r) => setTimeout(r, 200));
  }
}
async function settled(runId, ms = 120000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const e = runs.get(runId); if (e && e.settled) return e; await new Promise((r) => setTimeout(r, 50)); }
  throw new Error(`run ${runId} never settled`);
}

before(async () => {
  homeDir = tmpDir('worca-cc-wftapi-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  process.env.WORCA_MOCK = '1';
  process.env.WORCA_FLAGS = 'workflowTests';
  const mod = await import('../ui/server.mjs');
  runs = mod._testing.ctx.runs;
  store = await import('../src/core/workflow-tests/store.mjs');
  srv = http.createServer(mod.app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  delete process.env.WORCA_MOCK; delete process.env.WORCA_FLAGS;
  await rm(homeDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

test('examples, a past run as an example, a test of v1 against the draft, compare, side by side: the tries stay out of the run list, and an edited example counts as not tried', { timeout: 600000 }, async () => {
  assert.equal((await call('POST', '/api/workflows', graph('Brief writer'))).status, 201);
  let o = (await call('GET', WF)).body;
  assert.deepEqual([o.columns.map((c) => c.use), o.examples, o.pastRuns], [['draft'], [], []]);
  assert.equal((await call('POST', '/api/workflows/wf_api_t/versions', { note: 'First' })).status, 201);

  const usage = Buffer.from('filter,uses\nstatus,120\n').toString('base64');
  const past = await call('POST', '/api/run', { noProject: true, workflowId: 'wf_api_t', prompt: 'Plan saved filters for reports', mock: true,
    extras: [{ name: 'usage.csv', dataBase64: usage }] });
  assert.equal(past.status, 200, JSON.stringify(past.body));
  await settled(past.body.runId);
  const pr = (await call('GET', `/api/workflow-tests/past-run/${past.body.pipelineId}`)).body;
  assert.deepEqual([pr.workflowId, pr.testable, pr.use, pr.files, pr.request], ['wf_api_t', true, 1, ['usage.csv'], 'Plan saved filters for reports']);
  const fr = await call('POST', `${WF}/examples/from-run`, { pipelineId: past.body.pipelineId, name: 'Saved filters', verdict: 'not-good', note: 'It ignored the usage data.' });
  assert.equal(fr.status, 201, JSON.stringify(fr.body));
  assert.deepEqual([fr.body.example.files.map((f) => f.name), fr.body.example.from.verdict, fr.body.example.from.use, fr.body.skipped], [['usage.csv'], 'not-good', 1, []]);
  if (process.platform !== 'win32') {
    const { findPipelineRowById, runDirForRow } = await import('../src/core/artifacts.mjs');
    const extras = join(await runDirForRow(findPipelineRowById(past.body.pipelineId)), 'extras');
    const away = tmpDir('worca-wft-away-');
    await writeFile(join(away, 'usage.csv'), 'private');
    await rename(extras, `${extras}.kept`);
    await symlink(away, extras);
    const linked = (await call('POST', `${WF}/examples/from-run`, { pipelineId: past.body.pipelineId, name: 'Linked' })).body;
    await unlink(extras);
    await rename(`${extras}.kept`, extras);
    assert.deepEqual([linked.example.files, linked.skipped], [[], ['usage.csv']]);
    assert.equal((await call('DELETE', `${WF}/examples/${linked.example.id}`)).status, 200);
  }

  const ex = (await call('POST', `${WF}/examples`, { name: 'Bulk invoice export', request: 'Plan a bulk invoice export.', checks: [{ kind: 'words', min: 1 }], tries: 1 })).body.example;
  const up = await call('POST', `${WF}/examples/${ex.id}/files`, { name: 'notes.md', dataBase64: Buffer.from('# Notes').toString('base64') });
  assert.deepEqual(up.body.example.files.map((f) => [f.name, f.size]), [['notes.md', 7]]);
  o = (await call('GET', WF)).body;
  assert.deepEqual([o.columns.map((c) => c.use), o.draftSameAs], [[1], 1]);
  const saved = o.examples.find((e) => e.name === 'Saved filters');
  assert.deepEqual([saved.cells['1'], saved.cells.draft, saved.files], [{ passed: null, total: null, stale: false, past: 'not-good' }, null, ['usage.csv']]);
  assert.equal(o.pastRuns.length, 1);

  const plan = (await call('GET', `${WF}/plan?a=1&b=draft&examples=${ex.id}&tries=1`)).body;
  assert.deepEqual([plan.a.want, plan.a.reusable, plan.connectors.mode], [1, 0, 'pretend']);
  const started = await call('POST', `${WF}/runs`, { a: 1, b: 'draft', exampleIds: [ex.id], tries: 1, quickCheck: true, capUsd: 5 });
  assert.equal(started.status, 201, JSON.stringify(started.body));
  const busy = await call('POST', `${WF}/runs`, { a: 1, b: 'draft', exampleIds: [ex.id], tries: 1 });
  assert.equal(busy.status, 409, 'one test at a time');
  assert.equal((await call('POST', `${WF}/examples/${ex.id}/try-once`, {})).status, 409, 'Try it once now waits too');
  const p = await finished(started.body.run.id);
  assert.deepEqual([p.run.status, p.run.connectors, p.quick.status, p.done, p.total], ['done', 'pretend', 'passed', 2, 2]);
  const c = (await call('GET', `${WF}/runs/${started.body.run.id}/compare`)).body;
  assert.deepEqual([c.model.tiles.a.passed.total, c.model.tiles.b.passed.total, c.changes, c.fair], [1, 1, [], []]);
  const reusable = async () => (await call('GET', `${WF}/plan?a=1&b=draft&examples=${ex.id}&tries=1`)).body.a.reusable;
  const fairOf = async () => (await call('GET', `${WF}/runs/${started.body.run.id}/compare`)).body.fair;
  for (const [now, was] of [[{ request: 'Plan a small export.' }, { request: ex.request }], [{ answers: [{ question: 'Format?', answer: 'CSV' }] }, { answers: [] }], [{ checks: [{ kind: 'words', min: 2 }] }, { checks: ex.checks }]]) {
    assert.equal((await call('PUT', `${WF}/examples/${ex.id}`, now)).status, 200);
    assert.deepEqual([await reusable(), await fairOf()], [0, ['"Bulk invoice export" was edited after this test.']], JSON.stringify(now));
    assert.equal((await call('PUT', `${WF}/examples/${ex.id}`, was)).status, 200);
    assert.deepEqual([await reusable(), await fairOf()], [1, []], 'put back as it was, the try counts again');
  }
  const s = (await call('GET', `${WF}/runs/${started.body.run.id}/examples/${ex.id}`)).body;
  assert.equal(s.tries.length, 1);
  assert.deepEqual([s.connectors, s.tries[0].b.connectors, s.tries[0].b.wouldHaveSent, s.tries[0].b.answeredReads], ['pretend', 'pretend', [], []]);
  const whole = await call('GET', `${WF}/runs/${started.body.run.id}/tries/${s.tries[0].b.tryId}/result`);
  assert.equal(whole.status, 200);
  assert.equal((await call('POST', `${WF}/runs/${started.body.run.id}/continue`)).status, 400, 'only a stopped test can be finished');

  const tryIds = store.triesOfRun(started.body.run.id).map((t) => t.pipelineId);
  const listed = (await call('GET', '/api/history')).body.pipelines.map((x) => x.id);
  assert.ok(listed.includes(past.body.pipelineId));
  assert.ok(tryIds.every((id) => id && !listed.includes(id)));
});

