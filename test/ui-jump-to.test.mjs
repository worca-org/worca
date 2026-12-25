// test/ui-jump-to.test.mjs — landing on one place of a page (ui/public/shell/jump-to.mjs): the place stays where the jump
// brought it while the rest of the page loads, until the person takes over. jsdom has no layout, so a small page model
// gives the boxes their positions, scrolls, and reports sizes the way a browser does. In Chrome itself:
// tools/verify-settings-links-cdp.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { jumpTo, markFound, wentOn } from '../ui/public/shell/jump-to.mjs';

const VIEW = 600;
const TOP = 40;   // where the box begins on the screen
/** A page of three blocks (`above`, `place`, `below`) in a scrolled box. `grow(id, by)` is a part that loaded; `arrive()`
 *  ends a smooth scroll and lets some frames pass, `almost()` stops a pixel before its end, `stall()` leaves it standing
 *  on the way; `scroll(top)` is a scroll nobody announced. A page that shrinks can move by itself: a browser tells of that
 *  scroll before the new sizes (`first`) or after them. */
function page({ above = 1000, place = 200, below = 2000, hash = '#settings/general/place' } = {}) {
  const dom = new JSDOM('<!doctype html><body><button id="opener">x</button><div id="menu"></div><div id="box" style="overflow-y:auto"><section id="view" class="view"><div id="above"></div><div id="place"></div><div id="below"></div></section></div></body>',
    { url: `http://localhost/${hash}` });
  const { window } = dom;
  const doc = window.document;
  const $ = (id) => doc.getElementById(id);
  const box = $('box');
  const size = { above, place, below };
  const total = () => size.above + size.place + size.below;
  const observers = [];   // told of a size only while something is watched
  const watched = () => new Set(observers.flatMap((o) => [...o.on]));
  let fresh = false;    // a browser reports every watched size once by itself, a frame after the watch starts
  let to = null;        // where the smooth scroll under way ends
  let glides = 0;
  let frames = [];
  window.requestAnimationFrame = (fn) => frames.push(fn);
  window.cancelAnimationFrame = (n) => { frames[n - 1] = () => {}; };
  const pass = () => { for (let i = 0; i < 20; i += 1) { const now = frames; frames = []; for (const fn of now) fn(); } };
  window.ResizeObserver = class {
    constructor(fn) { this.tell = fn; this.on = new Set(); observers.push(this); }
    observe(n) { this.on.add(n.id); fresh = true; }
    disconnect() { this.on.clear(); }
  };
  const max = () => Math.max(0, total() - VIEW);
  const clamp = (v) => Math.max(0, Math.min(v, max()));
  const offset = () => size.above;
  let at = 0;
  Object.defineProperty(box, 'scrollTop', { get: () => at, set: (v) => { at = clamp(v); } });   // a smooth scroll under way goes on, as in Chrome
  Object.defineProperty(box, 'scrollHeight', { get: total });
  Object.defineProperty(box, 'clientHeight', { get: () => VIEW });
  box.getBoundingClientRect = () => ({ top: TOP });
  const lay = (n) => {
    const shown = () => size.place > 0 && n.isConnected;
    n.getBoundingClientRect = () => ({ top: shown() ? TOP + offset() - at : 0 });
    n.getClientRects = () => (shown() ? [{}] : []);
    n.scrollIntoView = (o) => { assert.deepEqual(o, { block: 'start', behavior: 'smooth' }); glides += 1; if (shown()) to = clamp(offset()); };
  };
  lay($('place'));
  const say = (...types) => { for (const t of types) box.dispatchEvent(new window.Event(t)); };
  const sized = () => { fresh = false; for (const o of observers) if (o.on.size) o.tell(); };
  return {
    window, doc, $, box, watched,
    get place() { return $('place'); },
    get glides() { return glides; },
    get held() { return watched().size > 0; },
    top: () => offset() - at,
    arrive() { if (fresh) sized(); if (to !== null) { at = to; to = null; say('scroll'); } pass(); },
    stall() { if (fresh) sized(); at = Math.round(to / 3); to = null; say('scroll'); pass(); },
    almost() { if (fresh) sized(); at = to - 1; say('scroll'); },
    grow(id, by, { first = false } = {}) {
      size[id] += by; at = clamp(at);
      if (first) say('scroll');
      sized();
      if (!first) say('scroll');
    },
    /** A repaint: the page is empty for a moment, which ends a scroll under way at its top; then the block is there again. */
    redraw() { const next = doc.createElement('div'); next.id = 'place'; $('place').replaceWith(next); lay(next); at = 0; to = null; say('scroll'); sized(); },
    /** The block is drawn anew and the page's position written back, so nothing but the block itself is another one. */
    swap() { const next = doc.createElement('div'); next.id = 'place'; $('place').replaceWith(next); lay(next); sized(); },
    scroll(top) { at = clamp(top); to = null; say('scroll'); },
    act: (type) => doc.body.dispatchEvent(new window.Event(type, { bubbles: true })),
  };
}
const tick = () => new Promise((r) => { setImmediate(r); });

