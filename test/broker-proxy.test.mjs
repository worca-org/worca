import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { readBrokerConfig } from '../src/broker/config.mjs';
import { builtinSlots, mergeSlots } from '../src/broker/slots.mjs';
import { startBroker } from '../src/broker/main.mjs';
import { startFakeUpstream, GOOD_KEY } from './helpers/fake-model-upstream.mjs';
import { UNPRICED_RATES } from '../src/broker/usage.mjs';

const SECRET = 's'.repeat(48);
let up; let broker; let base;

before(async () => {
  up = await startFakeUpstream({ validKeys: [GOOD_KEY, ''] });
  const { config, errors } = readBrokerConfig({
    WORCA_BROKER_MODE: 'single', WORCA_BROKER_SECRET: SECRET, WORCA_BROKER_HOST: '127.0.0.1',
    WORCA_BROKER_PORT: '0', WORCA_BROKER_UI_PORT: '1', WORCA_BROKER_KEY_ANTHROPIC: GOOD_KEY,
    WORCA_BROKER_KEY_OPENROUTER: GOOD_KEY, WORCA_BROKER_DEFAULT_DAILY_USD: '1',
  });
  assert.deepEqual(errors, []);
  const slots = mergeSlots(builtinSlots(), [{ id: 'anthropic', upstream: up.url }, { id: 'openrouter', upstream: up.url },
    { id: 'lan', label: 'LAN models', protocol: 'anthropic', auth: 'none', credential: 'none', upstream: up.url }]);
  broker = await startBroker({ config: { ...config, port: 0 }, slots, log: () => {} });
  base = `http://127.0.0.1:${broker.ports.private}`;
});
after(async () => { await broker?.close(); await up?.close(); });

