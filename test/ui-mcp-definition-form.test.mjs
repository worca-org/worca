import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { checkRows } from './helpers/rows.mjs';
import { compileDefinition, formFromDefinition, blankDefinitionForm } from '../ui/public/mcp-definition-form.mjs';

const doc = new JSDOM('<!doctype html><body></body>').window.document;
const form = (over) => ({ ...blankDefinitionForm(), ...over });

test('Edit round trip: a form-made definition and any server-accepted stored definition save back unchanged', async () => {
  await checkRows([
    { name: 'Edit round trip: a definition the form made reads back into the same definition', run: () => {
      for (const f of [
        form({ name: 'pg', command: '/usr/bin/pg-mcp', args: '--db\n{database}', rows: [{ key: 'PGPASSWORD', value: '', perSet: true, secret: true }], description: 'd' }),
        form({ name: 'lin', type: 'http', url: 'https://x/{org}/mcp', bearer: true, rows: [{ key: 'X-Team', value: 'a', perSet: true, secret: false }, { key: 'X-Fixed', value: 'b', perSet: false, secret: false }] }),
      ]) {
        const { def } = compileDefinition(f);
        assert.deepEqual(compileDefinition(formFromDefinition(f.name, def)).def, def);
      }
    } },
    { name: 'Edit round trip: any stored definition the server accepts saves back unchanged (labels, required, oauth, affixes, shared fields)', run: async () => {
      const { validateMcpDefinition } = await import('../src/core/mcp/definitions.mjs');
      const norm = (def) => validateMcpDefinition(JSON.parse(JSON.stringify(def)), { name: 'srv', source: 'manual' });
      const F = (key, extra = {}) => ({ key, label: key, required: true, ...extra });
      for (const raw of [
        { type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-postgres', { field: 'database' }], env: { PGPASSWORD: { field: 'password' } },
          fields: [F('database', { label: 'Database URL' }), F('password', { label: 'Password', secret: true })], description: 'Read-only replica' },
        { type: 'http', url: 'https://mcp.sentry.dev/mcp', headers: { Authorization: { field: 'token', prefix: 'Bearer ' }, 'X-Sentry-Org': { field: 'org' } },
          fields: [F('token', { label: 'Sentry token', secret: true, oauth: true }), F('org', { label: 'Organization' })], description: '' },
        { type: 'stdio', command: 'pg-mcp', args: [], env: { DATABASE_URL: { field: 'pw', prefix: 'postgres://app:', suffix: '@db/app' } }, fields: [F('pw', { secret: true })], description: '' },
        { type: 'http', url: 'https://x.example.com/mcp', headers: { Authorization: { field: 'token', prefix: 'Bearer ' } }, fields: [F('token', { secret: true })], description: '' },
        { type: 'http', url: 'https://x.example.com/mcp', headers: { Authorization: { field: 'key', prefix: 'Token ' } }, fields: [F('key', { secret: true })], description: '' },
        { type: 'stdio', command: 'x', args: [], env: { API_KEY: { field: 'API_KEY' }, REGION: { field: 'REGION' }, ZONE: { field: 'ZONE' } },
          fields: [F('API_KEY', { secret: true, required: false }), F('REGION', { default: 'eu' }), F('ZONE', { required: false })], description: '' },
        { type: 'stdio', command: 'x', args: [{ field: 'db', prefix: '--db=' }], env: {}, fields: [F('db', { required: false, default: 'main' })], description: '' },
        { type: 'stdio', command: 'x', args: [{ field: 'db', prefix: '--db=' }], env: { DB: { field: 'db' } }, fields: [F('db')], description: '' },
        { type: 'http', url: ['https://x.example.com/', { field: 'team' }, '/mcp'], headers: { 'X-Team': { field: 'team' } }, fields: [F('team')], description: '' },
        { type: 'http', url: [{ field: 'host', prefix: 'https://' }, '/mcp'], headers: {}, fields: [F('host')], description: '' },
        { type: 'http', url: [{ field: 'host', prefix: 'https://', suffix: ':8443' }, '/', { field: 'team' }, '/mcp'], headers: {}, fields: [F('host'), F('team')], description: '' },
        { type: 'sse', url: { field: 'host', prefix: 'https://', suffix: '/sse' }, headers: {}, fields: [F('host')], description: '' },
      ]) {
        const before = norm(raw);
        assert.ok(before.def, before.errors.join('; '));
        const out = compileDefinition(formFromDefinition('srv', JSON.parse(JSON.stringify(before.def))));
        assert.deepEqual(out.errors, [], JSON.stringify(raw));
        assert.deepEqual(norm(out.def).def, before.def, JSON.stringify(raw));
      }
      const { materializeCopy } = await import('../src/core/mcp/registry.mjs');
      const resolved = (def) => {
        const r = materializeCopy({ entry: { id: 'manual:srv', source: 'manual', name: 'srv', dir: null, def }, values: { host: 'mcp.acme.io:8443' }, copy: 'srv', name: 'srv' },
          { platform: 'linux', execPath: '/usr/bin/node', worcaRoot: '/opt/worca' });
        return r.reason || r.server.url;
      };
      const stored = norm({ type: 'http', url: [{ field: 'host', prefix: 'https://' }, '/mcp'], fields: [F('host')], description: '' }).def;
      assert.equal(resolved(stored), 'https://mcp.acme.io:8443/mcp');
      assert.equal(resolved(norm(compileDefinition(formFromDefinition('srv', JSON.parse(JSON.stringify(stored)))).def).def), 'https://mcp.acme.io:8443/mcp');
      const edited = formFromDefinition('srv', JSON.parse(JSON.stringify(stored)));
      edited.url = 'https://mcp.acme.io/{host}/mcp';
      assert.deepEqual(compileDefinition(edited).def.url, ['https://mcp.acme.io/', { field: 'host' }, '/mcp']);
      assert.equal(formFromDefinition('srv', { type: 'http', url: ['https://x.example.com/', { field: 'team', suffix: '/mcp' }], fields: [F('team')] }).url,
        'https://x.example.com/{team}/mcp');
    } },
  ]);
});

