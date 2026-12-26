import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { buildRow, buildComposer } from '../extension/src/sidebar/sidebar-view.mjs';
import { appendDraftText, sizeInput } from '../ui/public/ask/composer-parts.mjs';
import { bootSidebar, stopSidebar, pairedRoutes } from './helpers/sidebar-harness.mjs';

afterEach(stopSidebar);
const { document } = new JSDOM('<!doctype html><body></body>').window;
const plain = { render: () => ({ kind: 'plain' }) };
const row = (o) => ({ id: 'm1', role: 'assistant', text: '', blocks: [], status: 'error', ...o });
const opts = { text: (r) => r.text || '', live: () => false, renderer: plain, openInWorca: () => {} };

test('appendDraftText appends on a new line and never replaces (Use this / Discuss / Go deeper)', () => {
  assert.equal(appendDraftText('', 'Use this instead: Narrow it'), 'Use this instead: Narrow it');
  assert.equal(appendDraftText('my question  \n', 'Use this instead: Narrow it'), 'my question\nUse this instead: Narrow it');
  assert.equal(appendDraftText('keep', '   '), 'keep');
});

test('sizeInput sizes to content, capped at 120px; the composer calls it on input', () => {
  const c = buildComposer(document, { placeholder: 'x', onInput() {}, onSend() {}, onStop() {} });
  Object.defineProperty(c.input, 'scrollHeight', { configurable: true, get: () => 64 });
  c.input.value = 'a\nb\nc';
  c.input.dispatchEvent(new document.defaultView.Event('input'));
  assert.equal(c.input.style.height, '64px');
  Object.defineProperty(c.input, 'scrollHeight', { configurable: true, get: () => 400 });
  sizeInput(c.input);
  assert.equal(c.input.style.height, '120px');
});

test('error line: suppressed by a classified notice; errorMessage otherwise; generic only without any notice', () => {
  const lines = (r) => [...buildRow(document, r, opts).el.querySelectorAll('.ask-error-line')].map((e) => e.textContent);
  assert.deepEqual(lines(row({ errorMessage: 'raw', blocks: [{ kind: 'notice', text: 'Rate limited', errorClass: 'rate-limit' }] })), []);
  assert.deepEqual(lines(row({ errorMessage: 'raw', blocks: [{ kind: 'notice', text: 'x' }] })), ['raw']);
  assert.deepEqual(lines(row({ blocks: [{ kind: 'notice', text: 'x' }] })), []);
  assert.deepEqual(lines(row({})), ['This turn ended with an error.']);
  assert.deepEqual(lines(row({ status: 'stopped', errorMessage: 'raw' })), []);
});

const boot = (more = {}) => bootSidebar({ storage: { 'worca.baseUrl': 'http://127.0.0.1:4888', 'worca.token': 'tok' }, route: pairedRoutes(), ...more });

test('text typed right before the sidebar closes is stored at once, under its window', async () => {
  const h = await boot();
  h.type('the last words');
  h.win.dispatchEvent(new h.win.Event('pagehide'));
  assert.deepEqual(h.session, { 'worca.draft.1': 'the last words' });
});

test('a new sidebar brings back the text of its own window and keeps what a quote adds at that moment', async () => {
  const onPost = (m, h) => { if (m.type === 'hello') void h.fromBackground({ type: 'quote', quote: { text: 'a line' }, text: 'Explain this' }); };
  const h = await boot({ session: { 'worca.draft.1': 'half a question', 'worca.draft.2': 'another window' }, onPost });
  assert.equal(h.$('textarea.ask-input').value, 'half a question\nExplain this');
});
