import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acquireSandboxSlot, _resetSlotsForTests } from '../src/core/exec-env/slots.mjs';
const freeSlot = (opts = {}) => acquireSandboxSlot({ cap: 1, pollMs: 10, signal: AbortSignal.timeout(2000), ...opts });
test('cap 1: the second acquire waits until the first releases; onWait fires once', async () => {
  _resetSlotsForTests();
  const r1 = await acquireSandboxSlot({ cap: 1 });
  let waited = 0; let got = false;
  const p = acquireSandboxSlot({ cap: 1, onWait: () => { waited += 1; }, pollMs: 10 }).then((r) => { got = true; return r; });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(got, false); assert.equal(waited, 1);
  r1(); const r2 = await p; assert.equal(got, true); r2();
});
test('a remote count at the cap also waits', async () => {
  _resetSlotsForTests();
  let n = 2; setTimeout(() => { n = 1; }, 30);
  let waited = 0;
  const r = await acquireSandboxSlot({ cap: 2, countRunning: async () => n, onWait: () => { waited += 1; }, pollMs: 10 });
  assert.equal(waited, 1); r();
});
test('two runs asking at the same moment do not both take the last slot, however long the provider takes to count', async () => {
  _resetSlotsForTests();
  let got = 0; let asked = 0;
  const one = () => acquireSandboxSlot({ cap: 1, countRunning: async () => { asked += 1; await new Promise((r) => setTimeout(r, 5)); return 0; }, pollMs: 10 }).then((r) => { got += 1; return r; });
  const first = one(); const second = one();
  const release = await first;
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual([got, asked], [1, 1], 'the slot is held while the provider is asked');
  release(); (await second)();
  assert.equal(got, 2);
});
test('a slot held for a count that finds the provider full is given back', async () => {
  _resetSlotsForTests();
  const ac = new AbortController();
  const p = acquireSandboxSlot({ cap: 1, countRunning: async () => 1, signal: ac.signal, pollMs: 10 });
  setTimeout(() => ac.abort(), 25);
  await assert.rejects(p, (e) => e.name === 'AbortError');
  (await freeSlot())();
});
test('runs that wait on a full provider each ask it once per poll and do not wake each other', async (t) => {
  _resetSlotsForTests();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const turns = async (n) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
  const ac = new AbortController();
  let asked = 0;
  const wait = () => acquireSandboxSlot({ cap: 2, pollMs: 1000, signal: ac.signal, countRunning: async () => { asked += 1; await turns(1); return 2; } });
  const runs = [wait(), wait()];
  await turns(20);
  assert.equal(asked, 2);
  t.mock.timers.tick(1000);
  await turns(20);
  assert.equal(asked, 4);
  ac.abort();
  await Promise.allSettled(runs);
});
test('a provider that cannot be asked holds nobody up, whether its answer fails or the question itself', async () => {
  for (const countRunning of [async () => { throw new Error('no answer'); }, () => { throw new Error('no key'); }]) {
    _resetSlotsForTests();
    (await freeSlot({ countRunning }))();
    (await freeSlot())();
  }
});
test('abort while waiting rejects with AbortError and frees nothing', async () => {
  _resetSlotsForTests();
  const r1 = await acquireSandboxSlot({ cap: 1 });
  const ac = new AbortController();
  const p = acquireSandboxSlot({ cap: 1, signal: ac.signal, pollMs: 10 });
  setTimeout(() => ac.abort(), 20);
  await assert.rejects(p, (e) => e.name === 'AbortError');
  r1();
  const r2 = await freeSlot();
  r2();
});
test('force acquires past the cap (a reconnecting run already holds its sandbox)', async () => {
  _resetSlotsForTests();
  const r1 = await acquireSandboxSlot({ cap: 1 });
  const r2 = await acquireSandboxSlot({ cap: 1, force: true, countRunning: async () => 99 });
  r2(); r2();
  r1();
  const r3 = await freeSlot(); r3();
});
test('a forced slot counts too: the next run waits until it is given back', async () => {
  _resetSlotsForTests();
  const r1 = await freeSlot();
  const forced = await freeSlot({ force: true });
  r1();
  let got = false;
  const next = freeSlot().then((r) => { got = true; return r; });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(got, false, 'the forced run still holds its sandbox');
  forced(); (await next)();
});

test('pools are counted apart: a full e2b pool does not hold a loopback run', async () => {
  _resetSlotsForTests();
  const a = await acquireSandboxSlot({ pool: 'e2b', cap: 1 });
  const b = await freeSlot({ pool: 'loopback' });
  let waited = false;
  const c = acquireSandboxSlot({ pool: 'e2b', cap: 1, pollMs: 10, onWait: () => { waited = true; } });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(waited, true);
  a(); (await c)(); b();
});
