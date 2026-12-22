// test/ui-run-start-icon.test.mjs — issue #1706: every control that starts a run, or opens New run to start one,
// shows the same filled play triangle, from the one helper in ui/public/icons.mjs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { ICONS, RUN_ICON, RUN_ICON_PX, iconSvg, runIcon, runIconHtml, setRunButton } from '../ui/public/icons.mjs';
import { assertRunIcon, RUN_PATH } from './helpers/run-icon.mjs';
import { styleRules } from './helpers/css-rules.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { detailOn, openDetail, deliverRows, ROW, DETAIL, ok } from './helpers/history-detail-boot.mjs';
import { checkRows } from './helpers/rows.mjs';

// One test here drives the app and resets it itself (detailOn): the others skip the reset before each.
const app = useSharedApp({ before, beforeEach: () => {}, after }, { level: 'advanced' });

const newDoc = () => new JSDOM('<body></body>').window.document;

// ---- T1: the helper ----

test('icons: run-start renders filled inside the stroke set', () => {
  assert.equal(RUN_ICON, 'run-start');
  assert.equal(ICONS[RUN_ICON], `<path d="${RUN_PATH}" fill="currentColor" stroke="none"></path>`);
  assert.equal(Object.values(ICONS).filter((v) => v === ICONS[RUN_ICON]).length, 1, 'a unique glyph');
});

test('icons: runIcon is the filled 14px triangle', () => {
  const doc = newDoc();
  const span = runIcon(doc);
  assert.equal(RUN_ICON_PX, 14);
  assert.equal(span.tagName, 'SPAN');
  assert.equal(span.className, 'ic run-ic');
  assert.equal(span.getAttribute('aria-hidden'), 'true');
  assert.equal(span.getAttribute('data-run-icon'), '');
  assert.equal(span.style.width, '14px');
  assert.equal(span.style.height, '14px');
  const holder = doc.createElement('div');
  holder.innerHTML = iconSvg(RUN_ICON, 14);
  assert.equal(span.innerHTML, holder.innerHTML);
  assert.equal(runIconHtml(), span.outerHTML, 'the static copy is the painted one');
});

test('icons: setRunButton replaces the old children and touches nothing else on the button', () => {
  const doc = newDoc();
  const btn = doc.createElement('button');
  btn.className = 'btn';
  btn.title = 'why';
  btn.disabled = true;
  btn.dataset.act = 'use';
  btn.innerHTML = '↗ <svg><path d="M0 0"></path></svg><span>old</span>';
  assert.equal(setRunButton(btn, 'Use'), btn);
  assertRunIcon(btn, 'Use');
  assert.equal(btn.childNodes.length, 2);
  assert.equal(btn.lastChild.className, 'run-label');
  assert.deepEqual([btn.className, btn.title, btn.disabled, btn.dataset.act], ['btn', 'why', true, 'use']);
});

test('icons: setRunButton is idempotent and keeps the icon on relabel', () => {
  const doc = newDoc();
  const btn = setRunButton(doc.createElement('button'), 'Start run');
  const [glyph, label] = btn.childNodes;
  setRunButton(btn, 'Checking…');
  assert.equal(btn.firstChild, glyph, 'the same icon node');
  assert.equal(btn.lastChild, label, 'the same label node');
  assertRunIcon(btn, 'Checking…');
  btn.append(' stray');
  setRunButton(btn, 'Start run');
  assert.equal(btn.childNodes.length, 2);
  assertRunIcon(btn, 'Start run');
});

test('icons: setRunButton recovers a button whose icon or label was wiped', () => {
  const doc = newDoc();
  const btn = setRunButton(doc.createElement('button'), 'Start');
  btn.textContent = 'Start';
  assertRunIcon(setRunButton(btn, 'Start 6 tries'), 'Start 6 tries');
  btn.lastChild.remove();
  assertRunIcon(setRunButton(btn, 'Start'), 'Start');
});

test('icons: run and play keep their stroked paths', () => {
  for (const name of ['run', 'play']) assert.equal(ICONS[name], '<path d="M8 5.5v13l10.5-6.5z"></path>', name);
});

// ---- T2: the static shells ----

const SHELLS = [
  ['new-run/new.html', '#start-btn', 'Start run', { allowHidden: true }],
  ['projects/projects.html', '.pd-new', 'New run'],
  ['runs/runs.html', '.rd-after', 'Run after'],
  ['runs/runs.html', '.hd-after', 'Run after'],
  ['workspace-map/workspaces.html', '.ws-rescan', 'Re-scan'],
  ['workspace-map/workspace-create.html', '#wiz-start-scan', 'Scan interconnections'],
];
const read = (path) => readFileSync(new URL(`../ui/public/${path}`, import.meta.url), 'utf8');
/** The first match in the document or in any of its templates, however deep. */
function find(root, sel) {
  const hit = root.querySelector(sel);
  if (hit) return hit;
  for (const t of root.querySelectorAll('template')) {
    const inner = find(t.content, sel);
    if (inner) return inner;
  }
  return null;
}
const painted = (el) => {
  const copy = el.cloneNode(true);
  copy.removeAttribute('id');
  return copy.outerHTML;
};

