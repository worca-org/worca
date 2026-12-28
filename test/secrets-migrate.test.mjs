import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { HUNG_STORE, fileFakeOsStore, hungBudget, readFakeCalls, writeFakeState } from './helpers/os-store-fake.mjs';
import { diffTrees, snapshotTree } from './helpers/flag-off.mjs';
import { CANARY, liveEntries, readSecrets, secretFiles, secretSlots, seedLiterals } from './helpers/secret-literals.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { waitFor } from './helpers/wait.mjs';

const ROOT = tmpDir('worca-migrate-');
const KEYS = ['HOME', 'USERPROFILE', 'WORCA_HOME', 'WORCA_TEST_ALLOW_HOME_FALLBACK', 'WORCA_FLAGS', 'WORCA_TEST_OS_STORE', 'WORCA_TEST_MIGRATE_WAIT_MS'];
const prev = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
delete process.env.WORCA_FLAGS;
after(() => {
  for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(ROOT, { recursive: true, force: true, maxRetries: 5 });
});

const { migrateSecretsIfEnabled, startSecretVault } = await import('../src/core/secrets/flag.mjs');
const { readSettings } = await import('../src/core/settings.mjs');
const { osItemName } = await import('../src/core/secrets/os-store.mjs');
const { createVault } = await import('../src/core/secrets/vault.mjs');
const { readNotice } = await import('../src/core/secrets/notice.mjs');
const { MIGRATE_LOCK_FILE } = await import('../src/core/secrets/files.mjs');

const POSIX = process.platform !== 'win32';
let n = 0;
function fresh({ fake = { state: 'available' }, seed = true, big = false } = {}) {
  const dir = mkdtempSync(join(ROOT, `c${++n}-`));
  const tree = join(dir, 'tree');
  const home = join(tree, 'home');
  const worca = join(home, '.worca-cc');
  mkdirSync(home, { recursive: true });
  mkdirSync(worca, { recursive: true });
  const state = join(dir, 'fake', 'state.json');
  writeFakeState(state, fake);
  Object.assign(process.env, { HOME: home, USERPROFILE: home, WORCA_HOME: home, WORCA_TEST_OS_STORE: state });
  if (seed) seedLiterals({ home, worca, big });
  const vault = createVault({ home: worca, store: fileFakeOsStore(state, { item: osItemName(worca) }) });
  return { dir, tree, home, worca, state, vault, snap: () => snapshotTree(tree) };
}

const lines = [];
const log = (l) => lines.push(l);
const migrate = (opts = {}) => migrateSecretsIfEnabled({ deployment: 'local', log, ...opts });
const ops = (state, op) => readFakeCalls(state).filter((c) => c.op === op).length;
const vaultFileOf = (worca) => join(worca, 'worca-vault.enc');
const ZERO = { settings: 0, mcp: 0, plugin: 0, proxy: 0 };

function assertNoLeak(texts, c) {
  const all = texts.join('\n');
  for (const s of secretSlots()) assert.ok(!all.includes(s.value), `leaked ${s.id}`);
  for (const needle of [CANARY, 'worca:vault:v1:', 'vault-probe-', ROOT, c?.worca, c?.home].filter(Boolean)) assert.ok(!all.includes(needle), `leaked ${needle}`);
}

test('four stores end with references and a second run changes no byte', async () => {
  const c = fresh();
  lines.length = 0;
  const r = await migrate();
  const { keys, ...rest } = r;
  assert.deepEqual(rest, { state: 'done', moved: { settings: 4, mcp: 2, plugin: 2, proxy: 1 }, left: 0 });
  assert.equal(keys.length, 9);
  const notice = readNotice({ home: c.worca });
  assert.equal(notice.keys.length, 9, 'the notice records all 9 keys');
  assertNoLeak([readFileSync(join(c.worca, 'secrets-notice.json'), 'utf8')], c);
  const got = await readSecrets(c);
  for (const s of secretSlots()) {
    assert.equal(got[s.id].ref, true, `${s.id} holds a reference`);
    assert.equal(got[s.id].value, s.value, `${s.id} resolves to its original`);
  }
  const live = await liveEntries(c.vault);
  assert.equal(live.length, secretSlots().length, 'exactly one live entry per secret');
  const st = readSettings();
  assert.equal(st.providers.anthropic.apiKey, '${MY_KEY}');
  assert.equal(st.models[1].env.ANTHROPIC_MODEL, 'claude-x');
  if (POSIX) for (const f of Object.values(secretFiles(c.home, c.worca))) assert.equal(statSync(f).mode & 0o777, 0o600, f);
  assert.equal(ops(c.state, 'probe'), 1);
  assertNoLeak([...lines, JSON.stringify(r)], c);

  const snap = c.snap();
  const calls = readFakeCalls(c.state).length;
  const again = await migrate();
  assert.deepEqual(again, { state: 'done', moved: ZERO, left: 0, keys: [] });
  assert.equal(readNotice({ home: c.worca }).id, notice.id, 'a run with nothing to move leaves the notice id unchanged');
  assert.deepEqual(diffTrees(snap, c.snap()), []);
  assert.equal(ops(c.state, 'probe'), 1, 'no second probe');
  assert.equal(ops(c.state, 'setKey'), 1);
  assert.equal(readFakeCalls(c.state).length, calls, 'no OS-store call at all');
});

test('a store that is present but refuses or hangs: every config file keeps its bytes, no vault, no notice; a later start moves all', async () => {
  const keep = process.env.WORCA_TEST_STORE_TIMEOUT_MS;
  const limit = (ms) => { if (ms === undefined) delete process.env.WORCA_TEST_STORE_TIMEOUT_MS; else process.env.WORCA_TEST_STORE_TIMEOUT_MS = ms; };
  const cases = [{ failProbe: 'set-locked' }, { failProbe: 'set-denied' }, { failProbe: 'timeout' }, { failSetKey: 'locked' }, { failSetKey: 'never-answers' }];
  try {
    for (const fake of cases) {
      const name = JSON.stringify(fake);
      const c = fresh({ fake: { state: 'available', ...fake } });
      const files = Object.values(secretFiles(c.home, c.worca));
      const bytes = () => files.map((f) => readFileSync(f, 'hex'));
      const before = bytes();
      limit(HUNG_STORE.WORCA_TEST_STORE_TIMEOUT_MS);
      const r = await startSecretVault({ reason: 'start', deployment: 'local', log });
      assert.ok(['skipped', 'failed'].includes(r.state), `${name}: ${r.state}`);
      assert.deepEqual(bytes(), before, name);
      assert.equal(existsSync(vaultFileOf(c.worca)), false, name);
      assert.equal(readNotice({ home: c.worca }), null, name);
      await waitFor(() => !existsSync(join(c.worca, MIGRATE_LOCK_FILE)), { timeout: hungBudget(3000) });
      writeFakeState(c.state, { state: 'available' });
      limit(keep);
      const again = await startSecretVault({ reason: 'start', deployment: 'local', log });
      assert.equal(again.state, 'done', `${name}: ${JSON.stringify(again)}`);
      const got = await readSecrets(c);
      for (const s of secretSlots()) assert.equal(got[s.id].ref, true, `${name} ${s.id}`);
    }
  } finally { limit(keep); }
});

