// test/ui-shape-feature-view.test.mjs — Shaper s3: the feature's head-less view (the Plans tab and the group page's
// Overview) over featureCardModel: the open step, step log, the Ship card and the controls; featureHeadline. The run
// model owns the head, status line and member rows (the bundle merge, D12).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { featureHeadline, renderFeature, renderFeatureRequirements, paintFeatureDecisions } from '../ui/public/shape/feature-view.mjs';
import * as FeatureView from '../ui/public/shape/feature-view.mjs';
import { setShipDialogOpener, renderShipCard } from '../ui/public/shape/ship-card.mjs';
import { checkMark } from '../ui/public/shape/check-row.mjs';
import { shipLedger, careOutcome } from '../src/shared/shape/ship-ledger.mjs';
import { requirementStatus } from '../src/shared/shape/req-status.mjs';
import { featureFocusOf, focusFeatureControl } from '../ui/public/shape/feature-actions.mjs';
import { closeMenus } from '../ui/public/workflows/menu.mjs';

const doc = new JSDOM('<!doctype html><body></body>').window.document;
const flush = () => new Promise((r) => setTimeout(r, 0));

const slice = (index, state, o = {}) => ({ index, title: `Slice ${index} title`, state, pipelineId: null, runId: null, pr: null, ...o });
const feature = (o = {}) => ({
  id: 'f1', title: 'Add billing', status: 'active', total: 3, done: 1, approveEach: true, open: true, halted: null,
  slices: [slice(1, 'done', { pipelineId: 'p1' }), slice(2, 'running', { pipelineId: 'p2' }), slice(3, 'planned')], ...o,
});
const deps = (o = {}) => ({
  acts: [], opened: [], runs: [],
  act(action, body, opts) { this.acts.push({ action, body, opts }); return Promise.resolve({ ok: true }); },
  openSlice(s) { this.opened.push(s); },
  openRun(r) { this.runs.push(r); },
  confirm: async () => true,
  ...o,
});
const mount = (f, d = deps()) => { const el = renderFeature(doc, f, d); doc.body.replaceChildren(el); return { el, d }; };
const q = (el, sel) => el.querySelector(sel);
const halted = (state, index = 2, waiting = []) => feature({
  halted: { index, state, waiting },
  slices: [slice(1, 'done', { pipelineId: 'p1' }), slice(2, state, { pipelineId: 'p2' }), slice(3, 'planned')],
});

test('featureHeadline: active, done, canceled, replanned', () => {
  assert.equal(featureHeadline(feature()), '1 of 3 slices done');
  assert.equal(featureHeadline(feature({ status: 'done', done: 3 })), 'All 3 slices done');
  assert.equal(featureHeadline(feature({ status: 'canceled', done: 1 })), 'Canceled · 1 of 3 slices done');
  assert.equal(featureHeadline(feature({ status: 'replanned' })), 'Re-planned');
  assert.equal(featureHeadline(feature({ status: 'replanning' })), 'Re-planned');
});

test('featureHeadline: halted states, one or several waiting', () => {
  assert.equal(featureHeadline(halted('stopped', 2, [3])), 'Slice 2 stopped · slice 3 waiting');
  assert.equal(featureHeadline(halted('error', 2, [3, 4, 5])), 'Slice 2 stopped · slices 3–5 waiting');
  assert.equal(featureHeadline(halted('paused', 2, [3])), 'Slice 2 paused · slice 3 waiting');
  assert.equal(featureHeadline(halted('failed', 1, [])), 'Slice 1 could not start');
  assert.equal(featureHeadline(halted('missed', 2, [3])), 'Slice 2 did not start · slice 3 waiting');
  assert.equal(featureHeadline(halted('canceled', 2, [])), 'Slice 2 did not start');
});

test('the section carries the feature id', () => {
  const { el } = mount(feature());
  assert.equal(el.dataset.feature, 'f1');
  assert.ok(!el.classList.contains('is-halted'));
});


const PAGE = () => ({ ...feature(), status: 'active', total: 3, done: 1, approveEach: false, open: true, halted: null,
  slices: [
    { index: 1, title: 'Store tags', state: 'done', pipelineId: 'p1', pr: { url: 'https://github.com/o/r/pull/1', number: 1, state: 'OPEN', draft: true } },
    { index: 2, title: 'Run tags', state: 'approval', pipelineId: 'p2', runId: 'r2', pr: null },
    { index: 3, title: 'Cost report', state: 'planned', pipelineId: null, pr: null } ] });
// The inline plan card stands in for the -2-chat card: Approve plan / Ask for changes / Full plan / ⋯.
const cardAsk = (slot) => {
  for (const t of ['Approve plan', 'Ask for changes', 'Full plan', '⋯']) {
    const b = doc.createElement('button'); b.type = 'button'; b.textContent = t; slot.appendChild(b);
  }
};
const menuLabels = () => [...doc.querySelectorAll('.wfv-menu .wfv-menu-item')].map((b) => b.textContent);

const mounted = [];
const PLANS = (o = {}) => deps({ runsOpen: false, openPlan() {}, pause: async () => null, stop() {}, snapOf: () => null, ...o });
const GROUP = (o = {}) => PLANS({ runsOpen: true, mountAsk: (slot, step) => { mounted.push(step); cardAsk(slot); }, ...o });
const openMore = (el) => { closeMenus(); el.querySelector('[data-act="feature-more"]').click(); const l = menuLabels(); closeMenus(); return l; };
const look = (el) => ({
  log: [...el.querySelectorAll('.chat-rc-log-text')].map((n) => n.textContent),
  buttons: [...el.querySelectorAll('.shape-feature-actions > button')].map((b) => b.textContent || b.getAttribute('aria-label')),
});

test('the Plans tab and the group page render the same card with the same ⋯ items; only the step differs', () => {
  const f = feature({ slices: [slice(1, 'done'), slice(2, 'running', { pipelineId: 'p2', runId: 'r2' }), slice(3, 'planned')], originPipelineId: 'p0', log: [], ask: null });
  const { el: plans } = mount(f, PLANS());
  const a = look(plans);
  const menuA = openMore(plans);
  const { el: page } = mount(f, GROUP());
  assert.deepEqual(look(page), a);
  assert.deepEqual(openMore(page), menuA);
  assert.deepEqual(menuA, ['Re-plan the rest', 'Cancel the rest', 'Ask before each run', 'Open the plan']);
});

test('Plans tab and group page draw the same held row, once', () => {
  const f = feature({ slices: [slice(1, 'done', { pipelineId: 'p1' }), slice(2, 'held', { ticketId: 't2' }), slice(3, 'planned')],
    held: { index: 2, ticketId: 't2' }, originPipelineId: 'p0', log: [], ask: null });
  const row = (el) => {
    const r = el.querySelectorAll('.shape-feature-held');
    assert.equal(r.length, 1);
    return { text: r[0].textContent, start: el.querySelectorAll('[data-act="feature-start"]').length,
      needs: el.textContent.split('Needs you').length - 1, why: el.textContent.split('for you to start').length - 1 };
  };
  const { el: plans } = mount(f, PLANS());
  const a = row(plans);
  assert.deepEqual(a, { text: 'Needs youRun 2 waits for you to startStart now', start: 1, needs: 1, why: 1 });
  const { el: page } = mount(f, GROUP({ inGroup: true, omit: ['start-now', 'cancel'] }));
  assert.deepEqual(row(page), a);
  assert.equal(page.querySelector('[data-act="feature-more"]'), null, 'the group page header owns ⋯');
});

test('group page: the open step (server pointer) mounts in the card; the Plans tab mounts none', () => {
  mounted.length = 0;
  const f = feature({ slices: [slice(1, 'done'), slice(2, 'approval', { pipelineId: 'p2' })], originPipelineId: 'p0', log: [],
    ask: { index: 2, runId: 'r2', pipelineId: 'p2', id: 'q2', kind: 'plan' } });
  const { el: page } = mount(f, GROUP());
  assert.equal(mounted.length, 1);
  assert.equal(mounted[0].pipelineId, 'p2');
  assert.ok(page.querySelector('.shape-feature-ask'));
  mounted.length = 0;
  assert.equal(mount(f, PLANS()).el.querySelector('.shape-feature-ask'), null);
  assert.equal(mounted.length, 0);
});

test('halted: Resume · Re-plan the rest · ⋯; Resume acts', async () => {
  const f = { ...halted('error', 2, [3]), originPipelineId: 'p0', log: [], ask: null };
  const { el, d } = mount(f, PLANS());
  assert.deepEqual(look(el).buttons, ['Resume', 'Re-plan the rest', 'More actions']);
  el.querySelector('[data-act="feature-resume"]').click();
  await flush();
  assert.equal(d.acts[0].action, 'resume');
});

test('the re-planned banner names the successor, above the log', () => {
  const f = feature({ replanOf: 'feat_old', slices: [slice(1, 'running', { pipelineId: 'p1' })], total: 1, done: 0, originPipelineId: 'p0', log: [], ask: null });
  const { el } = mount(f, GROUP());
  assert.equal(el.querySelector('.shape-feature-replanned').textContent, 'Re-planned: the runs below replace the earlier outline');
  assert.ok(el.querySelector('.shape-feature-replanned').compareDocumentPosition(el.querySelector('.shape-feature-log')) & 4);
});

