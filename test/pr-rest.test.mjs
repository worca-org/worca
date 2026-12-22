// test/pr-rest.test.mjs
// What the REST pull request adapters (Azure DevOps, Bitbucket Cloud, Bitbucket Server) answer when their host refuses,
// limits, times out or answers nonsense: one table per adapter, with the exact words, kind and limit window. Then the
// order one request keeps (credential, URL check, limit window, headers), and the limit the git-free GitHub client notes.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as az from '../src/core/pr/azure.mjs';
import * as bb from '../src/core/pr/bitbucket.mjs';
import * as bbs from '../src/core/pr/bitbucket-server.mjs';
import { createRestClient, fail, lookupFailure, watchFailure, optional } from '../src/core/pr/rest.mjs';
import { createGithubClient, _testing as githubTesting } from '../src/core/git-free/github.mjs';
import { limitBlocked, noteLimited, _testing as limits } from '../src/core/host-rate-limit.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { withEnv } from './helpers/with-env.mjs';

const SEC = 1000, MIN = 60 * SEC;
const NOW = Date.parse('2026-11-15T12:00:00Z');
const ENV = { WORCA_ADO_TOKEN: 'ado', WORCA_BB_TOKEN: 'cloud', WORCA_BB_SERVER_TOKEN: 'server', WORCA_BB_SERVER_HOSTS: 'bbs.example.com' };
const NO_JSON = () => { throw new SyntaxError('Unexpected token < in JSON'); };
const res = (status, body = {}, headers = {}) => ({ status, ok: status >= 200 && status < 300,
  headers: { get: (k) => headers[k.toLowerCase()] ?? null },
  json: async () => (typeof body === 'function' ? body() : body), text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
const rejection = async (p) => { try { await p; } catch (e) { return e; } throw new assert.AssertionError({ message: 'nothing was refused' }); };
/** The parts of a refusal its readers use, without the ones it does not carry. */
const seen = (e) => Object.fromEntries(['name', 'kind', 'status', 'message', 'body', 'host', 'resource', 'retryAt']
  .filter((k) => e[k] !== undefined).map((k) => [k, e[k]]));

const AZ_URL = 'https://dev.azure.com/acme/Shop/_apis/git/pullrequests/5';
const BB_URL = 'https://api.bitbucket.org/2.0/repositories/acme/api/pullrequests/5';
const BBS_URL = 'https://bbs.example.com/projects/PROJ/repos/api/pull-requests/5';
const AZ_REPO = { name: 'origin', host: 'dev.azure.com', org: 'acme', project: 'Shop', owner: 'acme/Shop', repo: 'api', forge: 'azure' };
const BB_REPO = { name: 'origin', host: 'bitbucket.org', owner: 'acme', repo: 'api', forge: 'bitbucket' };
const BBS_REPO = { name: 'origin', host: 'bbs.example.com', owner: 'PROJ', repo: 'api', forge: 'bitbucket-server' };

const ADAPTERS = [
  { name: 'Azure DevOps', pr: az, read: (o = {}) => az.adoFetch('read', AZ_URL, { env: ENV, ...o }), url: `${AZ_URL}?api-version=7.1`,
    key: { host: 'dev.azure.com', resource: 'api' }, noCredential: 'no Azure DevOps credential: set WORCA_ADO_TOKEN (Code: Read & Write) where worca runs',
    repo: AZ_REPO, said: (message) => ({ message }), resets: true },
  { name: 'Bitbucket', pr: bb, read: (o = {}) => bb.bbFetch('read', BB_URL, { env: ENV, ...o }), url: BB_URL,
    key: { host: 'api.bitbucket.org', resource: 'api' }, noCredential: 'no Bitbucket credential: set WORCA_BB_TOKEN where worca runs',
    repo: BB_REPO, said: (message) => ({ error: { message } }), resets: true },
  { name: 'Bitbucket Server', pr: bbs, read: ({ env = ENV } = {}) => bbs.viewPr({ prUrl: BBS_URL, env, strict: true }),
    url: 'https://bbs.example.com/rest/api/1.0/projects/PROJ/repos/api/pull-requests/5',
    key: { host: 'bbs.example.com', resource: 'graphql' }, noCredential: 'no Bitbucket Server token: set WORCA_BB_SERVER_TOKEN where worca runs',
    repo: BBS_REPO, said: (message) => ({ errors: [{ message }] }), resets: false },
];
const [AZ, BB, BBS] = ADAPTERS;
const each = (rows) => checkRows(ADAPTERS.flatMap((a) => rows(a).map((r) => ({ ...r, name: `${a.name}: ${r.name}` }))));

const realFetch = globalThis.fetch;
const LIMITS_DIR = tmpDir('worca-pr-rest-');
/** No limit window on file, in a folder no other test file reads. */
const noWindows = () => { limits.useDir(LIMITS_DIR); limits.clear(); };
afterEach(() => {
  for (const a of ADAPTERS) a.pr._testing.reset();
  githubTesting.reset();
  limits.reset();
  globalThis.fetch = realFetch;
});
/** Script `a`'s fetch, with no limit window on file and the clock at NOW. Returns the calls. */
function script(a, answer) {
  const calls = [];
  a.pr._testing.setFetch(async (url, init = {}) => { calls.push({ url: String(url), ...init }); return answer(String(url), init); });
  noWindows();
  limits.setNow(() => NOW);
  return calls;
}
const timeoutError = () => Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });

