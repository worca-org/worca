import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { decideExtensionRequest, createExtensionPairing, TOKEN_PREFIX, PAIR_TTL_MS } from '../src/core/extension-pairing.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const CHROME = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
const FIREFOX = 'moz-extension://2f1c9a4e-0d4b-4bb3-9a55-6a1f0c3e7d21';
const store = (t = { v: 1_000_000 }) => {
  const dir = tmpDir('wx-pair-');
  const file = join(dir, 'extension-pairings.json');
  return { file, t, p: createExtensionPairing({ file: () => file, now: () => t.v }) };
};
const req = (method, path, headers = {}) => ({ method, path, headers: { host: '127.0.0.1:4317', ...headers } });

test('decide: no Origin + X-Worca-Extension is decided as that extension origin (allowlist, token, Host, remote mode)', () => {
  const verify = (o, t) => (o === CHROME && t === `${TOKEN_PREFIX}good` ? { id: 'ext_1' } : null);
  const opts = { remoteMode: false, verify };
  const x = (h = {}) => ({ 'x-worca-extension': CHROME, ...h });
  assert.deepEqual(decideExtensionRequest(req('GET', '/api/extension/hello', x()), opts), { kind: 'allow', origin: CHROME, extension: null });
  assert.equal(decideExtensionRequest(req('GET', '/api/ask/threads', x()), opts).code, 'extension-unpaired');
  const ok = decideExtensionRequest(req('GET', '/api/ask/threads', x({ authorization: `Bearer ${TOKEN_PREFIX}good` })), opts);
  assert.deepEqual([ok.kind, ok.origin, ok.extension.id], ['allow', CHROME, 'ext_1']);
  assert.equal(decideExtensionRequest(req('GET', '/api/settings', x({ authorization: `Bearer ${TOKEN_PREFIX}good` })), opts).code, 'extension-route');
  assert.equal(decideExtensionRequest(req('GET', '/api/ask/threads', x({ host: 'evil.example' })), opts).kind, 'pass');
  assert.equal(decideExtensionRequest(req('GET', '/api/extension/hello', x()), { remoteMode: true, verify }).code, 'extension-remote-mode');
  const other = 'chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba';
  assert.equal(decideExtensionRequest(req('GET', '/api/ask/threads', { 'x-worca-extension': other, authorization: `Bearer ${TOKEN_PREFIX}good` }), opts).code, 'extension-unpaired');
  assert.equal(decideExtensionRequest(req('GET', '/api/extension/hello', { 'x-worca-extension': 'http://127.0.0.1:4317' }), opts).kind, 'pass');
});

test('request → approve → poll delivers the token once; the store keeps only its hash at 0600', () => {
  const { p, file } = store();
  const r = p.request({ origin: CHROME, name: 'Worca for Chrome', browser: 'chrome' });
  assert.ok(r.ok);
  assert.equal(p.poll(r.requestId, { origin: CHROME, pollKey: r.pollKey }).body.status, 'pending');
  assert.equal(p.poll(r.requestId, { origin: FIREFOX, pollKey: r.pollKey }).status, 404);
  assert.equal(p.poll(r.requestId, { origin: CHROME, pollKey: 'wrong' }).status, 404);
  assert.ok(p.resolve(r.requestId, 'approve').ok);
  const got = p.poll(r.requestId, { origin: CHROME, pollKey: r.pollKey });
  assert.equal(got.body.status, 'approved');
  assert.ok(got.body.token.startsWith(TOKEN_PREFIX));
  assert.equal(p.poll(r.requestId, { origin: CHROME, pollKey: r.pollKey }).status, 404);
  const raw = readFileSync(file, 'utf8');
  assert.ok(!raw.includes(got.body.token));
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(p.verify(CHROME, got.body.token).id, got.body.id);
  assert.equal(p.verify(FIREFOX, got.body.token), null);
  assert.equal(p.verify(CHROME, `${TOKEN_PREFIX}nope`), null);
});

test('deny, expiry, re-pair rotation, revoke', () => {
  const { p, t, file } = store();
  const a = p.request({ origin: CHROME, name: 'A', browser: 'chrome' });
  p.resolve(a.requestId, 'deny');
  assert.equal(p.poll(a.requestId, { origin: CHROME, pollKey: a.pollKey }).body.status, 'denied');
  const b = p.request({ origin: CHROME, name: 'B', browser: 'chrome' });
  t.v += PAIR_TTL_MS + 1;
  assert.equal(p.poll(b.requestId, { origin: CHROME, pollKey: b.pollKey }).status, 410);
  assert.equal(p.resolve(b.requestId, 'approve').ok, false);
  const c = p.request({ origin: CHROME, name: 'C', browser: 'chrome' });
  assert.deepEqual(p.resolve(c.requestId, 'approve').replaced, []);
  const first = p.poll(c.requestId, { origin: CHROME, pollKey: c.pollKey }).body;
  const tok1 = first.token;
  const d = p.request({ origin: CHROME, name: 'C', browser: 'chrome' });
  assert.deepEqual(p.resolve(d.requestId, 'approve').replaced, [first.id]);
  const tok2 = p.poll(d.requestId, { origin: CHROME, pollKey: d.pollKey }).body;
  assert.equal(p.verify(CHROME, tok1), null);
  assert.equal(p.list().paired.length, 1);
  assert.ok(p.revoke(tok2.id));
  assert.equal(p.verify(CHROME, tok2.token), null);
  const e = p.request({ origin: CHROME, name: 'C', browser: 'chrome' });
  p.resolve(e.requestId, 'approve');
  const live = p.poll(e.requestId, { origin: CHROME, pollKey: e.pollKey }).body;
  const elsewhere = () => createExtensionPairing({ file: () => file, now: () => t.v });
  assert.equal(elsewhere().verify(CHROME, live.token).id, live.id);
  elsewhere().revoke(live.id);
  t.v += 86_400_000;
  p.verify(CHROME, live.token);
  assert.deepEqual([elsewhere().list().paired, elsewhere().verify(CHROME, live.token)], [[], null], 'a pairing revoked by another Worca process does not come back');
});

