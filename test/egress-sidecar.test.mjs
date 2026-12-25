// test/egress-sidecar.test.mjs — the egress sidecar that holds the corporate proxy login (`worca egress`,
// src/egress/main.mjs; #1619): it relays AND logs in to the corporate proxy, its internal API is behind the
// shared secret and write-only, a login is bound to the proxy it was saved for, and an operator's login file
// turns every write off. Real sockets against the fake NTLM proxy; no Docker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs, { statSync, writeFileSync, readFileSync, existsSync, rmSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { startFakeUpstream } from './helpers/fake-upstream-proxy.mjs';
import { startSidecar, echoOrigin, connectVia, until, SECRET } from './helpers/egress-sidecar.mjs';
import { callSidecar } from '../src/core/egress-sidecar-client.mjs';
import { readSidecarConfig } from '../src/egress/main.mjs';
import { createLoginSource, createSettingsSource } from '../src/egress/store.mjs';
import { failRenameSyncOnce, patchFs } from './helpers/fs-gate.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const HASH = 'a4f49c406510bdcab6824ee7c30fd852';   // NT hash of "Password", the fake's password
const LOGIN = { domain: 'Domain', user: 'User', password: 'Password' };
const assertNoSecret = (v) => { const t = JSON.stringify(v); assert.ok(!t.includes(HASH) && !t.includes('Password'), `a secret leaked: ${t}`); };

async function rig({ scheme = 'ntlm', env = {}, creds = '' } = {}) {
  const origin = await echoOrigin();
  const fake = await startFakeUpstream({ scheme, originPort: origin.port });
  const s = await startSidecar({ HTTPS_PROXY: fake.url(creds), ...env });
  return { origin, fake, s, close: async () => { await s.close(); await fake.close(); await origin.close(); } };
}

/** A rig whose sidecar goes by its settings file to `other`, not to the proxy of the environment (`fake`). `look`: the
 *  sidecar's own poll, `times` times; what it finds counts from the second look on. */
async function setByFile(t, { login = LOGIN } = {}) {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const r = await rig();
  const other = await startFakeUpstream({ originPort: r.origin.port });
  const [settings, saved] = ['proxy-settings.json', 'proxy-login.json'].map((name) => join(r.s.dataDir, name));
  const look = (times = 2) => { for (let i = 0; i < times; i++) t.mock.timers.tick(50); };
  t.after(async () => { await other.close(); await r.close(); });
  assert.equal((await r.s.api('PUT', '/v1/settings', { networkProxy: { upstream: `127.0.0.1:${other.port}` } })).status, 200);
  assert.equal((await r.s.api('POST', '/v1/login', login)).status, 200);
  look(3);
  return { ...r, other, settings, login: saved, look, connect: () => connectVia(r.s.proxyPort, 'origin.acme.invalid:443') };
}

test('the sidecar logs in with the saved login: a CONNECT reaches a host only the corporate proxy can reach', async () => {
  const r = await rig();
  try {
    // Before any login the corporate proxy asks for one, and the sidecar says so.
    const before = await connectVia(r.s.proxyPort, 'origin.acme.invalid:443');
    assert.match(before, /^HTTP\/1\.1 407/);
    assert.match(before, /x-worca-proxy: needs-login/i);
    const saved = await r.s.api('POST', '/v1/login', LOGIN);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.state, 'ready');
    assert.equal(saved.body.login.label, 'Domain\\User');
    assert.equal(saved.body.loginBoundTo, `127.0.0.1:${r.fake.port}`);
    assertNoSecret(saved.body);
    await until(async () => /echo:ping/.test(await connectVia(r.s.proxyPort, 'origin.acme.invalid:443')));
    assert.ok(r.fake.stats.type3 >= 1, 'an NTLMv2 Type 3 went to the corporate proxy');
    // The file: the proxy-credentials record and guards, plus the proxy it is bound to.
    const file = join(r.s.dataDir, 'proxy-login.json');
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const rec = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(rec.ntHash, HASH);
    assert.equal(rec.upstream, `127.0.0.1:${r.fake.port}`);
    assertNoSecret(r.s.logs);
  } finally { await r.close(); }
});

test('plain HTTP goes through the corporate proxy with the login too', async () => {
  const r = await rig();
  try {
    assert.equal((await r.s.api('POST', '/v1/login', LOGIN)).status, 200);
    const body = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: r.s.proxyPort, method: 'GET', path: 'http://intranet.acme.invalid/x', agent: false }, (res) => {
        let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => resolve(`${res.statusCode} ${t}`));
      });
      req.on('error', reject); req.end();
    });
    assert.equal(body, '200 upstream relayed GET http://intranet.acme.invalid/x');
    assert.ok(r.fake.stats.type3 >= 1);
  } finally { await r.close(); }
});

test('a Basic login in the sidecar\'s HTTPS_PROXY (from .env) is used by the sidecar alone', async () => {
  const r = await rig({ scheme: 'basic', creds: 'Domain%5CUser:Password@', env: {} });
  try {
    // auth unset and the URL carries the login: the sidecar falls back to Basic as the URL's clients did.
    await until(async () => /echo:ping/.test(await connectVia(r.s.proxyPort, 'origin.acme.invalid:443')));
    assert.ok(r.fake.stats.basic >= 1);
    const st = await r.s.api('GET', '/v1/status');
    assertNoSecret(st.body);
  } finally { await r.close(); }
});

