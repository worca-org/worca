import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { createProxy } from '../src/core/egress-proxy.mjs';
import { resolveUpstream, createUpstreamConnector } from '../src/core/upstream-proxy.mjs';
import { sandboxConnector } from '../src/core/exec-env/backends/docker-egress.mjs';
import { startFakeUpstream } from './helpers/fake-upstream-proxy.mjs';

const OPEN = { mode: 'open', allow: [], deny: [] };
const CLIENT_AUTHZ = 'Basic Y2xpZW50OnNlY3JldA==';
const BASIC_TOKEN = Buffer.from('Domain\\User:Password').toString('base64');
const SECRETS = ['Password', 'a4f49c406510bdcab6824ee7c30fd852', BASIC_TOKEN];

function assertNoSecrets(texts) {
  const joined = texts.join('\n');
  for (const s of SECRETS) assert.ok(!joined.includes(s), `a secret leaked: ${joined}`);
}

function echoOrigin() {
  return new Promise((resolve) => {
    const s = net.createServer((c) => { c.on('error', () => {}); c.on('data', (d) => c.write(`echo:${d}`)); });
    s.listen(0, '127.0.0.1', () => resolve({ server: s, port: s.address().port }));
  });
}

function recordingServer() {
  return new Promise((resolve) => {
    const seen = [];
    const s = http.createServer((req, res) => {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', (d) => { body += d; });
      req.on('end', () => { seen.push({ method: req.method, url: req.url, headers: req.headers, body }); res.end('recorded'); });
    });
    s.listen(0, '127.0.0.1', () => resolve({ port: s.address().port, seen, close: () => { s.closeAllConnections(); s.close(); } }));
  });
}

async function chain(fake, { creds = 'Domain%5CUser:Password@', settings = {}, policy = OPEN, upstreamUrl, hooks = {} } = {}) {
  const logs = [];
  const upstream = resolveUpstream({ env: { HTTPS_PROXY: upstreamUrl || fake.url(creds) }, settings });
  const connector = createUpstreamConnector(upstream, { log: (l) => logs.push(l), ...hooks });
  const proxy = createProxy({ policy, connector, log: (l) => logs.push(l) });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
  return { connector, proxy, logs, port: proxy.address().port, close: () => { proxy.close(); connector.close(); } };
}

function connectVia(port, target, { send = 'ping', timeoutMs = 3000 } = {}) {
  return new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1', () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\nProxy-Authorization: ${CLIENT_AUTHZ}\r\n\r\n`));
    let out = '';
    let sent = false;
    s.on('data', (d) => {
      out += d;
      if (!/^HTTP\/1\.1 200/.test(out)) return;
      if (!sent && out.includes('\r\n\r\n')) { sent = true; s.write(send); }
      if (out.includes(`echo:${send}`)) { s.destroy(); resolve(out); }
    });
    s.on('close', () => resolve(out));
    // Why: A refused socket can end in ECONNRESET (Windows) or EPIPE (Linux): rejecting here makes tests flake.
    s.on('error', () => resolve(out));
    setTimeout(() => { s.destroy(); resolve(out); }, timeoutMs).unref();
  });
}

function httpVia(port, url, { method = 'GET', body = '', headers = {}, agent = false } = {}) {
  return new Promise((resolve, reject) => {
    const length = headers['transfer-encoding'] ? {} : { 'content-length': Buffer.byteLength(body) };
    const req = http.request({ host: '127.0.0.1', port, method, path: url, agent,
      headers: { host: new URL(url).host, 'proxy-authorization': CLIENT_AUTHZ, ...length, ...headers } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { text += d; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: text, reused: req.reusedSocket }));
    });
    req.on('error', reject);
    req.setTimeout(3000, () => req.destroy(new Error('httpVia timed out')));
    req.end(body);
  });
}

const PLAIN_ROUTES = {
  'no connector': async (server) => ({ url: `http://127.0.0.1:${server.port}/one`, proxy: createProxy({ policy: OPEN }), close: () => {} }),
  'direct behind a connector': async (server) => {
    const c = createUpstreamConnector(resolveUpstream({ env: { HTTPS_PROXY: 'http://127.0.0.1:9' }, settings: {} }), { log: () => {} });
    return { url: `http://127.0.0.1:${server.port}/one`, proxy: createProxy({ policy: OPEN, connector: c }), close: () => c.close() };
  },
  'through a corporate proxy': async (server) => {
    const c = createUpstreamConnector(resolveUpstream({ env: { HTTPS_PROXY: `http://127.0.0.1:${server.port}` }, settings: {} }), { log: () => {} });
    return { url: 'http://origin.example/one', proxy: createProxy({ policy: OPEN, connector: c }), close: () => c.close() };
  },
  'from a Docker sandbox': async (server) => {
    const c = sandboxConnector({ mode: 'open', env: { HTTPS_PROXY: `http://127.0.0.1:${server.port}` }, lookup: async () => [{ address: '93.184.216.34', family: 4 }] });
    return { url: 'http://origin.example/one', proxy: createProxy({ policy: OPEN, connector: c }), close: () => c.close() };
  },
};
async function onRoute(route, fn, { server: starting = recordingServer() } = {}) {
  const server = await starting;
  const r = await (PLAIN_ROUTES[route] || route)(server);
  await new Promise((done) => r.proxy.listen(0, '127.0.0.1', done));
  try { await fn({ port: r.proxy.address().port, url: r.url, seen: server.seen, open: server.open }); } finally { r.proxy.closeAllConnections(); r.proxy.close(); r.close(); server.close(); }
}

