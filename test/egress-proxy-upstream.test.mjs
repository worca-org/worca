import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { createProxy, KEEP_OPEN, sendBody } from '../src/core/egress-proxy.mjs';
import { resolveUpstream, createUpstreamConnector, ProxyCredentials } from '../src/core/upstream-proxy.mjs';
import { sandboxConnector } from '../src/core/exec-env/backends/docker-egress.mjs';
import { startFakeUpstream } from './helpers/fake-upstream-proxy.mjs';
import { sleep, waitFor } from './helpers/wait.mjs';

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

function headerOrigin() {
  return new Promise((resolve) => {
    const seen = [];
    const s = http.createServer((req, res) => { seen.push(req.headers); res.end('origin ok'); });
    s.listen(0, '127.0.0.1', () => resolve({ server: s, port: s.address().port, seen }));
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

const untilTrue = (cond, ms = 3000) => waitFor(cond, { timeout: ms });

async function closedPort() {
  const s = net.createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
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

test('close() of the fake proxy also ends its side of an open tunnel to the origin', async () => {
  const origin = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'none', originPort: origin.port });
  const open = () => new Promise((resolve) => origin.server.getConnections((err, n) => resolve(n)));
  const client = net.connect(fake.port, '127.0.0.1', () => client.write(`CONNECT 127.0.0.1:${origin.port} HTTP/1.1\r\n\r\n`));
  client.on('error', () => {});
  try {
    await new Promise((resolve) => client.once('data', resolve));
    assert.equal(await open(), 1);
    await fake.close();
    await untilTrue(async () => await open() === 0);
  } finally { client.destroy(); origin.server.close(); }
});

test('NTLM CONNECT: Type 1 and Type 3 on ONE upstream socket, then bytes tunnel both ways', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'ntlm', originPort: o.port });
  const c = await chain(fake);
  const seen = [];
  try {
    const out = await connectVia(c.port, 'github.com:443');
    seen.push(out);
    assert.match(out, /^HTTP\/1\.1 200 Connection Established/);
    assert.match(out, /echo:ping/);
    assert.equal(fake.stats.sockets, 1);
    assert.equal(fake.stats.type1, 1);
    assert.equal(fake.stats.type3, 1);
    assert.deepEqual(fake.stats.heads.map((h) => [h.socket, h.line]),
      [[1, 'CONNECT github.com:443 HTTP/1.1'], [1, 'CONNECT github.com:443 HTTP/1.1']]);
    assert.ok(!fake.stats.authHeaders.includes(CLIENT_AUTHZ), 'the client\'s own Proxy-Authorization is never forwarded');
    assert.equal(c.connector.status().state, 'verified');
  } finally { assertNoSecrets([...c.logs, ...seen]); c.close(); await fake.close(); o.server.close(); }
});

for (const headNoBody407 of [true, false]) {
  test(`Plain HTTP over NTLM: HEAD probe, HEAD with the Type 3, then GET on ONE socket, response delivered (407 to HEAD ${headNoBody407 ? 'without' : 'with'} a body)`, async () => {
    const o = await echoOrigin();
    const fake = await startFakeUpstream({ scheme: 'ntlm', originPort: o.port, headNoBody407 });
    const c = await chain(fake);
    const seen = [];
    try {
      const r = await httpVia(c.port, 'http://example.test/x');
      seen.push(r.body);
      assert.equal(r.status, 200, 'the paused upstream socket is resumed, so the response arrives');
      assert.equal(r.body, 'upstream relayed GET http://example.test/x');
      assert.deepEqual(fake.stats.heads.map((h) => [h.socket, h.line.split(' ')[0]]), [[1, 'HEAD'], [1, 'HEAD'], [1, 'GET']]);
      assert.equal(fake.stats.type3, 1);
      assert.ok(!fake.stats.authHeaders.includes(CLIENT_AUTHZ), 'plain HTTP drops the client Proxy-Authorization too');
    } finally { assertNoSecrets([...c.logs, ...seen]); c.close(); await fake.close(); o.server.close(); }
  });
}

test('Basic CONNECT (auth basic): the exact Basic header goes out, never the client\'s', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'basic', originPort: o.port });
  const c = await chain(fake, { settings: { auth: 'basic' } });
  const seen = [];
  try {
    const out = await connectVia(c.port, 'github.com:443');
    seen.push(out);
    assert.match(out, /^HTTP\/1\.1 200 Connection Established/);
    assert.match(out, /echo:ping/);
    assert.equal(fake.stats.authHeaders[0], `Basic ${BASIC_TOKEN}`);
    assert.ok(!fake.stats.authHeaders.includes(CLIENT_AUTHZ));
    assert.equal(c.connector.status().state, 'verified');
  } finally { assertNoSecrets([...c.logs, ...seen]); c.close(); await fake.close(); o.server.close(); }
});

test('auth none: no Proxy-Authorization reaches the upstream and the tunnel works', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'none', originPort: o.port });
  const c = await chain(fake, { creds: '' });
  const seen = [];
  try {
    const out = await connectVia(c.port, 'github.com:443');
    seen.push(out);
    assert.match(out, /echo:ping/);
    assert.deepEqual(fake.stats.authHeaders, []);
    assert.equal(c.connector.status().state, 'none');
  } finally { assertNoSecrets([...c.logs, ...seen]); c.close(); await fake.close(); o.server.close(); }
});

test('auth none against an upstream that asks for a login: 407 needs-login', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'ntlm', originPort: o.port });
  const c = await chain(fake, { creds: '' });
  const seen = [];
  try {
    const out = await connectVia(c.port, 'github.com:443');
    seen.push(out);
    assert.match(out, /^HTTP\/1\.1 407/);
    assert.match(out, /x-worca-proxy: needs-login/i);
    assert.equal(c.connector.status().state, 'none');
  } finally { assertNoSecrets([...c.logs, ...seen]); c.close(); await fake.close(); o.server.close(); }
});