test('the API: the shared secret, constant answers without it, JSON only, strict fields, write-only', async () => {
  const r = await rig();
  try {
    const url = `http://127.0.0.1:${r.s.apiPort}`;
    assert.equal((await fetch(`${url}/healthz`)).status, 200);
    assert.equal((await fetch(`${url}/v1/status`)).status, 401);
    assert.equal((await fetch(`${url}/v1/status`, { headers: { authorization: `Bearer ${'x'.repeat(48)}` } })).status, 401);
    assert.equal((await fetch(`${url}/v1/status`, { headers: { authorization: `Bearer ${SECRET}x` } })).status, 401);
    await assert.rejects(callSidecar({ url, secret: 'w'.repeat(48) }, 'GET', '/v1/status'), /refused the shared secret/);
    const auth = { authorization: `Bearer ${SECRET}` };
    assert.equal((await fetch(`${url}/v1/login`, { method: 'POST', headers: { ...auth, 'content-type': 'text/plain' }, body: '{}' })).status, 415);
    assert.equal((await fetch(`${url}/v1/nope`, { headers: auth })).status, 404);
    assert.equal((await r.s.api('POST', '/v1/login', { ...LOGIN, extra: 1 })).status, 400);
    assert.equal((await r.s.api('POST', '/v1/login', { user: 'Domain\\User', ntHash: 'zz' })).status, 400);
    assert.equal((await r.s.api('POST', '/v1/login', { user: 'Domain\\User', password: 'Password', ntHash: HASH })).status, 400);
    assert.equal((await r.s.api('PUT', '/v1/settings', { networkProxy: { fixedPort: 3128 } })).status, 400);
    assert.equal((await r.s.api('PUT', '/v1/settings', { networkProxy: { upstream: 'http://jdoe:pw@proxy.acme.example:8080' } })).status, 400);
    assert.equal((await r.s.api('PUT', '/v1/settings', { networkProxy: { auth: 'kerberos' } })).status, 400);
    // A hash login (a login moved out of a box) works the same and is never shown again.
    const h = await r.s.api('POST', '/v1/login', { user: 'Domain\\User', ntHash: HASH });
    assert.equal(h.status, 200);
    for (const p of ['/v1/status', '/v1/settings']) assertNoSecret((await r.s.api('GET', p)).body);
    const t = await r.s.api('POST', '/v1/test', {});
    assert.equal(t.status, 200);
    assert.equal(t.body.usedSavedLogin, true);
    assertNoSecret(t.body);
    const out = await r.s.api('POST', '/v1/logout', {});
    assert.equal(out.body.deleted, true);
    assert.equal(out.body.login, null);
    assert.equal(existsSync(join(r.s.dataDir, 'proxy-login.json')), false);
  } finally { await r.close(); }
});

test('bound to its proxy: a new host or port deletes the login, and the saved login never goes to a candidate proxy', async () => {
  const r = await rig();
  const other = await startFakeUpstream({ originPort: r.origin.port });
  try {
    assert.equal((await r.s.api('POST', '/v1/login', LOGIN)).status, 200);
    // A test against another proxy: the saved login stays home (no Type 3 there), a typed login may go.
    const t = await r.s.api('POST', '/v1/test', { networkProxy: { upstream: `127.0.0.1:${other.port}` } });
    assert.equal(t.status, 200);
    assert.equal(t.body.usedSavedLogin, false);
    assert.equal(other.stats.type3, 0, 'the saved login never reached the candidate proxy');
    const typed = await r.s.api('POST', '/v1/test', { networkProxy: { upstream: `127.0.0.1:${other.port}` }, login: LOGIN });
    assert.equal(typed.body.ok, true, JSON.stringify(typed.body));
    assert.equal(existsSync(join(r.s.dataDir, 'proxy-login.json')), true, 'a test writes nothing');
    // Saving the other proxy deletes the login before it is used there.
    const put = await r.s.api('PUT', '/v1/settings', { networkProxy: { upstream: `127.0.0.1:${other.port}` } });
    assert.equal(put.status, 200, JSON.stringify(put.body));
    assert.equal(put.body.loginDropped, true);
    assert.equal(put.body.status.login, null);
    assert.equal(existsSync(join(r.s.dataDir, 'proxy-login.json')), false);
    // A timeout change keeps it.
    assert.equal((await r.s.api('POST', '/v1/login', LOGIN)).status, 200);
    const keep = await r.s.api('PUT', '/v1/settings', { networkProxy: { timeouts: { authMs: 20_000 } } });
    assert.equal(keep.body.loginDropped, false);
    assert.equal(keep.body.status.login.label, 'Domain\\User');
    // A file bound to another proxy (a changed HTTPS_PROXY in .env) is deleted at read, never sent.
    const file = join(r.s.dataDir, 'proxy-login.json');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), upstream: 'proxy.acme.example:8080' }), { mode: 0o600 });
    const st = await r.s.api('GET', '/v1/status');
    assert.equal(st.body.login, null);
    assert.equal(existsSync(file), false);
    assert.ok(r.s.logs.some((l) => /was for proxy\.acme\.example:8080.*deleted/.test(l)));
  } finally { await other.close(); await r.close(); }
});

