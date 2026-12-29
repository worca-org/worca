import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { rmSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFakeE2b } from '../src/core/exec-env/e2b-fake.mjs';
import { e2bClient } from '../src/core/exec-env/backends/e2b.mjs';
import { ModelRelay } from '../src/core/exec-env/model-relay.mjs';
import { remoteModelRoute } from '../src/core/exec-env/relay-route.mjs';
import { checkRows } from './helpers/rows.mjs';
import { REMOVED } from '../src/broker/scrub.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const POSIX = { skip: process.platform === 'win32' ? 'e2b mode is POSIX-only' : false, timeout: 30_000 };
const SCRIPT = fileURLToPath(new URL('../src/core/exec-env/sandbox-relay.mjs', import.meta.url));
const SECRET = 'real-credential-0123456789';
const scratch = []; after(() => scratch.forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = (p) => { const d = tmpDir(p); scratch.push(d); return d; };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function stubUpstream(t, handler = (req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); }) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    const parts = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', () => { const body = Buffer.concat(parts); seen.push({ method: req.method, url: req.url, headers: req.headers, body }); handler(req, res, body); });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections(); srv.close(); });
  return { seen, url: `http://127.0.0.1:${srv.address().port}` };
}

async function startRelay(t, opts = {}, { network } = {}) {
  const sdk = createFakeE2b({ root: tmp('worca-relay-root-') });
  const real = e2bClient(sdk, { opts: {} }, { mock: true });
  const runs = [];
  const client = { ...real, run: (b, cmd, o) => { runs.push(o); return real.run(b, cmd, o); } };
  const box = await client.create({ environment: 'worca-agent', tags: {}, timeoutMs: 60_000, ...(network ? { network } : {}) });
  const scriptPath = join(box.pathPrefix, 'worca-relay.mjs');
  copyFileSync(SCRIPT, scriptPath);
  const logs = [];
  const relay = new ModelRelay({ log: (level, msg) => logs.push(`${level} ${msg}`), ...opts });
  const start = (o = {}) => relay.start({ client, box: box.box, scriptPath, ...o });
  await start();
  t.after(async () => { await relay.stop(); await sdk.Sandbox.kill(box.id); });
  return { relay, logs, runs, start, sdk };
}

