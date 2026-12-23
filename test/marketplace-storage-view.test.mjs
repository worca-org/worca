// test/marketplace-storage-view.test.mjs — the Storage sheet's pure renderers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { renderStorageBody, renderStorageFoot, renderLeftoversConfirm } from '../ui/public/marketplace/storage-view.mjs';

const doc = new JSDOM('<!doctype html><body></body>').window.document;
const REPORT = {
  caches: [
    { id: 'aaaaaaaaaaaa', label: 'acme/used', bytes: 2_500_000, inUse: true, usedBy: ['plugin x'], deletable: false, reason: 'in use by plugin x' },
    { id: 'bbbbbbbbbbbb', label: 'acme/dead', bytes: 1_000, inUse: false, usedBy: [], deletable: true, reason: null },
  ],
  versions: [{ id: 'x/bbbbbbb', plugin: 'x', rev: 'bbbbbbb', bytes: null, deletable: true, reason: null }],
  leftovers: [{ id: 'ghost', plugin: 'ghost', bytes: 5, hasFolder: true, secrets: 1, profiles: 0, hasConfig: false, deletable: true, reason: null }],
  vault: { state: 'unavailable', code: 'locked' },
  totals: { bytes: 2_501_005, cleanableBytes: 1_000, leftoverBytes: 5 },
};

test('body: three sections with sizes and status chips; Delete only on unused caches and leftovers; the vault line', () => {
  const body = renderStorageBody(doc, REPORT);
  assert.deepEqual([...body.querySelectorAll('h3')].map((h) => h.textContent), ['Marketplace downloads', 'Old versions', 'Removed plugins']);
  const rows = [...body.querySelectorAll('.mk-storage-row')];
  assert.equal(rows.length, 4);
  assert.match(rows[0].textContent, /acme\/used.*2\.5 MB.*In use.*in use by plugin x/);
  assert.equal(rows[0].querySelector('button'), null);
  assert.equal(rows[1].querySelector('button[data-act="delete-cache"]').dataset.id, 'bbbbbbbbbbbb');
  assert.match(rows[2].textContent, /too large to count/);
  assert.equal(rows[3].querySelector('button[data-act="delete-leftover"]').dataset.id, 'ghost');
  assert.match(body.querySelector('.mk-storage-vault').textContent, /vault is locked/);
  assert.equal(renderStorageBody(doc, REPORT, { notice: 'a marketplace sync is in progress' }).querySelector('.mk-storage-notice').textContent, 'a marketplace sync is in progress');
});

test('foot: Clean up shows its size, Delete leftovers only with leftovers; nothing to clean hides Clean up', () => {
  const foot = renderStorageFoot(doc, REPORT);
  assert.deepEqual(foot.map((n) => n.textContent), ['2.5 MB on disk', 'Close', 'Delete leftovers · 5 B', 'Clean up · 1 kB']);
  const bare = renderStorageFoot(doc, { ...REPORT, caches: [], versions: [], leftovers: [], totals: { bytes: 0, cleanableBytes: 0, leftoverBytes: 0 } });
  assert.deepEqual(bare.map((n) => n.textContent), ['0 B on disk', 'Close']);
});

test('leftovers confirm names the plugins and says they cannot be recovered', () => {
  const c = renderLeftoversConfirm(doc, REPORT);
  assert.match(c.textContent, /cannot be recovered/);
  assert.deepEqual([...c.querySelectorAll('li')].map((l) => l.textContent), ['ghost']);
  assert.equal(renderLeftoversConfirm(doc, REPORT, 'other').querySelectorAll('li').length, 0);
});