const HIDDEN = 'GET http://not-allowed.example/two HTTP/1.1\r\nHost: not-allowed.example\r\n\r\n';
test('plain HTTP, every route: a request hidden in a body stays a body, whatever Connection names', async () => {
  for (const route of Object.keys(PLAIN_ROUTES)) await onRoute(route, async ({ port, url, seen }) => {
    await httpVia(port, url, { body: HIDDEN, headers: { connection: 'content-length, host' } });
    await httpVia(port, url, { body: HIDDEN, headers: { connection: 'Transfer-Encoding', 'transfer-encoding': 'chunked' } });
    const one = route.startsWith('no') || route.startsWith('direct') ? '/one' : url;
    assert.deepEqual(seen.map((q) => [q.method, q.url, q.headers.host, q.body]), Array(2).fill(['GET', one, new URL(url).host, HIDDEN]));
  });
});

test('breaker: one rejected Type 3, then fast 407s and no more credentials upstream', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'ntlm', originPort: o.port, password: 'Different' });
  const c = await chain(fake);
  const seen = [];
  try {
    const first = await connectVia(c.port, 'api.anthropic.com:443');
    seen.push(first);
    assert.match(first, /^HTTP\/1\.1 407/);
    assert.equal(fake.stats.type3, 1);
    const sent = fake.stats.authHeaders.length;

    const t0 = performance.now();
    const gated = await Promise.allSettled(Array.from({ length: 10 }, () => c.connector.tunnel({ host: 'github.com', port: 443 })));
    const gateMs = performance.now() - t0;
    assert.ok(gateMs < 100, `ten gate refusals took ${gateMs} ms`);
    for (const g of gated) assert.ok(g.status === 'rejected' && g.reason.status === 407 && g.reason.needsLogin);

    const t1 = performance.now();
    const rest = await Promise.all(Array.from({ length: 10 }, () => connectVia(c.port, 'github.com:443')));
    assert.ok(performance.now() - t1 < 1000, `ten socket refusals took ${performance.now() - t1} ms`);
    seen.push(...rest);
    for (const r of rest) { assert.match(r, /^HTTP\/1\.1 407/); }
    assert.equal(fake.stats.authHeaders.length, sent, 'no credential header after the trip');
    assert.equal(fake.stats.sockets, 1);
    assert.equal(c.connector.status().state, 'tripped');
  } finally { assertNoSecrets([...c.logs, ...seen]); c.close(); await fake.close(); o.server.close(); }
});

test('unverified: five concurrent CONNECTs with a wrong password cost exactly one Type 3', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'ntlm', originPort: o.port, password: 'Different' });
  const c = await chain(fake);
  const seen = [];
  try {
    const all = await Promise.all(Array.from({ length: 5 }, () => connectVia(c.port, 'github.com:443')));
    seen.push(...all);
    for (const r of all) assert.match(r, /^HTTP\/1\.1 407/);
    assert.equal(fake.stats.type3, 1);
    assert.ok(fake.stats.type1 <= 1, `type1 = ${fake.stats.type1}`);
    assert.equal(fake.stats.sockets, 1, 'no waiter opened a second upstream socket');
  } finally { assertNoSecrets([...c.logs, ...seen]); c.close(); await fake.close(); o.server.close(); }
});

test('auto never falls back to Basic: a Basic-only upstream gets 0 Basic headers and the client a 502', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'basic', originPort: o.port });
  const c = await chain(fake);
  const seen = [];
  try {
    const out = await connectVia(c.port, 'github.com:443');
    seen.push(out);
    assert.match(out, /^HTTP\/1\.1 502/);
    assert.equal(fake.stats.basic, 0);
    assert.ok(fake.stats.authHeaders.every((h) => h.startsWith('NTLM ')), 'only the NTLM Type 1 was sent');
    assert.equal(c.connector.status().state, 'unverified');
  } finally { assertNoSecrets([...c.logs, ...seen]); c.close(); await fake.close(); o.server.close(); }
});

