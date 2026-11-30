// test/ui-ship-card.test.mjs — Shaper s4: the Ship card, one renderer for the chat card and the group page / Plans tab.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { renderShipCard, buildShipChatCard, shipSummaryLine, setShipDialogOpener } from '../ui/public/shape/ship-card.mjs';
// A namespace read, so a missing new export (firstOpenControl) fails only its own tests, not the whole file.
import * as ShipCard from '../ui/public/shape/ship-card.mjs';
// Slice 7: the judged ledger, as the server builds it with the flag on.
import { shipLedger } from '../src/shared/shape/ship-ledger.mjs';
import { icon } from '../ui/public/icons.mjs';
import { ROLE_ICONS, NO_ROLE_ICON } from '../ui/public/chat/role-picker.mjs';
import { perspectiveOfRole } from '../src/shared/shape/feature-record.mjs';
import { readFileSync } from 'node:fs';
import { cssRules } from './helpers/css-rules.mjs';

const doms = [];
afterEach(() => { for (const d of doms.splice(0)) d.window.close(); });
const docOf = () => { const d = new JSDOM('<!doctype html><body></body>'); doms.push(d); return d.window.document; };
const tick = () => new Promise((r) => setTimeout(r, 0));
const READY = { type: 'ship', featureId: 'feat_1', title: 'Charts', runs: 3, files: 12, added: 840, deleted: 120, suggested: 'one',
  release: { version: 'v1.12.0', from: 'tag', lastTag: 'v1.11.0', packageVersion: null } };
const chat = (block, post = async () => ({})) => {
  const doc = docOf(); const posts = []; const said = [];
  const ctx = { doc, postCard: async (b, body) => { posts.push(body); return post(b, body); }, announce: (t) => said.push(t) };
  const { el } = buildShipChatCard(block, ctx);
  doc.body.appendChild(el);
  return { el, posts, said };
};
const buttons = (el) => [...el.querySelectorAll('.ask-mcard-actions button')];

test('ready (one ship flow): Ready to ship + Create PR opens the shared dialog; no Stacked PRs / One PR buttons', async () => {
  const stale = [];
  setShipDialogOpener((id) => { stale.push(id); });
  const opened = [];
  setShipDialogOpener((id, o) => { opened.push(id); assert.ok(o.opener && o.card); });   // a second app boot replaces the first opener
  const { el, posts } = chat({ id: 'card_00000001', state: 'proposed', card: READY });
  assert.equal(el.querySelector('.ask-mcard-kind').textContent, 'Ship');
  assert.equal(el.querySelector('.ask-mcard-title').textContent, 'Charts');
  assert.deepEqual(buttons(el).map((b) => b.textContent), ['Not now', 'Create PR']);
  assert.ok(el.querySelector('[data-act="ship-create"]').classList.contains('btn-primary'));
  assert.ok(el.querySelector('[data-act="ship-not-now"]').classList.contains('ask-card-not-now'));
  assert.equal(el.querySelector('.ask-shipcard-stats').textContent, '3 runs · 12 files · +840 −120', 'the kind chip says Ship: the line is the facts');
  assert.equal(el.querySelector('.ask-shipcard-why').textContent, 'This feature adds 840 lines: one PR is easier to review.');
  assert.equal(el.querySelectorAll('.release-row').length, 0, 'the release row lives in the dialog');
  assert.equal(buttons(el).filter((b) => /Stacked PRs|One PR/.test(b.textContent)).length, 0);
  assert.equal(el.dataset.shipFeature, 'feat_1');
  const btn = el.querySelector('[data-act="ship-create"]');
  btn.click();
  assert.deepEqual([btn.disabled, btn.getAttribute('aria-busy')], [true, 'true'], 'busy while the dialog loads');
  btn.click();                                             // a double click opens one dialog
  await tick();
  assert.deepEqual([opened, stale], [['feat_1'], []]);
  assert.deepEqual([btn.disabled, btn.hasAttribute('aria-busy')], [false, false]);
  assert.deepEqual(posts, [], 'nothing is posted from the card');
  setShipDialogOpener(null);
});

test('ready: no dialog opener says where to create the PR; a failed open shows its error and enables Create PR again', async () => {
  setShipDialogOpener(null);
  const { el } = chat({ id: 'card_00000001', state: 'proposed', card: READY });
  const btn = el.querySelector('[data-act="ship-create"]');
  btn.click();
  assert.equal(el.querySelector('.ask-card-err').textContent, 'Open the feature page to create its PR');
  setShipDialogOpener(async () => { throw new Error('HTTP 500'); });
  btn.click(); await tick(); await tick();
  assert.equal(el.querySelector('.ask-card-err').textContent, 'HTTP 500');
  assert.equal(btn.disabled, false);
  setShipDialogOpener(null);
});

test('Not now posts not-now', async () => {
  const { el, posts } = chat({ id: 'card_00000001', state: 'proposed', card: READY });
  el.querySelector('[data-act="ship-not-now"]').click(); await tick();
  assert.deepEqual(posts, [{ verb: 'not-now' }]);
});

test('applied: the Shipped chip, As one PR, View PR, the closed drafts and the release line', () => {
  const { el } = chat({ id: 'card_00000001', state: 'applied',
    card: { ...READY, result: { mode: 'one', prUrl: 'https://github.com/o/r/pull/9', closed: 3, release: { version: 'v1.12.0', url: null, error: null } } } });
  assert.equal(el.querySelector('.ask-mcard-kind').textContent, 'Shipped');
  assert.match(el.querySelector('.ask-shipcard-done').textContent, /^As one PR · View PR$/);
  assert.equal(el.querySelector('.ask-shipcard-pr').href, 'https://github.com/o/r/pull/9');
  assert.equal(el.querySelector('.ask-shipcard-closed').textContent, 'Closed 3 drafts');
  assert.equal(el.querySelector('.ask-shipcard-rel').textContent, 'Release v1.12.0 · draft after merge');
  assert.equal(el.querySelectorAll('button').length, 0);
  const made = chat({ id: 'c', state: 'applied', card: { ...READY, result: { mode: 'stacked', prUrl: null, closed: 0,
    release: { version: 'v1.12.0', url: 'https://github.com/o/r/releases/tag/v1.12.0', error: null } } } }).el;
  assert.equal(made.querySelector('.ask-shipcard-done').textContent, 'As stacked PRs', 'the kind chip says Shipped: the line says how');
  assert.equal(made.querySelector('.ask-shipcard-closed'), null);
  assert.equal(made.querySelector('.ask-shipcard-rel').textContent, 'Draft release v1.12.0 · open it');
  const failed = chat({ id: 'c', state: 'applied', card: { ...READY, result: { mode: 'one', prUrl: null, closed: 0,
    release: { version: 'v1.12.0', url: null, error: 'tag exists' } } } }).el;
  assert.equal(failed.querySelector('.ask-shipcard-rel').textContent, 'Draft release v1.12.0 failed: tag exists');
});

test('declined: the stub', () => {
  const { el } = chat({ id: 'card_00000001', state: 'declined', card: READY });
  assert.equal(el.textContent, 'Not shipped yet · ship it from the feature page');
  assert.equal(el.querySelectorAll('button').length, 0);
});

test('waiting (group page): the line and no buttons; no onNotNow → no Not now', () => {
  const el = renderShipCard(docOf(), { phase: 'waiting', runs: 3 }, {});
  assert.equal(el.textContent, 'Ship card comes when all 3 runs are done, here and in the chat.');
  assert.equal(el.querySelectorAll('button').length, 0);
  const ready = renderShipCard(docOf(), { phase: 'ready', featureId: 'feat_1', title: 'Charts', runs: 3, suggested: 'stacked', added: 2000 }, {});
  assert.deepEqual(buttons(ready).map((b) => b.textContent), ['Create PR']);
});

test('shipSummaryLine leaves out unknown counts', () => {
  assert.equal(shipSummaryLine({ runs: 1 }), '1 run');
  assert.equal(shipSummaryLine({ runs: 2, files: 1, added: 5, deleted: null }), '2 runs · 1 file · +5 −0');
});

test('s5: Ask for changes shows in ready and applied, never in waiting or declined; the chat card posts the feature ref', async () => {
  const onAskChanges = async () => {};
  for (const phase of ['ready', 'applied']) assert.ok(renderShipCard(docOf(), { phase, title: 'Charts', result: { mode: 'one' } }, { onAskChanges }).querySelector('.ask-changes'), phase);
  for (const phase of ['waiting', 'declined']) assert.equal(renderShipCard(docOf(), { phase, title: 'Charts' }, { onAskChanges }).querySelector('.ask-changes'), null, phase);
  assert.equal(renderShipCard(docOf(), { phase: 'ready', title: 'Charts' }, {}).querySelector('.ask-changes'), null, 'no handler: no field');
  const doc = docOf(); const sent = [];
  const block = { kind: 'card', id: 'card_1', state: 'applied', card: { ...READY, result: { mode: 'one' } } };
  const ctx = { doc, postCard: async () => ({}), postChanges: async (ref, t) => { sent.push([ref, t]); } };
  const { el } = buildShipChatCard(block, ctx);
  const input = el.querySelector('.ask-changes-input');
  input.value = 'one more'; input.dispatchEvent(new doc.defaultView.Event('input'));
  el.querySelector('.ask-changes-send').click(); await tick();
  assert.deepEqual(sent, [[{ featureId: 'feat_1' }, 'one more']]);
});

// ── Shaper requirements s3 (3.B): the acceptance ledger on the ready and applied card ────────────────────────────────
const AGREED = [{ id: 'R-po-1', text: 'Export the report as CSV' }, { id: 'R-sec-2', text: 'Sign every export' }];
const LEDGER = (entries = []) => ({ agreed: AGREED, entries, covered: ['R-po-1'] });
const ledgerCard = (entries, onMark, phase = 'ready') => {
  const doc = docOf();
  const el = renderShipCard(doc, { phase, featureId: 'feat_1', title: 'Charts', runs: 2, acceptance: LEDGER(entries),
    result: phase === 'applied' ? { mode: 'one' } : null }, { onMark });
  doc.body.appendChild(el);
  const $ = (q) => el.querySelector(q);
  const btn = (id, mark) => $(`[data-act="ship-mark-${id}-${mark}"]`);
  const labels = () => [...el.querySelectorAll('.plan-check-row .plan-check-label')].map((x) => x.textContent);
  const marks = () => [...el.querySelectorAll('.plan-check-row .plan-check-mark')].map((x) => x.getAttribute('aria-label'));
  return { doc, el, $, btn, labels, marks };
};
const deferred = () => { let resolve; const p = new Promise((r) => { resolve = r; }); return { p, resolve }; };

test('ledger: 1 unmarked row keeps Create PR disabled without btn-primary and says "· 1 left"; picking Met saves only its own entry (the server merges per id) and makes it primary', async () => {
  const sent = [];
  const { $, btn, labels, marks, el } = ledgerCard([{ id: 'R-sec-2', mark: 'dropped', reason: 'later' }],
    async (entries) => { sent.push(entries); return { ok: true }; });
  const create = $('[data-act="ship-create"]');
  assert.deepEqual([create.disabled, create.classList.contains('btn-primary')], [true, false]);
  assert.equal($('.ask-shipcard-left').textContent, 'Mark every requirement before you create the PR · 1 left');
  assert.equal($('.plan-check-line .plan-fold-text').textContent, 'Requirements 1/2 · 1 to fix');
  assert.deepEqual(labels(), ['R-po-1 · Export the report as CSV', 'R-sec-2 · Sign every export · later'], 'ready labels carry no state word');
  assert.deepEqual(marks(), ['not marked', 'dropped']);
  assert.equal($('.plan-check-detail').textContent, 'covered by the diff');
  const group = el.querySelector('.seg-sm[role="group"]');
  assert.equal(group.getAttribute('aria-label'), 'R-po-1 mark');
  assert.deepEqual([...group.querySelectorAll('button')].map((b) => [b.textContent, b.getAttribute('aria-pressed')]),
    [['Met', 'false'], ['Not met', 'false'], ['Dropped', 'false']], 'no button pressed while unmarked');
  btn('R-po-1', 'met').focus();
  btn('R-po-1', 'met').click(); await tick();
  assert.deepEqual(sent, [[{ id: 'R-po-1', mark: 'met' }]], 'no stale copy of another row\'s mark');
  assert.deepEqual([create.disabled, create.classList.contains('btn-primary'), $('.ask-shipcard-left').hidden], [false, true, true]);
  assert.equal(btn('R-po-1', 'met').getAttribute('aria-pressed'), 'true');
  assert.equal(el.ownerDocument.activeElement, btn('R-po-1', 'met'), 'focus stays on the picked button');
});

test('ledger: a refused save shows the error, repaints the previous mark and label, and returns the focus to its pressed button', async () => {
  const { $, btn, labels, el } = ledgerCard([{ id: 'R-po-1', mark: 'met' }, { id: 'R-sec-2', mark: 'met' }],
    async () => ({ ok: false, error: 'the feature already shipped' }));
  const create = $('[data-act="ship-create"]');
  btn('R-po-1', 'not-met').click();
  assert.equal(create.disabled, true, 'a picked Not met without its text counts as unmarked');
  const input = el.querySelectorAll('.ask-shipcard-mark input')[0];
  assert.deepEqual([input.hidden, input.placeholder], [false, 'Where it moved']);
  input.value = 'Run 5';
  input.dispatchEvent(new input.ownerDocument.defaultView.KeyboardEvent('keydown', { key: 'Enter' })); await tick();
  assert.equal($('.ask-card-err').textContent, 'the feature already shipped');
  assert.deepEqual([btn('R-po-1', 'met').getAttribute('aria-pressed'), btn('R-po-1', 'not-met').getAttribute('aria-pressed')], ['true', 'false']);
  assert.equal(labels()[0], 'R-po-1 · Export the report as CSV');
  assert.equal(input.hidden, true);
  assert.equal(el.ownerDocument.activeElement, btn('R-po-1', 'met'));
  assert.equal(create.disabled, false, 'every row is still marked');
});

test('ledger: Not met with an empty field saves nothing; Enter with text saves once', async () => {
  const sent = [];
  const { btn, el, labels } = ledgerCard([], async (entries) => { sent.push(entries); return { ok: true }; });
  btn('R-sec-2', 'not-met').click();
  const input = el.querySelectorAll('.ask-shipcard-mark input')[1];
  const key = () => input.dispatchEvent(new input.ownerDocument.defaultView.KeyboardEvent('keydown', { key: 'Enter' }));
  input.value = '   '; key(); input.dispatchEvent(new input.ownerDocument.defaultView.FocusEvent('blur')); await tick();
  assert.deepEqual(sent, []);
  input.value = 'Run 5'; key(); await tick();
  assert.deepEqual(sent, [[{ id: 'R-sec-2', mark: 'not-met', target: 'Run 5' }]]);
  assert.equal(labels()[1], 'R-sec-2 · Sign every export · moved to Run 5');
});

test('ledger: while a save is pending the row is aria-busy and every picker is disabled; Create PR stays disabled after its own click while a row is unmarked', async () => {
  const d = deferred();
  const { $, btn, el } = ledgerCard([], () => d.p);
  btn('R-po-1', 'met').click();
  const wraps = [...el.querySelectorAll('.ask-shipcard-mark')];
  assert.equal(wraps[0].getAttribute('aria-busy'), 'true');
  assert.equal(wraps[1].hasAttribute('aria-busy'), false, 'only the saving row');
  assert.ok([...el.querySelectorAll('.ask-shipcard-mark button')].every((b) => b.disabled));
  d.resolve({ ok: true }); await tick();
  assert.equal(wraps[0].hasAttribute('aria-busy'), false);
  assert.ok([...el.querySelectorAll('.ask-shipcard-mark button')].every((b) => !b.disabled));
  // A dialog opener cannot unlock an unmarked ledger through the click's finally (the old re-enable).
  setShipDialogOpener(async () => { throw new Error('HTTP 500'); });
  const create = $('[data-act="ship-create"]');
  create.disabled = false; create.click(); await tick(); await tick();
  assert.equal(create.disabled, true, 'R-sec-2 is still unmarked');
  setShipDialogOpener(null);
});

test('ledger: the applied card draws no picker and no "left" line, with the full words', () => {
  const { el, labels, marks } = ledgerCard([{ id: 'R-po-1', mark: 'met' }, { id: 'R-sec-2', mark: 'not-met', target: 'Run 5' }], null, 'applied');
  assert.equal(el.querySelector('.ask-shipcard-mark'), null);
  assert.equal(el.querySelector('.ask-shipcard-left'), null);
  assert.equal(el.querySelector('.plan-check-line .plan-fold-text').textContent, 'Requirements 2/2');
  assert.deepEqual(labels(), ['R-po-1 · Export the report as CSV · met', 'R-sec-2 · Sign every export · not met · moved to Run 5']);
  assert.deepEqual(marks(), ['met', 'not met']);
});

test('ledger: no acceptance draws today\'s card (no fold, no pickers, Create PR primary)', () => {
  const { el } = chat({ id: 'card_00000001', state: 'proposed', card: READY });
  assert.equal(el.querySelector('.plan-check-line'), null);
  assert.equal(el.querySelector('.ask-shipcard-mark'), null);
  assert.equal(el.querySelector('.ask-shipcard-left'), null);
  assert.deepEqual([el.querySelector('[data-act="ship-create"]').disabled, el.querySelector('[data-act="ship-create"]').classList.contains('btn-primary')], [false, true]);
});

test('chat card: marks go through saveAcceptance; the server\'s new ledger is taken in place, any other change rebuilds', async () => {
  const doc = docOf(); const saved = [];
  const block = { kind: 'card', id: 'card_1', state: 'proposed', card: { ...READY, acceptance: LEDGER([]) } };
  const ctx = { doc, postCard: async () => ({}), saveAcceptance: async (id, entries) => { saved.push([id, entries]); return { ok: true }; } };
  const { el, handle } = buildShipChatCard(block, ctx);
  doc.body.appendChild(el);
  el.querySelector('[data-act="ship-mark-R-po-1-met"]').click(); await tick();
  assert.deepEqual(saved, [['feat_1', [{ id: 'R-po-1', mark: 'met' }]]]);
  handle.blockChanged({ ...block, card: { ...block.card, acceptance: LEDGER([{ id: 'R-po-1', mark: 'met' }, { id: 'R-sec-2', mark: 'met' }]) } });
  assert.equal(el.querySelector('[data-act="ship-create"]').disabled, false, 'another tab marked the rest');
  assert.throws(() => handle.blockChanged({ ...block, state: 'applied' }));
  assert.equal('handle' in buildShipChatCard({ ...block, card: READY }, ctx), false, 'no ledger, no handle');
});


