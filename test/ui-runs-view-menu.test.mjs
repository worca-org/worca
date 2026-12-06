// test/ui-runs-view-menu.test.mjs — the Runs list's View menu (runs redesign §3.1): the per-browser record, the chip, the items
// One next step per feature (R-po-5, R-qa-3): the booted app's feature row says the next step as text, in the reader's
// wording, with no action button and no "Answer" item in its ⋯ menu; run rows keep their menus.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadRunsView, saveRunsView, viewChip, viewMenuItems, DEFAULT_VIEW, VIEW_KEY } from '../ui/public/runs-view-menu.mjs';
import { chatsViewMenuItems } from '../ui/public/chats-list.mjs';
import { applyFlags } from '../ui/public/flags.mjs';
import { _resetAnswerer } from '../ui/public/answerer.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const mem = (seed = {}) => {
  const m = new Map(Object.entries(seed));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
};

test('the view is remembered per browser; old keys migrate once; junk falls back to the default', () => {
  const s = mem({ 'worca-cc.runs.filter': 'live', 'worca-cc.runs.groupBy': 'project' });
  assert.deepEqual(loadRunsView(s), { show: 'running', groupBy: 'project', person: '', labels: [], tags: [] });
  assert.equal(s.m.has('worca-cc.runs.filter'), false);
  saveRunsView(s, { show: 'needs', groupBy: 'none', person: '' });
  assert.deepEqual(loadRunsView(s), { show: 'needs', groupBy: 'none', person: '', labels: [], tags: [] });
  assert.deepEqual(loadRunsView(mem({ [VIEW_KEY]: '{bad' })), DEFAULT_VIEW);
  assert.deepEqual(loadRunsView({ getItem() { throw new Error('denied'); } }), DEFAULT_VIEW);
});

test('chip: none for the default; "Running · 2 of 41 runs"; group by alone', () => {
  assert.equal(viewChip(DEFAULT_VIEW, { shown: 41, total: 41 }), '');
  assert.equal(viewChip({ show: 'running', groupBy: 'none', person: '' }, { shown: 2, total: 41 }), 'Running · 2 of 41 runs');
  assert.equal(viewChip({ show: 'all', groupBy: 'project', person: '' }, { shown: 41, total: 41 }), '', 'grouping alone draws no chip');
  assert.equal(viewChip({ show: 'all', groupBy: 'date', person: '' }, { shown: 41, total: 41 }), '');
});

test('labels: the record round-trips them and drops non-strings; a labels-only filter shows "N of M runs"', () => {
  const s = mem();
  saveRunsView(s, { show: 'all', groupBy: 'none', person: '', labels: ['Hotfix', 3, null] });
  assert.deepEqual(loadRunsView(s), { show: 'all', groupBy: 'none', person: '', labels: ['hotfix'], tags: [] });
  assert.equal(viewChip({ show: 'all', groupBy: 'none', person: '', labels: ['hotfix'] }, { shown: 1, total: 3 }), '1 of 3 runs');
});

test('menu items: Show with counts, Group by, Select; Started by only on shared deployments', () => {
  const items = viewMenuItems({ show: 'all', groupBy: 'none', person: '' }, { all: 41, needs: 2, running: 3, waiting: 2, finished: 36, ready: 9, archived: null },
    { people: [], onPick: () => {} });
  assert.deepEqual(items.filter((i) => i.header).map((i) => i.header), ['Show']);
  assert.deepEqual(items.filter((i) => i.segmented).map((i) => i.label), ['Group by']);
  assert.deepEqual(items.filter((i) => i.checked != null).slice(0, 7).map((i) => [i.label, i.hint, i.checked]),
    [['All', '41', true], ['Needs you', '2', false], ['Running', '3', false], ['Waiting', '2', false], ['Finished', '36', false],
      ['Ready to ship', '9', false], ['Archived', '', false]]);
  assert.equal(viewChip({ show: 'waiting', groupBy: 'none', person: '' }, { shown: 2, total: 41 }), 'Waiting · 2 of 41 runs');
  assert.equal(viewChip({ show: 'ready', groupBy: 'none', person: '' }, { shown: 9, total: 41 }), 'Ready to ship · 9 of 41 runs');
  assert.ok(items.some((i) => i.label === 'Select'));
  const shared = viewMenuItems(DEFAULT_VIEW, {}, { people: [{ key: 'ana', name: 'Ana' }], onPick: () => {} });
  assert.ok(shared.some((i) => i.header === 'Started by'));
});

