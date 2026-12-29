import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { rm, realpath } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { spawnSync } from 'node:child_process';
import { _resetForTests, getDb } from '../src/core/db.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { withPortRangeNoOtherAppUses } from './helpers/own-port-range.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const ENV_KEYS = ['WORCA_HOME', 'HOME', 'USERPROFILE', 'WORCA_AGENT_USER', 'WORCA_AGENT_HOME'];
const prev = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const created = [];
const closers = [];
const JSONH = { 'Content-Type': 'application/json' };
const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
let homeDir, srv, port, base, repo, key, runId, upstream, upstreamPort;

const post = (p, body) => fetch(`${base}${p}`, { method: 'POST', headers: JSONH, body: JSON.stringify(body) });
const getJson = async (p) => (await fetch(`${base}${p}`)).json();
function raw(method, path, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path, method, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}
const DEV_SERVER = `import http from 'node:http';
import { createHash } from 'node:crypto';
const srv = http.createServer((q, s) => {
  if (q.url === '/framed') { s.writeHead(200, { 'content-type': 'text/html', 'x-frame-options': 'DENY' }); return s.end('<p>no</p>'); }
  s.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'sid=1' });
  s.end('<html><head></head><body><script type="module" src="/@vite/client"></script>cookie=' + (q.headers.cookie || '') + '</body></html>');
});
srv.on('upgrade', (q, sock) => {
  const accept = createHash('sha1').update(q.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + accept + '\\r\\n\\r\\n');
  sock.on('data', () => sock.write(Buffer.from([0x81, 0x02, 0x6f, 0x6b])));   // one text frame: "ok"
  sock.on('end', () => sock.destroy());
});
srv.listen(Number(process.env.PORT), '127.0.0.1');
`;

before(async () => {
  homeDir = tmpDir('worca-cc-apipreview-home-');
  Object.assign(process.env, { WORCA_HOME: homeDir, HOME: homeDir, USERPROFILE: homeDir });
  _resetForTests();
  repo = await realpath(templateRepo('apipreview', { branch: 'main', user: true, prefix: 'worca-cc-apipreview-',
    files: { 'README.md': '# hi\n', 'dev.mjs': DEV_SERVER, 'package.json': JSON.stringify({ scripts: { dev: 'node dev.mjs' } }) } }));
  created.push(repo);
  const { seedPipeline } = await import('./helpers/db-seed.mjs');
  const { addProject, worcaHome } = await import('../src/core/projects.mjs');
  await addProject({ name: basename(repo), path: repo });
  git(repo, ['branch', 'worca-cc/p']);
  const s = await seedPipeline(repo, { status: 'done', branch: { source: 'main', feature: 'worca-cc/p', runRootMode: 'detached', worktreeRemoved: true, branchKept: true } });
  getDb().prepare(`UPDATE pipelines SET branch = json_set(branch, '$.worktreeDir', ?) WHERE id = ?`).run(join(worcaHome(), 'runs', s.id, 'repos', s.key), s.id);
  ({ id: runId, key } = s);

  upstream = http.createServer((q, s2) => { s2.writeHead(200, { 'content-type': 'text/plain' }); if (q.method === 'POST') q.pipe(s2); else s2.end('hand-started'); });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  upstreamPort = upstream.address().port;
  closers.push(() => new Promise((r) => { upstream.closeAllConnections(); upstream.close(() => r()); }));

  const mod = await import('../ui/server.mjs');
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  port = srv.address().port;
  base = `http://127.0.0.1:${port}`;
});

after(async () => {
  for (const k of ['WORCA_AGENT_USER', 'WORCA_AGENT_HOME']) delete process.env[k];
  if (base) {
    for (const s of await getJson('/api/actions/running').catch(() => [])) await post(`/api/actions/instances/${encodeURIComponent(s.instanceId)}/stop`, {}).catch(() => {});
  }
  for (const c of closers.reverse()) await c();
  if (srv) await new Promise((r) => srv.close(r));
  _resetForTests();
  for (const k of ENV_KEYS) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; }
  await Promise.all([homeDir, ...created].filter(Boolean).map((d) => rm(d, { recursive: true, force: true, maxRetries: 3 })));
});

test('the proxy: a minted token opens the port; any other token, Host or address shape is refused', async () => {
  assert.equal((await post('/api/settings', { actions: { portLow: upstreamPort, portHigh: upstreamPort } })).status, 200);
  try {
    const { token, base: prefix } = await (await post('/api/preview/sessions', { port: upstreamPort })).json();
    assert.equal(prefix, `/preview/${upstreamPort}/${token}/`);
    const ok = await raw('GET', prefix, { origin: 'null', cookie: 'worca=1' });
    assert.equal(ok.status, 200);
    assert.equal(ok.text, 'hand-started');
    assert.match(String(ok.headers['content-security-policy']), /^sandbox allow-scripts/);
    const unknown = await raw('GET', `/preview/${upstreamPort}/${'z'.repeat(24)}/`);
    assert.equal(unknown.status, 403);
    assert.match(unknown.text, /"TOKEN_UNKNOWN"/);
    assert.match(String(unknown.headers['content-security-policy']), /^sandbox /, 'the proxy\'s own note pages are sandboxed too');
    assert.equal((await raw('GET', prefix, { host: 'evil.example' })).status, 403, 'DNS rebinding: Host is still checked');
    assert.equal((await raw('GET', `/preview/example.com/${token}/`)).status, 404, 'no host in the address');
    assert.equal((await raw('GET', `/preview/${upstreamPort}`)).status, 404);
  } finally {
    assert.equal((await post('/api/settings', { actions: { portLow: 4400, portHigh: 4499 } })).status, 200);
  }
  await withPortRangeNoOtherAppUses(post, async (p) => {
    const { token } = await (await post('/api/preview/sessions', { port: p })).json();
    assert.equal((await post('/api/preview/sessions', { port: upstreamPort })).status, 403, 'narrowed again: refused');
    const gone = await raw('GET', `/preview/${upstreamPort}/${token}/`);
    assert.equal(gone.status, 403, 'a token for another port');
  });
});

test('an upgrade to another path whose client resets mid-answer does not end Worca', async () => {
  const crashes = [];
  const onErr = (e) => crashes.push(e.code || e.message);
  process.on('uncaughtException', onErr);
  try {
    for (let i = 0; i < 20; i += 1) {
      await new Promise((resolve) => {
        const c = net.connect(port, '127.0.0.1', () => {
          c.write(`GET /other HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`);
          c.resetAndDestroy();
          resolve();
        });
        c.on('error', () => resolve());
      });
    }
    await new Promise((r) => setTimeout(r, 300));
  } finally { process.off('uncaughtException', onErr); }
  assert.deepEqual(crashes, [], 'an uncaught socket error ends the Worca process');
  assert.equal((await fetch(`${base}/api/health`)).status, 200, 'still serving');
});