// ---- Feature D1: the small-runs Ship (m.smallRuns, featureView's ship.smallRuns) ----
const SR_ROW = (state, at = null, mark = state === 'confirmed' ? 'met' : null, reason = null) => ({ id: 'R-comp-4', text: 'The data stays in the EU', role: 'compliance',
  roleLabel: 'Compliance', state, mark, reason, at });
const SR = (over = {}) => ({
  confirmed: [SR_ROW('waiting')],
  owned: [{ id: 'R-po-1', text: 'People see it', run: 1, status: 'holds' }, { id: 'R-po-2', text: 'People pin it', run: 2, status: 'gap-accepted' }],
  waiting: ['R-comp-4'], blocked: true, reason: 'Waiting for Compliance to confirm R-comp-4', met: { met: 1, total: 3 },
  care: { choice: "Balanced · Worca's pick", outcome: null, line: "Care: Balanced · Worca's pick" },
  base: 'dev',
  order: [{ index: 1, pipelineId: 'p1', title: 'Pin charts', pr: null, onto: null }, { index: 3, pipelineId: 'p3', title: 'Share', pr: null, onto: null },
    { index: 2, pipelineId: 'p2', title: 'Search', pr: null, onto: null }],
  ...over,
});
const READY_SR = SR({ confirmed: [SR_ROW('confirmed', '2026-11-22T16:55:00.000Z')], waiting: [], blocked: false, reason: null, met: { met: 2, total: 3 } });
const DONE_SR = SR({ ...READY_SR, order: [
  { index: 1, pipelineId: 'p1', title: 'Pin charts', pr: { number: 11, url: 'https://x/pull/11' }, onto: null },
  { index: 3, pipelineId: 'p3', title: 'Share', pr: { number: 12, url: 'https://x/pull/12' }, onto: 11 },
  { index: 2, pipelineId: 'p2', title: 'Search', pr: { number: 13, url: 'https://x/pull/13' }, onto: null }] });
let srFeature = 0;
const srCard = (sr, { phase = 'ready', onConfirm = async () => ({ ok: true }), onAcknowledge = async () => ({ ok: true }), onAnswer = async () => ({ ok: true }), onAddFixRuns = async () => ({ ok: true }), countShown = false, titleShown = false, featureId = `feat_sr${++srFeature}`, plain, flags = 'shaperSmallRuns', prepare } = {}) => {
  const doc = docOf();
  doc.documentElement.dataset.flags = flags;
  if (prepare) prepare(doc);
  const el = renderShipCard(doc, { phase, featureId, title: 'Charts', runs: 3, smallRuns: sr, result: phase === 'applied' ? { mode: 'stacked' } : null,
    ...(plain === undefined ? {} : { plain }) },
    { onConfirm, onAcknowledge, onAnswer, onAddFixRuns, countShown, titleShown });
  doc.body.appendChild(el);
  return { el, doc };
};
const markBtn = (el, mk = 'met') => el.querySelector(`[data-act="ship-mark-R-comp-4-${mk}"]`);
const reasonIn = (el) => el.querySelector('[data-act="ship-mark-R-comp-4-text"]');
/** Chromium blurs a button it disables (jsdom does not): blur first, then set (rule focus-after-disable). */
const blurOnDisable = (doc) => {
  const proto = doc.defaultView.HTMLButtonElement.prototype;
  const desc = Object.getOwnPropertyDescriptor(proto, 'disabled');
  Object.defineProperty(proto, 'disabled', { configurable: true, get() { return desc.get.call(this); }, set(v) { if (v) this.blur(); desc.set.call(this, v); } });
};

test('D1 blocked: the title and count line say what is left, a Met / Not met / Dropped group sits in the row, Create 3 PRs is off with its reason', () => {
  const { el } = srCard(SR());
  assert.ok(el.classList.contains('is-small-runs'));
  assert.equal(el.querySelector('.ask-shipcard-why'), null, 'no visible reason line');
  assert.equal(el.querySelector('.ask-shipcard-stats').textContent, 'Your turn: mark 1 requirement');
  assert.equal(countLine(el).textContent, '1 to mark');
  const row = confirmedRows(el)[0];
  const seg = markBtn(el).closest('.seg.seg-sm');
  assert.equal(seg.getAttribute('role'), 'group');
  assert.equal(seg.getAttribute('aria-label'), 'Mark R-comp-4');
  assert.ok(row.contains(seg), 'the picker is inside its row');
  assert.ok(seg.closest('.ask-shipcard-ctl'), 'in the control cell');
  assert.deepEqual([...seg.querySelectorAll('button')].map((b) => [b.textContent, b.getAttribute('aria-pressed'), b.className]),
    [['Met', 'false', ''], ['Not met', 'false', ''], ['Dropped', 'false', '']], 'quiet: no primary, nothing pressed');
  assert.equal(reasonIn(el), null);
  assert.equal(row.querySelector('.plan-check-id').textContent, 'R-comp-4');
  assert.equal(row.querySelector('.plan-check-label').textContent, 'The data stays in the EU');
  assert.equal(row.querySelector('.plan-check-detail'), null, 'no grey helper line');
  assert.ok(row.closest('.srows'));
  const fold = el.querySelector('.plan-check-line');
  assert.equal(fold.querySelector('.plan-fold-text').textContent, 'Checked by the runs and the Verifier');
  assert.deepEqual([...el.querySelectorAll('.ask-shipcard-owned .plan-check-detail')].map((d) => d.textContent), ['run 1 · holds', 'run 2 · gap accepted']);
  const care = el.querySelectorAll('.rd-kv-row[data-fact="care"]');
  assert.equal(care.length, 1);
  assert.equal(care[0].querySelector('.rd-kv-v').textContent, "Balanced · Worca's pick");
  const create = createBtn(el);
  assert.equal(create.textContent, 'Create 3 PRs');
  assert.deepEqual([create.hasAttribute('disabled'), create.getAttribute('aria-disabled'), create.classList.contains('btn-primary'), create.getAttribute('aria-describedby')],
    [false, 'true', false, null]);
  assert.equal(create.getAttribute('aria-description'), 'Blocked: 1 to mark');
  assert.equal(el.querySelectorAll('.btn-primary').length, 0);
});

test('D1 ready: one primary (Create 3 PRs), no Answer, a Met row reads "Met by you" with a quiet Change, no reason', () => {
  const { el } = srCard(READY_SR);
  assert.equal(el.querySelector('.ask-shipcard-stats').textContent, 'Your turn: create 3 PRs');
  assert.equal(el.querySelector('.ask-mcard-title').textContent, 'Charts', 'the feature page has no title of its own above the card');
  const chat = srCard(READY_SR, { titleShown: true }).el;
  assert.deepEqual([chat.querySelector('.ask-mcard-title'), chat.querySelector('.ask-mcard-kind').textContent], [null, 'Ship'],
    "titleShown: the Chat card's head names the feature, the Ship card only its step");
  assert.equal((chat.textContent.match(/Charts/g) || []).length, 0);
  assert.equal(el.querySelectorAll('.btn-primary').length, 1);
  assert.equal(el.querySelector('.btn-primary').dataset.act, 'ship-create');
  assert.equal(createBtn(el).hasAttribute('aria-disabled'), false);
  assert.equal(markBtn(el), null, 'a marked row draws no picker');
  assert.equal(byOf(el), 'Met by you');
  assert.ok(changeBtn(el), 'a mark can change until Ship is done');
  assert.equal(el.querySelector('.ask-shipcard-why'), null);
  assert.equal([...el.querySelectorAll('button')].filter((x) => /answer/i.test(x.textContent)).length, 0);
});

test('D1 Not met with a reason: the row reads "Not met by you", the reason under the text, Ship open; a missing reason keeps it off', () => {
  const sr = SR({ confirmed: [SR_ROW('confirmed', '2026-11-22T16:55:00.000Z', 'not-met', 'Legal has not signed')], waiting: [], blocked: false, reason: null,
    met: { met: 1, total: 3 }, unmet: [{ id: 'R-comp-4', text: 'The data stays in the EU', mark: 'not-met', reason: 'Legal has not signed' }] });
  const { el } = srCard(sr);
  assert.equal(byOf(el), 'Not met by you');
  const reason = el.querySelector('.ask-shipcard-reason');
  assert.equal(reason.textContent, 'Legal has not signed');
  assert.ok(confirmedRows(el)[0].contains(reason), 'the reason belongs to its row');
  assert.equal(confirmedRows(el)[0].querySelector('.plan-check-mark').getAttribute('aria-label'), 'not met');
  assert.equal(createBtn(el).classList.contains('btn-primary'), true);
  const dropped = srCard(SR({ confirmed: [SR_ROW('confirmed', null, 'dropped', 'Out of scope')], waiting: [], blocked: false, reason: null })).el;
  assert.equal(byOf(dropped), 'Dropped by you');
  assert.equal(confirmedRows(dropped)[0].querySelector('.plan-check-mark').getAttribute('aria-label'), 'dropped');
  // Blocked without a reason: the row stays open, the field is open, and Create is off.
  const bare = srCard(SR({ confirmed: [SR_ROW('needs-reason', null, 'dropped')], waiting: [], blocked: true, reason: 'Give a reason for each one not met or dropped' }));
  assert.equal(markBtn(bare.el, 'dropped').getAttribute('aria-pressed'), 'true');
  assert.ok(reasonIn(bare.el));
  assert.equal(reasonIn(bare.el).placeholder, 'Why it is dropped');
  assert.equal(reasonIn(bare.el).getAttribute('aria-label'), 'R-comp-4: why it is dropped');
  assert.equal(createBtn(bare.el).getAttribute('aria-disabled'), 'true');
  assert.equal(createBtn(bare.el).getAttribute('aria-description'), 'Blocked: 1 to mark');
});

test('D1 marking Met: a double click sends one mark; success reads "Met by you" and focus lands on that row\'s Change, also after a blur on disable', async () => {
  let calls = 0; let release;
  const { el, doc } = srCard(SR(), { onConfirm: (id, mk) => { calls++; assert.deepEqual([id, mk], ['R-comp-4', 'met']); return new Promise((r) => { release = r; }); } });
  blurOnDisable(doc);
  const b = markBtn(el);
  b.focus();
  b.click(); b.click(); markBtn(el).click();
  assert.equal(calls, 1);
  assert.deepEqual([markBtn(el).disabled, markBtn(el).closest('.ask-shipcard-mark').getAttribute('aria-busy')], [true, 'true'], "that row's picker is busy");
  assert.equal(createBtn(el).hasAttribute('disabled'), false, 'busy never disables Create (R-arch-8)');
  release({ ok: true, smallRuns: READY_SR });
  await tick(); await tick();
  const row = confirmedRows(el)[0];
  assert.equal(row.querySelector('.ask-shipcard-ctl .ask-shipcard-by').textContent, 'Met by you');
  const change = row.querySelector('.ask-shipcard-ctl [data-act="ship-mark-R-comp-4-change"]');
  assert.ok(change);
  assert.deepEqual([change.textContent, change.className, change.getAttribute('aria-label')], ['Change', 'btn btn-sm btn-quiet', 'Change the mark of R-comp-4']);
  assert.equal(row.querySelector('.seg'), null);
  assert.equal(doc.activeElement, change);
  assert.equal(createBtn(el).classList.contains('btn-primary'), true);
  assert.equal(createBtn(el).hasAttribute('aria-disabled'), false);
  assert.equal(el.querySelector('.ask-shipcard-why'), null);
});

test('D1 marking Not met: the reason field opens in the row; Enter sends the mark with the collapsed reason; an empty one sends nothing; focus lands on Change', async () => {
  const sent = [];
  const after = SR({ confirmed: [SR_ROW('confirmed', '2026-11-22T16:55:00.000Z', 'not-met', 'Legal has not signed')], waiting: [], blocked: false, reason: null });
  const { el, doc } = srCard(SR(), { onConfirm: async (...a) => { sent.push(a); return { ok: true, smallRuns: after }; } });
  markBtn(el, 'not-met').click();
  const input = reasonIn(el);
  assert.equal(doc.activeElement, input);
  assert.ok(confirmedRows(el)[0].contains(input), 'the field is inside its row');
  assert.deepEqual([input.placeholder, input.maxLength, input.getAttribute('aria-label')], ['Why it is not met', 300, 'R-comp-4: why it is not met']);
  input.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  assert.deepEqual(sent, [], 'no reason, nothing sent');
  input.value = '  Legal has\n not signed ';
  input.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await tick(); await tick();
  assert.deepEqual(sent, [['R-comp-4', 'not-met', 'Legal has not signed']]);
  assert.equal(reasonIn(el), null);
  assert.equal(confirmedRows(el)[0].querySelector('.ask-shipcard-reason').textContent, 'Legal has not signed');
  assert.equal(byOf(el), 'Not met by you');
  assert.equal(doc.activeElement, changeBtn(el));
});

test('a feature with a run whose PR status is unknown never reads Ready to ship on the Ship card', () => {
  const line = (extra) => {
    const doc = docOf();
    doc.documentElement.dataset.flags = '';
    return renderShipCard(doc, { phase: 'ready', featureId: `feat_unknown${++srFeature}`, title: 'Charts', runs: 3, smallRuns: READY_SR, ...extra })
      .querySelector('.ask-shipcard-stats').textContent;
  };
  assert.equal(line({}), 'Ready to ship');
  assert.equal(line({ prUnknown: true }), 'PR status unknown');
});

test('D1 a half-typed reason survives a rebuild of the card (a page repaint)', () => {
  const first = srCard(SR(), { featureId: 'feat_keep' });
  markBtn(first.el, 'dropped').click();
  const input = reasonIn(first.el);
  input.value = 'Out of';
  input.dispatchEvent(new first.doc.defaultView.Event('input'));
  const again = srCard(SR(), { featureId: 'feat_keep' });
  assert.equal(reasonIn(again.el).value, 'Out of');
  assert.equal(markBtn(again.el, 'dropped').getAttribute('aria-pressed'), 'true');
});

test('D1 a repaint that removes the focused reason field saves nothing (Chromium blurs the removed node first)', async () => {
  const sent = [];
  const { el, doc } = srCard(SR(), { featureId: 'feat_blur', onConfirm: async (...a) => { sent.push(a); return { ok: true }; } });
  markBtn(el, 'dropped').click();
  const input = reasonIn(el);
  input.value = 'half a reas';
  input.dispatchEvent(new doc.defaultView.Event('input'));
  // Chromium's order on replaceChildren: blur on the still-connected node, then the removal.
  input.dispatchEvent(new doc.defaultView.FocusEvent('blur'));
  doc.body.replaceChildren();
  await tick(); await tick();
  assert.deepEqual(sent, [], 'the half-typed reason is not saved');
  const again = srCard(SR(), { featureId: 'feat_blur' });
  assert.equal(reasonIn(again.el).value, 'half a reas', 'the draft is still there');
});

test('D1 a real blur on the reason field still saves it', async () => {
  const sent = [];
  const { el, doc } = srCard(SR(), { onConfirm: async (...a) => { sent.push(a); return { ok: true }; } });
  markBtn(el, 'dropped').click();
  const input = reasonIn(el);
  input.value = 'Out of scope';
  input.dispatchEvent(new doc.defaultView.FocusEvent('blur'));
  await tick(); await tick();
  assert.deepEqual(sent, [['R-comp-4', 'dropped', 'Out of scope']]);
});

test('D1 mark failed: the picker stays, the error line shows the message and focus returns to Met', async () => {
  const { el, doc } = srCard(SR(), { onConfirm: async () => ({ ok: false, error: 'R-comp-4 is owned by run 2: its run and the Verifier check it' }) });
  markBtn(el).focus();
  markBtn(el).click();
  await tick(); await tick();
  assert.equal(el.querySelector('.ask-card-err').textContent, 'R-comp-4 is owned by run 2: its run and the Verifier check it');
  assert.equal(markBtn(el).disabled, false);
  assert.equal(markBtn(el).getAttribute('aria-pressed'), 'false');
  assert.equal(doc.activeElement, markBtn(el));
});

test('D1 Create N PRs opens the shared dialog; a partly failed ship keeps the button and shows the error naming the run', async () => {
  setShipDialogOpener(async () => { throw new Error("could not mark slice 3's PR ready: boom"); });
  const { el } = srCard(READY_SR);
  const c = el.querySelector('[data-act="ship-create"]');
  assert.ok(c.classList.contains('stopa-main'), 'drawn by the stop anatomy');
  c.click(); await tick(); await tick();
  assert.equal(el.querySelector('.ask-card-err').textContent, "could not mark slice 3's PR ready: boom");
  assert.deepEqual([c.isConnected, c.disabled, c.classList.contains('btn-primary'), c.hasAttribute('aria-busy')], [true, false, true, false]);
  setShipDialogOpener(null);
});

test('D1 done: N PRs open, no step head, the Care row once above one .srows row per PR in finish order', () => {
  const { el } = srCard(DONE_SR, { phase: 'applied' });
  assert.equal(el.querySelector('.ask-shipcard-done').textContent, '3 PRs open');
  assert.equal(el.querySelector('.ask-shipcard-stats').textContent, 'a PR per run, stacked in the order runs finished');
  assert.doesNotMatch(el.textContent, /Your turn/);
  const care = el.querySelectorAll('.rd-kv-row[data-fact="care"]');
  assert.equal(care.length, 1);
  const rows = [...el.querySelectorAll('.ask-shipcard-prs .plan-check-row')];
  assert.ok(care[0].compareDocumentPosition(rows[0]) & 4, 'Care above the PR rows');
  assert.deepEqual(rows.map((r) => [r.querySelector('.plan-check-id').textContent, r.querySelector('.plan-check-label').textContent,
    r.querySelector('.plan-check-detail').textContent]), [['#11', 'run 1 · Pin charts', 'into dev'], ['#12', 'run 3 · Share', 'onto #11'], ['#13', 'run 2 · Search', 'into dev']]);
  for (const n of ['#11', '#12', '#13']) assert.equal([...el.querySelectorAll('.plan-check-id')].filter((x) => x.textContent === n).length, 1);
  const view = el.querySelector('[data-act="ship-view-prs"]');
  assert.deepEqual([view.textContent, view.className], ['View PRs', 'btn btn-sm btn-quiet']);
  assert.equal(el.querySelectorAll('a[href]').length, 0, 'no raw links');
});