test('loopback and noProxy hosts go direct and never reach the upstream', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'ntlm', originPort: o.port });
  const c = await chain(fake, { settings: { noProxy: '.corp.example' } });
  const seen = [];
  try {
    assert.equal(c.connector.route('localhost'), 'direct');
    assert.equal(c.connector.route('a.corp.example'), 'direct');
    assert.equal(c.connector.route('github.com'), 'upstream');
    const out = await connectVia(c.port, `127.0.0.1:${o.port}`);
    seen.push(out);
    assert.match(out, /echo:ping/);
    assert.equal(fake.stats.heads.length, 0);
  } finally { assertNoSecrets([...c.logs, ...seen]); c.close(); await fake.close(); o.server.close(); }
});

test('the direct route behind a connector drops Proxy-Authorization and Proxy-Connection', async () => {
  const origin = await headerOrigin();
  const fake = await startFakeUpstream({ scheme: 'ntlm', originPort: origin.port });
  const c = await chain(fake);
  const seen = [];
  try {
    const r = await httpVia(c.port, `http://127.0.0.1:${origin.port}/h`, { headers: { 'proxy-connection': 'keep-alive' } });
    seen.push(r.body);
    assert.equal(r.status, 200);
    assert.equal(origin.seen.length, 1);
    assert.equal(origin.seen[0]['proxy-authorization'], undefined);
    assert.equal(origin.seen[0]['proxy-connection'], undefined);
    assert.equal(fake.stats.heads.length, 0);
  } finally { assertNoSecrets([...c.logs, ...seen]); c.close(); await fake.close(); origin.server.close(); }
});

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
for (const route of Object.keys(PLAIN_ROUTES)) {
  test(`plain HTTP, ${route}: the headers of one hop, and those Connection names, stay behind; the others arrive`, () => onRoute(route, async ({ port, url, seen }) => {
    const r = await httpVia(port, url, { method: 'POST', body: 'x=1', headers: { 'transfer-encoding': 'chunked', connection: 'close, X-Foo', 'x-foo': '1', 'keep-alive': 'timeout=5',
      te: 'trailers', trailer: 'x-sum', upgrade: 'h2c', 'proxy-connection': 'keep-alive', 'x-bar': '2', accept: 'text/plain' } });
    assert.equal(r.status, 200);
    assert.equal(seen.length, 1);
    const { headers, body } = seen[0];
    for (const h of ['x-foo', 'keep-alive', 'te', 'trailer', 'upgrade', 'proxy-connection', 'proxy-authorization']) assert.equal(headers[h], undefined, `${h} stays behind`);
    assert.doesNotMatch(headers.connection || '', /foo/i);
    assert.deepEqual([headers['x-bar'], headers.accept, headers['transfer-encoding'], headers.host, body], ['2', 'text/plain', 'chunked', new URL(url).host, 'x=1']);
  }));

  test(`plain HTTP, ${route}: a request hidden in a body stays a body, whatever Connection names`, () => onRoute(route, async ({ port, url, seen }) => {
    await httpVia(port, url, { body: HIDDEN, headers: { connection: 'content-length, host' } });
    await httpVia(port, url, { body: HIDDEN, headers: { connection: 'Transfer-Encoding', 'transfer-encoding': 'chunked' } });
    const one = route.startsWith('no') || route.startsWith('direct') ? '/one' : url;
    assert.deepEqual(seen.map((q) => [q.method, q.url, q.headers.host, q.body]), Array(2).fill(['GET', one, new URL(url).host, HIDDEN]));
  }));
}

for (const route of Object.keys(PLAIN_ROUTES)) {
  test(`plain HTTP, ${route}: the client's own connection stays open or closes as the client asked`, () => onRoute(route, async ({ port, url, seen }) => {
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    try {
      assert.equal((await httpVia(port, url, { agent })).reused, false);
      assert.equal((await httpVia(port, url, { agent })).reused, true, 'kept open for the next request');
    } finally { agent.destroy(); }
    const text = await new Promise((resolve, reject) => {
      let out = '';
      const s = net.connect(port, '127.0.0.1', () => s.write(`GET ${url} HTTP/1.1\r\nHost: ${new URL(url).host}\r\nConnection: close\r\n\r\n`));
      const late = setTimeout(() => { s.destroy(); reject(new Error(`still open after the answer: ${out}`)); }, 1000);
      s.on('data', (d) => { out += d; });
      s.on('error', reject);
      s.on('end', () => { clearTimeout(late); resolve(out); });
    });
    assert.match(text, /^HTTP\/1\.1 200[^]*recorded$/, 'the whole answer, then the end of the connection');
    assert.equal(seen.length, 3);
  }));
}