test('a settings file that cannot be read: a running sidecar goes on with its proxy and its login, and nothing is saved until it is corrected', async (t) => {
  const { s, fake, other, settings, login, look, connect } = await setByFile(t);
  const [good, saved, lines, connector] = [readFileSync(settings, 'utf8'), readFileSync(login, 'utf8'), s.logs.length, s.side.connector()];
  const damaged = good.slice(0, -4);
  writeFileSync(settings, damaged);
  look(4);
  assert.equal(s.logs.length, lines + 1, 'said once');
  assert.match(s.logs.at(-1), /^Corporate proxy: \S*proxy-settings\.json is not valid JSON/);
  const st = await s.api('GET', '/v1/status');
  assert.match(st.body.warnings[0], /proxy-settings\.json is not valid JSON/);
  assert.deepEqual([st.body.state, st.body.upstream, st.body.login.label], ['ready', `127.0.0.1:${other.port}`, 'Domain\\User'], 'what is in use is shown');
  assert.deepEqual((await s.api('GET', '/v1/settings')).body.networkProxy, JSON.parse(good));
  assert.equal((await s.api('POST', '/v1/test', {})).body.upstream, `127.0.0.1:${other.port}`);
  assert.equal(s.side.connector(), connector);
  assert.match(await connect(), /echo:ping/);

  const put = await s.api('PUT', '/v1/settings', { networkProxy: { auth: 'ntlm' } });
  assert.deepEqual([put.status, put.body.code], [409, 'JSON_UNREADABLE']);
  assert.match(put.body.error, /proxy-settings\.json is not valid JSON.*does not write over it/);
  const second = await s.api('POST', '/v1/login', { ...LOGIN, user: 'Domain\\Second' });
  assert.deepEqual([second.status, second.body.code], [409, 'JSON_UNREADABLE'], 'which proxy a login typed now is for is not known');
  assert.deepEqual([readFileSync(settings, 'utf8'), readFileSync(login, 'utf8')], [damaged, saved]);

  writeFileSync(settings, JSON.stringify({ ...JSON.parse(good), timeouts: { authMs: 20_000 } }));
  look();
  assert.deepEqual((await s.api('GET', '/v1/status')).body.warnings, []);
  assert.notEqual(s.side.connector(), connector, 'corrected by hand, the file counts without a restart');
  assert.match(await connect(), /echo:ping/);
  assert.equal(readFileSync(login, 'utf8'), saved);
  assert.equal(fake.stats.sockets, 0, 'nothing went to the proxy of the environment');

  writeFileSync(settings, JSON.stringify({ upstream: `127.0.0.1:${fake.port}` }));
  look();
  assert.equal(existsSync(login), false, 'another proxy really set by hand ends the login, as Save does');
  assert.equal(s.side.connector().status().upstream, `127.0.0.1:${fake.port}`);
});

test('a settings file that cannot be read, then a refused login and a logout: the sidecar stays with its proxy', async (t) => {
  const { s, fake, other, settings, login, look, connect } = await setByFile(t, { login: { ...LOGIN, password: 'wrong' } });
  const upstream = `127.0.0.1:${other.port}`;
  writeFileSync(settings, readFileSync(settings, 'utf8').slice(0, -4));
  look();
  assert.match(await connect(), /^HTTP\/1\.1 407 /);
  await until(() => !!JSON.parse(readFileSync(login, 'utf8')).rejected);
  look();   // the login file changed: the sidecar takes it in
  assert.match(await connect(), /^HTTP\/1\.1 407 [\s\S]*x-worca-proxy: needs-login/);
  assert.equal(s.side.connector().status().upstream, upstream);
  assert.equal(other.stats.type3, 1, 'the refused login is not sent again');
  const out = await s.api('POST', '/v1/logout', {});
  assert.deepEqual([out.status, out.body.deleted, out.body.upstream, out.body.state], [200, true, upstream, 'no-login']);
  const before = other.stats.sockets;
  await connect();
  assert.equal(other.stats.sockets, before + 1);
  assert.equal(fake.stats.sockets, 0, 'nothing went to the proxy of the environment');
});

/** What an editor leaves for a moment while it saves the settings file. */
const GAPS = Object.entries({ empty: (file) => writeFileSync(file, ''), away: (file) => rmSync(file) });

test('a settings file that is empty or away for a moment costs neither the login nor the connection, whatever happens in that moment', async (t) => {
  const { s, settings, login, look } = await setByFile(t);
  const [good, saved, connector] = [readFileSync(settings, 'utf8'), readFileSync(login, 'utf8'), s.side.connector()];
  const moments = {
    'the poll': () => look(1),
    'a status': () => s.api('GET', '/v1/status'),
    'a test': () => s.api('POST', '/v1/test', {}),
    'a change of the login file': () => { writeFileSync(login, saved); look(1); },
  };
  for (const [gap, make] of GAPS) {
    for (const [what, happens] of Object.entries(moments)) {
      make(settings);
      await happens();
      writeFileSync(settings, good);
      look();
      assert.equal(existsSync(login) && readFileSync(login, 'utf8'), saved, `${what}, the file ${gap}`);
      assert.equal(s.side.connector(), connector, `${what}, the file ${gap}`);
    }
  }
});