test('a refused, limited, unreachable or unreadable host: the same kind for every adapter, in its own words', async () => {
  const cases = (a) => {
    const auth = { [AZ.name]: 'Azure DevOps refused the token (expired, revoked, or missing the Code scope)',
      [BB.name]: 'Bitbucket refused the token (expired, revoked, or missing a scope)' }[a.name];
    const server = a === BBS;
    const limited = (message) => ({ name: 'RateLimitedError', kind: 'rate-limited', status: 429, message, ...a.key });
    return [
      ['401', res(401, a.said('no')), { name: 'Error', kind: 'auth', status: 401, message: server ? 'Bitbucket Server refused the token (401)' : auth }],
      ['403', res(403, a.said('no right')), server
        ? { name: 'Error', kind: 'auth', status: 403, message: 'Bitbucket Server refused the token (403)' }
        : { name: 'Error', kind: 'auth', status: 403, message: `${a.name} 403: no right`, body: a.said('no right') }],
      ['404', res(404, a.said('gone')), server ? null   // a lookup reads it as "no pull request"
        : { name: 'Error', kind: 'failed', status: 404, message: `${a.name} 404: gone`, body: a.said('gone') }],
      ['500', res(500, a.said('boom')), { name: 'Error', kind: 'failed', status: 500, message: `${a.name} 500: boom`, body: a.said('boom') }],
      ['502 with a page for a body', res(502, NO_JSON), { name: 'Error', kind: 'failed', status: 502, message: `${a.name} 502`, body: null }],
      ['302 no one follows', res(302, NO_JSON), { name: 'Error', kind: 'failed', status: 302, message: `${a.name} 302`, body: null }],
      ['429 with Retry-After', res(429, a.said('slow down'), { 'retry-after': '120', 'x-ratelimit-reset': String((NOW + 40 * MIN) / 1000) }),
        { ...limited(server ? 'Bitbucket Server 429: rate limit reached' : `${a.name} 429: slow down`), retryAt: NOW + 2 * MIN }],
      ['429 with a reset time only', res(429, NO_JSON, { 'x-ratelimit-reset': String((NOW + 40 * MIN) / 1000) }),
        { ...limited(server ? 'Bitbucket Server 429: rate limit reached' : `${a.name} 429`), retryAt: NOW + (a.resets ? 40 : 15) * MIN }],
      ['429 that names no time', res(429, NO_JSON), { ...limited(server ? 'Bitbucket Server 429: rate limit reached' : `${a.name} 429`), retryAt: NOW + 15 * MIN }],
      ['a timeout', () => { throw timeoutError(); }, { name: 'Error', kind: 'timeout', message: `${a.name} unreachable: The operation was aborted due to timeout` }],
      ['no network', () => { throw new TypeError('fetch failed'); }, { name: 'Error', kind: 'network', message: `${a.name} unreachable: fetch failed` }],
    ];
  };
  await each((a) => cases(a).filter(([, , want]) => want).map(([name, answer, want]) => ({ name, run: async () => {
    const calls = script(a, () => (typeof answer === 'function' ? answer() : answer));
    assert.deepEqual(seen(await rejection(a.read())), want);
    assert.deepEqual(calls.map((c) => c.url), [a.url]);
    assert.deepEqual(limitBlocked(a.key), want.retryAt ? { until: want.retryAt } : null, 'the window on file');
  } })));
});

