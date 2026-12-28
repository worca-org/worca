import { test } from 'node:test';
import assert from 'node:assert/strict';
import createTaskSource, { isCloud } from '../plugins/jira-source/connector/index.mjs';
import { checkRows } from './helpers/rows.mjs';

function res(status, body, headers = {}) {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return { status, ok: status >= 200 && status < 300, headers: { get: (k) => h[k.toLowerCase()] ?? null }, json: async () => body };
}
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : undefined, headers: init.headers || {} });
    for (const r of routes) {
      if (r.match.test(String(url)) && (!r.method || r.method === (init.method || 'GET'))) return typeof r.reply === 'function' ? r.reply(String(url), init) : r.reply;
    }
    throw new Error(`unrouted fetch: ${init.method || 'GET'} ${url}`);
  };
  fn.calls = calls;
  return fn;
}
const CLOUD = { baseUrl: 'https://acme.atlassian.net', email: 'ann@acme.test', token: 'tok', transitionOnComplete: '' };
const makeCtx = (config = {}, { seed } = {}) => {
  const cfg = { ...CLOUD, ...config };
  const base = String(cfg.baseUrl || '').trim().replace(/\/+$/, '');
  const map = new Map();
  const known = seed === undefined ? (isCloud(base) ? 'cloud' : 'datacenter') : seed;
  if (known) map.set(`deployment:${base}`, known);
  return { apiVersion: 5, profile: 'acme', config: cfg, log: () => {},
    state: { map, get: async (k) => map.get(k) ?? null, set: async (k, v) => { map.set(k, v); } } };
};
const issue = (key, fields = {}) => ({ key, fields: { summary: `Issue ${key}`, status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
  labels: ['a', 'b'], updated: '2026-09-01T00:00:00.000+0000', ...fields } });