const UPLOAD = 1_000_000;
const EARLY = {
  accepts: (res) => res.writeHead(202).end('later'),
  refuses: (res) => res.writeHead(503, { connection: 'close' }).end('busy'),
};
function earlyServer(answer) {
  return new Promise((resolve) => {
    const seen = [];
    const s = http.createServer((req, res) => {
      if (req.method !== 'POST') { res.end('next'); return; }
      const got = { bytes: 0, whole: false };
      seen.push(got);
      req.on('data', (d) => { got.bytes += d.length; });
      req.on('end', () => { got.whole = true; });
      req.on('error', () => {});
      answer(res);
    });
    s.keepAliveTimeout = 0;
    const open = () => new Promise((done, fail) => { s.getConnections((e, n) => (e ? fail(e) : done(n))); });
    s.listen(0, '127.0.0.1', () => resolve({ port: s.address().port, seen, open, close: () => { s.closeAllConnections(); s.close(); } }));
  });
}
const PER_REQUEST = 'through a corporate proxy with a login per request';
const UPLOAD_ROUTES = {
  ...PLAIN_ROUTES,
  [PER_REQUEST]: async (server) => {
    const c = createUpstreamConnector(resolveUpstream({ env: { HTTPS_PROXY: `http://u:p@127.0.0.1:${server.port}` }, settings: { auth: 'basic' } }), { log: () => {} });
    return { url: 'http://origin.example/one', proxy: createProxy({ policy: OPEN, connector: c }), close: () => c.close() };
  },
};
const HALF = 'x'.repeat(UPLOAD / 2);
const headFor = (url, method, length, extra = '') => `${method} ${url} HTTP/1.1\r\nhost: ${new URL(url).host}\r\ncontent-length: ${length}\r\n${extra}\r\n`;
function rawClient(port) {
  const socket = net.connect(port, '127.0.0.1');
  const client = { got: '', send: (text) => socket.write(text), leave: () => socket.destroy() };
  socket.setEncoding('utf8');
  socket.on('data', (d) => { client.got += d; });
  socket.on('error', () => {});
  return client;
}
for (const [name, route] of Object.entries(UPLOAD_ROUTES)) {
  for (const [what, expect] of [['', ''], [', sent the way curl sends a large one,', 'expect: 100-continue\r\n']]) {
    test(`plain HTTP, ${name}: a server that accepts an upload${what} before it was read gets every byte of it`, () => onRoute(route, async ({ port, url, seen }) => {
      const client = rawClient(port);
      try {
        client.send(headFor(url, 'POST', UPLOAD, expect) + HALF);
        await untilTrue(() => client.got.includes('later'));
        await sleep(50);
        client.send(HALF + headFor(url, 'GET', 0));
        await untilTrue(() => client.got.includes('next'));
        assert.deepEqual(client.got.match(/HTTP\/1\.1 \d+/g), [...(expect ? ['HTTP/1.1 100'] : []), 'HTTP/1.1 202', 'HTTP/1.1 200']);
        await untilTrue(() => seen[0].whole);
        assert.equal(seen[0].bytes, UPLOAD);
      } finally { client.leave(); }
    }, { server: earlyServer(EARLY.accepts) }));
  }

  test(`plain HTTP, ${name}: a server that refuses an upload before it was read holds no later request of that connection`, () => onRoute(route, async ({ port, url }) => {
    assert.equal((await httpVia(port, url)).status, 200);
    const client = rawClient(port);
    try {
      client.send(headFor(url, 'POST', UPLOAD) + HALF);
      await untilTrue(() => /busy|HTTP\/1\.1 502/.test(client.got));
      await sleep(50);
      client.send(HALF + headFor(url, 'GET', 0));
      await untilTrue(() => client.got.includes('next'));
      assert.match(client.got.match(/HTTP\/1\.1 \d+/g).join(), /^HTTP\/1\.1 50[32],HTTP\/1\.1 200$/);
    } finally { client.leave(); }
  }, { server: earlyServer(EARLY.refuses) }));

  test(`plain HTTP, ${name}: a client that leaves an answered upload half sent leaves no connection to the server behind`, () => onRoute(route, async ({ port, url, open }) => {
    const client = rawClient(port);
    client.send(headFor(url, 'POST', UPLOAD) + HALF);
    await untilTrue(() => client.got.includes('later'));
    await sleep(50);
    assert.equal(await open(), 1);
    client.leave();
    await untilTrue(async () => (await open()) === 0);
  }, { server: earlyServer(EARLY.accepts) }));
}

async function answeredUpload(rest, fn) {
  const server = await earlyServer(EARLY.accepts);
  let up = null;
  let req = null;
  const front = http.createServer((r, res) => {
    req = r;
    up = http.request({ port: server.port, method: 'POST', headers: { ...KEEP_OPEN, 'content-length': UPLOAD }, timeout: 200 }, (answer) => answer.pipe(res));
    up.on('error', () => {});
    sendBody(req, up);
  });
  await new Promise((r) => front.listen(0, '127.0.0.1', r));
  const client = rawClient(front.address().port);
  try {
    client.send(headFor('http://origin.example/one', 'POST', UPLOAD) + 'x'.repeat(UPLOAD - rest));
    await untilTrue(() => client.got.includes('later') && server.seen[0].bytes === UPLOAD - rest);
    assert.equal(up.destroyed, false, 'the rest of the upload may still come');
    up.socket.cork();
    client.send('x'.repeat(rest));
    await fn({ client, server, up, req });
  } finally { client.leave(); front.close(); server.close(); }
}
test('sendBody: an answered upload the server stops taking ends with the idle limit of its request', () => answeredUpload(UPLOAD / 2, ({ up }) => untilTrue(() => up.destroyed)));
test('sendBody: a client that sent all of an answered upload may leave, the server still gets the rest', () => answeredUpload(1000, async ({ client, server, up, req }) => {
  let end = null;
  up.end = () => { end = () => http.ClientRequest.prototype.end.call(up); };
  await untilTrue(() => end && req.complete);
  client.leave();
  await untilTrue(() => req.socket.destroyed);
  end();
  await untilTrue(() => server.seen[0].whole);
}));

test('plain HTTP from a Docker sandbox: a client that left while the address was looked up opens no connection', async () => {
  const server = await earlyServer(EARLY.accepts);
  let answer = null;
  const c = sandboxConnector({ mode: 'open', env: { HTTPS_PROXY: `http://127.0.0.1:${server.port}` }, lookup: () => new Promise((r) => { answer = r; }) });
  const proxy = createProxy({ policy: OPEN, connector: c });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
  try {
    const client = rawClient(proxy.address().port);
    client.send(`${headFor('http://origin.example/one', 'POST', 1000)}half`);
    await untilTrue(() => answer);
    client.leave();
    await untilTrue(() => new Promise((r) => { proxy.getConnections((_e, n) => r(n === 0)); }));
    answer([{ address: '93.184.216.34', family: 4 }]);
    await sleep(100);
    assert.equal(server.seen.length, 0);
    assert.equal(await server.open(), 0);
  } finally { proxy.close(); c.close(); server.close(); }
});

test('plain HTTP on a pooled login: uploads answered early arrive whole and leave nothing on the connection they share', async () => {
  const fake = await startFakeUpstream({ scheme: 'ntlm', originPort: 9, early: true });
  const c = await chain(fake);
  const warnings = [];
  const onWarning = (w) => warnings.push(`${w.name}: ${w.message}`);
  process.on('warning', onWarning);
  const client = rawClient(c.port);
  const url = 'http://example.test/up';
  const answers = () => client.got.split('upstream relayed POST').length - 1;
  try {
    const rounds = 12;
    for (let i = 1; i <= rounds; i += 1) {
      client.send(headFor(url, 'POST', UPLOAD) + HALF);
      await untilTrue(() => answers() === i);
      client.send(HALF);
      await untilTrue(() => fake.stats.bodyBytes === i * UPLOAD);
    }
    await sleep(0);
    assert.deepEqual(warnings, []);
    assert.equal(fake.stats.sockets, 1, 'all on the pooled connection');
    client.send(headFor(url, 'POST', UPLOAD) + HALF);
    await untilTrue(() => answers() === rounds + 1);
    client.leave();
    await untilTrue(() => fake.stats.closed === 1);
  } finally { process.off('warning', onWarning); client.leave(); assertNoSecrets(c.logs); c.close(); await fake.close(); }
});

