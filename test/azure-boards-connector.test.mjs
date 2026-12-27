import { test } from 'node:test';
import assert from 'node:assert/strict';
import createTaskSource from '../plugins/azure-boards-source/connector/index.mjs';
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
const makeCtx = (config = {}) => ({ apiVersion: 1, config: { organization: 'acme', token: 'pat', closeOnComplete: 'no', ...config },
  state: { get: async () => null, set: async () => {} }, log: () => {} });
const wi = (id, fields = {}) => ({ id, fields: { 'System.Id': id, 'System.Title': `Item ${id}`, 'System.State': 'Active', 'System.Tags': 'a; b',
  'System.ChangedDate': '2026-09-01T00:00:00Z', 'System.WorkItemType': 'Bug', 'System.TeamProject': 'Shop', ...fields } });

test('a finished run comments on its Azure item and closes it only when that is set up; a failed run never closes it', async () => {
  const STATES = { value: [{ name: 'New', category: 'Proposed' }, { name: 'Active', category: 'InProgress' },
    { name: 'Resolved', category: 'Resolved' }, { name: 'Closed', category: 'Completed' }] };
  const routes = (state = 'Active') => [
    { match: /\/comments/, method: 'POST', reply: res(200, {}) },
    { match: /\/workitems\/12\?api-version/, method: 'PATCH', reply: res(200, {}) },
    { match: /\/workitemtypes\/Bug\/states/, reply: res(200, STATES) },
    { match: /\/workitems\/12\?\$expand/, reply: res(200, wi(12, { 'System.State': state })) },
  ];
  const result = { status: 'completed', summary: 'done', links: [{ title: 'PR', url: 'https://dev.azure.com/acme/Shop/_git/api/pullrequest/5' }] };
  await checkRows([
    { name: 'yes + completed → comment, read type, read states, PATCH to Closed (json-patch)', run: async () => {
      const fetch = fakeFetch(routes());
      await createTaskSource(makeCtx({ closeOnComplete: 'yes' }), { fetch }).reportResult('acme/Shop#12', result);
      assert.deepEqual(fetch.calls.map((c) => c.method), ['POST', 'GET', 'GET', 'PATCH']);
      assert.equal(fetch.calls[0].body.text, '<p>done</p><ul><li><a href="https://dev.azure.com/acme/Shop/_git/api/pullrequest/5">PR</a></li></ul>');
      const patch = fetch.calls[3];
      assert.equal(patch.url, 'https://dev.azure.com/acme/Shop/_apis/wit/workitems/12?api-version=7.1');
      assert.equal(patch.headers['content-type'], 'application/json-patch+json');
      assert.deepEqual(patch.body, [{ op: 'add', path: '/fields/System.State', value: 'Closed' }]);
    } },
    { name: 'no → comment only', run: async () => {
      const fetch = fakeFetch(routes());
      await createTaskSource(makeCtx({ closeOnComplete: 'no' }), { fetch }).reportResult('acme/Shop#12', result);
      assert.deepEqual(fetch.calls.map((c) => c.method), ['POST']);
    } },
    { name: 'yes + failed → comment only', run: async () => {
      const fetch = fakeFetch(routes());
      await createTaskSource(makeCtx({ closeOnComplete: 'yes' }), { fetch }).reportResult('acme/Shop#12', { ...result, status: 'failed' });
      assert.deepEqual(fetch.calls.map((c) => c.method), ['POST']);
    } },
    ...['started', 'pr-opened'].map((status) => ({ name: `yes + ${status} (a run event, #1456) → comment only`, run: async () => {
      const fetch = fakeFetch(routes());
      await createTaskSource(makeCtx({ closeOnComplete: 'yes' }), { fetch }).reportResult('acme/Shop#12', { ...result, status });
      assert.deepEqual(fetch.calls.map((c) => c.method), ['POST']);
    } })),
    { name: 'already in the Completed category → no PATCH', run: async () => {
      const fetch = fakeFetch(routes('Closed'));
      await createTaskSource(makeCtx({ closeOnComplete: 'yes' }), { fetch }).reportResult('acme/Shop#12', result);
      assert.deepEqual(fetch.calls.map((c) => c.method), ['POST', 'GET', 'GET']);
      assert.match(fetch.calls[2].url, /\/workitemtypes\/Bug\/states\?api-version=7\.1-preview\.1$/);
    } },
    { name: 'a multi-line markdown summary becomes HTML, not one escaped line', run: async () => {
      const fetch = fakeFetch(routes());
      const summary = ['### Worca CC run `r-1` — completed', '', '**Fix <it>**', '', '- Diffstat: 2 changed, 0 new, 0 deleted, +3 / -1',
        '- Branch: `worca/x`', '', 'Key things to check:', '- [major] Null check (`src/a.mjs`)'].join('\n');
      await createTaskSource(makeCtx(), { fetch }).reportResult('acme/Shop#12', { status: 'completed', summary, links: [] });
      assert.equal(fetch.calls[0].body.text,
        '<h3>Worca CC run <code>r-1</code> — completed</h3><p><b>Fix &lt;it&gt;</b></p>'
        + '<ul><li>Diffstat: 2 changed, 0 new, 0 deleted, +3 / -1</li><li>Branch: <code>worca/x</code></li></ul>'
        + '<p>Key things to check:</p><ul><li>[major] Null check (<code>src/a.mjs</code>)</li></ul>');
    } },
    { name: 'a bad id throws kind plugin, no request (the host must not record ok:true)', run: async () => {
      const fetch = fakeFetch(routes());
      await assert.rejects(createTaskSource(makeCtx(), { fetch }).reportResult('nope', result), { kind: 'plugin' });
      assert.equal(fetch.calls.length, 0);
    } },
  ]);
});
