import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { addProject } from '../src/core/projects.mjs';
import { readMcpStore } from '../src/core/mcp/store.mjs';
import { entryHash } from '../src/core/mcp/team.mjs';
import { requiredOf } from '../src/core/mcp/registry.mjs';
import { cachedPolicyHomes } from '../src/core/policy/cache.mjs';
import { writeTeamPolicyPrefs } from '../src/core/config.mjs';

useTempHome(after);

let srv, base;
const JSONH = { 'Content-Type': 'application/json' };
const call = async (method, p, b) => {
  const r = await fetch(`${base}${p}`, { method, ...(b !== undefined ? { headers: JSONH, body: JSON.stringify(b) } : {}) });
  const text = await r.text();
  return { status: r.status, text, body: text ? JSON.parse(text) : null };
};
const enc = encodeURIComponent;

before(async () => {
  const { app } = await import('../ui/server.mjs');
  srv = appServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => { if (srv) await new Promise((r) => srv.close(r)); });

test('a team\'s MCP server is installed as the person reviewed it: a definition changed since then needs a new review', async () => {
  const server = (command) => ({ name: 'tool', type: 'stdio', command, fields: [] });
  const teamLists = (command) => {
    writeTeamPolicyPrefs('web-1a2b3c4d', { present: true, docKnown: true, slug: 'acme/web', doc: { schema: 1, fields: { 'mcp.required': { kind: 'soft', value: [server(command)] } } } });
    return entryHash(requiredOf(cachedPolicyHomes()[0].doc)[0]);
  };
  const act = (action, seen) => call('POST', `/api/mcp/teams/${enc('acme/web')}/members/${enc('policy:acme/web/tool')}/${action}`, { expectHash: seen });
  const runs = async () => { const s = await readMcpStore(); return [s.policy['acme/web/tool']?.def.command, s.teams['acme/web']?.members['policy:acme/web/tool']?.consent]; };
  const v1 = teamLists('no-tool-1');
  const v2 = teamLists('no-tool-2');
  assert.equal((await act('install', v1)).status, 409);
  assert.deepEqual(await runs(), [undefined, undefined], 'nothing saved');
  assert.equal((await act('install', v2)).status, 200);
  assert.deepEqual(await runs(), ['no-tool-2', v2]);
  const v3 = teamLists('no-tool-3');
  for (const [action, seen] of [['update', v2], ['turn-on', v3], ['turn-on', v2], ['install', v3]]) assert.equal((await act(action, seen)).status, 409, action);
  assert.deepEqual(await runs(), ['no-tool-2', v2], 'the reviewed one keeps running');
  assert.equal((await act('update', v3)).status, 200);
  assert.deepEqual(await runs(), ['no-tool-3', v3]);

  const dir = tmpDir('worca-cc-mcp-');
  const [{ key: projectKey }] = await addProject({ name: 'web', path: dir });
  const importOf = (command, more) => {
    writeFileSync(join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { search: { command } } }));
    return call('POST', '/api/mcp/import', { projectKey, servers: [{ id: `claude-code:project@${projectKey}:search` }], ...more });
  };
  const { digest } = (await importOf('no-tool-1')).body;
  const late = await importOf('no-tool-2', { apply: true, digest });
  assert.deepEqual([late.status, late.body.code, (await readMcpStore()).manual.search], [409, 'IMPORT_CHANGED', undefined], 'an import that changed after the review is not taken');
});

test('memberships: add, secrets never echoed, echo marker ignored, unknown server 404, Team DELETE refused', async () => {
  assert.equal((await call('POST', '/api/mcp/servers', { name: 'postgres-ro', type: 'stdio', command: 'npx', args: ['pg', { field: 'database' }], env: { PGPASSWORD: { field: 'password' } },
    fields: [{ key: 'database', label: 'Database URL', required: true }, { key: 'password', label: 'Password', secret: true, required: true }] })).status, 200);
  assert.equal((await call('POST', '/api/mcp/sets', { name: 'Billing' })).status, 200);
  let r = await call('PUT', `/api/mcp/sets/billing/members/${enc('manual:postgres-ro')}`,
    { enabled: true, values: { database: 'postgresql://ro@db/billing' }, secrets: { password: 'pw-billing-12345' } });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.text.includes('pw-billing-12345'), false);
  r = await call('PUT', `/api/mcp/sets/billing/members/${enc('manual:postgres-ro')}`, { secrets: { password: { set: true } } });
  assert.equal(r.status, 200);
  const snap = await readMcpStore();
  assert.equal(snap.secrets.billing['manual:postgres-ro'].password.value, 'pw-billing-12345', 'the { set: true } echo keeps the secret');
  r = await call('GET', '/api/mcp/sets/billing');
  assert.equal(r.status, 200);
  assert.equal(r.text.includes('pw-billing-12345'), false, 'a secret value never leaves');
  assert.equal(r.body.members[0].fields.find((f) => f.key === 'password').state.set, true);
  r = await call('PUT', `/api/mcp/sets/billing/members/${enc('manual:ghost')}`, { enabled: true });
  assert.equal(r.status, 404);
  r = await call('PUT', `/api/mcp/sets/billing/members/${enc('manual:postgres-ro')}`, { enabled: 'yes' });
  assert.equal(r.status, 400);
  r = await call('PUT', `/api/mcp/sets/billing/members/${enc('manual:postgres-ro')}`, { secrets: { password: 7 } });
  assert.equal(r.status, 400);
  r = await call('PUT', `/api/mcp/sets/billing/members/${enc('manual:postgres-ro')}`, { values: { database: 5 } });
  assert.equal(r.status, 400);
  r = await call('DELETE', `/api/mcp/sets/team-acme-platform-9333/members/${enc('manual:postgres-ro')}`);
  assert.equal(r.status, 409);
});

