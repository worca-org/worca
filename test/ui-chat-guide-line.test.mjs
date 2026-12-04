// test/ui-chat-guide-line.test.mjs — the composer's Refiner switch (ui/public/chat/guide-line.mjs, a CONTRACT §2
// composer add-on registered after the role picker; code names keep "guide"). With the shaperSmallRuns flag on and the
// Shaper pin set, the switch sits in the composer's bar right before the model picker, and the lead row keeps the pin and
// the role picker. Its tip and the input's description say what Refiner does, that it applies from the next message, and
// the model it runs on. The prefs and the model's name are read once per mount (GET /api/shape/guide); a switch use saves
// `on` only. Before Send the composer is quiet: no line, no rows, no buttons, no check and no write. With the flag off or
// no Shaper pin there is no switch and no request. It never takes, holds or rewords a send.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import {
  createGuideLine, installGuideLine, refreshGuideLine, guideTip, loadGuide, saveGuidePrefs, GUIDE_ADDON_ID, TIP_HEAD,
} from '../ui/public/chat/guide-line.mjs';
// A namespace read too, for the module's whole list of exports.
import * as guide from '../ui/public/chat/guide-line.mjs';
import { createIntentAddon, INTENTS } from '../ui/public/chat/intent.mjs';
// A namespace read, so a missing export (layoutWraps) fails only its own test.
import * as rolePicker from '../ui/public/chat/role-picker.mjs';
import { composerAddons, _resetChatExtensions } from '../ui/public/chat/extensions.mjs';
import { _resetAnswerer } from '../ui/public/answerer.mjs';

const TIP = "Refiner fills in what your message leaves open, on the feature's card. Applies from your next message. Runs on";
const tipFor = (label) => `${TIP} ${label} (change it in Models › Jobs).`;
const NO_MODEL_TIP = `${TIP} no model yet (pick one in Models › Jobs).`;
const PREFS = Object.freeze({ model: { id: 'claude-haiku-5-5', label: 'Haiku 5.5' }, on: true, offerSeen: false, rowsOpen: false });

const saved = {};
beforeEach(() => {
  for (const k of ['fetch', 'document', 'ResizeObserver']) saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);
  _resetAnswerer();
  _resetChatExtensions();
});
afterEach(() => {
  for (const [k, d] of Object.entries(saved)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
  _resetAnswerer();
  _resetChatExtensions();
});
const trackDom = useDomRelease(afterEach);

const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => { await tick(); await tick(); await tick(); };
function deferred() {
  let resolve; let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/** Timers a test drives by hand: nothing runs until advance(ms) reaches it. */
function manualTimers() {
  let now = 0;
  let ids = 0;
  const queued = new Map();
  return {
    setTimeout(fn, ms = 0) { ids += 1; queued.set(ids, { fn, at: now + ms }); return ids; },
    clearTimeout(id) { queued.delete(id); },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const next = [...queued].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!next) break;
        queued.delete(next[0]);
        now = next[1].at;
        next[1].fn();
      }
      now = end;
    },
    pending: () => queued.size,
  };
}

/** A check as a spy. The add-on takes no check any more: a call to this one is counted and never answered. */
function checker() {
  const calls = [];
  const check = (body, opts = {}) => {
    calls.push({ body, signal: opts.signal });
    return new Promise(() => {});
  };
  return { calls, check };
}

/** The composer's box as ask-panel builds it: lead row, field, message, compact bar (meter, model picker, Send). */
function page({ bar = true, model = true } = {}) {
  const dom = trackDom(new JSDOM(`<!doctype html><body><div class="chat-page" data-chat-page data-view="home">
    <div class="ask-composer"><div class="ask-composer-box"><div class="chat-composer-lead" data-chat-composer-lead></div>
    <textarea class="ask-input"></textarea><div class="ask-composer-msg" hidden></div>${bar
    ? `<div class="ask-composer-row" data-bar="compact"><span class="ask-meter" data-ask-meter><button type="button" data-ask-ctx-btn>c</button></span>${model
      ? '<button type="button" class="btn btn-sm btn-quiet ask-model-btn" data-ask-model-btn>Opus</button>' : ''}<button type="button" class="ask-send">Send</button></div>` : ''}</div></div></div>
    <button id="elsewhere">x</button></body>`));
  const win = dom.window;
  const doc = win.document;
  class FakeResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  win.ResizeObserver = FakeResizeObserver;
  globalThis.ResizeObserver = FakeResizeObserver;
  const lead = doc.querySelector('[data-chat-composer-lead]');
  const input = doc.querySelector('.ask-input');
  const said = [];
  const refits = [];   // one entry per ctx.refit call: whether the switch was in the page at that moment
  const ctx = {
    doc, fetch: null, threadId: () => null, thread: () => null, runStore: null,
    setPlaceholder: () => {}, focus: () => input.focus(), announce: (t) => said.push(t),
    refit: () => refits.push(doc.querySelector('.ask-guide-sw') ? 'in' : 'out'),
  };
  return {
    doc, win, lead, input, ctx, said, refits,
    bar: () => doc.querySelector('.ask-composer-row'),
    model: () => doc.querySelector('[data-ask-model-btn]'),
    picker: () => lead.querySelector('.ask-asker-pick'),
    sw: () => doc.querySelector('.ask-guide-sw'),
    swInput: () => doc.querySelector('.ask-guide-sw input'),
    tip: () => doc.querySelector('.ask-guide-sw > span.ask-guide-sw-tip'),
    line: () => doc.querySelector('.ask-guide'),
    /** The lead row's controls in DOM order. */
    order: () => [...lead.children].map((c) => (c.matches('.chat-intent') ? 'pin'
      : c.matches('.ask-asker-pick') ? 'picker' : c.className)),
    /** The person types: the field's value, then its input event. */
    type(v) { input.value = v; input.dispatchEvent(new win.Event('input', { bubbles: true })); },
  };
}

