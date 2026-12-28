import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { keyframeNames, styleRules, zIndexOf } from './helpers/css-rules.mjs';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { checkRows } from './helpers/rows.mjs';
import { closeBranchTree, openBranchTree } from '../ui/public/chat/branch-tree.mjs';
import { openGroupPicker } from '../ui/public/group-picker.mjs';
import { openLabelPicker } from '../ui/public/label-picker.mjs';
import { openTagPicker } from '../ui/public/tag-picker.mjs';
import { openDimensionPicker } from '../ui/public/cost-dimension-picker.mjs';
import { createMoveSelect } from '../ui/public/marketplace/move-select.mjs';
import { openProjectsPopover } from '../ui/public/marketplace/projects-popover.mjs';
import { renderTimelinePopover } from '../ui/public/team-metrics-timeline.mjs';
import { createPinpoint } from '../ui/public/pinpoint.mjs';
import { createArtifactBrowser } from '../ui/public/artifacts/browser.mjs';
import { createOverview } from '../ui/public/tool-overview.mjs';

const RULES = styleRules();
const ROOT = RULES.find((r) => r.sel === ':root').body;
const bodyOf = (sel) => RULES.filter((r) => r.sel === sel && !r.media).map((r) => r.body).join(';');

const LAYERS = [...ROOT.matchAll(/(--z-[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], Number(m[2])]);

test('the eight layers go up, each ten or more over the one before, so a step of 1 to 9 stays under the next', () => {
  assert.deepEqual(LAYERS.map(([name]) => name),
    ['--z-sticky', '--z-float', '--z-panel', '--z-nav', '--z-modal', '--z-popup', '--z-tip', '--z-top']);
  LAYERS.reduce((below, [name, n]) => { assert.ok(n - below >= 10, `${name}: ${n} over ${below}`); return n; }, 0);
});

test('a z-index is a small number inside its own box, or a layer with a step of 1 to 9: no number of 10 or more', () => {
  const names = new Set(LAYERS.map(([name]) => name));
  const ok = (value) => {
    if (/^-?\d$/.test(value)) return true;
    const m = /^(?:var\((--[\w-]+)\)|calc\(var\((--[\w-]+)\) \+ [1-9]\))$/.exec(value);
    return !!m && names.has(m[1] || m[2]);
  };
  const all = RULES.flatMap((r) => [...r.body.matchAll(/(?:^|[;\s])z-index\s*:\s*([^;]+)/g)]
    .map((m) => ({ where: `${r.media} ${r.sel}`.trim(), value: m[1].replace(/!important/, '').trim() })));
  assert.ok(all.length > 100, 'the sheet was read');
  assert.deepEqual(all.filter((d) => !ok(d.value)).map((d) => `${d.where}: ${d.value}`), []);
});

const trackDom = useDomRelease(afterEach);
function page() {
  const { window } = trackDom(new JSDOM('<!doctype html><body><button id="a" type="button">Open</button><div id="host"></div></body>',
    { url: 'http://localhost/', pretendToBeVisual: true }));
  const doc = window.document;
  return { window, doc, anchor: doc.getElementById('a'), host: doc.getElementById('host') };
}
const classes = (el) => [...el.classList];

test('.pop is the place of a popup: fixed, in the popup layer, never wider than the window', () => {
  assert.match(bodyOf('.pop'), /position:fixed/);
  assert.equal(zIndexOf(bodyOf('.pop')), zIndexOf('var(--z-popup)'));
  assert.match(bodyOf('.pop'), /max-width:calc\(100vw - 16px\)/);
});

test('the Versions and Tests pages of a workflow cover the canvas and its overlay, and never the top bars that lead out of them', () => {
  const pageLayer = zIndexOf(bodyOf('.wfv-versions'));
  assert.ok(pageLayer > zIndexOf(bodyOf('.wfv-overlay')), 'over the canvas overlay');
  assert.ok(pageLayer < zIndexOf(bodyOf('.wfv-float')), 'under the floating bars');
});

test('every picker wears the shared box and place, so none can lose them alone', () => checkRows([
  ['the source branches', ({ doc, anchor }) => openBranchTree({ doc, anchor, onPick() {} }).el, 'rpc-tree-pop'],
  ['the groups', ({ doc, anchor }) => openGroupPicker({ doc, anchor, groups: [], onPick() {}, onCreate() {}, onNew() {} }).el, 'group-picker'],
  ['the labels', ({ doc, anchor }) => openLabelPicker({ doc, anchor }).el, 'label-picker'],
  ['the tags', ({ doc, anchor }) => { openTagPicker({ doc, anchor, groups: [], onSetKey() {}, onToggleLabel() {} }); return doc.querySelector('.tag-picker'); }, 'label-picker'],
  ['the cost keys', ({ doc, anchor }) => openDimensionPicker({ doc, anchor, options: [], title: 'Allocate by', onPick() {} }).el, 'cr-picker'],
  ['the ticket statuses', ({ doc, host }) => {
    const ms = createMoveSelect({ doc, project: 'CRM' });
    host.append(ms.el);
    ms.button.click();
    return doc.querySelector('.mk-tu-movepop');
  }, 'mk-tu-pop'],
  ['the ticket projects', ({ doc, anchor }) => openProjectsPopover({ doc, anchor, profileLabel: 'Acme', tracker: 'Jira', isPicked: () => false,
    pickedCount: () => 0, loadProjects: async () => [], onToggle() {} }).el, 'mk-tu-pop'],
].map(([name, open, own]) => ({ name, run() {
  const el = open(page());
  try { for (const c of ['menu', 'pop', own]) assert.ok(classes(el).includes(c), `.${c} in "${el.className}"`); } finally { closeBranchTree(); }
} }))));

test('a work item\'s card on the timeline has the place of a popup and its own box', () => {
  const item = { kind: 'run', status: 'done', title: 'Ship', project: 'api', actors: [], runs: [], prs: [], prKnown: true, activeMs: 0, costUsd: 0, first: 0 };
  const el = renderTimelinePopover(item, { doc: page().doc, now: 0 });
  assert.deepEqual([classes(el).includes('pop'), classes(el).includes('tl-pop'), classes(el).includes('menu')], [true, true, false]);
});

test('Pinpoint\'s More rows are menu rows', async () => {
  const { window, doc, host } = page();
  const box = (left, right) => ({ left, right, width: right - left, top: 0, bottom: 40, height: 40, x: left, y: 0 });
  window.Element.prototype.getBoundingClientRect = () => box(0, 300);
  window.Range.prototype.getClientRects = () => [box(20, 80)];
  host.textContent = 'The middleware fails open.';
  const pp = createPinpoint({ doc, win: window, fetch: async () => new Response('') });
  pp.addSurface(host, { kind: 'chat', unit: () => host, draft() {}, send() {} });
  window.getSelection().selectAllChildren(host);
  doc.dispatchEvent(new window.Event('pointerup', { bubbles: true }));
  for (let i = 0; i < 100 && !doc.querySelector('.pp-bar'); i += 1) await new Promise((r) => { setTimeout(r, 10); });
  doc.querySelector('.pp-bar [data-k="more"]').click();
  const rows = [...doc.querySelectorAll('.pp-more [role="menuitem"]')];
  assert.ok(rows.length > 0);
  for (const r of rows) assert.ok(r.matches('.menu-item.pp-mi'), r.className);
  pp.destroy();
});

test('a folder of files is a row button', () => {
  const { doc, host } = page();
  createArtifactBrowser({ doc, host, artifacts: [{ kind: 'plan', relPath: 'plan.md', nodeId: 'n_plan', cycle: 1, bytes: 10 }] });
  const folders = [...host.querySelectorAll('.afb-folder')];
  assert.ok(folders.length > 0);
  for (const f of folders) assert.ok(f.matches('button.row-btn'), f.className);
});

test('an Overview row is a row button when it opens something, and plain text when it does not', async () => {
  const { window, doc, host } = page();
  const ov = createOverview({ doc, win: window, source: () => [{ id: 'runs', label: 'Runs', rows: () => [
    { key: 'link', text: 'A page', href: 'https://example.com/' }, { key: 'press', text: 'A run', open() {} }, { key: 'text', text: 'A fact' }] }] });
  ov.mount(host, { project: 'p' });
  for (let i = 0; i < 100 && !host.querySelector('.tov-row'); i += 1) await new Promise((r) => { setTimeout(r, 0); });
  assert.deepEqual([...host.querySelectorAll('.tov-row')].map((r) => [r.tagName, r.classList.contains('row-btn')]),
    [['A', true], ['BUTTON', true], ['SPAN', false]]);
  ov.unmount();
});

test('the editor, the diff and the artifact viewer share every colour of highlighted code', () => {
  const rules = RULES.filter((r) => r.sel.includes('.hljs-'));
  assert.ok(rules.length >= 6, 'the colours were read');
  for (const r of rules) for (const host of ['.code-editor', '.hd-diff-pane', '.apv-code']) assert.ok(r.sel.split(' ')[0].includes(host), `${host} in ${r.sel}`);
});

test('a graph that is being moved shows the grabbing hand over everything in it, by one rule for every host', () => {
  assert.deepEqual(RULES.filter((r) => r.sel.includes('.panning')).map((r) => [r.sel, r.body.trim()]),
    [['.gv-stage.panning,.gv-stage.panning *', 'cursor:grabbing !important;']]);
});

test('every animation names keyframes the sheet has: one shared by two files must outlive a change in either', () => {
  const known = keyframeNames();
  const all = RULES.flatMap((r) => [...r.body.matchAll(/(?:^|[;\s])animation(?:-name)?\s*:\s*([^;]+)/g)]
    .flatMap((m) => m[1].replace(/\([^)]*\)/g, '').split(',').map((one) => ({ sel: r.sel, one: one.trim() }))));
  assert.ok(all.length > 100, 'the animations were read');
  assert.deepEqual(all.filter(({ one }) => !one.split(/\s+/).some((word) => word === 'none' || known.has(word))).map(({ sel, one }) => `${sel}: ${one}`), []);
});

