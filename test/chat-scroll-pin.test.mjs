// test/chat-scroll-pin.test.mjs — the transcript's pin to the bottom on a ctx of its own: who may leave the bottom, what follows a
// growing reply, and which listeners go. The panel around it is pinned by the ask-panel tests.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage } from './helpers/fake-host.mjs';
import { createScrollPin } from '../ui/public/chat/scroll-pin.mjs';

const page = usePage({ beforeEach, afterEach });

/** A transcript of `height` px in a 100px window, scrolled to its end. jsdom lays nothing out: the numbers are the test's. */
function rig({ height = 500, st = {} } = {}) {
  page.body('<div id="t" tabindex="0"><button id="b">x</button><textarea id="f"></textarea></div><button id="jump" hidden></button><button id="out"></button>');
  const t = page.$('#t'); const box = { height, writes: 0 }; let top = height - 100;
  Object.defineProperty(t, 'scrollHeight', { get: () => box.height });
  Object.defineProperty(t, 'clientHeight', { get: () => box.client ?? 100 });
  Object.defineProperty(t, 'scrollTop', { get: () => top, set: (v) => { box.writes += 1; top = Math.max(0, Math.min(v, box.height - 100)); } });
  const clock = { now: 10_000 }; let painted = 0;
  const state = { open: true, pinned: true, restoreTop: null, scrollSeen: top, moments: { paintCurrent: () => { painted += 1; } }, ...st };
  const { deps } = page.deps({ doc: page.document, win: page.window, now: () => clock.now, st: state, el: { transcript: t, jump: page.$('#jump') } });
  const pin = createScrollPin(deps);
  /** The browser moved the transcript to `v` and says so. */
  const scrolled = (v) => { top = v; pin.updatePinFromScroll(); };
  return { pin, t, box, clock, st: state, jump: page.$('#jump'), scrolled, painted: () => painted };
}
const keydown = (key) => new page.window.KeyboardEvent('keydown', { key, bubbles: true });

test('only the reader leaves the bottom: a wheel up does, the same scroll with nobody behind it does not', () => {
  const r = rig();
  r.scrolled(200);
  assert.deepEqual([r.st.pinned, r.t.scrollTop, r.jump.hidden], [true, 400, true], 'a clamp after a layout change: back to the end');
  r.pin.noteScrollIntent();
  r.scrolled(200);
  assert.deepEqual([r.st.pinned, r.t.scrollTop, r.jump.hidden], [false, 200, false], 'the reader went up and stays there');
  r.box.height = 900;
  r.pin.applyPin();
  assert.equal(r.t.scrollTop, 200, 'a growing reply does not pull the reader down');
  assert.equal(r.painted(), 2, 'the moment track hears of every scroll');
});

test('an intent lasts 600 ms; a press on the scrollbar lasts until it is let go, wherever that is', () => {
  const r = rig(); r.pin.listen();
  const letGo = () => page.document.dispatchEvent(new page.window.Event('pointerup'));
  r.pin.noteScrollIntent();
  r.clock.now += 600;
  r.scrolled(200);
  assert.equal(r.st.pinned, true, 'too late to be the wheel');
  r.pin.onScrollPress();
  r.clock.now += 60_000;
  r.scrolled(200);
  assert.equal(r.st.pinned, false, 'still held after a minute');
  r.pin.jumpToLatest();
  letGo();
  r.clock.now += 600;
  r.scrolled(200);
  assert.equal(r.st.pinned, true, 'let go: the hold is over');
  letGo();
  r.scrolled(200);
  assert.equal(r.st.pinned, true, 'a release with no press on the transcript is no intent');
  r.pin.destroy();
});

test('keys: Tab and the scrolling keys on the transcript count, typing in a field and keys elsewhere do not', () => {
  const leaves = (where, key) => {
    const r = rig(); r.pin.listen();
    page.$(where).dispatchEvent(keydown(key));
    r.scrolled(200);
    r.pin.destroy();
    return !r.st.pinned;
  };
  assert.deepEqual([leaves('#t', 'PageUp'), leaves('#b', 'Enter'), leaves('#b', 'Tab'), leaves('body', 'Home')], [true, true, true, true]);
  assert.deepEqual([leaves('#f', 'ArrowUp'), leaves('#f', ' '), leaves('#t', 'a'), leaves('#out', 'PageUp')], [false, false, false, false]);
  assert.equal(leaves('#f', 'Tab'), true, 'Tab out of a field can scroll a card into view');
});