test('Effort: the Ship card\'s level row reads "Effort" with the flag on and "Care" with it off, ready and done; the value is unchanged', () => {
  const sr = { ...DONE_SR, care: { choice: "Balanced · Worca's pick", outcome: '2 of 3 built requirements met', line: 'x' } };
  for (const phase of ['ready', 'applied']) {
    for (const [flags, word] of [['shaperSmallRuns', 'Effort'], ['', 'Care']]) {
      const doc = docOf();
      doc.documentElement.dataset.flags = flags;
      const el = renderShipCard(doc, { phase, featureId: `feat_effort${++srFeature}`, title: 'Charts', runs: 3, smallRuns: sr,
        result: phase === 'applied' ? { mode: 'stacked' } : null }, {});
      doc.body.appendChild(el);
      const rows = el.querySelectorAll('.rd-kv-row[data-fact="care"]');
      assert.equal(rows.length, 1, `${phase} ${flags}`);
      assert.equal(rows[0].querySelector('dt').textContent, word, `${phase} ${flags}`);
      assert.equal(rows[0].querySelector('dd').textContent, "Balanced · Worca's pick · 2 of 3 built requirements met", `${phase} ${flags}`);
    }
  }
});

// ---- A feature shipped as one PR: every run holds the same url, and the card counts it once (R-po-1) ----
const ONE_URL = 'https://x/pull/40';
const ONE_SR = SR({ ...READY_SR, base: 'main', order: [1, 2, 3, 4, 5].map((i) => ({ index: i, pipelineId: `p${i}`, title: `Slice ${i}`,
  pr: { number: 40, url: ONE_URL }, onto: null })) });
const oneApplied = (sr, handlers = {}) => {
  const doc = docOf();
  const el = renderShipCard(doc, { phase: 'applied', featureId: `feat_one${++srFeature}`, title: 'Charts', runs: 5, smallRuns: sr, shipMode: 'one',
    result: { mode: 'one' } }, handlers);
  doc.body.appendChild(el);
  return el;
};

test('small-runs done card after a One ship: 1 PR open, one row for runs 1–5, one PR holding every run', () => {
  for (const sr of [ONE_SR, { ...ONE_SR, along: true }]) {
    const el = oneApplied(sr);
    assert.equal(el.querySelector('.ask-shipcard-done').textContent, '1 PR open');
    assert.deepEqual([...el.querySelectorAll('.ask-shipcard-stats')].map((x) => x.textContent), ['one PR holding every run']);
    const rows = [...el.querySelectorAll('.ask-shipcard-prs .plan-check-row')];
    assert.equal(rows.length, 1);
    assert.equal(rows[0].querySelector('.plan-check-id').textContent, '#40');
    assert.equal(rows[0].querySelector('.plan-check-label').textContent, 'runs 1–5', 'the feature title is in the head, not repeated');
    assert.equal(rows[0].querySelector('.plan-check-detail').textContent, 'into main');
    assert.equal(el.querySelectorAll('.rd-kv-row[data-fact="care"]').length, 1);
    assert.ok(el.querySelector('[data-act="ship-view-prs"]'));
  }
});

test('small-runs done card after a One ship in the chat (countShown): no count line of its own, still one row', () => {
  const el = oneApplied(ONE_SR, { countShown: true });
  assert.equal(el.querySelector('.ask-shipcard-done'), null);
  assert.equal(el.querySelectorAll('.ask-shipcard-prs .plan-check-row').length, 1);
});

// ---- Slice 4 (D11): `along` says the server listed the PRs along the real branches ----
test('small-runs done card with `along`: the stats line reads "stacked along the real branches" above the same rows', () => {
  const read = (sr) => {
    const { el } = srCard(sr, { phase: 'applied' });
    return { done: el.querySelector('.ask-shipcard-done').textContent, stats: [...el.querySelectorAll('.ask-shipcard-stats')].map((x) => x.textContent),
      rows: [...el.querySelectorAll('.ask-shipcard-prs .plan-check-row')].map((r) => r.textContent) };
  };
  const plain = read(DONE_SR);
  const along = read({ ...DONE_SR, along: true });
  assert.deepEqual(along.stats, ['stacked along the real branches']);
  assert.deepEqual([along.done, along.rows], [plain.done, plain.rows]);
  assert.equal(along.rows.length, 3);
});

// ---- Small runs D3 (D5): the rows read the server's one `shown` status when it is there ----
const SHOWN = (owner, word, mark, role = null, text = `${owner} · ${word}`) => ({ owner, role, word, text, mark });
test('small-runs rows with shown: owned note shown.text; a confirmed row draws no helper line and names who marked it in its tooltip; without shown D1\'s owned notes stay', () => {
  const waiting = SR({ confirmed: [{ ...SR_ROW('waiting'), shown: SHOWN('confirmed by a person', 'waiting for you to confirm', 'wait', 'Compliance', 'waiting for you to confirm · Compliance') }],
    owned: [{ id: 'R-po-1', text: 'People see it', run: 1, status: 'holds', shown: SHOWN('run 1', 'met', 'check') },
      { id: 'R-po-2', text: 'People pin it', run: 2, status: 'holds', shown: SHOWN('run 2', 'being built', 'live') }] });
  const { el } = srCard(waiting);
  const owned = [...el.querySelectorAll('.ask-shipcard-owned .plan-check-row')];
  assert.deepEqual(owned.map((r) => r.querySelector('.plan-check-detail').textContent), ['run 1 · met', 'run 2 · being built']);
  assert.deepEqual(owned.map((r) => r.querySelector('.plan-check-mark').getAttribute('aria-label')), ['met', 'being built']);
  assert.ok(owned[1].querySelector('.plan-check-mark').classList.contains('is-live'), 'the mark is shown.mark');
  assert.equal(owned[1].title, 'R-po-2 · People pin it · run 2 · being built');
  assert.equal(confirmedRows(el)[0].querySelector('.plan-check-detail'), null);
  assert.doesNotMatch(el.textContent, /waiting for you to confirm/);
  const at = '2026-11-22T16:55:00.000Z';
  const marked = SR({ ...READY_SR, confirmed: [{ ...SR_ROW('confirmed', at), shown: SHOWN('confirmed by a person', 'confirmed by Compliance', 'check', 'Compliance', 'confirmed by Compliance') }] });
  const done_ = srCard(marked).el;
  assert.equal(confirmedRows(done_)[0].title, `The data stays in the EU · Met by you · ${localTime(at)}`);
  assert.doesNotMatch(done_.textContent, /confirmed by/);
  const notMet = SR({ ...READY_SR, confirmed: [{ ...SR_ROW('confirmed', at, 'not-met', 'no copy'),
    shown: SHOWN('confirmed by a person', 'Marked Not met by you', 'x', 'Compliance', 'Marked Not met by you · no copy') }] });
  const nm = srCard(notMet).el;
  assert.equal(confirmedRows(nm)[0].title, `The data stays in the EU · Not met by you · ${localTime(at)}`);
  assert.doesNotMatch(nm.textContent, /Marked/);
  const done = SR({ ...DONE_SR, confirmed: notMet.confirmed, unmet: [{ id: 'R-comp-4', text: 'The data stays in the EU', mark: 'not-met', reason: 'no copy' }] });
  assert.equal(srCard(done, { phase: 'applied' }).el.querySelector('.ask-shipcard-unmet .plan-check-detail').textContent, 'Marked Not met by you · no copy',
    'an applied unmet row reads its confirmed entry\'s shown.text');
  const bare = srCard(SR()).el;
  assert.deepEqual([...bare.querySelectorAll('.ask-shipcard-owned .plan-check-detail')].map((x) => x.textContent), ['run 1 · holds', 'run 2 · gap accepted'], 'no shown: D1');
});

test('D1 done: "1 PR open"; the Not met / Dropped rows under the PRs; countShown leaves the count to the host state line', () => {
  const one = SR({ ...DONE_SR, order: DONE_SR.order.slice(0, 1), unmet: [{ id: 'R-comp-4', text: 'The data stays in the EU', mark: 'dropped', reason: 'Out of scope' },
    { id: 'R-sec-1', text: 'Owners only', mark: 'not-met', reason: 'Legal has not signed' }] });
  const { el } = srCard(one, { phase: 'applied' });
  assert.equal(el.querySelector('.ask-shipcard-done').textContent, '1 PR open');
  const unmet = el.querySelector('.ask-shipcard-unmet');
  assert.ok(unmet.classList.contains('srows'));
  assert.ok(el.querySelector('.ask-shipcard-prs').compareDocumentPosition(unmet) & 4, 'under the PR rows');
  assert.deepEqual([...unmet.querySelectorAll('.plan-check-row')].map((r) => [r.querySelector('.plan-check-id').textContent,
    r.querySelector('.plan-check-label').textContent, r.querySelector('.plan-check-detail').textContent, r.querySelector('.plan-check-mark').getAttribute('aria-label')]),
  [['R-comp-4', 'The data stays in the EU', 'Dropped · Out of scope', 'dropped'], ['R-sec-1', 'Owners only', 'Not met · Legal has not signed', 'not met']]);
  assert.equal(srCard(DONE_SR, { phase: 'applied' }).el.querySelector('.ask-shipcard-unmet'), null, 'no rows when every requirement is met');
  const shown = srCard(DONE_SR, { phase: 'applied', countShown: true }).el;
  assert.equal(shown.querySelector('.ask-shipcard-done'), null);
  assert.doesNotMatch(shown.textContent, /PRs open/);
});

// ---- Slice 5 (R-po-2): the ready card names the carried runs; the button counts the pull requests Ship will open ----
const CARRIED_LINE = "Run 2's work ships in run 3's pull request (#40 is open)";
const pr = (n) => ({ number: n, url: `https://x/pull/${n}`, state: 'OPEN' });
const listedRun = (index, p = null) => ({ index, pipelineId: `p${index}`, title: `Slice ${index}`, pr: p, onto: null });
/** Runs 1, 3, 4, 5 and 7 listed (run 7 has its own open PR), runs 2 and 6 carried: 4 new pull requests. The second
 *  line is not the words the entry's fields would give: the card shows the server's line. */
const CARRIED_SR = SR({ ...READY_SR, along: true, newPrs: 4, order: [listedRun(1), listedRun(3), listedRun(4), listedRun(5), listedRun(7, pr(47))],
  carried: [{ index: 2, by: 3, title: 'Slice 2', pr: pr(40), line: CARRIED_LINE },
    { index: 6, by: 7, title: 'Slice 6', pr: pr(46), line: 'the server\'s line for run 6' }] });
const carriedLines = (el) => [...el.querySelectorAll('.ask-shipcard-carried li')].map((li) => li.textContent);
const createLabel = (el) => el.querySelector('[data-act="ship-create"]').textContent;

test('ready with a carried run: one .ask-shipcard-carried li per line, after the sections and before Effort, each with the merge icon; the button reads Create 4 PRs', () => {
  const { el, doc } = srCard(CARRIED_SR);
  const list = el.querySelector('.ask-shipcard-carried');
  assert.ok(list, 'the ready card has the carried list');
  assert.equal(list.tagName, 'UL');
  assert.equal(el.querySelectorAll('.ask-shipcard-carried').length, 1);
  const after = (a, b) => !!(a.compareDocumentPosition(b) & 4);
  assert.ok(after(el.querySelector('.ask-shipcard-owned .plan-check-line'), list), 'after the checked section');
  assert.ok(after(list, el.querySelector('.rd-kv-row[data-fact="care"]')), 'before the Effort row');
  assert.deepEqual(carriedLines(el), [CARRIED_LINE, 'the server\'s line for run 6']);
  const merge = icon(doc, 'merge', 14);
  for (const li of list.querySelectorAll('li')) {
    assert.equal(li.firstElementChild.outerHTML, merge.outerHTML, 'each line leads with the 14px merge icon');
    assert.equal(li.lastElementChild.tagName, 'SPAN');
    assert.equal(li.lastElementChild.textContent, li.textContent);
  }
  assert.equal(createLabel(el), 'Create 4 PRs');
  assert.equal(createLabel(srCard({ ...CARRIED_SR, newPrs: 1 }).el), 'Create PR');
  // A blocked card is still before shipping: it names the carried runs too.
  const blocked = srCard(SR({ newPrs: 4, carried: CARRIED_SR.carried })).el;
  assert.deepEqual(carriedLines(blocked), carriedLines(el));
});

test('no carried: no .ask-shipcard-carried element; without newPrs the label is Create 3 PRs from order.length', () => {
  for (const sr of [READY_SR, { ...READY_SR, newPrs: 3 }, { ...READY_SR, newPrs: 3, carried: [] }]) {
    const { el } = srCard(sr);
    assert.equal(el.querySelector('.ask-shipcard-carried'), null);
    assert.equal(createLabel(el), 'Create 3 PRs');
  }
});

test('applied card shows no carried list', () => {
  assert.equal(carriedLines(srCard(CARRIED_SR).el).length, 2, 'the ready card of the same feature lists them');
  const done = srCard({ ...CARRIED_SR, order: DONE_SR.order }, { phase: 'applied' }).el;
  assert.equal(done.querySelector('.ask-shipcard-carried'), null);
  assert.ok(!done.textContent.includes(CARRIED_LINE));
});

// ── Slice 7 (R-ux-2, R-arch-4, D16): the words name you, no chat says this page, #40 is named once ─────────────
const S7_AGREED = [{ id: 'R-ux-2', text: 'The words say who confirms' }];
const S7_KINDS = [{ id: 'R-ux-2', kind: 'confirmed', role: 'design' }];
const s7Judged = (acceptance = []) => SR({ owned: [], ...shipLedger({ agreed: S7_AGREED, kinds: S7_KINDS, acceptance, runs: [{ index: 1, state: 'done' }] }) });

test('s7 R-ux-2: the waiting row is named by its role icon and wait mark, a met one reads "Met by you", and no helper or reason line is drawn', () => {
  const { el } = srCard(s7Judged());
  const row = confirmedRows(el)[0];
  assert.equal(row.querySelector('.plan-check-icon')?.getAttribute('aria-label'), 'Design');
  assert.equal(row.querySelector('.plan-check-mark').getAttribute('aria-label'), 'waiting');
  assert.ok(row.querySelector('.plan-check-mark.is-wait'));
  assert.doesNotMatch(el.textContent, /confirmed by a person|waiting for you to confirm/);
  assert.equal(el.querySelector('.ask-shipcard-why'), null);
  assert.equal(createBtn(el).getAttribute('aria-disabled'), 'true');
  assert.equal(createBtn(el).getAttribute('aria-description'), 'Blocked: 1 to mark');
  const met = srCard(s7Judged([{ id: 'R-ux-2', mark: 'met', at: '2026-11-22T16:55:00.000Z' }])).el;
  assert.equal(byOf(met), 'Met by you');
  assert.equal(confirmedRows(met)[0].title, `The words say who confirms · Met by you · ${localTime('2026-11-22T16:55:00.000Z')}`);
});

test('s7 R-arch-4: the waiting Ship card of a feature with no chat says "on this page."', () => {
  const text = (over) => renderShipCard(docOf(), { phase: 'waiting', runs: 5, ...over }, {}).textContent;
  assert.equal(text({ hasChat: false }), 'Ship card comes when all 5 runs are done, on this page.');
  assert.equal(text({ hasChat: true }), 'Ship card comes when all 5 runs are done, here and in the chat.');
  assert.equal(text({}), 'Ship card comes when all 5 runs are done, here and in the chat.');
});

test('s7: the card names #40 once', () => {
  const sr = SR({ ...READY_SR, along: true, newPrs: 4, order: [listedRun(1), listedRun(3), listedRun(4), listedRun(5)],
    carried: [{ index: 2, by: 3, title: 'Slice 2', pr: pr(40), line: CARRIED_LINE }] });
  const { el } = srCard(sr);
  assert.equal(el.textContent.split('#40').length - 1, 1, el.textContent);
  assert.deepEqual(carriedLines(el), [CARRIED_LINE]);
});

// ── Slice 8 (R-po-3, D12): the Ship card lists each gap shipped as is ─────────────────────────────────────────
const SHIP_GAP = { id: 'R-po-2', reason: 'covered by a later feature' };
const gapLines = (el) => [...el.querySelectorAll('.ask-shipcard-gap')];
const gapText = (line) => line.textContent.replace('Your answer', '').trim();

test("the Ship card lists 'R-po-2 ships with a gap: covered by a later feature', with the quiet words Your answer in its control cell", () => {
  const { el } = srCard({ ...READY_SR, shippedGaps: [SHIP_GAP] });
  const lines = gapLines(el);
  assert.deepEqual(lines.map(gapText), ['R-po-2 ships with a gap: covered by a later feature']);
  assert.equal(lines[0].classList.contains('ask-shipcard-why'), false, 'the card has no .ask-shipcard-why element');
  assert.deepEqual([...lines[0].querySelectorAll('.ask-shipcard-id')].map((x) => x.textContent), ['R-po-2'], 'the id is one unbreakable span');
  const row = lines[0].querySelector('.ask-shipcard-ctl') ? lines[0] : lines[0].closest('.plan-check-row') || lines[0].parentElement;
  assert.equal(row.querySelector('.ask-shipcard-ctl')?.textContent, 'Your answer');
  assert.equal(el.textContent.split('covered by a later feature').length - 1, 1, 'the reason shows once');
  assert.ok([...el.querySelectorAll('.ask-shipcard-owned .plan-check-detail')].some((d) => d.textContent === 'run 2 · gap accepted'), 'the row note stays');
  assert.equal(createBtn(el).hasAttribute('aria-disabled'), false, 'a shipped gap does not block Ship');
});

