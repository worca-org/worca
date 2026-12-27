import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readBrokerConfig } from '../src/broker/config.mjs';
import { builtinSlots } from '../src/broker/slots.mjs';
import { openStore } from '../src/broker/store.mjs';
import { createBrokerService } from '../src/broker/service.mjs';

const POSIX = { skip: process.platform === 'win32' ? 'the stub CLI is a POSIX script' : false };
const SECRET = 'q'.repeat(48);
const KEY = 'acme-key-0123456789abcdef';
const VK = Buffer.alloc(32, 9).toString('base64');

async function startGateway() {
  const requests = [];
  const server = http.createServer((req, res) => {
    const parts = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, headers: { ...req.headers } });
      const key = req.headers['x-api-key'] || String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      if (key !== KEY) { res.writeHead(401, { 'content-type': 'application/json' }); res.end('{"error":{"message":"bad key"}}'); return; }
      if (req.method === 'POST' && /\/v1\/messages$/.test(req.url.split('?')[0])) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'm1', type: 'message', role: 'assistant', model: 'acme-1', content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 3, output_tokens: 1 } }));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":{"message":"not found"}}');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, requests, close: () => new Promise((r) => { server.close(r); server.closeAllConnections?.(); }) };
}

test('broker: registered over /internal, kept across a restart, a saved key never follows the slot to a new host', async () => {
  const gw = await startGateway();
  const gw2 = await startGateway();
  const { config, errors } = readBrokerConfig({
    WORCA_BROKER_MODE: 'multi', WORCA_BROKER_SECRET: SECRET, WORCA_BROKER_VAULT_KEY: VK,
    WORCA_BROKER_PUBLIC_URL: 'https://keys.example.com', WORCA_IDENTITY_HEADER: 'x-email', WORCA_IDENTITY_TRUSTED_PROXIES: '127.0.0.1',
  });
  assert.deepEqual(errors, []);
  const store = openStore();
  const service = createBrokerService({ config, slots: builtinSlots(), store });
  const server = http.createServer((req, res) => service.handlePrivate(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const internal = async (method, path, body, secret = SECRET) => {
    const res = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  const slot = (upstream) => ({ id: 'p-acme-acmekey', label: 'Acme key (acme)', plugin: 'acme', protocol: 'anthropic', upstream, auth: 'bearer', paths: [['POST', '/gw/v1/messages'], ['GET', '/gw/v1/models']], verify: { path: '/gw/v1/models' } });
  try {
    assert.equal((await internal('PUT', '/internal/plugin-slots', { slots: [slot(gw.url)] }, 'wrong')).status, 401);
    assert.equal((await internal('PUT', '/internal/plugin-slots', { slots: [{ ...slot(gw.url), id: 'anthropic' }] })).status, 400);
    const put = await internal('PUT', '/internal/plugin-slots', { slots: [slot(gw.url)] });
    assert.deepEqual(put.body.slots, ['p-acme-acmekey']);
    const info = await internal('GET', '/internal/info');
    assert.equal(info.body.slots.find((s) => s.id === 'p-acme-acmekey').plugin, 'acme');

    assert.equal((await service.saveCredential('alice@acme.dev', 'p-acme-acmekey', 'wrong-key-0123456789')).ok, false);
    assert.equal((await service.saveCredential('alice@acme.dev', 'p-acme-acmekey', KEY)).ok, true);
    const st = service.slotStatus('alice@acme.dev').find((s) => s.id === 'p-acme-acmekey');
    assert.equal(st.state, 'set');
    assert.equal(st.host, new URL(gw.url).host);

    const mint = await internal('POST', '/internal/tokens', { billTo: 'alice@acme.dev', slots: ['p-acme-acmekey'], spawnId: 'sp-1', kind: 'phase', issuer: 'srv-t' });
    const call = () => fetch(`${base}/p/p-acme-acmekey/gw/v1/messages`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${mint.body.token}` },
      body: JSON.stringify({ model: 'acme-1', max_tokens: 5, messages: [] }),
    });
    const ok = await call();
    assert.equal(ok.status, 200);
    assert.equal(gw.requests.at(-1).url, '/gw/v1/messages');
    assert.equal(gw.requests.at(-1).headers.authorization, `Bearer ${KEY}`, 'the broker added alice\'s key');

    const again = createBrokerService({ config, slots: builtinSlots(), store });
    assert.ok(again.slotById.has('p-acme-acmekey'));

    await internal('PUT', '/internal/plugin-slots', { slots: [slot(gw2.url)] });
    const moved = await call();
    assert.equal(moved.status, 403);
    await moved.text();
    assert.equal(gw2.requests.length, 0);
    assert.equal(service.slotStatus('alice@acme.dev').find((s) => s.id === 'p-acme-acmekey').state, 'invalid');

    await internal('PUT', '/internal/plugin-slots', { slots: [] });
    assert.ok(!service.slotById.has('p-acme-acmekey'));
  } finally {
    server.close(); server.closeAllConnections?.(); store.close(); await gw.close(); await gw2.close();
  }
});

