// test/ui-stat-tiles.test.mjs — R-arch-3: the stat tiles (`div.rd-stats > div > b + span`) in their shared module,
// ui/public/stat-tiles.mjs, used by the run page (ui/public/app.js) and the feature page's Overview card
// (ui/public/shape/overview-card.mjs). The module draws into the document it is given and formats nothing itself on the
// run page: app.js passes its own formatters. The frozen run page bytes live in
// test/stat-tiles-run-page-snapshot.test.mjs.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';

// Loaded per test, so a missing module fails each test by name instead of the whole file at once.
const load = () => import('../ui/public/stat-tiles.mjs');

const trackDom = useDomRelease(afterEach);
/** A document that is NOT the global one: this file sets no global `document`. */
const newDoc = () => trackDom(new JSDOM('<!doctype html><body></body>')).window.document;

// ── statTiles ─────────────────────────────────────────────────────────────────────────────────────────────────────
test('statTiles: no tile, no row', async () => {
  const { statTiles } = await load();
  assert.equal(statTiles(newDoc(), []), null);
});

test('statTiles: one div > b + span per tile, in order, and data-n the count, in the given document', async () => {
  const { statTiles } = await load();
  const doc = newDoc();
  const row = statTiles(doc, [{ value: '3 of 5', label: 'runs done' }, { value: '$11.50', label: 'cost' }]);
  assert.equal(row.ownerDocument, doc);
  assert.equal(row.outerHTML,
    '<div class="rd-stats" data-n="2"><div><b>3 of 5</b><span>runs done</span></div><div><b>$11.50</b><span>cost</span></div></div>');
});

test('statTiles: cls lands on the b, title on the tile, href wraps the b in a.rd-stat-link', async () => {
  const { statTiles } = await load();
  const row = statTiles(newDoc(), [{ value: '1m 0s', label: 'time', cls: 'run-time', title: 'The tip', href: '#running/r1/details/diff' }]);
  assert.equal(row.outerHTML, '<div class="rd-stats" data-n="1"><div title="The tip">'
    + '<a class="rd-stat-link" href="#running/r1/details/diff"><b class="run-time">1m 0s</b></a><span>time</span></div></div>');
});

test('statTiles: an empty cls, title or href adds nothing; a value is text, never markup', async () => {
  const { statTiles } = await load();
  const row = statTiles(newDoc(), [{ value: '<i>1</i>', label: '<b>x</b>', cls: '', title: '', href: '' }]);
  assert.equal(row.querySelector('i, a, [class]:not(.rd-stats), [title]'), null);
  assert.equal(row.querySelector('div > b').textContent, '<i>1</i>');
  assert.equal(row.querySelector('div > span').textContent, '<b>x</b>');
});

test('statTiles: a Node value is appended into the b as given', async () => {
  const { statTiles } = await load();
  const doc = newDoc();
  const node = doc.createElement('em');
  node.textContent = '+1';
  const row = statTiles(doc, [{ value: node, label: 'files changed', cls: 'fc-tile' }]);
  assert.equal(row.querySelector('div > b.fc-tile').firstChild, node);
  assert.equal(row.querySelector('div > b.fc-tile').childNodes.length, 1);
});

// ── glanceTiles: the run page's branches ──────────────────────────────────────────────────────────────────────────
const AGENT_TIP = 'Total time of all agents, parallel work added up';
/** Stub formatters, so each value names the formatter that made it. */
function stubs() {
  const counts = [];
  return {
    counts,
    fmt: {
      duration: (ms) => `d${ms}`,
      usd: (n) => `u${n}`,
      fileCounts: (doc, c) => {
        counts.push(c);
        const n = doc.createElement('span');
        n.className = 'stub-counts';
        n.textContent = `+${c.added} -${c.removed}`;
        return n;
      },
    },
  };
}
/** [value, label, the b's class] of every tile. */
const tilesOf = (row) => [...row.children].map((t) => [t.querySelector('b').textContent, t.querySelector(':scope > span').textContent,
  t.querySelector('b').getAttribute('class')]);
async function glance(opts, fmt = stubs().fmt) {
  const { glanceTiles } = await load();
  return glanceTiles(newDoc(), opts, fmt);
}

test('glanceTiles: nothing to show is no row', async () => {
  assert.equal(await glance({}), null);
});

test('glanceTiles time: the given duration formatter, "0s" when it says nothing, run-time only while ticking', async () => {
  assert.deepEqual(tilesOf(await glance({ activeMs: 5000 })), [['d5000', 'time', null]]);
  assert.deepEqual(tilesOf(await glance({ activeMs: 5000, ticking: true })), [['d5000', 'time', 'run-time']]);
  assert.deepEqual(tilesOf(await glance({ activeMs: 5000 }, { ...stubs().fmt, duration: () => '' })), [['0s', 'time', null]]);
});

