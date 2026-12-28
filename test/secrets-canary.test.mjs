import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { osItemName } from '../src/core/secrets/os-store.mjs';
import { peekKey, readFakeCalls, writeFakeState } from './helpers/os-store-fake.mjs';
import { ptyAvailable, runInTerminal } from './helpers/terminal-cli.mjs';
import { CANARY, secretSlots, seedLiterals } from './helpers/secret-literals.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const CLI = fileURLToPath(new URL('../src/cli/worca-cc.mjs', import.meta.url));
const ROOT = tmpDir('worca-canary-');
const KEYS = ['HOME', 'USERPROFILE', 'WORCA_HOME', 'WORCA_TEST_ALLOW_HOME_FALLBACK', 'WORCA_FLAGS', 'WORCA_TEST_OS_STORE'];
const prev = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
after(() => {
  for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(ROOT, { recursive: true, force: true, maxRetries: 5 });
});
const TAG = CANARY;
const REF = 'worca:vault:v1:';

function assertClean(texts, secrets = []) {
  const all = texts.join('\n');
  for (const s of secretSlots(TAG)) assert.ok(!all.includes(s.value), `leaked ${s.id}`);
  for (const needle of [CANARY, REF, ...secrets]) assert.ok(!all.includes(needle), `leaked ${needle.slice(0, 12)}…`);
}
const keyForms = (key) => (key ? [Buffer.from(key).toString('base64'), Buffer.from(key).toString('hex')] : []);

function run(env, args) {
  return new Promise((res) => {
    const c = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    c.stdout.on('data', (b) => (stdout += b));
    c.stderr.on('data', (b) => (stderr += b));
    c.on('exit', (code) => res({ code, stdout, stderr }));
  });
}

test('the spawned CLI: migrate, status, status --check, doctor, a refused export, ack and export print no canary and no key', { skip: !ptyAvailable() }, async () => {
  const dir = mkdtempSync(join(ROOT, 'cli-'));
  const worca = join(dir, 'worca');
  const home = join(worca, '.worca-cc');
  mkdirSync(home, { recursive: true });
  const state = join(dir, 'fake', 'state.json');
  writeFakeState(state, { state: 'available' });
  seedLiterals({ home: worca, worca: home, tag: TAG });
  const env = { ...process.env, HOME: worca, USERPROFILE: worca, WORCA_HOME: worca, NODE_TEST_CONTEXT: 'child-v8',
    WORCA_TEST_ALLOW_HOME_FALLBACK: '1', WORCA_TEST_OS_STORE: state };
  delete env.WORCA_FLAGS;
  delete env.WORCA_HOST_PID;
  const outs = [];
  const step = async (args, code = 0) => {
    const r = await run(env, args);
    assert.equal(r.code, code, `${args.join(' ')}: ${r.stderr}`);
    outs.push(r.stdout, r.stderr);
  };
  await step(['models', 'list']);
  assert.equal(existsSync(join(home, 'worca-vault.enc')), true, 'the migration ran');
  const item = osItemName(home);
  const key = peekKey(state, item);
  assert.ok(key);
  const notice = readFileSync(join(home, 'secrets-notice.json'), 'utf8');
  await step(['secrets', 'status']);
  await step(['secrets', 'status', '--check']);
  await step(['doctor']);
  const term = async (args, code = 0) => {
    const r = await runInTerminal(args, { env });
    assert.equal(r.code, code, `${args.join(' ')}: ${r.output}`);
    outs.push(r.output);
  };
  await step(['secrets', 'export'], 1);
  writeFakeState(state, { state: 'locked', items: { [item.account]: key } });
  await term(['secrets', 'export'], 1);
  writeFakeState(state, { state: 'available', items: { [item.account]: key } });
  await term(['secrets', 'ack']);
  await term(['secrets', 'export']);
  assert.equal(existsSync(join(home, 'worca-vault.enc')), false);
  assertClean([...outs, notice, JSON.stringify(readFakeCalls(state))], keyForms(key));
});

