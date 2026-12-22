// test/ui-chat-group-dialog.test.mjs — the Chats column's group dialog (issue #948 slice 3, chat-group-dialog.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { openChatGroupDialog } from '../ui/public/chat-group-dialog.mjs';
import { backdropClick, dragOut, pressEscape, discardPrompt, keepEditing, discardChanges } from './helpers/popups.mjs';
import { checkRows } from './helpers/rows.mjs';

const CHATS = [{ id: 'ask_00000001', title: 'Fix the login' }, { id: 'ask_00000002', title: 'SSO on Safari' }];
const icon = (doc) => doc.createElement('i');
const settle = () => new Promise((r) => setTimeout(r, 0));
function dom() {
  const { window } = new JSDOM('<!doctype html><body><button id="o">open</button></body>', { pretendToBeVisual: true });
  return window;
}
const key = (win, target, init) => target.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
const type = (win, input, v) => { input.value = v; input.dispatchEvent(new win.Event('input', { bubbles: true })); };

test('smartRunNaming off: a plain Name field, no chip, no suggest call; ⌘↵ creates with nameSource user', async () => {
  const win = dom(); const doc = win.document; const calls = []; let made = null;
  const api = async (m, p, b) => { calls.push([m, p, b]); return { group: { id: 'askg_00000001', name: b.name } }; };
  openChatGroupDialog({ doc, chats: CHATS, suggestOn: false, api, icon, onDone: (g) => { made = g; } });
  const input = doc.getElementById('chat-group-name');
  assert.equal(doc.activeElement, input);
  assert.equal(doc.querySelector('.chat-group-modal .sn-actions'), null);
  assert.equal(doc.querySelector('.chat-group-modal .sn-chip'), null);
  assert.equal(doc.querySelector('.chat-group-modal .chat-group-title').textContent, 'New group');
  type(win, input, 'Login work');
  key(win, input, { key: 'Enter', metaKey: true });
  await settle();
  assert.deepEqual(calls, [['POST', '/api/ask/groups', { name: 'Login work', nameSource: 'user', threadIds: ['ask_00000001', 'ask_00000002'] }]]);
  assert.equal(made.name, 'Login work');
  assert.equal(doc.querySelector('.chat-group-modal'), null);
});

test('smartRunNaming on: shimmer, then the Suggested chip; untouched it saves as suggested', async () => {
  const win = dom(); const doc = win.document; const calls = []; let release;
  const api = (m, p, b) => {
    calls.push([m, p, b]);
    if (p === '/api/ask/groups/suggest-name') return new Promise((r) => { release = r; });
    return Promise.resolve({ group: { id: 'askg_00000001', name: b.name } });
  };
  openChatGroupDialog({ doc, chats: CHATS, suggestOn: true, api, icon });
  assert.ok(doc.querySelector('.chat-group-modal .sn-adorn.sn-loading'));
  assert.deepEqual(calls[0], ['POST', '/api/ask/groups/suggest-name', { threadIds: ['ask_00000001', 'ask_00000002'] }]);
  release({ source: 'model', name: 'Login and SSO' });
  await settle();
  assert.equal(doc.getElementById('chat-group-name').value, 'Login and SSO');
  assert.equal(doc.querySelector('.chat-group-modal .sn-chip').textContent, 'Suggested');
  doc.querySelector('.chat-group-modal .btn-primary').click();
  await settle();
  assert.equal(calls.at(-1)[2].nameSource, 'suggested');
});

test('typing replaces the suggestion and the name saves as user; ⌥R suggests again', async () => {
  const win = dom(); const doc = win.document; const calls = [];
  const api = async (m, p, b) => { calls.push([m, p, b]); return p.endsWith('suggest-name') ? { source: 'model', name: 'Login and SSO' } : { group: { id: 'askg_00000001', name: b.name } }; };
  openChatGroupDialog({ doc, chats: CHATS, suggestOn: true, api, icon });
  await settle();
  const input = doc.getElementById('chat-group-name');
  type(win, input, 'My name');
  assert.equal(doc.querySelector('.chat-group-modal .sn-chip'), null);
  key(win, input, { key: '®', code: 'KeyR', altKey: true });
  await settle();
  assert.equal(calls.filter((c) => c[1].endsWith('suggest-name')).length, 2);
  type(win, input, 'Mine again');
  key(win, input, { key: 'Enter', ctrlKey: true });
  await settle();
  assert.deepEqual(calls.at(-1), ['POST', '/api/ask/groups', { name: 'Mine again', nameSource: 'user', threadIds: ['ask_00000001', 'ask_00000002'] }]);
});

test('a failed suggestion leaves the field empty; an empty name is refused; Esc closes and refocuses the opener', async () => {
  const win = dom(); const doc = win.document; const opener = doc.getElementById('o'); const calls = [];
  opener.focus();
  const api = async (m, p, b) => { calls.push([m, p, b]); return { source: 'fallback', error: 'x' }; };
  openChatGroupDialog({ doc, chats: CHATS, suggestOn: true, api, icon, opener });
  await settle();
  assert.equal(doc.getElementById('chat-group-name').value, '');
  assert.equal(doc.querySelector('.chat-group-modal .sn-chip'), null);
  doc.querySelector('.chat-group-modal .btn-primary').click();
  await settle();
  assert.equal(doc.querySelector('.chat-group-err').textContent, 'Name the group.');
  assert.equal(calls.length, 1, 'no save without a name');
  key(win, doc.getElementById('chat-group-name'), { key: 'Escape' });
  assert.equal(doc.querySelector('.chat-group-modal'), null);
  assert.equal(doc.activeElement, opener);
});