test('the Ship card lists one line per shipped gap from the ledger the server builds, and none without a shipped gap', () => {
  const ledger = shipLedger({ agreed: [{ id: 'R-po-1', text: 'People see it' }, { id: 'R-po-2', text: 'People pin it' }, { id: 'R-ux-1', text: 'It is dense' }],
    kinds: [1, 2, 3].map((n) => ({ id: ['R-po-1', 'R-po-2', 'R-ux-1'][n - 1], kind: 'owned', run: n })), acceptance: [],
    verify: { state: 'accepted', gaps: [], shipped: [SHIP_GAP, { id: 'R-ux-1', reason: 'the next feature redraws it' }] },
    runs: [1, 2, 3].map((index) => ({ index, state: 'done' })) });
  const { el } = srCard(SR({ ...READY_SR, ...ledger }));
  assert.deepEqual(gapLines(el).map(gapText),
    ['R-po-2 ships with a gap: covered by a later feature', 'R-ux-1 ships with a gap: the next feature redraws it']);
  assert.equal(gapLines(srCard(READY_SR).el).length, 0);
});


// ── Slice 9 (R-po-4, D13/D14) and slice 15 (R-po-6): the Verifier's notes, one answer each (flag off: Acknowledge) ──
const NOTE_TEXTS = ['the import test takes 40 s', 'the export has no retry'];
const NOTE = (n, ack = null, answer = ack ? 'accept' : null) => ({ id: `note-${n}`, text: NOTE_TEXTS[n - 1], ack, answer });
const ACKED = { by: 'ann', at: '2026-11-27T14:02:00.000Z' };
const notesReason = (open) => `Acknowledge the Verifier's note${open === 1 ? '' : 's'} to ship`;
/** READY_SR with `items` as the check's notes, blocked while one is open, as the server's ledger builds it. */
const NOTED = (items, over = {}) => {
  const open = items.filter((i) => !i.ack && i.answer !== 'later' && !(i.answer === 'fix' && Number.isInteger(i.run))).length;
  return { ...READY_SR, findings: { items, checkAt: '2026-11-27T10:00:00.000Z', open }, blocked: open > 0, reason: open ? notesReason(open) : null, ...over };
};
const noteRows = (el) => [...el.querySelectorAll('.ask-shipcard-notes .plan-check-row')];
const ackButtons = (el) => [...el.querySelectorAll('.ask-shipcard-notes button')];
const ackBtn = (el, n = 1) => el.querySelector(`[data-act="ship-ack-note-${n}"]`);
/** A note's three answer buttons (`accept`, `fix`, `later`) and the quiet Change of an answered one. */
const answerBtn = (el, n = 1, value = 'accept') => el.querySelector(`[data-act="ship-answer-note-${n}-${value}"]`);
const noteChange = (el, n = 1) => el.querySelector(`[data-act="ship-answer-note-${n}-change"]`);
const answerGroup = (el, n = 1) => answerBtn(el, n)?.closest('[role="group"]') ?? null;
const actsOf = (el) => ackButtons(el).map((b) => b.dataset.act);
const threeActs = (n) => ['accept', 'fix', 'later'].map((v) => `ship-answer-note-${n}-${v}`);
const createBtn = (el) => el.querySelector('[data-act="ship-create"]');
const stateLine = (el) => el.querySelector('.ask-shipcard-stats').textContent;
/** The reason lines, the shipped-gap lines aside. */
const whyLines = (el) => [...el.querySelectorAll('.ask-shipcard-why:not(.ask-shipcard-gap)')];
const saidNote = (el) => (el.textContent.match(/acknowledge the Verifier's notes?/gi) || []).length;
const describedBy = (el) => createBtn(el).getAttribute('aria-describedby');

test('s9: an open note is listed with the wait mark and its Accept / Fix now / Later group; Create is off with the note as its reason', () => {
  const { el } = srCard(NOTED([NOTE(1)], { shippedGaps: [{ id: 'R-po-2', reason: 'covered by a later feature' }] }));
  const list = el.querySelector('.ask-shipcard-notes');
  assert.ok(list, 'the notes list');
  for (const cls of ['plan-checks', 'srows', 'ask-shipcard-grid']) assert.ok(list.classList.contains(cls), cls);
  const rows = noteRows(el);
  assert.equal(rows.length, 1);
  assert.ok(rows[0].classList.contains('is-note'));
  assert.equal(rows[0].querySelector('.plan-check-label').textContent, NOTE_TEXTS[0]);
  assert.equal(rows[0].querySelector('.plan-check-detail'), null, 'no grey helper line');
  assert.equal(rows[0].querySelector('.plan-check-id, .plan-check-icon'), null, 'a note has no id and no role icon');
  assert.ok(rows[0].querySelector('.plan-check-mark.is-wait'), 'the wait mark');
  assert.equal(rows[0].querySelector('.plan-check-mark').getAttribute('aria-label'), 'open');
  assert.deepEqual(ackButtons(el).map((b) => [b.textContent, b.type, b.dataset.act]),
    [['Accept', 'button', 'ship-answer-note-1-accept'], ['Fix now', 'button', 'ship-answer-note-1-fix'], ['Later', 'button', 'ship-answer-note-1-later']]);
  assert.doesNotMatch(el.textContent, /Acknowledge/);
  const group = answerGroup(el);
  assert.ok(group.matches('.seg.seg-sm'), 'the pattern of the Met / Not met / Dropped marks');
  assert.ok(group.closest('.ask-shipcard-ctl') && rows[0].contains(group), 'in the row\'s control cell');
  assert.equal(el.querySelector('.ask-shipcard-notes .btn-primary'), null);
  assert.deepEqual(whyLines(el), [], 'no reason line');
  assert.equal(stateLine(el), 'Your turn: answer 1 note');
  assert.equal(countLine(el).textContent, '1 note to answer');
  assert.deepEqual([createBtn(el).hasAttribute('disabled'), createBtn(el).getAttribute('aria-disabled'), createBtn(el).classList.contains('btn-primary')], [false, 'true', false]);
  assert.equal(createBtn(el).getAttribute('aria-description'), 'Blocked: 1 note to answer');
  assert.equal(createBtn(el).title, 'Blocked: 1 note to answer');
  // After the To mark section, before the checked fold; the shipped-gap line and the Effort row come after.
  const after = (a, c) => !!(a.compareDocumentPosition(c) & 4);
  assert.ok(after(el.querySelector('.ask-shipcard-confirmed'), list), 'after To mark');
  assert.ok(after(list, el.querySelector('.ask-shipcard-owned')), 'before the checked fold');
  assert.ok(after(list, el.querySelector('.ask-shipcard-gap')), 'the shipped-gap line follows');
  assert.ok(after(list, el.querySelector('.rd-kv-row[data-fact="care"]')), 'before Effort');
});

test('s9: two notes get a group each and the plural words; an accepted one shows a tick, Change only, and its time only in its tooltip', () => {
  const two = srCard(NOTED([NOTE(1), NOTE(2)])).el;
  assert.deepEqual(actsOf(two), [...threeActs(1), ...threeActs(2)]);
  assert.deepEqual([1, 2].map((n) => answerGroup(two, n).getAttribute('aria-label')), ['Answer note 1', 'Answer note 2']);
  assert.equal(stateLine(two), 'Your turn: answer 2 notes');
  assert.equal(countLine(two).textContent, '2 notes to answer');
  const { el, doc } = srCard(NOTED([NOTE(1, ACKED), NOTE(2)]));
  const rows = noteRows(el);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].title, `${NOTE_TEXTS[0]} · Accepted by you · ${localTime(ACKED.at)}`);
  assert.equal(rows[0].textContent.includes(localTime(ACKED.at)), false, 'the time is in the tooltip only');
  assert.equal(rows[0].querySelector('.plan-check-mark').firstElementChild.outerHTML, icon(doc, 'check', 12).outerHTML);
  assert.equal(rows[0].querySelector('.plan-check-mark.is-wait'), null);
  assert.equal(rows[0].querySelector('.plan-check-mark').getAttribute('aria-label'), 'Accepted by you');
  assert.deepEqual([...rows[0].querySelectorAll('button')].map((b) => b.dataset.act), ['ship-answer-note-1-change'], 'Change only on an answered note');
  assert.deepEqual(actsOf(el), ['ship-answer-note-1-change', ...threeActs(2)]);
  assert.equal(answerGroup(el, 2).getAttribute('aria-label'), 'Answer note 2', 'the group is named by the note\'s position');
  assert.equal(createBtn(el).getAttribute('aria-disabled'), 'true', 'one is still open');
});

test('s9: an answer posts once, Create ignores a click while it is pending, the answer opens Create and focus lands on the row\'s Change', async () => {
  const calls = []; let release; const opened = [];
  setShipDialogOpener((id) => { opened.push(id); });
  const { el, doc } = srCard(NOTED([NOTE(1)]), { onAnswer: (...a) => { calls.push(a); return new Promise((r) => { release = r; }); } });
  blurOnDisable(doc);
  const b = answerBtn(el);
  assert.ok(b, 'the Accept button');
  b.focus();
  b.click(); b.click(); answerBtn(el)?.click(); answerBtn(el, 1, 'later')?.click();
  assert.deepEqual(calls, [['note-1', 'accept']]);
  // In flight: off through aria-disabled with the saving tooltip, still focusable, never `disabled`.
  for (const v of ['accept', 'fix', 'later']) {
    const x = answerBtn(el, 1, v);
    assert.deepEqual([x.getAttribute('aria-disabled'), x.hasAttribute('disabled'), x.title, x.getAttribute('aria-description')],
      ['true', false, 'Saving your answer to note 1', 'Saving your answer to note 1'], v);
  }
  assert.equal(doc.activeElement, answerBtn(el), 'the focus stays on the pressed answer');
  assert.equal(createBtn(el).hasAttribute('disabled'), false, 'busy never disables Create (R-arch-8)');
  createBtn(el).click(); await tick();
  assert.deepEqual(opened, [], 'no dialog while a post is pending');
  assert.match(String(el.dataset.focus || el.querySelector('[data-focus]')?.dataset.focus), /^ship-answer-note-1-(accept|change)$/, 'a page repaint can give the focus back');
  release({ ok: true, smallRuns: NOTED([NOTE(1, ACKED)]) });
  await tick(); await tick();
  const row = noteRows(el)[0];
  assert.match(row.title, / · Accepted by you · \d\d:\d\d$/);
  assert.deepEqual(actsOf(el), ['ship-answer-note-1-change']);
  assert.deepEqual([createBtn(el).hasAttribute('aria-disabled'), createBtn(el).classList.contains('btn-primary'), createBtn(el).hasAttribute('aria-description')], [false, true, false]);
  assert.equal(stateLine(el), 'Your turn: create 3 PRs');
  assert.equal(countLine(el).textContent, 'Everything is marked and answered');
  assert.ok(row.contains(noteChange(el)));
  assert.equal(doc.activeElement, noteChange(el), `focus is on ${doc.activeElement.outerHTML.slice(0, 120)}`);
  setShipDialogOpener(null);
});

test('s9: a refused answer shows in the error line, keeps the group and gives the pressed answer the focus', async () => {
  const error = 'the Verifier checked again: read its notes, then answer';
  const { el, doc } = srCard(NOTED([NOTE(1)]), { onAnswer: async () => ({ ok: false, error }) });
  blurOnDisable(doc);
  assert.ok(answerBtn(el, 1, 'later'), 'the Later button');
  answerBtn(el, 1, 'later').focus();
  answerBtn(el, 1, 'later').click();
  await tick(); await tick();
  assert.equal(el.querySelector('.ask-card-err').textContent, error);
  const later = answerBtn(el, 1, 'later');
  assert.deepEqual([later.disabled, later.getAttribute('aria-disabled'), later.title], [false, null, 'A follow-up the pull request lists']);
  assert.equal(doc.activeElement, later);
  assert.ok(noteRows(el)[0].contains(doc.activeElement));
  assert.equal(createBtn(el).getAttribute('aria-disabled'), 'true');
});

test('s9: with no findings the card has no notes section and Create is on', () => {
  const { el } = srCard(READY_SR);
  assert.equal(el.querySelector('.ask-shipcard-notes'), null);
  assert.equal(sectionLabels(el).includes('Verifier notes'), false);
  assert.deepEqual([createBtn(el).hasAttribute('aria-disabled'), stateLine(el)], [false, 'Your turn: create 3 PRs']);
});

test('s9: a waiting mark leads the title; the reason names the marks and the notes', () => {
  const both = NOTED([NOTE(1)], { confirmed: [SR_ROW('waiting')], waiting: ['R-comp-4'], reason: 'Waiting for Compliance to confirm R-comp-4' });
  const { el } = srCard(both);
  assert.equal(noteRows(el).length, 1, 'the note is listed beside the mark');
  assert.equal(stateLine(el), 'Your turn: mark 1 requirement');
  assert.equal(countLine(el).textContent, '1 to mark · 1 note to answer');
  assert.deepEqual(whyLines(el), []);
  assert.equal(createBtn(el).getAttribute('aria-description'), 'Blocked: 1 to mark, 1 note to answer');
  assert.equal(stateLine(srCard(NOTED([NOTE(1)])).el), 'Your turn: answer 1 note');
});

test('s15: two open notes are said by the title, with no reason line: Create carries the reason itself', () => {
  const { el } = srCard(NOTED([NOTE(1), NOTE(2)]));
  assert.equal(stateLine(el), 'Your turn: answer 2 notes');
  assert.deepEqual(whyLines(el), []);
  assert.equal(saidNote(el), 0, el.textContent);
  assert.doesNotMatch(el.textContent, /Blocked:/);
  assert.deepEqual([createBtn(el).getAttribute('aria-disabled'), createBtn(el).getAttribute('aria-description'), describedBy(el)], ['true', 'Blocked: 2 notes to answer', null]);
});

test('s15: a repaint moves the title and Create\'s reason as the blocks change', async () => {
  const reason = 'Waiting for you to confirm R-comp-4';
  // The first answer reopens a mark beside the note; the second closes it again, leaving nothing.
  const answers = [NOTED([NOTE(1, ACKED), NOTE(2)], { confirmed: [SR_ROW('waiting')], waiting: ['R-comp-4'], reason }),
    NOTED([NOTE(1, ACKED), NOTE(2, ACKED)])];
  const { el } = srCard(NOTED([NOTE(1), NOTE(2)]), { onAnswer: async () => ({ ok: true, smallRuns: answers.shift() }) });
  const read = () => [stateLine(el), createBtn(el).getAttribute('aria-description')];
  assert.deepEqual(read(), ['Your turn: answer 2 notes', 'Blocked: 2 notes to answer']);
  answerBtn(el, 1).click();
  await tick(); await tick();
  assert.deepEqual(read(), ['Your turn: mark 1 requirement', 'Blocked: 1 to mark, 1 note to answer']);
  answerBtn(el, 2).click();
  await tick(); await tick();
  assert.deepEqual(read(), ['Your turn: create 3 PRs', null]);
  assert.equal(el.querySelector('.stopa-then').textContent, 'Then: the branches are pushed and 3 stacked PRs open. No agents run.');
});

test('s9: a note is drawn as text, never as markup', () => {
  const text = '<img src=x onerror=alert(1)>';
  const { el } = srCard(NOTED([{ id: 'note-1', text, ack: null }]));
  assert.equal(noteRows(el)[0]?.querySelector('.plan-check-label').textContent, text);
  assert.equal(el.querySelector('.ask-shipcard-notes img'), null);
});

// ── One next step per feature (R-po-5, D9): the Ship card names the first open mark's or note's control ──────────────
const firstOpen = (el, what) => {
  assert.equal(typeof ShipCard.firstOpenControl, 'function', 'ship-card.mjs exports firstOpenControl');
  return ShipCard.firstOpenControl(el, what);
};
const openRow = (id, state, mark = state === 'confirmed' ? 'met' : null, reason = null) => ({ ...SR_ROW(state, null, mark, reason), id });

test('firstOpenControl(mark): the first open row in card order, skipping marked ones; its first button when none is pressed', () => {
  const { el } = srCard(SR({ confirmed: [openRow('R-po-9', 'confirmed'), openRow('R-comp-4', 'waiting'), openRow('R-sec-2', 'waiting')], waiting: ['R-comp-4', 'R-sec-2'] }));
  assert.equal(firstOpen(el, 'mark'), el.querySelector('[data-act="ship-mark-R-comp-4-met"]'));
});

test('firstOpenControl(mark): a row whose reason is missing gives its reason field, and the pressed button once the field has text', () => {
  const { el } = srCard(SR({ confirmed: [openRow('R-po-9', 'confirmed'), openRow('R-comp-4', 'needs-reason', 'dropped'), openRow('R-sec-2', 'waiting')], waiting: ['R-sec-2'] }));
  assert.ok(reasonIn(el), 'the fixture: the reason field is open');
  assert.equal(firstOpen(el, 'mark'), reasonIn(el));
  reasonIn(el).value = 'moved to the next release';
  assert.equal(firstOpen(el, 'mark'), el.querySelector('[data-act="ship-mark-R-comp-4-dropped"]'));
});

test('firstOpenControl(answer): the first unanswered note\'s control, never an answered one or a mark', () => {
  const { el } = srCard(NOTED([NOTE(1, ACKED), NOTE(2)], { confirmed: [openRow('R-comp-4', 'waiting')], waiting: ['R-comp-4'] }));
  assert.ok(answerBtn(el, 2), 'the second note\'s Accept');
  assert.equal(firstOpen(el, 'answer'), answerBtn(el, 2));
  assert.equal(firstOpen(el, 'mark'), el.querySelector('[data-act="ship-mark-R-comp-4-met"]'));
});

test('firstOpenControl: null when nothing of that kind is open', () => {
  const { el } = srCard(NOTED([NOTE(1, ACKED)]));
  assert.equal(firstOpen(el, 'mark'), null);
  assert.equal(firstOpen(el, 'answer'), null);
  const ready = srCard(READY_SR).el;
  assert.deepEqual([firstOpen(ready, 'mark'), firstOpen(ready, 'answer')], [null, null]);
});


// ── Slice 15 (R-po-6, R-ux-6): Accept / Fix now / Later on a note's row, and the answered row ────────────────────
const TIPS = { accept: 'Read and accepted as it is', fix: 'A fix run before shipping', later: 'A follow-up the pull request lists' };
const DONE_WORDS = { accept: 'Accepted by you', fix: 'Fix run to add', later: 'Follow-up' };
/** Note `n` as the server lists it once answered `value`: Accept is the acknowledgement, the other two are not. */
const ANSWERED = (n, value) => NOTE(n, value === 'accept' ? ACKED : null, value);