test('plain HTTP, a login per request: the connection that carried the login ends with its request', () => onRoute(UPLOAD_ROUTES[PER_REQUEST], async ({ port, url, open }) => {
  assert.equal((await httpVia(port, url)).body, 'next');
  await untilTrue(async () => (await open()) === 0);
}, { server: earlyServer(EARLY.accepts) }));

test('plain HTTP on a pooled login: a request hidden in a body never becomes a second one on the logged-in connection', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'ntlm', originPort: o.port });
  const c = await chain(fake);
  try {
    const r = await httpVia(c.port, 'http://example.test/one', { body: HIDDEN, headers: { connection: 'content-length' } });
    assert.equal(r.status, 200);
    assert.equal((await httpVia(c.port, 'http://example.test/next')).body, 'upstream relayed GET http://example.test/next', 'the next answer is the next request\'s own');
    assert.deepEqual(fake.stats.heads.map((h) => h.line).filter((l) => l.startsWith('GET ')),
      ['GET http://example.test/one HTTP/1.1', 'GET http://example.test/next HTTP/1.1']);
    assert.equal(fake.stats.sockets, 1, 'both on the pooled connection');
  } finally { assertNoSecrets(c.logs); c.close(); await fake.close(); o.server.close(); }
});

test('plain HTTP over Basic: relayed with 200, one head with the right Basic header', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'basic', originPort: o.port });
  const c = await chain(fake, { settings: { auth: 'basic' } });
  const seen = [];
  try {
    const r = await httpVia(c.port, 'http://example.test/b');
    seen.push(r.body);
    assert.equal(r.status, 200);
    assert.equal(r.body, 'upstream relayed GET http://example.test/b');
    assert.equal(fake.stats.heads.length, 1);
    assert.deepEqual(fake.stats.authHeaders, [`Basic ${BASIC_TOKEN}`]);
  } finally { assertNoSecrets([...c.logs, ...seen]); c.close(); await fake.close(); o.server.close(); }
});

test('plain HTTP with a wrong password: 407 needs-login and the gate trips', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'ntlm', originPort: o.port, password: 'Different' });
  const c = await chain(fake);
  const seen = [];
  try {
    const r = await httpVia(c.port, 'http://example.test/x');
    seen.push(r.body);
    assert.equal(r.status, 407);
    assert.equal(r.headers['x-worca-proxy'], 'needs-login');
    assert.equal(c.connector.status().state, 'tripped');
  } finally { assertNoSecrets([...c.logs, ...seen]); c.close(); await fake.close(); o.server.close(); }
});

for (const hook of ['log', 'onTrip']) {
  test(`plain HTTP with a wrong password: a failing ${hook} changes neither this answer nor the next`, async () => {
    const fake = await startFakeUpstream({ scheme: 'basic', password: 'Different' });
    const c = await chain(fake, { settings: { auth: 'basic' }, hooks: { [hook]: () => { throw new Error('disk full'); } } });
    try {
      for (const path of ['first', 'next']) assert.equal((await httpVia(c.port, `http://example.test/${path}`)).status, 407, path);
    } finally { assertNoSecrets(c.logs); c.close(); await fake.close(); }
  });
}

test('plain HTTP: three requests at once with a wrong password send it once', async () => {
  const fake = await startFakeUpstream({ scheme: 'basic', password: 'Different' });
  const c = await chain(fake, { settings: { auth: 'basic' } });
  try {
    const all = await Promise.all([1, 2, 3].map((i) => httpVia(c.port, `http://example.test/${i}`)));
    assert.deepEqual(all.map((r) => r.status), [407, 407, 407]);
    assert.equal(fake.stats.basic, 1);
  } finally { assertNoSecrets(c.logs); c.close(); await fake.close(); }
});

test('plain HTTP: a client that leaves a half-sent upload during the login ends the connection, and the login counts as untried', async () => {
  const fake = await startFakeUpstream({ scheme: 'digest', hold407: true });
  const c = await chain(fake, { settings: { auth: 'digest' } });
  try {
    const client = rawClient(c.port);
    client.send(`${headFor('http://example.test/up', 'POST', 1000)}half`);
    await untilTrue(() => fake.stats.heads.length === 1);
    client.leave();
    await untilTrue(() => new Promise((r) => { c.proxy.getConnections((_e, n) => r(n === 0)); }));
    fake.release();
    await untilTrue(() => fake.stats.closed === 1);
    assert.equal(c.connector.status().state, 'unverified');
    assert.equal(fake.stats.heads.length, 1, 'the upload is not sent');
  } finally { assertNoSecrets(c.logs); c.close(); await fake.close(); }
});

test('plain HTTP, upstream closes after the Type 3: 407 needs-login and the gate trips', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'ntlm', originPort: o.port, afterType3: 'close' });
  const c = await chain(fake);
  const seen = [];
  try {
    const r = await httpVia(c.port, 'http://example.test/x');
    seen.push(r.body);
    assert.equal(r.status, 407);
    assert.equal(r.headers['x-worca-proxy'], 'needs-login');
    assert.equal(c.connector.status().state, 'tripped');
  } finally { assertNoSecrets([...c.logs, ...seen]); c.close(); await fake.close(); o.server.close(); }
});

test('plain HTTP, a 503 from the origin is relayed and the gate is verified', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'ntlm', originPort: o.port, status: 503 });
  const c = await chain(fake);
  const seen = [];
  try {
    const r = await httpVia(c.port, 'http://example.test/x');
    seen.push(r.body);
    assert.equal(r.status, 503);
    assert.equal(r.body, 'upstream says 503');
    assert.equal(c.connector.status().state, 'verified');
  } finally { assertNoSecrets([...c.logs, ...seen]); c.close(); await fake.close(); o.server.close(); }
});

