import { test } from 'node:test';
import assert from 'node:assert/strict';
import { materializeCopy } from '../src/core/mcp/registry.mjs';
import { secretEnvName } from '../src/core/mcp/identity.mjs';

const CTX = { env: { MCP_ORG_TOKEN: 'org-token-from-env', MCP_EMPTY: '', MCP_BAD_URL: 'a/b?c' }, platform: 'linux',
  execPath: '/usr/bin/node', worcaRoot: '/opt/worca' };
const LAUNCH = '/opt/worca/src/core/mcp/launch.mjs';
const field = (key, o = {}) => ({ key, label: o.label ?? key, secret: !!o.secret, oauth: false, required: !!o.required,
  ...(o.default !== undefined ? { default: o.default } : {}) });
const entry = (def, o = {}) => ({ id: 'manual:srv', source: o.source ?? 'manual', name: 'srv', dir: o.dir ?? null,
  code: o.code ?? null, pluginEnabled: true, base: 'srv', provisional: false, def: { description: 'd', fields: [], ...def } });
const sec = (value, updatedAt = '2026-09-01T00:00:00Z') => ({ value, updatedAt });
function mat(def, { values = {}, secrets = {}, copy = 'srv_billing', name = copy, ctx = {}, ...o } = {}) {
  return materializeCopy({ entry: entry(def, o), values, secrets, copy, name }, { ...CTX, ...ctx });
}
const ref = (key) => `\${${secretEnvName('srv_billing', key)}}`;

const STDIO = {
  type: 'stdio', command: 'npx',
  args: ['-y', '@acme/server', { field: 'db' }, { field: 'opt', prefix: '--opt=' }],
  env: { TOKEN: { field: 'tok' }, MODE: 'ro', OPTIONAL: { field: 'opt' } },
  fields: [field('db', { required: true }), field('tok', { secret: true, required: true }), field('opt')],
};

test('stdio: the launcher entry, secret refs only in env (as MCPCHILD_*), values in env, optional fields left out', () => {
  const r = mat(STDIO, { values: { db: 'postgres://ro@db/billing' }, secrets: { tok: sec('s3cret-token-1') } });
  assert.deepEqual(r.server, {
    type: 'stdio', command: '/usr/bin/node',
    args: [LAUNCH, '--copy', 'srv_billing', '--env', 'TOKEN,MODE', '--', 'npx', '-y', '@acme/server', 'postgres://ro@db/billing'],
    env: { MCPCHILD_TOKEN: ref('tok'), MCPCHILD_MODE: 'ro' },
  });
  assert.deepEqual(r.env, { [secretEnvName('srv_billing', 'tok')]: 's3cret-token-1' });
  assert.deepEqual(r.secretValues, ['s3cret-token-1']);
  const withOpt = mat(STDIO, { values: { db: 'x', opt: 'fast' }, secrets: { tok: sec('s3cret-token-1') }, name: 'srv_billing_w' });
  assert.deepEqual(withOpt.server.args, [LAUNCH, '--copy', 'srv_billing_w', '--env', 'TOKEN,MODE,OPTIONAL', '--', 'npx', '-y', '@acme/server', 'x', '--opt=fast']);
  assert.equal(withOpt.server.env.MCPCHILD_OPTIONAL, 'fast');
  assert.equal(withOpt.env[secretEnvName('srv_billing', 'tok')], 's3cret-token-1', 'env names use the copy name before a rename');
  const bare = mat({ type: 'stdio', command: 'npx', args: ['-y', '@playwright/mcp'] }, { copy: 'playwright' });
  assert.deepEqual(bare.server, { type: 'stdio', command: '/usr/bin/node', args: [LAUNCH, '--copy', 'playwright', '--', 'npx', '-y', '@playwright/mcp'] });
  assert.deepEqual(bare.env, {});
});

test('$env secrets: read from worca\'s env; a name outside MCP_* is env-denied; unset or empty is missing', () => {
  const def = { type: 'stdio', command: 'srv', env: { T: { field: 'tok' } }, fields: [field('tok', { secret: true, required: true })] };
  const ok = mat(def, { secrets: { tok: sec({ $env: 'MCP_ORG_TOKEN' }) } });
  assert.deepEqual(ok.env, { [secretEnvName('srv_billing', 'tok')]: 'org-token-from-env' });
  assert.deepEqual(mat(def, { secrets: { tok: sec({ $env: 'GH_TOKEN' }) } }), { reason: 'env-denied:GH_TOKEN' });
  assert.deepEqual(mat(def, { secrets: { tok: sec({ $env: 'MCP_UNSET' }) } }), { reason: 'missing:tok' });
  assert.deepEqual(mat(def, { secrets: { tok: sec({ $env: 'MCP_EMPTY' }) } }), { reason: 'missing:tok' });
});

