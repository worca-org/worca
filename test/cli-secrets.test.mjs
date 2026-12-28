import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VAULT_NAME_PREFIX } from '../src/core/secrets/files.mjs';
import { osItemName } from '../src/core/secrets/os-store.mjs';
import { createVault } from '../src/core/secrets/vault.mjs';
import { fileFakeOsStore, peekKey, readFakeCalls, writeFakeState } from './helpers/os-store-fake.mjs';
import { readSecrets, secretFiles, secretSlots, seedLiterals } from './helpers/secret-literals.mjs';
import { ptyAvailable, runInTerminal } from './helpers/terminal-cli.mjs';
import { tmpDir } from './helpers/tmp.mjs';
const PTY = { skip: !ptyAvailable() };
const asRun = (r) => ({ code: r.code, stdout: r.output, stderr: '' });

const CLI = resolve(fileURLToPath(new URL('..', import.meta.url)), 'src', 'cli', 'worca-cc.mjs');
const ROOT = tmpDir('worca-cli-secrets-');
after(() => rmSync(ROOT, { recursive: true, force: true, maxRetries: 5 }));
const CANARY = 'CANARY-cli-secret-0d4c';
const S = { store: 'settings', field: 'providers.openai.apiKey' };
let n = 0;

function sandbox() {
  const dir = mkdtempSync(join(ROOT, `s${++n}-`));
  const worca = join(dir, 'worca');
  const home = join(worca, '.worca-cc');
  mkdirSync(home, { recursive: true });
  const state = join(dir, 'fake', 'state.json');
  writeFakeState(state, { state: 'available' });
  const item = osItemName(home);
  const env = {
    ...process.env, HOME: worca, USERPROFILE: worca, WORCA_HOME: worca,
    NODE_TEST_CONTEXT: 'child-v8', WORCA_TEST_ALLOW_HOME_FALLBACK: '1', WORCA_TEST_OS_STORE: state,
  };
  delete env.WORCA_FLAGS;
  delete env.WORCA_HOST_PID;
  return { dir, home, state, item, env };
}

function run(sb, args, extraEnv = {}) {
  return new Promise((res) => {
    const t0 = Date.now();
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], { env: { ...sb.env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (b) => (stdout += b));
    child.stderr.on('data', (b) => (stderr += b));
    child.on('exit', (code) => res({ code, stdout, stderr, ms: Date.now() - t0 }));
  });
}

async function withVault(sb) {
  await createVault({ home: sb.home, store: fileFakeOsStore(sb.state, { item: sb.item }) }).put({ ...S, value: CANARY });
}

const vaultEntries = (home) => Object.fromEntries(readdirSync(home).filter((f) => f.startsWith(VAULT_NAME_PREFIX)).map((f) => [f, readFileSync(join(home, f), 'hex')]));

async function literalSandbox() {
  const sb = sandbox();
  await withVault(sb);
  seedLiterals({ home: sb.env.HOME, worca: sb.home });
  const files = secretFiles(sb.env.HOME, sb.home);
  const bytes = () => ({ ...Object.fromEntries(Object.entries(files).map(([k, f]) => [k, readFileSync(f, 'hex')])), ...vaultEntries(sb.home) });
  const ops = (op) => readFakeCalls(sb.state).filter((c) => c.op === op).length;
  return { ...sb, bytes, ops, vault: createVault({ home: sb.home, store: fileFakeOsStore(sb.state, { item: sb.item }) }) };
}

const SEED = 'cnry7d3f';
const NOTICE = (sb) => join(sb.home, 'secrets-notice.json');
async function migratedSandbox() {
  const sb = await literalSandbox();
  const r = await run(sb, ['models', 'list']);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(existsSync(NOTICE(sb)), 'the migration recorded the notice');
  return { ...sb, first: r };
}
const noSeed = (r) => { for (const t of [r.stdout, r.stderr]) assert.ok(!t.includes(SEED) && !t.includes('worca:vault:v1:')); };

test('export in a terminal, with the word typed: 9 plain literals at 0600, no vault, no item, the notice gone and the vault off; exit 0', PTY, async () => {
  const sb = await migratedSandbox();
  const r = asRun(await runInTerminal(['secrets', 'export'], { env: sb.env }));
  assert.equal(r.code, 0, r.stdout);
  const got = await readSecrets({ home: sb.env.HOME, worca: sb.home, vault: sb.vault });
  for (const x of secretSlots()) assert.equal(got[x.id].raw, x.value, x.id);
  if (process.platform !== 'win32') for (const f of Object.values(secretFiles(sb.env.HOME, sb.home))) assert.equal(statSync(f).mode & 0o777, 0o600, f);
  assert.deepEqual(vaultEntries(sb.home), {});
  assert.equal(peekKey(sb.state, sb.item), null);
  assert.equal(existsSync(NOTICE(sb)), false);
  assert.deepEqual(JSON.parse(readFileSync(secretFiles(sb.env.HOME, sb.home).settings, 'utf8')).secretVault, { enabled: false });
  noSeed(r);
  const next = await run(sb, ['models', 'list']);
  assert.equal(next.code, 0, next.stderr);
  const after = await readSecrets({ home: sb.env.HOME, worca: sb.home, vault: sb.vault });
  for (const x of secretSlots()) assert.equal(after[x.id].raw, x.value, x.id);
  const again = asRun(await runInTerminal(['secrets', 'export'], { env: sb.env }));
  assert.equal(again.code, 0, again.stdout);
});

test('under WORCA_HOST_PID, export, reset, ack and status --check exit 1 and change nothing', async () => {
  const sb = await migratedSandbox();
  const before = { ...sb.bytes(), notice: readFileSync(NOTICE(sb), 'hex') };
  for (const args of [['export'], ['reset'], ['ack'], ['status', '--check']]) {
    const r = await run(sb, ['secrets', ...args], { WORCA_HOST_PID: '1' });
    assert.equal(r.code, 1, args.join(' '));
    noSeed(r);
  }
  assert.deepEqual({ ...sb.bytes(), notice: readFileSync(NOTICE(sb), 'hex') }, before);
  assert.equal((await run(sb, ['secrets', 'status'], { WORCA_HOST_PID: '1' })).code, 0, 'plain status stays allowed');
});
