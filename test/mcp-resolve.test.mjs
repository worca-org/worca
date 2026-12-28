import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveMcpServers } from '../src/core/mcp/registry.mjs';

const EXEC = '/usr/bin/node';
const ROOT = '/opt/worca';
const LAUNCH = `${ROOT}/src/core/mcp/launch.mjs`;
const f = (key, o = {}) => ({ key, label: o.label ?? key, secret: !!o.secret, oauth: !!o.oauth, required: !!o.required,
  ...(o.default !== undefined ? { default: o.default } : {}) });
const nameOf = (id) => id.slice(id.lastIndexOf('/') + 1).replace(/^[a-z]+:/, '');
const cat = (id, def, o = {}) => ({ id, source: id.slice(0, id.indexOf(':')), name: nameOf(id), base: o.base ?? nameOf(id),
  provisional: !!o.provisional, dir: o.dir ?? null, code: o.code ?? null, pluginEnabled: o.pluginEnabled ?? true,
  def: { description: o.description ?? '', fields: [], ...def } });
const mem = (server, o = {}) => ({ server, enabled: o.enabled ?? true, values: o.values ?? {}, ...(o.pending ? { pending: true } : {}) });
const S = (value, updatedAt = '2026-09-20T00:00:00Z') => ({ value, updatedAt });
const P = (key, o = {}) => ({ kind: 'project', key, name: key, rank: 0, ...o });
const GENERAL = (...members) => ({ general: { name: 'General', members } });
function resolve(o) {
  return resolveMcpServers({
    surface: 'pipeline', targets: [], teams: {}, env: {}, platform: 'linux', execPath: EXEC, worcaRoot: ROOT,
    toolNameLimit: 128, taken: [], ...o,
    store: { catalog: [], bases: {}, sets: GENERAL(), teams: {}, projects: {}, secrets: {}, tests: {}, ...o.store },
  });
}
const names = (r) => r.copies.map((c) => c.name);

const DIR = '/home/u/.worca-cc/plugins/acme-tools/versions/3f9c21a';
const GH = { name: 'github', type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'],
  env: { GITHUB_HOST: 'github.acme.io', GITHUB_PERSONAL_ACCESS_TOKEN: { field: 'token' } },
  fields: [f('token', { secret: true, required: true })], description: 'GitHub Enterprise' };
const EXAMPLE = {
  catalog: [
    cat('manual:playwright', { type: 'stdio', command: 'npx', args: ['-y', '@playwright/mcp'] }, { description: 'Browser automation' }),
    cat('manual:postgres-ro', { type: 'stdio', command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-postgres', { field: 'database' }], env: { PGPASSWORD: { field: 'password' } },
      fields: [f('database', { label: 'Database URL', required: true }), f('password', { label: 'Password', secret: true, required: true })] },
    { description: 'Read-only replica of the app database' }),
    cat('plugin:acme-tools/jira', { type: 'stdio', command: 'node', args: ['./mcp/jira.mjs'],
      env: { JIRA_URL: { field: 'baseUrl' }, JIRA_TOKEN: { field: 'token' } },
      fields: [f('baseUrl', { label: 'Jira URL', required: true, default: 'https://acme.atlassian.net' }),
        f('token', { label: 'API token', secret: true, required: true })] },
    { dir: DIR, code: '3f9c21a', description: 'Search and read Jira issues' }),
    cat('plugin:acme-tools/sentry', { type: 'http', url: 'https://mcp.sentry.dev/mcp',
      headers: { Authorization: { field: 'token', prefix: 'Bearer ' }, 'X-Sentry-Org': { field: 'org' } },
      fields: [f('token', { label: 'Sentry token', secret: true, oauth: true, required: true }), f('org', { label: 'Organization', required: true })] },
    { dir: DIR, code: '3f9c21a', description: 'Sentry issues and events' }),
    cat('policy:acme/platform/github', { type: GH.type, command: GH.command, args: GH.args, env: GH.env, fields: GH.fields }, { description: GH.description }),
  ],
  bases: {},
  sets: {
    ...GENERAL(mem('plugin:acme-tools/jira'), mem('manual:playwright')),
    billing: { name: 'Billing', slug: 'billing', members: [
      mem('plugin:acme-tools/sentry', { values: { org: 'acme-billing' } }),
      mem('manual:postgres-ro', { values: { database: 'postgresql://readonly@db.internal/billing' } }),
      mem('plugin:acme-tools/jira')] },
    shop: { name: 'Shop', slug: 'shop', members: [
      mem('plugin:acme-tools/sentry', { values: { org: 'acme-shop' } }),
      mem('manual:postgres-ro', { values: { database: 'postgresql://readonly@db.internal/shop' } })] },
  },
  teams: { 'acme/platform': { id: 'team-acme-platform-9333', slug: 'team-platfor', name: 'Team · acme/platform',
    members: { 'policy:acme/platform/github': { enabled: true, values: {}, seeded: {}, consent: 'c0ffee' } } } },
  projects: { 'billing-1a2b3c4d': { sets: ['billing'], includeGeneral: false }, 'shop-5e6f7a8b': { sets: ['shop'], includeGeneral: true } },
  secrets: {
    general: { 'plugin:acme-tools/jira': { token: S('jira-general-token') } },
    billing: { 'plugin:acme-tools/sentry': { token: S('sntrys_billing_token') }, 'manual:postgres-ro': { password: S('pg-billing-password') } },
    shop: { 'plugin:acme-tools/sentry': { token: S('sntrys_shop_token') }, 'manual:postgres-ro': { password: S('pg-shop-password') } },
  },
  tests: {},
};
test('an MCP server starts only while a person has it turned on, and a team\'s only after they agreed to it', () => {
  const tool = { type: 'stdio', command: 'npx', args: ['tool'] };
  const from = (id, o = {}) => ({ store: { catalog: [cat(id, tool, o)], sets: GENERAL(mem(id, o)) }, targets: [P('p')] });
  const team = (state) => ({ targets: [P('p')], teams: { p: { home: 'acme/web', required: [{ name: 'tool' }] } },
    store: { catalog: [cat('policy:acme/web/tool', tool)], teams: { 'acme/web': { id: 't', slug: 'team-web', name: 'Team', members: { 'policy:acme/web/tool': { values: {}, seeded: {}, ...state } } } } } });
  for (const [what, input, started, reason] of [
    ['own, on', from('manual:tool'), 1],
    ['own, off', from('manual:tool', { enabled: false }), 0, 'off'],
    ['own, still waiting for an answer', from('manual:tool', { pending: true }), 0, 'off'],
    ['own, left out of this run', { ...from('manual:tool'), optOut: ['general|manual:tool'] }, 0, 'opted-out'],
    ['own, off in this chat', { ...from('manual:tool'), surface: 'ask', off: { sets: [], members: ['general|manual:tool'] } }, 0, 'chat-off'],
    ['of a plugin that is off', from('plugin:x/tool', { pluginEnabled: false, dir: '/x' }), 0, 'plugin-disabled'],
    ['of the team, agreed', team({ enabled: true, consent: 'c0ffee' }), 1],
    ['of the team, nobody asked', team({ enabled: true, consent: null }), 0, 'needs-consent'],
    ['of the team, agreed and turned off', team({ enabled: false, consent: 'c0ffee' }), 0, 'off'],
    ['of the team, agreed and waiting', team({ enabled: true, consent: 'c0ffee', pending: true }), 0, 'off'],
  ]) {
    const r = resolve(input);
    assert.deepEqual([Object.keys(r.servers).length, r.skipped.map((s) => s.reason)], [started, reason ? [reason] : []], what);
  }
});

