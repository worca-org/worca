import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { createFakeOsStore } from './helpers/os-store-fake.mjs';
import { VAULT_LOCK_FILE } from '../src/core/secrets/files.mjs';
import { createVault, vaultFile, VaultError } from '../src/core/secrets/vault.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after, 'worca-vault-test-');
const ROOT = tmpDir('worca-vault-');
after(() => rmSync(ROOT, { recursive: true, force: true, maxRetries: 5 }));
let n = 0;
const newHome = () => mkdtempSync(join(ROOT, `h${++n}-`));
const fixture = (opts = {}, fakeOpts = {}) => {
  const home = newHome();
  const fake = createFakeOsStore(fakeOpts);
  return { home, fake, file: vaultFile(home), lock: join(home, VAULT_LOCK_FILE), vault: createVault({ home, store: fake, ...opts }) };
};
const S = { store: 'settings', field: 'providers.openai.apiKey' };
const bytes = (f) => readFileSync(f);
const code = async (p) => { try { await p; } catch (e) { assert.ok(e instanceof VaultError, String(e)); return e; } assert.fail('expected a VaultError'); };

test('envelope: exactly format, keyId, nonce, tag, data; no value in the bytes', async () => {
  const { vault, file, fake } = fixture();
  await vault.put({ ...S, value: 'sk-visible-if-plain' });
  const raw = readFileSync(file, 'utf8');
  const env = JSON.parse(raw);
  assert.deepEqual(Object.keys(env).sort(), ['data', 'format', 'keyId', 'nonce', 'tag']);
  assert.equal(env.format, 1);
  assert.match(env.keyId, /^[0-9a-f]{16}$/);
  assert.equal(env.keyId, createHash('sha256').update(Buffer.concat([Buffer.from('worca vault key id'), Buffer.from([0]), fake.peekKey()])).digest('hex').slice(0, 16));
  assert.equal(Buffer.from(env.nonce, 'base64').length, 12);
  assert.equal(Buffer.from(env.tag, 'base64').length, 16);
  assert.ok(!raw.includes('sk-visible-if-plain') && !raw.includes('providers.openai'));
});

const flip = (b64) => { const b = Buffer.from(b64, 'base64'); b[b.length >> 1] ^= 0x01; return b.toString('base64'); };

test('tamper: each damaged vault is refused, a put after it too, and the bytes stay unchanged', async () => {
  const variants = {
    data: (raw) => { const e = JSON.parse(raw); e.data = flip(e.data); return JSON.stringify(e); },
    tag: (raw) => { const e = JSON.parse(raw); e.tag = flip(e.tag); return JSON.stringify(e); },
    nonce: (raw) => { const e = JSON.parse(raw); e.nonce = flip(e.nonce); return JSON.stringify(e); },
    'tag 12 bytes': (raw) => { const e = JSON.parse(raw); e.tag = Buffer.from(e.tag, 'base64').subarray(0, 12).toString('base64'); return JSON.stringify(e); },
    truncated: (raw) => raw.slice(0, raw.length >> 1),
    'not JSON': () => 'hello, vault',
  };
  for (const [name, edit] of Object.entries(variants)) {
    const { vault, file } = fixture();
    const ref = await vault.put({ ...S, value: 'v' });
    writeFileSync(file, edit(readFileSync(file, 'utf8')));
    const before = bytes(file);
    assert.equal((await code(vault.resolve(ref, S))).code, 'tampered', name);
    assert.equal((await code(vault.put({ ...S, value: 'w' }))).code, 'tampered', name);
    assert.ok(bytes(file).equals(before), name);
  }
});

test('an unreadable vault never mints a key: item-missing, wrong-key and tampered each make 0 setKey calls on put', async () => {
  for (const want of ['item-missing', 'wrong-key', 'tampered']) {
    const { vault, fake, file, home } = fixture();
    await vault.put({ ...S, value: 'v' });
    if (want === 'tampered') writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), tag: Buffer.alloc(16, 9).toString('base64') }));
    let store = fake;
    if (want === 'item-missing') fake.setState('item-missing');
    if (want === 'wrong-key') store = createFakeOsStore({ state: 'different-key' });
    const before = readFileSync(file);
    const again = createVault({ home, store });
    const calls = store.calls.length;
    assert.equal((await code(again.put({ ...S, value: 'w' }))).code, want);
    assert.ok(!store.calls.slice(calls).some((c) => c.op === 'setKey'), want);
    assert.ok(readFileSync(file).equals(before), want);
  }
});

