// test/extension-sidebar-markup.test.mjs — the sidebar's rows/chip/composer have the Ask panel's exact skeleton.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makePanel } from './helpers/ask-panel-harness.mjs';
import { buildRow, buildComposer, buildNewChatButton, buildFileChip, buildDropOverlay } from '../extension/src/sidebar/sidebar-view.mjs';
import { buildQuoteChip, coerceEffort } from '../ui/public/ask/composer-parts.mjs';
import { formatQuotedMessage } from '../ui/public/pinpoint-model.mjs';

const TID = 'askt_00000001';
const QUOTED = formatQuotedMessage({ text: 'token bucket', src: 'docs.example.com' }, 'Why?');
const ROWS = [
  { id: 'askm_u0000001', threadId: TID, seq: 1, role: 'user', text: QUOTED, blocks: [{ kind: 'attachment', id: 'att_1', name: 'page-context.md', bytes: 120, attKind: 'text', mime: 'text/markdown' }], status: null, reason: null, model: null, effort: null, usage: null, costUsd: null, durationMs: null, createdAt: 't' },
  { id: 'askm_00000002', threadId: TID, seq: 2, role: 'assistant', text: 'A plain answer.', blocks: [], status: 'done', reason: null, createdAt: 't' },
  { id: 'askm_00000003', threadId: TID, seq: 3, role: 'assistant', text: '', blocks: [], status: 'error', errorMessage: 'The turn failed.', reason: null, createdAt: 't' },
];
const SNAP = { thread: { id: TID, title: 'T', createdAt: 't', updatedAt: 't', model: null, effort: null, sessionId: null, context: null, totals: {} }, messages: ROWS, attachments: [], runLinks: [], inFlight: null, worktrees: [] };
const handler = (url, opts) => {
  const method = ((opts && opts.method) || 'GET').toUpperCase();
  if (url === `/api/ask/threads/${TID}` && method === 'GET') return { ok: true, status: 200, json: async () => SNAP };
  return { ok: true, status: 200, json: async () => ({ threads: [] }) };
};
async function loaded() {
  const ctx = makePanel({ fetchHandler: handler });
  ctx.storage.setItem('worca-cc.ask.thread', TID);
  ctx.panel.open();
  await ctx.tick(); await ctx.tick(); await ctx.tick(); ctx.flush();
  return ctx;
}
const skeleton = (el) => ({ t: el.tagName, c: [...el.classList].sort().join(' '), k: [...el.children].map(skeleton) });
/** The path data an element draws, in order: two controls with the same list show the same glyph. */
const glyph = (el) => [...el.querySelectorAll('path')].map((p) => p.getAttribute('d'));
const plainRenderer = { render: () => ({ kind: 'plain' }) };   // the harness disables markdown → ask-answer-plain
const opts = (row) => ({ text: (r) => r.text || '', live: () => false, renderer: plainRenderer, openInWorca: () => {}, row });

test('user row (quote card + bubble + attachment pills) has the Ask panel skeleton', async () => {
  const h = await loaded();
  const ref = h.doc.querySelector('.ask-msg-user');
  assert.ok(ref, 'the Ask panel rendered the user row');
  const mine = buildRow(h.doc, ROWS[0], opts(ROWS[0])).el;
  assert.deepEqual(skeleton(mine), skeleton(ref));
  assert.equal(mine.querySelector('.ask-user-bubble').textContent, ref.querySelector('.ask-user-bubble').textContent);
});

test('assistant answer and error line have the Ask panel skeleton and classes', async () => {
  const h = await loaded();
  const refs = [...h.doc.querySelectorAll('.ask-msg-assistant')];
  const refAnswer = refs[0].querySelector('.ask-answer');
  const mineAnswer = buildRow(h.doc, ROWS[1], opts(ROWS[1])).answer;
  assert.deepEqual(skeleton(mineAnswer), skeleton(refAnswer));
  assert.equal(mineAnswer.textContent, refAnswer.textContent);
  const refErr = refs[1].querySelector('.ask-error-line');
  const mineErr = buildRow(h.doc, ROWS[2], opts(ROWS[2])).el.querySelector('.ask-error-line');
  assert.deepEqual(skeleton(mineErr), skeleton(refErr));
  assert.equal(mineErr.textContent, refErr.textContent);
});