test('a settings file that is empty or away each time the sidecar looks, and whole in between, costs neither the login nor the connection', async (t) => {
  const { s, settings, login, look } = await setByFile(t);
  const [good, saved, connector] = [readFileSync(settings, 'utf8'), readFileSync(login, 'utf8'), s.side.connector()];
  // Without a time of its own, as when it is away or on a file system that keeps whole seconds, two looks may meet two moments.
  for (const [gap, [make, times]] of Object.entries({
    'empty, saved every second': [(second) => { writeFileSync(settings, ''); utimesSync(settings, second, second); }, 6],
    'empty, saved twice in one second': [() => { writeFileSync(settings, ''); utimesSync(settings, 7, 7); }, 2],
    away: [() => rmSync(settings), 2],
  })) {
    for (let i = 1; i <= times; i++) { make(i); look(1); writeFileSync(settings, good); }
    look();
    assert.equal(existsSync(login) && readFileSync(login, 'utf8'), saved, gap);
    assert.equal(s.side.connector(), connector, gap);
  }
  // An edit counts after two looks, also when the file's time does not show it.
  const { mtime } = statSync(settings);
  writeFileSync(settings, JSON.stringify({ ...JSON.parse(good), timeouts: { authMs: 20_000 } }));
  utimesSync(settings, mtime, mtime);
  look();
  assert.deepEqual((await s.api('GET', '/v1/settings')).body.networkProxy.timeouts, { authMs: 20_000 });
  // Empty for good, it is no settings any more.
  writeFileSync(settings, '');
  look(3);
  assert.equal(existsSync(login), false);
});

test('what a login or a Save starts from: the settings file as it is, read again after a moment when it holds nothing', async () => {
  const dataDir = tmpDir('worca-egress-');
  const settings = join(dataDir, 'proxy-settings.json');
  const good = { upstream: 'http://proxy.acme.example:8080' };
  writeFileSync(settings, JSON.stringify(good));
  const source = createSettingsSource({ dataDir, waitMs: 1 });
  for (const [gap, make] of GAPS) {
    make(settings);
    const got = source.toChange();
    writeFileSync(settings, JSON.stringify(good));
    assert.deepEqual(await got, good, `${gap} for a moment`);
    make(settings);
    assert.deepEqual([await source.toChange(), source.current()], [{}, {}], `${gap} for good`);
    writeFileSync(settings, JSON.stringify(good));
    assert.deepEqual([await source.toChange(), source.current()], [good, good], 'there again');
  }
  await withFailingReads(settings, (n) => n <= 2, async () => assert.deepEqual(await source.toChange(), good, 'away for two moments, whole in between'), 'ENOENT');
});

test('a login or a Save right after a change by hand is for what the file says now', async (t) => {
  const { s, fake, other, settings, login, look, connect } = await setByFile(t);
  const [byEnv, byFile] = [`127.0.0.1:${fake.port}`, `127.0.0.1:${other.port}`];
  const [good, saved, sent] = [readFileSync(settings, 'utf8'), readFileSync(login, 'utf8'), other.stats.type3];

  // To another proxy and, with a Save, back at once: the login saved for the first one is still for it.
  writeFileSync(settings, JSON.stringify({ upstream: byEnv }));
  const back = await s.api('PUT', '/v1/settings', { networkProxy: { upstream: byFile } });
  assert.deepEqual([back.status, back.body.loginDropped, back.body.status.login.label], [200, false, 'Domain\\User']);
  assert.equal(readFileSync(login, 'utf8'), saved);

  writeFileSync(settings, '{}');
  const put = await s.api('PUT', '/v1/settings', { networkProxy: { timeouts: { authMs: 20_000 } } });
  assert.deepEqual([put.status, put.body.networkProxy, put.body.loginDropped], [200, { timeouts: { authMs: 20_000 } }, true], 'the emptied file is not filled again');

  writeFileSync(settings, good);
  look();
  rmSync(settings);
  assert.equal((await s.api('POST', '/v1/login', LOGIN)).body.loginBoundTo, byEnv, 'a removed file: the login is for the proxy of the environment');
  assert.match(await connect(), /echo:ping/);
  look(3);
  assert.equal(existsSync(login), true);

  writeFileSync(settings, good);
  assert.equal((await s.api('POST', '/v1/login', LOGIN)).body.loginBoundTo, byFile);
  look(3);
  assert.equal(existsSync(login), true);
  assert.equal(other.stats.type3, sent, 'no login for the proxy of the environment went to the other one');
  assert.match(await connect(), /echo:ping/);
});

test('a login put in place right after the settings it is for is kept and used, though it is found first', async (t) => {
  const { s, fake, settings, login, look, connect } = await setByFile(t);
  const upstream = `127.0.0.1:${fake.port}`;
  writeFileSync(settings, JSON.stringify({ upstream }));
  writeFileSync(login, JSON.stringify({ ...JSON.parse(readFileSync(login, 'utf8')), id: 'b2', upstream }));
  look(1);
  assert.equal((await s.api('GET', '/v1/status')).body.login, null, 'not sent to the proxy still in use');
  look(1);
  assert.equal((await s.api('GET', '/v1/status')).body.login.id, 'b2');
  assert.equal(s.side.connector().status().upstream, upstream);
  assert.match(await connect(), /echo:ping/);
});

