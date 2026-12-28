import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync, symlinkSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { emptySpec } from '../src/core/requirements/spec.mjs';
import { saveSpecToCheckout, specFileName } from '../src/core/requirements/save.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const scratch = [];
after(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }); });
const tmp = (p) => { const d = tmpDir(p); scratch.push(d); return d; };
const feature = {
  seq: 12, id: 'FEAT-12', title: 'Cancel an order!', description: 'Before it ships', status: 'done',
  spec: { ...emptySpec(), goal: { text: 'Customers cancel', measure: 'fewer calls' }, actors: ['Customer'], flow: ['Open order', 'Cancel'],
    criteria: [{ id: 'R-po-1', text: 'Cancel while unpaid' }], assumptions: [{ id: 'A-1', text: 'Full refund', status: 'confirmed' }] },
};

function canSymlink() {
  const d = tmp('req-sl-');
  try { symlinkSync(d, join(d, 'probe'), 'dir'); return true; } catch { return false; }
}

test('save: writes specs/<name>, never overwrites unless asked', async () => {
  const proj = tmp('req-save-');
  const r = await saveSpecToCheckout({ projectDir: proj, feature, markdown: 'v1' });
  assert.deepEqual(r, { ok: true, path: 'specs/FEAT-12-cancel-an-order.md' });
  assert.equal(readFileSync(join(proj, r.path), 'utf8'), 'v1');
  const again = await saveSpecToCheckout({ projectDir: proj, feature, markdown: 'v2' });
  assert.deepEqual(again, { ok: false, status: 409, error: 'exists', path: 'specs/FEAT-12-cancel-an-order.md' });
  assert.equal((await saveSpecToCheckout({ projectDir: proj, feature, markdown: 'v2', overwrite: true })).ok, true);
  assert.equal(readFileSync(join(proj, r.path), 'utf8'), 'v2');
});

test('save: refuses specs/ outside the project, a dangling link, and a symlinked target', { skip: !canSymlink() && 'symlinks need admin or Developer Mode here' }, async () => {
  const outside = tmp('req-out-');
  const refused = async (projectDir, opts = {}) => { const r = await saveSpecToCheckout({ projectDir, feature, markdown: 'x', ...opts }); assert.deepEqual([r.ok, r.status], [false, 409]); };
  const p1 = tmp('req-p1-');
  symlinkSync(outside, join(p1, 'specs'), 'dir');
  await refused(p1);
  const p2 = tmp('req-p2-');
  symlinkSync(join(p2, 'gone'), join(p2, 'specs'), 'dir');
  await refused(p2);
  const p3 = tmp('req-p3-');
  mkdirSync(join(p3, 'specs'));
  writeFileSync(join(outside, 'victim.md'), 'keep');
  symlinkSync(join(outside, 'victim.md'), join(p3, 'specs', specFileName(feature)), 'file');
  await refused(p3, { overwrite: true });
  assert.equal(readFileSync(join(outside, 'victim.md'), 'utf8'), 'keep');
  assert.equal(existsSync(join(outside, specFileName(feature))), false);
});