test('a finished run comments on its Jira ticket and moves it only when that is set up; a failed run never moves it', async () => {
  const TRANSITIONS = { transitions: [{ id: '21', name: 'Start', to: { name: 'In Progress' } }, { id: '31', name: 'Resolve', to: { name: 'Done' } }] };
  const routes = (status = 'In Progress') => [
    { match: /\/issue\/SHOP-12\/comment$/, method: 'POST', reply: res(201, { id: '99' }) },
    { match: /\/issue\/SHOP-12\/transitions$/, method: 'POST', reply: res(204, null) },
    { match: /\/issue\/SHOP-12\/transitions$/, reply: res(200, TRANSITIONS) },
    { match: /\/issue\/SHOP-12\?fields=status$/, reply: res(200, issue('SHOP-12', { status: { name: status } })) },
  ];
  const result = { status: 'completed', summary: 'done', links: [{ title: 'Pull request', url: 'https://github.com/acme/shop/pull/5' }], inputs: { writeBack: 'yes' } };
  await checkRows([
    { name: 'no transition configured → comment only, links as wiki bullets', run: async () => {
      const fetch = fakeFetch(routes());
      await createTaskSource(makeCtx(), { fetch }).reportResult('SHOP-12', result);
      assert.deepEqual(fetch.calls.map((c) => c.method), ['POST']);
      assert.equal(fetch.calls[0].url, 'https://acme.atlassian.net/rest/api/2/issue/SHOP-12/comment');
      assert.deepEqual(fetch.calls[0].body, { body: 'done\n\n* [Pull request|https://github.com/acme/shop/pull/5]' });
    } },
    { name: 'configured by status name (to.name) → read status, list transitions, POST transition, THEN one comment saying so', run: async () => {
      const fetch = fakeFetch(routes());
      const out = await createTaskSource(makeCtx({ transitionOnComplete: 'done' }), { fetch }).reportResult('SHOP-12', result);
      assert.deepEqual(fetch.calls.map((c) => c.method), ['GET', 'GET', 'POST', 'POST']);
      assert.deepEqual(fetch.calls[2].body, { transition: { id: '31' } });
      assert.match(fetch.calls[3].url, /\/comment$/);
      assert.equal(fetch.calls[3].body.body, 'done\n\nMoved to Done.\n\n* [Pull request|https://github.com/acme/shop/pull/5]');
      assert.deepEqual(out, { commented: true, transitioned: true });
    } },
    { name: 'configured by transition name', run: async () => {
      const fetch = fakeFetch(routes());
      await createTaskSource(makeCtx({ transitionOnComplete: 'Resolve' }), { fetch }).reportResult('SHOP-12', result);
      assert.deepEqual(fetch.calls[2].body, { transition: { id: '31' } });
    } },
    { name: 'a failed transition POST throws before any comment (a retry posts once)', run: async () => {
      const fetch = fakeFetch([{ match: /\/transitions$/, method: 'POST', reply: res(400, { errorMessages: ['Field resolution is required'] }) }, ...routes()]);
      await assert.rejects(createTaskSource(makeCtx({ transitionOnComplete: 'Done' }), { fetch }).reportResult('SHOP-12', result), /resolution is required/);
      assert.equal(fetch.calls.some((c) => /\/comment$/.test(c.url)), false);
    } },
    { name: 'failed run → comment only', run: async () => {
      const fetch = fakeFetch(routes());
      await createTaskSource(makeCtx({ transitionOnComplete: 'Done' }), { fetch }).reportResult('SHOP-12', { ...result, status: 'failed' });
      assert.deepEqual(fetch.calls.map((c) => c.method), ['POST']);
    } },
    ...['started', 'pr-opened'].map((status) => ({ name: `${status} → comment only, even when configured`, run: async () => {
      const fetch = fakeFetch(routes());
      await createTaskSource(makeCtx({ transitionOnComplete: 'Done' }), { fetch }).reportResult('SHOP-12', { ...result, status });
      assert.deepEqual(fetch.calls.map((c) => c.method), ['POST']);
      assert.match(fetch.calls[0].url, /\/comment$/);
    } })),
    { name: 'already in the target status → no transition calls', run: async () => {
      const fetch = fakeFetch(routes('Done'));
      await createTaskSource(makeCtx({ transitionOnComplete: 'Done' }), { fetch }).reportResult('SHOP-12', result);
      assert.deepEqual(fetch.calls.map((c) => c.method), ['GET', 'POST']);
    } },
    { name: 'no matching transition → the comment says so on the ticket, no throw', run: async () => {
      const fetch = fakeFetch(routes());
      const out = await createTaskSource(makeCtx({ transitionOnComplete: 'Shipped' }), { fetch }).reportResult('SHOP-12', result);
      assert.deepEqual(out, { commented: true, transitioned: false });
      assert.deepEqual(fetch.calls.map((c) => c.method), ['GET', 'GET', 'POST']);
      assert.match(fetch.calls[2].body.body, /Shipped/);
    } },
    { name: 'write-back is opt-in: "no" or no writeBack pinned on the run → nothing posted', run: async () => {
      for (const inputs of [{ writeBack: 'no' }, {}, undefined]) {
        const fetch = fakeFetch(routes());
        await createTaskSource(makeCtx({ transitionOnComplete: 'Done' }), { fetch }).reportResult('SHOP-12', { ...result, inputs });
        assert.equal(fetch.calls.length, 0, JSON.stringify(inputs));
      }
    } },
    { name: 'a bad id throws kind plugin, no request', run: async () => {
      const fetch = fakeFetch(routes());
      await assert.rejects(createTaskSource(makeCtx(), { fetch }).reportResult('nope', result), { kind: 'plugin' });
      assert.equal(fetch.calls.length, 0);
    } },
    { name: 'capabilities follow the per-run writeBack input (absent = no)', run: () => {
      const src = createTaskSource(makeCtx(), { fetch: fakeFetch([]) });
      assert.equal(src.capabilities({ inputs: { writeBack: 'no' } }).writeBack, false);
      assert.equal(src.capabilities({ inputs: { writeBack: 'yes' } }).writeBack, true);
      assert.equal(src.capabilities({ inputs: {} }).writeBack, false);
      assert.equal(src.capabilities().writeBack, false);
    } },
  ]);
});