test('a slip in the proxy of the settings file is a damaged file, not a file without a proxy', async (t) => {
  const { s, fake, settings, login, look, connect } = await setByFile(t);
  const [saved, connector] = [readFileSync(login, 'utf8'), s.side.connector()];
  for (const upstream of ['http://127.0.0.1:808080', 'https://127.0.0.1:8080', 8080]) {
    writeFileSync(settings, JSON.stringify({ upstream }));
    look();
    assert.match((await s.api('GET', '/v1/status')).body.warnings[0], /proxy-settings\.json names a proxy that cannot be used/, String(upstream));
    assert.equal((await s.api('PUT', '/v1/settings', { networkProxy: { auth: 'ntlm' } })).status, 409);
    assert.equal(readFileSync(login, 'utf8'), saved);
    assert.equal(s.side.connector(), connector);
  }
  assert.match(await connect(), /echo:ping/);
  assert.equal(fake.stats.sockets, 0);
  for (const off of [{ enabled: false, upstream: 'http://127.0.0.1:808080' }, { enabled: false }]) {
    writeFileSync(settings, JSON.stringify(off));
    look();
    const { state, warnings } = (await s.api('GET', '/v1/status')).body;
    assert.deepEqual([state, warnings], ['off', []], 'a proxy that is turned off may be any');
  }
  // What a Save would write is checked too, or the sidecar would refuse its own file from then on.
  const off = JSON.stringify({ enabled: false, upstream: 'http://127.0.0.1:808080' });
  writeFileSync(settings, off);
  look();
  for (const networkProxy of [{ enabled: true }, { enabled: true, upstream: 'http://.:8080' }]) {
    const put = await s.api('PUT', '/v1/settings', { networkProxy });
    assert.deepEqual([put.status, put.body.field], [400, 'networkProxy']);
    assert.match(put.body.error, /names a proxy that cannot be used/);
    assert.equal(readFileSync(settings, 'utf8'), off);
  }
  assert.equal((await s.api('PUT', '/v1/settings', { networkProxy: { enabled: true, upstream: `127.0.0.1:${fake.port}` } })).body.status.state, 'no-login');
});

test('a login or a Save that waits for the settings file does not undo a call that came after it', async (t) => {
  const { s, settings, login, look } = await setByFile(t);
  const calls = {
    'a logout': [['POST', '/v1/logout', {}], () => assert.equal(existsSync(login), false)],
    'a second login': [['POST', '/v1/login', { ...LOGIN, user: 'Second' }], () => assert.equal(JSON.parse(readFileSync(login, 'utf8')).user, 'Second')],
    'a Save': [['PUT', '/v1/settings', { networkProxy: { noProxy: 'new.example' } }], () => assert.equal(JSON.parse(readFileSync(settings, 'utf8')).noProxy, 'new.example')],
  };
  for (const [what, [later, holdsNow]] of Object.entries(calls)) {
    writeFileSync(settings, JSON.stringify({ noProxy: 'some.example' }));
    look();
    rmSync(settings);
    // The first call has looked at the file, and waits, when the second one is sent.
    let restore;
    const looked = new Promise((resolve) => { restore = patchFs('statSync', (orig) => (file, ...rest) => { if (file === settings) resolve(); return orig(file, ...rest); }, fs); });
    const first = what === 'a Save' ? s.api('PUT', '/v1/settings', { networkProxy: { noProxy: 'old.example' } }) : s.api('POST', '/v1/login', LOGIN);
    try { await looked; } finally { restore(); }
    const [a, b] = await Promise.all([first, s.api(...later)]);
    assert.deepEqual([a.status, b.status], [200, 200], what);
    holdsNow();
  }
});

test('a settings file changed by hand right after a Save, or right before a login that is refused, counts like any other', async (t) => {
  const { s, fake, settings, login, look } = await setByFile(t);
  const good = readFileSync(settings, 'utf8');
  const changed = { ...JSON.parse(good), timeouts: { authMs: 20_000 } };
  assert.equal((await s.api('PUT', '/v1/settings', { networkProxy: { timeouts: changed.timeouts } })).status, 200);
  assert.deepEqual((await s.api('GET', '/v1/settings')).body.networkProxy, changed, 'a Save counts at once');
  writeFileSync(settings, good);
  look();
  assert.deepEqual((await s.api('GET', '/v1/settings')).body.networkProxy, JSON.parse(good));

  writeFileSync(settings, JSON.stringify({ upstream: `127.0.0.1:${fake.port}` }));
  assert.equal((await s.api('POST', '/v1/login', { user: '', password: 'Password' })).status, 400);
  look();
  assert.equal(s.side.connector().status().upstream, `127.0.0.1:${fake.port}`);
  assert.equal(existsSync(login), false);
});

/** Runs `fn` while the reads of `file` that `which` picks (by number, from 1) fail with `code`; resolves how many there were. */
async function withFailingReads(file, which, fn, code = 'EMFILE') {
  let reads = 0;
  const fails = (orig) => (path, ...rest) => {
    if (path === file && which(++reads)) throw Object.assign(new Error(`${code}: it fails`), { code });
    return orig(path, ...rest);
  };
  const restore = [patchFs('readFileSync', fails, fs), patchFs('openSync', fails, fs)];
  try { await fn(); } finally { for (const undo of restore.reverse()) undo(); }
  return reads;
}

test('one read of the settings file that fails costs neither the login nor the connection', async (t) => {
  const { s, settings, login, look } = await setByFile(t);
  const [saved, connector] = [readFileSync(login, 'utf8'), s.side.connector()];
  // Whichever read it is: the poll's, or the one of a status, a test or a change of the login file.
  for (let failing = 1, reads = 1; failing <= reads; failing++) {
    reads = await withFailingReads(settings, (n) => n === failing, async () => {
      look(1);
      await s.api('GET', '/v1/status');
      await s.api('POST', '/v1/test', {});
      writeFileSync(login, saved);
      look(2);
    });
    assert.ok(reads > 0, 'the file is read');
    assert.equal(existsSync(login) && readFileSync(login, 'utf8'), saved, `read ${failing} failed`);
    assert.equal(s.side.connector(), connector, `read ${failing} failed`);
  }
});

test('while nothing changes, a login file that cannot be read for a moment stops nothing; one that could not be used is read again', async (t) => {
  const { s, login, look, connect } = await setByFile(t);
  const connector = s.side.connector();
  await withFailingReads(login, () => true, () => look(3));
  assert.equal(s.side.connector(), connector);
  const saved = readFileSync(login, 'utf8');
  await withFailingReads(login, () => true, () => { writeFileSync(login, `${saved}\n`); look(2); });
  look(1);
  assert.equal(s.side.connector().status().login, 'Domain\\User');
  assert.match(await connect(), /echo:ping/);
});

