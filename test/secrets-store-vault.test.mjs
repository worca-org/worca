import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileFakeOsStore, readFakeCalls, writeFakeState } from './helpers/os-store-fake.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const ROOT = tmpDir('worca-store-vault-');
const KEYS = ['HOME', 'USERPROFILE', 'WORCA_HOME', 'WORCA_TEST_ALLOW_HOME_FALLBACK', 'WORCA_FLAGS', 'WORCA_TEST_OS_STORE'];
const prev = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const STATE = join(ROOT, 'fake', 'state.json');
writeFakeState(STATE, { state: 'available' });
Object.assign(process.env, {
  HOME: join(ROOT, 'home'), USERPROFILE: join(ROOT, 'home'), WORCA_HOME: join(ROOT, 'worca'),
  WORCA_TEST_ALLOW_HOME_FALLBACK: '1', WORCA_TEST_OS_STORE: STATE,
});
mkdirSync(process.env.HOME, { recursive: true });
after(() => {
  for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  chmodSync(ROOT, 0o700);
  rmSync(ROOT, { recursive: true, force: true, maxRetries: 5 });
});

const { sealStoreSecrets, releaseStoreRefs } = await import('../src/core/secrets/store-vault.mjs');
const { createVault } = await import('../src/core/secrets/vault.mjs');
const { osItemName } = await import('../src/core/secrets/os-store.mjs');

let n = 0;
function fresh(state = 'available') {
  const dir = mkdtempSync(join(ROOT, `case${++n}-`));
  const home = join(dir, 'worca');
  mkdirSync(home);
  const statePath = join(dir, 'fake.json');
  writeFakeState(statePath, { state });
  const env = { ...process.env, WORCA_TEST_OS_STORE: statePath };
  const vault = () => createVault({ home, store: fileFakeOsStore(statePath, { item: osItemName(home) }) });
  return { dir, home, statePath, env, vault, calls: () => readFakeCalls(statePath).length };
}
const entries = (c) => c.vault().list();

test('a secret nobody names any more stays for its ten minutes, and a store that still names it keeps it', async () => {
  const { LOCKLESS_GRACE_MS: grace, settleDroppedRefs } = await import('../src/core/secrets/store-vault.mjs');
  const t = 1_000_000;
  const own = { store: 'settings', field: 'providers.openai.apiKey' };
  const sweeps = {
    'the next save': (c, at, named) => releaseStoreRefs(own.store, [], { home: c.home, env: c.env, sweep: true, scope: () => true, graceMs: grace, now: () => at, stillReferenced: (ref) => named.has(ref) }),
    'the next start': (c, at, named) => settleDroppedRefs(() => named, { home: c.home, env: c.env, now: () => at }),
  };
  for (const [what, sweep] of Object.entries(sweeps)) {
    const c = fresh();
    const { values: [ref] } = await sealStoreSecrets(own.store, [{ field: own.field, value: 'the only copy' }], { home: c.home, env: c.env });
    const readable = () => c.vault().transaction((tx) => tx.resolve(ref, own)).catch((e) => e.code);
    const drop = (at) => releaseStoreRefs(own.store, [{ ref, field: own.field }], { home: c.home, env: c.env, graceMs: grace, now: () => at });
    await drop(t);
    await sweep(c, t + grace - 1, new Set());
    assert.equal(await readable(), 'the only copy', `${what}, a moment too early`);
    await sweep(c, t + grace, new Set([ref]));
    await sweep(c, t + 9 * grace, new Set());
    assert.equal(await readable(), 'the only copy', `${what}, named again in the meantime`);
    await drop(t + 10 * grace);
    await sweep(c, t + 11 * grace, new Set());
    assert.equal(await readable(), 'unknown-ref', `${what}, after its time`);
  }
});

test('settleDroppedOnPrime leaves the entries of a store whose file cannot be read: it cannot say which it still names', async () => {
  const { settleDroppedOnPrime } = await import('../src/core/secrets/store-vault.mjs');
  const { pluginDataDir } = await import('../src/core/plugins-lock.mjs');
  const worca = join(process.env.HOME, '.worca-cc');
  const t = 1_000_000;
  for (const [store, field, fileOf, textOf, other] of [
    ['settings', 'providers.openai.apiKey', () => join(worca, 'settings.json'), (ref) => `{ "providers": { "openai": { "apiKey": "${ref}" }, } }`, ['proxy', 'login.ntHash']],
    ['proxy', 'login.ntHash', (c) => join(c.home, 'proxy-login.json'), (ref) => `{ "v": 1, "user": "u", "ntHash": "${ref}", }`, ['settings', 'providers.openai.apiKey']],
    ['plugin', 'p/default/k', () => join(pluginDataDir('p'), 'secrets.json'), (ref) => `{ "profiles": { "default": { "k": "${ref}", } } }`, ['proxy', 'login.ntHash']],
  ]) {
    const c = fresh();
    const seal = async (st, f) => {
      const { values: [ref] } = await sealStoreSecrets(st, [{ field: f, value: `value-of-${st}` }], { home: c.home, env: c.env });
      await releaseStoreRefs(st, [{ ref, field: f }], { home: c.home, env: c.env, graceMs: 600_000, now: () => t });
      return ref;
    };
    const ref = await seal(store, field);
    await seal(...other);
    const file = fileOf(c);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, textOf(ref));
    try {
      assert.deepEqual(await settleDroppedOnPrime({ home: c.home, env: c.env, now: () => t + 600_000 }), { removed: 1, kept: 0 }, store);
      assert.deepEqual((await entries(c)).map((e) => e.ref), [ref], store);
    } finally { rmSync(file); }
  }
});

