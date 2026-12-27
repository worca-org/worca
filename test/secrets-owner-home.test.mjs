import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { writeFakeState } from './helpers/os-store-fake.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const ROOT = tmpDir('worca-owner-home-');
const KEYS = ['HOME', 'USERPROFILE', 'WORCA_HOME', 'WORCA_TEST_ALLOW_HOME_FALLBACK', 'WORCA_FLAGS', 'WORCA_TEST_OS_STORE'];
const prev = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
delete process.env.WORCA_FLAGS;
after(() => {
  for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(ROOT, { recursive: true, force: true, maxRetries: 5 });
});

const { sealSecrets, setWorcaRoot, getWorcaRoot, writeSettingsKeys } = await import('../src/core/settings.mjs');
const { _resetSettingsVaultForTests } = await import('../src/core/secrets/settings-vault.mjs');
const { clearSettingsVaultReader } = await import('../src/core/secrets/settings-resolver.mjs');

const FIELD = 'providers.openai.apiKey';
const KEY = 'sk-acme-owner-home-0001';
let n = 0;

function fresh() {
  const dir = mkdtempSync(join(ROOT, `c${++n}-`));
  const home = join(dir, 'home');
  mkdirSync(join(home, '.worca-cc'), { recursive: true });
  const state = join(dir, 'fake', 'state.json');
  writeFakeState(state, { state: 'available' });
  Object.assign(process.env, { HOME: home, USERPROFILE: home, WORCA_HOME: home, WORCA_TEST_OS_STORE: state });
  _resetSettingsVaultForTests();
  clearSettingsVaultReader();
  return { dir, home };
}
const item = (value, extra = {}) => ({ value, current: '', field: FIELD, vaulted: true, allowRef: false, ...extra });

async function vaulted() {
  const c = fresh();
  delete process.env.WORCA_HOME;
  const { values } = await sealSecrets([item(KEY)]);
  await writeSettingsKeys({ providers: { openai: { apiKey: values[0] } } });
  return c;
}

test('a root change is refused while the current folder\'s vault holds a settings key, and leaves no folder behind', async () => {
  const c = await vaulted();
  await assert.rejects(setWorcaRoot(join(c.dir, 'moved')), { code: 'VAULT_ROOT_KEYS' });
  assert.equal(getWorcaRoot(), '');
  assert.equal(existsSync(join(c.dir, 'moved', '.worca-cc')), false);
  await setWorcaRoot('');
  await setWorcaRoot(c.home);
});