test('the quote chip: where the text is from, the text, and an × that takes it off; the Ask panel shows it in the composer', async () => {
  const h = await loaded();
  h.panel.setQuote({ text: 'token bucket', src: 'docs.example.com' });
  h.flush();
  const ref = h.doc.querySelector('.ask-chip-quote');
  assert.ok(ref);
  let removed = 0;
  const chip = buildQuoteChip(h.doc, { text: 'token bucket', src: 'docs.example.com' }, () => { removed += 1; });
  assert.deepEqual(skeleton(chip), skeleton(ref));
  assert.equal(chip.querySelector('.ask-chip-quote-k').textContent, 'From docs.example.com');
  assert.equal(chip.querySelector('.ask-chip-quote-t').textContent, 'token bucket');
  chip.querySelector('.ask-chip-x').click();
  assert.equal(removed, 1);
  const code = buildQuoteChip(h.doc, { text: 'x = 1', code: true }, () => {});
  assert.equal(code.querySelector('.ask-chip-quote-k').textContent, 'Quoting', 'no source to name');
  assert.ok(code.querySelector('.ask-chip-quote-t').classList.contains('mono'));
  ref.querySelector('.ask-chip-x').focus();
  ref.querySelector('.ask-chip-x').click();
  h.flush();
  assert.equal(h.doc.querySelector('.ask-chip-quote'), null);
  assert.equal(h.doc.activeElement, h.doc.querySelector('.ask-composer .ask-input'), 'the panel puts the focus back in the composer');
});

test('the effort that goes with a newly picked model: the one picked, else high, else the model\'s first', () => {
  for (const [entry, effort, want] of [
    [{ efforts: ['medium', 'high'] }, 'medium', 'medium'],
    [{ efforts: ['medium', 'high'] }, 'max', 'high'],
    [{ efforts: ['low', 'medium'] }, 'max', 'low'],
    [{ efforts: ['medium', 'high'] }, undefined, 'high'],
    [{}, 'max', 'max'],     // names no efforts: nothing to check the pick against
    [null, 'max', 'max'],   // a model the catalog does not list
  ]) assert.equal(coerceEffort(entry, effort), want, JSON.stringify([entry, effort]));
});

test('the head\'s New chat button draws the Chat head\'s plus (ask-panel.mjs newChatPlus), icon only in the sidebar; named New chat', async () => {
  const h = await loaded();
  const ref = h.doc.querySelector('.chat-head [data-ask-new-btn]');
  assert.ok(ref, 'the Ask panel rendered its New chat button');
  const mine = buildNewChatButton(h.doc, 'chat-head-btn', () => {});
  // The panel's title adds its ⌥⌘N hint; the sidebar has no such key, so its name is just "New chat".
  assert.equal(mine.title, 'New chat');
  assert.equal(mine.getAttribute('aria-label'), 'New chat');
  assert.match(ref.title, /^New chat /);
  // The Chat page's button carries its words (a small primary button, as New run); the narrow sidebar keeps the icon form.
  // Both draw the same plus.
  assert.equal(ref.textContent.trim(), 'New chat');
  assert.equal(mine.textContent, '');
  assert.equal(mine.type, ref.type);
  assert.equal(glyph(ref).length, 1);
  assert.deepEqual(glyph(mine), glyph(ref));
});

test('the composer box keeps the Ask order: lead, chips, input, message, row', async () => {
  const h = await loaded();
  const refBox = h.doc.querySelector('.ask-composer-box');
  const mine = buildComposer(h.doc, { placeholder: 'x', onInput() {}, onSend() {}, onStop() {} });
  const top = (box) => [...box.children].map((c) => [...c.classList].sort().join(' '));
  // Ask worca beside the page: the page chips are the web app's (the page on screen); the extension's page is its own context.
  // The attached-feature cards belong to the web app's Requirements flag, which the sidebar does not have.
  assert.deepEqual(top(mine.el.querySelector('.ask-composer-box')), top(refBox).filter((c) => c !== 'ask-page-chips' && c !== 'ask-attach-cards ask-chips'));
  for (const cls of ['ask-send', 'ask-stop']) assert.ok(refBox.querySelector(`.${cls}`) && mine.el.querySelector(`.${cls}`), cls);
});

test('attach, the model\'s chevron and send draw the Ask composer\'s glyphs, path for path', async () => {
  const h = await loaded();
  const mine = buildComposer(h.doc, { placeholder: 'x', onInput() {}, onSend() {}, onStop() {} }).el;
  for (const sel of ['[data-ask-attach-btn]', '[data-ask-model-btn]', '.ask-send']) {
    const ref = glyph(h.doc.querySelector(`.ask-composer-row ${sel}`));
    assert.ok(ref.length, `${sel} has a glyph`);
    assert.deepEqual(glyph(mine.querySelector(sel)), ref, sel);
  }
  assert.deepEqual(glyph(mine.querySelector('[data-ask-scope-btn]')), glyph(mine.querySelector('[data-ask-model-btn]')), 'one chevron');
});

