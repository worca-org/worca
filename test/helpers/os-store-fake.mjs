import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { writeJsonAtomic } from '../../src/core/json-atomic.mjs';
import { STORE_TIMEOUT_MS } from '../../src/core/secrets/os-store.mjs';
import { loadBudget } from './load-budget.mjs';

export const FAKE_STATES = ['available', 'unavailable', 'locked', 'item-missing', 'different-key', 'never-answers'];

export const FAIL_PROBE_MODES = ['set-locked', 'set-denied', 'timeout', 'wrong-value', 'missing', 'delete-failed'];

// Why: Only for a store that hangs: one that answers takes longer on a busy machine, and the run would fail.
export const HUNG_STORE = Object.freeze({ WORCA_TEST_STORE_TIMEOUT_MS: '300' });

export const hungBudget = (ms) => Math.min(loadBudget(ms), STORE_TIMEOUT_MS - 1000);

const OTHER_KEY = Buffer.alloc(32, 0x5a);
const READ_BACK_KEY = Buffer.alloc(32, 0x6b);
const never = () => new Promise(() => {});
const storeError = (code) => Object.assign(new Error(`fake OS store: ${code}`), { code });
const copy = (k) => (k ? Buffer.from(k) : null);

function fakeCore(backing) {
  return {
    kind: 'fake',
    async getKey() {
      backing.log('getKey');
      const { state, key, delayMs, keyReadBack } = backing.load();
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      if (state === 'unavailable' || state === 'locked') throw storeError(state);
      if (state === 'never-answers') return never();
      if (state === 'different-key') return copy(OTHER_KEY);
      if (keyReadBack && backing.getKeyCalls() >= (keyReadBack.differsFromCall ?? 2)) return copy(READ_BACK_KEY);
      return copy(key);
    },
    async probe() {
      backing.log('probe');
      const { state, failProbe } = backing.load();
      if (state === 'unavailable' || state === 'locked') throw storeError(state);
      if (state === 'never-answers' || failProbe === 'timeout') return never();
      if (failProbe === 'set-locked') throw storeError('locked');
      if (failProbe === 'set-denied') throw storeError('unavailable');
      const bytes = randomBytes(32);
      backing.saveProbe(bytes);
      let failure = null;
      const back = failProbe === 'missing' ? null : failProbe === 'wrong-value' ? Buffer.from(bytes.map((x) => x ^ 1)) : backing.load().probe;
      if (!back) failure = storeError('probe-missing');
      else if (!back.equals(bytes)) failure = storeError('probe-mismatch');
      if (failProbe === 'delete-failed') throw failure ?? storeError('probe-delete');
      backing.saveProbe(null);
      if (failure) throw failure;
      return undefined;
    },
    async deleteKey() {
      backing.log('deleteKey');
      const { state, key } = backing.load();
      if (state === 'unavailable' || state === 'locked') throw storeError(state);
      if (state === 'never-answers') return never();
      if (!key) return false;
      backing.dropKey();
      return true;
    },
    async setKey(key) {
      backing.log('setKey');
      const { state, key: held, failSetKey } = backing.load();
      if (failSetKey === 'locked') throw storeError('locked');
      if (failSetKey === 'never-answers') return never();
      if (failSetKey === 'drop') return undefined;
      if (failSetKey === 'late') return backing.late(() => { if (backing.load().key) throw storeError('exists'); backing.saveKey(copy(key)); });
      if (state === 'unavailable' || state === 'locked') throw storeError(state);
      if (state === 'never-answers') return never();
      if (held) throw storeError('exists');
      backing.saveKey(copy(key));
      return undefined;
    },
  };
}

function checkState(state) {
  if (!FAKE_STATES.includes(state)) throw new Error(`fake OS store: unknown state ${state}`);
  return state;
}

export const DEFAULT_ITEM = Object.freeze({ service: 'worca-cc', account: 'default' });
const accountOf = (item) => (typeof item === 'string' ? item : (item ?? DEFAULT_ITEM).account);

