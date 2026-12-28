import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { portRefusal, createPreviewTokens, upstreamRequestHeaders, responseHeaders, createPreviewProxy, previewPrefix, SANDBOX_CSP } from '../src/core/preview-proxy.mjs';

const TOK = 'abcdefghijklmnopqrstuvwx';

test('headers: no Worca credential goes up; nothing unsafe comes down; the page is sandboxed', () => {
  const prefix = previewPrefix(5173, TOK);
  const up = upstreamRequestHeaders({ host: '127.0.0.1:4317', origin: 'null', cookie: 'worca=1', authorization: 'Bearer x',
    'cf-access-jwt-assertion': 'jwt', 'x-forwarded-for': '1.2.3.4', 'x-worca-ui-token': 't', 'x-person': 'a@b', connection: 'keep-alive, x-hop',
    'x-hop': '1', referer: `http://127.0.0.1:4317${prefix}page`, accept: 'text/html', 'accept-encoding': 'gzip' },
  { port: 5173, prefix, drop: ['x-person'], origins: ['http://127.0.0.1:4317'] });
  assert.deepEqual(up, { host: 'localhost:5173', origin: 'http://localhost:5173', referer: 'http://localhost:5173/page', accept: 'text/html', 'accept-encoding': 'identity' });
  const ws = upstreamRequestHeaders({ host: 'h', upgrade: 'websocket', connection: 'Upgrade', 'sec-websocket-key': 'k' }, { port: 5173, prefix, upgrade: true });
  assert.deepEqual(ws, { host: 'localhost:5173', connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-key': 'k' });
  const idp = upstreamRequestHeaders({ host: 'h', origin: 'https://evil.example', 'x-auth-request-access-token': 'ya29', 'x-goog-iap-jwt-assertion': 'j',
    'x-goog-authenticated-user-email': 'e', 'x-amzn-oidc-data': 'd', 'x-pomerium-jwt-assertion': 'p', 'x-ms-token-aad-id-token': 'm',
    'x-ms-client-principal': 'c' }, { port: 5173, prefix });
  assert.deepEqual(idp, { host: 'localhost:5173', origin: 'https://evil.example', 'accept-encoding': 'identity' },
    'identity proxies\' tokens stay home; another site\'s Origin goes up as sent, for the dev server\'s own check');
  assert.equal(upstreamRequestHeaders({ origin: 'http://127.0.0.1:4317' }, { port: 5173, prefix, origins: ['http://127.0.0.1:4317'] }).origin,
    'http://localhost:5173', 'Worca\'s own page: the app\'s origin');

  const down = responseHeaders({ 'set-cookie': ['a=1'], 'clear-site-data': '"*"', 'strict-transport-security': 'max-age=1', 'x-frame-options': 'DENY',
    'content-security-policy': "img-src 'self'", 'access-control-allow-origin': 'http://localhost:5173', location: '/next', 'content-type': 'text/css',
    'cross-origin-resource-policy': 'same-origin', 'transfer-encoding': 'chunked', nel: '{"report_to":"x"}', 'report-to': '{}',
    'reporting-endpoints': 'x="https://e"', 'accept-ch': 'Sec-CH-UA', 'critical-ch': 'Sec-CH-UA', 'set-login': 'logged-in',
    'alt-svc': 'h3="other.example:443"', 'public-key-pins': 'pin-sha256="x"; max-age=1', 'service-worker-allowed': '/',
    'access-control-allow-credentials': 'true',
    connection: 'x-hop-down', 'x-hop-down': '1' }, { port: 5173, prefix, opaque: true });
  assert.deepEqual(down, { 'content-type': 'text/css', location: `${prefix}next`, 'content-security-policy': ["img-src 'self'", SANDBOX_CSP],
    'referrer-policy': 'same-origin', 'access-control-allow-origin': 'null', vary: 'Origin' });
  assert.equal(responseHeaders({ 'access-control-allow-origin': '*' }, { port: 5173, prefix })['access-control-allow-origin'], undefined);
  assert.doesNotMatch(SANDBOX_CSP, /allow-same-origin/);
});

const closers = [];
after(async () => { for (const c of closers.reverse()) await c(); });
const listen = (srv, host = '127.0.0.1') => new Promise((r) => srv.listen(0, host, () => { closers.push(() => new Promise((d) => { srv.closeAllConnections?.(); srv.close(() => d()); })); r(srv.address().port); }));

const CP1251 = Buffer.from([0x3c, 0x70, 0x3e, 0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]);
async function rig({ upstreamHost = '127.0.0.1', isWorca, hostCacheMs } = {}) {
  const seen = [];
  const app = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      if (req.url === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'sid=1' }); return res.end('<html><head></head><body><script src="/main.js"></script></body></html>'); }
      if (req.url === '/main.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end('import "/dep.js";'); }
      if (req.url === '/rp') { res.writeHead(200, { 'content-type': 'text/plain', 'referrer-policy': 'unsafe-url' }); return res.end('rp'); }
      if (req.url === '/framed') { res.writeHead(200, { 'content-type': 'text/html', 'x-frame-options': 'DENY' }); return res.end('<p>no</p>'); }
      if (req.url === '/app.css') { res.writeHead(200, { 'content-type': 'text/css' }); return res.end('a{background:url(/bg.png)}'); }
      if (req.url === '/cp1251') { res.writeHead(200, { 'content-type': 'text/html; charset=windows-1251' }); return res.end(CP1251); }
      if (req.url === '/moved') { res.writeHead(302, { location: '/' }); return res.end(); }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ echo: body }));
    });
  });
  app.on('upgrade', (req, socket) => {
    seen.push({ method: 'UPGRADE', url: req.url, headers: req.headers });
    if (req.url === '/ends') return socket.end('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSet-Cookie: x=1\r\n\r\n');
    socket.on('data', (d) => socket.write(`echo:${d}`));
    socket.on('end', () => socket.destroy());
  });
  const target = await listen(app, upstreamHost);
  const tokens = createPreviewTokens();
  const held = [target];
  const proxy = createPreviewProxy({ tokens, refuse: (p) => portRefusal(p, { range: null, held }), pageOrigins: () => ['http://127.0.0.1'],
    isWorca, hostCacheMs });
  const front = http.createServer((req, res) => proxy.handle(req, res));
  front.on('upgrade', (req, socket, head) => proxy.upgrade(req, socket, head));
  const port = await listen(front);
  closers.push(async () => proxy.closeAll());
  return { seen, target, tokens, held, port, token: tokens.issue(target), proxy, clients: () => new Promise((r) => { front.getConnections((_e, n) => r(n)); }) };
}
function get(port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let text = '';
      res.setEncoding('latin1');
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}
const upgradeRequest = (path) => `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nOrigin: null\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`;
function rawUpgrade(port, path) {
  return new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1');
    let text = '';
    s.on('data', (d) => {
      text += d;
      if (/^HTTP\/1\.1 101/.test(text) && text.includes('\r\n\r\n') && !text.includes('echo:')) s.write('ping');
      if (text.includes('echo:ping') || !/^HTTP\/1\.1 101/.test(text)) { s.destroy(); resolve(text); }
    });
    s.on('error', () => resolve(text));
    s.write(upgradeRequest(path));
  });
}

