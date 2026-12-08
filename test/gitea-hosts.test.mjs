// test/gitea-hosts.test.mjs — src/core/gitea-hosts.mjs: telling a Gitea host from a Forgejo one by asking it, with the
// answers measured on Gitea 28.4 and Forgejo 17 (open, and with sign-in required), and remembering them in
// <worcaHome>/gitea-hosts.json.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { probeHost, refreshHosts, watchHosts, notIdentified, RETRY_MS, _testing as hosts } from '../src/core/gitea-hosts.mjs';
import { flavourOf, _testing as flavours } from '../src/core/gitea-flavour.mjs';
import { withEnv } from './helpers/with-env.mjs';

const FJ = '/api/forgejo/v1/version'; const V = '/api/v1/version';
/** A fetch answering `table[host][path]` (a status; a function of the request's headers; absent → the host is down). */
function fakeFetch(table) {
  const calls = [];
  const fn = async (url, opts = {}) => {
    const u = new URL(url);
    calls.push({ host: u.host, path: u.pathname, auth: opts.headers?.authorization ?? null });
    const row = table[u.host];
    if (!row) throw new Error('ECONNREFUSED');
    const s = row[u.pathname];
    return { status: typeof s === 'function' ? s(opts.headers || {}) : s };
  };
  fn.calls = calls;
  return fn;
}
const signedIn = (yes, no) => (h) => (h.authorization === 'token good' ? yes : h.authorization ? 401 : no);

afterEach(() => { flavours.reset(); hosts.reset(); });

test('probeHost: the measured answers of each product, open and with sign-in required', async () => {
  const table = {
    'open-forgejo.org': { [FJ]: 200, [V]: 200 },
    'open-gitea.org': { [FJ]: 404, [V]: 200 },
    'closed-forgejo.org': { [FJ]: signedIn(200, 403), [V]: signedIn(200, 403) },
    'closed-gitea.org': { [FJ]: 404, [V]: signedIn(200, 403) },
    'other.org': { [FJ]: 404, [V]: 404 },
  };
  const ask = (host, auth) => probeHost(host, { fetchImpl: fakeFetch(table), auth: auth ? { authorization: `token ${auth}` } : null });
  assert.deepEqual(await ask('open-forgejo.org'), { flavour: 'forgejo', why: null });
  assert.deepEqual(await ask('open-gitea.org'), { flavour: 'gitea', why: null });
  assert.deepEqual(await ask('closed-forgejo.org', 'good'), { flavour: 'forgejo', why: null });
  assert.deepEqual(await ask('closed-gitea.org', 'good'), { flavour: 'gitea', why: null });
  assert.deepEqual(await ask('closed-forgejo.org'), { flavour: null, why: 'sign-in' });
  assert.deepEqual(await ask('closed-gitea.org'), { flavour: null, why: 'sign-in' });
  assert.deepEqual(await ask('closed-forgejo.org', 'bad'), { flavour: null, why: 'refused' });
  assert.deepEqual(await ask('closed-gitea.org', 'bad'), { flavour: null, why: 'refused' });
  assert.deepEqual(await ask('other.org'), { flavour: null, why: 'unknown' });
  const down = fakeFetch({});
  assert.deepEqual(await probeHost('down.org', { fetchImpl: down }), { flavour: null, why: 'unreachable' });
  assert.equal(down.calls.length, 1, 'a host that is down is asked once, not twice');
});