test('a sidecar that starts with a settings file that cannot be read never connects past the corporate proxy, and keeps the login', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const look = (times = 2) => { for (let i = 0; i < times; i++) t.mock.timers.tick(50); };
  const origin = await echoOrigin();
  const [byFile, byEnv] = [await startFakeUpstream({ originPort: origin.port }), await startFakeUpstream({ originPort: origin.port })];
  t.after(async () => { await byFile.close(); await byEnv.close(); await origin.close(); });
  const good = JSON.stringify({ upstream: `127.0.0.1:${byFile.port}` });
  /** Starts with a login saved for `proxy` and `text` in the settings file (null: no file), damaged unless said. */
  const start = async (env, proxy, text = good.slice(0, -1)) => {
    const dataDir = tmpDir('worca-egress-');
    const login = join(dataDir, 'proxy-login.json');
    writeFileSync(login, JSON.stringify({ v: 1, id: 'a1', domain: 'Domain', user: 'User', ntHash: HASH, savedAt: '', rejected: null, upstream: `127.0.0.1:${proxy.port}` }), { mode: 0o600 });
    if (text !== null) writeFileSync(join(dataDir, 'proxy-settings.json'), text);
    const s = await startSidecar(env, { dataDir });
    t.after(() => s.close());
    return { s, login, correct: () => { writeFileSync(join(dataDir, 'proxy-settings.json'), good); look(); } };
  };
  const target = 'origin.acme.invalid:443';

  // No proxy in the environment: it cannot tell which one to use, so it connects to nothing and says why.
  const none = await start({}, byFile);
  const direct = `127.0.0.1:${origin.port}`;
  const refused = await connectVia(none.s.proxyPort, direct);
  assert.match(refused, /^HTTP\/1\.1 502 [\s\S]*proxy-settings\.json is not valid JSON/);
  const plain = await new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: none.s.proxyPort, path: `http://${direct}/` }, (res) => { let text = ''; res.on('data', (d) => { text += d; }); res.on('end', () => resolve([res.statusCode, text])); }).on('error', reject);
  });
  assert.equal(plain[0], 502);
  assert.match(plain[1], /proxy-settings\.json is not valid JSON/);
  const st = (await none.s.api('GET', '/v1/status')).body;
  assert.equal(st.state, 'error');
  assert.match(st.line, /proxy-settings\.json is not valid JSON/);
  assert.ok(none.s.logs.some((l) => /proxy-settings\.json is not valid JSON/.test(l)));
  assert.ok(!none.s.logs.some((l) => /go direct/.test(l)));
  assert.ok(existsSync(none.login));
  none.correct();
  assert.match(await connectVia(none.s.proxyPort, target), /echo:ping/, 'corrected, the file counts and so does its login');
  assert.equal(byFile.stats.type3, 1);

  // The proxy of the environment is the operator's own: it is used, and gets only a login that was saved for it.
  const other = await start({ HTTPS_PROXY: byEnv.url() }, byFile);
  await connectVia(other.s.proxyPort, target);
  assert.deepEqual([byEnv.stats.sockets > 0, byEnv.stats.type3], [true, 0]);
  assert.match((await other.s.api('GET', '/v1/status')).body.loginError, /proxy-settings\.json is not valid JSON/);
  assert.ok(existsSync(other.login));
  other.correct();
  assert.match(await connectVia(other.s.proxyPort, target), /echo:ping/);

  const same = await start({ HTTPS_PROXY: byEnv.url() }, byEnv);
  assert.match(await connectVia(same.s.proxyPort, target), /echo:ping/);

  // Moved away, as the message says, the file is no settings any more: a new sidecar without a corporate proxy.
  const moved = await start({}, byFile);
  assert.equal((await moved.s.api('POST', '/v1/logout', {})).body.state, 'error');
  assert.match((await moved.s.api('POST', '/v1/test', {})).body.error, /proxy-settings\.json is not valid JSON/);
  rmSync(join(moved.s.dataDir, 'proxy-settings.json'));
  look(3);
  assert.equal((await moved.s.api('GET', '/v1/status')).body.state, 'not-configured');
  assert.match(await connectVia(moved.s.proxyPort, direct), /echo:ping/);

  // A slip in the name of the proxy is damage too.
  const slip = await start({}, byFile, JSON.stringify({ upstream: 'http://127.0.0.1:808080' }));
  assert.match(await connectVia(slip.s.proxyPort, direct), /^HTTP\/1\.1 502 [\s\S]*names a proxy that cannot be used/);

  // The first look may fall in the moment an editor saves the file, so only the second one ends a login.
  const early = await start({ HTTPS_PROXY: byEnv.url() }, byFile, '');
  await early.s.api('GET', '/v1/status');
  early.correct();
  assert.equal((await early.s.api('GET', '/v1/status')).body.login.label, 'Domain\\User');
  const gone = await start({ HTTPS_PROXY: byEnv.url() }, byFile, null);
  const sent = byEnv.stats.type3;
  await connectVia(gone.s.proxyPort, target);
  assert.equal(byEnv.stats.type3, sent, 'never sent to the proxy of the environment');
  look();
  assert.equal(existsSync(gone.login), false, 'no settings file at all: the login of another proxy ends');
});