test('a part that loads above the place after the jump does not push it away, however late it comes', () => {
  const p = page();
  jumpTo(() => p.place);
  p.arrive();
  assert.equal(p.top(), 0);
  const { glides } = p;
  for (const by of [200, 85, -40]) {
    p.grow('above', by);
    assert.equal(p.top(), 0, `${by} px above it`);
  }
  assert.equal(p.glides, glides, 'the place is held at once, not scrolled to again');
});

test('a part that loads while the scroll is still under way: the scroll goes on to where the place is now', () => {
  const p = page();
  jumpTo(() => p.place);
  p.grow('above', 200);
  assert.equal(p.glides, 2, 'turned on the way, not corrected with a jerk at its end');
  p.arrive();
  assert.equal(p.top(), 0);
});

test('a part that loads in the last pixel of the scroll: the scroll that still runs does not win over the new place', () => {
  const p = page();
  jumpTo(() => p.place);
  p.almost();
  p.grow('above', 800);
  p.arrive();
  assert.equal(p.top(), 0);
  p.grow('above', 50);
  assert.equal(p.top(), 0, 'and it is still held');
});

test('a scroll that stops on the way, without a word, is brought to its end', () => {
  const p = page();
  jumpTo(() => p.place);
  p.stall();
  assert.equal(p.top(), 0);
  p.grow('above', 200);
  assert.equal(p.top(), 0, 'and the place is held from there on');
});

test('a repaint in the middle of the scroll that moves nothing leaves the scroll alone', () => {
  const p = page();
  jumpTo(() => p.place);
  p.swap();
  assert.equal(p.glides, 1, 'a second scroll could stop the one under way');
  p.arrive();
  p.grow('above', 200);
  assert.equal(p.top(), 0, 'the new block is held');
});

test('a place that is where it belongs from the start is held too', () => {
  for (const later of [true, false]) {
    const p = page({ above: 0 });
    jumpTo(() => p.place);
    if (later) p.arrive();
    p.grow('above', 200);
    if (!later) p.arrive();
    assert.equal(p.top(), 0, later ? 'later' : 'at once');
  }
});

test('a place near the end of the page rises to the top once the page below it is long enough', () => {
  const p = page({ below: 100 });
  jumpTo(() => p.place);
  p.arrive();
  assert.equal(p.top(), 300, 'the page ends here');
  p.grow('below', 150);
  assert.equal(p.top(), 150);
  p.grow('below', 1000);
  assert.equal(p.top(), 0);
});

test('a page that shrinks and moves by itself is still held, whichever a browser tells of first', () => {
  for (const first of [true, false]) {
    const p = page();
    jumpTo(() => p.place);
    p.arrive();
    p.grow('below', -1900, { first });
    assert.equal(p.top(), 300, 'the page ends here');
    p.grow('below', 1900);
    assert.equal(p.top(), 0);
  }
});

test('a page that grows and moves by itself is still held when a browser tells of the move first', () => {
  const p = page();
  jumpTo(() => p.place);
  p.arrive();
  p.grow('above', 200, { first: true });
  assert.equal(p.top(), 0);
  p.grow('above', 200);
  assert.equal(p.top(), 0);
});

test('a place its interface mode hides moves nothing, and is scrolled to when it shows', () => {
  const p = page({ place: 0 });
  p.box.scrollTop = 500;
  jumpTo(() => p.place);
  p.arrive();
  p.grow('above', 200);
  assert.equal(p.box.scrollTop, 500);
  p.grow('place', 200);
  p.arrive();
  assert.equal(p.top(), 0);
});

test('a place that is hidden after the jump leaves the page where it is', () => {
  const p = page();
  jumpTo(() => p.place);
  p.arrive();
  p.grow('place', -200);
  assert.equal(p.box.scrollTop, 1000);
  p.grow('above', 300);
  p.grow('place', 200);
  assert.equal(p.top(), 0, 'it shows again');
});

test('every block beside the place is watched, so a swap of two sizes is seen too', () => {
  const p = page();
  jumpTo(() => p.place);
  assert.deepEqual(['above', 'below', 'place', 'view'].filter((id) => !p.watched().has(id)), []);
});

