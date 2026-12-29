import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';

import { readEgressPolicy, decide, createProxy } from '../src/core/egress-proxy.mjs';
import { startEgressPolicy, inheritsEgressProxy, EGRESS_PROXY_VAR } from '../src/core/egress-policy.mjs';
import { useTempHome } from './helpers/temp-home.mjs';

const PLATFORM_ALLOW = 'app.worca.dev,worca-run-broker.railway.internal';

useTempHome(after);

test('mode: open, block and allow, any case and padding; anything else fails closed as allow', () => {
  assert.deepEqual([readEgressPolicy({ WORCA_EGRESS_MODE: 'open' }).enforced, readEgressPolicy({ WORCA_EGRESS_MODE: 'open' }).mode], [false, 'open']);
  assert.equal(readEgressPolicy({ WORCA_EGRESS_MODE: ' BLOCK ' }).mode, 'block');
  assert.equal(readEgressPolicy({ WORCA_EGRESS_MODE: 'Allow' }).mode, 'allow');
  for (const bad of ['deny', 'off', 'allowlist', '0', 'opn']) {
    const p = readEgressPolicy({ WORCA_EGRESS_MODE: bad });
    assert.equal(p.mode, 'allow', bad);
    assert.equal(p.enforced, true, bad);
    assert.equal(p.invalidMode, bad);
  }
});

test('decide: allow mode lets only listed hosts through; block mode stops only listed ones; DENY wins', () => {
  const allow = readEgressPolicy({
    WORCA_EGRESS_MODE: 'allow',
    WORCA_EGRESS_ALLOW: `${PLATFORM_ALLOW},.acme.example,api.anthropic.com`,
    WORCA_EGRESS_DENY: 'secret.acme.example',
  });
  assert.equal(decide('app.worca.dev', allow).ok, true, 'the platform\'s own hosts are listed first');
  assert.equal(decide('worca-run-broker.railway.internal', allow).ok, true);
  assert.equal(decide('api.anthropic.com', allow).ok, true);
  assert.equal(decide('git.acme.example', allow).ok, true);
  assert.deepEqual(decide('acme.example', allow), { ok: false, rule: 'not-allowed' }, 'the apex is not a subdomain');
  assert.deepEqual(decide('secret.acme.example', allow), { ok: false, rule: 'deny' }, 'DENY wins over a matching ALLOW');
  assert.equal(decide('github.com', allow).ok, false);
  assert.equal(decide('', allow).ok, false);

  const block = readEgressPolicy({
    WORCA_EGRESS_MODE: 'block',
    WORCA_EGRESS_ALLOW: PLATFORM_ALLOW,
    WORCA_EGRESS_DENY: '.tracker.example, pastebin.example',
  });
  assert.equal(decide('github.com', block).ok, true);
  assert.equal(decide('registry.npmjs.org', block).ok, true);
  assert.equal(decide('pastebin.example', block).ok, false);
  assert.equal(decide('PASTEBIN.example.', block).ok, false);
  assert.equal(decide('a.tracker.example', block).ok, false);
  assert.equal(decide('tracker.example', block).ok, true, 'the apex of a subdomain entry stays reachable');
});

function origin() {
  return new Promise((resolve) => {
    const seen = [];
    const server = http.createServer((req, res) => { seen.push(req.headers); res.end(`origin saw ${req.url}`); });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, seen }));
  });
}

function rawRequest(port, text) {
  return new Promise((res, rej) => {
    const sock = net.connect(port, '127.0.0.1', () => sock.write(text));
    let out = '';
    sock.on('data', (d) => { out += d; });
    sock.on('end', () => res(out));
    sock.on('error', rej);
    setTimeout(() => { sock.destroy(); res(out); }, 10_000).unref();
  });
}

async function listen(server) {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return server.address().port;
}

