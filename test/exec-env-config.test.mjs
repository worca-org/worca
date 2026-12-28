import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import '../src/core/exec-env/index.mjs';
import { e2bPreflight, sandboxEnv, sandboxMcpConfig } from '../src/core/exec-env/e2b-config.mjs';
import { REMOTE_ENGINES } from '../src/shared/exec-env.mjs';
import { sandboxEnv as sbxEnv } from '../src/core/exec-env/policy.mjs';

const scratch = []; after(() => scratch.forEach((d) => rmSync(d, { recursive: true, force: true })));
const OK_ENV = { E2B_API_KEY: 'e2b_1234567890abcdef', E2B_API_URL: 'http://localhost:3000', CLAUDE_CODE_OAUTH_TOKEN: 'oat' };
const pre = (o = {}) => e2bPreflight({ engine: 'claude', isWorkspace: false, env: OK_ENV, platform: 'darwin',
  nodeVersion: '22.19.0', sdkInstalled: () => true, ...o });

test('E2B Cloud is an explicit choice: no E2B_API_URL refuses the run unless WORCA_E2B_CLOUD=1', () => {
  const cloud = { E2B_API_KEY: 'e2b_1234567890abcdef', CLAUDE_CODE_OAUTH_TOKEN: 'oat' };
  assert.equal(pre({ env: cloud }).errors.length, 1);
  const ok = pre({ env: { ...cloud, WORCA_E2B_CLOUD: '1' } });
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(pre({ env: { ...cloud, E2B_DOMAIN: 'e2b.example.com' } }).errors, [], 'E2B_DOMAIN names a server too');
  assert.deepEqual(pre({ mock: true, env: {} }).errors, [], 'mock mode never reaches E2B');
});

test('sandboxEnv: only the script contract WORCA_* vars, no OTEL_*, no E2B/GitHub/secret-named var, never the model credential', () => {
  const host = {
    WORCA_HEARTBEAT_TOKEN: 'hb', WORCA_HEARTBEAT_URL: 'https://hb', WORCA_CODEX_PROVIDER_KEY: 'ck', WORCA_MCP_SECRETS: 's',
    WORCA_DEBUG_SPAWN: '1', WORCA_DECK_ELEVENLABS_API_KEY: 'el', WORCA_EGRESS_PROXY_URL: 'http://127.0.0.1:9', WORCA_E2B_TEMPLATE: 't',
    OTEL_EXPORTER_OTLP_HEADERS: 'Authorization=Bearer x', OTEL_EXPORTER_OTLP_ENDPOINT: 'http://localhost:4318', OTEL_METRICS_EXPORTER: 'otlp',
    E2B_API_KEY: 'e2b_k', E2B_API_URL: 'http://localhost:3000', E2B_SANDBOX_URL: 'http://localhost:3002', E2B_ACCESS_TOKEN: 'a',
    GH_HOST: 'github.example.com', GITHUB_PERSONAL_ACCESS_TOKEN: 'p', GH_ENTERPRISE_TOKEN: 'e',
    ANTHROPIC_FOUNDRY_API_KEY: 'f', CLAUDE_CODE_OAUTH_REFRESH_TOKEN: 'r', MCP_REMOTE_SECRET: 'm', DISABLE_TOKEN: 'd',
  };
  const contract = { WORCA_ENVELOPE: '/p/env.json', WORCA_VERDICT: '/p/v.json', WORCA_CWD: '/w', WORCA_PIPELINE_DIR: '/p',
    WORCA_PROJECT_DIR: '/r', WORCA_CHECKPOINT_REF: 'refs/x', WORCA_CYCLE: '1', WORCA_RUN_ID: 'abc', WORCA_PLATFORM: 'darwin',
    WORCA_MOCK: '0', WORCA_BENCH: '1', WORCA_IN_PLAN: '/p/plan.md', WORCA_OUT_LOG: '/p/log.md', WORCA_PARAM_API_KEY: 'a param' };
  const credential = { ANTHROPIC_API_KEY: 'k', ANTHROPIC_AUTH_TOKEN: 'g', CLAUDE_CODE_OAUTH_TOKEN: 'o' };
  const env = sandboxEnv({ ...host, ...contract, ...credential, MCPSECRET_0A1B2C3D: 'kept', STRIPE_KEY: 'declared' },
    { keep: ['MCPSECRET_0A1B2C3D', 'STRIPE_KEY', 'E2B_API_KEY', 'GITHUB_PERSONAL_ACCESS_TOKEN'] });
  for (const k of Object.keys(host)) assert.equal(k in env, false, k);
  assert.deepEqual(env, { ...contract, MCPSECRET_0A1B2C3D: 'kept', STRIPE_KEY: 'declared' },
    'the run`s own declared keys (keep) still pass, except an E2B or GitHub name; the model credential stays in worca');
});

