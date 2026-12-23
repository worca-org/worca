// test/marketplace-storage-sheet.test.mjs — the Storage sheet controller against fake deps (does not boot app.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createStorageSheet } from '../ui/public/marketplace/storage-sheet.mjs';

const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => { for (let i = 0; i < 8; i++) await tick(); };
const REPORT = {
  caches: [{ id: 'bbbbbbbbbbbb', label: 'acme/dead', bytes: 1000, inUse: false, usedBy: [], deletable: true, reason: null }],
  versions: [], leftovers: [{ id: 'ghost', plugin: 'ghost', bytes: 5, hasFolder: true, secrets: 1, profiles: 0, hasConfig: false, deletable: true, reason: null }],
  vault: { state: 'ok', code: null }, totals: { bytes: 1005, cleanableBytes: 1000, leftoverBytes: 5 },
};

function world(answers) {
  const { window } = new JSDOM('<!doctype html><body><button id="op">Storage</button></body>', { url: 'http://localhost/' });
  const doc = window.document;
  const calls = []; const toasts = []; let loads = 0;
  const deps = { notify: (t) => toasts.push(t), api: async (m, u, b) => { calls.push([m, u, b]); const a = answers[`${m} ${u}`]; return typeof a === 'function' ? a(b) : a; } };
  const page = { load: async () => { loads += 1; } };
  const sheet = createStorageSheet({ doc, win: window, page, deps });
  sheet.open({ opener: doc.getElementById('op') });
  return { doc, calls, toasts, loads: () => loads, dlg: () => doc.getElementById('mk-dialog') };
}
const ok = (data) => ({ ok: true, status: 200, data });

test('opens with the report; a cache Delete posts one item; Clean up posts caches+versions and reloads the report', async () => {
  const w = world({ 'POST /api/plugins/storage': ok(REPORT), 'POST /api/plugins/storage/clean': ok({ deleted: [{}], failed: [], freedBytes: 1000 }) });
  await settle();
  assert.equal(w.dlg().dataset.kind, 'storage');
  w.dlg().querySelector('button[data-act="delete-cache"]').click(); await settle();
  assert.deepEqual(w.calls.find((c) => c[1].endsWith('/clean'))[2], { items: [{ kind: 'cache', id: 'bbbbbbbbbbbb' }] });
  w.dlg().querySelector('button[data-act="clean"]').click(); await settle();
  assert.deepEqual(w.calls.filter((c) => c[1].endsWith('/clean')).at(-1)[2], { caches: true, versions: true });
  assert.equal(w.calls.filter((c) => c[1] === '/api/plugins/storage').length, 3, 'reloaded after each deletion');
  assert.equal(w.toasts.at(-1).title, 'Cleaned up.');
});

test('leftovers: a confirm first, then confirm: true; a busy answer shows inline and keeps the sheet', async () => {
  let busy = true;
  const w = world({ 'POST /api/plugins/storage': ok(REPORT),
    'POST /api/plugins/storage/clean': () => (busy ? { ok: false, status: 409, data: { error: 'a marketplace sync is in progress; try again when it finishes' } } : ok({ deleted: [{}], failed: [], freedBytes: 5 })) });
  await settle();
  w.dlg().querySelector('button[data-act="delete-leftover"]').click(); await settle();
  assert.match(w.dlg().textContent, /cannot be recovered/);
  assert.equal(w.calls.filter((c) => c[1].endsWith('/clean')).length, 0, 'nothing sent before the confirm');
  w.dlg().querySelector('[data-dlg="confirm-leftovers"]').click(); await settle();
  assert.deepEqual(w.calls.find((c) => c[1].endsWith('/clean'))[2], { items: [{ kind: 'leftover', id: 'ghost' }], confirm: true });
  assert.match(w.dlg().querySelector('.mk-storage-notice').textContent, /marketplace sync is in progress/);
  busy = false;
  w.dlg().querySelector('button[data-act="delete-leftovers"]').click(); await settle();
  w.dlg().querySelector('[data-dlg="confirm-leftovers"]').click(); await settle();
  assert.deepEqual(w.calls.filter((c) => c[1].endsWith('/clean')).at(-1)[2], { items: [{ kind: 'leftover', id: 'ghost' }], confirm: true });
});