test('menu items: Keyboard shortcuts is the last item, hint ?', () => {
  let picked = null;
  const items = viewMenuItems({ show: 'all', groupBy: 'none', person: '' }, {}, { onPick: (p) => { picked = p; } });
  const last = items.at(-1);
  assert.deepEqual([last.label, last.hint], ['Keyboard shortcuts', '?']);
  last.onSelect();
  assert.deepEqual(picked, { shortcuts: true });
});

test('#948 s2: with no options the items are the Runs list', () => {
  const v = { show: 'all', groupBy: 'none', person: '' };
  const runs = viewMenuItems(v, {}, { onPick: () => {} }).map((i) => i.label || i.header || 'sep');
  assert.deepEqual(runs, ['Show', 'All', 'Needs you', 'Running', 'Waiting', 'Finished', 'Ready to ship', 'Archived', 'Group by', 'sep', 'Select', 'Keyboard shortcuts']);
});

test('#948 s2 + compact menu: Group by and Sort by are segmented items; titles carry the full names; Select hints ⌘ / Ctrl click', () => {
  const v = { show: 'all', sort: 'activity', groupBy: 'date' };
  let picked = null;
  const items = chatsViewMenuItems(v, { all: 54 }, { onPick: (p) => { picked = p; }, mac: true });
  const [sort, group] = items.filter((i) => i.segmented);
  assert.equal(sort.label, 'Sort by');
  assert.equal(sort.value, 'activity');
  assert.deepEqual(sort.options, [{ id: 'activity', label: 'Recent', title: 'Last activity' }, { id: 'created', label: 'Created' },
    { id: 'title', label: 'A–Z', title: 'Title A–Z' }, { id: 'cost', label: 'Cost' }]);
  assert.deepEqual(group.options.map((o) => [o.label, o.title || '']), [['Date', 'Today · Yesterday · Previous 7 days · Previous 30 days · Older'], ['Project', ''], ['Topic', ''], ['None', '']]);
  sort.onSelect('cost'); assert.deepEqual(picked, { sort: 'cost' });
  group.onSelect('topic'); assert.deepEqual(picked, { groupBy: 'topic' });
  assert.equal(items.find((i) => i.label === 'Select').hint, '⌘ click');
  assert.equal(viewMenuItems(DEFAULT_VIEW, {}, { onPick() {} }).find((i) => i.label === 'Select').hint, 'Ctrl click');
  const runs = viewMenuItems(DEFAULT_VIEW, {}, { onPick() {} });
  assert.deepEqual(runs.find((i) => i.segmented).options.map((o) => [o.id, o.title || '']),
    [['date', group.options[0].title], ['project', ''], ['none', '']], 'Runs: the Chats order and Date title, less Topic');
});

// ── The booted Runs list (one app per file) ──────────────────────────────────────────────────────────────────────────
const json = (b, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } }));
/** What the server answers now; each test sets it before it loads the list. */
const served = { groups: [], history: [], answerer: () => json({ lead: null }) };
const app = useSharedApp({ before, beforeEach, after }, { flags: { shaperSmallRuns: true }, fetchHandler: (url) => (url.startsWith('/api/run-groups') ? json({ groups: served.groups })
  : url.startsWith('/api/history') ? json({ pipelines: served.history })
  : url.startsWith('/api/answerer') ? served.answerer() : null) });

const step = (kind, key, title, main = null) => ({ kind, key, word: kind === 'paused' ? 'Paused' : title ? 'Needs you' : null, title,
  detail: title ? title.replace(/^Your turn: /, '').replace(/^./, (c) => c.toUpperCase()) : null, main, offReason: null });
const STOPPED_NEXT = { kind: 'stop', key: 'run-3',
  technical: step('stop', 'run-3', 'Your turn: run 3 stopped', { label: 'Resume run 3', value: 'resume', go: 'act', run: 3 }),
  plain: step('stop', 'run-3', 'Your turn: Slice 3 stopped', { label: 'Resume the run', value: 'resume', go: 'act', run: 3 }) };
