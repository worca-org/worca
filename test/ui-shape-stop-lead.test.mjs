// test/ui-shape-stop-lead.test.mjs — the one lead holder the stop cards read (ui/public/shape/stop-lead.mjs): plain
// only once a plain lead is known, and one repaint per change of wording.
// The module is imported inside each test, so each behaviour fails on its own until it exists.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { overviewLeadOf } from '../ui/public/shape/overview-card.mjs';
import { _resetAnswerer } from '../ui/public/answerer.mjs';

const load = () => import('../ui/public/shape/stop-lead.mjs');
const answers = (lead) => async () => ({ ok: true, status: 200, json: async () => ({ lead }) });
beforeEach(() => _resetAnswerer());   // the profile is cached per page: each test's own read
afterEach(() => _resetAnswerer());

async function holder(fetchFn) {
  const { createStopLead } = await load();
  const changes = [];
  const lead = createStopLead({ load: () => overviewLeadOf(fetchFn), onChange: () => changes.push(lead.plain()) });
  return { lead, changes };
}

test('plain() is false before a read lands', async () => {
  let release;
  const { lead, changes } = await holder(() => new Promise((r) => { release = r; }));
  assert.equal(lead.plain(), false);
  const read = lead.refresh();
  assert.equal(typeof read?.then, 'function', 'refresh returns a promise');
  assert.equal(lead.plain(), false, 'still in flight');
  assert.deepEqual(changes, []);
  await new Promise((r) => setTimeout(r, 0));
  release({ ok: true, status: 200, json: async () => ({ lead: 'product' }) });
  await read;
  assert.equal(lead.plain(), true);
});

test('a failed read keeps the technical wording and repaints nothing', async () => {
  const { lead, changes } = await holder(async () => { throw new Error('down'); });
  await lead.refresh();
  assert.equal(lead.plain(), false);
  assert.deepEqual(changes, []);
});

test('a plain lead reads plain and calls onChange once; the same answer again calls it no more', async () => {
  const { lead, changes } = await holder(answers('product'));
  await lead.refresh();
  assert.equal(lead.plain(), true);
  assert.deepEqual(changes, [true], 'onChange once, with the new wording already in place');
  lead.set({ plain: true, lead: 'product' });
  await lead.refresh();
  assert.deepEqual(changes, [true]);
});

test('set calls onChange only when the wording changes, not when only the lead does', async () => {
  const { lead, changes } = await holder(answers('architect'));
  await lead.refresh();
  assert.deepEqual(changes, [], 'a technical lead changes nothing');
  lead.set({ plain: true, lead: 'product' });
  lead.set({ plain: true, lead: 'ux' });
  assert.deepEqual(changes, [true]);
  lead.set({ plain: false, lead: 'architect' });
  assert.deepEqual(changes, [true, false]);
  assert.equal(lead.plain(), false);
});

test('without a load of its own it reads the profile as the Overview card does', async () => {
  const { createStopLead } = await load();
  const asked = [];
  const prev = globalThis.fetch;
  globalThis.fetch = async (url) => { asked.push(String(url)); return answers('ux')(); };
  try {
    let changed = 0;
    const lead = createStopLead({ onChange: () => { changed += 1; } });
    await lead.refresh();
    assert.deepEqual(asked, ['/api/answerer']);
    assert.equal(lead.plain(), true);
    assert.equal(changed, 1);
  } finally { globalThis.fetch = prev; }
});
