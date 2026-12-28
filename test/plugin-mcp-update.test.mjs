import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { JIRA, SENTRY } from './helpers/mcp-plugin-fixture.mjs';
import { mcpServerDelta } from '../src/core/mcp/plugin-lifecycle.mjs';
import { validateMcpDefinition } from '../src/core/mcp/definitions.mjs';

useTempHome(after);

const field = (key, over = {}) => ({ key, label: key[0].toUpperCase() + key.slice(1), ...over });
const LEGACY = { type: 'stdio', command: 'legacy-mcp', fields: [], description: '' };

test('a plugin update asks again when an MCP server\'s program, address, headers, environment or fields change, never for a wording', () => {
  const norm = (raw) => {
    const r = validateMcpDefinition(raw, { name: 's', source: 'plugin' });
    assert.deepEqual(r.errors, [], JSON.stringify(raw));
    return r.def;
  };
  const changed = (pin, cand) => mcpServerDelta({ s: norm(pin) }, { s: norm(cand) }).changedMcpServers;
  const [url, token] = JIRA.fields;
  const MAIL = { ...JIRA, env: { ...JIRA.env, JIRA_EMAIL: { field: 'email' } }, fields: [...JIRA.fields, field('email')] };
  const HTTP = { type: 'http', url: 'https://mcp.example.dev/mcp', fields: [], description: '' };
  const red = [
    [SENTRY, { ...SENTRY, type: 'sse' }], [SENTRY, { ...SENTRY, url: 'https://other.example/mcp' }],
    [SENTRY, { ...SENTRY, headers: { ...SENTRY.headers, 'X-Extra': 'x' } }],
    [JIRA, { ...JIRA, command: 'bun' }], [JIRA, { ...JIRA, args: ['./mcp/other.mjs'] }],
    [JIRA, { ...JIRA, env: { ...JIRA.env, JIRA_URL: { field: 'baseUrl', prefix: 'x' } } }],
    [JIRA, { ...JIRA, fields: [{ ...url, default: 'https://other.example' }, token] }],
    [MAIL, { ...MAIL, fields: [...JIRA.fields, field('email', { secret: true })] }],
    [JIRA, { ...JIRA, fields: [{ ...url, required: false }, token] }],
    [JIRA, { ...JIRA, fields: [...JIRA.fields, field('project')] }],
  ];
  for (const [pin, cand] of red) assert.deepEqual(changed(pin, cand), ['s'], JSON.stringify(cand));
  const quiet = [
    [JIRA, { ...JIRA, description: 'reworded', env: { JIRA_TOKEN: JIRA.env.JIRA_TOKEN, JIRA_URL: JIRA.env.JIRA_URL },
      fields: [token, { ...url, label: 'Base URL' }] }],
    [LEGACY, { ...LEGACY, args: [], env: {} }],
    [HTTP, { ...HTTP, headers: {} }],
    [SENTRY, { ...SENTRY, headers: { 'X-Sentry-Org': SENTRY.headers['X-Sentry-Org'], Authorization: SENTRY.headers.Authorization },
      fields: [{ ...SENTRY.fields[0], oauth: false }, SENTRY.fields[1]] }],
  ];
  for (const [pin, cand] of quiet) assert.deepEqual(changed(pin, cand), [], JSON.stringify(cand));
});