test('a box on the way up that scrolls only sideways is passed over', () => {
  const p = page();
  p.$('view').style.overflowY = 'auto';   // what a browser computes for the other axis of `overflow-x: auto`
  jumpTo(() => p.place);
  p.arrive();
  p.grow('above', 200);
  assert.equal(p.top(), 0);
});

test('a page that is too short to scroll at first is held once it is longer', () => {
  const p = page({ above: 100, below: 100 });
  jumpTo(() => p.place);
  p.arrive();
  assert.equal(p.top(), 100, 'all of it is on screen');
  p.grow('above', 1000);
  p.grow('below', 2000);
  assert.equal(p.top(), 0);
});

for (const type of ['wheel', 'touchmove', 'pointerdown', 'keydown']) {
  test(`after a ${type} the page is the person's: what loads later pulls nobody back`, () => {
    for (const before of [false, true]) {
      const p = page();
      jumpTo(() => p.place);
      if (!before) p.arrive();
      const { glides } = p;
      p.act(type);
      p.scroll(300);
      p.grow('above', 200);
      assert.equal(p.box.scrollTop, 300, before ? 'during the scroll' : 'after it');
      assert.equal(p.glides, glides);
      assert.equal(p.held, false, 'nothing is watched any more');
    }
  });
}

test('a modifier key alone is no action on the page', () => {
  for (const key of ['Shift', 'Control', 'Alt', 'Meta']) {
    const p = page();
    jumpTo(() => p.place);
    p.arrive();
    p.doc.body.dispatchEvent(new p.window.KeyboardEvent('keydown', { key, bubbles: true }));
    p.grow('above', 200);
    assert.equal(p.top(), 0, key);
  }
});

test('a scroll with no input event (a dragged scroll bar, a screen reader) ends the hold as well', () => {
  const p = page();
  jumpTo(() => p.place);
  p.arrive();
  p.scroll(300);
  p.grow('above', 200);
  assert.equal(p.box.scrollTop, 300);
});

test('another address ends the hold; the page writing its own address does not', () => {
  const p = page();
  jumpTo(() => p.place);
  p.arrive();
  p.window.dispatchEvent(new p.window.Event('hashchange'));
  p.grow('above', 200);
  assert.equal(p.top(), 0, 'the same address');
  p.window.history.replaceState(null, '', '#runs');
  p.window.dispatchEvent(new p.window.Event('hashchange'));
  p.grow('above', 200);
  assert.equal(p.top(), 200);
});

test('the next jump takes the hold over from the last one', () => {
  const p = page();
  jumpTo(() => p.place);
  p.arrive();
  const next = p.$('below');
  next.scrollIntoView = () => {};
  jumpTo(() => next);
  p.grow('above', 50);
  assert.equal(p.box.scrollTop, 1000, 'the first place is not held any more');
});

test('a place that is drawn anew is held, in the middle of the scroll and after it', () => {
  for (const arrived of [false, true]) {
    const p = page();
    jumpTo(() => p.place);
    if (arrived) p.arrive();
    p.redraw();
    p.arrive();
    assert.equal(p.top(), 0, arrived ? 'after' : 'in the middle');
    p.grow('above', 200);
    p.arrive();
    assert.equal(p.top(), 0);
  }
});

test('a place taken off the page is let go', () => {
  const p = page();
  jumpTo(() => p.place);
  p.arrive();
  p.place.remove();
  p.grow('above', 10);
  assert.equal(p.held, false);
});

const field = (p) => () => p.place.querySelector('input');
const draw = (p, id) => { p.place.innerHTML = `<input id="${id}">`; };

test('the focus waits for the read that fills the place, and the scroll does not', async () => {
  const p = page();
  draw(p, 'a');
  let answer;
  jumpTo(() => p.place, { field: field(p), ready: new Promise((r) => { answer = r; }) });
  assert.equal(p.glides, 1, 'the scroll is under way');
  await tick();
  assert.equal(p.doc.activeElement, p.doc.body, 'nobody types into a form without its values');
  answer();
  await tick();
  assert.equal(p.doc.activeElement.id, 'a');
});

test('a read that fails gives the focus all the same', async () => {
  const p = page();
  draw(p, 'a');
  jumpTo(() => p.place, { field: field(p), ready: Promise.reject(new Error('no answer')) });
  await tick();
  assert.equal(p.doc.activeElement.id, 'a');
});

test('no focus is taken from a person who did something before the read answered', async () => {
  const p = page();
  draw(p, 'a');
  let answer;
  jumpTo(() => p.place, { field: field(p), ready: new Promise((r) => { answer = r; }) });
  p.$('opener').focus();
  p.act('keydown');
  answer();
  await tick();
  assert.equal(p.doc.activeElement.id, 'opener');
});