test('a Save that cannot be written keeps the login and says why', async (t) => {
  const { s, fake, settings, login, connect } = await setByFile(t);
  const [good, saved] = [readFileSync(settings, 'utf8'), readFileSync(login, 'utf8')];
  const restore = failRenameSyncOnce((file) => file === settings);
  t.after(restore);
  const put = await s.api('PUT', '/v1/settings', { networkProxy: { upstream: `127.0.0.1:${fake.port}` } });
  assert.equal(put.status, 500);
  assert.match(put.body.error, /could not be saved \(ENOSPC\)/);
  let late;
  assert.equal(await withFailingReads(settings, (n) => n === 2, async () => { late = await s.api('PUT', '/v1/settings', { networkProxy: { upstream: `127.0.0.1:${fake.port}` } }); }), 2, 'the second read is the check at the write');
  assert.deepEqual([late.status, late.body.code], [409, 'JSON_UNREADABLE']);
  assert.match(late.body.error, /try again in a moment/);
  assert.deepEqual([readFileSync(settings, 'utf8'), existsSync(login) && readFileSync(login, 'utf8')], [good, saved]);
  assert.match(await connect(), /echo:ping/);
});

test('a login that cannot be deleted after a change of the proxy does not end the sidecar, and does not go to the new proxy', async (t) => {
  for (const [what, change] of Object.entries({
    'by hand': async (r, networkProxy) => { writeFileSync(r.settings, JSON.stringify(networkProxy)); r.look(); },
    'a Save': async (r, networkProxy) => {
      const put = await r.s.api('PUT', '/v1/settings', { networkProxy });
      assert.deepEqual([put.status, put.body.loginDropped], [200, false]);
    },
  })) await t.test(what, async (t) => {
    const r = await setByFile(t);
    const restore = patchFs('rmSync', (orig) => (file, ...rest) => { if (file === r.login) throw Object.assign(new Error('EIO'), { code: 'EIO' }); return orig(file, ...rest); }, fs);
    try {
      await change(r, { upstream: `127.0.0.1:${r.fake.port}` });
      await r.connect();
      assert.deepEqual([r.fake.stats.sockets > 0, r.fake.stats.type3], [true, 0]);
      assert.match((await r.s.api('GET', '/v1/status')).body.loginError, /could not be deleted \(EIO\)/);
      assert.ok(existsSync(r.login));
    } finally { restore(); }
    r.look();
    assert.equal(existsSync(r.login), false);
  });
});

test('a wrong password trips the lockout breaker once: proxy needs login, no second Type 3', async () => {
  const r = await rig();
  try {
    assert.equal((await r.s.api('POST', '/v1/login', { ...LOGIN, password: 'wrong' })).status, 200);
    const got = await connectVia(r.s.proxyPort, 'origin.acme.invalid:443');
    assert.match(got, /^HTTP\/1\.1 407/);
    await until(async () => (await r.s.api('GET', '/v1/status')).body.state === 'needs-login');
    const n = r.fake.stats.type3;
    assert.match(await connectVia(r.s.proxyPort, 'origin.acme.invalid:443'), /^HTTP\/1\.1 407/);
    assert.equal(r.fake.stats.type3, n, 'no credentials after the trip');
    assert.ok(JSON.parse(readFileSync(join(r.s.dataDir, 'proxy-login.json'), 'utf8')).rejected, 'the breaker is remembered in the file');
    // A new login reopens it.
    assert.equal((await r.s.api('POST', '/v1/login', LOGIN)).status, 200);
    await until(async () => /echo:ping/.test(await connectVia(r.s.proxyPort, 'origin.acme.invalid:443')));
  } finally { await r.close(); }
});

test('a refused login is not sent again when its file could not take the mark', async (t) => {
  const { s, other, settings, login, look, connect } = await setByFile(t);
  const troubles = {
    'a full disk': async (fn) => { const restore = failRenameSyncOnce((file) => file === login); try { await fn(); } finally { restore(); } },
    'a file that cannot be opened': (fn) => withFailingReads(login, () => true, fn),
  };
  for (const [what, during] of Object.entries(troubles)) {
    assert.equal((await s.api('POST', '/v1/login', { ...LOGIN, password: 'wrong' })).status, 200);
    const before = other.stats.type3;
    await during(async () => assert.match(await connect(), /^HTTP\/1\.1 407 /));
    assert.equal(JSON.parse(readFileSync(login, 'utf8')).rejected, null, what);
    writeFileSync(settings, JSON.stringify({ upstream: `127.0.0.1:${other.port}`, timeouts: { authMs: 20_000 + before } }));
    look();
    assert.equal((await s.api('GET', '/v1/status')).body.state, 'needs-login', what);
    assert.match(await connect(), /^HTTP\/1\.1 407 /);
    assert.equal(other.stats.type3, before + 1, what);
  }
  assert.equal((await s.api('POST', '/v1/login', LOGIN)).status, 200);
  assert.match(await connect(), /echo:ping/, 'a new login is sent');
});

test('the operator\'s login file: a late refusal of the file before does not take back the one of the file now', () => {
  const file = join(tmpDir('worca-egress-op-'), 'proxy-login.secret.json');
  const logins = createLoginSource({ dataDir: null, env: {}, settings: createSettingsSource({ dataDir: null }), loginFile: file });
  const [first, second] = ['One', 'Second'].map((user) => { writeFileSync(file, JSON.stringify({ v: 1, domain: 'Domain', user, ntHash: HASH })); return logins.current(); });
  assert.equal(second.rejected, null);
  logins.markRejected(second.id, 'proxy.acme.example:8080');
  logins.markRejected(first.id, 'proxy.acme.example:8080');
  assert.deepEqual([logins.current().user, logins.current().rejected.upstream], ['Second', 'proxy.acme.example:8080']);
});

