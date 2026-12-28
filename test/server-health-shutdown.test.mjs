import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';

import { useTempHome } from './helpers/temp-home.mjs';

useTempHome(after);

let srv, base, uiControl, bearerMatches;

before(async () => {
  process.env.WORCA_MOCK = '1';
  const mod = await import('../ui/server.mjs');
  ({ uiControl, bearerMatches } = mod._testing);
  srv = appServer(mod.app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});

after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  delete process.env.WORCA_MOCK;
});

test('POST /api/shutdown: 401 without/with a wrong token, 202 + onShutdown with the right one', async () => {
  const calls = [];
  uiControl.token = 'a'.repeat(64);
  uiControl.onShutdown = (why) => calls.push(why);
  try {
    let r = await fetch(`${base}/api/shutdown`, { method: 'POST' });
    assert.equal(r.status, 401, 'no header');
    r = await fetch(`${base}/api/shutdown`, { method: 'POST', headers: { authorization: `Bearer ${'b'.repeat(64)}` } });
    assert.equal(r.status, 401, 'wrong token');
    r = await fetch(`${base}/api/shutdown`, { method: 'POST', headers: { authorization: `Bearer ${'a'.repeat(63)}` } });
    assert.equal(r.status, 401, 'length mismatch never reaches timingSafeEqual');
    assert.deepEqual(calls, [], 'refusals never trigger shutdown');

    r = await fetch(`${base}/api/shutdown`, { method: 'POST', headers: { authorization: `Bearer ${'a'.repeat(64)}` } });
    assert.equal(r.status, 202);
    const body = await r.json();
    assert.equal(body.ok, true);
    assert.equal(body.pid, process.pid);
    await new Promise((res) => setImmediate(res));
    await new Promise((res) => setImmediate(res));
    assert.deepEqual(calls, ['request'], 'shutdown runs AFTER the 202 is answered');
  } finally {
    uiControl.token = null;
    uiControl.onShutdown = null;
  }
});