test('refreshHosts: remembers in gitea-hosts.json, sends each host its own token, keeps what it knew for a silent host', async () => {
  const home = mkdtempSync(join(tmpdir(), 'worca-gitea-hosts-'));
  const file = join(home, '.worca-cc', 'gitea-hosts.json');   // worcaHome() is <WORCA_HOME>/.worca-cc
  const stored = () => JSON.parse(readFileSync(file, 'utf8'));
  const ENV = { WORCA_HOME: home, WORCA_GITEA_HOSTS: 'a.org,b.org,down.org', WORCA_GITEA_TOKEN_A_ORG: 'good', WORCA_GITEA_WRITE_TOKEN_B_ORG: 'w' };
  try {
    await withEnv(ENV, async () => {
      const f = fakeFetch({ 'a.org': { [FJ]: signedIn(200, 403), [V]: signedIn(200, 403) }, 'b.org': { [FJ]: 404, [V]: 200 } });
      const out = await refreshHosts({ env: process.env, fetchImpl: f });
      assert.deepEqual(out, [{ host: 'a.org', flavour: 'forgejo', was: null, why: null }, { host: 'b.org', flavour: 'gitea', was: null, why: null },
        { host: 'down.org', flavour: null, was: null, why: 'unreachable' }]);
      assert.deepEqual(stored(), { $format: 'gitea-hosts/1', hosts: { 'a.org': 'forgejo', 'b.org': 'gitea' } });
      assert.deepEqual([flavourOf('A.org'), flavourOf('b.org'), flavourOf('down.org')], ['forgejo', 'gitea', null]);
      assert.deepEqual([...new Set(f.calls.map((c) => `${c.host} ${c.auth}`))], ['a.org token good', 'b.org token w', 'down.org null'],
        'a token goes only to its own host; the write token serves when there is no read one');
      assert.match(notIdentified('down.org'), /^down\.org has not been identified yet as Gitea or Forgejo: Worca could not reach it\. Worca asks again every two minutes$/);

      // A restart: the file is what this process knows. a.org is down now and keeps its flavour; b.org moved to Forgejo.
      flavours.reset();
      const later = await refreshHosts({ env: process.env, fetchImpl: fakeFetch({ 'b.org': { [FJ]: 200, [V]: 200 } }) });
      assert.deepEqual(later.map((r) => [r.host, r.flavour, r.was, r.why]), [['a.org', 'forgejo', 'forgejo', 'unreachable'], ['b.org', 'forgejo', 'gitea', null], ['down.org', null, null, 'unreachable']]);
      assert.deepEqual(stored().hosts, { 'a.org': 'forgejo', 'b.org': 'forgejo' });
    });
    // A host taken off the list is forgotten.
    await withEnv({ WORCA_HOME: home, WORCA_GITEA_HOSTS: 'b.org' }, async () => {
      flavours.reset();
      await refreshHosts({ env: process.env, fetchImpl: fakeFetch({ 'b.org': { [FJ]: 200, [V]: 200 } }) });
      assert.deepEqual(stored().hosts, { 'b.org': 'forgejo' });
    });
    // An unreadable file is no flavour at all, and is rewritten.
    await withEnv({ WORCA_HOME: home, WORCA_GITEA_HOSTS: 'b.org' }, async () => {
      writeFileSync(file, '{not json');
      flavours.reset();
      assert.equal(flavourOf('b.org'), null);
      await refreshHosts({ env: process.env, fetchImpl: fakeFetch({ 'b.org': { [FJ]: 404, [V]: 200 } }) });
      assert.deepEqual(stored().hosts, { 'b.org': 'gitea' });
    });
    // No host listed: nothing is asked and no file is made for an empty answer over an absent file.
    rmSync(file);
    await withEnv({ WORCA_HOME: home, WORCA_GITEA_HOSTS: '' }, async () => {
      flavours.reset();
      const f = fakeFetch({});
      assert.deepEqual(await refreshHosts({ env: process.env, fetchImpl: f }), []);
      assert.equal(f.calls.length, 0);
      assert.ok(!existsSync(file));
    });
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('watchHosts: logs what it learned and asks again every two minutes only while a host is unidentified', async () => {
  const home = mkdtempSync(join(tmpdir(), 'worca-gitea-hosts-'));
  try {
    await withEnv({ WORCA_HOME: home, WORCA_GITEA_HOSTS: 'a.org,late.org' }, async () => {
      const table = { 'a.org': { [FJ]: 404, [V]: 200 } };
      const logs = []; const timers = [];
      const opts = { env: process.env, log: (m) => logs.push(m), fetchImpl: fakeFetch(table), setTimer: (fn, ms) => { timers.push({ fn, ms }); return { unref() {} }; } };
      await watchHosts(opts);
      assert.deepEqual(logs, ['a.org runs Gitea', 'late.org has not been identified yet as Gitea or Forgejo: Worca could not reach it. Worca asks again every two minutes']);
      assert.deepEqual(timers.map((t) => t.ms), [RETRY_MS]);
      // The host comes up as Forgejo: learned on the next round, and no further round is scheduled.
      table['late.org'] = { [FJ]: 200, [V]: 200 };
      logs.length = 0;
      await timers.shift().fn();
      assert.deepEqual(logs, ['late.org runs Forgejo']);
      assert.equal(timers.length, 0);
      assert.equal(flavourOf('late.org'), 'forgejo');
      // A known host that stops answering keeps its flavour, and that is said once per round.
      logs.length = 0; delete table['a.org'];
      await watchHosts(opts);
      assert.deepEqual(logs, ['a.org: Worca could not reach it; still treated as Gitea']);
      assert.equal(timers.length, 0, 'a remembered host needs no retry');
      // A host that changed product.
      logs.length = 0; table['a.org'] = { [FJ]: 200, [V]: 200 };
      await watchHosts(opts);
      assert.deepEqual(logs, ['a.org runs Forgejo (it ran Gitea before)']);
    });
  } finally { rmSync(home, { recursive: true, force: true }); }
});
