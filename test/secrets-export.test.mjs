import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fileFakeOsStore, peekKey, readFakeCalls, writeFakeState } from './helpers/os-store-fake.mjs';
import { diffTrees, snapshotTree } from './helpers/flag-off.mjs';
import { readSecrets, secretFiles, secretSlots, seedLiterals } from './helpers/secret-literals.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const ROOT = tmpDir('worca-export-');
const KEYS = ['HOME', 'USERPROFILE', 'WORCA_HOME', 'WORCA_TEST_ALLOW_HOME_FALLBACK', 'WORCA_FLAGS', 'WORCA_TEST_OS_STORE'];
const prev = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
delete process.env.WORCA_FLAGS;
after(() => {
  for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(ROOT, { recursive: true, force: true, maxRetries: 5 });
});

const { exportSecrets } = await import('../src/core/secrets/export.mjs');
const { migrateSecretsIfEnabled, startSecretVault } = await import('../src/core/secrets/flag.mjs');
const { secretVaultSettingOn } = await import('../src/core/settings.mjs');
const { osItemName } = await import('../src/core/secrets/os-store.mjs');
const { createVault } = await import('../src/core/secrets/vault.mjs');
const { newVaultRef } = await import('../src/core/secrets/refs.mjs');
const { MIGRATE_LOCK_FILE } = await import('../src/core/secrets/files.mjs');

const POSIX = process.platform !== 'win32';
const yes = async () => true;
let n = 0;

async function fresh({ migrate = true, seed = true } = {}) {
  const dir = mkdtempSync(join(ROOT, `c${++n}-`));
  const tree = join(dir, 'tree');
  const home = join(tree, 'home');
  const worca = join(home, '.worca-cc');
  mkdirSync(worca, { recursive: true });
  const state = join(dir, 'fake', 'state.json');
  writeFakeState(state, { state: 'available' });
  Object.assign(process.env, { HOME: home, USERPROFILE: home, WORCA_HOME: home, WORCA_TEST_OS_STORE: state });
  delete process.env.WORCA_FLAGS;
  if (seed) seedLiterals({ home, worca });
  if (migrate) assert.equal((await migrateSecretsIfEnabled({ deployment: 'local', log: () => {} })).state, 'done');
  const item = osItemName(worca);
  const vault = createVault({ home: worca, store: fileFakeOsStore(state, { item }) });
  return { dir, tree, home, worca, state, item, vault, snap: () => snapshotTree(tree) };
}

const vaultFile = (c) => join(c.worca, 'worca-vault.enc');
const ops = (c, op) => readFakeCalls(c.state).filter((x) => x.op === op).length;

async function assertPlain(c) {
  const got = await readSecrets({ ...c, vault: c.vault });
  for (const s of secretSlots()) {
    assert.equal(got[s.id].ref, false, `${s.id} is a literal value`);
    assert.equal(got[s.id].raw, s.value, `${s.id} equals its literal byte for byte`);
  }
}

test('full restore: 9 literals back at 0600, no vault, no item, the setting off; a start after it moves nothing', async () => {
  const c = await fresh();
  assert.ok(existsSync(vaultFile(c)));
  const r = await exportSecrets({ confirm: yes });
  assert.equal(r.outcome, 'exported');
  assert.deepEqual(r.restored, { settings: 4, mcp: 2, plugin: 2, proxy: 1 });
  assert.equal(r.keyRemoved, true);
  assert.equal(r.setting, 'off');
  await assertPlain(c);
  assert.equal(existsSync(vaultFile(c)), false);
  assert.equal(peekKey(c.state, c.item), null, 'the fake item is gone');
  assert.equal(secretVaultSettingOn(), false);
  assert.deepEqual(JSON.parse(readFileSync(secretFiles(c.home, c.worca).settings, 'utf8')).secretVault, { enabled: false });
  assert.deepEqual(await startSecretVault({ deployment: 'local', home: c.worca, log: () => {} }), { state: 'off' });
  await assertPlain(c);
  if (POSIX) for (const f of Object.values(secretFiles(c.home, c.worca))) assert.equal(statSync(f).mode & 0o777, 0o600, f);
  for (const s of secretSlots()) assert.ok(!JSON.stringify(r).includes(s.value));
});

