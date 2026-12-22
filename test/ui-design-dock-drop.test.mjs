// test/ui-design-dock-drop.test.mjs — files dropped on the Design dock (ui/public/design/chat.mjs). The dock sits in the
// chat's sheet, which takes a drop itself (ask-panel.mjs, buildDropTarget): the dock must leave every drag event alone,
// or the files land in a list nothing sends.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createDesignChat } from '../ui/public/design/chat.mjs';

test('files dropped on the dock reach the chat around it: no overlay, no note, each event once and not prevented', async (t) => {
  const dom = new JSDOM('<!doctype html><html><body><div id="sheet"><div id="slot"></div></div></body></html>');
  t.after(() => dom.window.close());
  const { document: doc, Event, File } = dom.window;
  const sheet = doc.getElementById('sheet');
  const fetch = async () => ({ ok: false, status: 404, json: async () => ({ error: 'no route' }) });
  const settle = async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0)); };
  const dock = createDesignChat({ doc, host: doc.getElementById('slot'), design: { id: 'd_00000000a001', kind: 'web', status: 'done' }, fetch });
  t.after(() => dock.destroy());
  await settle();
  const seen = [];
  for (const type of ['dragenter', 'dragover', 'dragleave', 'drop']) sheet.addEventListener(type, (ev) => { seen.push([ev.type, ev.defaultPrevented]); });
  // A file the chat's own rules refuse: a dock that read it would say so in its note.
  const dataTransfer = { types: ['Files'], files: [new File(['MZ'], 'setup.exe')], dropEffect: 'none' };
  const root = sheet.querySelector('.dsc-root');
  for (const type of ['dragenter', 'dragover', 'dragleave', 'dragenter', 'drop']) {
    root.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer }));
  }
  await settle();
  assert.deepEqual(seen, [['dragenter', false], ['dragover', false], ['dragleave', false], ['dragenter', false], ['drop', false]]);
  assert.equal(dataTransfer.dropEffect, 'none', 'the cursor is the chat\'s to set');
  assert.equal(root.querySelector('.dsc-drop'), null);
  assert.deepEqual([root.querySelector('.dsc-note').hidden, root.querySelector('.dsc-note').textContent], [true, '']);
});