test('statuses only one forge words its own way', async () => {
  await checkRows([
    { name: 'Azure DevOps: a 203 is its sign-in page, for a text answer too', run: async () => {
      for (const text of [false, true]) {
        script(AZ, () => res(203, '<html>'));
        assert.deepEqual(seen(await rejection(AZ.read({ text }))), { name: 'Error', kind: 'auth', status: 203,
          message: 'Azure DevOps refused the token (expired, revoked, or missing the Code scope)' });
      }
    } },
    { name: 'Bitbucket: a 203 is an answer', run: async () => {
      script(BB, () => res(203, { id: 5 }));
      assert.deepEqual(await BB.read(), { status: 203, json: { id: 5 } });
    } },
    { name: 'Bitbucket Server: only 200, 201 and 204 are answers', run: async () => {
      script(BBS, () => res(203, { id: 5, state: 'OPEN' }));
      assert.deepEqual(seen(await rejection(BBS.read())), { name: 'Error', kind: 'failed', status: 203, message: 'Bitbucket Server 203', body: { id: 5, state: 'OPEN' } });
    } },
    { name: 'Bitbucket: a 403 that says rate limit is one, with its window', run: async () => {
      script(BB, () => res(403, BB.said('Rate limit for this resource has been exceeded'), { 'retry-after': '60' }));
      assert.deepEqual(seen(await rejection(BB.read())), { name: 'RateLimitedError', kind: 'rate-limited', status: 429, ...BB.key,
        message: 'Bitbucket 403: Rate limit for this resource has been exceeded', retryAt: NOW + MIN });
      assert.deepEqual(limitBlocked(BB.key), { until: NOW + MIN });
    } },
    { name: 'Azure DevOps: a 403 in the same words stays a refusal', run: async () => {
      script(AZ, () => res(403, AZ.said('Rate limit exceeded')));
      assert.equal((await rejection(AZ.read())).kind, 'auth');
      assert.equal(limitBlocked(AZ.key), null);
    } },
    { name: 'Bitbucket Server: a 429 is one before its body is read: a slow body must not hold back the window', run: async () => {
      let read = false;
      script(BBS, () => ({ ...res(429, {}, { 'retry-after': '60' }), json: async () => { read = true; return {}; } }));
      assert.equal((await rejection(BBS.read())).retryAt, NOW + MIN);
      assert.equal(read, false);
    } },
    { name: 'Bitbucket Server: every message of the answer is said', run: async () => {
      script(BBS, () => res(409, { errors: [{ message: 'one' }, {}, { message: 'two' }] }));
      assert.equal((await rejection(BBS.read())).message, 'Bitbucket Server 409: one; two');
    } },
  ]);
});

test('a good answer: JSON, a body that is not JSON, no body, text', async () => {
  await checkRows([AZ, BB].flatMap((a) => [
    { name: `${a.name}: JSON`, run: async () => { script(a, () => res(200, { id: 5 })); assert.deepEqual(await a.read(), { status: 200, json: { id: 5 } }); } },
    { name: `${a.name}: 200 without JSON is an empty answer, no failure`, run: async () => {
      script(a, () => res(200, NO_JSON));
      assert.deepEqual(await a.read(), { status: 200, json: null });
    } },
    { name: `${a.name}: 204`, run: async () => { script(a, () => res(204, NO_JSON)); assert.deepEqual(await a.read(), { status: 204, json: null }); } },
    { name: `${a.name}: text`, run: async () => { script(a, () => res(200, 'log line')); assert.deepEqual(await a.read({ text: true }), { status: 200, text: 'log line' }); } },
    { name: `${a.name}: a refused text read is worded like any other`, run: async () => {
      script(a, () => res(404, a.said('gone')));
      assert.equal((await rejection(a.read({ text: true }))).message, `${a.name} 404: gone`);
    } },
  ]));
  script(BBS, () => res(200, NO_JSON));
  assert.equal((await rejection(BBS.read())).message, 'malformed Bitbucket Server pull request', 'a lookup says what it could not read');
});