test('no-change refusals: cancel, unreadable, server-running, unresolved, a held migrate lock and an MCP file of a newer Worca', async () => {
  const cases = {
    cancelled: async () => ({ confirm: async () => false }),
    unreadable: async (c) => {
      const env = JSON.parse(readFileSync(vaultFile(c), 'utf8'));
      writeFileSync(vaultFile(c), JSON.stringify({ ...env, tag: Buffer.alloc(16, 9).toString('base64') }), { mode: 0o600 });
      return {};
    },
    'server-running': async (c) => {
      writeFileSync(join(c.worca, 'ui.json'), JSON.stringify({ pid: process.pid, port: 4999, host: '127.0.0.1' }));
      return {};
    },
    unresolved: async (c) => {
      const f = secretFiles(c.home, c.worca).settings;
      const raw = JSON.parse(readFileSync(f, 'utf8'));
      raw.providers.anthropic.apiKey = newVaultRef();
      writeFileSync(f, JSON.stringify(raw), { mode: 0o600 });
      return {};
    },
    'a reference pasted into another setting': async (c) => {
      const f = secretFiles(c.home, c.worca).settings;
      const raw = JSON.parse(readFileSync(f, 'utf8'));
      raw.providers.anthropic.apiKey = raw.providers.openai.apiKey;
      writeFileSync(f, JSON.stringify(raw), { mode: 0o600 });
      return {};
    },
    'lock-busy': async (c) => {
      writeFileSync(join(c.worca, MIGRATE_LOCK_FILE), JSON.stringify({ pid: process.ppid, token: 'foreign', at: new Date().toISOString() }));
      return { lockWaitMs: 100 };
    },
  };
  cases['mcp of a newer Worca'] = async (c) => {
    const f = secretFiles(c.home, c.worca).mcp;
    writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, 'utf8')), schema: 2 }), { mode: 0o600 });
    return {};
  };
  for (const name of ['settings', 'mcp', 'plugin', 'proxy']) {
    cases[`${name} not readable`] = async (c) => {
      const f = secretFiles(c.home, c.worca)[name];
      writeFileSync(f, readFileSync(f, 'utf8').replace(/\}\s*$/, ',}'), { mode: 0o600 });
      return {};
    };
  }
  const want = { 'mcp of a newer Worca': ['refused', 'file-unreadable'], 'settings not readable': ['refused', 'file-unreadable'], 'mcp not readable': ['refused', 'file-unreadable'],
    'plugin not readable': ['refused', 'file-unreadable'], 'proxy not readable': ['refused', 'file-unreadable'], cancelled: ['cancelled', undefined], unreadable: ['refused', 'tampered'], 'server-running': ['refused', 'server-running'],
    unresolved: ['refused', 'unresolved'], 'a reference pasted into another setting': ['refused', 'unresolved'], 'lock-busy': ['refused', 'lock-busy'] };
  for (const [name, arrange] of Object.entries(cases)) {
    const c = await fresh();
    const opts = await arrange(c);
    const before = c.snap();
    const key = peekKey(c.state, c.item);
    const r = await exportSecrets({ confirm: yes, ...opts });
    assert.deepEqual([r.outcome, r.reason], want[name], name);
    assert.deepEqual(diffTrees(before, c.snap()), [], `${name}: no byte changed`);
    assert.deepEqual(peekKey(c.state, c.item), key, `${name}: the item is kept`);
    assert.equal(ops(c, 'deleteKey'), 0, name);
    if (r.reason === 'unresolved') assert.deepEqual(r.unresolved, ['Provider key: anthropic']);
    if (r.reason === 'file-unreadable') assert.ok(r.message, `${name}: the message names the file`);
  }
});

test('a crash at any point of an export (child process): a rerun ends with no vault, no item, 9 plain values and the setting off', async () => {
  for (const point of ['after-restore', 'after-vault-unlink']) {
    const c = await fresh();
    const env = { ...process.env, NODE_TEST_CONTEXT: 'child-v8', WORCA_TEST_SECRETS_CRASH: `${point}@export` };
    delete env.WORCA_FLAGS;
    const child = (e) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'test/fixtures/secrets/settings-child.mjs', 'export', '--yes'],
      { cwd: REPO, env: e, encoding: 'utf8', timeout: 60_000 });
    const crashed = child(env);
    assert.equal(crashed.signal, 'SIGKILL', crashed.stderr);
    delete env.WORCA_TEST_SECRETS_CRASH;
    const rerun = child(env);
    assert.equal(rerun.status, 0, rerun.stderr);
    const out = JSON.parse(rerun.stdout.trim().split('\n').pop());
    assert.equal(out.outcome, point === 'after-restore' ? 'exported' : 'key-removed');
    assert.equal(existsSync(vaultFile(c)), false);
    assert.equal(peekKey(c.state, c.item), null);
    await assertPlain(c);
    assert.equal(secretVaultSettingOn(), false);
  }
});