test('the reader scrolls down toward an end that moved away: the pin follows; at the end it pins again', () => {
  const r = rig();
  r.pin.noteScrollIntent();
  r.scrolled(200);
  r.st.pinned = true; r.box.height = 900;
  r.pin.noteScrollIntent();
  r.scrolled(400);
  assert.deepEqual([r.st.pinned, r.t.scrollTop], [true, 800], 'down and short of the end: keep following');
  r.pin.noteScrollIntent();
  r.scrolled(700);
  assert.equal(r.st.pinned, false);
  r.clock.now += 5000;
  r.scrolled(790);
  assert.deepEqual([r.st.pinned, r.jump.hidden], [true, true], 'the bottom reached without the reader pins too');
});

test('the scroll event of its own write, late: the column grew meanwhile, and the pin stays', () => {
  const r = rig();
  r.box.height = 700;
  r.pin.applyPin();
  assert.deepEqual([r.t.scrollTop, r.st.pinWrite], [600, 600]);
  r.box.height = 1000;
  r.pin.noteScrollIntent();
  r.pin.updatePinFromScroll();
  assert.deepEqual([r.st.pinned, r.t.scrollTop], [true, 900]);
});

test('applyPin writes only when the end moved, only while the page shows, and puts a reader back in their place once', () => {
  const r = rig();
  r.pin.applyPin(); r.pin.applyPin();
  assert.equal(r.box.writes, 0, 'at the end already');
  r.st.open = false; r.box.height = 900;
  r.pin.applyPin();
  assert.equal(r.box.writes, 0, 'a hidden page measures nothing');
  Object.assign(r.st, { open: true, pinned: false, restoreTop: 120 });
  r.box.client = 0; r.pin.applyPin(); r.box.client = 100;
  assert.deepEqual([r.box.writes, r.st.restoreTop], [0, 120], 'a page not laid out yet cannot scroll: the place is kept for the next one');
  r.pin.applyPin();
  assert.deepEqual([r.t.scrollTop, r.st.restoreTop, r.st.scrollSeen, r.jump.hidden], [120, null, 120, false]);
});

test('a fold keeps the pressed control where it is, and the pin follows the new height', () => {
  const r = rig(); const b = page.$('#b'); let at = 50;
  b.getBoundingClientRect = () => ({ top: at });
  r.pin.keepInPlace(b, () => { r.box.height = 900; });
  assert.deepEqual([r.st.pinned, r.t.scrollTop, r.jump.hidden], [false, 400, false], 'opened past the end: the pin lets go');
  r.pin.keepInPlace(b, () => { r.box.height = 500; at = 40; });
  assert.deepEqual([r.st.pinned, r.t.scrollTop, r.st.scrollSeen], [true, 390, 390], 'the control moved 10px up: the scroll follows it');
});

test('Jump to latest pins again; destroy takes every listener off, and one chat page never moves another', () => {
  const r = rig();
  const onDoc = page.listeners(page.document); const onWin = page.listeners(page.window);
  const other = createScrollPin(page.deps({ doc: page.document, win: page.window, now: () => 0, st: {}, el: {} }).deps);
  r.pin.listen();
  assert.deepEqual([onDoc(), onWin()], [3, 1]);
  other.onScrollPress();
  r.scrolled(200);
  assert.equal(r.st.pinned, true, 'the press was the other page’s');
  r.pin.onScrollPress();
  r.scrolled(200);
  page.window.dispatchEvent(new page.window.Event('blur'));
  r.clock.now += 700;
  r.pin.jumpToLatest();
  assert.deepEqual([r.st.pinned, r.t.scrollTop, r.jump.hidden], [true, 400, true]);
  r.scrolled(200);
  assert.equal(r.st.pinned, true, 'the window lost the focus: the press ended there');
  r.pin.destroy();
  assert.deepEqual([onDoc(), onWin()], [0, 0]);
});
