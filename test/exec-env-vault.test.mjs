import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { sandboxEnv } from '../src/core/exec-env/policy.mjs';
import { remoteModelRoute } from '../src/core/exec-env/relay-route.mjs';
import { prepareModelEnv } from '../src/core/model-env.mjs';
import { isVaultRef } from '../src/core/secrets/refs.mjs';
import { fakeVault } from './helpers/vault-on.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const dir = tmpDir('worca-exec-env-vault-');
after(() => rmSync(dir, { recursive: true, force: true }));
const { vaultOn, vaultOf } = fakeVault(dir);
const KEY = 'sk-ant-acme-vaulted-0001';

test('a vaulted model key is resolved on the host and signs at the relay; the sandbox env holds neither key nor reference', async () => {
  const home = mkdtempSync(join(dir, 'home-'));
  const ref = await vaultOn(() => vaultOf(home).put({ store: 'settings', field: 'models.acme.env.ANTHROPIC_API_KEY', value: KEY }));
  assert.ok(isVaultRef(ref));
  const resolveRef = async (r) => vaultOn(() => vaultOf(home).resolve(r, { store: 'settings', field: 'models.acme.env.ANTHROPIC_API_KEY' }));
  const value = await resolveRef(ref);
  const { env: modelEnv } = prepareModelEnv({ ANTHROPIC_API_KEY: ref, ANTHROPIC_BASE_URL: 'https://gw.acme.example' }, {}, { resolveRef: () => value });
  assert.equal(modelEnv.ANTHROPIC_API_KEY, KEY);
  const spawnEnv = { ...modelEnv, TZ: 'Europe/Berlin', ACME_NOTE: ref };
  const route = remoteModelRoute({ spawnEnv, modelEnv, serverEnv: {}, label: 'E2B sandbox' });
  assert.equal(route.signed, true);
  assert.deepEqual(route.authHeaders(), { 'x-api-key': KEY }, 'the relay, on the host, signs with the key');
  const inSandbox = sandboxEnv(spawnEnv, { keep: ['ACME_NOTE'], engine: 'claude' });
  const text = JSON.stringify(inSandbox);
  assert.ok(!text.includes(KEY), 'no key value');
  assert.ok(!text.includes('worca:vault:'), 'no vault reference, even a kept one');
  assert.equal(inSandbox.TZ, 'Europe/Berlin', 'plain allowed values still pass');
});

