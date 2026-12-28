import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, readFileSync, statSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { ntHash } from '../src/core/ntlm.mjs';
import { saveProxyLogin, readProxyLogin, PROXY_LOGIN_FILE } from '../src/core/proxy-credentials.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const POSIX = process.platform !== 'win32';
const PW = 'Pässw0rd!🙂';

function tempHome(t) {
  const home = tmpDir('worca-proxy-login-');
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

test('saveProxyLogin stores domain, user and the NT hash, never the password', async (t) => {
  const home = tempHome(t);
  const view = await saveProxyLogin({ domain: 'ACME', user: 'jdoe', password: PW }, { home });
  assert.equal(view.label, 'ACME\\jdoe');
  assert.equal('ntHash' in view, false);
  const text = readFileSync(join(home, PROXY_LOGIN_FILE), 'utf8');
  assert.ok(!text.includes(PW) && !text.includes('Pässw0rd'));
  const r = JSON.parse(text);
  assert.deepEqual(Object.keys(r).sort(), ['domain', 'id', 'ntHash', 'rejected', 'savedAt', 'user', 'v']);
  assert.equal(r.domain, 'ACME');
  assert.equal(r.user, 'jdoe');
  assert.match(r.ntHash, /^[0-9a-f]{32}$/);
  assert.equal(r.ntHash, ntHash(PW).toString('hex'));
  assert.equal(r.rejected, null);
  const back = readProxyLogin({ home });
  assert.equal(back.id, r.id);
  assert.deepEqual(back.ntHash, ntHash(PW));
});

test('POSIX: mode is exactly 0600 even with umask 0, and a 0644 file is refused', { skip: !POSIX }, async (t) => {
  const home = tempHome(t);
  const old = process.umask(0);
  try { await saveProxyLogin({ domain: 'ACME', user: 'jdoe', password: PW }, { home }); } finally { process.umask(old); }
  const file = join(home, PROXY_LOGIN_FILE);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  chmodSync(file, 0o644);
  const r = readProxyLogin({ home });
  assert.ok(r.error);
});

