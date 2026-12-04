// test/ui-chat-design-format.test.mjs — the Chat home's design-format composer add-on: the chip, the placeholder, and
// a send that starts a design (the start path is injected).
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { createDesignFormatAddon, DESIGN_FORMATS, DESIGN_FORMAT_ADDON_ID } from '../ui/public/chat/design-format.mjs';

const trackDom = useDomRelease(afterEach);
const DEFAULT_PH = 'Ask about any run, agent, or project…';

function setup({ view = 'home', start = async () => ({ ok: true, id: 'd_1' }), enabled, files = [], project = 'demo', settings } = {}) {
  const dom = trackDom(new JSDOM(`<!doctype html><body><div class="chat-page" data-chat-page data-view="${view}">
    <div class="ask-composer"><div class="ask-composer-box"><div class="chat-composer-lead" data-chat-composer-lead></div>
    <textarea class="ask-input"></textarea></div></div></div></body>`));
  const doc = dom.window.document;
  const input = doc.querySelector('.ask-input');
  input.placeholder = DEFAULT_PH;
  const ph = [], said = [], focus = [], cleared = [];
  const ctx = {
    doc, scope: () => ({ projectKey: project?.key !== undefined ? project.key : project }), attachedFiles: () => files.length,
    attachedFileData: () => files.map((f) => ({ ...f })), clearAttachedFiles: (sent) => { cleared.push(sent || 1); files = []; },
    setPlaceholder: (t) => { ph.push(t); input.placeholder = typeof t === 'string' && t ? t : DEFAULT_PH; },
    focus: () => focus.push(1), announce: (t) => said.push(t),
  };
  const calls = [];
  const ctl = createDesignFormatAddon({ start: (o) => { calls.push(o); return start(o); }, ...(enabled ? { enabled } : {}), ...(settings ? { settings } : {}) });
  const lead = doc.querySelector('[data-chat-composer-lead]');
  const handle = ctl.addon.mount(lead, ctx);
  return { doc, ctl, handle, lead, input, ph, said, focus, calls, cleared, ctx, page: doc.querySelector('[data-chat-page]'), chip: () => lead.querySelector('.chat-design-format') };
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
  assert.deepEqual(s.calls, [{ kind: 'pitch', text: 'Seed round', projectKey: 'demo', files: [] }]);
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

test('attached files go to the start and the composer is cleared on ok; kept on failure and on cancel', async () => {
  const F = [{ name: 'brand.pdf', dataBase64: 'AAA=' }, { name: 'logo.png', dataBase64: 'BBB=' }];
  const ok = setup({ files: F });
  ok.ctl.set('web');
  assert.equal(await ok.handle.beforeSend('x'), true);
  assert.deepEqual(ok.calls[0], { kind: 'web', text: 'x', projectKey: 'demo', files: F });
  assert.equal(ok.cleared.length, 1);
  assert.deepEqual(ok.cleared[0].map((f) => f.name), F.map((f) => f.name), 'the clear names the files the start took');
  const bad = setup({ files: F, start: async () => ({ ok: false, error: 'No.' }) });
  bad.ctl.set('web');
  assert.equal(await bad.handle.beforeSend('x'), 'keep');
  assert.equal(bad.cleared.length, 0, 'a failure keeps the files');
  const cancel = setup({ files: F, start: async () => ({ ok: false, error: '', canceled: true }) });
  cancel.ctl.set('web');
  assert.equal(await cancel.handle.beforeSend('x'), 'keep');
  assert.equal(cancel.cleared.length, 0, 'a cancel keeps the files');
});

function fakeGear(doc, log) {
  const el = doc.createElement('span');
  el.className = 'dz-set';
  return { el, fast: () => false, picks: () => ({ lead: { model: 'm' } }), pictures: () => false, engine: () => 'claude',
    setProject: (k) => log.push(['project', k]), destroy: () => { log.push(['destroy']); el.remove(); } };
}

test('armed: the gear shows beside the chip; cleared: it goes; the start carries its picks', async () => {
  const log = [];
  const s = setup({ settings: (doc, scope) => { log.push(['build', scope.projectKey]); return fakeGear(doc, log); } });
  assert.equal(s.lead.querySelector('.dz-set'), null, 'no gear until a format is armed');
  s.ctl.set('web');
  assert.ok(s.chip().querySelector('.dz-set'), 'the gear sits in the chip\'s own group');
  assert.deepEqual(log, [['build', 'demo']]);
  s.ctl.set('pitch');
  assert.equal(log.filter((l) => l[0] === 'build').length, 1, 'a second format keeps the one gear');
  assert.equal(await s.handle.beforeSend('x'), true);
  const o = s.calls[0];
  assert.deepEqual([o.fast, o.models, o.pictures, o.engine()], [false, { lead: { model: 'm' } }, false, 'claude']);
  assert.ok(log.some((l) => l[0] === 'destroy'), 'cleared after the start: the gear is gone');
  assert.equal(s.lead.querySelector('.dz-set'), null);
  const t = setup({ settings: (doc) => fakeGear(doc, log) });
  t.ctl.set('web');
  t.ctl.clear();
  assert.equal(t.lead.querySelector('.dz-set'), null);
  t.ctl.set('web');
  const before = log.filter((l) => l[0] === 'destroy').length;
  t.lead.append(t.lead.querySelector('.dz-set'));   // out of the chip: only the gear's own destroy can remove it now
  t.handle.destroy();
  assert.equal(log.filter((l) => l[0] === 'destroy').length, before + 1, 'destroy ran the gear\'s destroy');
  assert.equal(t.lead.querySelector('.dz-set'), null, 'destroy takes it too');
});

test('a scope change re-points the gear\'s models; no settings factory means no gear and no extra start fields', () => {
  const log = [];
  const project = { key: 'a' };
  const s = setup({ project, settings: (doc) => fakeGear(doc, log) });
  s.ctl.set('web');
  s.handle.update({});
  assert.deepEqual(log.filter((l) => l[0] === 'project'), [], 'same scope: nothing');
  project.key = 'b';
  s.handle.update({});
  assert.deepEqual(log.filter((l) => l[0] === 'project'), [['project', 'b']]);
  const plain = setup();
  plain.ctl.set('web');
  assert.equal(plain.chip().querySelector('.dz-set'), null);
});

test('with enabled() false set refuses, so there is no gear', () => {
  const log = [];
  const s = setup({ enabled: () => false, settings: (doc) => fakeGear(doc, log) });
  assert.equal(s.ctl.set('web'), false);
  assert.deepEqual(log, []);
});
