import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER = join(dirname(fileURLToPath(import.meta.url)), '..', 'ui', 'server.mjs');
const LAN = Object.values(os.networkInterfaces()).flat()
  .find((i) => i && i.family === 'IPv4' && !i.internal)?.address;

const reachesItself = (addr) => new Promise((resolve) => {
  const srv = net.createServer((s) => { s.on('error', () => {}); s.end('ok'); }).listen(0, '0.0.0.0', () => {
    let over = false;
    const done = (ok) => { if (over) return; over = true; sock.destroy(); srv.close(); resolve(ok); };
    let got = '';
    const sock = net.connect(srv.address().port, addr);
    sock.setTimeout(3000, () => done(false));
    sock.on('data', (c) => { got += c; });
    sock.on('end', () => done(got === 'ok'));
    sock.on('error', () => done(false));
  });
});
const noLan = LAN ? false : 'no non-loopback IPv4 interface on this machine';
const skip = noLan || (!(await reachesItself(LAN)) && `this machine refuses its own connections through ${LAN} (endpoint security?)`);
if (process.env.CI && skip && !noLan) throw new Error(skip);

const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port: p } = s.address(); s.close(() => r(p)); }); });

let child, port, home, out = '';
before(async () => {
  if (noLan) return;
  port = await freePort();
  home = mkdtempSync(join(os.tmpdir(), 'worca-peer-guard-'));
  const base = Object.fromEntries(Object.entries(process.env)
    .filter(([k]) => !/^WORCA_(ALLOWED_HOSTS|CF_ACCESS_|IDENTITY_|INSECURE_NO_IDENTITY_CHECK|CONTAINER|DATA_DIR)/.test(k)));
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', SERVER], {
    env: { ...base, WORCA_MOCK: '1', WORCA_HOME: home, HOME: home, PORT: String(port), WORCA_HOST: '0.0.0.0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server did not start:\n${out}`)), 20_000);
    const onData = (c) => { out += c; if (/\] listening on /.test(out)) { clearTimeout(timer); resolve(); } };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`server exited ${code}:\n${out}`)); });
  });
});
after(() => {
  if (child && child.exitCode === null) child.kill('SIGKILL');
  if (home) rmSync(home, { recursive: true, force: true });
});

const get = (addr, path, headers = {}) => new Promise((resolve, reject) => {
  http.get({ host: addr, port, path, headers }, (res) => {
    let body = ''; res.on('data', (c) => { body += c; });
    res.on('end', () => resolve({ status: res.statusCode, body }));
  }).on('error', reject);
});

test('a network caller spoofing Host: localhost is refused, terminal included', { skip }, async () => {
  for (const path of ['/api/settings', '/api/terminal']) {
    const r = await get(LAN, path, { host: `localhost:${port}` });
    assert.equal(r.status, 403, `${path}: ${r.body}`);
  }
});