const PAUSED_NEXT = { kind: 'paused', key: null, technical: step('paused', null, null), plain: step('paused', null, null) };

/** A feature group as GET /api/run-groups sends it, over runs of `statuses`, plus one run of its own outside it. */
function seed(statuses, next, { smallRuns = true } = {}) {
  const ids = statuses.map(() => app.uid('nx'));
  const gid = app.uid('feat_next');
  const loose = app.uid('loose');
  served.groups = [{ id: gid, kind: 'feature', title: 'Run tags', projectKey: null, planning: null, cost: { usd: 1, byPipeline: {} },
    ...(smallRuns ? { smallRuns: true } : {}), ...(next ? { next } : {}),
    members: statuses.map((status, i) => ({ position: i + 1, title: `Slice ${i + 1}`, pipelineId: ids[i], ticketId: null, status, pr: null, ticket: null, adhoc: false, after: null })) }];
  served.history = [...statuses.map((status, i) => ({ id: ids[i], projectKey: 'acme', title: `Slice ${i + 1}`, status, mtime: Date.now() - (statuses.length - i) * 1000 })),
    { id: loose, projectKey: 'acme', title: 'Loose run', status: 'done', mtime: Date.now() - 60_000 }];
  return { gid, loose };
}
async function openList() {
  app.wsBox.ws.dispatch('open', {});
  app.dispatch({ type: 'hello', runs: [] });
  app.dispatch({ type: 'run-groups-changed' });
  app.dispatch({ type: 'pipelines-changed' });
  app.window.localStorage.removeItem('worca-cc.runs.last');
  app.go('runs');
  await app.settle(12);
}
const list = () => app.document.getElementById('runs-list');
const featureItem = (gid) => list().querySelector(`.runs-item[data-row-key="chain:${gid}"]`);
const subOf = (item) => item.querySelector(':scope > a.runs-row > .runs-row-sub').textContent;
const buttonsOf = (item) => [...item.querySelectorAll(':scope > .runs-row-tail button, :scope > a.runs-row button')];
async function menuOf(item) {
  item.querySelector(':scope > .runs-row-tail .runs-more').dispatchEvent(new app.window.MouseEvent('click', { bubbles: true }));
  await app.settle(3);
  const labels = [...app.document.querySelectorAll('.wfv-menu [role^="menuitem"]')].map((n) => (n.querySelector('.wfv-menu-l') || n).textContent.trim());
  for (const m of app.document.querySelectorAll('body > .wfv-menu')) m.remove();
  return labels;
}

for (const [name, statuses, next, start] of [
  ['a stopped run 3', ['done', 'done', 'stopped'], STOPPED_NEXT, 'Your turn: run 3 stopped · '],
  ['a paused feature', ['done', 'paused'], PAUSED_NEXT, 'Paused'],
]) {
  test(`booted: ${name}: the feature row says it as text, with no Resume button and no "Answer" menu item`, async () => {
    const { gid, loose } = seed(statuses, next);
    await openList();
    const item = featureItem(gid);
    assert.ok(item, `the feature row is listed: ${list().textContent}`);
    assert.ok(subOf(item).startsWith(start), subOf(item));
    assert.deepEqual(buttonsOf(item).filter((b) => !b.classList.contains('runs-expand') && !b.classList.contains('runs-more')).map((b) => b.textContent), []);
    assert.equal(buttonsOf(item).length, 2, 'the chevron and ⋯ only');
    const items = await menuOf(item);
    assert.ok(items.includes('Open feature'), items.join());
    assert.deepEqual(items.filter((l) => /^(Answer|Resume)\b/.test(l)), [], items.join());
    // A run row's menu is unchanged.
    const run = list().querySelector(`.runs-item[data-row-key$="/${loose}"]`);
    assert.ok(run, 'the run of its own is listed');
    const own = await menuOf(run);
    for (const l of ['Select', 'Stop', 'Archive']) assert.ok(own.includes(l), `${l}: ${own.join()}`);
  });
}

