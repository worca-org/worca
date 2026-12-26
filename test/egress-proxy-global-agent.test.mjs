import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { createProxy } from '../src/core/egress-proxy.mjs';
import { useEnvProxy } from '../src/core/env-proxy.mjs';
import { waitFor } from './helpers/wait.mjs';

const listen = (server, host) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, host, () => { server.off('error', reject); resolve(server.address().port); });
});
const closeAll = async (...servers) => {
  for (const s of servers) { s.closeAllConnections?.(); await new Promise((r) => s.close(() => r())); }
};

async function fakeBroker(host) {
  const seen = [];
  const server = http.createServer((req, res) => { seen.push(req.url); res.end(`broker:${req.url}`); });
  const port = await listen(server, host);
  return { server, port, seen };
}

async function policyProxy(allow) {
  const requests = [];
  const server = createProxy({ policy: { mode: 'allow', allow, deny: ['.invalid'] }, limits: { connectTimeoutMs: 5000 } });
  server.on('request', (req) => requests.push(req.url));
  const port = await listen(server, '127.0.0.1');
  return { server, port, url: `http://127.0.0.1:${port}`, requests };
}

function viaProxy(proxyPort, target) {
  const u = new URL(target);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: proxyPort, path: u.href, headers: { host: u.host }, agent: new http.Agent() },
      (res) => { let body = ''; res.setEncoding('utf8'); res.on('data', (d) => { body += d; }); res.on('end', () => resolve({ status: res.statusCode, body })); });
    req.on('error', reject);
    req.setTimeout(10_000, () => req.destroy(new Error('client timeout')));
    req.end();
  });
}

class BackIntoTheProxy extends http.Agent {
  constructor(port) { super({ keepAlive: false }); this.port = port; this.hits = 0; }
  createConnection(opts, cb) { this.hits += 1; return net.connect({ host: '127.0.0.1', port: this.port }, cb); }
}

test('a plain-HTTP relay never uses http.globalAgent, even when it points back at the proxy', async () => {
  const broker = await fakeBroker('127.0.0.1');
  const proxy = await policyProxy(['127.0.0.1']);
  const before = http.globalAgent;
  const trap = new BackIntoTheProxy(proxy.port);
  http.globalAgent = trap;
  try {
    const r = await viaProxy(proxy.port, `http://127.0.0.1:${broker.port}/p/anthropic/v1/messages`);
    assert.equal(r.status, 200, r.body);
    assert.equal(r.body, 'broker:/p/anthropic/v1/messages');
    assert.equal(trap.hits, 0, 'the relay went through the global agent');
    assert.equal(proxy.requests.length, 1, `the proxy saw its own relay: ${proxy.requests.join(', ')}`);
  } finally {
    http.globalAgent = before;
    trap.destroy();
    await closeAll(proxy.server, broker.server);
  }
});

test('the policy still refuses a host that is not allowed, with the global agent swapped', async () => {
  const broker = await fakeBroker('127.0.0.1');
  const proxy = await policyProxy(['allowed.example.com']);
  const before = http.globalAgent;
  const trap = new BackIntoTheProxy(proxy.port);
  http.globalAgent = trap;
  try {
    const r = await viaProxy(proxy.port, `http://127.0.0.1:${broker.port}/p/anthropic`);
    assert.equal(r.status, 403);
    assert.match(r.body, /outbound network policy/);
    assert.deepEqual(broker.seen, []);
    assert.equal(trap.hits, 0);
  } finally {
    http.globalAgent = before;
    trap.destroy();
    await closeAll(proxy.server, broker.server);
  }
});

test('an upload the upstream refuses early holds no later request of that connection', async () => {
  const broker = http.createServer((req, res) => {
    if (req.method !== 'POST') { res.end('next'); return; }
    res.writeHead(503, { connection: 'close' }).end('busy');
  });
  const port = await listen(broker, '127.0.0.1');
  const proxy = await policyProxy(['127.0.0.1']);
  const client = net.connect(proxy.port, '127.0.0.1');
  let got = '';
  client.setEncoding('utf8');
  client.on('data', (d) => { got += d; });
  client.on('error', () => {});
  const head = (method, length) => `${method} http://127.0.0.1:${port}/x HTTP/1.1\r\nhost: 127.0.0.1:${port}\r\ncontent-length: ${length}\r\n\r\n`;
  const half = 'x'.repeat(500_000);
  try {
    client.write(head('POST', 2 * half.length) + half);
    await waitFor(() => /busy|HTTP\/1\.1 502/.test(got));
    client.write(half + head('GET', 0));
    await waitFor(() => got.includes('next'), { timeout: 3_000 });
    assert.match(got.match(/HTTP\/1\.1 \d+/g).join(), /^HTTP\/1\.1 50[32],HTTP\/1\.1 200$/);
  } finally {
    client.destroy();
    await closeAll(proxy.server, broker);
  }
});

test('an IPv6-only upstream is relayed', async (t) => {
  let broker;
  try { broker = await fakeBroker('::1'); } catch { t.skip('no IPv6 loopback here'); return; }
  const proxy = await policyProxy(['::1']);
  try {
    const r = await viaProxy(proxy.port, `http://[::1]:${broker.port}/p/anthropic`);
    assert.equal(r.status, 200, r.body);
    assert.equal(r.body, 'broker:/p/anthropic');
  } finally {
    await closeAll(proxy.server, broker.server);
  }
});

test('with useEnvProxy() installed from the proxy env, the relay reaches the upstream once', async (t) => {
  if (typeof http.setGlobalProxyFromEnv !== 'function') { t.skip('this Node has no http.setGlobalProxyFromEnv'); return; }
  let broker;
  try { broker = await fakeBroker('127.0.0.2'); } catch { t.skip('127.0.0.2 is not usable here'); return; }
  const proxy = await policyProxy(['127.0.0.2']);
  const env = { HTTP_PROXY: proxy.url, HTTPS_PROXY: proxy.url, http_proxy: proxy.url, https_proxy: proxy.url, NO_PROXY: '127.0.0.1,localhost,::1' };
  const installed = useEnvProxy({ env });
  try {
    assert.equal(installed.status, 'on');
    const r = await viaProxy(proxy.port, `http://127.0.0.2:${broker.port}/p/anthropic/v1/messages`);
    assert.equal(r.status, 200, r.body);
    assert.deepEqual(broker.seen, ['/p/anthropic/v1/messages']);
    assert.equal(proxy.requests.length, 1, `the relay looped through the proxy ${proxy.requests.length} times`);
  } finally {
    installed.restore();
    await closeAll(proxy.server, broker.server);
  }
});