test('a dark tick and dash have the colour --on-ink has in the dark, a light one its light colour', () => {
  const [, light, dark] = /--on-ink:light-dark\((#[0-9a-f]{3,6}),(#[0-9a-f]{3,6})\)/i.exec(ROOT);
  const long = (hex) => (hex.length === 4 ? hex.replace(/[0-9a-f]/gi, '$&$&') : hex).toLowerCase();
  let seen = 0;
  for (const r of RULES) {
    if (r.media.includes('@media print')) continue;
    const isDark = r.sel.includes('[data-theme="dark"]') || r.media.includes('prefers-color-scheme:dark');
    for (const m of r.body.matchAll(/--tick(?:-dash)?:url\("[^"]*?stroke='%23([0-9a-f]+)'/gi)) {
      seen += 1;
      assert.equal(long(`#${m[1]}`), long(isDark ? dark : light), `${r.media} ${r.sel}`.trim());
    }
  }
  assert.equal(seen, 6, 'the tick and the dash of the light, the chosen dark and the system dark rule');
});

test('the Projects list and an open project page have no transform once they stand still, so the tour can lift a control over its scrim', () => {
  const css = RULES.filter((r) => !r.media && r.sel.includes('.proj-s')).map((r) => `${r.sel}{${r.body}}`).join('\n');
  const { window } = new JSDOM(`<style>${css}</style><div class="proj-shell"><div class="proj-screen proj-screen-list"></div><div class="proj-screen proj-screen-detail"></div></div>`);
  const [shell, list, detail] = ['.proj-shell', '.proj-screen-list', '.proj-screen-detail'].map((sel) => window.document.querySelector(sel));
  const transforms = () => [list, detail].map((n) => window.getComputedStyle(n).transform);
  assert.deepEqual(transforms(), ['none', 'translateX(100%)']);
  shell.classList.add('detail-open');
  assert.deepEqual(transforms(), ['translateX(-100%)', 'none']);
  window.close();
});
