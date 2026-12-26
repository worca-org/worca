import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { routeFor, addressRefusal, unmapAddress, sandboxConnector, sandboxPolicy, EgressRelay } from '../src/core/exec-env/backends/docker-egress.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const RELAY = fileURLToPath(new URL('../src/core/exec-env/docker-egress-relay.mjs', import.meta.url));
const own = new Set(['192.168.1.20']);
const lookupOf = (map) => async (h) => { if (!(h in map)) throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }); return map[h].map((address) => ({ address, family: net.isIPv6(address) ? 6 : 4 })); };

test('addresses: never this machine, loopback, link-local or multicast; private only in allow mode', () => {
  for (const a of ['127.0.0.1', '127.9.9.9', '0.0.0.0', '169.254.169.254', '224.0.0.1', '::1', '::', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '0:0:0:0:0:ffff:7f00:1']) {
    assert.ok(addressRefusal(a, 'allow', own), a);
  }
  assert.match(addressRefusal('192.168.1.20', 'allow', own), /this machine/);
  for (const a of ['10.1.2.3', '172.16.0.1', '192.168.65.254', '100.64.0.1', 'fd00::1']) {
    assert.match(addressRefusal(a, 'open', own), /private network/, a);
    assert.equal(addressRefusal(a, 'allow', own), null, a);
  }
  assert.equal(addressRefusal('93.184.216.34', 'open', own), null);
  assert.equal(addressRefusal('2606:4700::1', 'open', own), null);
  assert.equal(unmapAddress('::ffff:c0a8:0101'), '192.168.1.1');
});

test('a public address of this machine is refused in both modes, also written as IPv6', () => {
  const mine = new Set(['93.184.216.34', '2606:4700::1']);
  for (const mode of ['open', 'allow']) {
    for (const a of ['93.184.216.34', '::ffff:93.184.216.34', '::ffff:5db8:d822', '2606:4700::1']) assert.match(String(addressRefusal(a, mode, mine)), /this machine/, `${mode} ${a}`);
  }
});

test('an IPv6 address that carries a local IPv4 one is refused in both modes: NAT64, IPv4-compatible and 6to4', () => {
  const kinds = {
    'loopback, link-local or multicast': ['64:ff9b::a9fe:a9fe', '::7f00:1', '::127.0.0.1', '2002:7f00:1::', '2002:a9fe:a9fe::', '64:ff9b::e000:1'],
    reserved: ['64:ff9b::a00:1', '::a00:1', '2002:c0a8:101::', '2002:808:808::', '2001:db8::1', '203.0.113.7', '::ffff:0:a00:1',
      '192.88.99.1', '240.0.0.1', '64:ff9b:1::1', '100::1', '2001::1', 'fec0::1'],
  };
  for (const mode of ['open', 'allow']) {
    for (const [word, list] of Object.entries(kinds)) for (const a of list) assert.match(String(addressRefusal(a, mode, own)), new RegExp(word), `${mode} ${a}`);
    assert.equal(addressRefusal('64:ff9b::5db8:d822', mode, own), null, 'NAT64 of a public address');
    assert.match(addressRefusal('docs.acme.example', mode, own), /not an IP address/);
  }
  for (const a of ['198.18.0.1', '192.0.0.8']) {
    assert.match(addressRefusal(a, 'open', own), /private network/);
    assert.equal(addressRefusal(a, 'allow', own), null);
  }
});

test('routeFor: a name is resolved and every address checked; host names of this machine are refused before any lookup', async () => {
  const lookup = lookupOf({ 'pub.acme.example': ['93.184.216.34'], 'rebind.acme.example': ['93.184.216.34', '127.0.0.1'], 'lan.acme.example': ['10.0.0.5'] });
  assert.deepEqual(await routeFor('pub.acme.example', { env: {}, lookup, own }), { address: '93.184.216.34' });
  await assert.rejects(routeFor('rebind.acme.example', { env: {}, lookup, own }), (e) => e.status === 403 && /127\.0\.0\.1/.test(e.message));
  await assert.rejects(routeFor('lan.acme.example', { env: {}, lookup, own }), (e) => e.status === 403);
  assert.deepEqual(await routeFor('lan.acme.example', { mode: 'allow', env: {}, lookup, own }), { address: '10.0.0.5' });
  for (const h of ['localhost', 'a.localhost', 'host.docker.internal', 'gateway.docker.internal', 'host-gateway']) {
    await assert.rejects(routeFor(h, { mode: 'allow', env: {}, lookup: () => { throw new Error('no lookup'); }, own }), (e) => e.status === 403, h);
  }
  await assert.rejects(routeFor('[::1]', { env: {}, lookup, own }), (e) => e.status === 403);
  await assert.rejects(routeFor('nowhere.acme.example', { env: {}, lookup, own }), (e) => e.status === 502);
});