test('a person went on from a link when they act and another control has the focus by then, or the page was scrolled', () => {
  const went = (...steps) => {
    const p = page();
    draw(p, 'a');
    p.$('opener').focus();
    const away = wentOn(p.doc);
    for (const step of steps) step(p);
    return away();
  };
  const key = (p) => p.act('keydown');
  const toField = (p) => p.$('a').focus();
  assert.equal(went(toField, key), true);
  assert.equal(went(key, toField), true, 'the Tab key acts first');
  assert.equal(went(toField), false, 'the page moved the focus by itself');
  assert.equal(went(key), false, 'the link has the focus still');
  assert.equal(went(key, (p) => p.$('opener').blur()), false, 'a click on nothing');
  const wheel = (p) => p.act('wheel');
  const scroll = (p) => p.scroll(300);
  assert.equal(went(wheel, scroll), true);
  assert.equal(went(wheel), false, 'the page is too short yet to scroll');
  assert.equal(went(scroll), false, 'the page moved by itself');
  assert.equal(went(wheel, (p) => p.$('menu').dispatchEvent(new p.window.Event('scroll'))), false, 'a list beside the page');
  assert.equal(went(toField, (p) => p.doc.body.dispatchEvent(new p.window.KeyboardEvent('keydown', { key: 'Shift', bubbles: true }))), false, 'a modifier alone does nothing');
});

test('a field that is drawn after the jump gets the focus, and so does the one that replaces it', async () => {
  const p = page();
  jumpTo(() => p.place, { field: field(p) });
  assert.equal(p.doc.activeElement, p.doc.body);
  draw(p, 'late');
  await tick();
  assert.equal(p.doc.activeElement.id, 'late');
  draw(p, 'again');
  await tick();
  assert.equal(p.doc.activeElement.id, 'again');
});

test('a field drawn late into a place that was drawn anew gets the focus', async () => {
  const p = page();
  jumpTo(() => p.place, { field: field(p) });
  p.swap();
  draw(p, 'late');
  await tick();
  assert.equal(p.doc.activeElement.id, 'late');
});

test('a focus that went on from the field by itself stays where it is', async () => {
  const p = page();
  draw(p, 'a');
  jumpTo(() => p.place, { field: field(p) });
  p.$('opener').focus();
  draw(p, 'b');
  await tick();
  assert.equal(p.doc.activeElement.id, 'opener');
});

test('a dialog that opened over the page keeps the focus from a field that comes late', async () => {
  const p = page();
  jumpTo(() => p.place, { field: field(p) });
  p.doc.body.insertAdjacentHTML('beforeend', '<div class="viewer-modal"><button id="answer">OK</button></div>');
  p.$('answer').focus();
  draw(p, 'late');
  await tick();
  assert.equal(p.doc.activeElement.id, 'answer');
});

test('a found place is highlighted for 3 s, and a repeat pick starts the 3 s again', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = page();
  const lit = () => p.place.classList.contains('is-found');
  markFound(() => p.place);
  t.mock.timers.tick(2000);
  markFound(() => p.place);
  t.mock.timers.tick(2000);
  assert.equal(lit(), true);
  t.mock.timers.tick(1000);
  assert.equal(lit(), false);
  assert.doesNotThrow(() => markFound(() => null), 'a link that names no place lands nowhere');
});

test('the highlight waits for the read that fills the place, and does not come once the person went on', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = page();
  const lit = () => p.place.classList.contains('is-found');
  const read = () => { let end; const ready = new Promise((ok, no) => { end = { ok, no }; }); return { ready, ...end }; };
  const settled = async () => { for (let i = 0; i < 4; i += 1) await null; };
  for (const how of ['ok', 'no']) {
    const slow = read();
    markFound(() => p.place, { ready: slow.ready });
    t.mock.timers.tick(5000);
    assert.equal(lit(), false, 'still loading');
    p.swap();
    slow[how]();
    await settled();
    assert.equal(lit(), true, `${how}: the place as it is drawn now`);
    t.mock.timers.tick(3000);
    assert.equal(lit(), false);
  }
  for (const [what, leave] of [['another jump', () => jumpTo(() => p.place)], ['another address', () => { p.window.location.hash = '#runs'; }]]) {
    const slow = read();
    markFound(() => p.place, { ready: slow.ready });
    leave();
    slow.ok();
    await settled();
    assert.equal(lit(), false, `${what} came first`);
  }
});

test('the highlight goes on to the place that is drawn anew, for its own 3 s', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = page();
  const lit = () => p.place.classList.contains('is-found');
  markFound(() => p.place);
  p.swap();
  assert.equal(lit(), true);
  t.mock.timers.tick(3000);
  p.swap();
  assert.equal(lit(), false, 'over is over');
});