/** `page()` plus the real intent add-on, the real role picker and the Refiner add-on with every dependency injected. */
function setup({ flag = true, prefs = {}, load = null, save = null, pin = null, picker = true, bar = true, model = true,
  timers = manualTimers() } = {}) {
  const p = page({ bar, model });
  const checks = checker();
  const state = { picker: flag, guide: flag, pickerSubs: new Set(), subs: new Set(), flagOffs: 0, intentOffs: 0 };
  const calls = { load: 0, save: [] };
  const stored = { ...PREFS, ...prefs };
  const intent = createIntentAddon();
  intent.addon.mount(p.lead, p.ctx);
  if (pin) intent.set(pin, { focus: false });
  if (picker) {
    rolePicker.createRolePicker({
      intent,
      flagOn: (k) => k === 'shaperSmallRuns' && state.picker,
      onFlagChange: (k, fn) => { state.pickerSubs.add(fn); return () => state.pickerSubs.delete(fn); },
      load: () => Promise.resolve({ lead: null }),
      save: (k) => Promise.resolve({ lead: k }),
      measureWraps: () => false,
    }).addon.mount(p.lead, p.ctx);
  }
  const ctl = createGuideLine({
    intent: {
      current: () => intent.current(),
      onChange: (fn) => { const off = intent.onChange(fn); return () => { state.intentOffs += 1; off(); }; },
    },
    timers,
    check: checks.check,
    flagOn: (k) => k === 'shaperSmallRuns' && state.guide,
    onFlagChange: (k, fn) => {
      assert.equal(k, 'shaperSmallRuns');
      state.subs.add(fn);
      return () => { state.flagOffs += 1; state.subs.delete(fn); };
    },
    load: () => { calls.load += 1; return load ? load(calls.load) : Promise.resolve({ ...stored }); },
    save: (patch) => { calls.save.push(patch); return save ? save(patch, calls.save.length) : Promise.resolve({ ...stored, ...patch }); },
  });
  const handle = ctl.addon.mount(p.lead, p.ctx);
  const setFlag = (on) => { state.guide = on; for (const fn of [...state.subs]) fn(on); };
  const shaper = async () => { intent.set('shape', { focus: false }); await settle(); };
  /** Let `ms` pass on the injected timer, then let the promises run. */
  const wait = async (ms = 2000) => { timers.advance(ms); await settle(); };
  /** What Refiner announced: the shared spy also hears the intent chip say "Shaper" when the pin is set. */
  const spoken = () => p.said.filter((t) => t !== 'Shape a plan');
  return { ...p, state, calls, stored, intent, ctl, handle, setFlag, shaper, timers, checks: checks.calls, wait, spoken };
}