test('proxy, allow mode: plain HTTP and CONNECT to a listed host pass; others get a 403', async () => {
  const o = await origin();
  const policy = readEgressPolicy({ WORCA_EGRESS_MODE: 'allow', WORCA_EGRESS_ALLOW: `${PLATFORM_ALLOW},127.0.0.1`, WORCA_EGRESS_DENY: '.invalid' });
  const proxy = createProxy({ policy });
  const pport = await listen(proxy);
  try {
    const ok = await rawRequest(pport, `GET http://127.0.0.1:${o.port}/ok HTTP/1.1\r\nHost: 127.0.0.1:${o.port}\r\nProxy-Authorization: Basic Y29ycDpwdw==\r\nX-Hop: 1\r\nX-Mine: 1\r\nConnection: close, X-Hop\r\n\r\n`);
    assert.match(ok, /^HTTP\/1\.1 200/);
    assert.match(ok, /origin saw \/ok/);
    assert.deepEqual([o.seen[0]['proxy-authorization'], o.seen[0]['x-hop'], o.seen[0]['x-mine']], [undefined, undefined, '1'], 'the login for the proxy stays with the proxy');

    const tunnel = await rawRequest(pport, `CONNECT 127.0.0.1:${o.port} HTTP/1.1\r\nHost: 127.0.0.1:${o.port}\r\n\r\nGET /t HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`);
    assert.match(tunnel, /^HTTP\/1\.1 200 Connection Established/);
    assert.match(tunnel, /origin saw \/t/);

    const http403 = await rawRequest(pport, 'GET http://github.com/ HTTP/1.1\r\nHost: github.com\r\nConnection: close\r\n\r\n');
    assert.match(http403, /^HTTP\/1\.1 403/);

    const connect403 = await rawRequest(pport, 'CONNECT GitHub.com.:443 HTTP/1.1\r\nHost: github.com:443\r\n\r\n');
    assert.match(connect403, /^HTTP\/1\.1 403 Forbidden/);
  } finally {
    proxy.close();
    o.server.close();
  }
});

