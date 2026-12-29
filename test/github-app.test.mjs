import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createVerify } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { loadAppConfig, mintInstallationToken, scopedPermissions } from '../src/core/github-app.mjs';
import { githubEnv } from '../src/core/github-credentials.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { withEnv } from './helpers/with-env.mjs';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = privateKey.export({ type: 'pkcs1', format: 'pem' });
const B64 = Buffer.from(PEM).toString('base64');
const ENV = { WORCA_GH_APP_ID: '12345', WORCA_GH_APP_KEY_B64: B64, WORCA_GH_APP_INSTALLATION_ID: '777', PATH: '/bin' };

const ALL = { contents: 'write', metadata: 'read', pull_requests: 'write', issues: 'write' };
function fakeGithub({ installations = [{ id: 777 }], repoInstall = { 'acme/api': 888 }, tokenStatus = 201, granted = ALL, installStatus = 200 } = {}) {
  const calls = [];
  let n = 0;
  const f = async (url, init) => {
    const u = new URL(url);
    const jwt = String(init.headers.Authorization || '').replace(/^Bearer /, '');
    const [h, p, sig] = jwt.split('.');
    const valid = createVerify('RSA-SHA256').update(`${h}.${p}`).verify(publicKey, Buffer.from(sig, 'base64url'));
    const claims = JSON.parse(Buffer.from(p, 'base64url').toString());
    calls.push({ method: init.method, path: u.pathname, body: init.body ? JSON.parse(init.body) : null, valid, claims });
    const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
    if (!valid) return json(401, { message: 'bad jwt' });
    if (u.pathname === '/app/installations') return json(200, installations);
    const m = /^\/repos\/(.+)\/installation$/.exec(u.pathname);
    if (m) return repoInstall[m[1]] ? json(200, { id: repoInstall[m[1]] }) : json(404, { message: 'Not Found' });
    if (/^\/app\/installations\/\d+$/.test(u.pathname)) return installStatus === 200 ? json(200, { id: Number(u.pathname.split('/').pop()), permissions: granted }) : json(installStatus, {});
    if (/^\/app\/installations\/\d+\/access_tokens$/.test(u.pathname)) {
      n += 1;
      return tokenStatus === 201 ? json(201, { token: `ghs_token${n}`, expires_at: '2026-09-24T12:00:00Z' }) : json(tokenStatus, {});
    }
    return json(404, {});
  };
  f.calls = calls;
  return f;
}

test('mint: never above what the installation grants (an App for issues only still gets its tokens)', async () => {
  const cfg = loadAppConfig(ENV);
  const issuesOnly = { contents: 'read', metadata: 'read', issues: 'write' };
  const gh = fakeGithub({ granted: issuesOnly });
  await mintInstallationToken(cfg, { role: 'read', fetchImpl: gh });
  await mintInstallationToken(cfg, { role: 'write', fetchImpl: gh });
  const posts = gh.calls.filter((c) => c.method === 'POST');
  assert.deepEqual(posts[0].body.permissions, { contents: 'read', metadata: 'read', issues: 'read' });
  assert.deepEqual(posts[1].body.permissions, { contents: 'read', metadata: 'read', issues: 'write' });
  assert.ok(gh.calls.some((c) => c.method === 'GET' && c.path === '/app/installations/777' && c.valid));
  const blind = fakeGithub({ installStatus: 403 });
  await mintInstallationToken(cfg, { role: 'read', fetchImpl: blind });
  assert.deepEqual(blind.calls.find((c) => c.method === 'POST').body.permissions, { contents: 'read', metadata: 'read', pull_requests: 'read', issues: 'read' });
  assert.deepEqual(scopedPermissions('write', { contents: 'write' }), { contents: 'write' });
  assert.deepEqual(scopedPermissions('read', { contents: 'write', pull_requests: 'read' }), { contents: 'read', pull_requests: 'read' });
  assert.deepEqual(scopedPermissions('write', null), { contents: 'write', metadata: 'read', pull_requests: 'write', issues: 'write' });
});

test('githubEnv in App mode: the minted token in this call\'s env only; the key never; no file in the temp folder', async () => {
  const temp = tmpDir('worca-app-temp-');
  const { env, error } = await withEnv({ TMPDIR: temp, TEMP: temp, TMP: temp }, () => githubEnv('write', { base: ENV, fetchImpl: fakeGithub() }));
  assert.deepEqual(readdirSync(temp), []);
  assert.equal(error, null);
  assert.equal(env.GH_TOKEN, 'ghs_token1');
  assert.equal(env.WORCA_GIT_TOKEN, 'ghs_token1');
  for (const k of ['WORCA_GH_APP_ID', 'WORCA_GH_APP_KEY_B64', 'WORCA_GH_APP_INSTALLATION_ID']) assert.equal(env[k], undefined, k);
  assert.equal(env.GIT_CONFIG_KEY_1, 'credential.https://github.com.helper');
  const second = await githubEnv('write', { base: ENV, fetchImpl: fakeGithub() });
  assert.equal(second.env.GH_TOKEN, 'ghs_token1', 'a fresh fake, a fresh mint');
});