test('Rename: the current name in the field, no suggestion on open; Rename sends PATCH', async () => {
  const win = dom(); const doc = win.document; const calls = [];
  const api = async (m, p, b) => { calls.push([m, p, b]); return { group: { id: 'askg_00000001', name: b.name } }; };
  openChatGroupDialog({ doc, mode: 'rename', group: { id: 'askg_00000001', name: 'Release prep', nameSource: 'user' }, chats: CHATS, suggestOn: true, api, icon });
  assert.equal(doc.getElementById('chat-group-name').value, 'Release prep');
  assert.equal(calls.length, 0);
  type(win, doc.getElementById('chat-group-name'), 'Release');
  doc.querySelector('.chat-group-modal .btn-primary').click();
  await settle();
  assert.deepEqual(calls, [['PATCH', '/api/ask/groups/askg_00000001', { name: 'Release', nameSource: 'user' }]]);
});

test('the hint is a polite live region; Tab from the primary button wraps to the field', () => {
  const win = dom(); const doc = win.document;
  openChatGroupDialog({ doc, chats: CHATS, suggestOn: false, api: async () => ({}), icon });
  assert.equal(doc.querySelector('.chat-group-hint').getAttribute('aria-live'), 'polite');
  const ok = doc.querySelector('.chat-group-modal .btn-primary');
  ok.focus();
  key(win, ok, { key: 'Tab' });
  assert.equal(doc.activeElement, doc.getElementById('chat-group-name'));
  key(win, doc.activeElement, { key: 'Tab', shiftKey: true });
  assert.equal(doc.activeElement, ok);
});

test('a typed name is never lost to a stray click or one Escape', async () => {
  const open = (opts = {}) => {
    const win = dom(); const doc = win.document;
    openChatGroupDialog({ doc, chats: CHATS, suggestOn: false, api: async () => ({}), icon, opener: doc.getElementById('o'), ...opts });
    return { win, doc, input: doc.getElementById('chat-group-name'), modal: doc.querySelector('.chat-group-modal'), up: () => !!doc.querySelector('.chat-group-modal') };
  };
  const suggest = async (m, p) => (p.endsWith('suggest-name') ? { source: 'model', name: 'Login and SSO' } : {});
  await checkRows([
    { name: 'a press in the field released on the backdrop, and a click on the backdrop itself, keep it open', run: () => {
      const { win, input, modal, up } = open();
      type(win, input, 'Login work');
      dragOut(win, input, modal);
      assert.ok(up(), 'a selection dragged out of the field');
      backdropClick(win, modal);
      assert.ok(up(), 'a click beside the card');
      assert.equal(input.value, 'Login work');
    } },
    { name: 'Escape asks after typing: Keep editing keeps the name, Discard closes and hands the focus back', run: async () => {
      const { win, doc, input, up } = open();
      type(win, input, 'Login work');
      pressEscape(win, input);
      assert.ok(discardPrompt(doc));
      keepEditing(doc);
      await settle();
      assert.ok(up());
      assert.equal(input.value, 'Login work');
      pressEscape(win, input);
      discardChanges(doc);
      await settle();
      assert.equal(up(), false);
      assert.equal(doc.activeElement, doc.getElementById('o'));
    } },
    { name: 'Escape closes an untouched one, a Rename included', run: () => {
      for (const opts of [{}, { mode: 'rename', suggestOn: true, group: { id: 'askg_00000001', name: 'Release prep', nameSource: 'user' } }]) {
        const { win, doc, up } = open(opts);
        pressEscape(win);
        assert.equal(up(), false, opts.mode || 'create');
        assert.equal(discardPrompt(doc), null);
      }
    } },
    { name: 'a suggested name is nobody\'s typing: Escape closes, also after Suggest again', run: async () => {
      const { win, doc, input, up } = open({ suggestOn: true, api: suggest });
      await settle();
      assert.equal(input.value, 'Login and SSO');
      doc.querySelector('.chat-group-modal [aria-label="Suggest again"]').click();
      await settle();
      assert.equal(input.value, 'Login and SSO');
      pressEscape(win, input);
      assert.equal(discardPrompt(doc), null);
      assert.equal(up(), false);
    } },
    { name: 'a name typed over the suggestion is: Escape asks', run: async () => {
      const { win, doc, input, up } = open({ suggestOn: true, api: suggest });
      await settle();
      type(win, input, 'Login and SSO fixes');
      pressEscape(win, input);
      assert.ok(discardPrompt(doc));
      assert.ok(up());
    } },
    { name: 'its keys rest while the question is up: no save, no new suggestion', run: async () => {
      const calls = [];
      const { win, doc, input } = open({ suggestOn: true, api: async (m, p) => { calls.push(p); return suggest(m, p); } });
      await settle();
      type(win, input, 'Mine');
      pressEscape(win, input);
      calls.length = 0;
      const keep = discardPrompt(doc).querySelector('.discard-keep');
      key(win, keep, { key: 'Enter', metaKey: true });
      key(win, keep, { key: '®', code: 'KeyR', altKey: true });
      await settle();
      assert.deepEqual(calls, []);
      keepEditing(doc);
      await settle();
      key(win, input, { key: 'Enter', metaKey: true });
      await settle();
      assert.deepEqual(calls, ['/api/ask/groups'], 'back on top: it saves');
    } },
    { name: 'nothing closes it while the save is out', run: async () => {
      let answer;
      const { win, input, modal, up } = open({ api: () => new Promise((r) => { answer = r; }) });
      type(win, input, 'Login work');
      modal.querySelector('.btn-primary').click();
      pressEscape(win, input);
      [...modal.querySelectorAll('button')].find((b) => b.textContent === 'Cancel').click();
      assert.ok(up());
      answer({ group: { id: 'askg_00000001', name: 'Login work' } });
      await settle();
      assert.equal(up(), false);
    } },
  ]);
});
