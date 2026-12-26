import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PRIME_MS = 1000;
const LOCKED_RE = /NoStorageAccess|locked|denied|cancel/i;
// Why: Without it Linux falls back to the kernel keyring, which a reboot empties: every vaulted secret would be lost.
const ENTRY_OPTIONS = Object.freeze({ linux: Object.freeze({ store: 'secret-service' }) });

let cached;

export function loadKeyring({ requireImpl = require } = {}) {
  if (cached !== undefined) return cached;
  try { cached = requireImpl('@napi-rs/keyring'); } catch { cached = null; }
  return cached;
}
export function _resetKeyringForTests() { cached = undefined; }

const storeError = (code) => Object.assign(new Error(`OS key store: ${code}`), { code });
const mapError = (err) => storeError(LOCKED_RE.test(String(err?.message ?? err)) ? 'locked' : 'unavailable');

export function keyringOsStore({ keyring, item, kind, probeItem, now = Date.now }) {
  let entry = null;
  let pending = null;
  let primed = null;

  const entryOf = () => (entry ??= new keyring.AsyncEntry(item.service, item.account, ENTRY_OPTIONS));

  function track(op, start) {
    const promise = Promise.resolve().then(start);
    const p = { op, promise };
    pending = p;
    const clear = () => { if (pending === p) pending = null; };
    promise.then(clear, clear);
    return promise;
  }

  async function nativeGet(signal) {
    while (pending) {
      if (pending.op === 'get') return pending.promise;
      await pending.promise.catch(() => {});
    }
    return track('get', () => entryOf().getSecret(signal));
  }

  // Why: A set or delete that timed out while it waited must not run later: the vault
  // lock is gone, and the key there may be another vault's.
  async function nativeSet(bytes, signal) {
    while (pending) await pending.promise.catch(() => {});
    if (signal?.aborted) throw storeError('locked');
    return track('set', () => entryOf().setSecret(bytes, signal));
  }

  async function nativeProbe(signal) {
    const probeEntry = new keyring.AsyncEntry(probeItem.service, probeItem.account, ENTRY_OPTIONS);
    const bytes = randomBytes(32);
    try { await probeEntry.setSecret(bytes, signal); } catch (err) { throw mapError(err); }
    let failure = null;
    try {
      const raw = await probeEntry.getSecret(signal);
      if (raw == null) failure = storeError('probe-missing');
      else if (!Buffer.from(raw).equals(bytes)) failure = storeError('probe-mismatch');
    } catch (err) { failure = mapError(err); }
    let deleted = false;
    try { deleted = (await probeEntry.deleteCredential(signal)) !== false; } catch { deleted = false; }
    if (failure) throw failure;
    if (!deleted) throw storeError('probe-delete');
  }

  function dropPrimed() {
    if (primed?.key) primed.key.fill(0);
    primed = null;
  }

  async function readKey(signal) {
    let raw;
    try { raw = await nativeGet(signal); } catch (err) { throw mapError(err); }
    return raw == null ? null : Buffer.from(raw);
  }

  return {
    kind,
    prime(key) {
      dropPrimed();
      primed = { key, at: now() };
    },
    async getKey({ signal } = {}) {
      if (primed) {
        const p = primed;
        primed = null;
        if (now() - p.at <= PRIME_MS) return p.key;
        if (p.key) p.key.fill(0);
      }
      return readKey(signal);
    },
    async probe({ signal } = {}) {
      dropPrimed();
      if (!probeItem) throw storeError('unavailable');
      while (pending) await pending.promise.catch(() => {});
      if (signal?.aborted) throw storeError('locked');
      return track('probe', () => nativeProbe(signal));
    },
    // Why: A delete that timed out must not run later: it could remove the key of a new vault.
    async deleteKey({ signal } = {}) {
      dropPrimed();
      while (pending) await pending.promise.catch(() => {});
      if (signal?.aborted) throw storeError('locked');
      try {
        return (await track('delete', () => entryOf().deleteCredential(signal))) !== false;
      } catch (err) { throw mapError(err); }
    },
    async setKey(key, { signal } = {}) {
      dropPrimed();
      if ((await readKey(signal)) !== null) throw storeError('exists');
      if (signal?.aborted) throw storeError('locked');
      try { await nativeSet(key, signal); } catch (err) { throw err?.code === 'locked' ? err : mapError(err); }
    },
  };
}
