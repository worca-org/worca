// The Files card and the Documents card on their own (ui/public/requirements/files-card.mjs), over a stand-in page: what an upload, an
// edit, a question and a replace send, what a repaint keeps, and what starts afresh for another feature.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage } from './helpers/fake-host.mjs';
import { createMenus } from '../ui/public/requirements/parts.mjs';
import { createFilesCard, uploadBatches } from '../ui/public/requirements/files-card.mjs';

const page = usePage({ beforeEach, afterEach });
const FILES = '/api/requirements/7/attachments';
const DOCS = '/api/requirements/brief/project/shop-1/documents';
const MB = 1024 * 1024;
const att = (id, over = {}) => ({ id, name: `${id}.pdf`, kind: 'binary', mime: 'application/pdf', bytes: 2 * MB, status: 'done', error: null, summary: `What ${id} says.`, summaryEdited: false,
  asks: [], history: [], sendWithRun: false, costUsd: 0.12, estimateUsd: 0.12, mentions: [], href: `${FILES}/${id}`, ...over });
const feature = (attachments = [att('a')], over = {}) => ({ seq: 7, id: 'FEAT-7', status: 'your_turn', state: 'your_turn', busy: false, resetPeriod: 'monthly',
  interview: { label: 'Opus 5.5' }, attachments, briefDocuments: [], ...over });

const held = () => { let give; const p = new Promise((r) => { give = r; }); return { route: () => p, give }; };

/** The card over a stand-in page that paints it alone (`state.docs`: the brief page's card). */
function rig(attachments, over = {}) {
  page.body('<main id="host"></main>');
  const host = page.$('#host');
  const state = { f: feature(attachments, over), docs: null, focus: null, briefFocus: null, menu: null, starting: false, said: [], reads: 0, dialog: null, closed: 0 };
  const { menu } = createMenus({ host, openKey: () => state.menu, setOpenKey: (k) => { state.menu = k; } });
  const draw = () => host.replaceChildren((state.docs ? part.docsCard(state.docs, 'shop') : part.filesCard(state.f)) ?? '');
  const part = createFilesCard({
    host, menu, redraw: draw, redrawBrief: draw, repaint: async () => { state.reads += 1; draw(); },
    act: async (run) => { try { await run(); } catch (err) { state.said.push(`Failed: ${err.message}`); } },
    say: (text) => state.said.push(text), errText: (err) => `Said: ${err.message}`,
    setFocusNext: (k) => { state.focus = k; }, setBriefFocus: (k) => { state.briefFocus = k; }, starting: () => state.starting,
    openModal: (card, o) => { state.dialog = { card, ...o }; page.document.body.append(card); },
    closeDialog: () => { state.closed += 1; state.dialog?.card.remove(); state.dialog = null; },
    briefShown: () => ({ scopeType: 'project', scopeKey: 'shop-1' }),
  });
  draw();
  const ui = (key) => page.document.querySelector(`[data-ui="${key}"]`);
  const type = (key, text) => { ui(key).value = text; ui(key).dispatchEvent(new page.window.Event('input')); };
  const pick = (input, ...files) => { Object.defineProperty(input, 'files', { value: files, configurable: true }); input.dispatchEvent(new page.window.Event('change')); };
  return { part, host, state, draw, ui, type, pick, $: (sel) => page.document.querySelector(sel),
    addInput: () => host.querySelector('.req-files-head input[type=file]'), rowInput: (id) => host.querySelector(`[data-file="${id}"] input[type=file]`) };
}
const file = (name, text = 'x') => new page.window.File([text], name, { type: 'text/plain' });
/** A stand-in file of `size` bytes that reads as one letter. */
const big = (name, size) => ({ name, size, type: 'text/plain', arrayBuffer: async () => new Uint8Array([120]).buffer });

test('uploads go in requests of at most 100 MB', () => {
  const sizes = (...n) => uploadBatches(n.map((mb) => ({ size: mb * MB }))).map((b) => b.map((f) => f.size / MB));
  assert.deepEqual(sizes(), []);
  assert.deepEqual(sizes(60, 40, 1), [[60, 40], [1]]);
  assert.deepEqual(sizes(20, 90), [[20], [90]]);
  assert.deepEqual(sizes(120, 1), [[120], [1]], 'one file over the size goes alone');
});

test('Add files sends the accepted picks, names the refused ones, and hands the focus back', async () => {
  const { state, draw, ui, pick, addInput, $ } = rig();
  page.answers[`POST ${FILES}`] = () => { state.focus = null; return {}; };   // a paint meanwhile took it
  pick(addInput(), file('notes.md'), big('film.txt', 26 * MB));
  await page.settle();
  assert.deepEqual(page.sent('POST'), [[FILES, { attachments: [{ name: 'notes.md', dataBase64: 'eA==' }] }]]);
  assert.match($('.req-file-refused').textContent, /film\.txt/);
  assert.deepEqual([state.focus, state.reads, ui('files-add').disabled], ['files-add', 1, false]);
  page.calls.length = 0;
  state.focus = null;
  pick(addInput(), big('film.txt', 26 * MB));
  await page.settle();
  assert.deepEqual([page.calls, state.reads, state.focus], [[], 1, 'files-add'], 'nothing is sent when every pick is refused');
  const said = $('.req-file-refused').firstChild;
  draw();
  assert.equal($('.req-file-refused').firstChild, said, 'said once, not on every paint');
});

