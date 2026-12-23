// test/ui-breadcrumbs.test.mjs — the library's folder breadcrumb (ui/public/breadcrumbs.mjs, docs/design-system.md ›
// Breadcrumb): the steps, the current folder, the separators and where a press goes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { paintFolderCrumbs } from '../ui/public/breadcrumbs.mjs';

const doc = new JSDOM('<!doctype html><body></body>').window.document;
const steps = (el) => [...el.querySelectorAll('.crumb')].map((b) => [b.textContent, b.dataset.path, b.getAttribute('aria-current')]);

test('paintFolderCrumbs: root, then each folder; the last one is current; "/" between, hidden', () => {
  const nav = doc.createElement('nav');
  const went = [];
  paintFolderCrumbs(nav, { root: 'worca-cc', path: 'plans/later', go: (rel) => went.push(rel) });
  assert.ok(nav.classList.contains('crumbs'));
  assert.deepEqual(steps(nav), [['worca-cc', '', null], ['plans', 'plans', null], ['later', 'plans/later', 'location']]);
  assert.deepEqual([...nav.querySelectorAll('.crumb-sep')].map((s) => [s.textContent, s.getAttribute('aria-hidden')]), [['/', 'true'], ['/', 'true']]);
  for (const b of nav.querySelectorAll('.crumb')) { assert.equal(b.type, 'button'); b.click(); }
  assert.deepEqual(went, ['', 'plans'], 'the current folder does not press');
});

test('paintFolderCrumbs: at the root the root is current; with a file open (atFolder false) every step presses', () => {
  const nav = doc.createElement('nav');
  paintFolderCrumbs(nav, { root: 'worca-cc', path: '' });
  assert.deepEqual(steps(nav), [['worca-cc', '', 'location']]);
  const went = [];
  paintFolderCrumbs(nav, { root: 'worca-cc', path: 'src', atFolder: false, go: (rel) => went.push(rel) });
  assert.deepEqual(steps(nav), [['worca-cc', '', null], ['src', 'src', null]], 'a repaint replaces the steps');
  for (const b of nav.querySelectorAll('.crumb')) b.click();
  assert.deepEqual(went, ['', 'src']);
});