const route = (upstream, extra = {}) => ({
  upstream, authHeaders: () => ({ authorization: `Bearer ${SECRET}` }), extraHeaders: {}, secrets: [SECRET], ...extra,
});
const post = (url, init = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' }, body: '{"model":"m"}', ...init });
const relayError = async (r, status) => {
  assert.equal(r.status, status);
  assert.match(r.headers.get('content-type'), /application\/json/);
  const j = await r.json();
  assert.equal(j.type, 'error'); assert.match(j.error.message, /^worca-relay: /);
  return j;
};
const rawRequest = (port, path, method = 'POST') => new Promise((resolveP, rejectP) => {
  const req = http.request({ host: '127.0.0.1', port, path, method, headers: { 'content-type': 'application/json' } }, (res) => {
    const parts = []; res.on('data', (c) => parts.push(c)); res.on('end', () => resolveP({ status: res.statusCode, body: Buffer.concat(parts).toString('utf8') }));
  });
  req.on('error', rejectP); req.end('{}');
});

test('refuses other paths and methods', POSIX, async (t) => {
  const up = await stubUpstream(t);
  const { relay, logs } = await startRelay(t);
  const { id, baseUrl } = relay.addRoute(route(up.url));
  const port = new URL(baseUrl).port;
  await relayError(await fetch(`${baseUrl}/v1/models`), 403);
  await relayError(await post(`${baseUrl}/v1/files`), 403);
  await relayError(await fetch(`${baseUrl}/v1/messages`), 403);
  for (const p of [`/r/${id}/../internal/tokens`, `/r/${id}/v1/messages/../../internal/tokens`, `/r/${id}/v1/%2e%2e/internal`,
    `/r/${id}/v1/messages%2f..%2finternal`, `/r/${id}/v1/messages?x=..`]) {
    const r = await rawRequest(port, p);
    assert.equal(r.status, 403, p); assert.match(JSON.parse(r.body).error.message, /^worca-relay: /);
  }
  assert.equal(up.seen.length, 0);
  assert.ok(logs.some((l) => l.includes('/v1/models') && l.includes('403')), 'refusals are logged');
  assert.ok(!logs.some((l) => l.includes(id)), 'the route id is never logged');
});

test('upstream redirect → 502, not followed', POSIX, async (t) => {
  const up = await stubUpstream(t, (req, res) => { res.writeHead(302, { location: '/elsewhere' }); res.end(); });
  const { relay } = await startRelay(t);
  const { baseUrl } = relay.addRoute(route(up.url));
  const j = await relayError(await post(`${baseUrl}/v1/messages`), 502);
  assert.match(j.error.message, /redirected/);
  assert.equal(up.seen.length, 1);
});


async function fakeRelay(opts = {}) {
  let onStdout = null; const sent = []; let gate = null; let open = null; let failNext = false;
  const handle = { wait: () => new Promise(() => {}), kill: async () => true, sendStdin: async (d) => {
    if (failNext) { failNext = false; throw new Error('EPIPE'); }
    sent.push(d); if (gate) await gate;
  } };
  const client = { run: async (box, cmd, o) => { onStdout = o.onStdout; setImmediate(() => onStdout('{"t":"ready","port":4999}\n')); return handle; } };
  const logs = [];
  const relay = new ModelRelay({ log: (level, msg) => logs.push(`${level} ${msg}`), ...opts });
  const start = () => relay.start({ client, box: {}, scriptPath: '/x/relay.mjs' });
  await start();
  return {
    relay, sent, logs, start,
    req: (id, routeId, body = '') => onStdout(`${JSON.stringify({ t: 'req', id, method: 'POST', path: `/r/${routeId}/v1/messages`, headers: {}, b64: Buffer.from(body).toString('base64') })}\n`),
    raw: (text) => onStdout(text),
    hold: () => { gate = new Promise((r) => { open = r; }); },
    release: () => { gate = null; open?.(); },
    fail: () => { failNext = true; },
  };
}
const framesOf = (sent) => sent.join('').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const bodyOf = (frames, id) => Buffer.concat(frames.filter((f) => f.id === id && f.t === 'data').map((f) => Buffer.from(f.b64, 'base64'))).toString();
const ended = (sent, id) => framesOf(sent).some((f) => f.id === id && f.t === 'end');

test('a reply on one route is scrubbed of every route\'s credential: body split across chunks, error body and headers', async () => {
  const OTHER = 'other-route-key-9876543210';
  const LATER = 'rotated-route-key-5555555555';
  let status = 200;
  const fetchImpl = async () => {
    const enc = new TextEncoder();
    const parts = [`a ${OTHER.slice(0, 10)}`, `${OTHER.slice(10)} b ${LATER} c`];
    const body = status === 200
      ? new ReadableStream({ start(ctl) { for (const p of parts) ctl.enqueue(enc.encode(p)); ctl.close(); } })
      : `bad ${OTHER} and ${LATER}`;
    return new Response(body, { status, headers: { 'content-type': 'text/plain', 'request-id': `req-${OTHER}` } });
  };
  const { relay, sent, req } = await fakeRelay({ fetchImpl });
  const { id } = relay.addRoute(route('http://a.invalid'));
  const b = relay.addRoute(route('http://b.invalid', { secrets: [OTHER] }));
  relay.addRoute(route('http://c.invalid', { secrets: [LATER] }));
  relay.removeRoute(b.id);
  req(1, id);
  for (let i = 0; !ended(sent, 1) && i < 200; i++) await pause(5);
  status = 401;
  req(2, id);
  for (let i = 0; !ended(sent, 2) && i < 200; i++) await pause(5);
  const frames = framesOf(sent);
  assert.equal(bodyOf(frames, 1), `a ${REMOVED} b ${REMOVED} c`);
  assert.equal(bodyOf(frames, 2), `bad ${REMOVED} and ${REMOVED}`);
  for (const h of frames.filter((f) => f.t === 'head')) assert.equal(h.headers['request-id'], undefined);
  assert.ok(!sent.join('').includes(OTHER) && !sent.join('').includes(LATER));
  await relay.stop();
});

const GW = 'https://gw.example/v1';
const LIKE = 'https://api.anthropic.com.gw.example';
const BROKER = 'http://broker:8080/p/anthropic';
const BRIDGE = 'http://127.0.0.1:4555/m/openai-gpt';
const OAUTH = { CLAUDE_CODE_OAUTH_TOKEN: 'server-oauth' };
const SERVER = { ...OAUTH, ANTHROPIC_API_KEY: 'server-key' };
const at = (url) => ({ ANTHROPIC_BASE_URL: url });
const SIGNED = [
  ['Anthropic, a subscription token', {}, null, SERVER, 'https://api.anthropic.com', { authorization: 'Bearer server-oauth' }],
  ['Anthropic, a key', {}, null, { ANTHROPIC_API_KEY: 'server-key' }, 'https://api.anthropic.com', { 'x-api-key': 'server-key' }],
  ['a gateway with its own token', at(GW), { ...at(GW), ANTHROPIC_AUTH_TOKEN: 'own' }, SERVER, GW, { authorization: 'Bearer own' }],
  ['a gateway with its own key', at(GW), { ...at(GW), ANTHROPIC_API_KEY: 'own' }, SERVER, GW, { 'x-api-key': 'own' }],
  ['a gateway without a key', at(GW), at(GW), SERVER, GW, {}],
  ['a name that only begins like Anthropic', at(LIKE), null, SERVER, LIKE, {}],
  ['the gateway of the server', at(GW), null, { ...SERVER, ...at(GW) }, GW, { 'x-api-key': 'server-key' }],
  ['a model at the address of that gateway', at(GW), at(GW), { ...SERVER, ...at(GW) }, GW, {}],
  ['the broker', at(BROKER), { ...at(BROKER), ANTHROPIC_AUTH_TOKEN: 'wbt_abc' }, SERVER, BROKER, { authorization: 'Bearer wbt_abc' }],
  ['the bridge', at(BRIDGE), { ANTHROPIC_AUTH_TOKEN: 'bridge' }, SERVER, BRIDGE, { authorization: 'Bearer bridge' }],
];
const HIDDEN = 'hidden-value';
const REFUSED = [
  ...['BEDROCK', 'VERTEX', 'FOUNDRY'].map((x) => [x, { [`CLAUDE_CODE_USE_${x}`]: '1' }, null, SERVER]),
  ['no key at all', {}, null, {}],
  ['the gateway of the server without a key for it', at(GW), null, { ...OAUTH, ...at(GW) }],
  ['a bad address', at('not a url'), null, SERVER],
  ['a login in the address', at(`https://u:${HIDDEN}@gw.example`), null, SERVER],
  ['a key in the address', at(`${GW}?key=${HIDDEN}`), null, SERVER],
  ...['Authorization', 'x-api-key', 'Host', 'Proxy-Authorization'].map((h) => [`a header that sets ${h}`, { ANTHROPIC_CUSTOM_HEADERS: `${h}: ${HIDDEN}` }, null, SERVER]),
  ['another secret in the settings of the model', {}, { my_gateway_token: HIDDEN }, SERVER],
  ['a vault reference nobody resolved', {}, { ANTHROPIC_API_KEY: `worca:vault:v1:${HIDDEN}AAAAAAAAAA` }, SERVER],
];

test('each model call of a sandbox is signed with the key of its own address, or refused without naming a value', async () => {
  const routeOf = ([, spawnEnv, modelEnv, serverEnv]) => remoteModelRoute({ spawnEnv, modelEnv, serverEnv, label: 'sandbox' });
  await checkRows([
    ...SIGNED.map((row) => ({ name: row[0], run: () => {
      const r = routeOf(row);
      const { 'anthropic-beta': beta, ...auth } = r.authHeaders({});
      assert.deepEqual([r.upstream, auth, r.signed], [row[4], row[5], Object.keys(row[5]).length > 0]);
    } })),
    ...REFUSED.map((row) => ({ name: row[0], run: () => assert.throws(() => routeOf(row), (e) => e.errorClass === 'config' && !/hidden-value|server-(oauth|key)/.test(e.message)) })),
  ]);
});
