import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { readBrokerConfig } from '../src/broker/config.mjs';
import { builtinSlots, mergeSlots } from '../src/broker/slots.mjs';
import { startBroker } from '../src/broker/main.mjs';
import { runClaude } from '../src/core/claude-runner.mjs';
import { resetBrokerClient } from '../src/core/broker-client.mjs';
import { withBillTo } from '../src/core/billing.mjs';
import { classifyError } from '../src/core/recoverable-error.mjs';
import { startFakeUpstream, GOOD_KEY } from './helpers/fake-model-upstream.mjs';
import { scratchDirs } from './helpers/e2b-fixture.mjs';
import { STREAM_TIMEOUT_ENV_KEYS } from '../src/core/model-env.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const POSIX = { skip: process.platform === 'win32' ? 'the stub CLI is a POSIX script' : false };
const SECRET = 'r'.repeat(48);
let up; let single; let multi; let dir; let stub;
const saved = {};
const ADO_KEYS = ['WORCA_ADO_TOKEN', 'WORCA_ADO_READ_TOKEN', 'WORCA_ADO_WRITE_TOKEN', 'AZURE_DEVOPS_EXT_PAT', 'WORCA_ADO_GIT_TOKEN', 'WORCA_ADO_BOARDS_TOKEN',
    'WORCA_BB_TOKEN', 'WORCA_BB_READ_TOKEN', 'WORCA_BB_WRITE_TOKEN', 'WORCA_BB_EMAIL', 'WORCA_BB_GIT_TOKEN', 'WORCA_BB_GIT_USER'];
const ENV_KEYS = ['WORCA_MOCK', 'ORCH_MOCK', 'WORCA_BROKER_URL', 'WORCA_BROKER_SECRET', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'WORCA_HOST_GUARD', 'WORCA_BROKER_SYSTEM_BILL_TO', ...ADO_KEYS,
  'ANTHROPIC_BASE_URL', 'ENABLE_TOOL_SEARCH', ...STREAM_TIMEOUT_ENV_KEYS];

async function brokerFor(mode) {
  const env = { WORCA_BROKER_MODE: mode, WORCA_BROKER_SECRET: SECRET, WORCA_BROKER_HOST: '127.0.0.1', WORCA_BROKER_PORT: '0', WORCA_BROKER_UI_PORT: '0' };
  if (mode === 'single') env.WORCA_BROKER_KEY_ANTHROPIC = GOOD_KEY;
  else Object.assign(env, { WORCA_BROKER_VAULT_KEY: Buffer.alloc(32, 7).toString('base64'), WORCA_BROKER_PUBLIC_URL: 'https://keys.example.com', WORCA_IDENTITY_HEADER: 'x-email', WORCA_IDENTITY_TRUSTED_PROXIES: '127.0.0.1' });
  const { config, errors } = readBrokerConfig(env);
  assert.deepEqual(errors, []);
  return startBroker({ config: { ...config, uiPort: 0 }, slots: mergeSlots(builtinSlots(), [{ id: 'anthropic', upstream: up.url }]), log: () => {} });
}

before(async () => {
  up = await startFakeUpstream();
  single = await brokerFor('single');
  multi = await brokerFor('multi');
  dir = tmpDir('worca-broker-runner-');
  stub = join(dir, 'claude-stub.mjs');
  await writeFile(stub, `#!/usr/bin/env node
const base = process.env.ANTHROPIC_BASE_URL;
const tok = process.env.ANTHROPIC_AUTH_TOKEN || '';
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
out({ type: 'system', subtype: 'init', session_id: 's1' });
const seen = { apiKey: !!process.env.ANTHROPIC_API_KEY, oauth: !!process.env.CLAUDE_CODE_OAUTH_TOKEN, secret: !!process.env.WORCA_BROKER_SECRET, base, ado: ${JSON.stringify(ADO_KEYS)}.filter((k) => k in process.env) };
const r = await fetch(base + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tok, 'anthropic-version': '2023-06-01' }, body: JSON.stringify({ model: 'claude-sonnet-5', max_tokens: 5, messages: [{ role: 'user', content: 'hi' }] }) });
const body = await r.text();
if (!r.ok) { out({ type: 'result', is_error: true, result: 'API Error: ' + r.status + ' ' + body }); process.exit(1); }
out({ type: 'assistant', message: { content: [{ type: 'text', text: 'my token is ' + tok + ' ' + JSON.stringify(seen) }] } });
out({ type: 'result', result: 'done ' + tok + ' ' + JSON.stringify(seen), total_cost_usd: 0 });
`, 'utf8');
  await chmod(stub, 0o755);
});
after(async () => { await single?.close(); await multi?.close(); await up?.close(); await rm(dir, { recursive: true, force: true }); });

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  delete process.env.WORCA_MOCK; delete process.env.ORCH_MOCK;
  process.env.WORCA_HOST_GUARD = '0';
  process.env.WORCA_BROKER_SECRET = SECRET;
  resetBrokerClient();
});
afterEach(() => {
  for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  resetBrokerClient();
});