test('http.globalAgent is never used: a throwing global agent breaks neither the direct nor the Basic route', async () => {
  const origin = await headerOrigin();
  const fake = await startFakeUpstream({ scheme: 'basic', originPort: origin.port });
  const c = await chain(fake, { settings: { auth: 'basic' } });
  const saved = http.globalAgent;
  const trap = new http.Agent();
  trap.createConnection = () => { throw new Error('http.globalAgent was used'); };
  http.globalAgent = trap;
  const seen = [];
  try {
    const direct = await httpVia(c.port, `http://127.0.0.1:${origin.port}/d`);
    seen.push(direct.body);
    assert.equal(direct.status, 200);
    assert.equal(direct.body, 'origin ok');
    const viaUpstream = await httpVia(c.port, 'http://example.test/u');
    seen.push(viaUpstream.body);
    assert.equal(viaUpstream.status, 200);
    assert.equal(viaUpstream.body, 'upstream relayed GET http://example.test/u');
  } finally {
    http.globalAgent = saved;
    assertNoSecrets([...c.logs, ...seen]); c.close(); await fake.close(); origin.server.close();
  }
});

test('breaker: one rejected Type 3, then fast 407s and no more credentials upstream', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'ntlm', originPort: o.port, password: 'Different' });
  const c = await chain(fake);
  const seen = [];
  try {
    const first = await connectVia(c.port, 'api.anthropic.com:443');
    seen.push(first);
    assert.match(first, /^HTTP\/1\.1 407 Proxy Authentication Required/);
    assert.match(first, /x-worca-proxy: needs-login/i);
    assert.match(first, /proxy needs login/);
    assert.match(first, /restart Worca/);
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
    for (const r of rest) { assert.match(r, /^HTTP\/1\.1 407/); assert.match(r, /x-worca-proxy: needs-login/i); }
    assert.equal(fake.stats.authHeaders.length, sent, 'no credential header after the trip');
    assert.equal(fake.stats.sockets, 1);
    assert.equal(c.connector.status().state, 'tripped');
  } finally { assertNoSecrets([...c.logs, ...seen]); c.close(); await fake.close(); o.server.close(); }
});

for (const afterType3 of ['close', 'silent']) {
  test(`breaker: an upstream that goes ${afterType3} right after the Type 3 trips it too`, async () => {
    const o = await echoOrigin();
    const fake = await startFakeUpstream({ scheme: 'ntlm', originPort: o.port, afterType3 });
    const c = await chain(fake, { settings: { timeouts: { authMs: 600 } } });
    const seen = [];
    try {
      const first = await connectVia(c.port, 'github.com:443');
      seen.push(first);
      assert.match(first, /^HTTP\/1\.1 407/, 'the trip answers needs-login, not a bare 502/504');
      assert.equal(c.connector.status().state, 'tripped');
      const rest = await Promise.all(Array.from({ length: 10 }, () => connectVia(c.port, 'github.com:443')));
      seen.push(...rest);
      for (const r of rest) assert.match(r, /^HTTP\/1\.1 407/);
      assert.equal(fake.stats.type3, 1, 'no second Type 3 with the same hash');
    } finally { assertNoSecrets([...c.logs, ...seen]); c.close(); await fake.close(); o.server.close(); }
  });
}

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
    assert.match(out, /networkProxy\.auth/);
    assert.equal(fake.stats.basic, 0);
    assert.ok(fake.stats.authHeaders.every((h) => h.startsWith('NTLM ')), 'only the NTLM Type 1 was sent');
    assert.equal(c.connector.status().state, 'unverified');
  } finally { assertNoSecrets([...c.logs, ...seen]); c.close(); await fake.close(); o.server.close(); }
});

test('a 5xx without Proxy-Authenticate proves the login: relayed, gate verified, never a trip', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'ntlm', originPort: o.port, status: 503 });
  const c = await chain(fake);
  const seen = [];
  try {
    for (let i = 0; i < 4; i += 1) {
      const out = await connectVia(c.port, `dead${i}.example:443`);
      seen.push(out);
      assert.match(out, /^HTTP\/1\.1 503/, `CONNECT ${i}: the upstream's 503 is passed on`);
      assert.equal(c.connector.status().state, 'verified', `CONNECT ${i}`);
    }
    assert.equal(fake.stats.type3, 4, 'every CONNECT still logs in: nothing was tripped');
  } finally { assertNoSecrets([...c.logs, ...seen]); c.close(); await fake.close(); o.server.close(); }
});

test('a 5xx that carries Proxy-Authenticate is ambiguous: 2 of them trip an unverified gate', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'ntlm', originPort: o.port, status: 503, statusChallenge: true });
  const c = await chain(fake);
  const seen = [];
  try {
    const first = await connectVia(c.port, 'github.com:443');
    seen.push(first);
    assert.match(first, /^HTTP\/1\.1 503/);
    assert.equal(c.connector.status().state, 'unverified');
    const second = await connectVia(c.port, 'github.com:443');
    seen.push(second);
    assert.match(second, /^HTTP\/1\.1 407/);
    assert.match(second, /x-worca-proxy: needs-login/i);
    const third = await connectVia(c.port, 'github.com:443');
    seen.push(third);
    assert.match(third, /^HTTP\/1\.1 407/);
    assert.equal(fake.stats.type3, 2, 'the third CONNECT sends no Type 3');
  } finally { assertNoSecrets([...c.logs, ...seen]); c.close(); await fake.close(); o.server.close(); }
});

const AUTH_SLACK_MS = 400;

test('timeouts: an upstream that never answers the Type 1 gives 504 within authMs + slack; no credentials spent', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'ntlm', originPort: o.port, silent: true });
  const c = await chain(fake, { settings: { timeouts: { authMs: 600 } } });
  const seen = [];
  try {
    const t0 = performance.now();
    const out = await connectVia(c.port, 'github.com:443');
    const ms = performance.now() - t0;
    seen.push(out);
    assert.match(out, /^HTTP\/1\.1 504/);
    assert.ok(ms < 600 + AUTH_SLACK_MS, `504 took ${ms} ms`);
    assert.equal(fake.stats.type3, 0);
    assert.equal(c.connector.status().state, 'unverified', 'only a Type 1 went out');
  } finally { assertNoSecrets([...c.logs, ...seen]); c.close(); await fake.close(); o.server.close(); }
});