/** The one switch is in the bar, right before the model picker. */
function assertPlaced(s, why = '') {
  assert.equal(s.doc.querySelectorAll('.ask-guide-sw').length, 1, `${why}: one switch`);
  assert.equal(s.sw().parentNode, s.bar(), `${why}: in the composer's bar`);
  assert.ok(s.model().previousElementSibling === s.sw(), `${why}: right before the model picker`);
}
/** The shown tip and the input's description are the same sentence. */
function assertTip(s, want, why = '') {
  assert.equal(s.tip()?.getAttribute('data-tip'), want, `${why}: the tip span's data-tip`);
  assert.equal(s.swInput()?.getAttribute('aria-description'), want, `${why}: the input's aria-description`);
}
/** The words that name the switch's input: its label row's text, without what is hidden from a screen reader. */
function labelName(s) {
  const row = s.sw().cloneNode(true);
  for (const hidden of row.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
  return row.textContent.replace(/\s+/g, ' ').trim();
}
/** Space on a checkbox: the key events, then the click the browser makes of them. */
function space(s) {
  for (const type of ['keydown', 'keyup']) {
    const e = new s.win.KeyboardEvent(type, { key: ' ', code: 'Space', bubbles: true, cancelable: true });
    s.swInput().dispatchEvent(e);
    assert.equal(e.defaultPrevented, false, `${type}: nothing takes Space from the switch`);
  }
  s.swInput().click();
}

const PROMPT_LINES = 'Uploads of large files fail.\nThe progress bar stops at 90%.\nPeople retry and lose the file.';

test('the add-on id and the module\'s exports: no check, write, offer or line API, and nothing from the removed drawing\'s modules', () => {
  assert.equal(GUIDE_ADDON_ID, 'guide');
  assert.equal(TIP_HEAD, TIP);
  assert.deepEqual(Object.keys(guide).sort(), ['GUIDE_ADDON_ID', 'TIP_HEAD', 'createGuideLine', 'guideTip', 'installGuideLine',
    'loadGuide', 'refreshGuideLine', 'saveGuidePrefs']);
  const src = readFileSync(new URL('../ui/public/chat/guide-line.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /prompt-check\/write-out\.mjs|shape\/check-row\.mjs/);
});

test('R-po-1 / A3: guideTip names the model, and with none says to pick one; the tip and the description say the same, with no title', async () => {
  const named = "Refiner fills in what your message leaves open, on the feature's card. Applies from your next message. Runs on Sonnet 5.5 (change it in Models › Jobs).";
  const none = "Refiner fills in what your message leaves open, on the feature's card. Applies from your next message. Runs on no model yet (pick one in Models › Jobs).";
  assert.equal(guideTip('Sonnet 5.5'), named);
  assert.equal(guideTip(null), none);
  for (const [model, want] of [[{ id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }, named], [null, none]]) {
    const s = setup({ prefs: { model } });
    await s.shaper();
    assertTip(s, want, model ? 'with a model' : 'with no model');
    assert.equal(s.sw().hasAttribute('title'), false, 'no native tip on the row');
    assert.equal(s.sw().querySelectorAll('[title]').length, 0, 'nor inside it');
  }
});

test('R-ux-1: with the flag on and the Shaper pin the switch is the model picker\'s previous sibling, and the lead row holds only the pin and the picker', async () => {
  const s = setup();
  await s.shaper();
  assertPlaced(s, 'pinned');
  assert.deepEqual(s.order(), ['pin', 'picker']);
  assert.equal(s.lead.querySelector('.ask-guide-sw, [role="switch"]'), null, 'no switch in the lead row');
  assert.ok(s.sw().matches('label.switch-row.ask-guide-sw'), 'the app\'s switch');
  assert.ok(s.swInput().matches('input.sw-input.ask-guide-sw-input[type="checkbox"][role="switch"]'));
  assert.equal(s.swInput().checked, true, 'on once offered');
  assert.equal(s.sw().querySelector('.switch-label').textContent, 'Refiner');
});

test('R-ux-1: pin cleared and set again re-inserts the switch before the model picker once, with no second read, and calls refit on each insert and removal', async () => {
  const s = setup();
  s.refits.splice(0);   // count from here: only inserts and removals matter
  await s.shaper();
  assertPlaced(s, 'first');
  assert.deepEqual(s.refits, ['in'], 'refit after the insert');
  s.intent.clear();
  assert.equal(s.sw(), null);
  assert.deepEqual(s.refits, ['in', 'out'], 'refit after the removal');
  await s.shaper();
  assertPlaced(s, 'set again');
  assert.deepEqual(s.refits, ['in', 'out', 'in']);
  assert.equal(s.calls.load, 1, 'no second read');
  s.handle.update(null);
  s.ctl.refresh();
  await settle();
  assertPlaced(s, 'repainted');
  assert.deepEqual(s.refits, ['in', 'out', 'in'], 'a repaint that moves nothing does not refit');
  s.handle.destroy();
  assert.deepEqual(s.refits, ['in', 'out', 'in', 'out']);
});

test('R-ux-1: update() puts a switch a composer rebuild moved back before the model picker, and refits', async () => {
  const s = setup();
  await s.shaper();
  assertPlaced(s, 'first');
  s.refits.splice(0);
  s.bar().appendChild(s.sw());
  s.handle.update(null);
  assertPlaced(s, 'after update');
  assert.deepEqual(s.refits, ['in']);
});

test('the switch has no level of its own: it keeps the model picker\'s place when the picker is hidden below Advanced', async () => {
  const s = setup();
  s.model().dataset.minLevel = 'advanced';
  s.model().hidden = true;
  await s.shaper();
  assertPlaced(s, 'Simple');
  assert.equal(s.sw().matches('[data-min-level]') || !!s.sw().querySelector('[data-min-level]'), false);
  assertTip(s, tipFor('Haiku 5.5'), 'the tip still names the model');
});

test('a bar with no model picker draws no switch and makes no error', async () => {
  for (const opts of [{ model: false }, { bar: false }]) {
    const why = JSON.stringify(opts);
    const s = setup(opts);
    await s.shaper();
    s.ctl.refresh();
    s.handle.update(null);
    await settle();
    s.setFlag(false);
    s.setFlag(true);
    await settle();
    assert.equal(s.sw(), null, why);
    assert.equal(s.doc.querySelector('[role="switch"]'), null, why);
    assert.deepEqual(s.order(), ['pin', 'picker'], why);
    assert.doesNotThrow(() => s.handle.destroy(), why);
  }
});

test('the switch follows the flag while the Shaper pin is set: off removes it from the bar, on puts it back', async () => {
  const s = setup();
  await s.shaper();
  assertPlaced(s, 'on');
  s.setFlag(false);
  assert.equal(s.sw(), null);
  s.setFlag(true);
  await settle();
  assertPlaced(s, 'on again');
  assert.equal(s.calls.load, 1);
});

test('the switch\'s tip names the Refiner model', async () => {
  const s = setup();
  await s.shaper();
  assertTip(s, tipFor('Haiku 5.5'));
});

test('with no Refiner model the tip says to pick one', async () => {
  const s = setup({ prefs: { model: null } });
  await s.shaper();
  assertTip(s, NO_MODEL_TIP);
});

test('R-arch-3: refresh() reads once more and the tip names the new model, with nothing saved', async () => {
  const s = setup();
  await s.shaper();
  s.stored.model = { id: 'claude-opus-5-5', label: 'Opus 5.5' };
  s.ctl.refresh();
  await settle();
  assert.equal(s.calls.load, 2);
  assertTip(s, tipFor('Opus 5.5'));
  assertPlaced(s, 'refreshed');
  assert.equal(s.doc.querySelectorAll('.ask-guide-sw-tip').length, 1, 'still one tip');
  assert.deepEqual(s.calls.save, []);
});

test('a model changed while the pin is cleared is the one the tip names when the pin comes back', async () => {
  const s = setup();
  await s.shaper();
  s.intent.clear();               // leaving Chat for Settings › Models drops the pin
  s.stored.model = { id: 'claude-opus-5-5', label: 'Opus 5.5' };
  s.ctl.refresh();
  await settle();
  await s.shaper();
  assertTip(s, tipFor('Opus 5.5'));
});

test('installGuideLine registers one add-on, and refreshGuideLine() refreshes every installed one', async () => {
  assert.doesNotThrow(() => refreshGuideLine(), 'with nothing mounted it does nothing');
  const p = page();
  const intent = createIntentAddon();
  intent.addon.mount(p.lead, p.ctx);
  let label = 'Haiku 5.5';
  let loads = 0;
  const deps = {
    intent, flagOn: () => true, onFlagChange: () => () => {},
    load: async () => { loads += 1; return { ...PREFS, model: { id: 'm', label } }; },
    save: async () => ({}),
  };
  installGuideLine(deps);
  assert.deepEqual(composerAddons().map((a) => a.id), ['guide']);
  const handle = composerAddons()[0].mount(p.lead, p.ctx);
  try {
    intent.set('shape', { focus: false });
    await settle();
    assertTip(p, tipFor('Haiku 5.5'));
    label = 'Opus 5.5';
    refreshGuideLine();
    await settle();
    assert.equal(loads, 2);
    assertTip(p, tipFor('Opus 5.5'));
  } finally { handle.destroy(); }
});

test('a refresh started while the first read is out wins: the first read\'s later answer changes nothing', async () => {
  const first = deferred();
  const second = deferred();
  const s = setup({ load: (n) => (n === 1 ? first.promise : second.promise) });
  await s.shaper();
  s.ctl.refresh();
  await settle();
  assert.equal(s.calls.load, 2);
  second.resolve({ ...PREFS, model: { id: 'claude-opus-5-5', label: 'Opus 5.5' } });
  await settle();
  assertTip(s, tipFor('Opus 5.5'));
  first.resolve({ ...PREFS, on: false });
  await settle();
  assertTip(s, tipFor('Opus 5.5'));
  assert.equal(s.swInput().checked, true);
  assertPlaced(s, 'the switch stays');
});

test('nothing shows before the read lands, so a switched-off Guide never flashes on', async () => {
  const d = deferred();
  const s = setup({ load: () => d.promise });
  await s.shaper();
  assert.equal(s.sw(), null);
  assert.equal(s.line(), null);
  d.resolve({ ...PREFS, on: false });
  await settle();
  assert.equal(s.swInput().checked, false);
  assert.equal(s.line(), null);
});

test('a failed read shows no switch, and the next pin set reads again', async () => {
  const s = setup({ load: (n) => (n === 1 ? Promise.reject(new Error('offline')) : Promise.resolve({ ...PREFS })) });
  await s.shaper();
  assert.equal(s.sw(), null);
  assert.doesNotMatch(s.doc.body.textContent, /offline/);
  s.intent.clear();
  await s.shaper();
  assert.equal(s.calls.load, 2);
  assert.deepEqual(s.order(), ['pin', 'picker']);
  assertPlaced(s, 'read again');
});

test('R-qa-8: a new composer with on:false loaded shows the switch off, and saves nothing', async () => {
  const s = setup({ prefs: { on: false } });
  await s.shaper();
  assertPlaced(s, 'off');
  assert.equal(s.swInput().checked, false);
  assertTip(s, tipFor('Haiku 5.5'));
  s.type('A prompt of well over twelve characters');
  s.handle.update(null);
  await settle();
  assert.equal(s.line(), null);
  assert.deepEqual(s.calls.save, []);
});

test('R-qa-1: the switch input has role switch and the accessible name Refiner; Space toggles it, saves {on} once, announces it once and focus is in the prompt field', async () => {
  const s = setup();   // offerSeen false: a use of the switch still saves only `on`
  await s.shaper();
  assertPlaced(s, 'in the bar');
  assert.equal(s.swInput().getAttribute('role'), 'switch');
  assert.equal(labelName(s), 'Refiner');
  s.swInput().focus();
  assert.equal(s.doc.activeElement, s.swInput());
  space(s);
  await settle();
  assert.equal(s.swInput().checked, false);
  assert.deepEqual(s.calls.save, [{ on: false }]);
  assert.deepEqual(s.spoken(), ['Refiner off.']);
  assert.equal(s.doc.activeElement, s.input);
  assertPlaced(s, 'switched off: it stays');
  s.swInput().focus();
  space(s);
  await settle();
  assert.equal(s.swInput().checked, true);
  assert.deepEqual(s.calls.save, [{ on: false }, { on: true }]);
  assert.deepEqual(s.spoken(), ['Refiner off.', 'Refiner on.']);
  assert.equal(s.doc.activeElement, s.input);
});

test('a refused save puts the switch back and says once that Refiner stays as it was', async () => {
  for (const [was, words] of [
    [true, 'Refiner stays on: the change was not saved.'],
    [false, 'Refiner stays off: the change was not saved.'],
  ]) {
    const d = deferred();
    const s = setup({ prefs: { on: was }, save: () => d.promise });
    await s.shaper();
    s.swInput().focus();
    s.swInput().click();
    assert.equal(s.swInput().checked, !was);
    d.reject(new Error('disk full'));
    await settle();
    assert.equal(s.swInput().checked, was);
    assert.deepEqual(s.calls.save, [{ on: !was }], 'nothing more is saved');
    assert.deepEqual(s.spoken(), [words]);
    assert.equal(s.doc.activeElement, s.input);
    assert.doesNotMatch(s.doc.body.textContent, /disk full/);
  }
});

test('two quick uses of the switch save in order: the second save starts only after the first settles', async () => {
  const d = deferred();
  const s = setup({ prefs: { offerSeen: true }, save: (patch, n) => (n === 1 ? d.promise : Promise.resolve({})) });
  await s.shaper();
  s.swInput().click();
  s.swInput().click();
  await settle();
  assert.deepEqual(s.calls.save, [{ on: false }]);
  d.resolve({});
  await settle();
  assert.deepEqual(s.calls.save, [{ on: false }, { on: true }]);
  assert.equal(s.swInput().checked, true);
});

test('a read that lands while a switch save is out keeps the switch where the person put it', async () => {
  const d = deferred();
  const s = setup({ save: () => d.promise });
  await s.shaper();
  s.swInput().click();
  s.ctl.refresh();   // the read answers with the profile as it was before the save
  await settle();
  assert.equal(s.calls.load, 2);
  assert.equal(s.swInput().checked, false, 'the late read does not flip the switch back on');
  d.resolve({});
  await settle();
  assert.equal(s.swInput().checked, false);
  assert.deepEqual(s.ctl.prefs().on, false);
});

test('a very long model name is cut to 80 characters in the tip and the description', async () => {
  const s = setup({ prefs: { model: { id: 'x', label: 'M'.repeat(200) } } });
  await s.shaper();
  assertTip(s, tipFor(`${'M'.repeat(79)}…`));
});

test('R-qa-1: Tab order in the bar: the switch input comes right before the model picker', async () => {
  const s = setup();
  await s.shaper();
  const stops = [...s.bar().querySelectorAll('a[href], button, input, select, textarea, [tabindex]')]
    .filter((el) => !el.disabled && !el.closest('[hidden]') && el.getAttribute('tabindex') !== '-1');
  const at = stops.indexOf(s.model());
  assert.ok(at > 0, 'the model picker is a stop, with one before it');
  assert.ok(stops[at - 1] === s.swInput(), 'the switch is the stop before the model picker');
  assert.equal(s.swInput().hasAttribute('tabindex'), false, 'in the document\'s own order');
});

test('R-qa-1: the tip stays out of the accessible name: it sits on a hidden span, never on the label row', async () => {
  const s = setup();
  await s.shaper();
  assert.ok(s.tip(), 'the tip span in the switch\'s row');
  assert.equal(s.tip().getAttribute('aria-hidden'), 'true');
  assert.equal(s.sw().hasAttribute('data-tip'), false, 'generated content on the label would join the name');
  assert.equal(s.swInput().hasAttribute('aria-label'), false);
  assert.equal(s.swInput().hasAttribute('aria-labelledby'), false);
  assert.equal(labelName(s), 'Refiner');
});

test('R-po-2 / R-qa-5: three typed lines, input, keyup and focus events and 3 s of timers make no check or write call, add no element to the box and leave the field\'s height as before', async (t) => {
  const asked = [];
  globalThis.fetch = async (url, init) => {
    asked.push(`${init?.method || 'GET'} ${url}`);
    return { ok: true, status: 200, json: async () => ({ ...PREFS }) };
  };
  const p = page();
  const intent = createIntentAddon();
  intent.addon.mount(p.lead, p.ctx);
  // The add-on's own loader, saver and timers: nothing is injected that could hide a call.
  const handle = createGuideLine({ intent, flagOn: () => true, onFlagChange: () => () => {} }).addon.mount(p.lead, p.ctx);
  t.after(() => handle.destroy());
  intent.set('shape', { focus: false });
  await settle();
  const box = p.doc.querySelector('.ask-composer-box');
  const before = [...box.querySelectorAll('*')];
  p.input.style.height = '58px';
  t.mock.timers.enable({ apis: ['setTimeout'] });
  p.type(PROMPT_LINES);
  p.input.dispatchEvent(new p.win.KeyboardEvent('keyup', { key: 'a', bubbles: true }));
  p.input.dispatchEvent(new p.win.Event('focus'));
  t.mock.timers.tick(3000);
  handle.update(null);
  t.mock.timers.tick(3000);
  t.mock.timers.reset();
  await settle();
  assert.deepEqual(asked, ['GET /api/shape/guide'], 'the one read of the mount, and no other request');
  assert.deepEqual([...box.children].map((c) => c.classList[0]), ['chat-composer-lead', 'ask-input', 'ask-composer-msg', 'ask-composer-row'],
    'nothing between the field and the bar');
  const after = [...box.querySelectorAll('*')];
  assert.equal(after.length, before.length, 'no element added');
  assert.ok(after.every((n, i) => n === before[i]), 'the same elements');
  assert.equal(p.input.style.height, '58px');
  assert.equal(p.input.value, PROMPT_LINES);
});

test('the add-on listens to no field event, arms no timer and subscribes to no send or role signal; unknown deps are ignored', async () => {
  const p = page();
  const intent = createIntentAddon();
  intent.addon.mount(p.lead, p.ctx);
  const touched = [];
  const spy = (name) => (...a) => { touched.push(name); return a.length ? () => {} : null; };
  const listen = p.input.addEventListener.bind(p.input);
  p.input.addEventListener = (type, ...rest) => { touched.push(`field:${type}`); listen(type, ...rest); };
  const ctl = createGuideLine({
    intent: { current: () => intent.current(), onChange: (fn) => intent.onChange(fn), onSend: spy('onSend') },
    flagOn: () => true, onFlagChange: () => () => {}, load: async () => ({ ...PREFS }), save: async () => ({}),
    timers: { setTimeout: spy('setTimeout'), clearTimeout: spy('clearTimeout') },
    check: spy('check'), write: spy('write'), role: spy('role'), onRoleChange: spy('onRoleChange'),
  });
  const handle = ctl.addon.mount(p.lead, p.ctx);
  intent.set('shape', { focus: false });
  await settle();
  p.type(PROMPT_LINES);
  handle.update(null);
  await settle();
  handle.destroy();
  assert.deepEqual(touched, []);
});

test('R-qa-12: no pin, another pin, or the flag off: no switch, no line and no request, a refresh included', async () => {
  const s = setup();
  await settle();
  s.ctl.refresh();
  await settle();
  assert.equal(s.sw(), null);
  assert.equal(s.line(), null);
  for (const id of Object.keys(INTENTS).filter((x) => x !== 'shape')) {
    s.intent.set(id, { focus: false });
    await settle();
    assert.equal(s.sw(), null, id);
    assert.equal(s.line(), null, id);
  }
  s.type('A prompt of well over twelve characters');
  s.handle.update(null);
  await settle();
  assert.equal(s.calls.load, 0);
  assert.deepEqual(s.calls.save, []);
  const off = setup({ flag: false });
  await off.shaper();
  off.ctl.refresh();
  off.type('A prompt of well over twelve characters');
  off.handle.update(null);
  await settle();
  assert.equal(off.sw(), null);
  assert.equal(off.line(), null);
  assert.equal(off.lead.childElementCount, 1, 'only the Shaper pin');
  assert.equal(off.calls.load, 0);
  assert.deepEqual(off.calls.save, []);
});

test('one read per composer mount: pin set twice, and a mount with the pin already set', async () => {
  const s = setup();
  await s.shaper();
  await s.shaper();
  s.intent.set('run', { focus: false });
  await s.shaper();
  assert.equal(s.calls.load, 1);
  const pinned = setup({ pin: 'shape' });
  await settle();
  assert.equal(pinned.calls.load, 1);
  assert.deepEqual(pinned.order(), ['pin', 'picker']);
  assertPlaced(pinned, 'mounted pinned');
});

test('R-arch-10: the add-on can never take, hold or reword a send', async () => {
  const s = setup();
  await s.shaper();
  assert.equal(s.handle.beforeSend, undefined);
  assert.equal(s.handle.transformSend, undefined);
  assert.equal(s.doc.querySelector('.ask-send').disabled, false);
  const src = readFileSync(new URL('../ui/public/chat/guide-line.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /innerHTML|insertAdjacentHTML/, 'every text is set as text');
});

test('R-sec-2: sendFields returns { storySwitch: true } only when shown, the read has landed and the switch is on, and {} after the switch is turned off or with the flag off', async () => {
  const d = deferred();
  const s = setup({ load: () => d.promise });
  assert.equal(typeof s.handle.sendFields, 'function', 'the mounted handle has sendFields');
  assert.deepEqual(s.handle.sendFields(), {}, 'no Shaper pin');
  await s.shaper();
  assert.deepEqual(s.handle.sendFields(), {}, 'the read is still out, though the switch defaults to on');
  d.resolve({ ...PREFS });
  await settle();
  assert.deepEqual(s.handle.sendFields(), { storySwitch: true }, 'shown, read, on');
  s.swInput().click();
  assert.deepEqual(s.handle.sendFields(), {}, 'turned off, at once');
  s.swInput().click();
  assert.deepEqual(s.handle.sendFields(), { storySwitch: true }, 'on again');
  s.intent.clear();
  assert.deepEqual(s.handle.sendFields(), {}, 'the pin cleared: not shown');
  await s.shaper();
  s.setFlag(false);
  assert.deepEqual(s.handle.sendFields(), {}, 'the flag turned off');

  for (const [why, opts] of [
    ['the flag off from the start', { flag: false }],
    ['a saved off switch', { prefs: { on: false } }],
    ['a failed read', { load: () => Promise.reject(new Error('offline')) }],
  ]) {
    const x = setup(opts);
    await x.shaper();
    assert.deepEqual(x.handle.sendFields(), {}, why);
  }
});

test('destroy() unsubscribes, removes the switch, and a later pin brings nothing back', async () => {
  const s = setup();
  await s.shaper();
  assertPlaced(s, 'before destroy');
  s.handle.destroy();
  assert.equal(s.state.intentOffs, 1);
  assert.equal(s.state.flagOffs, 1);
  assert.equal(s.sw(), null);
  s.type('Uploads fail');
  await s.shaper();
  assert.deepEqual(s.calls.save, []);
  assert.equal(s.sw(), null);
});

test('loadGuide and saveGuidePrefs: the two routes; both reject on a non-200', async () => {
  const asked = [];
  const ok = (body) => async (url, init) => {
    asked.push([init?.method || 'GET', url, init?.body ?? null]);
    return { ok: true, status: 200, json: async () => body };
  };
  assert.deepEqual(await loadGuide(ok(PREFS)), PREFS);
  await saveGuidePrefs({ on: false }, ok({ on: false }));
  assert.deepEqual(asked[0], ['GET', '/api/shape/guide', null]);
  assert.deepEqual(asked[1].slice(0, 2), ['PUT', '/api/shape/guide/prefs']);
  assert.deepEqual(JSON.parse(asked[1][2]), { on: false });
  const refused = async () => ({ ok: false, status: 400, json: async () => ({ error: { code: 'BAD_GUIDE_PREFS' } }) });
  await assert.rejects(loadGuide(refused));
  await assert.rejects(saveGuidePrefs({ on: false }, refused));
});

// ── the gates: nothing is asked, whatever the switch, the pin or the flag say ──
test('R-qa-2 example: 40 characters and 3 seconds make no check with the flag off, with no pin, or with Guide off after a reload', async () => {
  const forty = 'Uploads of large files fail with no word';
  assert.equal(forty.length, 40);
  const walk = async (opts, arm) => {
    const s = setup(opts);
    await arm(s);
    await settle();
    s.type(forty);
    s.handle.update(null);
    await s.wait(3000);
    return s.checks.length;
  };
  assert.equal(await walk({}, (s) => s.shaper()), 0, 'Refiner on with the Shaper pin: no check either');
  assert.equal(await walk({ flag: false }, (s) => s.shaper()), 0, 'flag off');
  assert.equal(await walk({}, () => {}), 0, 'no pin');
  assert.equal(await walk({}, (s) => s.intent.set('run', { focus: false })), 0, 'another pin');
  assert.equal(await walk({ prefs: { on: false } }, (s) => s.shaper()), 0, 'Guide off, a new composer');
});

test('R-arch-13 (role picker): layoutWraps measures the picker, never a switch, and a trailing chip never folds it', () => {
  assert.equal(typeof rolePicker.layoutWraps, 'function', 'exported');
  const { doc, lead } = page();
  const place = (cls, top) => {
    const n = doc.createElement('span');
    n.className = cls;
    n.getBoundingClientRect = () => ({ top, height: 26 });
    lead.appendChild(n);
    return n;
  };
  const wraps = (tops) => {
    lead.replaceChildren();
    place('chat-intent', 0);
    const picker = place('ask-asker-pick', tops.picker);
    if (tops.sw !== undefined) place('ask-guide-sw', tops.sw);
    if (tops.dir !== undefined) place('chat-dir', tops.dir);
    return rolePicker.layoutWraps(lead, picker);
  };
  assert.equal(wraps({ picker: 0, sw: 32 }), false, 'a switch is never measured');
  assert.equal(wraps({ picker: 32, sw: 0 }), true, 'the picker below the pin');
  assert.equal(wraps({ picker: 32 }), true);
  assert.equal(wraps({ picker: 0, dir: 32 }), false, 'only the direction chip sits below');
});

test('chat-shell.css holds no .ask-guide selector', () => {
  const css = readFileSync(new URL('../ui/public/chat/chat-shell.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.deepEqual([...css.matchAll(/\.ask-guide[\w-]*/g)].map((m) => m[0]), []);
});

/** "small runs", and a number of runs in digits or words. */
const RUN_NUMBERS = [/small runs/i, /\b\d+\s+runs?\b/i, /about \w+ runs?\b/i, /\b(two|three|four|five|six|seven|eight|nine|ten)\s+runs\b/i];

test('the switch\'s tip, label and announcements hold no "small runs" and no number of runs', async () => {
  for (const prefs of [{}, { model: null }]) {
    const s = setup({ prefs });
    await s.shaper();
    assert.ok(s.tip()?.getAttribute('data-tip'), 'a tip to read');
    const shown = () => [s.sw().textContent, s.tip().getAttribute('data-tip'), s.swInput().getAttribute('aria-description')];
    const first = shown();
    s.swInput().click();
    await settle();
    const found = [...first, ...shown(), ...s.said].filter((t) => RUN_NUMBERS.some((re) => re.test(t)));
    assert.deepEqual(found, []);
  }
});

test('app.js installs Refiner once with the intent alone, after the role picker and before the panel, and refreshes it after a Models save', () => {
  const app = readFileSync(new URL('../ui/public/app.js', import.meta.url), 'utf8');
  assert.match(app, /import \{[^}]*\binstallGuideLine\b[^}]*\} from '\.\/chat\/guide-line\.mjs';/);
  assert.match(app, /import \{[^}]*\brefreshGuideLine\b[^}]*\} from '\.\/chat\/guide-line\.mjs';/);
  const calls = [...app.matchAll(/\binstallGuideLine\(\{ intent: chatIntent \}\)/g)];
  assert.equal(calls.length, 1);
  assert.ok(calls[0].index > app.indexOf('installRolePicker({ intent: chatIntent })'), 'after the role picker');
  assert.ok(calls[0].index < app.indexOf('askPanel = createAskPanel('), 'before createAskPanel');
  assert.match(app, /\brefreshGuideLine\(\)/);
});