test('s15 R-qa-11: each unanswered note has a group "Answer note {i}" with its three tooltips and descriptions, in both wordings', () => {
  for (const plain of [false, true]) {
    const { el } = srCard(NOTED([NOTE(1), NOTE(2)]), { plain, featureId: `feat_groups_${plain}` });
    for (const n of [1, 2]) {
      const group = answerGroup(el, n);
      assert.ok(group, `note ${n}, plain ${plain}`);
      assert.equal(group.getAttribute('aria-label'), `Answer note ${n}`);
      assert.deepEqual([...group.querySelectorAll('button')].map((b) => [b.textContent, b.dataset.act, b.title, b.getAttribute('aria-description'),
        b.getAttribute('aria-pressed'), b.hasAttribute('aria-disabled')]),
      [['Accept', 'accept'], ['Fix now', 'fix'], ['Later', 'later']].map(([label, v]) => [label, `ship-answer-note-${n}-${v}`, TIPS[v], TIPS[v], 'false', false]));
      assert.ok(noteRows(el)[n - 1].contains(group), 'in its own row');
    }
  }
});

test('s15 R-qa-11: an answered row reads "Accepted by you", "Fix run to add" or "Follow-up" with a quiet Change, in both wordings', () => {
  for (const plain of [false, true]) {
    for (const value of ['accept', 'fix', 'later']) {
      const { el, doc } = srCard(NOTED([ANSWERED(1, value)]), { plain, featureId: `feat_done_${value}_${plain}` });
      const why = `${value}, plain ${plain}`;
      const row = noteRows(el)[0];
      assert.equal(row.querySelector('.ask-shipcard-ctl .ask-shipcard-by')?.textContent, DONE_WORDS[value], why);
      assert.equal(row.querySelector('[role="group"]'), null, why);
      const change = noteChange(el);
      assert.ok(change, why);
      assert.deepEqual([change.textContent, change.className, change.type], ['Change', 'btn btn-sm btn-quiet', 'button'], why);
      assert.deepEqual([change.getAttribute('aria-label'), change.title, change.getAttribute('aria-description')],
        ['Change the answer to note 1', 'Opens the choices of this note again', 'Opens the choices of this note again'], why);
      assert.deepEqual(actsOf(el), ['ship-answer-note-1-change'], why);
      assert.equal(row.querySelector('.plan-check-mark').getAttribute('aria-label'), DONE_WORDS[value], why);
      assert.match(row.title, new RegExp(`^${NOTE_TEXTS[0]} · ${DONE_WORDS[value]}( · \\d\\d:\\d\\d)?$`), why);
      // Accept and Later settle the note: the tick. A fix note still waits for its run.
      if (value === 'fix') assert.ok(row.querySelector('.plan-check-mark.is-wait'), why);
      else {
        assert.equal(row.querySelector('.plan-check-mark.is-wait'), null, why);
        assert.equal(row.querySelector('.plan-check-mark').firstElementChild.outerHTML, icon(doc, 'check', 12).outerHTML, why);
      }
    }
  }
});

test('s15: each answer is sent with its note once; the row then reads its answered form and the focus is on its Change', async () => {
  for (const value of ['accept', 'fix', 'later']) {
    const calls = [];
    const { el, doc } = srCard(NOTED([NOTE(1)]), { onAnswer: async (...a) => { calls.push(a); return { ok: true, smallRuns: NOTED([ANSWERED(1, value)]) }; } });
    blurOnDisable(doc);
    const b = answerBtn(el, 1, value);
    assert.ok(b, value);
    b.focus(); b.click();
    await tick(); await tick();
    assert.deepEqual(calls, [['note-1', value]]);
    assert.equal(noteRows(el)[0].querySelector('.ask-shipcard-by')?.textContent, DONE_WORDS[value], value);
    assert.equal(doc.activeElement, noteChange(el), value);
  }
});

test('s15: Change reopens the group with the current answer pressed and focused; Escape closes it back to Change, posting nothing', async () => {
  const calls = [];
  const { el, doc } = srCard(NOTED([ANSWERED(1, 'later')]), { onAnswer: async (...a) => { calls.push(a); return { ok: true, smallRuns: NOTED([ANSWERED(1, 'accept')]) }; } });
  blurOnDisable(doc);
  assert.ok(noteChange(el), 'the Change button');
  noteChange(el).focus(); noteChange(el).click();
  const group = answerGroup(el);
  assert.ok(group, 'the group is back');
  assert.deepEqual([...group.querySelectorAll('button')].map((b) => b.getAttribute('aria-pressed')), ['false', 'false', 'true']);
  assert.equal(doc.activeElement, answerBtn(el, 1, 'later'));
  key(doc.activeElement, 'Escape'); await tick();
  assert.equal(answerBtn(el), null, 'closed');
  assert.equal(doc.activeElement, noteChange(el));
  assert.deepEqual(calls, []);
  // Reopened again, another answer is sent and the row reads it.
  noteChange(el).click();
  answerBtn(el, 1, 'accept').focus(); answerBtn(el, 1, 'accept').click();
  await tick(); await tick();
  assert.deepEqual(calls, [['note-1', 'accept']]);
  assert.equal(noteRows(el)[0].querySelector('.ask-shipcard-by').textContent, 'Accepted by you');
  assert.equal(doc.activeElement, noteChange(el));
});

test('s15 R-qa-10: with one note on Later and nothing else open Create PR is on; an unanswered note keeps it off, a Fix now note offers the add instead', () => {
  const later = srCard(NOTED([ANSWERED(1, 'later')])).el;
  assert.equal(noteRows(later)[0].querySelector('.ask-shipcard-by')?.textContent, 'Follow-up');
  assert.deepEqual([createBtn(later).getAttribute('aria-disabled'), createBtn(later).classList.contains('btn-primary')], [null, true]);
  assert.equal(countLine(later).textContent, 'Everything is marked and answered');
  const open = srCard(NOTED([NOTE(1), ANSWERED(2, 'later')])).el;
  assert.ok(answerBtn(open), 'the note offers its answer');
  assert.equal(createBtn(open).getAttribute('aria-disabled'), 'true');
  assert.match(createBtn(open).getAttribute('aria-description'), /1 note to answer/);
  // Slice 16 (D9, D11): a Fix now note with no run is no longer a note to answer; Create PR is not offered at all.
  const fix = srCard(NOTED([ANSWERED(1, 'fix'), ANSWERED(2, 'later')])).el;
  assert.ok(noteChange(fix), 'the note offers Change');
  assert.equal(createBtn(fix), null, 'no Create PR while a fix run is to add');
  assert.equal(countLine(fix).textContent, '1 fix run to add');
});

test('s15: firstOpenControl(answer) gives the first unanswered note\'s Accept, else a Fix now note\'s Change, and null once all are settled', () => {
  const first = (items) => firstOpen(srCard(NOTED(items)).el, 'answer')?.dataset.act ?? null;
  assert.equal(first([ANSWERED(1, 'later'), NOTE(2)]), 'ship-answer-note-2-accept');
  assert.equal(first([ANSWERED(1, 'accept'), ANSWERED(2, 'fix')]), 'ship-answer-note-2-change', 'a fix-only card');
  assert.equal(first([ANSWERED(1, 'fix'), NOTE(2)]), 'ship-answer-note-2-accept', 'an unanswered note before a Fix now one');
  assert.equal(first([ANSWERED(1, 'later'), ANSWERED(2, 'accept')]), null);
});

// Slice 22 (D8, D9): "Answer N notes" goes to a note that still waits for its answer, not to one already on Fix now.
test('Answer 1 note with note 1 on Fix now and note 2 open: shipCounts gives notes 1, fixToAdd 1, and firstOpenControl gives note 2\'s Accept', async () => {
  const { shipCounts } = await import('../src/shared/shape/ship-stops.mjs');
  for (const plain of [false, true]) {
    const why = `plain ${plain}`;
    const sr = NOTED([ANSWERED(1, 'fix'), NOTE(2)]);
    const counts = shipCounts(sr);
    assert.deepEqual([counts.notes, counts.fixToAdd], [1, 1], why);
    const { el } = srCard(sr, { plain, featureId: `feat_answer_${plain}` });
    assert.ok(noteChange(el, 1), `${why}: note 1 offers Change`);
    const got = firstOpen(el, 'answer');
    assert.equal(got?.dataset.act, 'ship-answer-note-2-accept', why);
    assert.ok(got === answerBtn(el, 2, 'accept'), `${why}: that button of this card`);
  }
});

test('each open note row says which kind it is: "fix" while its fix run is to add, "answer" while unanswered, nothing once settled', () => {
  const items = [ANSWERED(1, 'fix'), NOTE(2), { id: 'note-3', text: 'the flaky test', ack: null, answer: 'later' },
    { id: 'note-4', text: 'the slow build', ack: null, answer: 'fix', run: 13 }];
  const { el } = srCard(NOTED(items));
  assert.deepEqual(noteRows(el).map((r) => r.__noteOpen || null), ['fix', 'answer', null, null]);
  // A Fix now note reopened by Change keeps its stored answer, so it stays a "fix" row until the answer changes.
  noteChange(el, 1).click();
  assert.ok(answerBtn(el, 1), 'the group is back');
  assert.equal(noteRows(el)[0].__noteOpen, 'fix');
});

test('firstOpenControl(answer) with only Fix now notes unsettled: the first one\'s Change', () => {
  const first = (items) => firstOpen(srCard(NOTED(items)).el, 'answer')?.dataset.act ?? null;
  assert.equal(first([ANSWERED(1, 'fix'), ANSWERED(2, 'fix')]), 'ship-answer-note-1-change');
  assert.equal(first([FIXED(1, 3), ANSWERED(2, 'fix')]), 'ship-answer-note-2-change', 'a note whose run is added is settled');
});

test('s15: flag off, an open note keeps its one Acknowledge button and posts through Acknowledge', async () => {
  const calls = [];
  const { el } = srCard(NOTED([{ id: 'note-1', text: NOTE_TEXTS[0], ack: null }]), { flags: '',
    onAcknowledge: async (...a) => { calls.push(a); return { ok: true }; }, onAnswer: async () => { throw new Error('never with the flag off'); } });
  assert.deepEqual(ackButtons(el).map((b) => [b.textContent, b.dataset.act]), [['Acknowledge', 'ship-ack-note-1']]);
  assert.equal(el.querySelector('.ask-shipcard-notes [role="group"], .ask-shipcard-notes .seg'), null);
  ackBtn(el).click(); await tick(); await tick();
  assert.deepEqual(calls, [['note-1']]);
});

test('s15: answerNote posts the check, the note and the answer to /note-answer, and answers the ledger or the error without throwing', async () => {
  assert.equal(typeof ShipCard.answerNote, 'function', 'ship-card.mjs exports answerNote');
  const sent = [];
  const real = globalThis.fetch;
  const replies = [
    async () => ({ ok: true, status: 200, json: async () => ({ smallRuns: { blocked: false } }) }),
    async () => ({ ok: false, status: 409, json: async () => ({ code: 'STALE', error: 'the Verifier checked again: read its notes, then answer' }) }),
    async () => ({ ok: false, status: 500, json: async () => { throw new Error('not json'); } }),
    async () => { throw new Error('offline'); },
  ];
  globalThis.fetch = (url, init) => { sent.push([url, init.method, init.headers['content-type'], JSON.parse(init.body)]); return replies.shift()(); };
  try {
    const call = () => ShipCard.answerNote('feat 1', '2026-11-27T10:00:00.000Z', 'note-1', 'later');
    assert.deepEqual(await call(), { ok: true, smallRuns: { blocked: false } });
    assert.deepEqual(await call(), { ok: false, error: 'the Verifier checked again: read its notes, then answer' });
    assert.deepEqual(await call(), { ok: false, error: 'HTTP 500' });
    const offline = await call();
    assert.equal(offline.ok, false);
    assert.match(offline.error, /offline/);
  } finally { globalThis.fetch = real; }
  assert.deepEqual(sent[0], ['/api/shape/features/feat%201/note-answer', 'POST', 'application/json',
    { checkAt: '2026-11-27T10:00:00.000Z', note: 'note-1', answer: 'later' }]);
});

