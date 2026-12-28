import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readBrokerConfig } from '../src/broker/config.mjs';
import { builtinSlots, mergeSlots } from '../src/broker/slots.mjs';
import { startBroker } from '../src/broker/main.mjs';
import { OAUTH_BETA } from '../src/broker/wire.mjs';
import { startFakeUpstream, GOOD_KEY } from './helpers/fake-model-upstream.mjs';

const SECRET = 'q'.repeat(48);
const OAT = 'sk-ant-oat01-subscriptiontoken0123456789abcdef';
let up; let broker; let base;

before(async () => {
  up = await startFakeUpstream({ validKeys: [GOOD_KEY, OAT] });
  const { config, errors } = readBrokerConfig({
    WORCA_BROKER_MODE: 'multi', WORCA_BROKER_SECRET: SECRET, WORCA_BROKER_HOST: '127.0.0.1', WORCA_BROKER_PORT: '0', WORCA_BROKER_UI_PORT: '1',
    WORCA_BROKER_VAULT_KEY: randomBytes(32).toString('base64'), WORCA_BROKER_PUBLIC_URL: 'https://keys.example.com', WORCA_IDENTITY_HEADER: 'x-email', WORCA_IDENTITY_TRUSTED_PROXIES: '127.0.0.1',
  });
  assert.deepEqual(errors, []);
  const slots = mergeSlots(builtinSlots(), [{ id: 'anthropic', upstream: up.url }]);
  broker = await startBroker({ config: { ...config, port: 0, uiEnabled: false }, slots, log: () => {} });
  base = `http://127.0.0.1:${broker.ports.private}`;
  assert.equal((await broker.service.saveCredential('ada@acme.dev', 'anthropic', OAT)).ok, true);
});
after(async () => { await broker?.close(); await up?.close(); });

async function internal(method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method, headers: { authorization: `Bearer ${SECRET}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}
let seq = 0;
async function mint(billTo, extra = {}) {
  const r = await internal('POST', '/internal/tokens', { billTo, slots: ['anthropic'], spawnId: `sp-s${++seq}`, kind: 'phase', issuer: 'srv-test', ...extra });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.token;
}
const call = (token, headers = {}, path = '/p/anthropic/v1/messages') => fetch(`${base}${path}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', authorization: `Bearer ${token}`, ...headers },
  body: JSON.stringify({ model: 'claude-sonnet-5', max_tokens: 5, messages: [{ role: 'user', content: 'hi' }] }),
});

test('multi mode: a subscription is refused (403) for a spawn that does not run under its own user', async () => {
  const token = await mint('ada@acme.dev');
  up.requests.length = 0;
  const res = await call(token);
  assert.equal(res.status, 403);
  await res.text();
  assert.equal(up.requests.length, 0, 'nothing reached the provider');
});

test('an isolated spawn uses the subscription: Bearer + merged betas, tokens recorded at $0 on the subscription plan', async () => {
  const token = await mint('ada@acme.dev', { isolated: true, runId: 'run-sub' });
  up.requests.length = 0;
  const res = await call(token, { 'anthropic-beta': 'claude-code-20250219' });
  assert.equal(res.status, 200);
  await res.text();
  const got = up.requests.at(-1);
  assert.equal(got.headers.authorization, `Bearer ${OAT}`);
  assert.equal(got.headers['anthropic-beta'], `claude-code-20250219,${OAUTH_BETA}`);
  assert.ok(!JSON.stringify(got.headers).includes(token));
  await new Promise((r) => setTimeout(r, 50));
  const u = await internal('GET', '/internal/usage?runId=run-sub');
  const row = (u.body.rows || u.body).find((x) => x.run_id === 'run-sub' || x.runId === 'run-sub');
  assert.ok(row, JSON.stringify(u.body));
  assert.equal(Number(row.usd), 0);
  const sum = await internal('GET', '/internal/usage/summary');
  const s = sum.body.rows.find((x) => x.billTo === 'ada@acme.dev' && x.slot === 'anthropic');
  assert.equal(s.plan, 'subscription');
  assert.ok(s.inputTokens > 0);
});