const useBroker = (b) => { process.env.WORCA_BROKER_URL = `http://127.0.0.1:${b.ports.private}`; resetBrokerClient(); };

test('a spawn gets its own token, and the CLI sees no other credential', POSIX, async () => {
  useBroker(single);
  process.env.ANTHROPIC_API_KEY = 'sk-ant-ambient-should-be-stripped';
  process.env.CLAUDE_CODE_OAUTH_TOKEN = 'sk-ant-oat-ambient';
  const events = [];
  up.requests.length = 0;
  for (const k of ADO_KEYS) process.env[k] = 'x';
  const r = await runClaude({ bin: stub, prompt: 'hi', model: 'claude-sonnet-5', onEvent: (e) => events.push(e) });
  const seen = JSON.parse(r.text.slice(r.text.indexOf('{')));
  assert.deepEqual({ apiKey: seen.apiKey, oauth: seen.oauth, secret: seen.secret }, { apiKey: false, oauth: false, secret: false });
  assert.deepEqual(seen.ado, [], 'no Azure DevOps or Bitbucket key reaches claude');
  assert.equal(seen.base, `${process.env.WORCA_BROKER_URL}/p/anthropic`);
  assert.equal(up.requests.at(-1).headers['x-api-key'], GOOD_KEY, 'the broker added the real key');
  assert.match(r.text, /done wbt_\[redacted\]/);
  assert.ok(!JSON.stringify(events).match(/wbt_[A-Za-z0-9_-]{20,}/), 'no live token in any event');
  await new Promise((res) => setTimeout(res, 50));
  const row = single.store.db.prepare('SELECT revoked_at, bill_to, kind FROM tokens ORDER BY created_at DESC LIMIT 1').get();
  assert.ok(row.revoked_at, 'revoked after the process exited');
  assert.equal(row.bill_to, 'local');
});

test('the person in the async context is who the broker bills (multi mode); no person is refused', POSIX, async () => {
  useBroker(multi);
  const err = await withBillTo('ada@acme.dev', () => runClaude({ bin: stub, prompt: 'hi', model: 'claude-sonnet-5' })).catch((e) => e);
  assert.ok(err instanceof Error);
  assert.equal(classifyError(err), 'auth');
  const row = multi.store.db.prepare('SELECT bill_to FROM tokens ORDER BY created_at DESC LIMIT 1').get();
  assert.equal(row.bill_to, 'ada@acme.dev');
  const none = await runClaude({ bin: stub, prompt: 'hi', model: 'claude-sonnet-5' }).catch((e) => e);
  assert.equal(classifyError(none), 'auth');
  process.env.WORCA_BROKER_SYSTEM_BILL_TO = 'ops@acme.dev';
  await runClaude({ bin: stub, prompt: 'hi', model: 'claude-sonnet-5' }).catch(() => {});
  assert.equal(multi.store.db.prepare('SELECT bill_to FROM tokens ORDER BY created_at DESC LIMIT 1').get().bill_to, 'ops@acme.dev');
});

test('a spawn with a cost cap (an Ask turn) gets the same cap as its token budget', POSIX, async () => {
  useBroker(single);
  await runClaude({ bin: stub, prompt: 'hi', model: 'claude-sonnet-5', spawnKind: 'ask', maxBudgetUsd: 2.5 });
  assert.equal(single.store.db.prepare('SELECT budget_usd FROM tokens ORDER BY created_at DESC LIMIT 1').get().budget_usd, 2.5);
  await runClaude({ bin: stub, prompt: 'hi', model: 'claude-sonnet-5', spawnKind: 'aux' });
  assert.equal(single.store.db.prepare('SELECT budget_usd FROM tokens ORDER BY created_at DESC LIMIT 1').get().budget_usd, null, 'no cap, no budget');
});

const scratch = scratchDirs(); after(scratch.cleanup);