// ---- Run 12: the Ship card on one row grid, with an off Create PR that says why ───────────────────────────────────
function localTime(at) { const d = new Date(at); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; }
function countLine(el) { const n = el.querySelector('.ask-shipcard-count'); assert.ok(n, 'the card has a count line'); return n; }
function confirmedRows(el) { return [...el.querySelectorAll('.ask-shipcard-confirmed .plan-check-row')]; }
function byOf(el) { return el.querySelector('.ask-shipcard-confirmed .ask-shipcard-ctl .ask-shipcard-by')?.textContent ?? null; }
function changeBtn(el, id = 'R-comp-4') { return el.querySelector(`[data-act="ship-mark-${id}-change"]`); }
/** [label, count] of each section, in card order: a section head's label and count, or the checked fold's line. */
function sections(el) {
  return [...el.querySelectorAll('.ask-shipcard-sect-head, .plan-check-line')].map((head) => {
    const count = head.querySelector('.ask-shipcard-sect-count');
    const label = head.matches('.plan-check-line') ? head.querySelector('.plan-fold-text').textContent : head.textContent.replace(count?.textContent || '', '').trim();
    return [label, count?.textContent ?? null];
  });
}
function sectionLabels(el) { return sections(el).map(([label]) => label); }
const key = (node, name) => node.dispatchEvent(new node.ownerDocument.defaultView.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
const inRow = (el, doc, i = 0) => { const row = confirmedRows(el)[i]; assert.ok(row.contains(doc.activeElement) && row !== doc.activeElement, `focus is in the row, not on ${doc.activeElement.tagName} ${doc.activeElement.textContent.slice(0, 40)}`); };

const DESIGN_ROW = () => ({ ...openRow('R-ux-2', 'waiting'), text: 'Emails read well on phones', role: 'design', roleLabel: 'Design' });
/** Two marks and one note open, three pull requests to create. */
const TWO_AND_ONE = (over = {}) => SR({ confirmed: [openRow('R-comp-4', 'waiting'), DESIGN_ROW()], waiting: ['R-comp-4', 'R-ux-2'], newPrs: 3,
  findings: { items: [NOTE(1)], checkAt: '2026-11-27T10:00:00.000Z', open: 1 }, reason: 'Waiting for Compliance to confirm R-comp-4', ...over });
const ONE_PR_SR = { ...READY_SR, order: DONE_SR.order.slice(0, 1).map((o) => ({ ...o, pr: null })) };

test('R-qa-7: "Create 3 PRs" is off, reachable by Tab, and its accessible description reads "Blocked: 2 to mark, 1 note to answer"', async () => {
  const opened = [];
  setShipDialogOpener((id) => { opened.push(id); });
  const { el, doc } = srCard(TWO_AND_ONE());
  assert.equal(stateLine(el), 'Your turn: mark 2 requirements');
  assert.equal(countLine(el).textContent, '2 to mark · 1 note to answer');
  const b = createBtn(el);
  assert.equal(b.textContent, 'Create 3 PRs');
  assert.equal(b.getAttribute('aria-disabled'), 'true');
  assert.equal(b.hasAttribute('disabled'), false, 'a real disabled would take it out of the Tab order');
  assert.equal(b.tabIndex, 0);
  assert.equal(b.getAttribute('title'), 'Blocked: 2 to mark, 1 note to answer');
  assert.equal(b.getAttribute('aria-description'), 'Blocked: 2 to mark, 1 note to answer');
  assert.equal(b.getAttribute('aria-describedby'), null);
  assert.ok(b.matches('button.btn.stopa-main'), 'drawn by renderStopActions');
  assert.ok(b.closest('.plan-actions.stopa-actions'));
  assert.equal(b.classList.contains('btn-primary'), false, 'an off Create is not the page\'s primary (one primary per page)');
  assert.equal(b.firstElementChild.outerHTML, icon(doc, 'pr-create', 14).outerHTML, 'the pr-create icon leads');
  assert.equal(el.querySelector('.stopa-then'), null, 'no Then line while off');
  assert.equal(el.querySelector('.ask-shipcard-why'), null);
  assert.doesNotMatch(el.textContent, /Blocked:/, 'no visible reason line');
  b.focus();
  assert.equal(doc.activeElement, b);
  b.click(); await tick(); await tick();
  assert.deepEqual(opened, [], 'a click on an off Create opens nothing');
  setShipDialogOpener(null);
});

test('R-qa-8: ready with 3 PRs reads the same title, main and Then in both wordings, and a click opens the Create PR dialog once', async () => {
  for (const plain of [false, true]) {
    const opened = [];
    setShipDialogOpener((id, o) => { opened.push([id, o]); });
    const { el } = srCard(READY_SR, { plain, featureId: `feat_ready3_${plain}` });
    assert.equal(stateLine(el), 'Your turn: create 3 PRs', `plain ${plain}`);
    assert.equal(createBtn(el).textContent, 'Create 3 PRs');
    assert.equal(el.querySelector('.stopa-then')?.textContent, 'Then: the branches are pushed and 3 stacked PRs open. No agents run.');
    assert.equal(createBtn(el).hasAttribute('aria-disabled'), false);
    assert.equal(createBtn(el).hasAttribute('title'), false);
    assert.ok(createBtn(el).classList.contains('btn-primary'));
    createBtn(el).click(); await tick(); await tick();
    assert.equal(opened.length, 1);
    assert.equal(opened[0][0], `feat_ready3_${plain}`);
    assert.equal(opened[0][1].opener, createBtn(el));
    assert.equal(opened[0][1].card, el);
  }
  setShipDialogOpener(null);
});

test('R-qa-8: ready with one PR reads "Your turn: create the PR" / "Create PR" / its Then line, in both wordings, and opens the dialog', async () => {
  for (const plain of [false, true]) {
    const opened = [];
    setShipDialogOpener((id) => { opened.push(id); });
    const { el } = srCard(ONE_PR_SR, { plain, featureId: `feat_ready1_${plain}` });
    assert.deepEqual([stateLine(el), createBtn(el).textContent, el.querySelector('.stopa-then')?.textContent],
      ['Your turn: create the PR', 'Create PR', 'Then: the branch is pushed and one PR opens. No agents run.'], `plain ${plain}`);
    createBtn(el).click(); await tick(); await tick();
    assert.deepEqual(opened, [`feat_ready1_${plain}`]);
  }
  setShipDialogOpener(null);
});

test('a double click on the ready Create PR opens the dialog once; it is aria-busy while opening and never disabled', async () => {
  const d = deferred(); let calls = 0;
  setShipDialogOpener(() => { calls += 1; return d.p; });
  const { el } = srCard(READY_SR);
  createBtn(el).click(); createBtn(el).click(); await tick(); createBtn(el).click(); await tick();
  assert.equal(calls, 1);
  assert.deepEqual([createBtn(el).getAttribute('aria-busy'), createBtn(el).hasAttribute('disabled')], ['true', false]);
  d.resolve(); await tick(); await tick();
  assert.equal(createBtn(el).hasAttribute('aria-busy'), false);
  createBtn(el).click(); await tick(); await tick();
  assert.equal(calls, 2, 'a later click opens it again');
  setShipDialogOpener(null);
});

test('a click while a mark saves opens no dialog, even on a card that was ready', async () => {
  const opened = [];
  setShipDialogOpener((id) => { opened.push(id); });
  const d = deferred();
  const { el } = srCard(READY_SR, { onConfirm: () => d.p });
  assert.ok(changeBtn(el), 'the marked row has Change');
  changeBtn(el).click();
  markBtn(el, 'dropped').click();
  reasonIn(el).value = 'Out of scope';
  key(reasonIn(el), 'Enter');
  createBtn(el).click(); await tick(); await tick();
  assert.deepEqual(opened, []);
  assert.equal(createBtn(el).hasAttribute('disabled'), false);
  d.resolve({ ok: false, error: 'no' }); await tick(); await tick();
  setShipDialogOpener(null);
});

test('no dialog opener on the small-runs card says where to create the PR', async () => {
  setShipDialogOpener(null);
  const { el } = srCard(READY_SR);
  assert.ok(createBtn(el).classList.contains('stopa-main'));
  createBtn(el).click();
  assert.equal(el.querySelector('.ask-card-err').textContent, 'Open the feature page to create its PR');
});

test('R-qa-9: the count line reads "Everything is marked and answered" with nothing left, and is a polite live region', () => {
  const ready = srCard(READY_SR).el;
  assert.equal(countLine(ready).textContent, 'Everything is marked and answered');
  assert.equal(countLine(ready).getAttribute('aria-live'), 'polite');
  const open = srCard(TWO_AND_ONE()).el;
  assert.equal(countLine(open).textContent, '2 to mark · 1 note to answer');
  assert.equal(countLine(open).getAttribute('aria-live'), 'polite');
  const answered = srCard(NOTED([NOTE(1, ACKED)])).el;
  assert.equal(countLine(answered).textContent, 'Everything is marked and answered');
});

test('the card reads top to bottom: title, count line, the sections, Effort, the error line, the actions', () => {
  const { el } = srCard(TWO_AND_ONE());
  const q = (s) => el.querySelector(s);
  const order = ['.ask-shipcard-stats', '.ask-shipcard-count', '.ask-shipcard-confirmed', '.ask-shipcard-notes', '.ask-shipcard-owned',
    '.rd-kv-row[data-fact="care"]', '.ask-card-err', '.stopa-actions'].map(q);
  order.forEach((n, i) => assert.ok(n, `part ${i}`));
  for (let i = 1; i < order.length; i++) assert.ok(order[i - 1].compareDocumentPosition(order[i]) & 4, `part ${i} follows part ${i - 1}`);
});

test('a repaint that changes nothing announces nothing and keeps the Create button', async () => {
  const { el } = srCard(TWO_AND_ONE(), { onConfirm: async () => ({ ok: false, error: 'no' }) });
  const text = countLine(el).firstChild;
  const button = createBtn(el);
  markBtn(el).click(); await tick(); await tick();
  assert.equal(el.querySelector('.ask-card-err').textContent, 'no');
  assert.equal(countLine(el).firstChild, text, 'the count line text is set only when it changes');
  assert.equal(createBtn(el), button, 'the actions row is rebuilt only when its words change');
});

test('sections: "To mark", "Verifier notes", "Checked by the runs and the Verifier", each with its count; the fold starts shut; each section is a named group', () => {
  const { el, doc } = srCard(TWO_AND_ONE());
  assert.deepEqual(sections(el), [['To mark', '2 left'], ['Verifier notes', '1 left'], ['Checked by the runs and the Verifier', '2']]);
  const fold = el.querySelector('.plan-check-line');
  assert.equal(fold.getAttribute('aria-expanded'), 'false');
  assert.equal(el.querySelector('.ask-shipcard-owned .plan-checks').hidden, true);
  for (const row of el.querySelectorAll('.ask-shipcard-owned .plan-check-row')) assert.ok(row.closest('.ask-shipcard-grid'), 'the owned rows are on the grid');
  for (const [list, label] of [['.ask-shipcard-confirmed', 'To mark'], ['.ask-shipcard-notes', 'Verifier notes']]) {
    const sect = el.querySelector(list).closest('.ask-shipcard-sect');
    assert.ok(sect, `${label}: a section`);
    assert.equal(sect.getAttribute('role'), 'group');
    const el_ = sect.getAttribute('aria-labelledby');
    assert.ok(el_, `${label}: named by its head`);
    const named = [...el.querySelectorAll('[id]')].find((n) => n.id === el_);
    assert.ok(named && named.textContent.includes(label), `${label}: the head names the section`);
    assert.equal(doc.body.contains(named), true);
  }
  const done = srCard(NOTED([NOTE(1, ACKED), NOTE(2, ACKED)])).el;
  assert.deepEqual(sections(done).slice(0, 2), [['To mark', 'all 1 marked'], ['Verifier notes', 'all 2 answered']]);
});

test('a section with no rows is not drawn', () => {
  const noMarks = srCard(SR({ confirmed: [], waiting: [], blocked: false, reason: null })).el;
  assert.deepEqual(sectionLabels(noMarks), ['Checked by the runs and the Verifier']);
  assert.equal(noMarks.querySelector('.ask-shipcard-confirmed'), null);
  const noOwned = srCard(SR({ owned: [] })).el;
  assert.deepEqual(sectionLabels(noOwned), ['To mark']);
  assert.equal(noOwned.querySelector('.plan-check-line'), null);
});

test('the To mark rows are one grid: each row holds its mark, role icon, id, text and control; the E4 control is the first open row\'s Met', () => {
  const { el } = srCard(TWO_AND_ONE());
  const list = el.querySelector('.ask-shipcard-confirmed');
  for (const cls of ['plan-checks', 'srows', 'ask-shipcard-grid']) assert.ok(list.classList.contains(cls), cls);
  assert.equal(list.classList.contains('is-plain'), false);
  const rows = confirmedRows(el);
  assert.equal(rows.length, 2);
  assert.deepEqual([...list.children], rows, 'the list holds the rows only: no picker between them');
  for (const row of rows) {
    assert.ok(row.classList.contains('ask-shipcard-mark'));
    for (const part of ['.plan-check-mark', '.plan-check-icon', '.plan-check-id', '.plan-check-label', '.ask-shipcard-ctl']) assert.ok(row.querySelector(part), part);
    assert.equal(row.querySelector('.plan-check-detail'), null);
  }
  const first = firstOpen(el, 'mark');
  assert.equal(first, rows[0].querySelector('.ask-shipcard-ctl [data-act="ship-mark-R-comp-4-met"]'));
});

test('open To mark rows carry the full requirement text as their tooltip, in both wordings', async () => {
  const at = '2026-11-22T16:55:00.000Z';
  const long = 'Every export of the report keeps the data inside the EU, whoever asks for it and however long the file is kept afterwards';
  const confirmed = [openRow('R-comp-4', 'waiting'), DESIGN_ROW(),
    { ...openRow('R-ux-3', 'needs-reason', 'not-met'), text: long },
    { ...openRow('R-sec-2', 'confirmed'), text: 'Owners only', at }];
  for (const plain of [false, true]) {
    const { el } = srCard(SR({ confirmed, waiting: ['R-comp-4', 'R-ux-2', 'R-ux-3'] }), { plain });
    assert.equal(el.querySelector('.ask-shipcard-confirmed').classList.contains('is-plain'), plain, 'the fixture: the wording');
    const titles = () => confirmedRows(el).map((r) => r.getAttribute('title'));
    const marked = `Owners only · Met by you · ${localTime(at)}`;
    const want = [...confirmed.slice(0, 3).map((c) => c.text), marked];
    assert.deepEqual(titles(), want, `plain ${plain}: waiting, waiting, needs-reason, marked`);
    // Not met pressed on a waiting row: the reason field opens, nothing is saved, the tooltip stays the text.
    markBtn(el, 'not-met').click(); await tick();
    assert.ok(confirmedRows(el)[0].querySelector('input'), 'the fixture: the reason field is open');
    assert.deepEqual(titles(), want, `plain ${plain}: the reason field open`);
    // A marked row reopened with Change keeps its marked tooltip: it is not open by state.
    changeBtn(el, 'R-sec-2').click(); await tick();
    assert.ok(confirmedRows(el)[3].querySelector('.seg'), 'the fixture: the marked row is reopened');
    assert.equal(confirmedRows(el)[3].getAttribute('title'), marked, `plain ${plain}: reopened`);
  }
});

test('R-qa-11: each To mark row\'s role icon is the role\'s ROLE_ICONS icon, named by its role', () => {
  const rowOf = (id, role, roleLabel) => ({ ...openRow(id, 'waiting'), role, roleLabel });
  const confirmed = [rowOf('R-comp-4', 'compliance', 'Compliance'), rowOf('R-ux-2', 'design', 'Design'), rowOf('R-x-1', 'nobody', 'Nobody')];
  const { el, doc } = srCard(SR({ confirmed, waiting: confirmed.map((c) => c.id) }));
  const icons = confirmedRows(el).map((r) => r.querySelector('.plan-check-icon'));
  icons.forEach((n, i) => {
    assert.ok(n, `row ${i} has a role icon`);
    assert.equal(n.getAttribute('role'), 'img');
    assert.equal(n.getAttribute('aria-label'), confirmed[i].roleLabel);
    const name = ROLE_ICONS[perspectiveOfRole(confirmed[i].role)] || NO_ROLE_ICON;
    assert.equal(n.innerHTML, icon(doc, name, 14).outerHTML, `row ${i}: ${name}`);
  });
});

test('R-qa-11: the card says none of the grey helper lines', () => {
  const at = '2026-11-22T16:55:00.000Z';
  const sr = SR({ confirmed: [openRow('R-comp-4', 'waiting'), { ...openRow('R-sec-2', 'confirmed'), at },
    { ...openRow('R-ux-2', 'confirmed', 'dropped', 'later'), at }], waiting: ['R-comp-4'],
    findings: { items: [NOTE(1, ACKED), NOTE(2)], checkAt: '2026-11-27T10:00:00.000Z', open: 1 } });
  const { el } = srCard(sr);
  assert.ok(el.querySelector('.ask-shipcard-count'), 'the new card');
  assert.doesNotMatch(el.textContent, /from the Verifier|waiting for you to confirm|acknowledged ·|confirmed by|Marked[^·]*by you/);
  assert.equal(el.querySelector('.ask-shipcard-why'), null);
  assert.match(noteRows(el)[0].title, /Accepted by you · \d\d:\d\d$/);
});

test('R-qa-11: each row text is read once: no sr-only copy, who marked and when only in the tooltip, each mark named by its state', () => {
  const at = '2026-11-22T16:55:00.000Z';
  const sr = SR({ confirmed: [openRow('R-comp-4', 'waiting'), { ...openRow('R-sec-2', 'confirmed'), text: 'Owners only', at }], waiting: ['R-comp-4'],
    findings: { items: [NOTE(1, ACKED), NOTE(2)], checkAt: '2026-11-27T10:00:00.000Z', open: 1 } });
  const { el } = srCard(sr);
  const once = (row, text) => {
    assert.equal(row.textContent.split(text).length - 1, 1, `${text} once in the row`);
    assert.equal(row.querySelector('.sr-only'), null);
  };
  const [waiting, met] = confirmedRows(el);
  once(waiting, 'The data stays in the EU');
  once(met, 'Owners only');
  const [acked, open] = noteRows(el);
  once(acked, NOTE_TEXTS[0]);
  once(open, NOTE_TEXTS[1]);
  assert.deepEqual([waiting, met, acked, open].map((r) => r.querySelector('.plan-check-mark').getAttribute('aria-label')),
    ['waiting', 'confirmed', 'Accepted by you', 'open']);
  assert.equal(met.title, `Owners only · Met by you · ${localTime(at)}`);
  assert.equal(acked.title, `${NOTE_TEXTS[0]} · Accepted by you · ${localTime(ACKED.at)}`);
});

test('plain wording drops the id column and names the controls by the requirement text', async () => {
  const sent = [];
  const sr = SR({ confirmed: [openRow('R-comp-4', 'waiting'), { ...openRow('R-sec-2', 'confirmed'), text: 'Owners only' }], waiting: ['R-comp-4'] });
  const { el } = srCard(sr, { plain: true, onConfirm: async (...a) => { sent.push(a); return { ok: true }; } });
  const list = el.querySelector('.ask-shipcard-confirmed');
  assert.ok(list.classList.contains('is-plain'));
  assert.equal(list.querySelector('.plan-check-id'), null);
  assert.equal(markBtn(el).closest('.seg').getAttribute('aria-label'), 'Mark The data stays in the EU');
  assert.equal(changeBtn(el, 'R-sec-2').getAttribute('aria-label'), 'Change the mark of Owners only');
  markBtn(el, 'not-met').click();
  assert.equal(reasonIn(el).getAttribute('aria-label'), 'The data stays in the EU: why it is not met');
  key(reasonIn(el), 'Escape');
  markBtn(el, 'dropped').click();
  assert.equal(reasonIn(el).getAttribute('aria-label'), 'The data stays in the EU: why it is dropped');
  key(reasonIn(el), 'Escape');
  await tick();
  assert.deepEqual(sent, []);
});

test('R-qa-9: Change reopens the row\'s group with the saved mark pressed and focused; Escape closes it with no post and focuses Change', async () => {
  const sent = [];
  const { el, doc } = srCard(READY_SR, { onConfirm: async (...a) => { sent.push(a); return { ok: true }; } });
  assert.ok(changeBtn(el), 'the marked row has Change');
  changeBtn(el).focus();
  changeBtn(el).click();
  const seg = markBtn(el).closest('.seg');
  assert.ok(confirmedRows(el)[0].contains(seg));
  assert.equal(seg.getAttribute('aria-label'), 'Mark R-comp-4');
  assert.deepEqual([...seg.querySelectorAll('button')].map((b) => b.getAttribute('aria-pressed')), ['true', 'false', 'false']);
  assert.equal(doc.activeElement, markBtn(el, 'met'));
  inRow(el, doc);
  key(doc.activeElement, 'Escape');
  await tick();
  assert.equal(markBtn(el), null, 'closed');
  assert.equal(doc.activeElement, changeBtn(el));
  assert.equal(byOf(el), 'Met by you');
  assert.deepEqual(sent, []);
  const notMet = srCard(SR({ ...READY_SR, confirmed: [SR_ROW('confirmed', null, 'not-met', 'Legal has not signed')] }));
  changeBtn(notMet.el).click();
  assert.equal(notMet.doc.activeElement, markBtn(notMet.el, 'not-met'), 'the pressed mark, not Met');
});

test('pressing the already pressed mark in an open Change closes it with no post and focuses Change', async () => {
  const sent = [];
  const { el, doc } = srCard(READY_SR, { onConfirm: async (...a) => { sent.push(a); return { ok: true }; } });
  assert.ok(changeBtn(el), 'the marked row has Change');
  changeBtn(el).click();
  markBtn(el, 'met').click();
  await tick();
  assert.deepEqual(sent, []);
  assert.equal(markBtn(el), null);
  assert.equal(doc.activeElement, changeBtn(el));
});

test('Escape in the reason field of an open row posts nothing, drops the draft and focuses the picked mark', async () => {
  const sent = [];
  const { el, doc } = srCard(SR(), { onConfirm: async (...a) => { sent.push(a); return { ok: true }; } });
  markBtn(el, 'not-met').click();
  assert.ok(confirmedRows(el)[0].contains(reasonIn(el)), 'the field is inside its row');
  reasonIn(el).value = 'half';
  reasonIn(el).dispatchEvent(new doc.defaultView.Event('input'));
  key(reasonIn(el), 'Escape');
  await tick(); await tick();
  assert.deepEqual(sent, []);
  assert.equal(reasonIn(el), null);
  assert.equal(markBtn(el, 'not-met').getAttribute('aria-pressed'), 'false', 'the row is as saved');
  assert.equal(doc.activeElement, markBtn(el, 'not-met'));
  inRow(el, doc);
});

test('Escape in the reason field of a row that was marked before focuses its Change', async () => {
  const sent = [];
  const { el, doc } = srCard(READY_SR, { onConfirm: async (...a) => { sent.push(a); return { ok: true }; } });
  assert.ok(changeBtn(el), 'the marked row has Change');
  changeBtn(el).click();
  markBtn(el, 'dropped').click();
  assert.equal(doc.activeElement, reasonIn(el));
  reasonIn(el).value = 'half';
  reasonIn(el).dispatchEvent(new doc.defaultView.Event('input'));
  key(reasonIn(el), 'Escape');
  await tick(); await tick();
  assert.deepEqual(sent, []);
  assert.equal(doc.activeElement, changeBtn(el));
  assert.equal(byOf(el), 'Met by you');
});

test('a refused mark keeps the row\'s mark, shows the error, and focus stays in the row', async () => {
  const error = 'the feature already shipped';
  const { el, doc } = srCard(READY_SR, { onConfirm: async () => ({ ok: false, error }) });
  blurOnDisable(doc);
  assert.ok(changeBtn(el), 'the marked row has Change');
  changeBtn(el).click();
  markBtn(el, 'dropped').click();
  reasonIn(el).value = 'Out of scope';
  key(reasonIn(el), 'Enter');
  await tick(); await tick();
  assert.equal(el.querySelector('.ask-card-err').textContent, error);
  assert.equal(confirmedRows(el)[0].querySelector('.plan-check-mark').getAttribute('aria-label'), 'confirmed', 'the saved mark stays');
  inRow(el, doc);
  assert.equal(doc.activeElement, reasonIn(el), 'a draft remains: the field takes the focus');
  const open = srCard(SR(), { onConfirm: async () => ({ ok: false, error }) });
  blurOnDisable(open.doc);
  markBtn(open.el).focus();
  markBtn(open.el).click();
  await tick(); await tick();
  assert.equal(open.doc.activeElement, markBtn(open.el), 'the button of the mark tried');
  inRow(open.el, open.doc);
});

// ---- Show / Hide on a cut note ----
/** jsdom has no layout: every `.plan-check-label` reads `width` px of text in a 200px box; ResizeObserver and
 *  requestAnimationFrame are stand-ins, so the card can measure after it is in the document. */
function noteLayout(width) {
  const observers = [];
  const had = { ro: globalThis.ResizeObserver, raf: globalThis.requestAnimationFrame };
  const prepare = (doc) => {
    const win = doc.defaultView;
    for (const [name, value] of [['scrollWidth', width], ['clientWidth', 200]]) {
      Object.defineProperty(win.Element.prototype, name, { configurable: true, get() { return this.classList.contains('plan-check-label') ? value : 0; } });
    }
    class RO {
      constructor(cb) { this.cb = cb; this.targets = []; observers.push(this); }
      observe(t) { this.targets.push(t); setTimeout(() => this.fire(), 0); }
      unobserve() {}
      disconnect() { this.targets = []; }
      fire() { if (this.targets.length) this.cb(this.targets.map((target) => ({ target, contentRect: { width: 200 } })), this); }
    }
    win.ResizeObserver = RO; globalThis.ResizeObserver = RO;
    win.requestAnimationFrame = (f) => setTimeout(() => f(0), 0); globalThis.requestAnimationFrame = win.requestAnimationFrame;
  };
  const settle = async () => { await tick(); for (const o of observers) o.fire(); await tick(); await tick(); };
  const restore = () => { globalThis.ResizeObserver = had.ro; globalThis.requestAnimationFrame = had.raf; };
  return { prepare, settle, restore };
}
const moreBtn = (el, n = 1) => el.querySelector(`[data-act="ship-note-note-${n}-more"]`);
const moreWord = (b) => b.textContent.replace('›', '').trim();

test('a cut note has Show, which opens to Hide with focus kept on it; the text is never hidden', async () => {
  const layout = noteLayout(500);
  try {
    const { el, doc } = srCard(NOTED([NOTE(1)]), { prepare: layout.prepare });
    await layout.settle();
    const b = moreBtn(el);
    assert.ok(b, 'a cut note offers Show');
    assert.equal(b.className, 'btn btn-sm btn-quiet');
    assert.equal(moreWord(b), 'Show');
    assert.equal(b.getAttribute('aria-expanded'), 'false');
    assert.ok(b.querySelector('.plan-chev'));
    assert.ok(noteRows(el)[0].contains(b));
    b.focus(); b.click(); await layout.settle();
    const open = moreBtn(el);
    assert.equal(moreWord(open), 'Hide');
    assert.equal(open.getAttribute('aria-expanded'), 'true');
    const row = noteRows(el)[0];
    assert.ok(row.matches('.is-open') || row.querySelector('.is-open'), 'the row is open');
    assert.equal(row.querySelector('.plan-check-label').closest('[hidden]'), null, 'fold() is not used: the cut text stays visible');
    assert.equal(doc.activeElement, open);
    open.click(); await layout.settle();
    assert.equal(moreWord(moreBtn(el)), 'Show');
    assert.equal(moreBtn(el).getAttribute('aria-expanded'), 'false');
    assert.equal(noteRows(el)[0].querySelector('.is-open'), null);
    assert.equal(noteRows(el)[0].matches('.is-open'), false);
  } finally { layout.restore(); }
});

test('a note that fits has no Show button', async () => {
  const layout = noteLayout(150);
  try {
    const { el } = srCard(NOTED([NOTE(1)]), { prepare: layout.prepare });
    await layout.settle();
    assert.ok(noteRows(el)[0].classList.contains('is-note'), 'the new note row');
    assert.equal(moreBtn(el), null);
    assert.deepEqual(ackButtons(el).map((b) => b.textContent), ['Accept', 'Fix now', 'Later']);
  } finally { layout.restore(); }
});

test('after an answer on a cut note the focus stays in its row, on Change, and Show stays', async () => {
  const layout = noteLayout(500);
  try {
    const { el, doc } = srCard(NOTED([NOTE(1)]), { prepare: layout.prepare, onAnswer: async () => ({ ok: true, smallRuns: NOTED([NOTE(1, ACKED)]) }) });
    await layout.settle();
    blurOnDisable(doc);
    assert.ok(answerBtn(el), 'the Accept button');
    answerBtn(el).focus(); answerBtn(el).click();
    await layout.settle();
    assert.ok(moreBtn(el), 'the answered note keeps its Show');
    assert.equal(doc.activeElement, noteChange(el));
    assert.ok(noteRows(el)[0].contains(doc.activeElement));
  } finally { layout.restore(); }
});

test('Decision 4: an unowned requirement keeps Create off with the server\'s reason under the title "Waiting"', async () => {
  const opened = [];
  setShipDialogOpener((id) => { opened.push(id); });
  const reason = 'R-ops-1 is owned by no run and confirmed by no person';
  const { el } = srCard(SR({ confirmed: [], waiting: [], blocked: true, reason, unowned: ['R-ops-1'] }));
  assert.equal(stateLine(el), 'Waiting');
  assert.deepEqual([createBtn(el).getAttribute('aria-disabled'), createBtn(el).getAttribute('aria-description'), createBtn(el).title], ['true', reason, reason]);
  assert.equal(createBtn(el).hasAttribute('disabled'), false);
  assert.equal(el.querySelector('.stopa-then'), null);
  createBtn(el).click(); await tick(); await tick();
  assert.deepEqual(opened, [], 'never on while the server says blocked');
  setShipDialogOpener(null);
});

test('applied: the PR rows and the Not met rows are on the grid, with their words unchanged', () => {
  const done = { ...DONE_SR, unmet: [{ id: 'R-comp-4', text: 'The data stays in the EU', mark: 'dropped', reason: 'Out of scope' }] };
  const { el } = srCard(done, { phase: 'applied' });
  for (const list of ['.ask-shipcard-prs', '.ask-shipcard-unmet']) assert.ok(el.querySelector(list).classList.contains('ask-shipcard-grid'), list);
  assert.equal(el.querySelector('.ask-shipcard-unmet .plan-check-detail').textContent, 'Dropped · Out of scope');
});

test('flag off: a marked feature\'s Ship card stays as before (the flag-off golden pins its markup)', () => {
  const { el } = srCard(SR(), { flags: '' });
  assert.equal(el.querySelector('.ask-shipcard-stats').textContent, 'Your turn: mark what only a person can');
  const why = el.querySelector('.ask-shipcard-why');
  assert.equal(why.textContent, 'Waiting for Compliance to confirm R-comp-4');
  assert.deepEqual([createBtn(el).disabled, createBtn(el).getAttribute('aria-describedby')], [true, why.id]);
  assert.equal(el.querySelector('.ask-shipcard-grid, .ask-shipcard-count, .stopa-actions'), null);
});

// ---- The row grid's CSS (shape-it.css): named lines, narrow at 520px, tokens only ----
const shipCss = () => cssRules(readFileSync(new URL('../ui/public/shape/shape-it.css', import.meta.url), 'utf8'));
const decl = (body, prop) => [...body.matchAll(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'g'))].map((m) => m[1].trim()).at(-1) || '';
const selectors = (r) => r.sel.split(/,(?![^(]*\))/).map((x) => x.trim());
const shipRules = () => shipCss().filter((r) => /\.ask-shipcard/.test(r.sel) || /@container ask-shipcard/.test(r.media));

