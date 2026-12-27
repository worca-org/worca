import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { startFakeUpstream } from './helpers/fake-upstream-proxy.mjs';
import { startSidecar, echoOrigin, SECRET } from './helpers/egress-sidecar.mjs';
import { callSidecar } from '../src/core/egress-sidecar-client.mjs';

const HASH = 'a4f49c406510bdcab6824ee7c30fd852';
const LOGIN = { domain: 'Domain', user: 'User', password: 'Password' };
const SECRETS = [HASH, [...Buffer.from(HASH, 'hex')].join(), 'Password'];
const assertNoSecret = (v) => { const t = JSON.stringify(v); assert.ok(!SECRETS.some((s) => t.includes(s)), `a secret leaked: ${t}`); };

async function rig({ scheme = 'ntlm', env = {}, creds = '', dataDir } = {}) {
  const origin = await echoOrigin();
  const fake = await startFakeUpstream({ scheme, originPort: origin.port });
  const s = await startSidecar({ HTTPS_PROXY: fake.url(creds), ...env }, { dataDir });
  return { origin, fake, s, close: async () => { await s.close(); await fake.close(); await origin.close(); } };
}

test('the API: the shared secret, constant answers without it, JSON only, strict fields, write-only', async () => {
  const r = await rig();
  try {
    const url = `http://127.0.0.1:${r.s.apiPort}`;
    assert.equal((await fetch(`${url}/healthz`)).status, 200);
    assert.equal((await fetch(`${url}/v1/status`)).status, 401);
    assert.equal((await fetch(`${url}/v1/status`, { headers: { authorization: `Bearer ${'x'.repeat(48)}` } })).status, 401);
    assert.equal((await fetch(`${url}/v1/status`, { headers: { authorization: `Bearer ${SECRET}x` } })).status, 401);
    await assert.rejects(callSidecar({ url, secret: 'w'.repeat(48) }, 'GET', '/v1/status'), { code: 'SIDECAR_SECRET' });
    const auth = { authorization: `Bearer ${SECRET}` };
    assert.equal((await fetch(`${url}/v1/login`, { method: 'POST', headers: { ...auth, 'content-type': 'text/plain' }, body: '{}' })).status, 415);
    assert.equal((await fetch(`${url}/v1/nope`, { headers: auth })).status, 404);
    assert.equal((await r.s.api('POST', '/v1/login', { ...LOGIN, extra: 1 })).status, 400);
    assert.equal((await r.s.api('POST', '/v1/login', { user: 'Domain\\User', ntHash: 'zz' })).status, 400);
    assert.equal((await r.s.api('POST', '/v1/login', { user: 'Domain\\User', password: 'Password', ntHash: HASH })).status, 400);
    assert.equal((await r.s.api('PUT', '/v1/settings', { networkProxy: { fixedPort: 3128 } })).status, 400);
    assert.equal((await r.s.api('PUT', '/v1/settings', { networkProxy: { upstream: 'http://jdoe:pw@proxy.acme.example:8080' } })).status, 400);
    assert.equal((await r.s.api('PUT', '/v1/settings', { networkProxy: { auth: 'kerberos' } })).status, 400);
    const h = await r.s.api('POST', '/v1/login', { user: 'Domain\\User', ntHash: HASH });
    assert.equal(h.status, 200);
    for (const p of ['/v1/status', '/v1/settings']) assertNoSecret((await r.s.api('GET', p)).body);
    const t = await r.s.api('POST', '/v1/test', {});
    assert.equal(t.status, 200);
    assert.equal(t.body.usedSavedLogin, true);
    assertNoSecret(t.body);
    const out = await r.s.api('POST', '/v1/logout', {});
    assert.equal(out.body.deleted, true);
    assert.equal(out.body.login, null);
    assert.equal(existsSync(join(r.s.dataDir, 'proxy-login.json')), false);
  } finally { await r.close(); }
});

test('bound to its proxy: a new host or port deletes the login, and the saved login never goes to a candidate proxy', async () => {
  const r = await rig();
  const other = await startFakeUpstream({ originPort: r.origin.port });
  try {
    assert.equal((await r.s.api('POST', '/v1/login', LOGIN)).status, 200);
    const t = await r.s.api('POST', '/v1/test', { networkProxy: { upstream: `127.0.0.1:${other.port}` } });
    assert.equal(t.status, 200);
    assert.equal(t.body.usedSavedLogin, false);
    assert.equal(other.stats.type3, 0, 'the saved login never reached the candidate proxy');
    const typed = await r.s.api('POST', '/v1/test', { networkProxy: { upstream: `127.0.0.1:${other.port}` }, login: LOGIN });
    assert.equal(typed.body.ok, true, JSON.stringify(typed.body));
    assert.equal(existsSync(join(r.s.dataDir, 'proxy-login.json')), true, 'a test writes nothing');
    const put = await r.s.api('PUT', '/v1/settings', { networkProxy: { upstream: `127.0.0.1:${other.port}` } });
    assert.equal(put.status, 200, JSON.stringify(put.body));
    assert.equal(put.body.loginDropped, true);
    assert.equal(put.body.status.login, null);
    assert.equal(existsSync(join(r.s.dataDir, 'proxy-login.json')), false);
    assert.equal((await r.s.api('POST', '/v1/login', LOGIN)).status, 200);
    const keep = await r.s.api('PUT', '/v1/settings', { networkProxy: { timeouts: { authMs: 20_000 } } });
    assert.equal(keep.body.loginDropped, false);
    assert.equal(keep.body.status.login.label, 'Domain\\User');
    const file = join(r.s.dataDir, 'proxy-login.json');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), upstream: 'proxy.acme.example:8080' }), { mode: 0o600 });
    const st = await r.s.api('GET', '/v1/status');
    assert.equal(st.body.login, null);
    assert.equal(existsSync(file), false);
  } finally { await other.close(); await r.close(); }
});

