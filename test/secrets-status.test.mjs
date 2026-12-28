import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createFakeOsStore } from './helpers/os-store-fake.mjs';
import { createVault, vaultFile } from '../src/core/secrets/vault.mjs';
import { resetVault } from '../src/core/secrets/status.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const ROOT = tmpDir('worca-secrets-status-');
after(() => rmSync(ROOT, { recursive: true, force: true, maxRetries: 5 }));
let n = 0;
const newHome = () => mkdtempSync(join(ROOT, `h${++n}-`));
const ENV = { NODE_TEST_CONTEXT: 'child-v8', WORCA_TEST_STORE_TIMEOUT_MS: '200' };
const S = { store: 'settings', field: 'providers.openai.apiKey' };
const CANARY = 'CANARY-secret-value-5e2a';
const NOW = new Date('2026-11-21T10:00:00.000Z');

async function homeWith(kind) {
  const home = newHome();
  const fake = createFakeOsStore();
  if (kind === 'empty') return { home, fake, store: fake };
  await createVault({ home, store: fake }).put({ ...S, value: CANARY });
  const file = vaultFile(home);
  let store = fake;
  if (kind === 'item-missing') fake.setState('item-missing');
  if (kind === 'wrong-key') store = createFakeOsStore({ state: 'different-key' });
  if (kind === 'tampered') writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), tag: Buffer.alloc(16, 9).toString('base64') }));
  if (kind === 'unsupported-format') writeFileSync(file, JSON.stringify({ format: 9 }));
  if (['locked', 'unavailable', 'never-answers'].includes(kind)) fake.setState(kind);
  return { home, fake, store, file };
}

test('reset refuses readable, locked, unavailable and unsupported-format, moving nothing', async () => {
  for (const [kind, reason] of [['readable', 'readable'], ['locked', 'store-locked'], ['unavailable', 'store-unavailable'], ['unsupported-format', 'unsupported-format']]) {
    const { home, store, file } = await homeWith(kind);
    const before = readFileSync(file);
    let asked = 0;
    const r = await resetVault({ home, env: ENV, store, now: NOW, confirm: async () => { asked++; return true; } });
    assert.deepEqual(r, { outcome: 'refused', reason }, kind);
    assert.equal(asked, 0);
    assert.ok(readFileSync(file).equals(before));
    assert.ok(!readdirSync(home).some((f) => f.includes('.unreadable-')), kind);
  }
});

