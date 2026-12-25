// test/mcp-secrets.test.mjs
// Literal secrets in the MCP servers a run hands its agents (src/core/mcp-secrets.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mcpSecretsMode, mcpSecretFindings, screenMcpSecrets, hasTokenShape } from '../src/core/mcp-secrets.mjs';
import { checkRows } from './helpers/rows.mjs';

test('mode: explicit value, else block with the broker on, else warn', () => {
  assert.equal(mcpSecretsMode({}), 'warn');
  assert.equal(mcpSecretsMode({ WORCA_BROKER_URL: 'http://broker:8080' }), 'block');
  assert.equal(mcpSecretsMode({ WORCA_BROKER_URL: 'http://broker:8080', WORCA_MCP_SECRETS: 'warn' }), 'warn');
  assert.equal(mcpSecretsMode({ WORCA_MCP_SECRETS: 'OFF' }), 'off');
  assert.equal(mcpSecretsMode({ WORCA_MCP_SECRETS: 'nonsense' }), 'warn');
});

test('findings: env, headers, URL credentials and parameters, token-shaped args; ${…} references and plain values are not findings', async () => {
  await checkRows([
    { name: 'findings: env, headers, URL credentials and parameters, token-shaped args', run: () => {
      assert.deepEqual(mcpSecretFindings({ command: 'x', env: { LINEAR_API_KEY: 'lin_abc123', DEBUG: '1' } }), ['env LINEAR_API_KEY']);
      assert.deepEqual(mcpSecretFindings({ env: { SOMETHING: 'ghp_abcdefghijklmnopqrstuvwxyz0123' } }), ['env SOMETHING']);
      assert.deepEqual(mcpSecretFindings({ type: 'http', url: 'https://mcp.example.com', headers: { Authorization: 'Bearer abc123def' } }), ['header Authorization']);
      assert.deepEqual(mcpSecretFindings({ url: 'https://u:p@mcp.example.com/sse' }), ['credentials in the URL']);
      assert.deepEqual(mcpSecretFindings({ url: 'https://mcp.example.com/?api_key=abc&x=1' }), ['URL parameter api_key']);
      // GitLab's own parameter idiom and a token shape anywhere in the URL are findings too
      assert.deepEqual(mcpSecretFindings({ url: 'https://gitlab.example.com/api/v4/projects?private_token=glpat-AAAAAAAAAAAAAAAAAAAA' }), ['URL parameter private_token']);
      assert.deepEqual(mcpSecretFindings({ url: 'https://mcp.example.com/x?x=glpat-AAAAAAAAAAAAAAAAAAAA' }), ['a token in the URL']);
      assert.deepEqual(mcpSecretFindings({ url: 'https://mcp.example.com/x/path/glpat-AAAAAAAAAAAAAAAAAAAA' }), ['a token in the URL']);
      assert.deepEqual(mcpSecretFindings({ command: 'npx', args: ['server', '--token', 'sk-abcdefghijklmnopqrstuv'] }), ['a token in args']);
    } },
    { name: 'references are not findings', run: () => {
      assert.deepEqual(mcpSecretFindings({ env: { LINEAR_API_KEY: '${LINEAR_API_KEY}', TOKEN: '${T:-}' } }), []);
      assert.deepEqual(mcpSecretFindings({ url: 'https://mcp.example.com', headers: { Authorization: 'Bearer ${MCP_TOKEN}' } }), []);
      assert.deepEqual(mcpSecretFindings({ url: 'https://mcp.example.com/?private_token=${GL_TOKEN}' }), []);
      assert.deepEqual(mcpSecretFindings({ command: 'node', args: ['server.js'], env: { NODE_ENV: 'production' } }), []);
      assert.deepEqual(mcpSecretFindings(null), []);
    } },
  ]);
});

test('hasTokenShape knows every GitLab token family', () => {
  for (const p of ['glpat', 'gldt', 'glrt', 'glptt', 'glcbt', 'glimt', 'glft', 'glsoat', 'glffct', 'gloas', 'glagent']) {
    assert.equal(hasTokenShape(`x ${p}-ABCDEFGHIJKLMNOPQRST y`), true, p);
    assert.equal(hasTokenShape(`${p}-ABCDEFGHIJKLMNO`), false, `${p} below the shape floor`);
  }
});

test('every GitLab token family is found in env, header, url and args', () => {
  for (const p of ['glpat', 'gldt', 'glrt', 'glptt', 'glcbt', 'glimt', 'glft', 'glsoat', 'glffct', 'gloas', 'glagent']) {
    const t = `${p}-ABCDEFGHIJKLMNOPQRST`;
    assert.deepEqual(mcpSecretFindings({ env: { CUSTOM: t } }), ['env CUSTOM'], p);
    assert.deepEqual(mcpSecretFindings({ headers: { 'X-Custom': t } }), ['header X-Custom'], p);
    assert.deepEqual(mcpSecretFindings({ url: `https://mcp.example.com/x?y=${t}` }), ['a token in the URL'], p);
    assert.deepEqual(mcpSecretFindings({ args: ['server', t] }), ['a token in args'], p);
  }
});

test('screen: block drops and says why without the value; warn keeps; off does nothing', () => {
  const servers = { linear: { command: 'x', env: { LINEAR_API_KEY: 'lin_supersecretvalue' } }, fs: { command: 'fs' } };
  const b = screenMcpSecrets(servers, { mode: 'block' });
  assert.deepEqual(Object.keys(b.servers), ['fs']);
  assert.deepEqual(b.dropped, ['linear']);
  assert.match(b.warnings[0], /`linear` was left out.*env LINEAR_API_KEY.*WORCA_MCP_SECRETS=warn/);
  assert.ok(!b.warnings.join(' ').includes('lin_supersecretvalue'));
  const w = screenMcpSecrets(servers, { mode: 'warn' });
  assert.deepEqual(Object.keys(w.servers), ['linear', 'fs']);
  assert.equal(w.warnings.length, 1);
  const o = screenMcpSecrets(servers, { mode: 'off' });
  assert.equal(o.servers, servers);
  assert.deepEqual(o.warnings, []);
});