test('a later request that is refused still shows the files the first one sent', async () => {
  const { state, pick, addInput } = rig([]);
  let n = 0;
  page.answers[`POST ${FILES}`] = () => { n += 1; if (n === 1) { state.f = feature([att('one')]); return {}; } return { status: 409, body: { error: 'later' } }; };
  pick(addInput(), ...[1, 2, 3, 4, 5].map((i) => big(`f${i}.txt`, 24 * MB)));
  await page.settle(12);
  assert.deepEqual(page.sent('POST').map(([, b]) => b.attachments.length), [4, 1]);
  assert.notEqual(page.$('[data-file="one"]'), null);
  assert.equal(state.said.length, 1);
});

test('while a start is under way the card waits', () => {
  const { state, draw, ui } = rig();
  assert.equal(ui('files-add').disabled, false);
  state.starting = true;
  draw();
  assert.deepEqual([ui('files-add').disabled, ui('file-edit-a').disabled, ui('file-send-a').disabled], [true, true, true]);
});

test('the editor keeps its text across a paint; Save sends it, and a file read again drops it with a word', async () => {
  const { state, draw, ui, type, $ } = rig();
  page.click(ui('file-edit-a'));
  type('file-edit-text-a', 'Mine');
  draw();
  assert.equal(ui('file-edit-text-a').value, 'Mine');
  page.answers[`PATCH ${FILES}/a`] = {};
  page.click(ui('file-save-a'));
  await page.settle();
  assert.deepEqual([page.sent('PATCH'), state.focus, ui('file-edit-text-a')], [[[`${FILES}/a`, { summary: 'Mine' }]], 'file-edit-a', null]);
  page.click(ui('file-edit-a'));
  state.f = feature([att('a', { status: 'reading' })]);
  draw();
  assert.deepEqual([ui('file-edit-text-a'), $('.req-file-refused').textContent], [null, 'Worca is reading this file.']);
  state.f = feature();
  draw();
  assert.equal($('.req-file-refused').hidden, true, 'said until the file is read');
});

