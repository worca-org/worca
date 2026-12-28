import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { readBrokerConfig } from '../src/broker/config.mjs';
import { builtinSlots, mergeSlots } from '../src/broker/slots.mjs';
import { openStore } from '../src/broker/store.mjs';
import { createBrokerService } from '../src/broker/service.mjs';
import { createUiHandler } from '../src/broker/ui-server.mjs';
import { startFakeUpstream, GOOD_KEY } from './helpers/fake-model-upstream.mjs';

const PUBLIC = 'https://keys.example.com';
const ENV = {
  WORCA_BROKER_MODE: 'multi', WORCA_BROKER_SECRET: 's'.repeat(40), WORCA_BROKER_VAULT_KEY: randomBytes(32).toString('base64'),
  WORCA_BROKER_PUBLIC_URL: PUBLIC, WORCA_IDENTITY_HEADER: 'X-Forwarded-Email',
};
const closers = [];
after(async () => { for (const c of closers.reverse()) await c(); });

async function start(trusted) {
  const up = await startFakeUpstream();
  const { config, errors } = readBrokerConfig({ ...ENV, WORCA_IDENTITY_TRUSTED_PROXIES: trusted });
  assert.deepEqual(errors, []);
  const store = openStore();
  const service = createBrokerService({ config, slots: mergeSlots(builtinSlots(), [{ id: 'anthropic', upstream: up.url }]), store });
  const server = http.createServer(createUiHandler({ config, service, store }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  closers.push(async () => { server.close(); await up.close(); store.close(); });
  return { base: `http://127.0.0.1:${server.address().port}`, service };
}

test('the identity header from a peer that is not the trusted proxy is refused, and nothing changes', async () => {
  const { base, service } = await start('10.99.0.7');
  const me = await fetch(`${base}/api/me`, { headers: { 'x-forwarded-email': 'victim@acme.dev' } });
  assert.equal(me.status, 403);
  await me.text();
  const put = await fetch(`${base}/api/slots/anthropic`, {
    method: 'PUT',
    headers: { 'x-forwarded-email': 'victim@acme.dev', origin: PUBLIC, cookie: `__Host-wb_csrf=${'a'.repeat(43)}`, 'x-worca-csrf': 'a'.repeat(43), 'content-type': 'application/json' },
    body: JSON.stringify({ secret: GOOD_KEY }),
  });
  assert.equal(put.status, 403);
  assert.equal(service.slotStatus('victim@acme.dev').find((s) => s.id === 'anthropic').state, 'missing');
  assert.equal((await fetch(`${base}/healthz`)).status, 200, 'the health check needs no identity');
});

