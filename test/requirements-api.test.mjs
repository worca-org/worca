import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { useTempHome } from './helpers/temp-home.mjs';

let srv; let base; let prev; let projKey; let projDir;
after(async () => {
  srv?.closeAllConnections?.();
  if (srv) await Promise.race([new Promise((r) => srv.close(r)), new Promise((r) => setTimeout(r, 500))]);
  for (const k of Object.keys(prev)) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; }
});
const home = useTempHome(after, 'worca-req-api-');
before(async () => {
  prev = {};
  for (const k of ['WORCA_FLAGS', 'WORCA_MOCK', 'WORCA_TEST_ALLOW_HOME_FALLBACK']) prev[k] = process.env[k];
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  process.env.WORCA_MOCK = '1';
  process.env.WORCA_FLAGS = 'requirements';
  projDir = await mkdtemp(join(home, 'shop-'));
  const { addProject } = await import('../src/core/projects.mjs');
  projKey = (await addProject({ name: 'shop', path: projDir })).find((p) => p.name === 'shop').key;
  srv = (await import('../ui/server.mjs')).server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});

const call = async (method, path, body) => {
  const r = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text, headers: r.headers };
};
const waitFor = async (pred, ms = 60_000) => { const t0 = Date.now(); while (!(await pred())) { if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 20)); } };

test('the whole flow in mock mode, with frames', async () => {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' } });
  const frames = [];
  ws.on('message', (d) => { try { const m = JSON.parse(String(d)); if (m.type === 'requirements-changed') frames.push(m); } catch {} });
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  try {
    assert.equal((await call('POST', '/api/requirements', { scopeType: 'project', scopeKey: 'nope-1234abcd', title: 't', description: 'd' })).status, 400);
    const c = await call('POST', '/api/requirements', { scopeType: 'project', scopeKey: projKey, title: 'Cancel order', description: 'Before it ships' });
    assert.equal(c.status, 201);
    const seq = c.json.feature.seq;
    await waitFor(async () => (await call('GET', `/api/requirements/${seq}`)).json.feature.status === 'your_turn');
    let v = (await call('GET', `/api/requirements/FEAT-${seq}`)).json;
    assert.ok(v.feature.pending.questions.length > 0);
    assert.ok(frames.some((f) => f.seq === seq));
    const a = await call('POST', `/api/requirements/${seq}/answers`, { roundTurnId: v.feature.pending.turnId, useRecommended: true });
    assert.equal(a.status, 202);
    await waitFor(async () => (await call('GET', `/api/requirements/${seq}`)).json.feature.status === 'done');
    v = (await call('GET', `/api/requirements/${seq}`)).json;
    assert.equal(v.feature.spec.criteria[0].id, 'R-po-1');
    assert.equal((await call('PUT', `/api/requirements/${seq}/spec/actors`, { value: ['Buyer'] })).json.feature.spec.edited.actors, true);
    assert.equal((await call('DELETE', `/api/requirements/${seq}/spec/actors/edited`)).status, 200);
    assert.equal((await call('POST', `/api/requirements/${seq}/criteria`, { text: 'Refund in 3 days' })).json.feature.spec.criteria.at(-1).id, 'R-po-2');
    assert.equal((await call('POST', `/api/requirements/${seq}/assumptions/A-1`, { status: 'confirmed' })).json.feature.spec.assumptions[0].status, 'confirmed');
    const md = await call('GET', `/api/requirements/${seq}/markdown?download=1`);
    assert.match(md.text, /Refund in 3 days/);
    const s = await call('POST', `/api/requirements/${seq}/save`, {});
    assert.equal(s.status, 200);
    assert.match(await readFile(join(projDir, s.json.path), 'utf8'), /Refund in 3 days/);
    assert.equal((await call('POST', `/api/requirements/${seq}/save`, {})).status, 409);
    const ctx = await call('PUT', `/api/requirements/context/project/${projKey}`, { body: 'Actors: buyer', lookAtCode: false });
    assert.deepEqual([ctx.json.body, ctx.json.lookAtCode], ['Actors: buyer', false]);
    const row = (await call('GET', '/api/requirements')).json.features.find((f) => f.seq === seq);
    assert.deepEqual([row.id, row.latestRun], [`FEAT-${seq}`, null]);
    assert.equal((await call('POST', `/api/requirements/${seq}/revert`, { version: 1 })).status, 404);
    assert.equal((await call('POST', `/api/requirements/${seq}/revert`, {})).status, 400);
    assert.equal((await call('POST', `/api/requirements/${seq}/archive`, {})).json.feature.status, 'archived');
    assert.equal((await call('POST', `/api/requirements/${seq}/criteria`, { text: 'x' })).status, 409);
    assert.equal((await call('GET', '/api/requirements/999999')).status, 404);
    assert.equal((await call('GET', '/api/requirements/abc')).status, 404);
  } finally { ws.close(); }
});