test('proxy: an HTML page is sandboxed; scripts, bodies and redirects pass; cookies never do', async () => {
  const r = await rig();
  const base = previewPrefix(r.target, r.token);
  const page = await get(r.port, base, { headers: { cookie: 'worca=secret', 'sec-fetch-dest': 'iframe' } });
  assert.equal(page.status, 200);
  assert.equal(page.headers['referrer-policy'], 'same-origin');
  assert.equal((await get(r.port, `${base}rp`)).headers['referrer-policy'], 'same-origin', 'the upstream\'s own policy is replaced');
  assert.equal(page.headers['set-cookie'], undefined);
  assert.match(String(page.headers['content-security-policy']), /sandbox allow-scripts/);
  assert.equal(Number(page.headers['content-length']), Buffer.byteLength(page.text, 'latin1'));
  assert.equal(r.seen.at(-1).headers.cookie, undefined, 'Worca\'s cookie stays home');
  assert.equal(r.seen.at(-1).headers.host, `localhost:${r.target}`);
  const js = await get(r.port, `${base}main.js`, { headers: { origin: 'null' } });
  assert.equal(js.text, 'import "/dep.js";', 'not HTML: as sent (the import map moves it)');
  assert.equal(js.headers['access-control-allow-origin'], 'null', 'module scripts from the opaque page');
  const pre = await get(r.port, `${base}api`, { method: 'OPTIONS', headers: { origin: 'null', 'access-control-request-method': 'PUT', 'access-control-request-headers': 'x-a' } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers['access-control-allow-headers'], 'x-a');
  const posted = await get(r.port, `${base}api`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'hello' });
  assert.deepEqual(JSON.parse(posted.text), { echo: 'hello' });
  const moved = await get(r.port, `${base}moved`);
  assert.equal(moved.headers.location, base);
  const bare = await get(r.port, base.slice(0, -1) + '?a=1');
  assert.equal(bare.status, 308);
  assert.equal(bare.headers.location, `${base}?a=1`);
});

test('proxy refusals: unknown, expired or other-port tokens, ports outside the set, nothing listening', async () => {
  const r = await rig();
  const other = r.tokens.issue(r.target + 1);
  assert.match((await get(r.port, previewPrefix(r.target, 'x'.repeat(24)))).text, /"TOKEN_UNKNOWN"/);
  assert.match((await get(r.port, previewPrefix(r.target, other))).text, /"TOKEN_PORT"/);
  const elsewhere = r.tokens.issue(4999);
  const out = await get(r.port, previewPrefix(4999, elsewhere));
  assert.equal(out.status, 403);
  assert.match(out.text, /"PORT_NOT_ALLOWED"/);
  r.held.push(4999);
  const gone = await get(r.port, previewPrefix(4999, elsewhere));
  assert.equal(gone.status, 502);
  assert.match(gone.text, /"NOT_LISTENING"/);
  assert.equal((await get(r.port, '/preview/nope')).status, 404);
  assert.equal(r.seen.length, 0, 'not one request reached the dev server');
});

test('proxy: WebSocket upgrades (HMR) pipe both ways; a bad token or port is refused before any byte goes up', async () => {
  const r = await rig();
  const base = previewPrefix(r.target, r.token);
  const ok = await rawUpgrade(r.port, `${base}?token=hmr`);
  assert.match(ok, /^HTTP\/1\.1 101/);
  assert.doesNotMatch(ok, /Set-Cookie/i);
  assert.match(ok, /echo:ping/);
  const up = r.seen.at(-1);
  assert.equal(up.url, '/?token=hmr');
  assert.equal(up.headers.origin, `http://localhost:${r.target}`, 'Origin null becomes the app\'s own');
  const n = r.seen.length;
  assert.match(await rawUpgrade(r.port, previewPrefix(r.target, 'y'.repeat(24))), /^HTTP\/1\.1 403/);
  assert.match(await rawUpgrade(r.port, previewPrefix(4998, r.tokens.issue(4998))), /^HTTP\/1\.1 403/);
  assert.match(await rawUpgrade(r.port, '/preview/x/'), /^HTTP\/1\.1 404/);
  assert.equal(r.seen.length, n);
});

