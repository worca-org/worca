import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import { PassThrough, Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { addressRefusal, unmapAddress, sandboxConnector, EgressRelay } from '../src/core/exec-env/backends/docker-egress.mjs';

const RELAY = fileURLToPath(new URL('../src/core/exec-env/docker-egress-relay.mjs', import.meta.url));
const own = new Set(['192.168.1.20']);
const lookupOf = (map) => async (h) => { if (!(h in map)) throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }); return map[h].map((address) => ({ address, family: net.isIPv6(address) ? 6 : 4 })); };

test('addresses: never this machine, loopback, link-local or multicast; private only in allow mode', () => {
  for (const a of ['127.0.0.1', '127.9.9.9', '0.0.0.0', '169.254.169.254', '224.0.0.1', '::1', '::', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '0:0:0:0:0:ffff:7f00:1']) {
    assert.ok(addressRefusal(a, 'allow', own), a);
  }
  assert.ok(addressRefusal('192.168.1.20', 'allow', own), 'the address of this machine');
  for (const a of ['10.1.2.3', '172.16.0.1', '192.168.65.254', '100.64.0.1', 'fd00::1']) {
    assert.ok(addressRefusal(a, 'open', own), a);
    assert.equal(addressRefusal(a, 'allow', own), null, a);
  }
  assert.equal(addressRefusal('93.184.216.34', 'open', own), null);
  assert.equal(addressRefusal('2606:4700::1', 'open', own), null);
  assert.equal(unmapAddress('::ffff:c0a8:0101'), '192.168.1.1');
});

test('the sandbox is connected to the address that was checked: the name is not looked up a second time', async (t) => {
  let lookups = 0;
  const lookup = async () => [{ address: lookups++ % 2 ? '127.0.0.1' : '93.184.216.34', family: 4 }];
  const dial = t.mock.method(net, 'connect', () => { const s = new net.Socket(); process.nextTick(() => s.emit('connect')); return s; });
  const connector = sandboxConnector({ mode: 'open', env: {}, lookup });
  const { socket } = await connector.tunnel({ host: 'pub.acme.example', port: 443 });
  socket.destroy();
  assert.deepEqual(dial.mock.calls.map((c) => c.arguments), [[{ host: '93.184.216.34', port: 443 }]]);
  assert.equal(lookups, 1);
  lookups = 0;
  const plain = await new Promise((asked) => {
    t.mock.method(http, 'request', (to) => { asked(to); return new PassThrough(); });
    const req = Object.assign(Readable.from([]), { method: 'GET', headers: {} });
    connector.forward(req, new PassThrough(), { host: 'pub.acme.example', port: 80, url: new URL('http://pub.acme.example/a') });
  });
  assert.deepEqual([plain.host, lookups], ['93.184.216.34', 1]);
});

const closers = []; after(async () => { for (const c of closers.reverse()) await c(); });
const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));

async function fakeLocalProxy(echoPort) {
  const targets = [];
  const srv = http.createServer();
  srv.on('connect', (req, sock, head) => {
    targets.push(req.url);
    const up = net.connect(echoPort, '127.0.0.1', () => { sock.write('HTTP/1.1 200 Connection Established\r\n\r\n'); if (head?.length) up.write(head); up.pipe(sock); sock.pipe(up); });
    up.on('error', () => sock.destroy()); sock.on('error', () => up.destroy());
  });
  const port = await listen(srv);
  closers.push(() => new Promise((r) => { srv.closeAllConnections?.(); srv.close(() => r()); }));
  return { port, targets };
}

function connectThrough(port, target, msg) {
  return new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1', () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
    let buf = ''; let sent = false;
    s.setEncoding('utf8');
    s.on('data', (d) => {
      buf += d;
      if (!sent && /\r\n\r\n/.test(buf)) {
        if (!/^HTTP\/1\.1 200/.test(buf)) { s.destroy(); resolve({ status: Number(buf.split(' ')[1]), body: buf }); return; }
        sent = true; buf = ''; s.write(msg);
      } else if (sent && buf.length >= msg.length) { s.end(); resolve({ status: 200, echo: buf }); }
    });
    s.on('error', reject);
    s.on('close', () => resolve(sent ? { status: 200, echo: buf } : { status: Number(buf.split(' ')[1]) || 0, body: buf }));
  });
}

test('the relay end to end: an allowed host is reached through the proxy, others are refused, and this machine is never reachable', { skip: process.platform === 'win32', timeout: 30_000 }, async () => {
  const echo = net.createServer((s) => s.pipe(s));
  const echoPort = await listen(echo);
  closers.push(() => new Promise((r) => echo.close(() => r())));
  const proxy = await fakeLocalProxy(echoPort);
  const lookup = lookupOf({ 'api.acme.example': ['93.184.216.34'], 'other.acme.example': ['93.184.216.35'], 'evil.acme.example': ['127.0.0.1'] });
  const relay = new EgressRelay({ network: { allowOut: ['api.acme.example'], denyOut: [] }, env: { HTTPS_PROXY: `http://127.0.0.1:${proxy.port}` }, lookup,
    exec: async () => spawn(process.execPath, [RELAY, '0'], { stdio: ['pipe', 'pipe', 'pipe'] }) });
  await relay.start();
  closers.push(() => relay.stop());
  assert.ok(Number.isInteger(relay.port) && relay.port > 0);

  const ok = await connectThrough(relay.port, 'api.acme.example:443', 'hello through the relay');
  assert.equal(ok.status, 200, ok.body);
  assert.equal(ok.echo, 'hello through the relay');
  assert.deepEqual(proxy.targets, ['api.acme.example:443'], 'it went through the server env\'s proxy, by name');

  const notListed = await connectThrough(relay.port, 'other.acme.example:443', 'x');
  assert.equal(notListed.status, 403);
  const loop = await connectThrough(relay.port, '127.0.0.1:4317', 'x');
  assert.equal(loop.status, 403, 'Worca\'s own server port is never reachable');
  assert.deepEqual(proxy.targets, ['api.acme.example:443'], 'refused targets never reached the proxy');

  const open = new EgressRelay({ network: null, env: { HTTPS_PROXY: `http://127.0.0.1:${proxy.port}` }, lookup, exec: async () => spawn(process.execPath, [RELAY, '0'], { stdio: ['pipe', 'pipe', 'pipe'] }) });
  await open.start(); closers.push(() => open.stop());
  assert.equal((await connectThrough(open.port, 'other.acme.example:443', 'open')).echo, 'open');
  assert.equal((await connectThrough(open.port, 'evil.acme.example:443', 'x')).status, 403, 'a public name that resolves to loopback');

  // Why: Listening only after stop() can miss the killed child's exit, and the test then hangs.
  const child = open.child;
  const exited = new Promise((r) => child.once('exit', r));
  await open.stop();
  await exited;
});