test('routeFor with a proxy in the server env: through it, credential-free; unresolvable names go to it by name', async () => {
  const env = { HTTPS_PROXY: 'http://127.0.0.1:3999', NO_PROXY: 'direct.acme.example' };
  const lookup = lookupOf({ 'pub.acme.example': ['93.184.216.34'], 'direct.acme.example': ['93.184.216.35'], 'evil.acme.example': ['127.0.0.1'] });
  assert.deepEqual(await routeFor('pub.acme.example', { env, lookup, own }), { proxy: 'http://127.0.0.1:3999' });
  assert.deepEqual(await routeFor('outside.example', { env, lookup, own }), { proxy: 'http://127.0.0.1:3999' }, 'the corporate proxy resolves what this machine cannot');
  assert.deepEqual(await routeFor('direct.acme.example', { env, lookup, own }), { address: '93.184.216.35' }, 'NO_PROXY goes direct');
  await assert.rejects(routeFor('evil.acme.example', { env, lookup, own }), (e) => e.status === 403, 'the address check comes before the proxy');
  assert.deepEqual(await routeFor('pub.acme.example', { env: { HTTPS_PROXY: 'http://u:p@proxy.acme.example:8080' }, lookup, own }), { address: '93.184.216.34' });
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

test('sandboxPolicy: open, or the listed hosts (".x" is x and its subdomains) minus the deny list', () => {
  assert.deepEqual(sandboxPolicy(null), { mode: 'open', allow: [], deny: [] });
  assert.deepEqual(sandboxPolicy({ allowOut: ['.acme.example', 'a.b'], denyOut: ['x.acme.example'] }), { mode: 'allow', allow: ['.acme.example', 'acme.example', 'a.b'], deny: ['x.acme.example'] });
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
  const logs = [];
  const relay = new EgressRelay({ network: { allowOut: ['api.acme.example'], denyOut: [] }, env: { HTTPS_PROXY: `http://127.0.0.1:${proxy.port}` }, lookup,
    log: (l) => logs.push(l), exec: async () => spawn(process.execPath, [RELAY, '0'], { stdio: ['pipe', 'pipe', 'pipe'] }) });
  await relay.start();
  closers.push(() => relay.stop());
  assert.ok(Number.isInteger(relay.port) && relay.port > 0);

  const ok = await connectThrough(relay.port, 'api.acme.example:443', 'hello through the relay');
  assert.equal(ok.status, 200, ok.body);
  assert.equal(ok.echo, 'hello through the relay');
  assert.deepEqual(proxy.targets, ['api.acme.example:443'], 'it went through the server env\'s proxy, by name');

  const notListed = await connectThrough(relay.port, 'other.acme.example:443', 'x');
  assert.equal(notListed.status, 403);
  assert.match(notListed.body, /not on the allowlist/);
  const loop = await connectThrough(relay.port, '127.0.0.1:4317', 'x');
  assert.equal(loop.status, 403, 'Worca\'s own server port is never reachable');
  assert.deepEqual(proxy.targets, ['api.acme.example:443'], 'refused targets never reached the proxy');
  const refused = logs.find((l) => /refused other\.acme\.example/.test(l));
  assert.ok(refused, `the refusal is logged: ${logs.join('\n')}`);
  for (const name of ['WORCA_SANDBOX_EGRESS_ALLOW', 'WORCA_EGRESS_ALLOW', 'WORCA_EGRESS_DENY']) assert.match(refused, new RegExp(`\\b${name}\\b`));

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

test('the relay script runs with no other file of Worca beside it, and ends when its stdin closes', { timeout: 20_000 }, async (t) => {
  const alone = join(tmpDir('worca-relay-alone-'), 'egress-relay.mjs');
  copyFileSync(RELAY, alone);
  const child = spawn(process.execPath, [alone, '0'], { stdio: 'pipe' }); t.after(() => child.kill('SIGKILL'));
  const ended = new Promise((r) => child.on('exit', (code, signal) => r({ code, signal })));
  let said = ''; child.stderr.on('data', (d) => { said += d; });
  const first = await Promise.race([new Promise((r) => child.stdout.once('data', (d) => r(String(d)))), ended]);
  assert.match(String(first), /^{"ready":\d+}\n$/, said);
  child.stdin.end();
  assert.deepEqual(await ended, { code: 0, signal: null });
});

test('a relay that dies before it is ready says why, not the version Node ends a crash with', async () => {
  const relay = new EgressRelay({ network: { allowOut: [], denyOut: [] }, env: {}, exec: async () => spawn(process.execPath, [`${RELAY}.gone`], { stdio: 'pipe' }) });
  await assert.rejects(relay.start(), /^Error: the sandbox network relay exited \(1\) before it was ready: Error: Cannot find module '.*\.gone'$/);
});
