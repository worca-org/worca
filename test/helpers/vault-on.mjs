import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { _resetSettingsVaultForTests } from '../../src/core/secrets/settings-vault.mjs';
import { createVault } from '../../src/core/secrets/vault.mjs';
import { osItemName } from '../../src/core/secrets/os-store.mjs';
import { worcaHome } from '../../src/core/projects.mjs';
import { fileFakeOsStore, writeFakeState } from './os-store-fake.mjs';

export function fakeVault(dir) {
  const state = join(dir, 'fake-os-store', 'state.json');
  let selected = false;
  async function vaultOn(fn) {
    if (!selected) { selected = true; _resetSettingsVaultForTests(); }
    if (!existsSync(state)) writeFakeState(state, { state: 'available' });
    const keep = { WORCA_FLAGS: process.env.WORCA_FLAGS, WORCA_TEST_OS_STORE: process.env.WORCA_TEST_OS_STORE };
    delete process.env.WORCA_FLAGS;
    process.env.WORCA_TEST_OS_STORE = state;
    try { return await fn(); } finally {
      for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  }
  const vaultOf = (home = worcaHome()) => createVault({ home, store: fileFakeOsStore(state, { item: osItemName(home) }) });
  return { state, vaultOn, vaultOf };
}