test('closeOn407: a 407 to the Type 1 that closes the connection is a 502 and spends no credentials', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'ntlm', originPort: o.port, closeOn407: true });
  const c = await chain(fake);
  const seen = [];
  try {
    const out = await connectVia(c.port, 'github.com:443');
    seen.push(out);
    assert.match(out, /^HTTP\/1\.1 502/);
    assert.match(out, /closed the connection during NTLM authentication/);
    assert.equal(fake.stats.type3, 0);
    assert.equal(c.connector.status().state, 'unverified');
  } finally { assertNoSecrets([...c.logs, ...seen]); c.close(); await fake.close(); o.server.close(); }
});

test('timeouts: a closed upstream port gives 502 (Windows retries a refused loopback connect ~2 s)', async () => {
  const c = await chain(null, { upstreamUrl: `http://Domain%5CUser:Password@127.0.0.1:${await closedPort()}`,
    settings: { timeouts: { connectMs: 5000 } } });
  try {
    const out = await connectVia(c.port, 'github.com:443', { timeoutMs: 8000 });
    assert.match(out, /^HTTP\/1\.1 502/);
    assert.equal(c.connector.status().state, 'unverified', 'no credentials were sent');
  } finally { assertNoSecrets(c.logs); c.close(); }
});

function abortedHttpVia(port, url, abortMs) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path: url, agent: false, headers: { host: new URL(url).host } });
    req.on('error', () => resolve());
    req.on('response', (res) => { res.resume(); res.on('end', resolve); });
    setTimeout(() => { req.destroy(); resolve(); }, abortMs);
    req.end();
  });
}

for (const scheme of ['basic', 'ntlm']) {
  test(`plain HTTP (${scheme}): clients that abort before a slow 407 still trip the gate, one credential header in total`, async () => {
    const o = await echoOrigin();
    const fake = await startFakeUpstream({ scheme, originPort: o.port, password: 'Different', rejectDelayMs: 400 });
    const c = await chain(fake, { settings: scheme === 'basic' ? { auth: 'basic' } : {} });
    try {
      for (let i = 0; i < 5; i += 1) await abortedHttpVia(c.port, `http://example.test/a${i}`, 150);
      const credentials = () => (scheme === 'basic' ? fake.stats.basic : fake.stats.type3);
      await untilTrue(() => c.connector.status().state === 'tripped').catch(() => {});
      assert.equal(credentials(), 1, 'the abandoned request was still judged, so nothing was sent again');
      assert.equal(c.connector.status().state, 'tripped');
      const r = await httpVia(c.port, 'http://example.test/after');
      assert.equal(r.status, 407);
      assert.equal(r.headers['x-worca-proxy'], 'needs-login');
      assert.equal(credentials(), 1, 'nor by a later request');
    } finally { assertNoSecrets(c.logs); c.close(); await fake.close(); o.server.close(); }
  });
}

test('plain HTTP over Basic, a closed upstream port: 502 and the gate stays unverified (no credentials went out)', async () => {
  const c = await chain(null, { upstreamUrl: `http://Domain%5CUser:Password@127.0.0.1:${await closedPort()}`,
    settings: { auth: 'basic', timeouts: { connectMs: 5000 } } });
  const seen = [];
  try {
    const r = await httpVia(c.port, 'http://example.test/x').catch((e) => ({ status: 0, body: String(e) }));
    seen.push(r.body);
    assert.equal(r.status, 502);
    assert.equal(r.headers['x-worca-proxy'], undefined);
    assert.equal(c.connector.status().state, 'unverified');
  } finally { assertNoSecrets([...c.logs, ...seen]); c.close(); }
});

test('plain HTTP: hop-by-hop headers are not forwarded, and a 101 from the upstream frees the gate', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'basic', originPort: o.port, status: 101 });
  const c = await chain(fake, { settings: { auth: 'basic' } });
  const seen = [];
  try {
    const up = await httpVia(c.port, 'http://example.test/ws', { headers: { connection: 'Upgrade, X-Hop', upgrade: 'websocket', 'x-hop': '1', 'keep-alive': 'timeout=5', te: 'trailers' } });
    seen.push(up.body);
    assert.equal(up.status, 502);
    const sent = fake.stats.heads[0].headers;
    for (const h of ['upgrade', 'x-hop', 'keep-alive', 'te']) assert.equal(sent[h], undefined, `${h} is not forwarded`);
    assert.doesNotMatch(sent.connection || '', /upgrade/i);
    const next = await httpVia(c.port, 'http://example.test/next');
    seen.push(next.body);
    assert.equal(next.status, 502, 'the next request is answered too: no gate slot leaked');
    assert.notEqual(c.connector.status().state, 'tripped', 'a 101 is no verdict on the login');
  } finally { assertNoSecrets([...c.logs, ...seen]); c.close(); await fake.close(); o.server.close(); }
});

const isType3 = (h, scheme) => h.startsWith(`${scheme} `) && Buffer.from(h.slice(scheme.length + 1), 'base64').subarray(0, 8).toString('latin1') === 'NTLMSSP\0'
  && Buffer.from(h.slice(scheme.length + 1), 'base64').readUInt32LE(8) === 3;

test('Negotiate-only upstream: CONNECT completes with Proxy-Authorization: Negotiate carrying a raw NTLM Type 3', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'negotiate', originPort: o.port });
  const c = await chain(fake);
  const seen = [];
  try {
    const out = await connectVia(c.port, 'github.com:443');
    seen.push(out);
    assert.match(out, /^HTTP\/1\.1 200/);
    assert.match(out, /echo:ping/);
    assert.equal(fake.stats.type3, 1);
    assert.equal(fake.stats.authHeaders.filter((h) => isType3(h, 'Negotiate')).length, 1);
    assert.equal(fake.stats.authHeaders.filter((h) => isType3(h, 'NTLM')).length, 0, 'no Type 3 under the NTLM scheme');
    assert.ok(fake.stats.heads.every((h) => h.socket === 1), 'the whole login runs on ONE socket');
    const again = await connectVia(c.port, 'github.com:443');
    seen.push(again);
    assert.match(again, /^HTTP\/1\.1 200/);
    assert.equal(fake.stats.heads.filter((h) => h.socket === 2).length, 2, 'the second login starts with Negotiate (learned): 2 heads, not 3');
  } finally { assertNoSecrets([...c.logs, ...seen]); c.close(); await fake.close(); o.server.close(); }
});

