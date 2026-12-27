import { test } from 'node:test';
import assert from 'node:assert/strict';
import createTaskSource from '../plugins/azure-boards-source/connector/index.mjs';
import { fakeAzureBoards } from './helpers/fake-azure-boards.mjs';

function site(o = {}) {
  const ado = fakeAzureBoards(o);
  const logs = [];
  const ctx = { apiVersion: 5, profile: 'work', log: (level, msg) => { logs.push(`${level} ${msg}`); },
    config: { organization: 'acme', token: 'pat', closeOnComplete: o.close ?? 'no' }, state: { get: async () => null, set: async () => {} } };
  return { ado, logs, src: createTaskSource(ctx, { fetch: ado.fetch }) };
}

const RESULT = { status: 'completed', summary: 'done', links: [{ title: 'PR', url: 'https://dev.azure.com/acme/Shop/_git/api/pullrequest/5' }] };
async function report(move, { type = 'Bug', state = 'Active', ...more } = {}) {
  const s = site({ items: [{ id: 12, project: 'Shop', type, state }], ...more });
  const out = await s.src.reportResult('acme/Shop#12', { ...RESULT, move });
  const w = s.ado.items.get(12);
  return { out, comment: w.comments.at(-1), state: w.state, calls: s.ado.requests.map((r) => r.method),
    patches: s.ado.requests.filter((r) => r.method === 'PATCH').map((r) => r.body), ...s };
}

test("Any Done status: the type's Completed state, moved first, then one comment", async () => {
  const r = await report({ category: 'done' });
  assert.deepEqual(r.patches, [[{ op: 'add', path: '/fields/System.State', value: 'Closed' }]]);
  assert.deepEqual([r.out.commented, r.out.moved], [true, { from: 'Active', to: 'Closed' }]);
  assert.ok(r.comment.includes(RESULT.links[0].url));
  assert.deepEqual(r.calls, ['GET', 'GET', 'PATCH', 'POST'], 'read the item, its type\'s states, move, then comment');
  assert.equal((await report({ category: 'done' }, { state: 'Resolved' })).out.moved.to, 'Closed', 'Resolved is not done yet');
  assert.equal((await report({ category: 'done' }, { type: 'Shipping Note', state: 'Draft' })).out.moved.to, 'Shipped');
});

