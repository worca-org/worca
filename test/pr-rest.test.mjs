import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as az from '../src/core/pr/azure.mjs';
import * as bb from '../src/core/pr/bitbucket.mjs';
import * as bbs from '../src/core/pr/bitbucket-server.mjs';
import { _testing as githubTesting } from '../src/core/git-free/github.mjs';
import { limitBlocked, noteLimited, _testing as limits } from '../src/core/host-rate-limit.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const SEC = 1000, MIN = 60 * SEC;
const NOW = Date.parse('2026-11-15T12:00:00Z');
const ENV = { WORCA_ADO_TOKEN: 'ado', WORCA_BB_TOKEN: 'cloud', WORCA_BB_SERVER_TOKEN: 'server', WORCA_BB_SERVER_HOSTS: 'bbs.example.com' };
const NO_JSON = () => { throw new SyntaxError('Unexpected token < in JSON'); };
const res = (status, body = {}, headers = {}) => ({ status, ok: status >= 200 && status < 300,
  headers: { get: (k) => headers[k.toLowerCase()] ?? null },
  json: async () => (typeof body === 'function' ? body() : body), text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
const rejection = async (p) => { try { await p; } catch (e) { return e; } throw new assert.AssertionError({ message: 'nothing was refused' }); };

const AZ_URL = 'https://dev.azure.com/acme/Shop/_apis/git/pullrequests/5';
const BB_URL = 'https://api.bitbucket.org/2.0/repositories/acme/api/pullrequests/5';
const BBS_URL = 'https://bbs.example.com/projects/PROJ/repos/api/pull-requests/5';
const AZ_REPO = { name: 'origin', host: 'dev.azure.com', org: 'acme', project: 'Shop', owner: 'acme/Shop', repo: 'api', forge: 'azure' };
const BB_REPO = { name: 'origin', host: 'bitbucket.org', owner: 'acme', repo: 'api', forge: 'bitbucket' };
const BBS_REPO = { name: 'origin', host: 'bbs.example.com', owner: 'PROJ', repo: 'api', forge: 'bitbucket-server' };

const ADAPTERS = [
  { name: 'Azure DevOps', pr: az, read: (o = {}) => az.adoFetch('read', AZ_URL, { env: ENV, ...o }), url: `${AZ_URL}?api-version=7.1`,
    key: { host: 'dev.azure.com', resource: 'api' },
    repo: AZ_REPO, said: (message) => ({ message }), resets: true },
  { name: 'Bitbucket', pr: bb, read: (o = {}) => bb.bbFetch('read', BB_URL, { env: ENV, ...o }), url: BB_URL,
    key: { host: 'api.bitbucket.org', resource: 'api' },
    repo: BB_REPO, said: (message) => ({ error: { message } }), resets: true },
  { name: 'Bitbucket Server', pr: bbs, read: ({ env = ENV } = {}) => bbs.viewPr({ prUrl: BBS_URL, env, strict: true }),
    url: 'https://bbs.example.com/rest/api/1.0/projects/PROJ/repos/api/pull-requests/5',
    key: { host: 'bbs.example.com', resource: 'graphql' },
    repo: BBS_REPO, said: (message) => ({ errors: [{ message }] }), resets: false },
];
const [, BB, BBS] = ADAPTERS;

const realFetch = globalThis.fetch;
const LIMITS_DIR = tmpDir('worca-pr-rest-');
const noWindows = () => { limits.useDir(LIMITS_DIR); limits.clear(); };
afterEach(() => {
  for (const a of ADAPTERS) a.pr._testing.reset();
  githubTesting.reset();
  limits.reset();
  globalThis.fetch = realFetch;
});
function script(a, answer) {
  const calls = [];
  a.pr._testing.setFetch(async (url, init = {}) => { calls.push({ url: String(url), ...init }); return answer(String(url), init); });
  noWindows();
  limits.setNow(() => NOW);
  return calls;
}

test('no credential, or a URL that is not the forge\'s: nothing is sent', async () => {
  const offList = { ...ENV, WORCA_BB_SERVER_HOSTS: 'other.example.com' };
  const badUrl = 'https://api.bitbucket.org.evil.io/2.0/x';
  await checkRows([
    ...ADAPTERS.map((a) => ({ name: `${a.name}: no credential`, run: async () => {
      const calls = script(a, () => res(200));
      assert.equal((await rejection(a.read({ env: {} }))).kind, 'auth');
      assert.equal(calls.length, 0);
    } })),
    { name: 'a Server URL off the host list, whatever its limit window', run: async () => {
      const calls = script(BBS, () => res(200, { id: 5, state: 'OPEN' }));
      noteLimited(BBS.key, { resetAt: NOW + 10 * MIN });
      assert.equal((await rejection(BBS.read({ env: offList }))).kind, 'auth');
      assert.equal(calls.length, 0);
    } },
    { name: 'a Bitbucket URL off its API origin', run: async () => {
      const calls = script(BB, () => res(200));
      assert.equal((await rejection(bb.bbFetch('read', badUrl, { env: ENV }))).kind, 'failed');
      assert.equal(calls.length, 0);
    } },
  ]);
});

test('Bitbucket follows its own redirects by hand: the token stays on its origin, a limit counts for the host that said it', async () => {
  const STORAGE = 'https://logs.example-storage.net/step.txt';
  const to = (location, status = 302) => res(status, NO_JSON, { location });
  await checkRows([
    { name: 'a hop on the API origin keeps the token; one off it carries none', run: async () => {
      const next = 'https://api.bitbucket.org/2.0/elsewhere';
      const calls = script(BB, (url) => (url === BB_URL ? to('/2.0/elsewhere') : url === next ? to(STORAGE, 307) : res(200, 'log line')));
      assert.deepEqual(await BB.read({ text: true, foreignRedirect: true }), { status: 200, text: 'log line' });
      assert.deepEqual(calls.map((c) => [c.url, c.headers]), [
        [BB_URL, { accept: '*/*', authorization: 'Bearer cloud' }], [next, { accept: '*/*', authorization: 'Bearer cloud' }], [STORAGE, { accept: '*/*' }]]);
      assert.ok(calls.every((c) => c.signal === calls[0].signal), 'one time limit for every hop');
    } },
    { name: 'a 429 on the storage host holds that host, not the API', run: async () => {
      script(BB, (url) => (url === STORAGE ? res(429, NO_JSON, { 'retry-after': '60' }) : to(STORAGE)));
      const e = await rejection(BB.read({ text: true, foreignRedirect: true }));
      assert.deepEqual([e.host, e.retryAt], ['logs.example-storage.net', NOW + MIN]);
      assert.equal(limitBlocked(BB.key), null);
      assert.deepEqual(limitBlocked({ host: 'logs.example-storage.net', resource: 'api' }), { until: NOW + MIN });
    } },
    { name: 'a hop off the API that nobody asked for, off https, or without an end is refused', run: async () => {
      const refused = async (location, o) => { const calls = script(BB, () => to(location)); return [(await rejection(BB.read(o))).kind, calls.length]; };
      assert.deepEqual(await refused(STORAGE), ['failed', 1]);
      assert.deepEqual(await refused('http://logs.example-storage.net/x', { foreignRedirect: true }), ['failed', 1]);
      assert.deepEqual(await refused(BB_URL), ['failed', 4]);
    } },
    { name: 'a write is never sent on', run: async () => {
      const calls = script(BB, () => to(BB_URL));
      await rejection(BB.read({ method: 'POST', body: {} }));
      assert.equal(calls.length, 1);
    } },
  ]);
});