test('what goes out: each forge\'s own headers, a 20 second limit, the body as JSON', async (t) => {
  const timeouts = [];
  const real = AbortSignal.timeout;
  t.mock.method(AbortSignal, 'timeout', (ms) => { timeouts.push(ms); return real.call(AbortSignal, ms); });
  const basic = (user, token) => `Basic ${Buffer.from(`${user}:${token}`).toString('base64')}`;
  const sent = async (a, ask, answer = res(200, { id: 5, state: 'OPEN' })) => {
    const calls = script(a, () => answer);
    timeouts.length = 0;
    await ask();
    return calls[0];
  };
  await checkRows([
    { name: 'Azure DevOps', run: async () => {
      const c = await sent(AZ, () => AZ.read());
      assert.deepEqual([c.method, c.headers, 'body' in c, 'redirect' in c, c.signal instanceof AbortSignal], ['GET', { accept: 'application/json',
        'content-type': 'application/json', 'x-tfs-fedauthredirect': 'Suppress', authorization: basic('', 'ado') }, false, false, true]);
      assert.deepEqual(timeouts, [20_000]);
      assert.equal((await sent(AZ, () => AZ.read({ text: true }))).headers.accept, 'text/plain');
    } },
    { name: 'Azure DevOps: the caller\'s api-version, time limit and headers win', run: async () => {
      const c = await sent(AZ, () => az.adoFetch('write', `${AZ_URL}?x=1`, { env: {}, method: 'PATCH', body: [1], version: '7.1-preview.4', timeoutMs: 5000,
        auth: { 'content-type': 'application/json-patch+json' } }));
      assert.deepEqual([c.url, c.method, c.body, c.headers['content-type'], 'authorization' in c.headers],
        [`${AZ_URL}?x=1&api-version=7.1-preview.4`, 'PATCH', '[1]', 'application/json-patch+json', false]);
      assert.deepEqual(timeouts, [5000]);
    } },
    { name: 'Bitbucket', run: async () => {
      const c = await sent(BB, () => BB.read());
      assert.deepEqual([c.method, c.headers, 'body' in c, c.redirect], ['GET', { accept: 'application/json', authorization: 'Bearer cloud' }, false, 'manual']);
      assert.deepEqual(timeouts, [20_000]);
      assert.equal((await sent(BB, () => BB.read({ text: true }))).headers.accept, '*/*');
      const w = await sent(BB, () => BB.read({ method: 'POST', body: { a: 1 }, timeoutMs: 5000 }));
      assert.deepEqual([w.method, w.body, w.headers['content-type'], timeouts], ['POST', '{"a":1}', 'application/json', [5000]]);
    } },
    { name: 'Bitbucket Server', run: async () => {
      const c = await sent(BBS, () => BBS.read());
      assert.deepEqual([c.method, c.headers, 'body' in c, 'redirect' in c], ['GET', { accept: 'application/json', authorization: 'Bearer server' }, false, false]);
      assert.deepEqual(timeouts, [20_000]);
    } },
  ]);
});