test('sandboxMcpConfig drops a url server carrying any literal secret, like a GitHub token', () => {
  const { config, dropped, envRefs, exposed } = sandboxMcpConfig({ mcpServers: {
    hdr: { type: 'http', url: 'https://mcp.linear.app/mcp', headers: { Authorization: 'Bearer lin_api_abcdefghijklmnop' } },
    apikey: { type: 'http', url: 'https://mcp.example.com/a', headers: { 'X-API-Key': 'plainvalue123' } },
    query: { type: 'sse', url: 'https://mcp.example.com/sse?token=abc123' },
    creds: { type: 'http', url: 'https://user:pw@mcp.example.com/x' },
    refs: { type: 'http', url: 'https://mcp.example.com/r', headers: { Authorization: 'Bearer ${LINEAR_TOKEN}', 'X-Team': '${TEAM_ID:-core}' } },
    plain: { type: 'http', url: 'https://mcp.example.com/p', headers: { 'X-Client': 'worca' } },
  } });
  assert.deepEqual(Object.keys(config.mcpServers).sort(), ['plain', 'refs']);
  const reasons = Object.fromEntries(dropped.map((d) => [d.name, d.reason]));
  assert.deepEqual(Object.keys(reasons).sort(), ['apikey', 'creds', 'hdr', 'query']);
  for (const r of Object.values(reasons)) assert.ok(!/lin_api|plainvalue|abc123|pw@/.test(r), `no value in "${r}"`);
  assert.deepEqual(envRefs, ['LINEAR_TOKEN', 'TEAM_ID']);
  assert.deepEqual(exposed, [{ name: 'refs', envRefs: ['LINEAR_TOKEN', 'TEAM_ID'] }], 'only kept servers that read env vars');
});

const PAT = `github_pat_${'A1b2'.repeat(10)}`;

test('sandboxEnv per engine: its own config keys only, never a credential or endpoint of any engine, no host-path keys', () => {
  const host = { ANTHROPIC_API_KEY: 'sk-ant', CLAUDE_CODE_OAUTH_TOKEN: 'oat', OPENAI_API_KEY: 'sk-oai', OPENAI_BASE_URL: 'https://api.example',
    OPENAI_ORG_ID: 'org', CODEX_API_KEY: 'sk-cx', CODEX_HOME: '/Users/x/.codex', COPILOT_GITHUB_TOKEN: PAT, COPILOT_AUTO_UPDATE: 'false',
    COPILOT_HOME: '/Users/x/.copilot', COPILOT_PROVIDER_BASE_URL: 'http://127.0.0.1:9', COPILOT_PROVIDER_API_KEY: 'byok', COPILOT_OFFLINE: 'true',
    COPILOT_API_URL: 'https://elsewhere', CURSOR_API_KEY: 'crsr', CURSOR_AUTH_TOKEN: 'tok', CURSOR_API_ENDPOINT: 'https://elsewhere',
    CURSOR_CONFIG_DIR: '/Users/x/.cursor', CURSOR_MODEL: 'gpt-5', LANG: 'C', MCP_TIMEOUT: '5', E2B_API_KEY: 'e2b', WORCA_E2B_TEMPLATE: 't',
    GH_TOKEN: 'ghp_x', PATH: '/usr/bin', COPILOT_ALLOW_ALL: 'true', COPILOT_ASSISTED_APPROVAL: '1', CODEX_SANDBOX: 'off', CURSOR_FORCE: '1' };
  assert.deepEqual(Object.keys(sbxEnv(host, { engine: 'codex' })).sort(), ['LANG', 'OPENAI_ORG_ID']);
  assert.deepEqual(Object.keys(sbxEnv(host, { engine: 'copilot' })).sort(), ['COPILOT_AUTO_UPDATE', 'LANG']);
  assert.deepEqual(Object.keys(sbxEnv(host, { engine: 'cursor' })).sort(), ['CURSOR_MODEL', 'LANG']);
  assert.deepEqual(Object.keys(sbxEnv(host, { engine: 'claude' })).sort(), ['LANG', 'MCP_TIMEOUT']);
  assert.deepEqual(sbxEnv(host), sbxEnv(host, { engine: 'claude' }), 'the default is claude');
  for (const engine of REMOTE_ENGINES) {
    const out = sbxEnv(host, { engine });
    for (const k of ['COPILOT_ALLOW_ALL', 'COPILOT_ASSISTED_APPROVAL', 'CODEX_SANDBOX', 'CURSOR_FORCE']) assert.equal(out[k], undefined, `${engine}: ${k}`);
  }
  const all = ['CODEX_API_KEY', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'COPILOT_GITHUB_TOKEN', 'COPILOT_PROVIDER_BASE_URL', 'COPILOT_PROVIDER_API_KEY',
    'COPILOT_OFFLINE', 'COPILOT_API_URL', 'CURSOR_API_KEY', 'CURSOR_AUTH_TOKEN', 'CURSOR_API_ENDPOINT', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'];
  for (const engine of REMOTE_ENGINES) {
    assert.deepEqual(Object.keys(sbxEnv(host, { engine, keep: all })).filter((k) => all.includes(k)), [], `${engine}: relay-owned keys never pass, even kept`);
  }
  assert.equal('CODEX_HOME' in sbxEnv(host, { engine: 'codex', keep: ['CODEX_HOME'] }), false, 'a host path never passes, even kept');
  assert.equal('CURSOR_CONFIG_DIR' in sbxEnv(host, { engine: 'cursor', keep: ['CURSOR_CONFIG_DIR'] }), false);
  assert.throws(() => sbxEnv(host, { engine: 'gemini' }), /cannot run in a remote sandbox/);
});