test('booted: a plain-wording lead\'s row reads the plain title, and the wording landing later repaints the list', async () => {
  let land = null;
  served.answerer = () => new Promise((resolve) => { land = () => resolve(new Response(JSON.stringify({ lead: 'product' }), { status: 200, headers: { 'content-type': 'application/json' } })); });
  try {
    const { gid } = seed(['done', 'done', 'stopped'], STOPPED_NEXT);
    _resetAnswerer();
    // The flag going off and on again makes the app read the lead once more; its answer is held until `land`.
    applyFlags({ shaperSmallRuns: false }, app.document);
    applyFlags({ shaperSmallRuns: true }, app.document);
    await openList();
    assert.ok(subOf(featureItem(gid)).startsWith('Your turn: run 3 stopped · '), `technical until the lead is known: ${subOf(featureItem(gid))}`);
    assert.ok(land, 'the app asked for the lead');
    land();
    await app.settle(12);
    assert.ok(subOf(featureItem(gid)).startsWith('Your turn: Slice 3 stopped · '), subOf(featureItem(gid)));
    assert.doesNotMatch(subOf(featureItem(gid)), /run 3/i);
  } finally {
    served.answerer = () => json({ lead: null });
    _resetAnswerer();
    applyFlags({ shaperSmallRuns: false }, app.document);   // the next reset turns the boot flags on again
  }
});

test('booted: an unmarked feature, or the flag off, keeps today\'s line', async () => {
  for (const [name, opts, flag] of [['unmarked', { smallRuns: false }, true], ['flag off', {}, false]]) {
    const { gid } = seed(['done', 'done', 'stopped'], STOPPED_NEXT, opts);
    applyFlags({ shaperSmallRuns: flag }, app.document);
    await openList();
    assert.doesNotMatch(subOf(featureItem(gid)), /Your turn/, name);
    assert.match(subOf(featureItem(gid)), /Stopped/, name);
  }
});

test('the Chats View menu shows Designs in Show only while the design flag is on', () => {
  const v = { show: 'all', sort: 'activity', groupBy: 'date' };
  const show = (designOn) => chatsViewMenuItems(v, { all: 3, designs: 1 }, { onPick() {}, designOn }).filter((i) => i.checked !== undefined).map((i) => i.label);
  assert.deepEqual(show(true), ['All', 'Needs you', 'Archived', 'Designs']);
  assert.deepEqual(show(false), ['All', 'Needs you', 'Archived']);
  let picked = null;
  chatsViewMenuItems(v, {}, { onPick: (p) => { picked = p; } }).find((i) => i.label === 'Designs').onSelect();
  assert.deepEqual(picked, { show: 'designs' });
});

test('Tags item: only when onTags is passed, after Group by and before the separator; tags round-trip, clean caps and normalises; an old view has none', () => {
  const v = { show: 'all', groupBy: 'none', person: '' };
  let hit = 0;
  const labels = viewMenuItems(v, {}, { onPick: () => {}, onTags: () => { hit++; } }).map((i) => i.label || i.header || 'sep');
  assert.deepEqual(labels.slice(8, 11), ['Group by', 'Tags', 'sep']);
  viewMenuItems(v, {}, { onPick: () => {}, onTags: () => { hit++; } }).find((i) => i.label === 'Tags').onSelect();
  assert.equal(hit, 1);
  const s = new Map();
  const storage = { getItem: (k) => (s.has(k) ? s.get(k) : null), setItem: (k, x) => s.set(k, x), removeItem: (k) => s.delete(k) };
  saveRunsView(storage, { ...v, tags: ['Client', 'client:Acme', 'client:Acme', 'bad key:', 5, ...Array.from({ length: 30 }, (_, i) => `k${i}:v`)] });
  const got = loadRunsView(storage).tags;
  assert.deepEqual(got.slice(0, 2), ['client', 'client:acme']);
  assert.equal(got.length, 20);
  s.set('worca-cc.runs.view', JSON.stringify({ show: 'all', groupBy: 'none', person: '', labels: [] }));
  assert.deepEqual(loadRunsView(storage).tags, []);
  assert.equal(viewChip({ ...v, tags: ['client'] }, { shown: 1, total: 3 }), '1 of 3 runs');
});
