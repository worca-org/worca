import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sealBrokerSecret, resetBrokerClient, brokerInfo } from '../src/core/broker-client.mjs';
import { checkBrokerAtBoot } from '../src/core/broker-boot.mjs';
import { scriptBaseEnv } from '../src/core/graph/script-runner.mjs';
import { MODEL_CREDENTIAL_ENV_KEYS } from '../src/core/broker-guard.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const SECRET = 's'.repeat(40);
let server; let url; let mode = 'single'; let githubSlot = false;
const auth = [];
const KEYS = ['WORCA_BROKER_URL', 'WORCA_BROKER_SECRET', 'WORCA_BROKER_SECRET_FILE', 'HOME', 'WORCA_AGENT_USER', 'WORCA_AGENT_HOME', 'WORCA_AGENT_ISOLATION',
  ...MODEL_CREDENTIAL_ENV_KEYS];
const SAVED = {};
let home;

before(async () => {
  server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      auth.push(req.headers.authorization);
      const json = (s, o) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.headers.authorization !== `Bearer ${SECRET}`) return json(401, {});
      if (req.url === '/internal/info') return json(200, { mode, slots: [{ id: 'anthropic', auth: 'x-api-key', upstream: 'https://api.anthropic.com' }, ...(githubSlot ? [{ id: 'github', auth: 'github-user', upstream: 'https://api.github.com' }] : [])] });
      if (req.url === '/internal/tokens/revoke') return json(200, { revoked: 0 });
      if (req.url === '/internal/tokens') return json(200, { token: `wbt_${'a'.repeat(43)}`, expiresAt: null });
      if (req.url === '/internal/plugin-slots') return json(200, { slots: [] });
      json(404, {});
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${server.address().port}`;
});
after(() => server?.close());
beforeEach(() => {
  for (const k of KEYS) SAVED[k] = process.env[k];
  for (const k of MODEL_CREDENTIAL_ENV_KEYS) delete process.env[k];
  home = tmpDir('worca-seal-');
  process.env.HOME = home;
  delete process.env.WORCA_AGENT_USER; delete process.env.WORCA_AGENT_HOME; delete process.env.WORCA_AGENT_ISOLATION;
  process.env.WORCA_BROKER_URL = url;
  process.env.WORCA_BROKER_SECRET = SECRET;
  resetBrokerClient();
  auth.length = 0;
  mode = 'single';
});
afterEach(() => {
  for (const k of KEYS) { if (SAVED[k] === undefined) delete process.env[k]; else process.env[k] = SAVED[k]; }
  resetBrokerClient();
  rmSync(home, { recursive: true, force: true });
});

test('boot: multi mode refuses agents that run as worca, unless WORCA_AGENT_ISOLATION=0 accepts it', async () => {
  mode = 'multi';
  const r = await checkBrokerAtBoot({ waitMs: 0, log: () => {} });
  assert.equal(r.fatal.length, 1);

  process.env.WORCA_AGENT_ISOLATION = '0';
  resetBrokerClient();
  const accepted = await checkBrokerAtBoot({ waitMs: 0, log: () => {} });
  assert.deepEqual(accepted.fatal, []);
  const warned = accepted.warnings.length;

  delete process.env.WORCA_AGENT_ISOLATION;
  process.env.WORCA_AGENT_USER = 'worca-agent';
  process.env.WORCA_AGENT_HOME = join(home, 'agent');
  resetBrokerClient();
  const isolated = await checkBrokerAtBoot({ waitMs: 0, log: () => {} });
  assert.deepEqual(isolated.fatal, []);
  assert.equal(isolated.warnings.length, warned - 1);
});

test('WORCA_BROKER_SECRET_FILE is read once and both variables leave process.env; children see neither', async () => {
  delete process.env.WORCA_BROKER_SECRET;
  const file = join(home, 'broker-secret');
  writeFileSync(file, `${SECRET}\n`, { mode: 0o600 });
  process.env.WORCA_BROKER_SECRET_FILE = file;
  process.env.WORCA_BROKER_SECRET = 'y'.repeat(40);
  sealBrokerSecret();
  assert.equal(process.env.WORCA_BROKER_SECRET_FILE, undefined);
  assert.equal(process.env.WORCA_BROKER_SECRET, undefined);
  const child = scriptBaseEnv({ envScrub: false });
  assert.equal(child.WORCA_BROKER_SECRET_FILE, undefined, 'a script, terminal or hook never learns the path');
  assert.equal(child.WORCA_BROKER_SECRET, undefined);
  rmSync(file);
  await brokerInfo({ force: true });
  assert.deepEqual(auth, [`Bearer ${SECRET}`]);
});

