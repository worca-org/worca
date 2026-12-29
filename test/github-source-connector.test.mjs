import { test } from 'node:test';
import assert from 'node:assert/strict';

import createTaskSource from '../plugins/github-source/connector/index.mjs';

function res(status, body, headers = {}) {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (k) => h[k.toLowerCase()] ?? null },
    json: async () => body,
  };
}
function memState(seed = {}) {
  const m = new Map(Object.entries(seed));
  return { get: async (k) => (m.has(k) ? m.get(k) : null), set: async (k, v) => { m.set(k, v); }, _m: m };
}
function makeCtx(config = { token: 'tok' }, state = memState()) {
  return { apiVersion: 1, config, state, log: () => {} };
}
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    for (const r of routes) {
      if (r.match.test(String(url)) && (!r.method || r.method === (init.method || 'GET'))) {
        return typeof r.reply === 'function' ? r.reply(String(url), init) : r.reply;
      }
    }
    throw new Error(`unrouted fetch: ${init.method || 'GET'} ${url}`);
  };
  fn.calls = calls;
  return fn;
}

test('a finished run comments on its GitHub issue and closes it only when that is set up', async () => {
  const routes = [
    { match: /\/issues\/7\/comments$/, method: 'POST', reply: res(201, {}) },
    { match: /\/issues\/7$/, method: 'PATCH', reply: res(200, {}) },
  ];
  const args = { status: 'completed', summary: 'All done', links: [{ title: 'PR', url: 'https://x/pr/1' }] };

  const fetchYes = fakeFetch(routes);
  await createTaskSource(makeCtx({ token: 'tok', closeOnComplete: 'yes' }), { fetch: fetchYes })
    .reportResult('acme/api#7', args);
  const post = fetchYes.calls.find((c) => (c.init.method || 'GET') === 'POST');
  assert.match(JSON.parse(post.init.body).body, /All done/);
  assert.match(JSON.parse(post.init.body).body, /https:\/\/x\/pr\/1/);
  const patch = fetchYes.calls.find((c) => c.init.method === 'PATCH');
  assert.ok(patch, 'closeOnComplete=yes + status completed must PATCH the issue closed');
  assert.deepEqual(JSON.parse(patch.init.body), { state: 'closed', state_reason: 'completed' });

  const fetchNo = fakeFetch(routes);
  await createTaskSource(makeCtx({ token: 'tok', closeOnComplete: 'no' }), { fetch: fetchNo })
    .reportResult('acme/api#7', args);
  assert.ok(!fetchNo.calls.some((c) => c.init.method === 'PATCH'), 'closeOnComplete=no must never close');
});
