// test/mcp-api-materialize.test.mjs — an api membership becomes a launcher stdio copy whose command is the API bridge:
// base URL and headers in declared env (secrets as refs), the definition as a file named by its digest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { materializeCopy, resolveMcpServers } from '../src/core/mcp/registry.mjs';
import { scopeLauncherEnv } from '../src/core/mcp/launch.mjs';
import { secretEnvName } from '../src/core/mcp/identity.mjs';
import { validateMcpDefinition, canonicalJson, defDigest } from '../src/core/mcp/definitions.mjs';
import { ensureApiDefs, apiDefPath } from '../src/core/mcp/api-defs.mjs';

const CTX = { env: {}, platform: 'linux', execPath: '/usr/bin/node', worcaRoot: '/opt/worca', apiDefs: '/home/u/.worca-cc/mcp-api' };
const LAUNCH = '/opt/worca/src/core/mcp/launch.mjs';
const BRIDGE = '/opt/worca/src/core/mcp/api-bridge.mjs';
const { def: DEF } = validateMcpDefinition({
  type: 'api', description: 'Lab',
  url: [{ field: 'host', prefix: 'https://' }, '/api/v2'],
  headers: { Authorization: { field: 'token', prefix: 'Bearer ' }, 'X-Lab': 'blue' },
  fields: [{ key: 'host', label: 'Host', required: true }, { key: 'token', label: 'Token', secret: true, required: true }],
  tools: [{ name: 'find', description: 'Find.', method: 'GET', path: '/x' }],
}, { name: 'lab', source: 'manual' });
const entry = (def = DEF) => ({ id: 'manual:lab', source: 'manual', name: 'lab', dir: null, code: null, pluginEnabled: true, base: 'lab', provisional: false, def });
const sec = (value) => ({ value, updatedAt: '2026-12-01T00:00:00Z' });
const mat = (o = {}, ctx = {}) => materializeCopy({ entry: entry(o.def), values: o.values ?? { host: 'lab.example' },
  secrets: o.secrets ?? { token: sec('tok-123456') }, copy: 'lab_team', name: 'lab_team' }, { ...CTX, ...ctx });

test('api: a launcher stdio entry running the bridge; URL and headers in declared env; secrets as refs', () => {
  const r = mat();
  const digest = defDigest(DEF);
  const ref = `\${${secretEnvName('lab_team', 'token')}}`;
  assert.deepEqual(r.server, {
    type: 'stdio', command: '/usr/bin/node',
    args: [LAUNCH, '--copy', 'lab_team', '--env', 'WORCA_API_URL,WORCA_API_H0,WORCA_API_H1', '--', '/usr/bin/node', BRIDGE,
      '--def', join(CTX.apiDefs, `${digest}.json`), '--digest', digest],
    env: { MCPCHILD_WORCA_API_URL: 'https://lab.example/api/v2', MCPCHILD_WORCA_API_H0: `Authorization: Bearer ${ref}`, MCPCHILD_WORCA_API_H1: 'X-Lab: blue' },
  });
  assert.deepEqual(r.env, { [secretEnvName('lab_team', 'token')]: 'tok-123456' });
  assert.deepEqual(r.secretValues, ['tok-123456']);
  assert.ok(!r.server.args.join(' ').includes('tok-123456'), 'no secret in argv');
});

test('api: the http checks apply (missing field, bad URL); no folder for the files is a skip', () => {
  assert.deepEqual(mat({ secrets: {} }), { reason: 'missing:token' });
  assert.deepEqual(mat({ values: { host: 'lab.example/x?token=abc' } }), { reason: 'invalid-url' });
  assert.deepEqual(mat({}, { apiDefs: null }), { reason: 'api-def-missing' });
});

test('api: the fingerprint follows the definition, so an edited tool list makes the Test stale', () => {
  const edited = { ...DEF, tools: [{ ...DEF.tools[0], description: 'Find more.' }] };
  assert.notEqual(mat().fingerprint, mat({ def: edited }).fingerprint);
});

test('api on Codex: scopeLauncherEnv prefixes the bridge env per copy like any launcher copy', () => {
  const scoped = scopeLauncherEnv(mat().server);
  assert.ok(scoped.args.includes('--env-prefix'));
  assert.ok(Object.keys(scoped.env).every((k) => /^MCPCHILD_[0-9A-F]{8}_WORCA_API_/.test(k)));
});

test('resolveMcpServers starts an api copy like any other and grants its tools', () => {
  const store = {
    catalog: [entry()], bases: { 'manual:lab': 'lab' }, teams: {}, projects: {},
    sets: { general: { id: 'general', name: 'General', slug: 'general', members: [{ server: 'manual:lab', enabled: true, values: { host: 'lab.example' } }] } },
    secrets: { general: { 'manual:lab': { token: sec('tok-123456') } } }, tests: {},
  };
  const r = resolveMcpServers({ surface: 'ask', targets: [], store, ...CTX });
  assert.deepEqual(r.skipped, []);
  assert.deepEqual(Object.keys(r.servers), ['lab']);
  assert.equal(r.servers.lab.type, 'stdio');
  assert.deepEqual(r.grants, ['mcp__lab']);
});

test('ensureApiDefs writes each api definition once, named by its digest, and heals a changed file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'worca-apidefs-'));
  try {
    const catalog = [entry(), { def: { type: 'http', url: 'https://x' } }];
    const digest = defDigest(DEF);
    assert.deepEqual(ensureApiDefs(catalog, { dir, id: null }), [digest]);
    const file = apiDefPath(dir, digest);
    assert.equal(readFileSync(file, 'utf8'), canonicalJson(DEF));
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(ensureApiDefs(catalog, { dir, id: null }), [], 'unchanged: nothing written');
    writeFileSync(file, '{}');
    assert.deepEqual(ensureApiDefs(catalog, { dir, id: null }), [digest]);
    assert.deepEqual(ensureApiDefs([], { dir, id: null }), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