for (const [file, sel, label, opts] of SHELLS) {
  test(`shell ${file} ${sel} shows the run icon, as runIconHtml() writes it`, () => {
    const btn = find(new JSDOM(read(file)).window.document, sel);
    assertRunIcon(btn, label, opts);
    assert.equal(painted(btn.firstElementChild), runIconHtml());
  });
}

test('shell new-run/new.html: the Start glyph keeps its id, so schedule mode can still hide it', () => {
  const doc = new JSDOM(read('new-run/new.html')).window.document;
  const play = find(doc, '#start-btn-play');
  assert.ok(play && play.matches('[data-run-icon]'));
  assert.equal(play.parentElement.id, 'start-btn');
  assert.equal(find(doc, '#start-btn-clock').hasAttribute('hidden'), true);
});

test('shell new-run/new.html: the "Start run now" menu row leads with it; Schedule… has none', () => {
  const doc = new JSDOM(read('new-run/new.html')).window.document;
  const now = find(doc, '#start-menu-now');
  assert.equal(painted(now.firstElementChild), runIconHtml());
  assert.equal(now.children[1].tagName, 'B');
  assert.equal(now.children[1].textContent, 'Start run now');
  assert.equal(find(doc, '#start-menu-schedule').querySelector('[data-run-icon]'), null);
});

// jsdom lays nothing out, so the two rules that would break "the same size and place" are read from the CSS.
test('css: the Start run now row puts its icon beside the label, not above it', () => {
  const body = (sel) => styleRules().filter((r) => r.sel === sel).map((r) => r.body.trim()).join('');
  assert.match(body('.btn-split-menu .menu-item:has(> .run-ic)'), /^display:grid;grid-template-columns:auto minmax\(0,1fr\);/);
  assert.equal(body('.btn-split-menu .menu-item > .run-ic ~ *'), 'grid-column:2;');
});

test('css: the controls that are not a .btn space the icon from the label', () => {
  const rule = styleRules().find((r) => r.sel === ':is(.chat-home-preset,.ask-card-open-np,.rd-prs-link) > .run-ic');
  assert.equal(rule?.body.trim(), 'margin-inline-end:6px;vertical-align:middle;');
});

// ---- T3: the inventory ----

const PUBLIC = new URL('../ui/public/', import.meta.url);
const sources = readdirSync(PUBLIC, { recursive: true }).map((p) => String(p).replaceAll('\\', '/'))
  .filter((p) => /\.(mjs|js|html)$/.test(p) && !p.startsWith('vendor/'));

test('inventory: the filled play glyph is written in icons.mjs only', () => {
  assert.ok(sources.includes('icons.mjs') && sources.includes('new-run/new.html'), 'the scan reaches the sources');
  const copies = sources.filter((file) => file !== 'icons.mjs').flatMap((file) => {
    let text = read(file);
    // A static shell cannot call the helper: its exact copy of runIconHtml() is the one other way to write it.
    if (file.endsWith('.html')) text = text.replaceAll(' id="start-btn-play"', '').replaceAll(runIconHtml(), '');
    return Array(text.split(RUN_PATH).length - 1).fill(file);
  });
  // The one other copy is playIcon(), the clarify Submit and "Accept & run": both continue a run, so #1706 leaves them as they are.
  assert.equal(copies.length, 1, copies.join(', '));
});

// ---- a button a page repaints in place ----

test('Fix conflicts in the row that needs you leads with one run icon, however often the row repaints', async () => {
  const baseCheck = { status: 'conflicts', base: 'feat/log-ux', fileCount: 1, files: ['a.js'], at: new Date().toISOString() };
  const conflicting = { ...DETAIL, state: { ...DETAIL.state, branch: { ...DETAIL.state.branch, baseCheck } } };
  const pr = { number: 7, state: 'OPEN', url: 'https://github.com/acme/web/pull/7', mergeable: 'CONFLICTING' };
  const rows = [['a branch in conflict with its base', 'base-pipeline', { ...ROW }, conflicting], ['a pull request in conflict', 'fix-conflicts', { ...ROW, pr }, DETAIL]];
  const arms = (url, opts, box) => (url.startsWith('/api/pr/checks') ? ok({ checks: null, mergeable: pr.mergeable, base: 'main', status: null, watch: { watching: false, status: 'idle' } })
    : url.endsWith('/api/history') ? ok({ pipelines: box.rows.map((r) => ({ ...r })), ghAvailable: true }) : null);
  await checkRows(rows.map(([name, act, row, detail]) => ({ name, run: async () => {
    const ctx = await detailOn(app).detail({ rows: [row], detail, arms });
    await deliverRows(ctx, [row]);                             // the shared app may still hold the row before this one
    await openDetail(ctx, '');
    const button = () => app.document.querySelector(`#hist-detail .rov-lead > .rov-need [data-act="${act}"]`);
    const first = button();
    assertRunIcon(first, 'Fix conflicts');
    await deliverRows(ctx, [{ ...row, title: 'Renamed' }]);
    assert.equal(button(), first, 'the repaint keeps the button');
    assertRunIcon(button(), 'Fix conflicts');
  } })));
});