test('glanceTiles agent time: only when larger than the run time and spelled differently, with its tooltip', async () => {
  const row = await glance({ activeMs: 1000, agentMs: 3000 });
  assert.deepEqual(tilesOf(row), [['d1000', 'time', null], ['d3000', 'agent time', null]]);
  assert.equal(row.children[1].title, AGENT_TIP);
  assert.deepEqual(tilesOf(await glance({ activeMs: 1000, agentMs: 3000, ticking: true })),
    [['d1000', 'time', 'run-time'], ['d3000', 'agent time', 'run-agent-time']]);
  assert.equal((await glance({ activeMs: 1000, agentMs: 1000 })).children.length, 1, 'not larger');
  assert.equal((await glance({ activeMs: 1000, agentMs: 3000 }, { ...stubs().fmt, duration: () => '1s' })).children.length, 1, 'the same text');
});

test('glanceTiles cost: the given money formatter, the note as the label, 0 still drawn, null left out', async () => {
  assert.deepEqual(tilesOf(await glance({ cost: 1.5 })), [['u1.5', 'cost', null]]);
  assert.deepEqual(tilesOf(await glance({ cost: 0, costNote: 'partial cost' })), [['u0', 'partial cost', null]]);
  assert.equal(await glance({ cost: null }), null);
});

test('glanceTiles folder changes: the shared counts node, "files changed", and they win over summary and live files', async () => {
  const row = await glance({ changes: { added: 9, modified: 4, deleted: 1 }, summary: { filesNew: 2 }, liveFiles: 3, diffHref: '#d' });
  assert.deepEqual(tilesOf(row), [['+9 ~4 −1', 'files changed', 'fc-tile']]);
  assert.ok(row.querySelector('b.fc-tile > .fc-counts.mono'));
  assert.equal(row.querySelector('a'), null, 'no diff link on the changes tile');
});

test('glanceTiles summary: the given line counts, "N files changed", linked to the diff only with an href', async () => {
  const s = stubs();
  const row = await glance({ summary: { filesNew: 1, filesChanged: 13, linesAdded: 412, linesRemoved: 188 }, liveFiles: 3, diffHref: '#history/k/p/details/diff' }, s.fmt);
  assert.deepEqual(tilesOf(row), [['+412 -188', '14 files changed', null]]);
  assert.deepEqual(s.counts, [{ added: 412, removed: 188 }]);
  assert.equal(row.querySelector('div > a.rd-stat-link').getAttribute('href'), '#history/k/p/details/diff');
  assert.ok(row.querySelector('a.rd-stat-link > b > .stub-counts'));
  const one = await glance({ summary: { filesNew: 1 } }, s.fmt);
  assert.deepEqual(tilesOf(one), [['+0 -0', '1 file changed', null]]);
  assert.equal(one.querySelector('a'), null);
});

test('glanceTiles live files: the count, one and many', async () => {
  assert.deepEqual(tilesOf(await glance({ liveFiles: 1 })), [['1', 'file changed', null]]);
  assert.deepEqual(tilesOf(await glance({ liveFiles: 0 })), [['0', 'files changed', null]]);
});

test('glanceTiles: time, agent time, cost, files, in that order, and data-n counts them', async () => {
  const row = await glance({ activeMs: 1000, agentMs: 3000, cost: 2, liveFiles: 4 });
  assert.deepEqual(tilesOf(row).map((t) => t[1]), ['time', 'agent time', 'cost', 'files changed']);
  assert.equal(row.dataset.n, '4');
});

// ── one builder for both pages ────────────────────────────────────────────────────────────────────────────────────
const PUBLIC = fileURLToPath(new URL('../ui/public/', import.meta.url));
const read = (rel) => readFileSync(join(PUBLIC, rel), 'utf8');
const sources = (dir = PUBLIC) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  if (e.isDirectory()) return e.name === 'vendor' ? [] : sources(join(dir, e.name));
  return /\.(?:m?js|html)$/.test(e.name) ? [relative(PUBLIC, join(dir, e.name)).split(sep).join('/')] : [];
});

test('R-arch-7 app.js builds no .rd-stats itself and imports only glanceTiles from the shared module', () => {
  const app = read('app.js');
  // assert.ok / assert.equal, not assert.match: a miss does not print the whole file.
  assert.equal(/className\s*=\s*'rd-stats'/.test(app), false, 'app.js assigns no rd-stats class');
  const imports = [...app.matchAll(/^import\s+([^;]*?)\s+from\s+'\.\/stat-tiles\.mjs';/gm)].map((m) => m[1].replace(/\s+/g, ' '));
  assert.deepEqual(imports, ['{ glanceTiles as glanceTilesOf }']);
});

test('R-arch-8 only stat-tiles.mjs gives an element the class rd-stats', () => {
  // A quoted `rd-stats` class token or a class attribute; the selector `.rd-stats` does not count.
  const assigns = /(['"`])rd-stats(?=\1|\s)|class=\\?["']rd-stats/;
  assert.deepEqual(sources().filter((f) => assigns.test(read(f))), ['stat-tiles.mjs']);
});

test('R-arch-8 the Overview card draws its tiles through statTiles', () => {
  const card = read('shape/overview-card.mjs');
  assert.ok(/import\s*\{[^}]*\bstatTiles\b[^}]*\}\s*from\s*'\.\.\/stat-tiles\.mjs'/.test(card), 'imports statTiles from ../stat-tiles.mjs');
  assert.ok(/\bstatTiles\(/.test(card), 'and calls it');
});
