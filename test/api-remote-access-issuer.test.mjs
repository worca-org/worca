import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocket } from 'ws';

import { useTempHome } from './helpers/temp-home.mjs';
import { WS_TOKEN_EXPIRED } from '../ui/server/token-expiry.mjs';
import { ISSUER, JWKS_URL, INSTANCE_HOST, makeIssuerKey, signIssuerJwt, jwksFetch } from './helpers/issuer-jwt.mjs';

useTempHome(after);

const key = makeIssuerKey();
const fakeJwks = jwksFetch({ keys: [key] });
const realFetch = globalThis.fetch;
const ENV = {
  WORCA_MOCK: '1',
  WORCA_ALLOWED_HOSTS: INSTANCE_HOST,
  WORCA_IDENTITY_ISSUER: ISSUER,
  WORCA_IDENTITY_JWKS_URL: JWKS_URL,
  WORCA_IDENTITY_AUDIENCE: INSTANCE_HOST,
};
let srv, port;

before(async () => {
  Object.assign(process.env, ENV);
  globalThis.fetch = (url, opts) => (String(url) === JWKS_URL ? fakeJwks(url) : realFetch(url, opts));
  srv = (await import('../ui/server.mjs')).server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  port = srv.address().port;
});

after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  globalThis.fetch = realFetch;
  for (const k of Object.keys(ENV)) delete process.env[k];
});

function get(path, headers = {}) {
  return new Promise((res, rej) => {
    const r = http.request({ host: '127.0.0.1', port, path, headers: { host: INSTANCE_HOST, ...headers } }, (resp) => {
      let body = '';
      resp.setEncoding('utf8');
      resp.on('data', (c) => { body += c; });
      resp.on('end', () => res({ status: resp.statusCode, body: body ? JSON.parse(body) : null }));
    });
    r.on('error', rej);
    r.end();
  });
}
const withToken = (claims) => ({ 'x-worca-identity': signIssuerJwt(key, claims) });

test('refused: a token of another instance or issuer, an expired one, one not valid yet, a Cloudflare Access header', async () => {
  const now = Math.floor(Date.now() / 1000);
  assert.equal((await get('/api/projects', withToken())).status, 200);
  for (const claims of [{ aud: 'sibling.example.run' }, { aud: undefined }, { iss: 'https://other.example.dev' }, { iss: undefined },
    { exp: now - 300 }, { exp: undefined }, { nbf: now + 300 }]) {
    assert.equal((await get('/api/projects', withToken(claims))).status, 401, JSON.stringify(claims));
  }
  assert.equal((await get('/api/projects', { 'cf-access-jwt-assertion': signIssuerJwt(key) })).status, 401);
});

function wsOpen(headers) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    ws.on('open', () => resolve({ ws }));
    ws.on('unexpected-response', (_req, resp) => { resolve({ status: resp.statusCode }); resp.resume(); });
    ws.on('error', () => resolve({ status: 'error' }));
  });
}

test('the server closes the socket with 4001 when its token expires', async () => {
  const exp = Math.floor(Date.now() / 1000) + 2;
  const { ws } = await wsOpen({ host: INSTANCE_HOST, origin: `https://${INSTANCE_HOST}`, ...withToken({ exp }) });
  assert.ok(ws);
  const started = Date.now();
  const code = await new Promise((resolve) => ws.on('close', (c) => resolve(c)));
  assert.equal(code, WS_TOKEN_EXPIRED);
  assert.equal(code, 4001);
  assert.ok(Date.now() - started < 4000, 'closed around the expiry, not later');
});