test('Ship row grid CSS: the card is the ask-shipcard container, and at 520px the control cell drops under the text, left-aligned', () => {
  const rules = shipRules();
  const container = rules.filter((r) => !r.media && decl(r.body, 'container'));
  assert.equal(container.length, 1, 'one container declaration');
  assert.deepEqual(selectors(container[0]), ['.ask-shipcard.ask-shipcard-gridcard'], 'the grid card only, not every small-runs Ship card');
  assert.match(decl(container[0].body, 'container'), /^ask-shipcard\s*\/\s*inline-size$/);
  const narrow = rules.filter((r) => /@container ask-shipcard \(max-width:\s*520px\)/.test(r.media) && /\.ask-shipcard-ctl(?![-\w])/.test(r.sel));
  assert.ok(narrow.length > 0, 'the @container ask-shipcard (max-width:520px) rule for .ask-shipcard-ctl');
  const body = narrow.map((r) => r.body).join(';');
  assert.match(decl(body, 'grid-column'), /^text\s*\/\s*end$/);
  assert.equal(decl(body, 'justify-self'), 'start');
});

test('Ship row grid CSS: the bold title line and the count line belong to the grid card; the other small-runs cards keep their look', () => {
  const rules = shipRules().filter((r) => !r.media);
  const stats = rules.filter((r) => selectors(r).some((x) => /\.ask-shipcard-stats$/.test(x)) && decl(r.body, 'font-weight'));
  assert.ok(stats.length > 0, 'the title line weight rule');
  for (const r of stats) assert.ok(selectors(r).every((x) => x.includes('.ask-shipcard-gridcard')), `${r.sel} needs .ask-shipcard-gridcard`);
  const count = rules.filter((r) => selectors(r).some((x) => /\.ask-shipcard-count$/.test(x)));
  for (const r of count) assert.ok(selectors(r).every((x) => x.includes('.ask-shipcard-gridcard')), `${r.sel} needs .ask-shipcard-gridcard`);
});

test('Ship row grid CSS: both templates are named lines, the plain one without the id track, and no rule uses a numeric grid line', () => {
  const rules = shipRules();
  const rows = rules.filter((r) => !r.media && /\.ask-shipcard-grid[^>,]*>\s*\.plan-check-row/.test(r.sel) && decl(r.body, 'grid-template-columns'));
  const plain = rows.filter((r) => /\.is-plain/.test(r.sel));
  const technical = rows.filter((r) => !/\.is-plain/.test(r.sel));
  assert.ok(technical.length > 0, 'the grid template');
  assert.ok(plain.length > 0, 'the plain grid template');
  for (const [list, names] of [[technical, ['mark', 'icon', 'id', 'text', 'ctl', 'end']], [plain, ['mark', 'icon', 'text', 'ctl', 'end']]]) {
    const value = decl(list[0].body, 'grid-template-columns');
    for (const n of names) assert.match(value, new RegExp(`\\[${n}\\]`), `[${n}] in ${value}`);
  }
  assert.doesNotMatch(decl(plain[0].body, 'grid-template-columns'), /\[id\]/);
  const base = technical.map((r) => r.body).join(';');
  assert.equal(decl(base, 'display'), 'grid');
  assert.match(decl(base, 'margin'), /^0$/, 'resets chat-action.css\'s .ask-shipcard-mark margin');
  const numeric = rules.flatMap((r) => ['grid-column', 'grid-column-start', 'grid-column-end', 'grid-area']
    .map((p) => [r.sel, p, decl(r.body, p)])).filter(([, , v]) => /(?<![-\w])-?\d/.test(v));
  assert.deepEqual(numeric, []);
});

test('Ship row grid CSS: the label clamps to two lines, the reason field takes the text column at full width, tokens only and still', () => {
  const rules = shipRules();
  assert.ok(rules.some((r) => /\.plan-check-label/.test(r.sel) && /-webkit-line-clamp\s*:\s*2(?!\d)/.test(r.body)), 'two-line clamp');
  assert.ok(rules.some((r) => /\.is-note/.test(r.sel) && /text-overflow\s*:\s*ellipsis/.test(r.body)), 'a note is one line with an ellipsis');
  assert.ok(rules.some((r) => /\.is-open/.test(r.sel) && /white-space\s*:\s*(?:normal|pre-wrap)/.test(r.body)), 'and wraps when open');
  const bodyOf = (re) => rules.filter((r) => !r.media && re.test(r.sel)).map((r) => r.body).join(';');
  const field = bodyOf(/\.ask-shipcard\.is-small-runs[^,]*\.input/);
  assert.equal(decl(field, 'max-width'), 'none');
  assert.match(decl(field, 'flex'), /^none$/);
  assert.equal(decl(field, 'width'), '100%');
  assert.ok(rules.some((r) => /\.input/.test(r.sel) && /grid-column\s*:\s*text\s*\/\s*end/.test(r.body)), 'the field on the text column');
  assert.ok(rules.some((r) => /\.ask-shipcard-reason/.test(r.sel) && /grid-column\s*:\s*text\s*\/\s*end/.test(r.body)), 'the saved reason on the text column');
  assert.match(decl(bodyOf(/\.ask-shipcard-by(?![-\w])/), 'color'), /^var\(--ink-2\)$/);
  const all = rules.map((r) => r.body).join(';');
  assert.doesNotMatch(all, /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch)\(/, 'no raw colour');
  assert.doesNotMatch(all, /(?:^|;)\s*(?:animation|transition)[\w-]*\s*:/m, 'still');
  const raw = readFileSync(new URL('../ui/public/shape/shape-it.css', import.meta.url), 'utf8');
  assert.doesNotMatch(raw, /@keyframes\s+ask-shipcard/);
});

test('Ship row grid CSS: an off Create PR reads off (opacity .45, not-allowed) and its hover keeps the panel', () => {
  const rules = shipRules().filter((r) => !r.media && /\.ask-shipcard\.is-small-runs\s+\.stopa-main\[aria-disabled="true"\]/.test(r.sel));
  const off = rules.filter((r) => !/:hover/.test(r.sel)).map((r) => r.body).join(';');
  assert.equal(decl(off, 'opacity'), '.45');
  assert.equal(decl(off, 'cursor'), 'not-allowed');
  const hover = rules.filter((r) => /:hover/.test(r.sel)).map((r) => r.body).join(';');
  assert.equal(decl(hover, 'background-color'), 'var(--panel)');
});

test('Ship row grid CSS: the classic card\'s .ask-shipcard-mark rules in chat-action.css are unchanged (R-arch-10)', () => {
  const css = readFileSync(new URL('../ui/public/chat/chat-action.css', import.meta.url), 'utf8');
  assert.deepEqual(css.split('\n').filter((l) => l.includes('.ask-shipcard-mark')), [
    '.ask-shipcard-mark{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;margin:2px 0 6px 20px;min-width:0;}',
    '.ask-shipcard-mark .seg button{white-space:nowrap;}',
    '.ask-shipcard-mark .input-sm{flex:1 1 100%;max-width:320px;min-width:0;}',
  ]);
});

// ── Slice 16 (R-arch-5, R-ux-5, R-ux-6): Fix now adds runs, from the Ship card ───────────────────────────────────
const FIX_WORKING = 'The fix runs are being built';
/** Note `n` on Fix now: with no run, or with its run added as run `run`. */
const FIXED = (n, run) => ({ ...ANSWERED(n, 'fix'), ...(run === undefined ? {} : { run }) });
const fixBtn = (el) => el.querySelector('[data-act="ship-fix-runs"]');
const mainBtn = (el) => el.querySelector('.stopa-actions .stopa-main');
const primaries = (el) => [...el.querySelectorAll('.btn-primary')];
const reasonAttrs = (b) => [b.getAttribute('aria-disabled'), b.hasAttribute('disabled'), b.getAttribute('title'), b.getAttribute('aria-description')];

test('R-qa-10: one Fix now note with no run: one primary "Add 1 fix run, then check again" with its Then line, in both wordings, and no Create PR', () => {
  for (const plain of [false, true]) {
    const { el, doc } = srCard(NOTED([FIXED(1)]), { plain, featureId: `feat_fix_${plain}` });
    const why = `plain ${plain}`;
    assert.equal(stateLine(el), 'Your turn: add 1 fix run', why);
    assert.equal(countLine(el).textContent, '1 fix run to add', why);
    const b = fixBtn(el);
    assert.ok(b, `${why}: the ship-fix-runs button`);
    assert.equal(b.textContent, 'Add 1 fix run, then check again', why);
    assert.deepEqual(primaries(el), [b], why);
    assert.ok(b.matches('button.btn.stopa-main'), 'drawn by renderStopActions');
    assert.deepEqual(reasonAttrs(b), [null, false, null, null], why);
    assert.equal(b.querySelector('svg'), null, 'no pr-create icon: it creates no PR');
    assert.equal(el.querySelector('.stopa-then')?.textContent, 'Then: the fix run starts; the Verifier checks again.', why);
    assert.equal(createBtn(el), null, why);
    assert.equal(el.querySelectorAll('.stopa-actions button').length, 1, 'no other button');
    b.focus();
    assert.equal(doc.activeElement, b);
  }
});

test('D7: two Fix now notes read "Add 2 fix runs, then check again" with the plural title, count and Then', () => {
  const { el } = srCard(NOTED([FIXED(1), FIXED(2)]));
  assert.deepEqual([stateLine(el), countLine(el).textContent, fixBtn(el)?.textContent, el.querySelector('.stopa-then')?.textContent],
    ['Your turn: add 2 fix runs', '2 fix runs to add', 'Add 2 fix runs, then check again', 'Then: the fix runs start; the Verifier checks again.']);
});

test('s16: a click calls onAddFixRuns once and opens no dialog; in flight it is aria-disabled "Adding the fix runs", focusable and never disabled', async () => {
  const opened = []; setShipDialogOpener((id) => { opened.push(id); });
  const d = deferred(); const calls = [];
  const { el, doc } = srCard(NOTED([FIXED(1)]), { onAddFixRuns: (...a) => { calls.push(a); return d.p; } });
  blurOnDisable(doc);
  assert.ok(fixBtn(el), 'the ship-fix-runs button');
  fixBtn(el).focus(); fixBtn(el).click(); fixBtn(el)?.click(); await tick(); mainBtn(el).click(); await tick();
  assert.equal(calls.length, 1);
  assert.deepEqual(reasonAttrs(mainBtn(el)), ['true', false, 'Adding the fix runs', 'Adding the fix runs']);
  assert.equal(doc.activeElement, mainBtn(el), 'the focus stays on the main button');
  d.resolve({ ok: true, smallRuns: NOTED([FIXED(1, 3)]), added: [{ note: 'note-1', index: 3 }] });
  await tick(); await tick();
  assert.deepEqual(opened, []);
  setShipDialogOpener(null);
});

