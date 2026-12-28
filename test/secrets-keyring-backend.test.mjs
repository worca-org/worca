import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { keyringOsStore } from '../src/core/secrets/keyring-backend.mjs';

const ITEM = { service: 'worca-cc', account: 'vault-key-0123456789abcdef' };

function fakeModule({ held = null, getImpl, setImpl } = {}) {
  const log = { entries: [], gets: 0, sets: 0 };
  const state = { held };
  class AsyncEntry {
    constructor(service, account, options) { log.entries.push({ service, account, options }); }
    getSecret(signal) { log.gets++; return getImpl ? getImpl(signal) : Promise.resolve(state.held ? [...state.held] : null); }
    setSecret(secret) { log.sets++; if (setImpl) return setImpl(secret); state.held = Buffer.from(secret); return Promise.resolve(); }
    deleteCredential() { log.deletes = (log.deletes ?? 0) + 1; const had = !!state.held; state.held = null; return Promise.resolve(had); }
  }
  return { keyring: { AsyncEntry }, log, state };
}

test('setKey is create-only: an existing item rejects exists with 0 setSecret calls', async () => {
  const { keyring, log, state } = fakeModule({ held: randomBytes(32) });
  const before = Buffer.from(state.held);
  const s = keyringOsStore({ keyring, item: ITEM, kind: 'keychain' });
  await assert.rejects(s.setKey(randomBytes(32)), { code: 'exists' });
  assert.equal(log.sets, 0);
  assert.ok(state.held.equals(before));
  const empty = fakeModule();
  const key = randomBytes(32);
  await keyringOsStore({ keyring: empty.keyring, item: ITEM, kind: 'keychain' }).setKey(key);
  assert.ok(empty.state.held.equals(key));
});

