// test/plugin-storage-vault.test.mjs — leftovers whose secrets live in the vault: found, counted, deleted with their
// entries, and kept when the vault is locked (the path that irreversibly deletes secrets). Own file: it runs over the
// file-backed OS-store fake with the vault on, so it needs its own Worca home.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileFakeOsStore, writeFakeState } from './helpers/os-store-fake.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const ROOT = tmpDir('worca-plugin-storage-vault-');
const KEYS = ['HOME', 'USERPROFILE', 'WORCA_HOME', 'WORCA_TEST_ALLOW_HOME_FALLBACK', 'WORCA_FLAGS', 'WORCA_TEST_OS_STORE'];
const prev = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const dir = mkdtempSync(join(ROOT, 'case-'));
const STATE = join(dir, 'fake.json');
writeFakeState(STATE, { state: 'available' });
Object.assign(process.env, {
  HOME: join(dir, 'home'), USERPROFILE: join(dir, 'home'), WORCA_HOME: join(dir, 'worca'),
  WORCA_TEST_ALLOW_HOME_FALLBACK: '1', WORCA_TEST_OS_STORE: STATE,
});
mkdirSync(process.env.HOME, { recursive: true });
after(() => {
  for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  chmodSync(ROOT, 0o700);
  rmSync(ROOT, { recursive: true, force: true, maxRetries: 5 });
});

const { sealStoreSecrets } = await import('../src/core/secrets/store-vault.mjs');
const { createVault } = await import('../src/core/secrets/vault.mjs');
const { osItemName } = await import('../src/core/secrets/os-store.mjs');
const { scanPluginStorage, cleanPluginStorage } = await import('../src/core/plugin-storage.mjs');
const { _resetSettingsVaultForTests } = await import('../src/core/secrets/settings-vault.mjs');
const { pluginsRoot, writePluginsLock } = await import('../src/core/plugins-lock.mjs');
const { writeMarketplaces } = await import('../src/core/marketplaces.mjs');

const { worcaHome } = await import('../src/core/projects.mjs');
const home = worcaHome();   // <WORCA_HOME>/.worca-cc
mkdirSync(home, { recursive: true });
const vault = () => createVault({ home, store: fileFakeOsStore(STATE, { item: osItemName(home) }) });

const seal = (plugin) => sealStoreSecrets('plugin', [{ field: `${plugin}/token`, value: `SECRET-IN-VAULT-${plugin}`, current: undefined }], { home, env: process.env });

test('vault-only leftovers are found, counted, and deleted together with their vault entries', async () => {
  mkdirSync(pluginsRoot(), { recursive: true });
  writePluginsLock({});
  writeMarketplaces({ seededBuiltin: true, marketplaces: {} });
  mkdirSync(join(pluginsRoot(), 'ghost', 'data'), { recursive: true });
  await seal('ghost');
  assert.equal((await vault().list()).length, 1);
  const rep = await scanPluginStorage();
  assert.equal(rep.vault.state, 'ok');
  assert.deepEqual(rep.leftovers.map((l) => [l.plugin, l.secrets]), [['ghost', 1]]);
  assert.ok(!JSON.stringify(rep).includes('SECRET-IN-VAULT'));
  const done = await cleanPluginStorage({ items: [{ kind: 'leftover', id: 'ghost' }] });
  assert.deepEqual(done.deleted.map((d) => d.id), ['ghost']);
  assert.ok(!existsSync(join(pluginsRoot(), 'ghost')));
  assert.equal((await vault().list()).length, 0, 'its vault entries are released');
});

test('a locked vault deletes nothing and reports unavailable', async () => {
  mkdirSync(join(pluginsRoot(), 'ghost2', 'data'), { recursive: true });
  await seal('ghost2');
  writeFakeState(STATE, { state: 'locked' });
  _resetSettingsVaultForTests();   // forget the key the seal primed
  const rep = await scanPluginStorage();
  assert.equal(rep.vault.state, 'unavailable');
  const refused = await cleanPluginStorage({ items: [{ kind: 'leftover', id: 'ghost2' }] });
  assert.equal(refused.deleted.length, 0);
  assert.match(refused.failed[0].error, /vault is locked/);
  assert.ok(existsSync(join(pluginsRoot(), 'ghost2')), 'the folder stays');
});