test('managed mode: the operator\'s login file logs in, and every write is refused', async () => {
  const dir = tmpDir('worca-egress-op-');
  const file = join(dir, 'proxy-login.secret.json');
  writeFileSync(file, JSON.stringify({ v: 1, domain: 'Domain', user: 'User', ntHash: HASH }), { mode: 0o600 });
  const r = await rig({ env: { WORCA_EGRESS_LOGIN_FILE: file } });
  try {
    const st = await r.s.api('GET', '/v1/status');
    assert.equal(st.body.managed, true);
    assert.equal(st.body.managedBy, 'operator');
    assert.equal(st.body.login.label, 'Domain\\User');
    assertNoSecret(st.body);
    await until(async () => /echo:ping/.test(await connectVia(r.s.proxyPort, 'origin.acme.invalid:443')));
    for (const [m, p, b] of [['POST', '/v1/login', LOGIN], ['POST', '/v1/logout', {}], ['PUT', '/v1/settings', { networkProxy: { auth: 'ntlm' } }],
      ['POST', '/v1/test', { login: LOGIN }], ['POST', '/v1/test', { networkProxy: { upstream: 'proxy.acme.example:8080' } }]]) {
      const res = await r.s.api(m, p, b);
      assert.equal(res.status, 409, `${m} ${p}`);
      assert.equal(res.body.code, 'MANAGED');
    }
    assert.equal((await r.s.api('POST', '/v1/test', {})).body.ok, true, 'a test with the operator\'s login is allowed');
    assert.equal(existsSync(join(r.s.dataDir, 'proxy-login.json')), false, 'nothing written');
  } finally { await r.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('managed mode: a new login file is used when it reads the same twice, and one that could not be read is read again', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const look = (times) => { for (let i = 0; i < times; i++) t.mock.timers.tick(50); };
  const file = join(tmpDir('worca-egress-op-'), 'proxy-login.secret.json');
  const write = (user) => writeFileSync(file, JSON.stringify({ v: 1, domain: 'Domain', user, ntHash: HASH }), { mode: 0o600 });
  write('Second');
  let r;
  await withFailingReads(file, () => true, async () => { r = await rig({ env: { WORCA_EGRESS_LOGIN_FILE: file } }); });
  t.after(() => r.close());
  const inUse = () => r.s.side.connector().status().login;
  assert.equal(inUse(), null);
  look(1);
  assert.equal(inUse(), 'Domain\\Second');
  const connector = r.s.side.connector();
  writeFileSync(file, '');
  look(1);
  assert.equal(r.s.side.connector(), connector, 'empty for a moment while it is saved');
  write('User');
  look(1);
  assert.equal(inUse(), 'Domain\\Second');
  // The proxy refuses the old login while the new file is already there: that says nothing about the new one.
  assert.equal((await r.s.api('GET', '/v1/status')).body.login.label, 'Domain\\User');
  assert.match(await connectVia(r.s.proxyPort, 'origin.acme.invalid:443'), /^HTTP\/1\.1 407 /);
  look(1);
  assert.equal(inUse(), 'Domain\\User');
  assert.match(await connectVia(r.s.proxyPort, 'origin.acme.invalid:443'), /echo:ping/);
});

test('the allowlist overlay keeps its meaning when the sidecar also logs in', async () => {
  const r = await rig({ env: { WORCA_EGRESS_ALLOWLIST: '1', WORCA_EGRESS_ALLOW: '.acme.invalid' } });
  try {
    assert.equal((await r.s.api('POST', '/v1/login', LOGIN)).status, 200);
    assert.match(await connectVia(r.s.proxyPort, 'evil.example.org:443'), /^HTTP\/1\.1 403/);
    await until(async () => /echo:ping/.test(await connectVia(r.s.proxyPort, 'origin.acme.invalid:443')));
    assert.equal((await r.s.api('GET', '/v1/status')).body.policy.mode, 'allowlist');
  } finally { await r.close(); }
});

test('config: the secret is required to be long, the ports must differ, no API without a secret', async () => {
  assert.match(readSidecarConfig({ WORCA_EGRESS_DATA_DIR: '/x', WORCA_EGRESS_SECRET: 'short' }).errors.join(), /too short/);
  assert.match(readSidecarConfig({ WORCA_EGRESS_DATA_DIR: '/x', WORCA_EGRESS_PORT: '3128', WORCA_EGRESS_API_PORT: '3128' }).errors.join(), /must differ/);
  assert.match(readSidecarConfig({}).errors.join(), /WORCA_EGRESS_DATA_DIR is required/);
  assert.equal(readSidecarConfig({ WORCA_EGRESS_DATA_DIR: '/x' }).config.policy.mode, 'open');
  const dir = tmpDir('worca-egress-sf-');
  writeFileSync(join(dir, 's'), `${'f'.repeat(40)}\n`);
  assert.equal(readSidecarConfig({ WORCA_EGRESS_DATA_DIR: '/x', WORCA_EGRESS_SECRET_FILE: join(dir, 's') }).config.secret, 'f'.repeat(40));
  rmSync(dir, { recursive: true, force: true });
  const s = await startSidecar({ WORCA_EGRESS_SECRET: '' });
  try { assert.equal(s.apiPort, undefined); assert.ok(s.logs.some((l) => /internal API is off/.test(l))); } finally { await s.close(); }
});