export function createFakeOsStore({ item = DEFAULT_ITEM, probeItem, state = 'available', key = null, failSetKey = null, failProbe = null,
  keyReadBack = null } = {}) {
  const account = accountOf(item);
  const probeAccount = probeItem ? accountOf(probeItem) : `${account}-probe`;
  const mem = { state: checkState(state), items: new Map(), failSetKey, failProbe, keyReadBack };
  if (key && state !== 'item-missing') mem.items.set(account, copy(key));
  const calls = [];
  const pending = [];
  const store = fakeCore({
    load: () => ({ state: mem.state, key: mem.items.get(account) ?? null, failSetKey: mem.failSetKey, failProbe: mem.failProbe,
      keyReadBack: mem.keyReadBack, probe: mem.items.get(probeAccount) ?? null }),
    saveKey: (k) => { mem.items.set(account, k); },
    dropKey: () => { mem.items.delete(account); },
    saveProbe: (b) => { if (b) mem.items.set(probeAccount, copy(b)); else mem.items.delete(probeAccount); },
    log: (op) => calls.push({ op, pid: process.pid }),
    getKeyCalls: () => calls.filter((c) => c.op === 'getKey').length,
    late: (land) => { mem.failSetKey = null; return new Promise((resolve, reject) => pending.push(() => { try { resolve(land()); } catch (e) { reject(e); } })); },
  });
  return Object.assign(store, {
    calls,
    async landLate() { for (const f of pending.splice(0)) f(); await Promise.resolve(); },
    setState(s) { mem.state = checkState(s); if (s === 'item-missing') mem.items.delete(account); },
    peekKey: (other = account) => copy(mem.items.get(accountOf(other)) ?? null),
  });
}

const readState = (statePath) => {
  try {
    const raw = JSON.parse(readFileSync(statePath, 'utf8'));
    const items = {};
    for (const [a, k] of Object.entries(raw.items ?? {})) items[a] = Buffer.from(k, 'base64');
    return { state: raw.state, items, failSetKey: raw.failSetKey ?? null, delayMs: raw.delayMs ?? 0, failProbe: raw.failProbe ?? null,
      keyReadBack: raw.keyReadBack ?? null, ...(typeof raw.label === 'string' ? { label: raw.label } : {}) };
  } catch (err) {
    if (err.code === 'ENOENT') return { state: 'available', items: {}, failSetKey: null, delayMs: 0, failProbe: null, keyReadBack: null };
    throw err;
  }
};

const saveState = (statePath, { state, items, failSetKey, delayMs = 0, failProbe = null, keyReadBack = null, label }) => writeJsonAtomic(statePath, {
  state: checkState(state),
  items: Object.fromEntries(Object.entries(items).map(([a, k]) => [a, Buffer.from(k).toString('base64')])),
  failSetKey,
  ...(delayMs ? { delayMs } : {}),
  ...(failProbe ? { failProbe: checkFailProbe(failProbe) } : {}),
  ...(keyReadBack ? { keyReadBack } : {}),
  ...(label ? { label } : {}),
}, { mode: 0o600 });

function checkFailProbe(mode) {
  if (!FAIL_PROBE_MODES.includes(mode)) throw new Error(`fake OS store: unknown failProbe ${mode}`);
  return mode;
}

export function writeFakeState(statePath, { state = 'available', key = null, item = DEFAULT_ITEM, items = {}, failSetKey = null, delayMs = 0,
  failProbe = null, keyReadBack = null } = {}) {
  const all = { ...items };
  if (key) all[accountOf(item)] = key;
  saveState(statePath, { state, items: state === 'item-missing' ? {} : all, failSetKey, delayMs, failProbe, keyReadBack });
}

export function peekKey(statePath, item = DEFAULT_ITEM) {
  return readState(statePath).items[accountOf(item)] ?? null;
}

export function fakeAccounts(statePath) {
  return Object.keys(readState(statePath).items).sort();
}

export function dropItem(statePath, item) {
  const st = readState(statePath);
  delete st.items[accountOf(item)];
  saveState(statePath, st);
}

export function fileFakeOsStore(statePath, { item = DEFAULT_ITEM, probeItem } = {}) {
  const account = accountOf(item);
  const probeAccount = probeItem ? accountOf(probeItem) : `${account}-probe`;
  mkdirSync(dirname(statePath), { recursive: true });
  const label = readState(statePath).label;
  const core = fakeCore({
    load: () => {
      const st = readState(statePath);
      return { state: st.state, key: st.items[account] ?? null, failSetKey: st.failSetKey, delayMs: st.delayMs, failProbe: st.failProbe,
        keyReadBack: st.keyReadBack, probe: st.items[probeAccount] ?? null };
    },
    saveKey: (k) => { const st = readState(statePath); st.items[account] = k; saveState(statePath, st); },
    dropKey: () => { const st = readState(statePath); delete st.items[account]; saveState(statePath, st); },
    saveProbe: (b) => {
      const st = readState(statePath);
      if (b) st.items[probeAccount] = copy(b); else delete st.items[probeAccount];
      saveState(statePath, st);
    },
    log: (op) => appendFileSync(`${statePath}.calls`, JSON.stringify({ op, pid: process.pid }) + '\n', { mode: 0o600 }),
    getKeyCalls: () => readFakeCalls(statePath).filter((c) => c.op === 'getKey').length,
    late: never,
  });
  if (label) core.label = label;
  return core;
}
export function readFakeCalls(statePath) {
  let raw;
  try { raw = readFileSync(`${statePath}.calls`, 'utf8'); } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return raw.split('\n').filter(Boolean).map((l) => JSON.parse(l));
}
