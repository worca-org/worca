import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as serverPr from '../src/core/pr/bitbucket-server.mjs';

const ENV = { WORCA_BB_SERVER_HOSTS: 'bbs.example.com', WORCA_BB_SERVER_TOKEN: 'tok' };
const REPO = { name: 'origin', host: 'bbs.example.com', owner: 'PROJ', repo: 'api' };
const PR_URL = 'https://bbs.example.com/projects/PROJ/repos/api/pull-requests/7';

const res = (status, body) => ({ status, ok: status >= 200 && status < 300,
  headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) });
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : undefined, authorization: (init.headers || {}).authorization });
    for (const r of routes) if (r.match.test(u) && (!r.method || r.method === (init.method || 'GET'))) return typeof r.reply === 'function' ? r.reply(u, init) : r.reply;
    throw new Error(`unrouted ${init.method || 'GET'} ${u}`);
  };
  fn.calls = calls;
  return fn;
}
const prJson = (extra = {}) => ({ id: 7, state: 'OPEN', version: 1, title: 'T',
  fromRef: { id: 'refs/heads/feat/x', repository: { slug: 'api', project: { key: 'PROJ' } } },
  toRef: { id: 'refs/heads/main' }, ...extra });
afterEach(() => serverPr._testing.reset());

test('a new pull request goes to the project and repository of the remote, with the token as Bearer', async () => {
  const f = fakeFetch([
    { match: /pull-requests\?state=OPEN/, reply: res(200, { values: [], isLastPage: true }) },
    { match: /pull-requests$/, method: 'POST', reply: res(201, prJson({ id: 9 })) },
  ]);
  serverPr._testing.setFetch(f);
  const r = await serverPr.createPr({ base: 'main', head: 'feat/x', title: 'T', body: 'B', baseRepo: REPO, env: ENV });
  assert.deepEqual(r, { ok: true, url: PR_URL.replace('/7', '/9'), number: 9, existed: false });
  const post = f.calls.find((c) => c.method === 'POST');
  assert.equal(post.authorization, 'Bearer tok');
  assert.deepEqual(post.body.fromRef, { id: 'refs/heads/feat/x', repository: { slug: 'api', project: { key: 'PROJ' } } });
  assert.deepEqual(post.body.toRef, { id: 'refs/heads/main', repository: { slug: 'api', project: { key: 'PROJ' } } });
});
