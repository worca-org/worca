import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fileFakeOsStore, readFakeCalls, writeFakeState } from './helpers/os-store-fake.mjs';
import { snapshotTree } from './helpers/flag-off.mjs';
import { liveEntries, readSecrets, secretSlots, seedLiterals } from './helpers/secret-literals.mjs';
import { acquireLock } from '../src/core/metrics/lock.mjs';
import { MIGRATE_LOCK_FILE } from '../src/core/secrets/files.mjs';
import { osItemName } from '../src/core/secrets/os-store.mjs';
import { createVault } from '../src/core/secrets/vault.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const REPO = fileURLToPath(new URL('../', import.meta.url));
const CHILD = fileURLToPath(new URL('./fixtures/secrets/settings-child.mjs', import.meta.url));
const ROOT = tmpDir('worca-migrate-lock-');
after(() => rmSync(ROOT, { recursive: true, force: true, maxRetries: 5 }));
const SECRETS = secretSlots().length;

let n = 0;
function fresh() {
  const dir = mkdtempSync(join(ROOT, `c${++n}-`));
  const tree = join(dir, 'tree');
  const home = join(tree, 'home');
  const worca = join(home, '.worca-cc');
  mkdirSync(home, { recursive: true });
  mkdirSync(worca, { recursive: true });
  const state = join(dir, 'fake', 'state.json');
  writeFakeState(state, { state: 'available' });
  seedLiterals({ home, worca });
  const env = {
    ...process.env, HOME: home, USERPROFILE: home, WORCA_HOME: home, WORCA_TEST_ALLOW_HOME_FALLBACK: '1',
    WORCA_TEST_OS_STORE: state, WORCA_TEST_DEPLOYMENT: 'local',
  };
  const vault = createVault({ home: worca, store: fileFakeOsStore(state, { item: osItemName(worca) }) });
  return { tree, home, worca, state, env, vault, lock: join(worca, MIGRATE_LOCK_FILE), snap: () => snapshotTree(tree) };
}

const parse = (stdout) => JSON.parse(stdout.trim().split('\n').at(-1));
function migrateAsync(c, extra = {}) {
  const child = spawn(process.execPath, [CHILD, 'migrate'], { cwd: REPO, env: { ...c.env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (b) => { stdout += b; });
  child.stderr.on('data', (b) => { stderr += b; });
  const done = new Promise((resolve) => child.on('close', (code) => resolve({ code, stdout, stderr })));
  return { pid: child.pid, done };
}
async function waitFor(fn, ms = 60_000) {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await new Promise((r) => setTimeout(r, 25))) if (fn()) return true;
  return false;
}
const total = (r) => Object.values(r.moved).reduce((a, b) => a + b, 0);
async function assertAllReferences(c) {
  const got = await readSecrets(c);
  for (const s of secretSlots()) {
    assert.equal(got[s.id].ref, true, s.id);
    assert.equal(got[s.id].value, s.value, s.id);
  }
}

test('two overlapping starts: done with N and done with 0, one live entry per secret, one setKey', async () => {
  const c = fresh();
  const release = await acquireLock(c.lock, { timeoutMs: 5000 });
  const wait = { WORCA_TEST_MIGRATE_WAIT_MS: '30000' };
  const a = migrateAsync(c, wait);
  const b = migrateAsync(c, wait);
  try {
    assert.ok(await waitFor(() => {
      const pids = new Set(readFakeCalls(c.state).map((x) => x.pid));
      return pids.has(a.pid) && pids.has(b.pid);
    }), 'both children primed while the lock was held');
  } finally {
    await release();
  }
  const [ra, rb] = await Promise.all([a.done, b.done]);
  assert.equal(ra.code, 0, ra.stderr);
  assert.equal(rb.code, 0, rb.stderr);
  const results = [parse(ra.stdout), parse(rb.stdout)];
  assert.deepEqual(results.map((r) => r.state), ['done', 'done']);
  assert.deepEqual(results.map(total).sort((x, y) => x - y), [0, SECRETS]);
  assert.equal((await liveEntries(c.vault)).length, SECRETS);
  assert.equal(readFakeCalls(c.state).filter((x) => x.op === 'setKey').length, 1);
  await assertAllReferences(c);
});