const TEAM = { home: 'acme/platform', required: [GH] };
const BILLING = 'billing-1a2b3c4d';
const SHOP = 'shop-5e6f7a8b';

test('each MCP set starts its own copy of a server: the secrets are only in the environment, and a server without its secret is left out', () => {
  const r = resolve({
    surface: 'ask', copyCap: 12, mcpTimeoutMs: 15000, off: { sets: [], members: [] }, store: EXAMPLE,
    targets: [P(BILLING, { name: 'billing', route: 'pinned', rank: 0 }), P(SHOP, { name: 'shop', route: 'worktree', rank: 1 })],
    teams: { [BILLING]: TEAM, [SHOP]: TEAM },
  });
  assert.deepEqual(names(r), ['jira', 'playwright', 'postgres-ro_billing', 'postgres-ro_shop', 'sentry_billing', 'sentry_shop']);
  assert.deepEqual(r.grants, names(r).map((n) => `mcp__${n}`));
  assert.deepEqual(r.servers['postgres-ro_billing'], { type: 'stdio', command: EXEC,
    args: [LAUNCH, '--copy', 'postgres-ro_billing', '--env', 'PGPASSWORD', '--',
      'npx', '-y', '@modelcontextprotocol/server-postgres', 'postgresql://readonly@db.internal/billing'],
    env: { MCPCHILD_PGPASSWORD: '${MCPSECRET_590C7134}' } });
  assert.deepEqual(r.servers.sentry_billing, { type: 'http', url: 'https://mcp.sentry.dev/mcp',
    headers: { Authorization: 'Bearer ${MCPSECRET_2EB4507A}', 'X-Sentry-Org': 'acme-billing' } });
  assert.deepEqual(r.servers.jira, { type: 'stdio', command: EXEC,
    args: [LAUNCH, '--copy', 'jira', '--env', 'JIRA_URL,JIRA_TOKEN', '--', EXEC, `${DIR}/mcp/jira.mjs`],
    env: { MCPCHILD_JIRA_URL: 'https://acme.atlassian.net', MCPCHILD_JIRA_TOKEN: '${MCPSECRET_A41C6F76}' } });
  assert.deepEqual(r.servers.playwright.args, [LAUNCH, '--copy', 'playwright', '--', 'npx', '-y', '@playwright/mcp']);
  assert.equal(r.servers['postgres-ro_shop'].env.MCPCHILD_PGPASSWORD, '${MCPSECRET_CCEEA4F1}');
  assert.equal(r.servers.sentry_shop.headers.Authorization, 'Bearer ${MCPSECRET_250F6B8F}');
  assert.deepEqual(r.env, { MCPSECRET_250F6B8F: 'sntrys_shop_token', MCPSECRET_2EB4507A: 'sntrys_billing_token',
    MCPSECRET_590C7134: 'pg-billing-password', MCPSECRET_A41C6F76: 'jira-general-token', MCPSECRET_CCEEA4F1: 'pg-shop-password',
    MCP_TIMEOUT: '15000' });
  assert.deepEqual(r.secretValues, ['jira-general-token', 'pg-billing-password', 'pg-shop-password', 'sntrys_billing_token', 'sntrys_shop_token']);
  assert.deepEqual(r.skipped, [
    { setId: 'billing', setName: 'Billing', serverId: 'plugin:acme-tools/jira', copy: 'jira_billing', reason: 'missing:token' },
    { setId: 'team-acme-platform-9333', setName: 'Team · acme/platform', serverId: 'policy:acme/platform/github', copy: 'github_team-platfor', reason: 'missing:token' },
  ]);
  assert.deepEqual(r.disallowedTools, []);
  assert.deepEqual(r.skippedTools, []);
});
