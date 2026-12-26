import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { pageTitle, PAGE_TITLES } from '../ui/public/topnav.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';

test('pageTitle: New run, the three Runs routes, and the pages the sidebar does not list', () => {
  assert.equal(pageTitle('new'), 'New run');
  for (const v of ['runs', 'running', 'history']) assert.equal(pageTitle(v), 'Runs', v);
  assert.equal(pageTitle('group'), 'Runs');
  assert.equal(pageTitle('getting-started'), 'Getting started');
  assert.equal(pageTitle('workspace-create'), 'New workspace');
  assert.equal(pageTitle('workflows'), 'Workflows');
  assert.equal(pageTitle('settings'), 'Settings');
});

test('pageTitle: every sidebar page is named by its own sidebar label', () => {
  const doc = new JSDOM(readIndexHtml()).window.document;
  const rows = [...doc.querySelectorAll('.nav button[data-nav]:not([data-nav="new"])')];
  assert.ok(rows.length >= 12, `${rows.length} sidebar pages`);
  for (const b of rows) {
    const label = b.querySelector(':scope > span:not(.nav-count):not(.nav-rollup)').textContent.trim();
    assert.equal(pageTitle(b.dataset.nav), label, b.dataset.nav);
  }
});

test('pageTitle: every page of the app has a name; anything else is "Worca"', () => {
  const doc = new JSDOM(readIndexHtml()).window.document;
  const pages = [...doc.querySelectorAll('section.view[data-view]')].map((s) => s.dataset.view);
  assert.ok(pages.length >= 18, `${pages.length} pages`);
  assert.deepEqual(pages.filter((v) => pageTitle(v) === 'Worca'), [], 'pages with no title');
  for (const v of ['', 'bogus', 'constructor', '__proto__', 'toString', undefined]) assert.equal(pageTitle(v), 'Worca', String(v));
  assert.ok(Object.isFrozen(PAGE_TITLES));
});