test('R-qa-11: the reply repaints the row to "Fix run 3 added" with a tick and no Change, counts "1 fix run added" and keeps the focus on the main button', async () => {
  const { el, doc } = srCard(NOTED([FIXED(1)]), { onAddFixRuns: async () => ({ ok: true, smallRuns: NOTED([FIXED(1, 3)]), added: [{ note: 'note-1', index: 3 }] }) });
  blurOnDisable(doc);
  assert.ok(fixBtn(el), 'the ship-fix-runs button');
  fixBtn(el).focus(); fixBtn(el).click(); await tick(); await tick();
  const row = noteRows(el)[0];
  assert.equal(row.querySelector('.ask-shipcard-ctl .ask-shipcard-by')?.textContent, 'Fix run 3 added');
  assert.equal(noteChange(el), null, 'Change is gone once the run is added');
  assert.deepEqual(ackButtons(el).map((b) => b.dataset.act).filter((a) => a.startsWith('ship-answer-')), []);
  assert.equal(row.querySelector('[role="group"]'), null);
  assert.equal(row.querySelector('.plan-check-mark.is-wait'), null, 'settled');
  assert.equal(row.querySelector('.plan-check-mark').firstElementChild.outerHTML, icon(doc, 'check', 12).outerHTML);
  assert.equal(row.outerHTML.includes('Fix run to add'), false, 'neither the tooltip nor the mark\'s name still says it is to add');
  assert.equal(countLine(el).textContent, '1 fix run added');
  assert.equal(doc.activeElement, mainBtn(el), `focus is on ${doc.activeElement.outerHTML.slice(0, 120)}`);
});

test('D15: after a fresh add the repainted main button is off with "The fix runs are being built"; a click posts nothing and opens no Create PR dialog', async () => {
  const opened = []; setShipDialogOpener((id) => { opened.push(id); });
  const calls = [];
  const { el } = srCard(NOTED([FIXED(1)]), { onAddFixRuns: async () => { calls.push(1); return { ok: true, smallRuns: NOTED([FIXED(1, 3)]), added: [{ note: 'note-1', index: 3 }] }; } });
  assert.ok(fixBtn(el), 'the ship-fix-runs button');
  fixBtn(el).click(); await tick(); await tick();
  assert.deepEqual(reasonAttrs(mainBtn(el)), ['true', false, FIX_WORKING, FIX_WORKING]);
  mainBtn(el).click(); await tick(); await tick();
  assert.equal(calls.length, 1);
  assert.deepEqual(opened, []);
  setShipDialogOpener(null);
});

test('s16: a reply that added nothing (a repeat) leaves Create PR on', async () => {
  const { el } = srCard(NOTED([FIXED(1)]), { onAddFixRuns: async () => ({ ok: true, smallRuns: NOTED([FIXED(1, 3)]), added: [] }) });
  assert.ok(fixBtn(el), 'the ship-fix-runs button');
  fixBtn(el).click(); await tick(); await tick();
  assert.equal(fixBtn(el), null);
  assert.deepEqual([createBtn(el)?.getAttribute('aria-disabled'), createBtn(el)?.classList.contains('btn-primary')], [null, true]);
});

test('s16: a ready card whose latest check holds an added note reads "Fix run 3 added", counts it, and Create PR is on', () => {
  const { el } = srCard(NOTED([FIXED(1, 3), ANSWERED(2, 'later')]));
  assert.equal(noteRows(el)[0].querySelector('.ask-shipcard-by')?.textContent, 'Fix run 3 added');
  assert.equal(noteChange(el, 1), null);
  assert.ok(noteChange(el, 2), 'another note keeps its Change');
  assert.equal(countLine(el).textContent, '1 fix run added');
  assert.deepEqual([stateLine(el), createBtn(el).getAttribute('aria-disabled'), fixBtn(el)], ['Your turn: create 3 PRs', null, null]);
  assert.equal(firstOpen(el, 'answer'), null, 'an added note is not open');
});

test('s16: one note added and one to add: both counted, and only the pending one is added', () => {
  const { el } = srCard(NOTED([FIXED(1, 3), FIXED(2)]));
  assert.equal(countLine(el).textContent, '1 fix run to add · 1 fix run added');
  assert.equal(fixBtn(el)?.textContent, 'Add 1 fix run, then check again');
});

test('R-ux-6: with a mark open the fix label is off, Tab-reachable, says "Blocked: 1 to mark", has no Then and calls nothing', async () => {
  const calls = [];
  const { el, doc } = srCard(NOTED([FIXED(1)], { confirmed: [SR_ROW('waiting')], waiting: ['R-comp-4'], blocked: true, reason: 'Waiting for Compliance to confirm R-comp-4' }),
    { onAddFixRuns: async () => { calls.push(1); return { ok: true }; } });
  assert.equal(countLine(el).textContent, '1 to mark · 1 fix run to add');
  const b = fixBtn(el);
  assert.ok(b, 'the ship-fix-runs button');
  assert.equal(b.textContent, 'Add 1 fix run, then check again');
  assert.deepEqual(reasonAttrs(b), ['true', false, 'Blocked: 1 to mark', 'Blocked: 1 to mark']);
  assert.equal(b.tabIndex, 0);
  assert.equal(b.classList.contains('btn-primary'), false);
  assert.equal(el.querySelector('.stopa-then'), null);
  b.focus();
  assert.equal(doc.activeElement, b);
  b.click(); await tick(); await tick();
  assert.deepEqual(calls, []);
});

test('s16: an unanswered note beside a Fix now note keeps the fix label off with the note as its reason', () => {
  const { el } = srCard(NOTED([FIXED(1), NOTE(2)]));
  assert.equal(countLine(el).textContent, '1 note to answer · 1 fix run to add');
  assert.deepEqual(reasonAttrs(fixBtn(el)), ['true', false, 'Blocked: 1 note to answer', 'Blocked: 1 note to answer']);
});

test('s16: a refused add shows in the error line, keeps the row and the button, and the focus stays on it', async () => {
  const error = 'the Verifier checked again: read its notes, then answer';
  const { el, doc } = srCard(NOTED([FIXED(1)]), { onAddFixRuns: async () => ({ ok: false, error }) });
  blurOnDisable(doc);
  assert.ok(fixBtn(el), 'the ship-fix-runs button');
  fixBtn(el).focus(); fixBtn(el).click(); await tick(); await tick();
  assert.equal(el.querySelector('.ask-card-err').textContent, error);
  assert.deepEqual(reasonAttrs(fixBtn(el)), [null, false, null, null]);
  assert.equal(doc.activeElement, fixBtn(el));
  assert.equal(noteRows(el)[0].querySelector('.ask-shipcard-by').textContent, 'Fix run to add');
});

/** Replaces fetch with `replies` in turn while `fn` runs; → the requests sent. */
async function withFetch(replies, fn) {
  const sent = [];
  const real = globalThis.fetch;
  globalThis.fetch = (url, init) => { sent.push([url, init.method, init.headers['content-type'], JSON.parse(init.body)]); return replies.shift()(); };
  try { await fn(); } finally { globalThis.fetch = real; }
  return sent;
}
const AT = '2026-11-27T10:00:00.000Z';

test('D12: postNoteFixRuns posts the check and the notes to /note-fix-runs, returns the reply, and throws the refusal\'s text', async () => {
  assert.equal(typeof ShipCard.postNoteFixRuns, 'function', 'ship-card.mjs exports postNoteFixRuns');
  const reply = { smallRuns: { blocked: false }, added: [{ note: 'note-1', index: 3 }] };
  const sent = await withFetch([
    async () => ({ ok: true, status: 200, json: async () => reply }),
    async () => ({ ok: false, status: 409, json: async () => ({ code: 'NOT_FIX', error: 'note 1 is not set to Fix now' }) }),
  ], async () => {
    assert.deepEqual(await ShipCard.postNoteFixRuns('feat 1', AT, ['note-1', 'note-2']), reply);
    await assert.rejects(async () => ShipCard.postNoteFixRuns('feat 1', AT, ['note-1']), /note 1 is not set to Fix now/);
  });
  assert.deepEqual(sent[0], ['/api/shape/features/feat%201/note-fix-runs', 'POST', 'application/json', { checkAt: AT, notes: ['note-1', 'note-2'] }]);
});

test('D12: addFixRunsOf posts the pending Fix now notes of the check on the feature, and never throws', async () => {
  assert.equal(typeof ShipCard.addFixRunsOf, 'function', 'ship-card.mjs exports addFixRunsOf');
  const feature = { id: 'f9', ship: { smallRuns: NOTED([FIXED(1, 3), FIXED(2), ANSWERED(3, 'later'), FIXED(4)]) } };
  const after_ = NOTED([FIXED(1, 3), FIXED(2, 4)]);
  const sent = await withFetch([
    async () => ({ ok: true, status: 200, json: async () => ({ smallRuns: after_, added: [] }) }),
    async () => ({ ok: false, status: 409, json: async () => ({ code: 'STALE', error: 'the Verifier checked again: read its notes, then answer' }) }),
    async () => ({ ok: false, status: 500, json: async () => { throw new Error('not json'); } }),
    async () => { throw new Error('offline'); },
  ], async () => {
    const good = await ShipCard.addFixRunsOf(feature);
    assert.equal(good.ok, true);
    assert.deepEqual(good.smallRuns, after_);
    assert.deepEqual(await ShipCard.addFixRunsOf(feature), { ok: false, error: 'the Verifier checked again: read its notes, then answer' });
    assert.deepEqual(await ShipCard.addFixRunsOf(feature), { ok: false, error: 'HTTP 500' });
    const offline = await ShipCard.addFixRunsOf(feature);
    assert.equal(offline.ok, false);
    assert.match(offline.error, /offline/);
  });
  assert.deepEqual(sent[0], ['/api/shape/features/f9/note-fix-runs', 'POST', 'application/json', { checkAt: AT, notes: ['note-2', 'note-4'] }]);
});

// ── Slice 17 (R-po-6, R-sec-2): follow-ups on the ready card's count line, and Verifier notes on the shipped card ─────
const EARLIER = 'Translate the emails';
/** The shipped card's "Verifier notes" section head, or undefined. */
const notesHead = (el) => [...el.querySelectorAll('.ask-shipcard-sect-head')].find((n) => n.textContent.trim().startsWith('Verifier notes'));
/** The shipped card's note rows: every check row that is no PR row and no Not met / Dropped row. */
const shippedRows = (el) => [...el.querySelectorAll('.plan-check-row')].filter((r) => !r.closest('.ask-shipcard-prs, .ask-shipcard-unmet'));
/** [text, outcome, the mark's name] of each. */
const shippedNotes = (el) => shippedRows(el).map((r) => [r.querySelector('.plan-check-label').textContent,
  r.querySelector('.plan-check-detail')?.textContent ?? null, r.querySelector('.plan-check-mark').getAttribute('aria-label')]);
const comesBefore = (a, b) => !!(a.compareDocumentPosition(b) & a.ownerDocument.defaultView.Node.DOCUMENT_POSITION_FOLLOWING);
/** A shipped marked feature: `items` = the latest check's notes, `followUps` = the feature's follow-ups. */
const SHIPPED = (items, followUps, over = {}) => ({ ...DONE_SR, ...(items ? { findings: { items, checkAt: '2026-11-27T10:00:00.000Z', open: 0 } } : {}),
  ...(followUps ? { followUps } : {}), ...over });
const LATEST = () => [NOTE(1, ACKED), ANSWERED(2, 'later'), { id: 'note-3', text: 'the flaky test', ack: null, answer: 'fix', run: 13 }];

test('s17 D13: a ready card with two follow-ups and nothing open reads "2 follow-ups" in its count line', () => {
  const two = srCard(NOTED([ANSWERED(1, 'later'), ANSWERED(2, 'later')], { followUps: [...NOTE_TEXTS] }));
  assert.equal(countLine(two.el).textContent, '2 follow-ups');
  const one = srCard(NOTED([ANSWERED(1, 'later')], { followUps: [NOTE_TEXTS[0]] }));
  assert.equal(countLine(one.el).textContent, '1 follow-up');
  const open = srCard(NOTED([NOTE(2)], { followUps: [EARLIER] }));
  assert.equal(countLine(open.el).textContent, '1 note to answer · 1 follow-up');
  assert.equal(countLine(srCard(NOTED([ANSWERED(1, 'accept')])).el).textContent, 'Everything is marked and answered');
});

test('s17 R-qa-13: the shipped card lists the latest notes with their outcomes, then the earlier follow-ups', () => {
  const { el } = srCard(SHIPPED(LATEST(), [NOTE_TEXTS[1], EARLIER]), { phase: 'applied' });
  assert.ok(notesHead(el), 'a "Verifier notes" section');
  assert.deepEqual(shippedNotes(el), [
    [NOTE_TEXTS[0], 'Accepted', 'accepted'],
    [NOTE_TEXTS[1], 'Follow-up', 'follow-up'],
    ['the flaky test', 'Fix run 13 added', 'fix run 13 added'],
    [EARLIER, 'Follow-up', 'follow-up'],
  ]);
  assert.equal(notesHead(el).querySelector('.ask-shipcard-sect-count')?.textContent, '4', 'the head counts the rows');
  for (const row of shippedRows(el)) {
    assert.ok(row.closest('.plan-checks.srows.ask-shipcard-grid'), 'on the row grid');
  }
});

test('s17 D15: the notes section sits after the Effort row and before the PR rows, and holds no control', () => {
  const { el } = srCard(SHIPPED(LATEST(), [EARLIER]), { phase: 'applied' });
  const head = notesHead(el);
  assert.ok(head, 'a "Verifier notes" section');
  const care = el.querySelector('[data-fact="care"]');
  const prs = el.querySelector('.ask-shipcard-prs');
  assert.ok(comesBefore(care, head), 'after the Effort row');
  const rows = shippedRows(el);
  assert.ok(rows.length > 0 && rows.every((r) => comesBefore(head, r) && comesBefore(r, prs)), 'before the PR rows');
  assert.deepEqual([...el.querySelectorAll('button')].map((b) => b.dataset.act), ['ship-view-prs'], 'read-only: no answer, no Change');
});

test('s17: the latest check\'s open note reads no outcome and is named "open"', () => {
  const { el } = srCard(SHIPPED([NOTE(1)], null), { phase: 'applied' });
  assert.deepEqual(shippedNotes(el), [[NOTE_TEXTS[0], null, 'open']]);
});

test('s17 D15: with only earlier follow-ups the section lists them', () => {
  const { el } = srCard(SHIPPED(null, [EARLIER]), { phase: 'applied' });
  assert.deepEqual(shippedNotes(el), [[EARLIER, 'Follow-up', 'follow-up']]);
});

test('s17 D16: a note listed in the pull request reads its latest outcome and "Follow-up", once', () => {
  const { el } = srCard(SHIPPED([NOTE(1, ACKED), FIXED(2, 5)], [...NOTE_TEXTS]), { phase: 'applied' });
  assert.deepEqual(shippedNotes(el).map(([text, outcome]) => [text, outcome]),
    [[NOTE_TEXTS[0], 'Accepted · Follow-up'], [NOTE_TEXTS[1], 'Fix run 5 added · Follow-up']]);
});

test('s17 D15: no notes and no follow-ups: no section; and none with the flag off', () => {
  const none = srCard(SHIPPED(null, null), { phase: 'applied' });
  assert.equal(notesHead(none.el), undefined);
  assert.deepEqual(shippedRows(none.el), []);
  const off = srCard(SHIPPED(LATEST(), [EARLIER]), { phase: 'applied', flags: '' });
  assert.equal(notesHead(off.el), undefined);
  assert.deepEqual(shippedRows(off.el), []);
  assert.doesNotMatch(off.el.textContent, /Verifier notes|Translate the emails/);
});

test('s17 R-sec-2: a note containing <img onerror=…> shows as literal text on the ready and the shipped card', () => {
  const text = '<img src=x onerror=alert(1)>';
  const earlier = '<img onerror=alert(2)>';
  const items = [{ id: 'note-1', text, ack: null, answer: 'later' }];
  const ready = srCard(NOTED(items, { followUps: [text] }));
  assert.equal(noteRows(ready.el)[0]?.querySelector('.plan-check-label').textContent, text);
  assert.equal(countLine(ready.el).textContent, '1 follow-up');
  assert.equal(ready.el.querySelector('img'), null);
  const { el } = srCard(SHIPPED(items, [text, earlier]), { phase: 'applied' });
  assert.deepEqual(shippedNotes(el).map(([t, outcome]) => [t, outcome]), [[text, 'Follow-up'], [earlier, 'Follow-up']]);
  assert.equal(el.querySelector('img'), null);
});

test('s17 D15: a cut note on the shipped card has Show, which opens to Hide with focus kept on it', async () => {
  const layout = noteLayout(500);
  try {
    const { el, doc } = srCard(SHIPPED([NOTE(1, ACKED)], [EARLIER]), { phase: 'applied', prepare: layout.prepare });
    await layout.settle();
    const showOf = (i) => [...shippedRows(el)[i].querySelectorAll('button')].find((b) => ['Show', 'Hide'].includes(moreWord(b)));
    assert.equal(shippedRows(el).length, 2);
    for (const i of [0, 1]) {
      assert.ok(showOf(i), `row ${i + 1} offers Show`);
      assert.equal(showOf(i).getAttribute('aria-expanded'), 'false');
    }
    showOf(0).focus(); showOf(0).click(); await layout.settle();
    assert.deepEqual([moreWord(showOf(0)), showOf(0).getAttribute('aria-expanded')], ['Hide', 'true']);
    assert.equal(doc.activeElement, showOf(0));
    assert.equal(moreWord(showOf(1)), 'Show', 'each note on its own');
  } finally { layout.restore(); }
});