for (const algorithm of ['SHA-256', 'MD5']) {
  test(`Digest (${algorithm}, auth digest): CONNECT and plain GET are accepted with the computed response`, async () => {
    const o = await echoOrigin();
    const fake = await startFakeUpstream({ scheme: 'digest', algorithm, originPort: o.port });
    const c = await chain(fake, { settings: { auth: 'digest' } });
    const seen = [];
    try {
      const out = await connectVia(c.port, 'github.com:443');
      seen.push(out);
      assert.match(out, /^HTTP\/1\.1 200/);
      const r = await httpVia(c.port, 'http://example.test/d');
      seen.push(r.body);
      assert.equal(r.status, 200);
      assert.equal(r.body, 'upstream relayed GET http://example.test/d');
      assert.equal(fake.stats.digest, 2);
      assert.ok(fake.stats.authHeaders.filter((h) => h.startsWith('Digest ')).every((h) => h.includes(`algorithm=${algorithm}`)));
      assert.equal(c.connector.status().state, 'verified');
    } finally { assertNoSecrets([...c.logs, ...seen]); c.close(); await fake.close(); o.server.close(); }
  });
}

test('Digest with a proxy that closes after its 407: CONNECT and plain GET log in on a new connection', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'digest', originPort: o.port, closeOn407: true });
  const c = await chain(fake, { settings: { auth: 'digest' } });
  try {
    assert.match(await connectVia(c.port, 'github.com:443'), /^HTTP\/1\.1 200[^]*echo:ping/);
    assert.equal((await httpVia(c.port, 'http://example.test/d')).body, 'upstream relayed GET http://example.test/d');
    assert.deepEqual([fake.stats.digest, fake.stats.sockets], [2, 4]);
  } finally { assertNoSecrets(c.logs); c.close(); await fake.close(); o.server.close(); }
});

test('Digest with a wrong password: one Digest header, then 407 needs-login without upstream contact', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'digest', originPort: o.port, password: 'Different' });
  const c = await chain(fake, { settings: { auth: 'digest' } });
  try {
    assert.match(await connectVia(c.port, 'github.com:443'), /^HTTP\/1\.1 407/);
    assert.match(await connectVia(c.port, 'github.com:443'), /x-worca-proxy: needs-login/i);
    assert.equal(fake.stats.digest, 1);
    assert.equal(c.connector.status().state, 'tripped');
  } finally { assertNoSecrets(c.logs); c.close(); await fake.close(); o.server.close(); }
});

test('Digest stale nonce (D10): a 502 to send again, no trip, and the next CONNECT is accepted', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'digest', originPort: o.port, staleOnce: true });
  const c = await chain(fake, { settings: { auth: 'digest' } });
  try {
    const first = await connectVia(c.port, 'github.com:443');
    assert.match(first, /^HTTP\/1\.1 502/);
    assert.match(first, /Digest nonce went stale/);
    assert.notEqual(c.connector.status().state, 'tripped', 'one stale nonce is never a trip');
    assert.match(await connectVia(c.port, 'github.com:443'), /^HTTP\/1\.1 200/);
    assert.equal(fake.stats.stale, 1);
    assert.equal(fake.stats.digest, 2);
    assert.equal(c.connector.status().state, 'verified');
  } finally { assertNoSecrets(c.logs); c.close(); await fake.close(); o.server.close(); }
});

test('auto never falls back to Digest: a Digest-only upstream gets no credentials and the client a 502 naming the setting', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'digest', originPort: o.port });
  const c = await chain(fake);
  try {
    const out = await connectVia(c.port, 'github.com:443');
    assert.match(out, /^HTTP\/1\.1 502/);
    assert.match(out, /networkProxy\.auth is "digest"/);
    assert.equal(fake.stats.digest, 0);
  } finally { c.close(); await fake.close(); o.server.close(); }
});

test('keep-alive pool: five sequential plain-HTTP GETs over NTLM run ONE handshake on ONE upstream socket', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'ntlm', originPort: o.port });
  const c = await chain(fake);
  const seen = [];
  try {
    for (let i = 0; i < 5; i += 1) {
      const r = await httpVia(c.port, `http://example.test/p${i}`);
      seen.push(r.body);
      assert.equal(r.status, 200, `GET ${i}`);
      assert.equal(r.body, `upstream relayed GET http://example.test/p${i}`);
    }
    assert.equal(fake.stats.type1, 1);
    assert.equal(fake.stats.type3, 1, 'one handshake for five GETs');
    assert.equal(fake.stats.sockets, 1, 'the pooled socket is reused');
    const gets = fake.stats.heads.filter((h) => h.line.startsWith('GET '));
    assert.equal(gets.length, 5);
    assert.ok(gets.every((h) => h.socket === 1 && h.headers['proxy-authorization'] === undefined), 'pooled GETs carry no credentials');
    assert.equal(c.connector.status().state, 'verified');
  } finally { assertNoSecrets([...c.logs, ...seen]); c.close(); await fake.close(); o.server.close(); }
});

test('keep-alive pool: four parallel GETs each get 200, one login per socket, and a later GET reuses a pooled socket', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'ntlm', originPort: o.port });
  const c = await chain(fake);
  try {
    const rs = await Promise.all([0, 1, 2, 3].map((i) => httpVia(c.port, `http://example.test/par${i}`)));
    rs.forEach((r, i) => { assert.equal(r.status, 200, `GET ${i}`); assert.equal(r.body, `upstream relayed GET http://example.test/par${i}`); });
    assert.ok(fake.stats.type3 >= 1 && fake.stats.type3 <= 4, `type3 ${fake.stats.type3}`);
    assert.equal(fake.stats.type3, fake.stats.sockets, 'exactly one Type 3 per upstream socket, never a second on a logged-in one');
    assert.equal(c.connector.status().state, 'verified');
    const before = fake.stats.type3;
    assert.equal((await httpVia(c.port, 'http://example.test/after')).status, 200);
    assert.equal(fake.stats.type3, before, 'the sequential GET rides a free pooled socket');
  } finally { assertNoSecrets(c.logs); c.close(); await fake.close(); o.server.close(); }
});