test('no credential, or a URL that is not the forge\'s: nothing is sent', async () => {
  const offList = { ...ENV, WORCA_BB_SERVER_HOSTS: 'other.example.com' };
  const badUrl = 'https://api.bitbucket.org.evil.io/2.0/x';
  await checkRows([
    ...ADAPTERS.map((a) => ({ name: `${a.name}: no credential`, run: async () => {
      const calls = script(a, () => res(200));
      assert.deepEqual(seen(await rejection(a.read({ env: {} }))), { name: 'Error', kind: 'auth', message: a.noCredential });
      assert.equal(calls.length, 0);
    } })),
    { name: 'a Server URL off the host list, whatever its limit window', run: async () => {
      const calls = script(BBS, () => res(200, { id: 5, state: 'OPEN' }));
      noteLimited(BBS.key, { resetAt: NOW + 10 * MIN });
      assert.deepEqual(seen(await rejection(BBS.read({ env: offList }))), { name: 'Error', kind: 'auth',
        message: 'Bitbucket Server: bbs.example.com is not in WORCA_BB_SERVER_HOSTS (every caller is allow-list gated)' });
      assert.equal((await rejection(BBS.read({ env: { WORCA_BB_SERVER_HOSTS: 'other.example.com' } }))).message, BBS.noCredential, 'the credential is asked for first');
      assert.equal(calls.length, 0);
    } },
    { name: 'a Bitbucket URL off its API origin', run: async () => {
      const calls = script(BB, () => res(200));
      assert.deepEqual(seen(await rejection(bb.bbFetch('read', badUrl, { env: ENV }))), { name: 'Error', kind: 'failed', message: 'not a Bitbucket API URL' });
      assert.equal((await rejection(bb.bbFetch('read', badUrl, { env: {} }))).message, BB.noCredential, 'the credential is asked for first');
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
    { name: 'its refusals keep their words', run: async () => {
      const refused = async (location, o) => { const calls = script(BB, () => to(location)); return [seen(await rejection(BB.read(o))), calls.length]; };
      const failed = (message) => ({ name: 'Error', kind: 'failed', message });
      assert.deepEqual(await refused(STORAGE), [failed('Bitbucket redirected to logs.example-storage.net'), 1]);
      assert.deepEqual(await refused('http://logs.example-storage.net/x', { foreignRedirect: true }), [failed('Bitbucket redirected off https'), 1]);
      assert.deepEqual(await refused(BB_URL), [failed('Bitbucket redirected too many times'), 4]);
    } },
    { name: 'a write is never sent on', run: async () => {
      const calls = script(BB, () => to(BB_URL));
      assert.equal((await rejection(BB.read({ method: 'POST', body: {} }))).message, 'Bitbucket 302');
      assert.equal(calls.length, 1);
    } },
  ]);
});

test('an open limit window holds a read, never a write or a read inside one', async () => {
  const held = (a) => { noteLimited(a.key, { resetAt: NOW + 10 * MIN }); };
  // Each create reads the open pull request of the branch pair: Azure DevOps after its 409, the others first.
  const open = { [AZ.name]: { value: [{ pullRequestId: 9, status: 'active' }] },
    [BB.name]: { values: [{ id: 9, state: 'OPEN', source: { repository: { full_name: 'acme/api' } } }] },
    [BBS.name]: { values: [{ id: 9, state: 'OPEN', fromRef: { id: 'refs/heads/feat/x' }, toRef: { id: 'refs/heads/main' } }], isLastPage: true } };
  await each((a) => [
    { name: 'a read waits', run: async () => {
      const calls = script(a, () => res(200));
      held(a);
      const e = await rejection(a.read());
      assert.deepEqual([e.name, e.kind, e.status, e.host, e.resource, e.retryAt], ['RateLimitedError', 'rate-limited', 429, a.key.host, a.key.resource, NOW + 10 * MIN]);
      assert.equal(e.message, `${a.key.host} rate limit reached: Worca waits until 2026-11-15T12:10:00.000Z`);
      assert.equal(calls.length, 0);
    } },
    { name: 'a create does not', run: async () => {
      const calls = script(a, (url, init) => (init.method === 'POST' ? res(409, {}) : res(200, open[a.name])));
      held(a);
      const r = await a.pr.createPr({ base: 'main', head: 'feat/x', title: 'T', baseRepo: a.repo, pushRepo: a.repo, env: ENV });
      assert.deepEqual([r.ok, r.number, r.existed], [true, 9, true]);
      assert.deepEqual(calls.map((c) => c.method), a === AZ ? ['POST', 'GET'] : ['GET']);
    } },
  ]);
});

test('a failed lookup is "no pull request" unless the caller is strict; a watch gets the class of the failure', async () => {
  const URLS = { [AZ.name]: 'https://dev.azure.com/acme/Shop/_git/api/pullrequest/5', [BB.name]: 'https://bitbucket.org/acme/api/pull-requests/5', [BBS.name]: BBS_URL };
  const odd = (value) => { throw value; };
  await each((a) => [
    { name: 'lookup', run: async () => {
      const view = (strict) => a.pr.viewPr({ prUrl: URLS[a.name], env: ENV, strict });
      script(a, () => res(500));
      assert.equal(await view(false), null);
      assert.equal((await rejection(view(true))).status, 500);
      script(a, () => res(404));
      assert.equal(await view(true), null);
    } },
    { name: 'watch', run: async () => {
      const watch = async (answer) => { script(a, answer); return a.pr.prWatchSnapshot({ prUrl: URLS[a.name], env: ENV }); };
      const said = a === BBS ? '429: rate limit reached' : '429: slow down';
      assert.deepEqual(await watch(() => res(429, a.said('slow down'))), { ok: false, class: 'rate-limit', error: `${a.name} ${said}` });
      assert.equal((await watch(() => res(401))).class, 'auth');
      assert.deepEqual(await watch(() => odd(new TypeError('fetch failed'))), { ok: false, class: 'failed', error: `${a.name} unreachable: fetch failed` });
    } },
  ]);
});

test('the shared client: credential, URL check, limit window, headers, then the call', async () => {
  noWindows();
  limits.setNow(() => NOW);
  const steps = [];
  let off = false;
  const client = createRestClient({
    label: 'Forge', noCredential: 'no Forge token', refusal: () => null, errorText: (status) => `Forge ${status}`,
    check: (url, env) => { steps.push(`check ${env.LIST}`); if (off) throw fail('auth', 'off the list'); },
    headers: ({ auth }) => { steps.push('headers'); return { authorization: auth }; },
    send: async (at, init) => { steps.push(`send ${init.headers.authorization}`); return { res: res(200, { ok: 1 }), at }; },
  });
  const ask = (o = {}) => { steps.length = 0; return client.request('https://forge.example.com/x', { auth: 'tok', env: { LIST: 'l' }, ...o }); };
  await checkRows([
    { name: 'in that order', run: async () => {
      assert.deepEqual(await ask(), { status: 200, json: { ok: 1 } });
      assert.deepEqual(steps, ['check l', 'headers', 'send tok']);
    } },
    { name: 'no credential: the URL is not even looked at', run: async () => {
      assert.equal((await rejection(ask({ auth: null }))).message, 'no Forge token');
      assert.deepEqual(steps, []);
    } },
    { name: 'a refused URL: the credential goes into no header', run: async () => {
      off = true;
      try { assert.equal((await rejection(ask())).message, 'off the list'); } finally { off = false; }
      assert.deepEqual(steps, ['check l']);
    } },
    { name: 'an open window: no header; `gate: false` and a write pass it', run: async () => {
      noteLimited({ host: 'forge.example.com', resource: 'api' }, { resetAt: NOW + 10 * MIN });
      assert.equal((await rejection(ask())).kind, 'rate-limited');
      assert.deepEqual(steps, ['check l']);
      await ask({ gate: false });
      assert.deepEqual(steps, ['check l', 'headers', 'send tok']);
      await ask({ method: 'POST', body: {} });
      assert.deepEqual(steps, ['check l', 'headers', 'send tok']);
    } },
    { name: 'lookupFailure: null, a 404 always, else the classified error, a plain one as failed', run: () => {
      const e = fail('auth', 'no', { status: 401 });
      assert.deepEqual([lookupFailure(e, false), lookupFailure(fail('failed', 'gone', { status: 404 }), true), lookupFailure(null, false)], [null, null, null]);
      assert.throws(() => lookupFailure(e, true), (x) => x === e);
      assert.throws(() => lookupFailure(new TypeError('odd'), true), { kind: 'failed', message: 'odd' });
      assert.throws(() => lookupFailure('text', true), { kind: 'failed', message: 'text' });
    } },
    { name: 'watchFailure: rate-limit, auth, else failed', run: () => {
      assert.deepEqual(watchFailure(fail('rate-limited', 'slow', { status: 429 })), { ok: false, class: 'rate-limit', error: 'slow' });
      assert.deepEqual(watchFailure(fail('auth', 'no')), { ok: false, class: 'auth', error: 'no' });
      assert.deepEqual(watchFailure('text'), { ok: false, class: 'failed', error: 'text' });
      assert.deepEqual(watchFailure(null), { ok: false, class: 'failed', error: 'null' });
    } },
    { name: 'optional: a failed read is the fallback, a rate limit never', run: async () => {
      assert.equal(await optional(Promise.resolve(1), 2), 1);
      assert.equal(await optional(Promise.reject(fail('failed', 'x', { status: 500 })), 2), 2);
      const limit = fail('rate-limited', 'slow', { status: 429 });
      assert.equal(await rejection(optional(Promise.reject(limit), 2)), limit);
    } },
  ]);
});

const NO_GH = { GH_TOKEN: undefined, GITHUB_TOKEN: undefined, WORCA_GH_READ_TOKEN: undefined, WORCA_GH_WRITE_TOKEN: undefined,
  WORCA_GH_APP_ID: undefined, WORCA_GH_APP_KEY_FILE: undefined, WORCA_GH_APP_KEY_B64: undefined };

test('the git-free GitHub client notes a rate limit of its token for every reader of github.com, and only that', async () => {
  const CORE = { host: 'github.com', resource: 'core' };
  const answer = (status, headers = {}, message = 'x') => async () => new Response(JSON.stringify({ message }), { status, headers });
  /** One refused read: its code, how often the network was asked, the window on file after it. */
  const read = async ({ anonymous = false, network = async () => { throw new Error('the network was asked'); }, fetchImpl, override = null }) => {
    githubTesting.reset();
    noWindows();
    let asked = 0;
    globalThis.fetch = (...a) => { asked++; return network(...a); };
    if (override) githubTesting.setFetch(override);
    const again = () => withEnv({ ...NO_GH, ...(anonymous ? {} : { GH_TOKEN: 'gh-token' }) }, async () => {
      const { code } = await rejection(createGithubClient({ owner: 'acme', repo: 'api', fetchImpl }).json('GET', '/branches'));
      return { code, asked, window: limitBlocked(CORE) };
    });
    return { ...(await again()), again };
  };
  const spent = () => ({ 'retry-after': '90' });
  const about = (window, ms) => assert.ok(window && Math.abs(window.until - Date.now() - ms) < 20_000, `a window of about ${ms} ms, not ${JSON.stringify(window)}`);
  await checkRows([
    { name: 'a 429 with a token: held until Retry-After', run: async () => {
      const r = await read({ network: answer(429, spent()) });
      assert.deepEqual([r.code, r.asked], ['GITHUB_RATE_LIMITED', 1]);
      about(r.window, 90 * SEC);
    } },
    { name: 'a spent quota: held until its reset', run: async () => {
      const reset = Math.floor(Date.now() / 1000) + 1800;
      const r = await read({ network: answer(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) }) });
      assert.deepEqual(r.window, { until: reset * 1000 });
    } },
    { name: 'a write that hits the limit notes it too', run: async () => {
      githubTesting.reset();
      noWindows();
      globalThis.fetch = answer(429, spent());
      await withEnv({ ...NO_GH, GH_TOKEN: 'gh-token' }, () => rejection(createGithubClient({ owner: 'acme', repo: 'api', role: 'write' }).json('POST', '/git/refs', {})));
      about(limitBlocked(CORE), 90 * SEC);
    } },
    { name: 'without a token: the limit of an address, not of the token gh reads with', run: async () => {
      const r = await read({ anonymous: true, network: answer(429, spent()) });
      assert.deepEqual([r.code, r.asked, r.window], ['GITHUB_RATE_LIMITED', 1, null]);
    } },
    { name: 'a refusal that is no rate limit', run: async () => {
      const r = await read({ network: answer(403, {}, 'Resource not accessible') });
      assert.deepEqual([r.code, r.asked, r.window], ['GITHUB_FORBIDDEN', 1, null]);
    } },
    { name: 'a client\'s own fetch, or the scripted one of a test: nothing is noted', run: async () => {
      for (const o of [{ fetchImpl: answer(429, spent()) }, { override: answer(429, spent()) }]) {
        const r = await read(o);
        assert.deepEqual([r.code, r.asked, r.window], ['GITHUB_RATE_LIMITED', 0, null]);
      }
    } },
    { name: 'refused here while it is held: not noted again', run: async () => {
      const r = await read({ network: answer(429, spent()) });
      limits.clear();
      const second = await r.again();
      assert.deepEqual([second.code, second.asked, second.window], ['GITHUB_RATE_LIMITED', 1, null]);
    } },
  ]);
});