test('a question about a file is sent once, also from a panel drawn meanwhile; its answer is said once', async () => {
  const { state, draw, ui, type, $ } = rig();
  page.click(ui('file-more-a'));
  page.click(ui('fmi-ask-a'));
  type('file-ask-text-a', 'Which ones?');
  const hold = held();
  page.answers[`POST ${FILES}/a/ask`] = hold.route;
  page.click(ui('file-ask-go-a'));
  draw();
  assert.deepEqual([ui('file-ask-text-a').value, ui('file-ask-go-a').disabled], ['Which ones?', true]);
  ui('file-ask-text-a').dispatchEvent(new page.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  hold.give({ status: 409, body: { error: 'one at a time' } });
  await page.settle();
  assert.deepEqual(page.sent('POST'), [[`${FILES}/a/ask`, { question: 'Which ones?' }]]);
  assert.match($('.req-file-askmsg').textContent, /^Said: /);
  assert.equal(ui('file-ask-go-a').disabled, false);
  page.answers[`POST ${FILES}/a/ask`] = {};
  page.click(ui('file-ask-go-a'));
  await page.settle();
  assert.equal(ui('file-ask-text-a'), null);
  state.f = feature([att('a', { asks: [{ question: 'Which ones?', answer: 'All of them.' }] })]);
  draw();
  assert.equal($('.req-files-live').textContent, 'Added to what Worca took from it · Q: Which ones?');
  $('.req-files-live').textContent = '';
  draw();
  assert.equal($('.req-files-live').textContent, '');
});

test('Replace sends the new file once, and its dialog cannot be left while it is on its way', async () => {
  const { state, ui, pick, rowInput, $ } = rig([att('a', { summaryEdited: true })]);
  pick(rowInput('a'), file('newer.txt'));
  assert.equal(state.dialog.kind, 'form');
  ui('replace-keep').checked = true;
  ui('replace-keep').dispatchEvent(new page.window.Event('change'));
  const hold = held();
  page.answers[`POST ${FILES}/a/replace`] = hold.route;
  const go = ui('replace-go');
  const again = () => go.dispatchEvent(new page.window.Event('click'));   // reaches a disabled button too
  page.click(go);
  again();
  await page.settle();
  assert.equal(state.dialog.canClose(), false);
  const { closed } = state;
  page.click([...state.dialog.card.querySelectorAll('button')].find((b) => b.textContent === 'Cancel'));
  assert.equal(state.closed, closed, 'Cancel waits too');
  hold.give({ status: 502, body: { error: 'no answer' } });
  await page.settle();
  assert.match($('.req-dlg-msg').textContent, /^Said: /);
  assert.deepEqual([state.dialog.canClose(), go.disabled], [true, false]);
  page.answers[`POST ${FILES}/a/replace`] = {};
  again();
  await page.settle();
  const sent = page.sent('POST');
  assert.deepEqual([sent.length, sent[1]], [2, [`${FILES}/a/replace`, { attachments: [{ name: 'newer.txt', dataBase64: 'eA==' }], keepSummary: true }]]);
  assert.deepEqual([state.dialog, state.reads], [null, 1]);
});

test('Read again and Remove ask first; Remove hands the focus to the file beside it', async () => {
  const { state, ui } = rig([att('a', { summaryEdited: true }), att('b')]);
  const asked = [];
  page.window.confirm = (text) => { asked.push(text); return asked.length > 2; };
  for (const key of ['fmi-again-a', 'fmi-remove-a']) { page.click(ui('file-more-a')); page.click(ui(key)); await page.settle(); }
  assert.deepEqual([asked.length, page.calls], [2, []]);
  page.answers[`DELETE ${FILES}/a`] = () => { state.f = feature([att('b')]); return {}; };
  page.click(ui('file-more-a'));
  page.click(ui('fmi-remove-a'));
  await page.settle();
  assert.deepEqual([page.sent('DELETE').length, state.focus, ui('file-name-a')], [1, 'file-name-b', null]);
});

test('a read is said once when it ends; another feature starts with nothing kept', () => {
  const { part, state, draw, ui, $ } = rig([att('a', { status: 'reading' })]);
  const badge = $('.badge.blue');
  draw();
  assert.equal($('.badge.blue'), badge, 'the badge is one node while the file is read');
  state.f = feature();
  draw();
  assert.equal($('.req-files-live').textContent, 'Worca read a.pdf.');
  page.click(ui('file-edit-a'));
  assert.notEqual(ui('file-edit-text-a'), null);
  part.clearFiles();
  draw();
  assert.deepEqual([ui('file-edit-text-a'), $('.req-files-live').textContent], [null, '']);
});

test('a brief\'s documents use the brief\'s route and its own focus', async () => {
  const { state, draw, ui, pick, addInput } = rig();
  state.docs = { documents: [att('d', { sendWithEveryRun: true, href: `${DOCS}/d` })], resetPeriod: 'monthly', interview: { label: 'Opus 5.5' } };
  draw();
  page.answers[`POST ${DOCS}`] = {};
  page.answers[`PATCH ${DOCS}/d`] = {};
  pick(addInput(), file('glossary.md'));
  await page.settle();
  assert.deepEqual([page.sent('POST')[0][0], state.briefFocus, state.focus], [DOCS, 'docs-add', null]);
  ui('file-send-d').checked = false;
  ui('file-send-d').dispatchEvent(new page.window.Event('change'));
  await page.settle();
  assert.deepEqual(page.sent('PATCH'), [[`${DOCS}/d`, { sendWithEveryRun: false }]]);
});

test('a source links to its file, also under its earlier name, or to the feature\'s own ticket; else it is plain', () => {
  const { part } = rig();
  const f = feature([att('a', { history: [{ reason: 'replaced', name: 'old.pdf' }] })], { export: { link: { key: 'SHOP-1', url: 'https://acme.test/browse/SHOP-1', tracker: 'Jira' } } });
  const tag = (source, of = f) => { const el = part.srcTag(of, source); return el && [el.tagName, el.getAttribute('href')]; };
  assert.equal(tag(null), null);
  assert.deepEqual(tag('A.PDF'), ['A', `${FILES}/a`]);
  assert.deepEqual(tag('old.pdf'), ['A', `${FILES}/a`]);
  assert.deepEqual(tag('gone.pdf'), ['SPAN', null]);
  assert.deepEqual(tag('shop-1'), ['A', 'https://acme.test/browse/SHOP-1']);
  assert.deepEqual(tag('SHOP-1', { ...f, export: { link: { key: 'SHOP-1', url: 'javascript:alert(1)' } } }), ['SPAN', null]);
});

test('Try again on a file that could not be read posts once per press', async () => {
  const { state, ui } = rig([att('a', { status: 'failed', error: { code: 'TIMEOUT' }, summary: '' })]);
  const hold = held();
  page.answers[`POST ${FILES}/a/read-again`] = hold.route;
  const again = ui('file-retry-a');
  page.click(again);
  page.click(again);
  hold.give({});
  await page.settle();
  assert.deepEqual([page.sent('POST').length, state.focus], [1, 'file-name-a']);
  page.click(ui('file-retry-a'));
  assert.equal(page.sent('POST').length, 2);
  await page.settle();
});