test('scan: one renderer, no summary/full/page mode branch in feature-view.mjs or app.js', () => {
  const src = readFileSync(new URL('../ui/public/shape/feature-view.mjs', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../ui/public/app.js', import.meta.url), 'utf8');
  // `h('summary', …)` is the Runs <details> summary element, not a mode.
  assert.doesNotMatch(src, /renderFeatureSummary|featureSummaryLine|featureWhere|deps\.page|(?<!h\()'(summary|full|page)'/);
  assert.doesNotMatch(app, /__shapeMode|renderFeatureSummary|featureWhere|mode: '(summary|full|page)'/);
});

test('the Ship card: the waiting line until every run is done, no buttons; the ready card without Not now opens the Create PR dialog', async () => {
  const wait = mount(PAGE(), PLANS()).el;
  assert.equal(wait.querySelector('[data-ship-card="waiting"]').textContent, 'Ship card comes when all 3 runs are done, here and in the chat.');
  assert.equal(wait.querySelectorAll('button[data-act^="ship-"]').length, 0);
  assert.equal(mount({ ...PAGE(), status: 'canceled' }, PLANS()).el.querySelector('[data-ship-card]'), null, 'canceled: nothing');
  const done = { ...PAGE(), status: 'done', done: 3, slices: PAGE().slices.map((s) => ({ ...s, state: 'done' })),
    ship: { ready: true, mode: null, suggested: 'one', linesAdded: 840, linesRemoved: 120, files: 12, prUrl: null, hint: null, result: null } };
  const opened = [];
  setShipDialogOpener((id) => { opened.push(id); });
  const { el, d } = mount(done, PLANS());
  const btns = [...el.querySelectorAll('[data-ship-card="ready"] button[data-act^="ship-"]')];
  assert.deepEqual(btns.map((b) => b.textContent), ['Create PR'], 'no Not now on the group page');
  assert.ok(el.querySelector('[data-act="ship-create"]').classList.contains('btn-primary'));
  assert.equal([...el.querySelectorAll('button')].filter((b) => /Stacked PRs|One PR/.test(b.textContent)).length, 0);
  assert.equal(el.querySelector('.ask-shipcard-stats').textContent, '3 runs · 12 files · +840 \u2212120');
  assert.match(el.querySelector('.ask-shipcard-why').textContent, /840 lines: one PR is easier to review/);
  const acts = d.acts.length;
  el.querySelector('[data-act="ship-create"]').click(); await flush();
  assert.deepEqual(opened, [done.id]);
  assert.equal(d.acts.length, acts, 'the card posts nothing: the dialog does');
  setShipDialogOpener(null);
});

test('Shaper requirements s3: the feature page\'s ledger saves its marks through saveAcceptance (PUT acceptance)', async () => {
  const acceptance = { agreed: [{ id: 'R-po-1', text: 'Export' }], entries: [], covered: [] };
  const done = { ...PAGE(), status: 'done', done: 3, slices: PAGE().slices.map((s) => ({ ...s, state: 'done' })),
    ship: { ready: true, mode: null, suggested: 'one', linesAdded: 1, linesRemoved: 0, files: 1, prUrl: null, hint: null, result: null, acceptance } };
  const calls = [];
  const was = globalThis.fetch;
  globalThis.fetch = async (url, o) => { calls.push([url, o.method, JSON.parse(o.body)]); return { ok: true, status: 200, json: async () => ({ acceptance: { ...acceptance, entries: [{ id: 'R-po-1', mark: 'met' }] } }) }; };
  try {
    const { el } = mount(done, PLANS());
    assert.equal(el.querySelector('[data-act="ship-create"]').disabled, true);
    el.querySelector('[data-act="ship-mark-R-po-1-met"]').click(); await flush(); await flush();
    assert.deepEqual(calls, [[`/api/shape/features/${done.id}/acceptance`, 'PUT', { entries: [{ id: 'R-po-1', mark: 'met' }] }]]);
    assert.equal(el.querySelector('[data-act="ship-create"]').disabled, false);
  } finally { globalThis.fetch = was; }
});

test('the Ship card once shipped: As stacked PRs with View PR on the last run\'s PR', () => {
  const done = { ...PAGE(), status: 'done', done: 3, slices: PAGE().slices.map((s) => ({ ...s, state: 'done', pr: s.pr && { ...s.pr, draft: false } })) };
  const shipped = mount({ ...done, ship: { ready: false, mode: 'stacked', prUrl: null, lastPrUrl: 'https://github.com/o/r/pull/2',
    result: { mode: 'stacked', prUrl: 'https://github.com/o/r/pull/2', closed: 0, release: null } } }, PLANS()).el;
  assert.match(shipped.querySelector('.ask-shipcard-done').textContent, /^As stacked PRs · View PR$/);
  assert.equal(shipped.querySelector('.ask-shipcard-pr').getAttribute('href'), 'https://github.com/o/r/pull/2');
  assert.equal(shipped.querySelectorAll('button[data-act^="ship-"]').length, 0);
});

test('a Ship as failure shows its error on a done feature', () => {
  const done = { ...PAGE(), status: 'done', done: 3, slices: PAGE().slices.map((s) => ({ ...s, state: 'done', pr: s.pr && { ...s.pr, draft: false } })),
    ship: { ready: true, mode: null, suggested: 'stacked', linesAdded: 2000, prUrl: null } };
  const { el } = mount(done, PLANS({ error: 'could not mark slice 2\'s PR ready' }));
  assert.equal(el.querySelector('.shape-feature-err').hidden, false);
  assert.equal(el.querySelector('.shape-feature-actions').hidden, false, 'no controls, but the error line shows');
  assert.match(el.querySelector('.ask-shipcard-why').textContent, /2000 lines: stacked PRs keep each review small/);
});

test('the merge (D10, D12): omit drops what the host\'s model footer shows; no pause/stop deps, no Pause/Stop; no head, status, runs or members', () => {
  const f = { ...halted('error', 2, [3]), originPipelineId: 'p0', log: [], ask: null };
  const { el: omitted } = mount(f, PLANS({ omit: ['resume'] }));
  assert.equal(omitted.querySelector('[data-act="feature-resume"]'), null);
  assert.ok(omitted.querySelector('[data-act="feature-replan"]'), 'Re-plan the rest is Shaper\'s alone');
  const running = feature({ slices: [slice(1, 'done'), slice(2, 'running', { pipelineId: 'p2', runId: 'r2' }), slice(3, 'planned')], originPipelineId: 'p0', log: [], ask: null });
  const { el } = mount(running, deps({ openPlan() {}, snapOf: () => null }));
  assert.equal(el.querySelector('[data-act="feature-pause"]'), null);
  assert.equal(el.querySelector('[data-act="feature-stop"]'), null);
  assert.equal(el.querySelectorAll('.shape-feature-head, .shape-feature-status, .shape-feature-runs, ol.chat-rc-members').length, 0);
});

test('run 4 D17: on the group page the view has no merge-order line and no ⋯; elsewhere it keeps both', () => {
  const f = { id: 'f1', title: 'Add billing', status: 'active', total: 2, done: 0, approveEach: false, open: true, halted: null,
    slices: [1, 2].map((index) => ({ index, title: `S${index}`, state: 'queued', pipelineId: `p${index}`, pr: null })), ship: {} };
  const d = { act: async () => ({ ok: true }), confirm: async () => true, openRun() {}, openPlan() {} };
  const inGroup = renderFeature(doc, f, { ...d, inGroup: true });
  assert.equal(inGroup.querySelector('.shape-feature-order'), null);
  assert.equal(inGroup.querySelector('[data-act="feature-more"]'), null);
  const plans = renderFeature(doc, f, d);
  assert.ok(plans.querySelector('.shape-feature-order'));
  assert.ok(plans.querySelector('[data-act="feature-more"]'));
});

const SR_WAIT = () => ({ confirmed: [{ id: 'R-comp-4', text: 'EU only', role: 'compliance', roleLabel: 'Compliance', state: 'waiting', mark: null, reason: null, at: null }], owned: [],
  waiting: ['R-comp-4'], blocked: true, reason: 'Waiting for Compliance to confirm R-comp-4', met: { met: 0, total: 1 }, unmet: [],
  care: { choice: "Balanced · Worca's pick", outcome: null, line: '' }, base: 'main', order: [{ index: 1, pipelineId: 'p1', title: 'A', pr: null, onto: null }] });

test('D1: a marked feature\'s shipBlock renders the small-runs card and Met posts the confirm verb; unmarked unchanged', async () => {
  const sr = { confirmed: [{ id: 'R-comp-4', text: 'EU only', role: 'compliance', roleLabel: 'Compliance', state: 'waiting', mark: null, reason: null, at: null }], owned: [],
    waiting: ['R-comp-4'], blocked: true, reason: 'Waiting for Compliance to confirm R-comp-4', met: { met: 0, total: 1 },
    care: { choice: "Balanced · Worca's pick", outcome: null, line: '' }, base: 'main', order: [{ index: 1, pipelineId: 'p1', title: 'A', pr: null, onto: null }] };
  const ready = { ready: true, mode: null, smallRuns: sr };
  const { el } = mount(feature({ status: 'done', done: 3, ship: ready }));
  assert.ok(q(el, '[data-ship-card="ready"].is-small-runs'));
  const sent = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => { sent.push([url, JSON.parse(init.body)]); return { ok: true, json: async () => ({ smallRuns: { ...sr, blocked: false, waiting: [], reason: null } }) }; };
  try {
    q(el, '[data-act="ship-mark-R-comp-4-met"]').click();
    await flush(); await flush();
  } finally { globalThis.fetch = real; }
  assert.deepEqual(sent, [['/api/shape/features/f1/confirm', { id: 'R-comp-4', mark: 'met' }]]);
  const plain = mount(feature({ status: 'done', done: 3, ship: { ready: true, mode: null } })).el;
  assert.equal(q(plain, '.is-small-runs'), null);
  assert.ok(q(plain, '[data-ship-card="ready"]'));
  const waiting = mount(feature({ ship: { ready: false, mode: null, smallRuns: sr } })).el;
  assert.ok(q(waiting, '[data-ship-card="waiting"]'), 'a marked feature still waits for its runs');
});

test('a marked feature shipped as one PR: the page\'s Ship card shows 1 PR open, one PR row and one PR holding every run', () => {
  const order = [1, 2, 3].map((i) => ({ index: i, pipelineId: `p${i}`, title: `Slice ${i} title`, pr: { number: 40, url: 'https://x/pull/40' }, onto: null }));
  const smallRuns = { ...SR_WAIT(), confirmed: [], waiting: [], blocked: false, reason: null, order };
  const shipped = (mode) => mount(feature({ status: 'done', done: 3, ship: { ready: false, mode, smallRuns } })).el;
  const el = shipped('one');
  assert.equal(el.querySelector('.ask-shipcard-done').textContent, '1 PR open');
  assert.equal(el.querySelector('.ask-shipcard-stats').textContent, 'one PR holding every run');
  assert.equal(el.querySelectorAll('.ask-shipcard-prs .plan-check-row').length, 1);
  assert.equal(shipped('stacked').querySelectorAll('.ask-shipcard-prs .plan-check-row').length, 3, 'stacked counts as today');
});

test('D1: on the feature page, Not met with a typed reason and Enter posts the mark and the reason', async () => {
  const sr = SR_WAIT();
  const { el } = mount(feature({ status: 'done', done: 3, ship: { ready: true, mode: null, smallRuns: sr } }));
  const sent = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => { sent.push([url, JSON.parse(init.body)]); return { ok: true, json: async () => ({ smallRuns: { ...sr, blocked: false, waiting: [], reason: null } }) }; };
  try {
    q(el, '[data-act="ship-mark-R-comp-4-not-met"]').click();
    const input = q(doc.body, '[data-act="ship-mark-R-comp-4-text"]');
    input.value = 'Legal has not signed';
    input.dispatchEvent(new doc.defaultView.Event('input'));
    input.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', { key: 'Enter' }));
    await flush(); await flush();
  } finally { globalThis.fetch = real; }
  assert.deepEqual(sent, [['/api/shape/features/f1/confirm', { id: 'R-comp-4', mark: 'not-met', reason: 'Legal has not signed' }]]);
});

test('D1 (R-fit-4): a page repaint while a mark is in flight keeps the focus in the row, on its Change (featureFocusOf, blur on disable)', async () => {
  doc.documentElement.dataset.flags = 'shaperSmallRuns';
  const win = doc.defaultView;
  const proto = win.HTMLButtonElement.prototype;
  const desc = Object.getOwnPropertyDescriptor(proto, 'disabled');
  Object.defineProperty(proto, 'disabled', { configurable: true, get() { return desc.get.call(this); }, set(v) { if (v) this.blur(); desc.set.call(this, v); } });
  const real = globalThis.fetch;
  let release;
  globalThis.fetch = () => new Promise((r) => { release = r; });
  const host = doc.createElement('div');
  doc.body.replaceChildren(host);
  const f = (sr) => feature({ id: 'f_focus', status: 'done', done: 3, ship: { ready: true, mode: null, smallRuns: sr } });
  try {
    host.replaceChildren(renderFeature(doc, f(SR_WAIT()), deps()));
    const met = q(host, '[data-act="ship-mark-R-comp-4-met"]');
    met.focus(); met.click();
    assert.equal(doc.activeElement, doc.body, 'Chromium blurred the disabled button');
    // The confirm route broadcasts before it answers: app.js paintShapeFeature rebuilds the page.
    const after = { ...SR_WAIT(), blocked: false, waiting: [], reason: null,
      confirmed: [{ ...SR_WAIT().confirmed[0], state: 'confirmed', mark: 'met', at: '2026-11-22T16:55:00.000Z' }] };
    const act = featureFocusOf(doc, host);
    host.replaceChildren(renderFeature(doc, f(after), deps()));
    focusFeatureControl(host, act);
    const fresh = q(host, '[data-act="ship-mark-R-comp-4-change"]');
    assert.ok(fresh, 'the repainted row is marked: it reads Met by you with Change');
    assert.ok(fresh.closest('.ask-shipcard-mark').textContent.includes('Met by you'));
    assert.equal(doc.activeElement, fresh);
    release({ ok: true, json: async () => ({ smallRuns: after }) });
    await flush(); await flush();
    assert.equal(doc.activeElement, fresh, 'the late answer keeps it there');
  } finally {
    globalThis.fetch = real;
    Object.defineProperty(proto, 'disabled', desc);
    delete doc.documentElement.dataset.flags;
  }
});

// Run 12: both places renderFeature mounts the Ship card pass the lead's wording to it.
test('the feature page\'s Ship card takes the lead\'s wording: plain drops the id column, technical keeps it (Ship first or last)', () => {
  doc.documentElement.dataset.flags = 'shaperSmallRuns';
  try {
    for (const shipFirst of [false, true]) {
      for (const plain of [true, false]) {
        const f = feature({ id: `f_plain_${shipFirst}_${plain}`, status: 'done', done: 3, ship: { ready: true, mode: null, smallRuns: SR_WAIT() } });
        const { el } = mount(f, { ...deps(), shipFirst, plain });
        const list = el.querySelector('[data-ship-card] .ask-shipcard-confirmed');
        assert.ok(list, `shipFirst ${shipFirst}: the To mark list`);
        assert.equal(list.classList.contains('is-plain'), plain, `shipFirst ${shipFirst}, plain ${plain}`);
        assert.equal(!!list.querySelector('.plan-check-id'), !plain, `shipFirst ${shipFirst}, plain ${plain}: the id column`);
      }
    }
  } finally { delete doc.documentElement.dataset.flags; }
});

// ---- Shaper small runs D3: the feature page's Requirements (one fold per role) and Decisions ----
const D3_AGREED = [
  { id: 'R-po-1', text: 'People see it' }, { id: 'R-po-2', text: 'People\nexport   it' }, { id: 'R-po-3', text: 'People pin it' },
  { id: 'R-po-4', text: 'People share it' }, { id: 'R-comp-1', text: 'A signed copy is kept' },
];
const D3_KINDS = [{ id: 'R-po-1', kind: 'owned', run: 2 }, { id: 'R-po-2', kind: 'owned', run: 3 }, { id: 'R-po-3', kind: 'owned', run: 4 },
  { id: 'R-po-4', kind: 'owned', run: 2 }, { id: 'R-comp-1', kind: 'confirmed', role: 'compliance' }];
const D3_RUNS = (s3 = 'running') => [{ index: 1, state: 'done' }, { index: 2, state: 'done' }, { index: 3, state: s3 }, { index: 4, state: 'planned' }, { index: 5, state: 'running' }];
const D3_RERUNS = [{ id: 'R-po-4', run: 5, why: 'change', at: '2026-11-21T10:00:00Z' }];
const d3Feature = ({ acceptance = [], runs = D3_RUNS(), log = null, figures = null } = {}) => {
  const sr = shipLedger({ agreed: D3_AGREED, kinds: D3_KINDS, acceptance, runs, reruns: D3_RERUNS });
  const care = careOutcome({ position: 'balanced', chosenBy: 'worca', worcaPick: 'balanced' }, figures, sr.met);
  return feature({ id: 'f_d3', requirementKinds: D3_KINDS,
    log: log || [{ key: 'outline', run: null, text: 'Split into 4 runs', detail: ['Run 2 · Export'] }, { key: 'r2-plan', run: 2, text: 'Plan approved', detail: [] }],
    ship: { ready: false, mode: null, smallRuns: { ...sr, care, base: 'main', order: [] } } });
};
const runHref = (n) => (n === 4 ? null : `#running/r${n}`);
const reqs = (f = d3Feature()) => { const el = renderFeatureRequirements(doc, f, { runHref }); doc.body.replaceChildren(el); return el; };
const rowsOf = (el) => [...el.querySelectorAll('.plan-check-row')];

test('Requirements lists 5 rows; each note equals shown.text of requirementStatus for its entry; data-owner is run N or confirmed by a person with a role; none is unowned', () => {
  const f = d3Feature();
  const el = reqs(f);
  assert.ok(el.matches('div.plan-body.srows.shape-feature-reqs'));
  assert.equal(el.querySelector('p.cap.shape-feature-reqs-cap').textContent, '5 requirements · 4 owned by a run · 1 you confirm');
  const rows = rowsOf(el);
  assert.equal(rows.length, 5);
  const sr = f.ship.smallRuns;
  const entries = new Map([...sr.owned, ...sr.confirmed].map((e) => [e.id, e]));
  for (const r of rows) {
    const e = entries.get(r.dataset.key);
    const { shown, ...bare } = e;
    assert.equal(r.querySelector('.plan-check-detail').textContent, requirementStatus(bare, { runs: D3_RUNS(), reruns: D3_RERUNS }).text, r.dataset.key);
    assert.ok(/^run \d+$/.test(r.dataset.owner) || r.dataset.owner === 'confirmed by a person', r.dataset.owner);
    if (r.dataset.owner === 'confirmed by a person') assert.equal(r.dataset.role, 'Compliance');
  }
  assert.deepEqual(rows.map((r) => r.querySelector('.plan-check-detail').textContent), ['run 2 · met', 'run 3 · being built', 'run 4 · to do',
    'run 2 · changed · run 5 builds it', 'waiting for you to confirm · Compliance']);
});

test('owner direction: Requirements are grouped per role with the role fold, count and states; an all-met role is closed, a role with anything open is open', () => {
  const el = reqs();
  const folds = [...el.querySelectorAll('.shape-role-fold')];
  assert.deepEqual(folds.map((x) => x.querySelector('.shape-role-fold-head').dataset.role), ['product', 'compliance'], 'CONFIRM_ROLES order');
  const [po, comp] = folds;
  assert.equal(po.querySelector('.plan-fold-text').textContent, '4 · 1 met · 3 open');
  assert.equal(po.querySelector('.shape-role-fold-head').getAttribute('aria-expanded'), 'true');
  assert.equal(po.querySelectorAll('.plan-check-row').length, 4);
  assert.equal(comp.querySelector('.plan-fold-text').textContent, '1 · 0 met · 1 open');
  assert.ok(comp.querySelector('.shape-role-fold-head > .plan-check-mark').classList.contains('is-wait'), 'an open role: the grey ring, not a question');
  assert.equal(comp.querySelector('.shape-role-fold-head .sr-only').textContent, ', not all met');
  const met = reqs(d3Feature({ runs: D3_RUNS('done').map((r) => ({ ...r, state: 'done' })),
    acceptance: [{ id: 'R-comp-1', mark: 'met', at: '2026-11-22T16:55:00.000Z' }] }));
  const [po2, comp2] = met.querySelectorAll('.shape-role-fold-head');
  assert.equal(po2.getAttribute('aria-expanded'), 'false', 'all met: closed');
  assert.equal(comp2.getAttribute('aria-expanded'), 'false');
  assert.equal(comp2.querySelector('.plan-fold-text').textContent, '1 · 1 met');
  assert.ok(comp2.querySelector('.plan-check-mark svg'), 'the ✓ head');
  const dropped = reqs(d3Feature({ acceptance: [{ id: 'R-comp-1', mark: 'dropped', reason: 'out of scope' }] }));
  assert.equal(dropped.querySelector('[data-role="compliance"]').getAttribute('aria-expanded'), 'true', 'Dropped is open');
});

test('a decided requirement (Not met, Dropped) is not open in its role\'s summary, and the role never looks all met', () => {
  const two = (entries) => {
    const f = d3Feature();
    const sr = shipLedger({ agreed: [...D3_AGREED, { id: 'R-comp-2', text: 'Kept in the EU' }], kinds: [...D3_KINDS, { id: 'R-comp-2', kind: 'confirmed', role: 'compliance' }],
      acceptance: entries, runs: D3_RUNS(), reruns: D3_RERUNS });
    f.requirementKinds = [...D3_KINDS, { id: 'R-comp-2', kind: 'confirmed', role: 'compliance' }];
    f.ship.smallRuns = { ...f.ship.smallRuns, ...sr };
    return f;
  };
  const roleOf = (f, key = 'compliance') => {
    const head = reqs(f).querySelector(`[data-role="${key}"].shape-role-fold-head`);
    return [head.querySelector('.plan-fold-text').textContent, head.getAttribute('aria-expanded'), head.querySelector('.sr-only').textContent];
  };
  const met = { id: 'R-comp-1', mark: 'met' };
  assert.deepEqual(roleOf(two([met, { id: 'R-comp-2', mark: 'dropped', reason: 'later' }])), ['2 · 1 met · 1 dropped', 'true', ', not all met']);
  assert.deepEqual(roleOf(two([met, { id: 'R-comp-2', mark: 'not-met', reason: 'no' }])), ['2 · 1 met · 1 not met', 'true', ', not all met']);
  assert.deepEqual(roleOf(two([{ id: 'R-comp-1', mark: 'not-met', reason: 'no' }, { id: 'R-comp-2', mark: 'dropped', reason: 'x' }])),
    ['2 · 0 met · 1 not met · 1 dropped', 'true', ', not all met']);
  // A mark without its reason is undecided, and so is an accepted gap: both stay open.
  assert.deepEqual(roleOf(two([met, { id: 'R-comp-2', mark: 'dropped' }]))[0], '2 · 1 met · 1 open');
  assert.deepEqual(roleOf(two([met, { ...met, id: 'R-comp-2' }])), ['2 · 2 met', 'false', roleOf(two([met, { ...met, id: 'R-comp-2' }]))[2]]);
  const gap = d3Feature();
  const e = gap.ship.smallRuns.owned[0];
  e.status = 'gap-accepted'; e.shown = { ...e.shown, word: 'gap accepted', text: 'run 2 · gap accepted', mark: 'x' };
  assert.equal(roleOf(gap, 'product')[0], '4 · 0 met · 4 open');
});

test('an owned row\'s run N is a link to runHref(N), and plain text when runHref returns null', () => {
  const rows = rowsOf(reqs());
  const a = rows[0].querySelector('.plan-check-detail a.rd-fact-link');
  assert.equal(a.getAttribute('href'), '#running/r2');
  assert.equal(a.textContent, 'run 2');
  assert.equal(rows[0].querySelector('.plan-check-detail').textContent, 'run 2 · met', 'the text is still shown.text');
  assert.equal(rows[2].querySelector('a'), null, 'run 4 has no page yet');
  assert.equal(rows[2].querySelector('.plan-check-detail').textContent, 'run 4 · to do');
  assert.equal(rows[4].querySelector('a'), null, 'a confirmed row has no run link');
});

test('before and after Ship the confirmed row reads `waiting for you to confirm · Compliance`, then confirmed by you or Marked Not met by you · reason', () => {
  const note = (f) => reqs(f).querySelector('[data-key="R-comp-1"] .plan-check-detail').textContent;
  assert.equal(note(d3Feature()), 'waiting for you to confirm · Compliance');
  assert.equal(note(d3Feature({ acceptance: [{ id: 'R-comp-1', mark: 'met', at: '2026-11-22T16:55:00.000Z' }] })), 'confirmed by you · Compliance');
  assert.equal(note(d3Feature({ acceptance: [{ id: 'R-comp-1', mark: 'not-met', reason: 'no signed\ncopy' }] })), 'Marked Not met by you · no signed copy');
  const at = '2026-11-22T16:55:00.000Z';
  const row = reqs(d3Feature({ acceptance: [{ id: 'R-comp-1', mark: 'met', at }] })).querySelector('[data-key="R-comp-1"]');
  const d = new Date(at);
  assert.equal(row.title, `R-comp-1 · A signed copy is kept · confirmed by you · Compliance · ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`);
});

test('a row with a note gives its mark a state-only accessible name', () => {
  const names = rowsOf(reqs()).map((r) => r.querySelector('.plan-check-mark').getAttribute('aria-label'));
  assert.deepEqual(names, ['met', 'in progress', 'waiting', 'in progress', 'waiting']);
  const f = d3Feature();
  const e = f.ship.smallRuns.owned[0];
  e.shown = { ...e.shown, word: 'gap accepted', text: `${e.shown.owner} · gap accepted`, mark: 'x' };
  assert.equal(reqs(f).querySelector(`[data-key="${e.id}"] .plan-check-mark`).getAttribute('aria-label'), 'gap accepted', 'not "not met"');
});

test('requirement text with newlines renders on one line', () => {
  const row = reqs().querySelector('[data-key="R-po-2"]');
  assert.equal(row.querySelector('.plan-check-label').textContent, 'People export it');
  assert.equal(row.title, 'R-po-2 · People export it · run 3 · being built');
});

test('Requirements and Decisions paint nothing without ship.smallRuns', () => {
  assert.equal(renderFeatureRequirements(doc, feature(), { runHref }), null);
  const host = doc.createElement('div');
  paintFeatureDecisions(doc, host, feature());
  assert.equal(host.childNodes.length, 0);
});

// ── Shaper slice 4 (D1-D6, D8): the Decisions tab is drawn from the record (`f.history`), the Start row and the Story ─
const BALANCED = { position: 'balanced', chosenBy: 'default', worcaPick: 'balanced' };
const S4_TITLES = { 1: 'Store tags', 2: 'Email service and queue', 3: 'Retry logic' };
const at = (hm) => `2026-11-28T${hm}:00.000Z`;
/** A recorded entry of featureView's `history`. */
const rec = (key, source, text, o = {}) => ({ key, run: 1, at: at('10:00'), kind: 'decision', by: 'you', source, text, ...o });
/** An older entry: no record, so no kind, who or time. */
const old = (key, text, o = {}) => ({ key, run: 1, text, ...o });
const SPLIT = rec('split', 'outline', 'Slice outline **approve** (round 1) by ann.', { facts: { decision: 'approve' } });
const APPROVED = (key, rounds, o = {}) => rec(key, 'plan', 'Plan approval **approve** by ann.', { rounds, facts: { decision: 'approve' }, ...o });
/** A requirement stop answered "keep", as the engine records it: the keep answer is also an approval of the plan. */
const KEPT_STOP = (o = {}) => rec('keep', 'stop', 'Run 3: keep · decided by you', { run: 3, at: at('10:05'), facts: { option: 'keep', short: 'keep',
  ask: 'concern', plan: 'approve', reason: 'requirement', ids: ['R-ux-4'], text: 'The 30-second timeout' }, ...o });
/** The d3 feature with the record: nothing waits unless `ship`, `sr` or `next` says so. */
const s4Feature = ({ history = [], log = [], story = null, next = null, ship = {}, sr = {}, figures = null, slices = null } = {}) => {
  const base = d3Feature({ log, figures });
  return { ...base, care: BALANCED, history, ...(next ? { next } : {}),
    slices: slices || [1, 2, 3].map((i) => slice(i, 'done', { title: S4_TITLES[i], goal: `Goal of run ${i}`, pipelineId: `p${i}` })),
    ship: { ...base.ship, ...ship, smallRuns: { ...base.ship.smallRuns, confirmed: [], waiting: [], ...(story ? { story } : {}), ...sr } } };
};
const s4Opts = (o = {}) => {
  const opened = [];
  const shipped = [];
  return { plain: false, runTitleOf: (n) => S4_TITLES[n] || '', runHref: (n) => `#history/acme/p${n}`, timeOf: (t) => String(t).slice(11, 16),
    stops: [], openStop: (key) => { opened.push(key); }, openShip: () => { shipped.push(true); }, opened, shipped, ...o };
};
const paintTab = (f, opts = s4Opts(), host = null) => {
  const el = host || doc.createElement('div');
  if (!host) doc.body.replaceChildren(el);
  flagged(() => paintFeatureDecisions(doc, el, f, opts));
  return el;
};
const sectionsOf = (host) => [...host.querySelectorAll('section.shape-decisions-group')];
const sectionOf = (host, by) => host.querySelector(`section.shape-decisions-group[data-by="${by}"]`);
const itemsOf = (el) => (el ? [...el.querySelectorAll('ul.plan-checks > li')] : []);
const itemOf = (host, key) => host.querySelector(`ul.plan-checks > li[data-key="${key}"]`);
const sentenceOf = (li) => li.querySelector('.plan-check-label').textContent;
const runOf = (li) => li.querySelector('.plan-check-detail').textContent;
const rowTitle = (li) => li.querySelector('.plan-check-row').title;
/** A group head's visible words: without the screen-reader copy of its tooltip. */
const visibleHead = (section) => {
  const head = section.querySelector('h3.shape-decisions-head').cloneNode(true);
  for (const n of head.querySelectorAll('.sr-only')) n.remove();
  return head.textContent.trim();
};

test('Effort, flag on: the Decisions Start row reads "Effort is …" and the Ship card\'s row beside it reads "Effort"', () => {
  const base = s4Feature();
  const care = careOutcome(BALANCED, null, base.ship.smallRuns.met, { effort: true });
  const f = { ...base, ship: { ...base.ship, smallRuns: { ...base.ship.smallRuns, care } } };
  try {
    doc.documentElement.dataset.flags = 'shaperSmallRuns';
    const host = doc.createElement('div');
    doc.body.replaceChildren(host);
    paintFeatureDecisions(doc, host, f, s4Opts());
    assert.equal(sentenceOf(host.querySelector('[data-fact="care"]')), 'Effort is Balanced, as Worca suggested');
    const ship = renderShipCard(doc, { phase: 'ready', featureId: 'f_d3', title: 'x', runs: 4, smallRuns: f.ship.smallRuns }, {});
    assert.equal(ship.querySelector('[data-fact="care"] dt').textContent, 'Effort');
  } finally { delete doc.documentElement.dataset.flags; }
});

test('Decisions, with and without a care log line: one [data-fact=care] row first, with and without figures; the other rows come from history, never from f.log', () => {
  const logs = [[], [{ key: 'care', run: null, text: 'Care: Lean · your pick', detail: [] }, { key: 'outline', run: null, text: 'Split into 4 runs', detail: ['Run 2 · Export'] },
    { key: 'r2-plan', run: 2, text: 'Plan approved', detail: [] }]];
  const history = [rec('care-1', 'care', "Care **balanced** · Worca's pick **balanced** by ann.", { at: at('09:00') }), SPLIT,
    APPROVED('r2', 1, { run: 2, at: at('11:00') })];
  for (const log of logs) {
    for (const figures of [null, { gapsAtEnd: 0, changesAfterShip: 0 }]) {
      const host = paintTab(s4Feature({ history, log, figures }));
      assert.ok(host.classList.contains('plan-body') && host.classList.contains('srows') && host.classList.contains('shape-feature-decisions'));
      const care = host.querySelectorAll('[data-fact="care"]');
      assert.equal(care.length, 1);
      const items = itemsOf(host);
      assert.equal(items[0], care[0], 'first');
      assert.deepEqual(items.map(sentenceOf), ['Care is Balanced, as Worca suggested', 'The work is split into 3 runs',
        'The plan was approved after 1 round of changes']);
      assert.doesNotMatch(host.textContent, /Split into 4 runs|Plan approved|your pick/, 'no log line');
      assert.equal(host.querySelector('ul.plan-checks .plan-check-mark'), null, 'no state mark');
      assert.equal(host.querySelector('ul.plan-checks .plan-check-id'), null, 'no id column');
      const show = items[1].querySelector('.chat-rc-log-show');
      assert.equal(show.textContent, 'Show');
      assert.equal(show.className, 'btn btn-sm btn-quiet chat-rc-log-show', 'a quiet button; the last class is the focus hook');
      assert.equal(items[1].querySelector('.chat-rc-log-detail').hidden, true);
      assert.equal(care[0].querySelector('.chat-rc-log-show'), null, 'the Start row has no Show');
    }
  }
});

test('Decisions: a repaint of the same view changes no node; a changed one keeps the groups, the open Show and the focus on it', () => {
  const f = (history) => s4Feature({ history });
  const opts = s4Opts();
  const host = paintTab(f([SPLIT]), opts);
  const show = itemOf(host, 'split').querySelector('.chat-rc-log-show');
  show.click();
  show.focus();
  const nodes = [...host.querySelectorAll('*')];
  paintTab(f([SPLIT]), opts, host);
  const same = [...host.querySelectorAll('*')];
  assert.equal(same.length, nodes.length);
  assert.ok(same.every((n, i) => n === nodes[i]), 'the same view: every node kept');
  const section = sectionOf(host, 'you');
  const list = section.querySelector('ul.plan-checks');
  paintTab(f([SPLIT, APPROVED('r2', 1, { run: 2, at: at('11:00') })]), opts, host);
  assert.equal(sectionOf(host, 'you'), section, 'the group is kept');
  assert.equal(section.querySelector('ul.plan-checks'), list, 'and its list');
  assert.equal(itemsOf(section).length, 3);
  assert.equal(visibleHead(section), 'Decided by you · 3', 'the count follows');
  const now = itemOf(host, 'split').querySelector('.chat-rc-log-show');
  assert.equal(now.getAttribute('aria-expanded'), 'true', 'still open');
  assert.equal(itemOf(host, 'split').querySelector('.chat-rc-log-detail').hidden, false);
  assert.equal(doc.activeElement, now);
});

test('Ship card, run page and feature page show the same word for R-po-2', async () => {
  const { mountRunFacts } = await import('../ui/public/shape/run-facts.mjs');
  const f = d3Feature();
  const shown = f.ship.smallRuns.owned.find((o) => o.id === 'R-po-2').shown;
  const page = reqs(f).querySelector('[data-key="R-po-2"] .plan-check-detail').textContent;
  const ship = renderShipCard(doc, { phase: 'ready', featureId: 'f_d3', title: 'x', runs: 4, smallRuns: f.ship.smallRuns }, {});
  const shipNote = [...ship.querySelectorAll('.ask-shipcard-owned .plan-check-row')].find((r) => r.querySelector('.plan-check-id').textContent === 'R-po-2')
    .querySelector('.plan-check-detail').textContent;
  const host = doc.createElement('div');
  const runNote = mountRunFacts(host, { owns: [{ id: 'R-po-2', text: 'People export it', pass: null, word: shown.word, mark: shown.mark }], startsFrom: null })
    .querySelector('.plan-check-detail').textContent;
  assert.equal(shown.word, 'being built');
  assert.ok(page.endsWith(shown.word) && shipNote.endsWith(shown.word));
  assert.equal(runNote, shown.word);
  assert.equal(page, shipNote);
});

test('source scan: the status words appear in string literals only in req-status.mjs', async () => {
  const { readdirSync } = await import('node:fs');
  const root = new URL('../', import.meta.url);
  const files = [...readdirSync(new URL('ui/public/shape/', root)).filter((n) => n.endsWith('.mjs')).map((n) => `ui/public/shape/${n}`),
    'src/shared/shape/ship-ledger.mjs', 'src/shared/shape/run-facts.mjs', 'src/shared/shape/req-status.mjs'];
  const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
  const literals = (src) => strip(src).match(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g) || [];
  const words = ['being built', 'to do', 'builds it', 'fixes it'];
  const hits = files.filter((p) => literals(readFileSync(new URL(p, root), 'utf8')).some((l) => words.some((w) => l.includes(w))));
  assert.deepEqual(hits, ['src/shared/shape/req-status.mjs']);
  const importers = files.filter((p) => p.startsWith('ui/') && /\bfrom\s+['"][^'"]*req-status\.mjs['"]/.test(readFileSync(new URL(p, root), 'utf8')));
  assert.deepEqual(importers, [], 'no ui module imports req-status.mjs (R-arch-8)');
});

// ── Feature page slice 6 (R-ux-3): the Ship card first on the Requirements tab, and the open mark ────────────────
const HELD_VIEW = (ship) => feature({ done: 2, replanOf: 'f0', log: [{ key: 'l1', run: null, text: 'Split into 3 runs', detail: [] }],
  slices: [slice(1, 'done', { pipelineId: 'p1' }), slice(2, 'done', { pipelineId: 'p2' }), slice(3, 'held')],
  held: { index: 3, ticketId: 't3', reason: 'runs 1 and 2 clash in src/a.mjs' }, ship });
const kids = (el) => [...el.children].map((c) => (c.matches('[data-ship-card]') ? 'ship' : c.className.split(' ').find((x) => x.startsWith('shape-feature-'))));

test('shipFirst: the Ship card first, then the re-planned note, then the actions; no step log and no merge-order line', () => {
  for (const [ship, phase] of [[{ ready: true, mode: null, smallRuns: SR_WAIT() }, 'ready'], [{ ready: false, mode: null, smallRuns: SR_WAIT() }, 'waiting']]) {
    const { el } = mount(HELD_VIEW(ship), deps({ shipFirst: true }));
    assert.ok(el.firstElementChild.matches(`[data-ship-card="${phase}"]`), `${phase}: ${el.firstElementChild.className}`);
    assert.deepEqual(kids(el), ['ship', 'shape-feature-replanned', 'shape-feature-actions'], phase);
    assert.equal(el.querySelector('ol.shape-feature-log'), null);
    assert.equal(el.querySelector('.shape-feature-order'), null);
    assert.equal(el.querySelector('.shape-feature-actions .shape-feature-held-why').textContent, 'Run 3 is held: runs 1 and 2 clash in src/a.mjs');
  }
});

test('without shipFirst the view keeps today\'s order: note, step log, merge-order line, Ship card, actions', () => {
  const { el } = mount(HELD_VIEW({ ready: true, mode: null, smallRuns: SR_WAIT() }));
  assert.deepEqual(kids(el), ['shape-feature-replanned', 'shape-feature-log', 'shape-feature-order', 'ship', 'shape-feature-actions']);
});

const OPEN_MARK = (state, ship = {}) => feature({ status: 'done', done: 3,
  ship: { ready: true, mode: null, smallRuns: { ...SR_WAIT(), confirmed: [{ ...SR_WAIT().confirmed[0], state: 'confirmed', mark: 'met' },
    { ...SR_WAIT().confirmed[0], id: 'R-comp-5', state, mark: null }] }, ...ship } });

test('markOpen: true while a confirmed requirement is waiting or needs a reason and the feature is ready to ship', () => {
  assert.equal(FeatureView.markOpen(OPEN_MARK('waiting')), true);
  assert.equal(FeatureView.markOpen(OPEN_MARK('needs-reason')), true);
});

test('markOpen: false with every mark made, not ready, shipped, no small-runs ledger, or no feature', () => {
  assert.equal(FeatureView.markOpen(OPEN_MARK('confirmed')), false, 'all confirmed');
  assert.equal(FeatureView.markOpen(OPEN_MARK('waiting', { ready: false })), false, 'not ready to ship');
  assert.equal(FeatureView.markOpen(OPEN_MARK('waiting', { mode: 'stacked' })), false, 'already shipped');
  assert.equal(FeatureView.markOpen(OPEN_MARK('waiting', { smallRuns: undefined })), false, 'no small-runs ledger');
  assert.equal(FeatureView.markOpen(null), false);
});

// ── Slice 7 (R-ux-2, R-arch-4) ─────────────────────────────────────────────────────────────────────────────────
test('s7: the waiting row reads waiting for you to confirm · Design, and the caption counts what you confirm', () => {
  const kinds = [{ id: 'R-ux-2', kind: 'confirmed', role: 'design' }];
  const sr = shipLedger({ agreed: [{ id: 'R-ux-2', text: 'The words say who confirms' }], kinds, acceptance: [], runs: D3_RUNS('done') });
  const base = d3Feature();
  const el = reqs(feature({ id: 'f_s7', requirementKinds: kinds, ship: { ready: true, mode: null, smallRuns: { ...sr, care: base.ship.smallRuns.care, base: 'main', order: [] } } }));
  assert.equal(el.querySelector('[data-key="R-ux-2"] .plan-check-detail').textContent, 'waiting for you to confirm · Design');
  assert.equal(el.querySelector('p.cap.shape-feature-reqs-cap').textContent, '1 requirement · 0 owned by a run · 1 you confirm');
  assert.doesNotMatch(el.textContent, /confirmed by a person/);
});

test('s7 R-arch-4: the feature view\'s waiting Ship card of a feature with no chat says "on this page."', () => {
  const line = (hasChat) => mount(feature({ ...(hasChat === undefined ? {} : { hasChat }), ship: { ready: false, mode: null } }))
    .el.querySelector('[data-ship-card="waiting"]')?.textContent;
  assert.equal(line(false), 'Ship card comes when all 3 runs are done, on this page.');
  assert.equal(line(true), 'Ship card comes when all 3 runs are done, here and in the chat.');
  assert.equal(line(undefined), 'Ship card comes when all 3 runs are done, here and in the chat.');
});

// Slice 9 (R-po-4, D14), slice 15: the feature page posts a note's answer with the check the person read.
test('s9: Accept on the feature page posts the note, the check and the answer to /note-answer and opens Create', async () => {
  const checkAt = '2026-11-27T10:00:00.000Z';
  const smallRuns = { ...SR_WAIT(), confirmed: [], waiting: [], blocked: true, reason: "Acknowledge the Verifier's note to ship",
    findings: { items: [{ id: 'note-1', text: 'the import test takes 40 s', ack: null }], checkAt, open: 1 } };
  const answered = { ...smallRuns, blocked: false, reason: null,
    findings: { items: [{ ...smallRuns.findings.items[0], ack: { by: 'ann', at: '2026-11-27T14:02:00.000Z' } }], checkAt, open: 0 } };
  doc.documentElement.dataset.flags = 'shaperSmallRuns';
  const { el } = mount(feature({ status: 'done', done: 3, ship: { ready: true, mode: null, smallRuns } }));
  const button = q(el, '[data-act="ship-answer-note-1-accept"]');
  assert.ok(button, 'the Accept button on the feature page');
  const sent = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => { sent.push([url, init.method, JSON.parse(init.body)]); return { ok: true, json: async () => ({ smallRuns: answered }) }; };
  try {
    button.click();
    await flush(); await flush();
  } finally { globalThis.fetch = real; delete doc.documentElement.dataset.flags; }
  assert.deepEqual(sent, [['/api/shape/features/f1/note-answer', 'POST', { checkAt, note: 'note-1', answer: 'accept' }]]);
  const create = q(el, '.stopa-main[data-act="ship-create"]');
  assert.ok(create, 'Create PR in the stop anatomy');
  assert.deepEqual([create.hasAttribute('disabled'), create.getAttribute('aria-disabled')], [false, null]);
});

test('s15: Fix now and Later on the feature page post their own answer to /note-answer', async () => {
  const checkAt = '2026-11-27T10:00:00.000Z';
  for (const answer of ['fix', 'later']) {
    const smallRuns = { ...SR_WAIT(), confirmed: [], waiting: [], blocked: true, reason: "Acknowledge the Verifier's note to ship",
      findings: { items: [{ id: 'note-1', text: 'the import test takes 40 s', ack: null, answer: null }], checkAt, open: 1 } };
    const sent = [];
    const real = globalThis.fetch;
    doc.documentElement.dataset.flags = 'shaperSmallRuns';
    try {
      const { el } = mount(feature({ id: `f_${answer}`, status: 'done', done: 3, ship: { ready: true, mode: null, smallRuns } }));
      const button = q(el, `[data-act="ship-answer-note-1-${answer}"]`);
      assert.ok(button, `the ${answer} button on the feature page`);
      globalThis.fetch = async (url, init) => { sent.push([url, init.method, JSON.parse(init.body)]); return { ok: true, json: async () => ({ smallRuns }) }; };
      button.click();
      await flush(); await flush();
    } finally { globalThis.fetch = real; delete doc.documentElement.dataset.flags; }
    assert.deepEqual(sent, [[`/api/shape/features/f_${answer}/note-answer`, 'POST', { checkAt, note: 'note-1', answer }]]);
  }
});

// Slice 16 (D12, D15): the feature page's Ship card adds the fix runs, and Create PR stays off while they are built.
test('s16: "Add 1 fix run, then check again" on the feature page posts the pending note to /note-fix-runs and repaints from the reply', async () => {
  const checkAt = '2026-11-27T10:00:00.000Z';
  const items = [{ id: 'note-1', text: 'the import test takes 40 s', ack: null, answer: 'fix' }, { id: 'note-2', text: 'the export has no retry', ack: null, answer: 'later' }];
  const smallRuns = { ...SR_WAIT(), confirmed: [], waiting: [], blocked: true, reason: "Acknowledge the Verifier's note to ship", findings: { items, checkAt, open: 1 } };
  const added = { ...smallRuns, blocked: false, reason: null, findings: { items: [{ ...items[0], run: 4 }, items[1]], checkAt, open: 0 } };
  const sent = [];
  const real = globalThis.fetch;
  doc.documentElement.dataset.flags = 'shaperSmallRuns';
  try {
    const { el } = mount(feature({ id: 'f_add', status: 'done', done: 3, ship: { ready: true, mode: null, smallRuns } }));
    const button = q(el, '.stopa-main[data-act="ship-fix-runs"]');
    assert.ok(button, 'the fix-run main on the feature page');
    assert.equal(button.textContent, 'Add 1 fix run, then check again');
    globalThis.fetch = async (url, init) => { sent.push([url, init.method, JSON.parse(init.body)]);
      return { ok: true, status: 200, json: async () => ({ smallRuns: added, added: [{ note: 'note-1', index: 4 }] }) }; };
    button.click();
    await flush(); await flush(); await flush();
    assert.deepEqual(sent, [['/api/shape/features/f_add/note-fix-runs', 'POST', { checkAt, notes: ['note-1'] }]]);
    assert.equal(q(el, '.ask-shipcard-notes .ask-shipcard-by').textContent, 'fix run added');
    assert.equal(q(el, '.ask-shipcard-notes .ask-shipcard-by').getAttribute('title'), 'Fix run 4');
    const main = q(el, '.stopa-actions .stopa-main');
    assert.deepEqual([main.getAttribute('aria-disabled'), main.getAttribute('title'), main.getAttribute('aria-description')],
      ['true', 'The fix runs are being built', 'The fix runs are being built']);
  } finally { globalThis.fetch = real; delete doc.documentElement.dataset.flags; }
});

// ── Run 13 (R-ux-3, brief F5 and F6): the Requirements tab on the Ship card's grid, with the role icons. Flag on, a row
// ends with the run link then the state word as two parts (no dot), and a waiting row names no role: the icon does. ────
const flagged = (fn) => {
  doc.documentElement.dataset.flags = 'shaperSmallRuns';
  try { return fn(); } finally { delete doc.documentElement.dataset.flags; }
};
const gridReqs = (f = d3Feature(), opts = {}) => flagged(() => {
  const el = renderFeatureRequirements(doc, f, { runHref, ...opts });
  doc.body.replaceChildren(el);
  return el;
});
const headOf = (el, role) => el.querySelector(`.shape-role-fold-head[data-role="${role}"]`);
const noteOf = (el, id) => el.querySelector(`[data-key="${id}"] .plan-check-detail`);
const R_ID = /R-[a-z]+-\d+/;
/** Compliance with 3 requirements run 1 met and one waiting for you; Design with 3, all met (the F-requirements-tab still). */
const tabFeature = () => {
  const agreed = [{ id: 'R-ux-1', text: 'The editor shows a preview' }, { id: 'R-ux-2', text: 'Emails read well on phones' }, { id: 'R-ux-3', text: 'The preview shows both themes' },
    { id: 'R-comp-1', text: 'Consent is recorded' }, { id: 'R-comp-2', text: 'Send records are deleted' }, { id: 'R-comp-3', text: 'Every email has an unsubscribe' },
    { id: 'R-comp-4', text: 'A signed agreement is on file' }];
  const kinds = agreed.map((r) => (r.id === 'R-comp-4' ? { id: r.id, kind: 'confirmed', role: 'compliance' } : { id: r.id, kind: 'owned', run: 1 }));
  const sr = shipLedger({ agreed, kinds, acceptance: [], runs: [{ index: 1, state: 'done' }] });
  return feature({ id: 'f_tab', requirementKinds: kinds, ship: { ready: true, mode: null, smallRuns: { ...sr, care: d3Feature().ship.smallRuns.care, base: 'main', order: [] } } });
};

test('s13: an all-met Design fold starts shut and reads 3 · 3 met · 0 open with the tick', () => {
  const el = gridReqs(tabFeature());
  const head = headOf(el, 'design');
  assert.equal(head.getAttribute('aria-expanded'), 'false', 'all met: shut');
  assert.equal(head.parentElement.querySelector('.plan-checks').hidden, true);
  assert.equal(head.querySelector('.plan-fold-text').textContent, '3 · 3 met · 0 open');
  const mark = head.querySelector(':scope > .plan-check-mark');
  assert.ok(mark.classList.contains('ok'), mark.className);
  assert.equal(mark.innerHTML, checkMark(doc, 'check').innerHTML, 'the tick');
});

test('s13: a fold with one open row starts open and reads 4 · 3 met · 1 open; its rows are mark · empty icon · id · text · note at the end', () => {
  const el = gridReqs(tabFeature());
  assert.ok(el.classList.contains('is-grid'), el.className);
  assert.equal(el.classList.contains('is-plain'), false, 'technical');
  const head = headOf(el, 'compliance');
  assert.equal(head.getAttribute('aria-expanded'), 'true');
  assert.equal(head.querySelector('.plan-fold-text').textContent, '4 · 3 met · 1 open');
  assert.ok(head.querySelector(':scope > .plan-check-mark').classList.contains('is-wait'), 'the grey ring');
  const rows = [...head.parentElement.querySelectorAll('.plan-checks > .plan-check-row')];
  assert.equal(rows.length, 4);
  for (const row of rows) {
    assert.deepEqual([...row.children].map((c) => c.classList[0]),
      ['plan-check-mark', 'plan-check-icon', 'plan-check-id', 'plan-check-text', 'plan-check-detail'], row.dataset.key);
    const ic = row.querySelector('.plan-check-icon');
    assert.deepEqual([ic.getAttribute('aria-hidden'), ic.hasAttribute('role'), ic.childNodes.length], ['true', false, 0], 'an empty icon column');
    assert.equal(row.querySelector('.plan-check-id').textContent, row.dataset.key);
    assert.deepEqual([...row.querySelector('.plan-check-text').children].map((c) => c.className), ['plan-check-label']);
  }
});

test('s13: a tab row ends with the run link then the state word, two parts with no dot', () => {
  const el = gridReqs(d3Feature());
  assert.deepEqual([...el.querySelectorAll('.plan-check-detail')].map((n) => n.textContent),
    ['run 2 met', 'run 3 being built', 'run 4 to do', 'run 2 changed · run 5 builds it', 'waiting for you to confirm']);
  const a = noteOf(el, 'R-po-1').querySelector('a.rd-fact-link');
  assert.deepEqual([a.textContent, a.getAttribute('href')], ['run 2', '#running/r2'], 'the link is the run alone');
  assert.equal(noteOf(el, 'R-po-1').firstElementChild, a, 'the link first');
  assert.equal(noteOf(el, 'R-po-3').querySelector('a'), null, 'run 4 has no page yet');
  for (const n of el.querySelectorAll('.plan-check-detail')) {
    assert.equal(n.parentElement.className.split(' ')[0], 'plan-check-row', 'the note is the row\'s own cell');
    assert.equal(n.parentElement.lastElementChild, n);
  }
});

test('s13: a waiting row reads waiting for you to confirm, with no role: the fold\'s icon names it', () => {
  const el = gridReqs(tabFeature());
  assert.equal(noteOf(el, 'R-comp-4').textContent, 'waiting for you to confirm');
  assert.equal(noteOf(el, 'R-comp-4').querySelector('a'), null, 'a confirmed row has no run link');
});

test('s13: every fold head\'s icon is named by its role; there is no letter box', () => {
  const el = gridReqs(tabFeature());
  assert.equal(el.querySelector('.shape-role-fold-ic'), null);
  const heads = [...el.querySelectorAll('.shape-role-fold-head')];
  assert.deepEqual(heads.map((x) => x.dataset.role), ['design', 'compliance']);
  heads.forEach((head, i) => {
    const name = ['Design', 'Compliance'][i];
    const ic = head.querySelector(':scope > .plan-check-icon[role="img"]');
    assert.ok(ic, `${name}: an icon`);
    assert.deepEqual([ic.getAttribute('aria-label'), ic.getAttribute('title')], [name, name]);
    assert.equal(head.querySelector('.shape-role-fold-name > :first-child').textContent, name);
    assert.ok(ic.querySelector('svg'));
  });
});

test('s13: a Release requirement\'s fold has an icon named Release', () => {
  const agreed = [{ id: 'R-rel-1', text: 'It ships behind a flag' }];
  const kinds = [{ id: 'R-rel-1', kind: 'owned', run: 1 }];
  const sr = shipLedger({ agreed, kinds, acceptance: [], runs: [{ index: 1, state: 'done' }] });
  const el = gridReqs(feature({ id: 'f_rel', requirementKinds: kinds, ship: { ready: true, mode: null, smallRuns: { ...sr, care: d3Feature().ship.smallRuns.care, base: 'main', order: [] } } }));
  const ic = headOf(el, 'release').querySelector('.plan-check-icon[role="img"]');
  assert.ok(ic);
  assert.equal(ic.getAttribute('aria-label'), 'Release');
});

test('s13: a Not met or Dropped fold still shows 0 open and starts open', () => {
  const agreed = [{ id: 'R-comp-1', text: 'A signed copy is kept' }, { id: 'R-comp-2', text: 'Kept in the EU' }];
  const kinds = agreed.map((r) => ({ id: r.id, kind: 'confirmed', role: 'compliance' }));
  const headWith = (mark) => {
    const sr = shipLedger({ agreed, kinds, acceptance: [{ id: 'R-comp-1', mark: 'met' }, { id: 'R-comp-2', mark, reason: 'later' }], runs: [] });
    const el = gridReqs(feature({ id: 'f_dec', requirementKinds: kinds, ship: { ready: true, mode: null, smallRuns: { ...sr, care: d3Feature().ship.smallRuns.care, base: 'main', order: [] } } }));
    const head = headOf(el, 'compliance');
    return [head.querySelector('.plan-fold-text').textContent, head.getAttribute('aria-expanded')];
  };
  assert.deepEqual(headWith('dropped'), ['2 · 1 met · 1 dropped · 0 open', 'true']);
  assert.deepEqual(headWith('not-met'), ['2 · 1 met · 1 not met · 0 open', 'true']);
});

test('s13: plain wording drops the id column (no .plan-check-id, is-plain, no id in title); technical keeps one id per row', () => {
  const at = '2026-11-22T16:55:00.000Z';
  const d = new Date(at);
  const clock = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const f = () => d3Feature({ acceptance: [{ id: 'R-comp-1', mark: 'met', at }] });
  const plain = gridReqs(f(), { plain: true });
  assert.ok(plain.classList.contains('is-grid') && plain.classList.contains('is-plain'), plain.className);
  assert.equal(plain.querySelector('.plan-check-id'), null, 'no id column');
  const rows = rowsOf(plain);
  assert.equal(rows.length, 5);
  for (const row of rows) {
    assert.deepEqual([...row.children].map((c) => c.classList[0]), ['plan-check-mark', 'plan-check-icon', 'plan-check-text', 'plan-check-detail'], row.dataset.key);
    assert.doesNotMatch(row.title, R_ID, 'no id in the tooltip');
    assert.doesNotMatch(row.textContent, R_ID, 'nor anywhere a person or a screen reader reads');
    assert.ok(row.title.startsWith(`${row.querySelector('.plan-check-label').textContent} · `), `the whole text in the tooltip: ${row.title}`);
  }
  assert.ok(plain.querySelector('[data-key="R-po-2"]').title.includes('being built'), 'and its state');
  assert.ok(plain.querySelector('[data-key="R-comp-1"]').title.endsWith(` · ${clock}`), 'and the time of a mark');
  assert.equal(noteOf(plain, 'R-po-1').textContent, 'run 2 met', 'the note is the same in both wordings');
  const tech = gridReqs(f(), { plain: false });
  assert.equal(tech.classList.contains('is-plain'), false);
  for (const row of rowsOf(tech)) {
    assert.equal(row.querySelectorAll('.plan-check-id').length, 1, row.dataset.key);
    assert.equal(row.querySelector('.plan-check-id').textContent, row.dataset.key);
  }
  assert.equal(tech.querySelector('[data-key="R-po-2"]').title, 'R-po-2 · People export it · run 3 · being built', 'technical keeps today\'s tooltip');
});

test('s13 flag off: renderFeatureRequirements with plain true equals plain false and keeps the letter box (R-arch-7, R-qa-12)', () => {
  const off = (plain) => renderFeatureRequirements(doc, d3Feature(), { runHref, plain });
  const html = off(false).outerHTML;
  assert.equal(off(true).outerHTML, html);
  assert.equal(renderFeatureRequirements(doc, d3Feature(), { runHref }).outerHTML, html);
  const el = off(true);
  assert.ok(el.querySelector('.shape-role-fold-ic'), 'the letter box');
  assert.equal(el.querySelector('.plan-check-icon'), null);
  assert.equal(el.classList.contains('is-grid') || el.classList.contains('is-plain'), false);
  assert.equal(el.querySelector('[data-key="R-comp-1"] .plan-check-detail').textContent, 'waiting for you to confirm · Compliance', 'today\'s words');
  assert.equal(el.querySelector('[data-key="R-po-1"] .plan-check-detail').textContent, 'run 2 · met');
});

// ── Slice 17 (R-po-6): the Decisions tab keeps one line per answered note ─────────────────────────────────────────────
test('s17: the Decisions tab lists one row per answered note, read from history, in "Decided by you"', async () => {
  const { buildDecisionLog, buildFeatureHistory } = await import('../src/shared/shape/feature-log.mjs');
  const { noteAnswerHistory } = await import('../src/shared/shape/verifier.mjs');
  const BY = { by: 'ann', at: '2026-11-27T14:02:00.000Z' };
  const verify = { checks: [{ round: 1, state: 'clean', gapRuns: [],
    result: { held: ['R-po-1'], gaps: [], findings: [{ id: 'note-1', text: 'slow' }, { id: 'note-2', text: 'no retry' }] },
    acks: { 'note-1': BY }, noteAnswers: { 'note-2': { answer: 'later', ...BY } } }] };
  const host = paintTab(s4Feature({ history: buildFeatureHistory({ notes: noteAnswerHistory(verify, { accept: true }) }),
    log: buildDecisionLog({ verify, noteAnswers: true }) }));
  const rows = itemsOf(sectionOf(host, 'you')).slice(1);
  assert.deepEqual(rows.map(sentenceOf), ['Verifier note 1: accepted', 'Verifier note 2: follow-up']);
  assert.deepEqual(rows.map(runOf), ['the whole feature', 'the whole feature']);
  assert.doesNotMatch(host.textContent, /Verified:|decided by you/, 'the check\'s receipt is a log line');
});

// ── The Decisions tab keeps the story: the Story row after Care, each part with its author in words ──────────────────
const MARKUP = '<img src=x onerror=alert(1)>';
const STORY_LINE = 'Story: 3 parts, 1 changed by you, 1 open';
const STORY_DETAIL = [`Who it is for: ${MARKUP} · by you`, 'What it does: A weekly digest. · by Refiner',
  'When it happens: Every Monday. · by Refiner', 'How you know it is done: open · removed by you'];
/** The recorded feature with the ship ledger's `story` (smallRunsShip's, flag on). */
const STORY_HISTORY = [SPLIT, APPROVED('r2', 1, { run: 2, at: at('11:00') })];
const storyFeature = (story = { line: STORY_LINE, detail: STORY_DETAIL }) => s4Feature({ history: STORY_HISTORY, story });
const decisions = (f) => {
  const host = paintTab(f);
  return { host, items: itemsOf(host) };
};
const START_LINE = 'Care is Balanced, as Worca suggested';

test('R-po-6 / R-qa-1: Decisions: the Story row follows the Start row in "Decided by you"; Show lists each part with by Refiner or by you', () => {
  const f = storyFeature();
  const { host, items } = decisions(f);
  assert.deepEqual(items.map(sentenceOf), [START_LINE, STORY_LINE, 'The work is split into 3 runs', 'The plan was approved after 1 round of changes']);
  const rows = host.querySelectorAll('[data-fact="story"]');
  assert.equal(rows.length, 1);
  assert.equal(rows[0], items[1], 'second, right after the Start row');
  assert.equal(rows[0].closest('section.shape-decisions-group').dataset.by, 'you');
  assert.equal(runOf(items[1]), 'the whole feature');
  const show = items[1].querySelector('.chat-rc-log-show');
  assert.equal(show.textContent, 'Show');
  assert.equal(show.getAttribute('aria-expanded'), 'false');
  const body = items[1].querySelector('.chat-rc-log-detail');
  assert.equal(body.hidden, true);
  show.click();
  assert.equal(body.hidden, false);
  assert.equal(show.getAttribute('aria-expanded'), 'true');
  assert.deepEqual([...body.querySelectorAll('li')].map((li) => li.textContent), STORY_DETAIL, 'the author in words');
  // Read in order: the Start sentence, the Story line, then one detail row per part.
  const text = host.textContent;
  const order = [START_LINE, STORY_LINE, ...STORY_DETAIL].map((s) => text.indexOf(s));
  assert.ok(order.every((i) => i >= 0), JSON.stringify(order));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
});

test('R-sec-3: Decisions: a proposal with img markup shows as text, and the tab holds 0 img elements', () => {
  const { host, items } = decisions(storyFeature());
  items[1].querySelector('.chat-rc-log-show')?.click();
  assert.ok(host.textContent.includes(MARKUP), 'the characters themselves');
  assert.equal(host.querySelectorAll('img').length, 0);
});

test('Decisions: no story: the Start row, then the recorded rows', () => {
  const { host, items } = decisions(storyFeature(null));
  assert.equal(host.querySelectorAll('[data-fact="story"]').length, 0);
  assert.deepEqual(items.map(sentenceOf), [START_LINE, 'The work is split into 3 runs', 'The plan was approved after 1 round of changes']);
});

// ── Slice 4 acceptance (R-po-3): the tab on the page ──────────────────────────────────────────────────────────────────
const LEAD = 'Every choice made while this feature was built. Nothing here needs you.';
const leadOf = (host) => host.querySelector('p.shape-decisions-lead');
const waitingLink = (host) => leadOf(host).querySelector('a');
/** A click a browser would follow: true when the page took it over (preventDefault). */
const press = (a) => {
  const ev = new doc.defaultView.MouseEvent('click', { bubbles: true, cancelable: true });
  a.dispatchEvent(ev);
  return ev.defaultPrevented;
};
const stopLine = (key, failed = false) => ({ key, failed });
const OPEN_MARK_SR = { confirmed: [{ id: 'R-comp-1', text: 'A signed copy is kept', role: 'compliance', state: 'waiting', mark: null }], waiting: ['R-comp-1'] };

test('slice 4: a stop answered keep renders "Kept …" with its run, never "keep · decided by you"', () => {
  const f = s4Feature({ history: [KEPT_STOP()], log: [{ key: 'p-0', run: 3, text: 'keep · decided by you', detail: [] }] });
  for (const [plain, sentence] of [[true, 'Kept the 30-second timeout'], [false, 'Kept the 30-second timeout · R-ux-4']]) {
    const host = paintTab(f, s4Opts({ plain }));
    const row = itemOf(host, 'keep');
    assert.equal(sentenceOf(row), sentence);
    assert.equal(runOf(row), 'Run 3 · Retry logic');
    assert.equal(row.querySelector('.plan-check-detail a.rd-fact-link').getAttribute('href'), '#history/acme/p3');
    assert.doesNotMatch(host.textContent, /decided by you|keep ·/);
  }
});

test('slice 4 (D3): a row is its sentence, then its run, then Show when it has detail; no mark, no id column', () => {
  const host = paintTab(s4Feature({ history: [SPLIT, rec('nn', 'not-now', 'Chat: Ship card · not now', { run: null, at: at('10:30'), facts: { card: 'ship' } })] }));
  const split = itemOf(host, 'split');
  const parts = ['.plan-check-label', '.plan-check-detail', '.chat-rc-log-show'].map((sel) => split.querySelector(sel));
  assert.ok(parts.every(Boolean));
  assert.ok(parts[0].compareDocumentPosition(parts[1]) & 4, 'the run after the sentence');
  assert.ok(parts[1].compareDocumentPosition(parts[2]) & 4, 'Show after the run');
  assert.equal(split.querySelector('.plan-check-mark, .plan-check-id'), null);
  assert.deepEqual([...split.querySelectorAll('.chat-rc-log-detail li')].map((li) => li.textContent),
    ['Run 1 · Store tags', 'Run 2 · Email service and queue', 'Run 3 · Retry logic']);
  const notNow = itemOf(host, 'nn');
  assert.equal(runOf(notNow), 'the whole feature');
  assert.equal(notNow.querySelector('a'), null);
  assert.equal(notNow.querySelector('.chat-rc-log-show'), null, 'no detail, no Show');
  const noPage = paintTab(s4Feature({ history: [APPROVED('r2', 1, { run: 2 })] }), s4Opts({ runHref: () => null }));
  assert.equal(runOf(itemOf(noPage, 'r2')), 'Run 2 · Email service and queue');
  assert.equal(itemOf(noPage, 'r2').querySelector('a'), null, 'a run with no page is plain text');
});

test('slice 4: Worca\'s group precedes the person\'s; an empty group is absent; an Away mode row has "by Away mode" in its title and in its text', () => {
  const history = [APPROVED('mine', 1, { at: at('10:20') }),
    rec('away', 'gate', 'Gate **another** by night-mode.', { by: 'away', at: at('10:10'), facts: { decision: 'another' } })];
  const host = paintTab(s4Feature({ history }));
  assert.deepEqual(sectionsOf(host).map((x) => x.dataset.by), ['worca', 'you']);
  assert.deepEqual(sectionsOf(host).map(visibleHead), ['Decided for you by Worca · 1', 'Decided by you · 2']);
  const [worca, you] = sectionsOf(host).map((x) => x.querySelector('h3.shape-decisions-head'));
  assert.equal(worca.title, 'Includes the answers Away mode gave');
  assert.match(worca.querySelector('.sr-only').textContent, /Includes the answers Away mode gave/);
  assert.deepEqual([you.title, you.querySelector('.sr-only')], ['', null]);
  const away = itemOf(host, 'away');
  assert.equal(rowTitle(away), 'Another review cycle was started · by Away mode · 10:10');
  assert.ok([...away.querySelectorAll('span.sr-only')].some((x) => x.textContent === ' · by Away mode'), 'read without hovering');
  assert.match(away.textContent, /by Away mode/);
  const mine = itemOf(host, 'mine');
  assert.equal(rowTitle(mine), 'The plan was approved after 1 round of changes · by you · 10:20');
  assert.doesNotMatch(mine.textContent, /by Away mode/);
  const onlyYou = paintTab(s4Feature({ history: [APPROVED('mine', 1)] }));
  assert.deepEqual(sectionsOf(onlyYou).map((x) => x.dataset.by), ['you'], 'no empty Worca group');
});

test('slice 4: an old line ending " by night-mode." lands in Worca\'s group; an old plain answer lands in "Decided by you" with no time shown', () => {
  const history = [old('away', 'Plan approval **approve** by night-mode.', { rounds: 1 }), old('plain', 'Gate **continue** by ann.', { run: 2 })];
  const host = paintTab(s4Feature({ history }));
  assert.equal(itemOf(host, 'away').closest('section').dataset.by, 'worca');
  assert.match(rowTitle(itemOf(host, 'away')), /by Away mode/);
  const plain = itemOf(host, 'plain');
  assert.equal(plain.closest('section').dataset.by, 'you');
  assert.equal(rowTitle(plain), 'The review was accepted as it is');
  assert.doesNotMatch(plain.textContent, /\d\d:\d\d| by /);
});

test('slice 4: an old stop row without the record shows the generic sentence, its run number, and no who or time', () => {
  const host = paintTab(s4Feature({ history: [old('stop', 'Run 3: keep · decided by you', { run: 3 })],
    sr: { owned: [{ id: 'R-ux-4', text: 'Today\'s timeout text', shown: null }] } }));
  const row = itemOf(host, 'stop');
  assert.equal(row.closest('section').dataset.by, 'you');
  assert.equal(sentenceOf(row), 'Kept a criterion as agreed');
  assert.equal(runOf(row), 'Run 3 · Retry logic');
  assert.equal(rowTitle(row), 'Kept a criterion as agreed');
  assert.doesNotMatch(host.textContent, /Today's timeout text|decided by you/);
});

test('slice 4 (D1): the top sentence shows on every paint; nothing open, no second sentence; it comes and goes', () => {
  const f = s4Feature({ history: [SPLIT] });
  const host = paintTab(f);
  assert.equal(leadOf(host).textContent.trim(), LEAD);
  assert.equal(waitingLink(host), null);
  paintTab(f, s4Opts({ stops: [stopLine('run-2')] }), host);
  assert.equal(host.querySelectorAll('p.shape-decisions-lead').length, 1);
  assert.equal(leadOf(host).textContent, 'Every choice made while this feature was built. 1 decision is waiting for you',
    'the link takes the place of "Nothing here needs you."');
  assert.equal(waitingLink(host).textContent, '1 decision is waiting for you');
  paintTab(f, s4Opts(), host);
  assert.equal(leadOf(host).textContent.trim(), LEAD);
  assert.equal(waitingLink(host), null);
});

test('slice 4: with one stop open the second sentence "1 decision is waiting for you" links to that stop', () => {
  const opts = s4Opts({ stops: [stopLine('run-2')] });
  const host = paintTab(s4Feature({ next: { kind: 'stop', key: 'run-2' } }), opts);
  const a = waitingLink(host);
  assert.equal(a.textContent, '1 decision is waiting for you', 'the next step naming the same stop counts it once');
  assert.equal(a.getAttribute('href'), '#feature/f_d3');
  assert.equal(press(a), true);
  assert.deepEqual([opts.opened, opts.shipped], [['run-2'], []]);
});

test('slice 4: with two open stops it reads "2 decisions are waiting for you" and links to the first; a failed run is not counted', () => {
  const opts = s4Opts({ stops: [stopLine('run-1', true), stopLine('run-2'), stopLine('run-3')] });
  const host = paintTab(s4Feature(), opts);
  assert.equal(waitingLink(host).textContent, '2 decisions are waiting for you');
  press(waitingLink(host));
  assert.deepEqual(opts.opened, ['run-2']);
  const failed = paintTab(s4Feature(), s4Opts({ stops: [stopLine('run-1', true)] }));
  assert.equal(waitingLink(failed), null);
});

test('slice 4: an open Ship mark adds 1; unanswered Verifier notes without an open mark add 0', () => {
  const marked = s4Feature({ ship: { ready: true, mode: null }, sr: OPEN_MARK_SR });
  const both = s4Opts({ stops: [stopLine('run-2')] });
  const two = paintTab(marked, both);
  assert.equal(waitingLink(two).textContent, '2 decisions are waiting for you');
  press(waitingLink(two));
  assert.deepEqual([both.opened, both.shipped], [['run-2'], []], 'the stop comes first');
  const only = s4Opts();
  const one = paintTab(marked, only);
  assert.equal(waitingLink(one).textContent, '1 decision is waiting for you');
  assert.equal(waitingLink(one).getAttribute('href'), '#feature/f_d3/requirements/ship');
  assert.equal(press(waitingLink(one)), true);
  assert.deepEqual([only.opened, only.shipped], [[], [true]]);
  const notes = paintTab(s4Feature({ ship: { ready: true, mode: null },
    sr: { findings: { items: [{ id: 'note-1', text: 'slow', ack: null }], open: 1 } } }));
  assert.equal(waitingLink(notes), null);
});

test('slice 4: an open Verifier or re-plan question counts 1 and the link opens it', () => {
  for (const key of ['verifier', 'replan']) {
    const opts = s4Opts();
    const host = paintTab(s4Feature({ next: { kind: 'stop', key } }), opts);
    assert.equal(waitingLink(host)?.textContent, '1 decision is waiting for you', key);
    press(waitingLink(host));
    assert.deepEqual(opts.opened, [key]);
  }
});

test('slice 4 (D5): two approved-unchanged plans give no rows and one closed fold "2 plans approved without changes"', () => {
  const history = [APPROVED('a', 0, { by: 'worca' }), APPROVED('b', 0, { by: 'away', run: 2, at: at('10:30') })];
  const host = paintTab(s4Feature({ history }));
  assert.deepEqual(itemsOf(sectionOf(host, 'you')).map((li) => li.dataset.key), ['care']);
  assert.equal(sectionOf(host, 'worca'), null, 'no row for either approval');
  const folds = host.querySelectorAll('.plan-check-line');
  assert.equal(folds.length, 1);
  const [fold] = folds;
  assert.equal(fold.querySelector('.plan-fold-text').textContent, '2 plans approved without changes');
  assert.equal(fold.getAttribute('aria-expanded'), 'false', 'shut');
  const body = host.querySelector('div.plan-checks');
  assert.equal(body.hidden, true);
  assert.ok(sectionOf(host, 'you').compareDocumentPosition(fold) & 4, 'after the groups');
  fold.click();
  assert.equal(body.hidden, false);
  const titles = [...body.querySelectorAll('[title]')].map((n) => n.title).filter((t) => t.includes('approved without changes'));
  assert.deepEqual(titles, ['The plan was approved without changes · by Worca · 10:00', 'The plan was approved without changes · by Away mode · 10:30']);
});

test('slice 4 (D6): a dev-moved event, a "stopped to ask" and a Prototype build are not on the tab; Not now and a Prototype confirm are rows', () => {
  const ev = (key, source, text) => rec(key, source, text, { by: 'worca', kind: 'event', run: 3 });
  const history = [ev('base', 'base', 'Base `dev` moved: merged into `worca/c-3` (3 commits).'), ev('asked', 'asked', 'Run 3: stopped to ask'),
    ev('built', 'prototype', "Prototype built by Design's agents · 2 screens · $2.80."),
    rec('nn', 'not-now', 'Chat: Ship card · not now', { run: null, facts: { card: 'ship' } }),
    rec('proto', 'prototype', 'Prototype **confirm** (built) by ann.', { facts: { decision: 'confirm', moment: 'built' } })];
  const host = paintTab(s4Feature({ history, log: [{ key: '3-0', run: null, text: 'dev moved · run 3 starts from it', detail: [] }] }));
  assert.doesNotMatch(host.textContent, /moved|stopped to ask|Prototype built|2 screens/);
  assert.deepEqual(itemsOf(host).map((li) => li.dataset.key), ['care', 'nn', 'proto']);
  assert.deepEqual([sentenceOf(itemOf(host, 'nn')), sentenceOf(itemOf(host, 'proto'))],
    ['Not now was chosen on the Ship card', 'The prototype was confirmed']);
});

test('slice 4 (D8): the Story row follows the Start row, also when Worca chose the Effort', () => {
  const history = [rec('care-1', 'care', "Effort **balanced** · Worca's pick **balanced**.", { by: 'worca' }), APPROVED('w', 1, { by: 'worca', at: at('08:00') })];
  const host = paintTab(s4Feature({ history, story: { line: STORY_LINE, detail: STORY_DETAIL } }));
  const items = itemsOf(sectionOf(host, 'worca'));
  assert.deepEqual(items.map((li) => li.dataset.fact || li.dataset.key), ['care', 'story', 'w']);
  assert.equal(sectionOf(host, 'you'), null);
});

test('slice 4: rows in each group are in time order, oldest first, whatever their run', () => {
  const history = [KEPT_STOP({ at: at('10:05') }), APPROVED('r1', 1, { run: 1, at: at('09:00') }), old('older', 'Gate **another** by ann.')];
  const host = paintTab(s4Feature({ history }));
  assert.deepEqual(itemsOf(sectionOf(host, 'you')).map((li) => li.dataset.key), ['care', 'older', 'r1', 'keep']);
});

test('slice 4: plain wording (isPlainLead) shows no requirement id and names runs by title; technical may end with the id', async () => {
  const { isPlainLead } = await import('../src/shared/answerer.mjs');
  const titles = { 1: 'R-po-1 · Store tags', 2: 'Email service and queue · R-po-2', 3: 'R-ux-4, Retry logic' };
  const history = [SPLIT, KEPT_STOP(), APPROVED('r2', 1, { run: 2, at: at('11:00') }), APPROVED('f', 0, { run: 3 }),
    rec('gap', 'verifier', 'Verifier: Gap R-po-1 → fix · decided by Away mode', { by: 'away', run: null, facts: { gap: 'R-po-1', round: 1 } }),
    rec('change', 'change', 'R-po-3 changed · run 2 plans from the new text', { run: 2, at: at('11:30') })];
  const slices = [1, 2, 3].map((i) => slice(i, 'done', { title: titles[i], goal: 'Meets R-po-1', pipelineId: `p${i}` }));
  const paint = (lead) => paintTab(s4Feature({ history, slices }), s4Opts({ plain: isPlainLead(lead), runTitleOf: (n) => titles[n] || '' }));
  const plain = paint('product');
  assert.doesNotMatch(plain.textContent, R_ID);
  for (const n of plain.querySelectorAll('[title]')) assert.doesNotMatch(n.title, R_ID);
  assert.match(runOf(itemOf(plain, 'keep')), /Retry logic$/);
  assert.match(runOf(itemOf(plain, 'r2')), /Email service and queue$/);
  assert.equal(sentenceOf(itemOf(plain, 'keep')), 'Kept the 30-second timeout');
  const technical = paint('architect');
  assert.equal(sentenceOf(itemOf(technical, 'keep')), 'Kept the 30-second timeout · R-ux-4');
  assert.equal(runOf(itemOf(technical, 'keep')), 'Run 3 · R-ux-4, Retry logic');
});

test('slice 4: a sentence made of a person\'s text is drawn as text, never as markup', () => {
  const host = paintTab(s4Feature({ history: [KEPT_STOP({ facts: { short: 'keep', reason: 'requirement', ids: ['R-ux-4'], text: MARKUP } })] }));
  assert.ok(host.textContent.includes(MARKUP));
  assert.equal(host.querySelectorAll('img').length, 0);
});

test('slice 4 (D3): the 520px container rule of the tab wraps the run under the sentence', async () => {
  const { cssRules } = await import('./helpers/css-rules.mjs');
  const rules = cssRules(readFileSync(new URL('../ui/public/shape/shape-it.css', import.meta.url), 'utf8'));
  const host = paintTab(s4Feature({ history: [KEPT_STOP()] }));
  const matches = (el, sel) => { try { return el.matches(sel); } catch { return false; } };
  assert.ok(rules.some((r) => matches(host, r.sel) && /container(?:-name)?\s*:\s*shape-decisions\b/.test(r.body)), 'the tab is the container shape-decisions');
  const narrow = rules.filter((r) => /@container\s+shape-decisions\s*\(\s*(?:max-width\s*:\s*520px|width\s*<=\s*520px)\s*\)/.test(r.media));
  assert.ok(narrow.length > 0, 'a rule at 520px or less');
  const note = itemOf(host, 'keep').querySelector('.plan-check-detail');
  assert.ok(narrow.some((r) => matches(note, r.sel) && /grid-column|grid-row|grid-area|flex-basis|flex\s*:|width\s*:|order\s*:/.test(r.body)),
    `a narrow rule places the run: ${narrow.map((r) => r.sel).join(' | ')}`);
  // The sentence wraps there, never cut with an ellipsis (the plain still wraps it).
  const label = itemOf(host, 'keep').querySelector('.plan-check-label');
  const text = itemOf(host, 'keep').querySelector('.plan-check-text');
  assert.ok(narrow.some((r) => matches(label, r.sel) && /white-space\s*:\s*normal/.test(r.body) && /text-overflow\s*:\s*clip/.test(r.body)
    && /overflow\s*:\s*visible/.test(r.body)), 'a narrow rule lets the sentence wrap');
  assert.ok(narrow.some((r) => matches(text, r.sel) && /flex-wrap\s*:\s*wrap/.test(r.body)), 'its text cell wraps');
});

// ── Slice 13 (R-po-3): the criteria picks on the page, one plain row per pick ─────────────────────────────────────────
test('slice 13: the picks record draws one row per pick; Show lists the other answers; a label is drawn as text', () => {
  const picks = rec('picks', 'requirement-picks', 'Approval plan-n_reqrefine-1: 2 decision(s) recorded.', { facts: { count: 2, picks: [
    { id: 'd-1', choice: 'managers', question: 'Who can override the gate?', label: 'Release managers only', others: ['Every maintainer', 'Nobody'] },
    { id: 'd-2', choice: 'x', question: 'Scope', label: '<b>x</b>', others: ['<b>y</b>'] },
  ] } });
  const opts = s4Opts();
  const host = paintTab(s4Feature({ history: [picks] }), opts);
  assert.deepEqual(itemsOf(sectionOf(host, 'you')).map((li) => li.dataset.key), ['care', 'picks:d-1', 'picks:d-2']);
  assert.equal(visibleHead(sectionOf(host, 'you')), 'Decided by you · 3');
  const rows = ['picks:d-1', 'picks:d-2'].map((key) => itemOf(host, key));
  assert.deepEqual(rows.map(sentenceOf), ['Who can override the gate? Release managers only', 'Scope: <b>x</b>']);
  assert.deepEqual(rows.map(runOf), ['the whole feature', 'the whole feature']);
  const answers = (li) => [...li.querySelectorAll('.chat-rc-log-detail li')].map((x) => x.textContent);
  assert.deepEqual(rows.map(answers), [['Every maintainer', 'Nobody'], ['<b>y</b>']]);
  assert.equal(host.querySelector('ul.plan-checks b'), null, 'text, never markup');
  const show = rows[0].querySelector('.chat-rc-log-show');
  assert.equal(rows[0].querySelector('.chat-rc-log-detail').hidden, true);
  show.click();
  assert.equal(show.getAttribute('aria-expanded'), 'true');
  assert.equal(rows[0].querySelector('.chat-rc-log-detail').hidden, false);
  paintTab(s4Feature({ history: [picks, APPROVED('r2', 1, { run: 2, at: at('11:00') })] }), opts, host);
  assert.equal(itemOf(host, 'picks:d-1').querySelector('.chat-rc-log-show').getAttribute('aria-expanded'), 'true', 'still open after a repaint');
  const shown = [host.textContent, ...[...host.querySelectorAll('[title]')].map((n) => n.title)].join('\n');
  assert.doesNotMatch(shown, /decision\(s\)|plan-n_|recorded/);
});

// ── Shaper slice 5 (E1-E5, R-po-4): the Log tab is one newest-first list of time plus plain sentence ──────────────────
const LOG_TAB_LEAD = 'What happened while this feature was built, the newest first. Nothing here needs you.';
const DEV_MOVED = 'Base `dev` moved: merged into `worca/c-3` (3 commits).';
const MEANWHILE = 'The project changed meanwhile; run 3 starts from the newest version';
/** A recorded event entry of featureView's `history`. */
const logEvent = (key, source, text, o = {}) => rec(key, source, text, { kind: 'event', by: 'worca', run: 3, ...o });
/** `n` base merges, one minute apart: e-1 the oldest, e-n the newest. */
const manyEvents = (n) => Array.from({ length: n }, (_, i) => logEvent(`e-${i + 1}`, 'base', DEV_MOVED, { at: at(`10:${String(i).padStart(2, '0')}`) }));
const logFeature = ({ logFacts = { runs: [], rounds: [], checks: [] }, id = null, ...o } = {}) => {
  const f = { ...s4Feature(o), status: o.status || 'active', logFacts };
  return id ? { ...f, id } : f;
};
/** 10 members of the run-log links builder (group-page.mjs runLogItems): the first `withRun` have a run. */
const runLogs = (withRun = 3, n = 10) => Array.from({ length: n }, (_, i) => ({ key: `m${i}`, title: i === 0 ? 'Planning' : `${i} · Slice ${i} title`,
  href: `#running/r${i}/details/logs`, hasRun: i < withRun }));
const logOpts = (o = {}) => s4Opts({ expert: true, runLogs: [], ...o });
const paintLog = (f, opts = logOpts(), host = null) => {
  const el = host || doc.createElement('div');
  if (!host) doc.body.replaceChildren(el);
  assert.equal(typeof FeatureView.paintFeatureLogTab, 'function', 'feature-view.mjs exports paintFeatureLogTab');
  flagged(() => FeatureView.paintFeatureLogTab(doc, el, f, opts));
  return el;
};
const logLead = (host) => host.querySelector(':scope > p.shape-log-lead');
const logList = (host) => host.querySelector(':scope > ol.shape-log-list');
const logRows = (host) => [...host.querySelectorAll(':scope > ol.shape-log-list > li')];
const logKeyOf = (li) => li.dataset.key || li.querySelector('[data-key]')?.dataset.key;
const logTextOf = (li) => li.querySelector('.plan-check-label').textContent;
const logTimeOf = (li) => li.querySelector('.plan-check-id');
const logRowOf = (host, key) => logRows(host).find((li) => logKeyOf(li) === key);
const showAll = (host) => host.querySelector('button.shape-log-all');
const logFold = (host) => host.querySelector('button.plan-check-line');
const logFoldBody = (host) => logFold(host).parentElement.querySelector(':scope > div.plan-checks');

test('slice 5 (E1): the top sentence reads "What happened while this feature was built, the newest first. Nothing here needs you."', () => {
  const host = paintLog(logFeature({ history: [logEvent('e-1', 'base', DEV_MOVED)] }));
  assert.ok(['plan-body', 'srows', 'shape-feature-logtab'].every((c) => host.classList.contains(c)));
  assert.equal(host.firstElementChild, logLead(host), 'the sentence is on top');
  assert.equal(logLead(host).textContent.trim(), LOG_TAB_LEAD);
  assert.equal(logLead(host).querySelector('a'), null, 'nothing open: no second sentence');
  assert.equal(logList(host).getAttribute('aria-label'), 'Log');
  assert.ok(logList(host).classList.contains('plan-checks'));
  assert.doesNotMatch(host.textContent, /Step log/);
});

test('slice 5 (E1): with a stop open, "1 decision is waiting for you" links to that stop; two open stops count 2 and link the first', () => {
  const f = logFeature({ history: [logEvent('e-1', 'base', DEV_MOVED)] });
  const opts = logOpts({ stops: [stopLine('run-2')] });
  const host = paintLog(f, opts);
  const a = logLead(host).querySelector('a.rd-fact-link');
  assert.equal(logLead(host).textContent, 'What happened while this feature was built, the newest first. 1 decision is waiting for you',
    'the link takes the place of "Nothing here needs you."');
  assert.equal(a.textContent, '1 decision is waiting for you');
  assert.equal(a.getAttribute('href'), '#feature/f_d3');
  assert.equal(press(a), true);
  assert.deepEqual([opts.opened, opts.shipped], [['run-2'], []]);
  const two = logOpts({ stops: [stopLine('run-2'), stopLine('run-3')] });
  paintLog(f, two, host);
  assert.equal(logLead(host).querySelector('a').textContent, '2 decisions are waiting for you');
  press(logLead(host).querySelector('a'));
  assert.deepEqual(two.opened, ['run-2']);
  paintLog(f, logOpts(), host);
  assert.equal(logLead(host).textContent.trim(), LOG_TAB_LEAD, 'answered: the second sentence goes');
  assert.equal(logLead(host).querySelector('a'), null);
});

test('slice 5 (E1): an open Ship mark links to the Ship card, and a Verifier question to its stop', () => {
  const ship = logOpts();
  const marked = paintLog(logFeature({ ship: { ready: true, mode: null }, sr: OPEN_MARK_SR }), ship);
  const a = logLead(marked).querySelector('a');
  assert.deepEqual([a?.textContent, a?.getAttribute('href')], ['1 decision is waiting for you', '#feature/f_d3/requirements/ship']);
  press(a);
  assert.deepEqual([ship.opened, ship.shipped], [[], [true]]);
  const asked = logOpts();
  const verifier = paintLog(logFeature({ next: { kind: 'stop', key: 'verifier' } }), asked);
  press(logLead(verifier).querySelector('a'));
  assert.deepEqual(asked.opened, ['verifier']);
});

test('slice 5 (E2, R-po-4): "dev moved · run 3 starts from it" is on the Log as "The project changed meanwhile; run 3 starts from the newest version", and not on Decisions', () => {
  const f = logFeature({ history: [logEvent('base', 'base', DEV_MOVED, { at: at('10:15') })],
    log: [{ key: '3-0', run: null, text: 'dev moved · run 3 starts from it', detail: [] }] });
  const host = paintLog(f);
  assert.deepEqual(logRows(host).map(logTextOf), [MEANWHILE]);
  assert.doesNotMatch(host.textContent, /dev moved|starts from it/);
  assert.equal(logTimeOf(logRows(host)[0]).textContent, '10:15', 'the time, through the page\'s timeOf');
  assert.ok(logTimeOf(logRows(host)[0]).title, 'the full date and time on the time cell');
  assert.ok(logTimeOf(logRows(host)[0]).compareDocumentPosition(logRows(host)[0].querySelector('.plan-check-label')) & 4, 'time, then sentence');
  assert.equal(logRows(host)[0].querySelector('.plan-check-mark'), null, 'no mark');
  assert.doesNotMatch(paintTab(f).textContent, /project changed|moved/, 'not on Decisions');
});

test('slice 5 (E2): an entry without a stored time shows an empty time cell and no title', () => {
  const history = [logEvent('timed', 'base', DEV_MOVED), old('untimed', DEV_MOVED, { run: 3 })];
  const host = paintLog(logFeature({ history }));
  const row = logRowOf(host, 'untimed');
  assert.equal(logTextOf(row), MEANWHILE);
  assert.ok(logTimeOf(row), 'the cell stays, so the sentences line up');
  assert.equal(logTimeOf(row).textContent, '');
  for (const n of [row, ...row.querySelectorAll('[title]')]) assert.equal(n.title, '');
  assert.deepEqual(logRows(host).map(logKeyOf), ['timed', 'untimed'], 'timed first');
});

test('slice 5 (E2): no entries show "Nothing yet." in place of the list', () => {
  const host = paintLog(logFeature());
  const empty = host.querySelector(':scope > p.empty-line.muted');
  assert.equal(empty?.textContent, 'Nothing yet.');
  assert.equal(logList(host), null);
  assert.equal(showAll(host), null);
  assert.equal(logLead(host).textContent.trim(), LOG_TAB_LEAD);
  paintLog(logFeature({ history: [logEvent('e-1', 'base', DEV_MOVED)] }), logOpts(), host);
  assert.equal(host.querySelector('p.empty-line'), null, 'a first entry takes the line\'s place');
  assert.equal(logRows(host).length, 1);
});

test('slice 5 (E5): 25 entries render 20 rows, newest first, and "Show all 25" shows all 25, removes itself and focuses the 21st row', () => {
  const host = paintLog(logFeature({ history: manyEvents(25) }));
  assert.equal(logRows(host).length, 20);
  assert.deepEqual(logRows(host).map(logKeyOf), Array.from({ length: 20 }, (_, i) => `e-${25 - i}`));
  const b = showAll(host);
  assert.equal(b?.textContent, 'Show all 25');
  assert.ok(['btn', 'btn-sm', 'btn-quiet'].every((c) => b.classList.contains(c)));
  assert.equal(b.type, 'button');
  assert.ok(logList(host).compareDocumentPosition(b) & 4, 'under the list');
  b.focus();
  b.click();
  assert.equal(logRows(host).length, 25);
  assert.deepEqual(logRows(host).map(logKeyOf), Array.from({ length: 25 }, (_, i) => `e-${25 - i}`));
  assert.equal(showAll(host), null);
  const next = logRows(host)[20];
  const focused = doc.activeElement;
  assert.ok(next === focused || next.contains(focused), `focus is on the 21st row, not ${focused.outerHTML.slice(0, 120)}`);
  assert.equal(focused.getAttribute('tabindex'), '-1');
});

test('slice 5 (E5): 19 and 20 entries have no button; 21 have "Show all 21"', () => {
  for (const n of [19, 20]) {
    const host = paintLog(logFeature({ history: manyEvents(n) }));
    assert.equal(logRows(host).length, n);
    assert.equal(showAll(host), null, String(n));
  }
  const host = paintLog(logFeature({ history: manyEvents(21) }));
  assert.equal(logRows(host).length, 20);
  assert.equal(showAll(host)?.textContent, 'Show all 21');
});

test('slice 5 (E5): a repaint keeps the full list for the same feature, a new event joins it and the focus stays; another feature starts capped', () => {
  const f = logFeature({ history: manyEvents(25) });
  const host = paintLog(f);
  showAll(host).click();
  const rows = logRows(host);
  paintLog(f, logOpts(), host);
  assert.equal(logRows(host).length, 25);
  logRows(host).forEach((li, i) => assert.equal(li, rows[i], 'the same model changes no node'));
  paintLog(logFeature({ history: manyEvents(26) }), logOpts(), host);
  assert.equal(logRows(host).length, 26);
  assert.equal(showAll(host), null);
  assert.equal(doc.activeElement.closest('li') && logKeyOf(doc.activeElement.closest('li')), 'e-5', 'the focus stays on its row');
  paintLog(logFeature({ id: 'f_other', history: manyEvents(25) }), logOpts(), host);
  assert.equal(logRows(host).length, 20);
  assert.equal(showAll(host)?.textContent, 'Show all 25');
});

test('slice 5: run started and finished lines appear for each run from stored data; a requirement count appears only on the line whose review recorded one', () => {
  const slices = [
    slice(1, 'done', { title: S4_TITLES[1], pipelineId: 'p1', requirements: { ids: [], check: { passed: 4, total: 4, items: [] } } }),
    slice(2, 'done', { title: S4_TITLES[2], pipelineId: 'p2', requirements: { ids: [], check: null } }),
    slice(3, 'running', { title: S4_TITLES[3], pipelineId: 'p3' }),
  ];
  const logFacts = { rounds: [], checks: [], runs: [
    { run: 1, startedAt: at('08:00'), finishedAt: at('09:00') },
    { run: 2, startedAt: at('09:10'), finishedAt: at('09:50') },
    { run: 3, startedAt: at('10:00'), finishedAt: null },
  ] };
  const host = paintLog(logFeature({ slices, logFacts }));
  assert.deepEqual(logRows(host).map((li) => [logTimeOf(li).textContent, logTextOf(li)]), [
    ['10:00', 'Run 3 started'], ['09:50', 'Run 2 finished'], ['09:10', 'Run 2 started'],
    ['09:00', 'Run 1 finished · 4 criteria built'], ['08:00', 'Run 1 started'],
  ]);
});

test('slice 5 (E4): no decision entry appears on the Log, and there is no separate runs list', () => {
  const history = [rec('care-1', 'care', "Effort **balanced** · Worca's pick **balanced** by ann."), SPLIT, KEPT_STOP(),
    APPROVED('r2', 1, { run: 2 }), APPROVED('r3', 0, { run: 3 }), logEvent('base', 'base', DEV_MOVED),
    rec('nn', 'not-now', 'Chat: Ship card · not now', { run: null, facts: { card: 'ship' } }), old('older', 'Gate **another** by ann.')];
  const host = paintLog(logFeature({ history, log: [{ key: 'outline', run: null, text: 'Split into 3 runs', detail: [] }] }),
    logOpts({ runLogs: runLogs(3) }));
  assert.deepEqual(logRows(host).map(logKeyOf), ['base']);
  assert.doesNotMatch(host.textContent, /split|approved|Kept|Not now|another review|Effort/i);
  assert.equal(host.querySelector('ul.gpage-logs, .gpage-log'), null);
  for (const list of host.querySelectorAll('ul, ol')) {
    assert.ok(list === logList(host) || list.closest('div.plan-checks[hidden]'), `no list but the Log and the shut fold: ${list.className}`);
  }
});

test('slice 5 (E3): the Run logs fold is present and closed for technical wording at Expert, and lists only members with a run', () => {
  const f = logFeature({ history: [logEvent('e-1', 'base', DEV_MOVED)] });
  const host = paintLog(f, logOpts({ runLogs: runLogs(3) }));
  assert.equal(host.querySelectorAll('button.plan-check-line').length, 1);
  const fold = logFold(host);
  assert.equal(fold.querySelector('.plan-fold-text').textContent, 'Run logs · 3 runs', '10 members, 3 with a run');
  assert.notEqual(fold.getAttribute('aria-expanded'), 'true');
  assert.equal(logFoldBody(host).hidden, true);
  assert.ok(logList(host).compareDocumentPosition(fold) & 4, 'below the list');
  const links = [...logFoldBody(host).querySelectorAll('a')];
  assert.deepEqual(links.map((a) => [a.textContent, a.getAttribute('href')]),
    [0, 1, 2].map((i) => ['Open logs', `#running/r${i}/details/logs`]));
  for (const title of ['Planning', '1 · Slice 1 title', '2 · Slice 2 title']) assert.ok(logFoldBody(host).textContent.includes(title), title);
  assert.doesNotMatch(logFoldBody(host).textContent, /Slice 3 title/);
  const one = paintLog(f, logOpts({ runLogs: runLogs(1) }));
  assert.equal(logFold(one).querySelector('.plan-fold-text').textContent, 'Run logs · 1 run');
});

test('slice 5 (E3): no fold below Expert, in plain wording at any level, or when no member has a run', () => {
  const f = logFeature({ history: [logEvent('e-1', 'base', DEV_MOVED)] });
  for (const [name, o] of [['technical below Expert', { expert: false, runLogs: runLogs(3) }],
    ['plain at Expert', { plain: true, expert: true, runLogs: runLogs(3) }],
    ['plain below Expert', { plain: true, expert: false, runLogs: runLogs(3) }],
    ['no member with a run', { runLogs: runLogs(0) }], ['no members', { runLogs: [] }]]) {
    const host = paintLog(f, logOpts(o));
    assert.equal(logFold(host), null, name);
    assert.doesNotMatch(host.textContent, /Run logs|Open logs/, name);
    assert.equal(logRows(host).length, 1, name);
  }
});

test('slice 5 (E3): an open fold stays open across repaints, and goes when the wording turns plain', () => {
  const opts = logOpts({ runLogs: runLogs(3) });
  const host = paintLog(logFeature({ history: manyEvents(2) }), opts);
  const fold = logFold(host);
  fold.click();
  assert.equal(logFoldBody(host).hidden, false);
  paintLog(logFeature({ history: manyEvents(2) }), opts, host);
  paintLog(logFeature({ history: manyEvents(3) }), logOpts({ runLogs: runLogs(4) }), host);
  assert.equal(logFold(host), fold, 'the same fold');
  assert.equal(fold.getAttribute('aria-expanded'), 'true');
  assert.equal(logFoldBody(host).hidden, false);
  assert.equal(fold.querySelector('.plan-fold-text').textContent, 'Run logs · 4 runs');
  assert.equal(logRows(host).length, 3);
  paintLog(logFeature({ history: manyEvents(3) }), logOpts({ plain: true, runLogs: runLogs(4) }), host);
  assert.equal(logFold(host), null, 'the reader\'s lead arrived: plain has no fold');
});

test('slice 5: a changed log keeps the waiting link and its focus', () => {
  const opts = logOpts({ stops: [stopLine('run-2')] });
  const host = paintLog(logFeature({ history: manyEvents(2) }), opts);
  const a = logLead(host).querySelector('a');
  a.focus();
  paintLog(logFeature({ history: manyEvents(3) }), opts, host);
  assert.equal(logLead(host).querySelector('a'), a);
  assert.equal(doc.activeElement, a);
});

test('slice 5: plain wording shows no requirement id and names runs by title', async () => {
  const { isPlainLead } = await import('../src/shared/answerer.mjs');
  const titles = { 1: 'R-po-1 · Store tags', 2: 'Email service and queue · R-po-2', 3: 'R-ux-4, Retry logic' };
  const logFacts = { runs: [{ run: 1, startedAt: at('08:00'), finishedAt: null }], checks: [],
    rounds: [{ run: 2, round: 2, request: 'Meet R-po-2 first', startedAt: at('09:00') }] };
  const f = logFeature({ history: [logEvent('base', 'base', DEV_MOVED)], logFacts });
  const paint = (lead) => paintLog(f, logOpts({ plain: isPlainLead(lead), runTitleOf: (n) => titles[n] || '', runLogs: runLogs(3) }));
  const plain = paint('product');
  assert.doesNotMatch(plain.textContent, R_ID);
  for (const n of plain.querySelectorAll('[title]')) assert.doesNotMatch(n.title, R_ID);
  assert.equal(logTextOf(logRowOf(plain, 'base')), 'The project changed meanwhile; Retry logic starts from the newest version');
  assert.equal(logTextOf(logRowOf(plain, 'run-1-started')), 'Store tags started');
  assert.match(logTextOf(logRowOf(plain, 'round-2-2')), /^Email service and queue: round 2 of changes/);
  const technical = paint('architect');
  assert.equal(logTextOf(logRowOf(technical, 'base')), MEANWHILE);
  assert.equal(logTextOf(logRowOf(technical, 'round-2-2')), 'Run 2: round 2 of changes · Meet R-po-2 first');
});

test('slice 5: a line made of a person\'s text is drawn as text, never as markup', () => {
  const logFacts = { runs: [], checks: [], rounds: [{ run: 2, round: 2, request: MARKUP, startedAt: at('09:00') }] };
  const host = paintLog(logFeature({ logFacts }));
  assert.ok(logTextOf(logRows(host)[0]).includes(MARKUP));
  assert.equal(host.querySelectorAll('img').length, 0);
});

test('slice 5: the Log\'s Show all button and Run logs fold head start at the left of the tab', async () => {
  const { cssRules } = await import('./helpers/css-rules.mjs');
  const rules = cssRules(readFileSync(new URL('../ui/public/shape/shape-it.css', import.meta.url), 'utf8'));
  const host = paintLog(logFeature({ history: manyEvents(25) }), logOpts({ runLogs: runLogs(3) }));
  const matches = (el, sel) => { try { return el.matches(sel); } catch { return false; } };
  for (const el of [showAll(host), logFold(host)]) {
    assert.ok(el, 'the fixture paints the control');
    assert.ok(rules.some((r) => !r.media && matches(el, r.sel) && /justify-self\s*:\s*start/.test(r.body)), el.className);
  }
});

test('slice 5: the Log\'s top sentence takes the Decisions sentence\'s style', async () => {
  const { cssRules } = await import('./helpers/css-rules.mjs');
  const rules = cssRules(readFileSync(new URL('../ui/public/shape/shape-it.css', import.meta.url), 'utf8'));
  const of = (cls) => rules.filter((r) => r.sel.split(',').some((s) => new RegExp(`\\.${cls}(?![\\w-])`).test(s)));
  assert.ok(of('shape-decisions-lead').length > 0, 'the fixture: the Decisions sentence has its rules');
  for (const r of of('shape-decisions-lead')) assert.match(r.sel, /\.shape-log-lead(?![\w-])/, r.sel);
});

// ── Slice 12 (H9, D4): a marked feature's tabs count criteria with the flag on; the flag off keeps today's words ────────
const reqsCapOf = (el) => el.querySelector('p.cap.shape-feature-reqs-cap').textContent;

test('H9 Requirements tab: flag on, the caption counts criteria ("1 criterion" for one, "0 criteria" for none); flag off, today\'s', () => {
  assert.equal(reqsCapOf(gridReqs()), '5 criteria · 4 owned by a run · 1 you confirm');
  const care = d3Feature().ship.smallRuns.care;
  const kinds = [{ id: 'R-ux-2', kind: 'confirmed', role: 'design' }];
  const sr = shipLedger({ agreed: [{ id: 'R-ux-2', text: 'The words say who confirms' }], kinds, acceptance: [], runs: D3_RUNS('done') });
  const one = feature({ id: 'f_h9_1', requirementKinds: kinds, ship: { ready: true, mode: null, smallRuns: { ...sr, care, base: 'main', order: [] } } });
  assert.equal(reqsCapOf(gridReqs(one)), '1 criterion · 0 owned by a run · 1 you confirm');
  const none = feature({ id: 'f_h9_0', requirementKinds: [], ship: { ready: false, mode: null, smallRuns: { owned: [], confirmed: [], care, base: 'main', order: [] } } });
  assert.equal(reqsCapOf(gridReqs(none)), '0 criteria');
  assert.equal(reqsCapOf(reqs()), '5 requirements · 4 owned by a run · 1 you confirm', 'flag off: today');
  assert.equal(reqsCapOf(reqs(one)), '1 requirement · 0 owned by a run · 1 you confirm', 'flag off: today');
});

test('H9 Decisions tab: flag on, the agreed row and a stop kept for 2 read criteria; flag off, today\'s words', () => {
  const agreed = rec('reqs', 'requirements', 'Requirements approval **approve** by ann.', { facts: { decision: 'approve' } });
  const kept2 = KEPT_STOP({ key: 'keep2', facts: { option: 'keep', short: 'keep', ask: 'concern', plan: 'approve', reason: 'requirement', ids: ['R-ux-4', 'R-ux-5'] } });
  const f = s4Feature({ history: [agreed, kept2] });
  const on = paintTab(f);
  assert.match(sentenceOf(itemOf(on, 'reqs')), /^The criteria were agreed\b/);
  assert.equal(sentenceOf(itemOf(on, 'keep2')), 'Kept 2 criteria as agreed');
  for (const key of ['reqs', 'keep2']) assert.doesNotMatch(`${itemOf(on, key).textContent}\n${rowTitle(itemOf(on, key))}`, /requirement|criterions/i, key);
  const off = doc.createElement('div');
  doc.body.replaceChildren(off);
  paintFeatureDecisions(doc, off, f, s4Opts());
  assert.equal(sentenceOf(itemOf(off, 'reqs')), 'The requirements were agreed', 'flag off: today');
  assert.equal(sentenceOf(itemOf(off, 'keep2')), 'Kept 2 requirements as agreed', 'flag off: today');
});

test('H9 Log tab: flag on, a finished run counts the criteria built ("1 criterion" for one); flag off, today\'s', () => {
  const slices = [
    slice(1, 'done', { title: S4_TITLES[1], pipelineId: 'p1', requirements: { ids: [], check: { passed: 4, total: 4, items: [] } } }),
    slice(2, 'done', { title: S4_TITLES[2], pipelineId: 'p2', requirements: { ids: [], check: { passed: 1, total: 1, items: [] } } }),
  ];
  const logFacts = { rounds: [], checks: [], runs: [{ run: 1, startedAt: at('08:00'), finishedAt: at('09:00') }, { run: 2, startedAt: at('09:10'), finishedAt: at('09:50') }] };
  const f = logFeature({ slices, logFacts });
  const finished = (host) => logRows(host).map(logTextOf).filter((t) => /finished/.test(t));
  assert.deepEqual(finished(paintLog(f)), ['Run 2 finished · 1 criterion built', 'Run 1 finished · 4 criteria built']);
  const off = doc.createElement('div');
  doc.body.replaceChildren(off);
  FeatureView.paintFeatureLogTab(doc, off, f, logOpts());
  assert.deepEqual(finished(off), ['Run 2 finished · 1 requirement built', 'Run 1 finished · 4 requirements built'], 'flag off: today');
});