test('keep-alive pool: a socket idle past idleMs is closed and the next GET logs in again', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'ntlm', originPort: o.port });
  const c = await chain(fake, { settings: { timeouts: { idleMs: 500 } } });
  try {
    assert.equal((await httpVia(c.port, 'http://example.test/a')).status, 200);
    await untilTrue(() => fake.stats.closed === 1, 5000);
    assert.equal(fake.stats.closed, 1, 'the idle pooled socket was evicted');
    assert.equal((await httpVia(c.port, 'http://example.test/b')).status, 200);
    assert.equal(fake.stats.sockets, 2);
    assert.equal(fake.stats.type3, 2);
  } finally { assertNoSecrets(c.logs); c.close(); await fake.close(); o.server.close(); }
});

test('keep-alive pool: a 407 on a pooled socket is no strike; a bodiless GET is retried once on a fresh login', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'ntlm', originPort: o.port, forgetAuthAfter: 1 });
  const c = await chain(fake);
  try {
    assert.equal((await httpVia(c.port, 'http://example.test/1')).status, 200);
    const r = await httpVia(c.port, 'http://example.test/2');
    assert.equal(r.status, 200, 'retried on a new login');
    assert.equal(fake.stats.type3, 2);
    assert.equal(c.connector.status().state, 'verified', 'the forgotten login is not a refusal');
  } finally { assertNoSecrets(c.logs); c.close(); await fake.close(); o.server.close(); }
});

test('keep-alive pool: a POST whose pooled socket was forgotten gets a 502, never a second Type 3 for it', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'ntlm', originPort: o.port, forgetAuthAfter: 1 });
  const c = await chain(fake);
  try {
    assert.equal((await httpVia(c.port, 'http://example.test/1')).status, 200);
    const r = await httpVia(c.port, 'http://example.test/post', { method: 'POST', body: 'x=1' });
    assert.equal(r.status, 502);
    assert.match(r.body, /asked for a login again on a kept-alive connection/);
    assert.equal(fake.stats.type3, 1);
  } finally { assertNoSecrets(c.logs); c.close(); await fake.close(); o.server.close(); }
});

test('keep-alive pool: a login swap retires the pooled sockets (no request rides the old login)', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'ntlm', originPort: o.port });
  const c = await chain(fake);
  try {
    assert.equal((await httpVia(c.port, 'http://example.test/1')).status, 200);
    c.connector.useLogin(new ProxyCredentials({ domain: 'Domain', user: 'User', password: 'Password' }, 'auto'), { id: 'L2' });
    await untilTrue(() => fake.stats.closed === 1, 3000);
    assert.equal(fake.stats.closed, 1, 'the free socket of the old login is destroyed');
    assert.equal((await httpVia(c.port, 'http://example.test/2')).status, 200);
    assert.equal(fake.stats.type3, 2);
  } finally { assertNoSecrets(c.logs); c.close(); await fake.close(); o.server.close(); }
});

test('keep-alive pool: a request whose login is swapped while the proxy checks it never goes out under the old one', async () => {
  const fake = await startFakeUpstream({ scheme: 'ntlm', holdType3: true });
  const c = await chain(fake);
  try {
    const pending = httpVia(c.port, 'http://example.test/1');
    await untilTrue(() => fake.stats.type3 === 1);
    c.connector.useLogin(new ProxyCredentials({ domain: 'Domain', user: 'User', password: 'Password' }, 'auto'), { id: 'L2' });
    fake.release();
    const r = await pending;
    assert.equal(r.status, 502);
    assert.match(r.body, /login changed while this request was on its way/);
    assert.deepEqual(fake.stats.heads.filter((h) => h.line.startsWith('GET ')), []);
  } finally { assertNoSecrets(c.logs); c.close(); await fake.close(); }
});

test('keep-alive pool: a connection on which the login answer brought stray bytes serves no second request', async () => {
  const fake = await startFakeUpstream({ scheme: 'ntlm', headBody: true });
  const c = await chain(fake);
  try {
    for (const path of ['1', '2']) assert.equal((await httpVia(c.port, `http://example.test/${path}`)).body, `upstream relayed GET http://example.test/${path}`);
    assert.deepEqual(fake.stats.heads.filter((h) => h.line.startsWith('GET ')).map((h) => h.socket), [1, 2]);
  } finally { assertNoSecrets(c.logs); c.close(); await fake.close(); }
});

test('keep-alive pool: a login swap while a pooled 407 is on its way sends no Type 3 for the old login', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'ntlm', originPort: o.port, forgetAuthAfter: 1, forgetDelayMs: 300 });
  const c = await chain(fake);
  try {
    assert.equal((await httpVia(c.port, 'http://example.test/1')).status, 200);
    const pending = httpVia(c.port, 'http://example.test/2');
    await untilTrue(() => fake.stats.heads.filter((h) => h.line.startsWith('GET ')).length === 2, 3000);
    c.connector.useLogin(new ProxyCredentials({ domain: 'Domain', user: 'User', password: 'Password' }, 'auto'), { id: 'L2' });
    const r = await pending;
    assert.equal(r.status, 502);
    assert.match(r.body, /login changed while this request was on its way/);
    assert.equal(fake.stats.type3, 1, 'the retired login never logged in again');
    assert.equal((await httpVia(c.port, 'http://example.test/3')).status, 200, 'the new login works');
    assert.equal(fake.stats.type3, 2);
  } finally { assertNoSecrets(c.logs); c.close(); await fake.close(); o.server.close(); }
});

test('keep-alive pool: a proxy that forgets every connection login switches to per-request logins', async () => {
  const o = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'ntlm', originPort: o.port, forgetAuthAfter: 0 });
  const c = await chain(fake);
  try {
    const first = await httpVia(c.port, 'http://example.test/1');
    assert.equal(first.status, 502, 'pooled 407, retry, 407 again: no third attempt');
    assert.equal(fake.stats.type3, 2);
    assert.ok(c.logs.some((l) => /logs in per request from now on/.test(l)), c.logs.join('\n'));
    const second = await httpVia(c.port, 'http://example.test/2');
    assert.equal(second.status, 200, 'the slice-1 path: the GET itself carries the Type 3');
    assert.equal(fake.stats.type3, 3);
    assert.equal(c.connector.status().state, 'verified');
  } finally { assertNoSecrets(c.logs); c.close(); await fake.close(); o.server.close(); }
});