async function internal(method, path, body, secret = SECRET) {
  const res = await fetch(`${base}${path}`, {
    method, headers: { authorization: `Bearer ${secret}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}

let spawnSeq = 0;
async function mint(extra = {}) {
  const r = await internal('POST', '/internal/tokens', { billTo: 'local', slots: ['anthropic'], spawnId: `sp-${++spawnSeq}`, kind: 'phase', issuer: 'srv-test', ...extra });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { token: r.body.token, spawnId: `sp-${spawnSeq}` };
}

const mintAs = async (spawnId, extra) => (await internal('POST', '/internal/tokens', { billTo: 'local', slots: ['anthropic'], spawnId, kind: 'phase', issuer: 'srv-test', ...extra })).body;

function messages(token, { stream = false, headers = {}, path = '/p/anthropic/v1/messages?beta=true' } = {}) {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', authorization: `Bearer ${token}`, ...headers },
    body: JSON.stringify({ model: 'claude-sonnet-5', max_tokens: 10, stream, messages: [{ role: 'user', content: 'hi' }] }),
  });
}

test('proxy: the upstream gets the real key and only allowlisted headers; the agent\'s own auth never passes', async () => {
  const { token } = await mint();
  up.requests.length = 0;
  const res = await messages(token, { headers: { 'x-api-key': token, cookie: 'a=b', 'x-forwarded-host': 'evil.example', 'x-stainless-lang': 'js', 'anthropic-beta': 'b1' } });
  assert.equal(res.status, 200);
  const got = up.requests.at(-1);
  assert.equal(got.url, '/v1/messages?beta=true');
  assert.equal(got.headers['x-api-key'], GOOD_KEY);
  assert.equal(got.headers.authorization, undefined);
  assert.equal(got.headers.cookie, undefined);
  assert.equal(got.headers['x-forwarded-host'], undefined);
  assert.equal(got.headers['x-stainless-lang'], 'js');
  assert.equal(got.headers['anthropic-beta'], 'b1');
  assert.equal(got.headers['accept-encoding'], 'identity');
  assert.ok(!JSON.stringify(got.headers).includes(token), 'the spawn token never reaches the provider');
});

test('proxy: paths off the allowlist, unknown slots and slots outside the token are refused', async () => {
  const { token } = await mint();
  const r1 = await messages(token, { path: '/p/anthropic/v1/files' });
  assert.equal(r1.status, 403);
  const r2 = await messages(token, { path: '/p/anthropic/v1/%2e%2e/internal/info' });
  assert.equal(r2.status, 403);
  const r3 = await messages(token, { path: '/p/nope/v1/messages' });
  assert.equal(r3.status, 404);
  const r4 = await fetch(`${base}/p/openrouter/api/v1/models`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(r4.status, 403, 'the token was minted for anthropic only');
});

test('proxy: no token, a made-up token, a revoked or expired token, and a token on /internal are all refused; the end of a run closes its own tokens only, and a token of a short call is short', async () => {
  const none = await fetch(`${base}/p/anthropic/v1/models`);
  assert.equal(none.status, 403);
  const noneBody = await none.json();
  assert.equal(noneBody.error.type, 'authentication_error');
  const fake = await fetch(`${base}/p/anthropic/v1/models`, { headers: { 'x-api-key': `wbt_${'Q'.repeat(43)}` } });
  assert.equal(fake.status, 403);
  const { token, spawnId } = await mint();
  assert.equal((await fetch(`${base}/p/anthropic/v1/models`, { headers: { 'x-api-key': token } })).status, 200);
  assert.equal((await internal('DELETE', `/internal/tokens/${spawnId}`)).status, 200);
  const after = await fetch(`${base}/p/anthropic/v1/models`, { headers: { 'x-api-key': token } });
  assert.equal(after.status, 403);
  await after.text();
  const short = await mint({ ttlSec: 0.05 });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal((await fetch(`${base}/p/anthropic/v1/models`, { headers: { 'x-api-key': short.token } })).status, 403, 'past its time');
  const asInternal = await fetch(`${base}/internal/info`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(asInternal.status, 401);

  const spawns = [['srv-a', 'run-1'], ['srv-a', 'run-1'], ['srv-a', 'run-2'], ['srv-b', 'run-1']];
  const tokens = await Promise.all(spawns.map(([issuer, runId], i) => mintAs(`end-${i}`, { issuer, runId })));
  const open = async () => Promise.all(tokens.map(async (t) => (await fetch(`${base}/p/anthropic/v1/models`, { headers: { 'x-api-key': t.token } })).status === 200));
  assert.deepEqual(await open(), [true, true, true, true]);
  assert.equal((await internal('POST', '/internal/tokens/revoke', { issuer: 'srv-a', runId: 'run-1' })).body.revoked, 2);
  assert.deepEqual(await open(), [false, false, true, true]);
  assert.equal((await internal('POST', '/internal/tokens/revoke', {})).status, 400);
  assert.deepEqual(await open(), [false, false, true, true]);

  const HOUR = 3600;
  for (const [kind, ttlSec, lives] of [['aux', 24 * HOUR, HOUR / 6], ['test', 24 * HOUR, HOUR / 6], ['ask', 24 * HOUR, 2 * HOUR], ['phase', 48 * HOUR, 24 * HOUR], ['phase', 60, 60], ['aux', undefined, HOUR / 6]]) {
    const { expiresAt } = await mintAs(`ttl-${kind}-${ttlSec}`, { kind, ttlSec });
    const got = (Date.parse(expiresAt) - Date.now()) / 1000;
    assert.ok(Math.abs(got - lives) < 30, `${kind}, asked ${ttlSec}: ${got} s`);
  }
});

test('proxy: the Host header cannot change the destination; absolute-form and CONNECT are refused', async () => {
  const { token } = await mint();
  up.requests.length = 0;
  const status = await new Promise((resolveP, rejectP) => {
    const req = http.request({ host: '127.0.0.1', port: broker.ports.private, path: '/p/anthropic/v1/models', headers: { host: 'evil.example', 'x-api-key': token } }, (r) => { r.resume(); resolveP(r.statusCode); });
    req.on('error', rejectP); req.end();
  });
  assert.equal(status, 200);
  assert.equal(up.requests.length, 1, 'it went to the pinned upstream');
  const abs = await new Promise((resolveP) => {
    const s = net.connect(broker.ports.private, '127.0.0.1', () => s.write(`GET http://evil.example/p/anthropic/v1/models HTTP/1.1\r\nHost: evil.example\r\nx-api-key: ${token}\r\n\r\n`));
    let buf = ''; s.on('data', (d) => { buf += d; if (buf.includes('\r\n\r\n')) { s.destroy(); resolveP(buf); } });
  });
  assert.match(abs, /^HTTP\/1\.1 400/);
  const conn = await new Promise((resolveP) => {
    const s = net.connect(broker.ports.private, '127.0.0.1', () => s.write('CONNECT evil.example:443 HTTP/1.1\r\nHost: evil.example:443\r\n\r\n'));
    let buf = ''; s.on('data', (d) => { buf += d; }); s.on('close', () => resolveP(buf)); s.on('end', () => resolveP(buf));
  });
  assert.match(conn, /^HTTP\/1\.1 405/);
});

test('proxy: a spent per-token budget stops spending with a quota error', async () => {
  const { token } = await mint({ budgetUsd: 0.000001 });
  assert.equal((await messages(token)).status, 200);
  const res = await messages(token);
  assert.equal(res.status, 403);
  assert.match((await res.json()).error.message, /quota reached/);
});

const usageOf = async (spawnId) => { await new Promise((r) => setTimeout(r, 20)); return (await internal('GET', `/internal/usage?spawnId=${spawnId}`)).body.rows; };

test('proxy: a model with no list price is booked at the fallback rate, not $0', async () => {
  const { token, spawnId } = await mint();
  up.set({ model: 'claude-opus-4-5' });
  try { assert.equal((await messages(token)).status, 200); } finally { up.set({ model: null }); }
  const [row] = await usageOf(spawnId);
  assert.equal(row.model, 'claude-opus-4-5');
  assert.equal(row.usd.toFixed(8), ((10 * UNPRICED_RATES.input + 5 * UNPRICED_RATES.output) / 1e6).toFixed(8));
});

