// test/ui-chat-design-format.test.mjs — the Chat home's design-format composer add-on: the chip, the placeholder, and
// a send that starts a design (the start path is injected).
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { createDesignFormatAddon, DESIGN_FORMATS, DESIGN_FORMAT_ADDON_ID, FILES_NOTE } from '../ui/public/chat/design-format.mjs';

const trackDom = useDomRelease(afterEach);
const DEFAULT_PH = 'Ask about any run, agent, or project…';

function setup({ view = 'home', start = async () => ({ ok: true, id: 'd_1' }), enabled, files = 0, project = 'demo' } = {}) {
  const dom = trackDom(new JSDOM(`<!doctype html><body><div class="chat-page" data-chat-page data-view="${view}">
    <div class="ask-composer"><div class="ask-composer-box"><div class="chat-composer-lead" data-chat-composer-lead></div>
    <textarea class="ask-input"></textarea></div></div></div></body>`));
  const doc = dom.window.document;
  const input = doc.querySelector('.ask-input');
  input.placeholder = DEFAULT_PH;
  const ph = [], said = [], focus = [];
  const ctx = {
    doc, scope: () => ({ projectKey: project }), attachedFiles: () => files,
    setPlaceholder: (t) => { ph.push(t); input.placeholder = typeof t === 'string' && t ? t : DEFAULT_PH; },
    focus: () => focus.push(1), announce: (t) => said.push(t),
  };
  const calls = [];
  const ctl = createDesignFormatAddon({ start: (o) => { calls.push(o); return start(o); }, ...(enabled ? { enabled } : {}) });
  const lead = doc.querySelector('[data-chat-composer-lead]');
  const handle = ctl.addon.mount(lead, ctx);
  return { doc, ctl, handle, lead, input, ph, said, focus, calls, page: doc.querySelector('[data-chat-page]'), chip: () => lead.querySelector('.chat-design-format') };
}
const key = (doc, el, k) => el.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

test('set paints the chip (label, KIND icon, Remove format), sets the placeholder and announces the label', () => {
  const s = setup();
  assert.equal(s.ctl.addon.id, DESIGN_FORMAT_ADDON_ID);
  assert.equal(s.lead.childElementCount, 0);
  assert.equal(s.ctl.set('pitch'), true);
  assert.equal(s.chip().dataset.format, 'pitch');
  assert.ok(s.chip().classList.contains('chat-intent'));
  assert.equal(s.chip().querySelector('.chat-intent-l').textContent, 'Pitch deck');
  assert.ok(s.chip().querySelector('.chat-intent-ic svg'));
  const x = s.chip().querySelector('button.chat-intent-x');
  assert.equal(x.getAttribute('aria-label'), 'Remove format');
  assert.equal(x.title, 'Remove format');
  assert.equal(s.input.placeholder, 'Who is the deck for, and what should it ask for?');
  assert.deepEqual(s.said, ['Pitch deck']);
  assert.equal(s.focus.length, 1);
  for (const [k, f] of Object.entries(DESIGN_FORMATS)) { s.ctl.set(k); assert.equal(s.input.placeholder, f.placeholder); }
});

test('an unknown kind or enabled() false: set returns false and nothing paints', () => {
  const s = setup();
  assert.equal(s.ctl.set('poster'), false);
  assert.equal(s.chip(), null);
  const off = setup({ enabled: () => false });
  assert.equal(off.ctl.set('web'), false);
  assert.equal(off.chip(), null);
  assert.equal(off.ctl.current(), null);
});

test('the x and Backspace in an empty field clear; the placeholder is released; a typed field keeps the chip', () => {
  const s = setup();
  s.ctl.set('web');
  s.chip().querySelector('.chat-intent-x').click();
  assert.equal(s.chip(), null);
  assert.equal(s.input.placeholder, DEFAULT_PH);
  s.ctl.set('web');
  s.input.value = 'hi';
  key(s.doc, s.input, 'Backspace');
  assert.ok(s.chip());
  s.input.value = '';
  key(s.doc, s.input, 'Backspace');
  assert.equal(s.chip(), null);
  assert.equal(s.input.placeholder, DEFAULT_PH);
});

test("another add-on's placeholder survives clear", () => {
  const s = setup();
  s.ctl.set('web');
  s.input.placeholder = 'Direction…';
  s.ctl.clear();
  assert.equal(s.input.placeholder, 'Direction…');
});

test('update() while data-view=thread clears; on the home it keeps', () => {
  const s = setup();
  s.ctl.set('video');
  s.handle.update({});
  assert.ok(s.chip());
  s.page.dataset.view = 'thread';
  s.handle.update({});
  assert.equal(s.chip(), null);
});

test('onChange hears set and clear', () => {
  const s = setup();
  const seen = [];
  const off = s.ctl.onChange(() => seen.push(s.ctl.current()));
  s.ctl.set('web'); s.ctl.clear(); off(); s.ctl.set('web');
  assert.deepEqual(seen, ['web', null]);
});

test('beforeSend: no format → false; ok → start with the kind, trimmed text and the scope project, true, chip gone', async () => {
  const s = setup();
  assert.equal(await s.handle.beforeSend('x'), false);
  assert.deepEqual(s.calls, []);
  s.ctl.set('pitch');
  assert.equal(await s.handle.beforeSend('  Seed round  '), true);
  assert.deepEqual(s.calls, [{ kind: 'pitch', text: 'Seed round', projectKey: 'demo' }]);
  assert.equal(s.chip(), null);
  const np = setup({ project: null });
  np.ctl.set('web');
  await np.handle.beforeSend('x');
  assert.equal(np.calls[0].projectKey, null);
});

test('a failure keeps: returns keep, announces the error, the chip stays', async () => {
  const s = setup({ start: async () => ({ ok: false, error: 'Design is off.' }) });
  s.ctl.set('web');
  assert.equal(await s.handle.beforeSend('x'), 'keep');
  assert.equal(s.said.at(-1), 'Design is off.');
  assert.ok(s.chip());
});

test('canceled keeps: returns keep, no announce', async () => {
  const s = setup({ start: async () => ({ ok: false, error: '', canceled: true }) });
  s.ctl.set('web');
  const before = s.said.length;
  assert.equal(await s.handle.beforeSend('x'), 'keep');
  assert.equal(s.said.length, before);
  assert.ok(s.chip());
});

test('two sends, one start: a held start; the second beforeSend returns keep; a later send works again', async () => {
  let release;
  const s = setup({ start: () => new Promise((r) => { release = r; }) });
  s.ctl.set('web');
  const first = s.handle.beforeSend('a');
  assert.equal(await s.handle.beforeSend('b'), 'keep');
  assert.equal(s.calls.length, 1);
  release({ ok: true, id: 'd' });
  assert.equal(await first, true);
  s.ctl.set('web');
  const again = s.handle.beforeSend('c');
  release({ ok: true, id: 'd2' });
  await again;
  assert.equal(s.calls.length, 2);
});

test('attached files: the announcement, and the start still runs with text only', async () => {
  const s = setup({ files: 2 });
  s.ctl.set('web');
  assert.equal(await s.handle.beforeSend('x'), true);
  assert.ok(s.said.includes(FILES_NOTE));
  assert.deepEqual(s.calls[0], { kind: 'web', text: 'x', projectKey: 'demo' });
});