test('child env: proxy variables only while enforcing; loopback is the only bypass', async () => {
  for (const mode of [undefined, '', 'open']) {
    const env = { WORCA_EGRESS_MODE: mode, WORCA_EGRESS_ALLOW: PLATFORM_ALLOW, WORCA_EGRESS_DENY: '.invalid', PATH: '/bin' };
    if (mode === undefined) delete env.WORCA_EGRESS_MODE;
    const before = { ...env };
    const r = await startEgressPolicy({ env });
    assert.equal(r.status, 'off');
    assert.deepEqual(env, before, `mode ${mode}: env untouched`);
  }

  const env = { WORCA_EGRESS_MODE: 'allow', WORCA_EGRESS_ALLOW: PLATFORM_ALLOW, WORCA_EGRESS_DENY: '.invalid', NO_PROXY: 'broker,github.com' };
  const r = await startEgressPolicy({ env });
  try {
    assert.equal(r.status, 'on');
    assert.match(r.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    for (const k of ['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy']) assert.equal(env[k], r.url, k);
    assert.equal(env.NO_PROXY, '127.0.0.1,localhost,::1', 'a NO_PROXY entry would be a way around the policy');
    assert.equal(env.no_proxy, env.NO_PROXY);
    assert.equal(env[EGRESS_PROXY_VAR], r.url);
    assert.equal(inheritsEgressProxy(env), true);

    const child = { ...env };
    const again = await startEgressPolicy({ env: child });
    assert.equal(again.status, 'inherited');
    assert.equal(child.HTTPS_PROXY, r.url);

    const port = Number(new URL(r.url).port);
    const denied = await rawRequest(port, 'CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n');
    assert.match(denied, /^HTTP\/1\.1 403/);
  } finally {
    await r.close();
  }
});

import { startFakeUpstream } from './helpers/fake-upstream-proxy.mjs';


test('credentialed HTTPS_PROXY, enabled unset (ntlm, basic and digest upstream): the proxy starts, children get no password, requests go through', async () => {
  for (const scheme of ['ntlm', 'basic', 'digest']) {
    const o = await origin();
    const fake = await startFakeUpstream({ scheme, originPort: o.port });
    const corpUrl = fake.url('Domain%5CUser:Password@');
    const env = { HTTPS_PROXY: corpUrl, HTTP_PROXY: corpUrl, PATH: '/bin' };
    const logs = [];
    const r = await startEgressPolicy({ env, settings: () => ({}), login: () => null, watchLogin: () => () => {}, log: (l) => logs.push(l) });
    try {
      assert.equal(r.status, 'on');
      assert.equal(r.autoStarted, true);
      for (const [k, v] of Object.entries(env)) assert.doesNotMatch(String(v), /Password/, `${k} carries no password`);
      assert.equal(env.HTTPS_PROXY, r.url);
      const port = Number(new URL(r.url).port);
      assert.match(await rawRequest(port, 'CONNECT github.com:443 HTTP/1.1\r\nHost: github.com:443\r\n\r\nGET /t HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'), /origin saw \/t/);
      assert.match(await rawRequest(port, `GET http://127.0.0.2:${o.port}/plain HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`), /^HTTP\/1\.1 200[^]*upstream relayed GET .*\/plain/);
      if (scheme === 'ntlm') {
        assert.ok(fake.stats.type3 >= 1);
        assert.equal(fake.stats.basic + fake.stats.digest, 0, 'NTLM offered: no password scheme');
      } else {
        assert.ok(fake.stats[scheme] >= 1, `the URL login went as ${scheme}`);
      }
      for (const l of logs) assert.doesNotMatch(l, /Password/);
    } finally { await r.close(); await fake.close(); o.server.close(); }
  }
});

const sandboxPolicy = () => import('../src/core/sandbox-egress.mjs');

test('sandboxAllowList: the sandbox variable wins when set, even empty; ".invalid" leaves the deny list only', async () => {
  const { sandboxAllowList } = await sandboxPolicy();
  const DEFAULTS = sandboxAllowList({}).allow;
  const rows = [
    ['only the shared variable', { WORCA_EGRESS_ALLOW: 'pypi.org' }, { allow: ['pypi.org'], deny: [] }],
    ['only the sandbox variable', { WORCA_SANDBOX_EGRESS_ALLOW: 'git.acme.example, .acme.example' }, { allow: ['git.acme.example', '.acme.example'], deny: [] }],
    ['both', { WORCA_SANDBOX_EGRESS_ALLOW: 'git.acme.example', WORCA_EGRESS_ALLOW: 'pypi.org' }, { allow: ['git.acme.example'], deny: [] }],
    ['the sandbox variable set empty', { WORCA_SANDBOX_EGRESS_ALLOW: '', WORCA_EGRESS_ALLOW: 'pypi.org' }, { allow: DEFAULTS, deny: [] }],
    ['the platform\'s "nothing listed" in both lists', { WORCA_EGRESS_ALLOW: '.invalid', WORCA_EGRESS_DENY: '.invalid, evil.example' }, { allow: ['.invalid'], deny: ['evil.example'] }],
  ];
  for (const [what, env, want] of rows) assert.deepEqual(sandboxAllowList(env), want, what);
});

test('a cloud sandbox reaches the allowed hosts only, and nothing on the deny list: names, their subdomains, addresses', async () => {
  const { sandboxEgress } = await sandboxPolicy();
  const net = (allow, deny) => sandboxEgress({ egress: 'allow' }, { WORCA_SANDBOX_EGRESS_ALLOW: allow, WORCA_EGRESS_DENY: deny });
  for (const [allow, deny, want] of [
    ['pypi.org,.acme.example', '', { allowOut: ['pypi.org', 'acme.example', '*.acme.example'], denyOut: ['0.0.0.0/0'] }],
    ['pypi.org,git.acme.example', 'git.acme.example', { allowOut: ['pypi.org'], denyOut: ['0.0.0.0/0'] }],
    ['pypi.org,git.acme.example', '.acme.example', { allowOut: ['pypi.org'], denyOut: ['0.0.0.0/0'] }],
    ['pypi.org', '10.0.0.0/8,169.254.169.254,.invalid', { allowOut: ['pypi.org'], denyOut: ['0.0.0.0/0', '10.0.0.0/8', '169.254.169.254'] }],
  ]) assert.deepEqual(net(allow, deny), want, `${allow} without ${deny}`);
});