test('the composer row keeps Ask\'s order and controls, minus voice, Sets and the feature attach button, plus the capture button', async () => {
  const h = await loaded();
  const key = (c) => (c.tagName === 'INPUT' ? `input[${c.type}]` : [...c.classList].filter((k) => k !== 'is-bare').sort().join(' '));
  const ref = [...h.doc.querySelector('.ask-composer-row').children].filter((c) => !c.matches('.ask-sets-btn, .ask-voice, .ask-composer-ext, .ask-pull-btn')).map(key);   // a view's extension slot (Design's pills) is Ask's only
  // Ask leads with the scope pill, then "+"; the sidebar keeps "+" first (capture sits after it), so line Ask's pair up the sidebar's way.
  const iScope = ref.findIndex((k) => k.startsWith('ask-scope-btn')), iAttach = ref.indexOf('btn btn-icon btn-quiet');
  if (iScope >= 0 && iAttach === iScope + 1) [ref[iScope], ref[iAttach]] = [ref[iAttach], ref[iScope]];
  const mine = buildComposer(h.doc, { placeholder: 'x', onInput() {}, onSend() {}, onStop() {} });
  const row = mine.el.querySelector('.ask-composer-row');
  assert.deepEqual([...row.children].filter((c) => !c.matches('[data-wx-capture-btn]')).map(key), ref);
  assert.equal(row.querySelector('[data-wx-capture-btn]').previousElementSibling, row.querySelector('[data-ask-attach-btn]'), 'capture sits right after +');
  assert.equal(mine.file.hasAttribute('accept'), false);
  assert.equal(h.doc.querySelector('.ask-composer-row input[type=file]').hasAttribute('accept'), false);
  // The ring, the model button and the stop glyph match Ask's markup.
  const attrs = (n) => [...n.attributes].map((a) => `${a.name}=${a.value}`).sort();
  for (const sel of ['.ask-ctx-ring svg', '.ask-ctx-ring-track', '.ask-ctx-ring-arc', '.ask-stop svg', '.ask-stop rect', '.ask-send svg', '.ask-model-btn svg']) {
    assert.deepEqual(attrs(row.querySelector(sel)), attrs(h.doc.querySelector(`.ask-composer-row ${sel}`)), sel);
  }
  // Projects, any way P4 (SEAMS S44): the app's scope pill is an icon button now (the compact bar); the sidebar keeps its worded pill.
  for (const sel of ['[data-ask-meter]', '[data-ask-ctx-btn]', '[data-ask-attach-btn]']) {
    const ask = skeleton(h.doc.querySelector(`.ask-composer-row ${sel}`));
    assert.deepEqual(skeleton(row.querySelector(sel)), ask, sel);
  }
  assert.deepEqual(skeleton(row.querySelector('[data-ask-model-btn]')).k.map((x) => x.c), ['ask-model-btn-engine', 'ask-model-btn-label', 'ask-model-btn-effort', ''], 'the sidebar keeps the engine word');
  assert.deepEqual(skeleton(row.querySelector('[data-ask-scope-btn]')).k.map((x) => x.t + '.' + x.c), ['SPAN.ask-scope-label', 'svg.'], 'the sidebar keeps its worded project pill');
});

test('the file chip and the drop overlay have Ask\'s skeleton', async () => {
  const h = await loaded();
  const chip = buildFileChip(h.doc, { name: 'shot.png', attKind: 'image', mime: 'image/png', dataBase64: 'iVBORw==' }, () => {});
  assert.deepEqual([...chip.children].map((c) => c.className), ['ask-chip-thumb', 'ask-chip-name', 'ask-chip-x']);
  assert.equal(chip.querySelector('.ask-chip-x').getAttribute('aria-label'), 'Remove shot.png');
  const refDrop = h.doc.querySelector('[data-ask-drop]');
  assert.ok(refDrop, 'the Ask panel rendered its drop overlay');
  assert.deepEqual(skeleton(buildDropOverlay(h.doc)), skeleton(refDrop));
  assert.equal(buildDropOverlay(h.doc).textContent, refDrop.textContent);
});

test('#943: an engine switch\'s row shows its "Switched from … to …" line, then the note', async () => {
  const h = await loaded();
  const row = { id: 'askm_s0000001', threadId: TID, seq: 4, role: 'system', text: 'Switched from Codex to Claude', blocks: [
    { kind: 'divider', text: 'Switched from Codex to Claude', engineSwitch: { from: 'codex', to: 'claude', model: 'claude-opus-5-5', effort: 'high', droppedTurns: 0 } },
    { kind: 'notice', text: 'Claude starts a fresh session with this chat\'s transcript as its context.' }], createdAt: 't' };
  const lines = [...buildRow(h.doc, row, opts(row)).el.querySelectorAll('.ask-notice')].map((n) => n.textContent);
  assert.deepEqual(lines, ['Switched from Codex to Claude', 'Claude starts a fresh session with this chat\'s transcript as its context.']);
});
