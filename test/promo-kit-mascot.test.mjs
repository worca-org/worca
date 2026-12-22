// The mascot engine (assets/promo-kit/film/mascot.js) and the kit's character check (kit.js), in jsdom.
// The engine draws no creature: the character comes from film/character.js. The sample character
// (test/fixtures/promo-kit/sample-character.js) is a teardrop with no nose, antennae or legs.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { gsapPath } from '../assets/promo-kit/tools/init-film.mjs';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const GSAP = readFileSync(gsapPath(), 'utf8');
const KIT = read('../assets/promo-kit/film/kit.js');
const ENGINE = read('../assets/promo-kit/film/mascot.js');
const SOURCES = { kit: read('../assets/promo-kit/film/character.js'), sample: read('./fixtures/promo-kit/sample-character.js') };
const windows = []; after(() => { for (const w of windows) w.close(); });
const plain = (x) => JSON.parse(JSON.stringify(x));

const TIMES = [0, 1.7, 3.3, 5.9, 6.9, 7.3, 8.2, 9.1, 9.9, 10.2, 10.7, 11.4];
const ANCHORS = ['feet', 'ground', 'prop', 'nose', 'hand', 'tip', 'head', 'eye', 'top', 'center', 'body', 'back', 'front', 'bubble', 'belly', 'hat', 'cart'];
// Every scene action, spread over a 12 s scene. Each uses only SFX names the kit knows, so a violation means a bug.
const SCENE = `F.scene({ id: 's', build(S) {
  const V = Mascot.variants.length ? Mascot.variants : ['plain'];
  window.__ms = V.map((v, i) => S.mascot(v, { x: 300 + i * 500, y: 800, size: 180 }));
  const m = window.__ms[0];
  m.place(0.1, 300, 800).enter(0.2, { from: 'pop' }).expr(0.3, 'happy').look(0.4, 'viewer').blink(0.5).idle(0.6, 1)
    .walk(1.0, { to: [500, 800], dur: 0.8 }).run(1.9, { to: [700, 800], dur: 0.5 }).march(2.5, { to: [800, 800], dur: 0.6 }).sneak(3.2, { to: [900, 800], dur: 0.6 })
    .hop(3.9, { to: [1000, 800] }).jump(4.6).bounce(5.2, { times: 2 }).face(6.4, -1).turn(6.6).wave(6.8, 0.8).point(7.7, { x: 1200, y: 400 }, 0.8)
    .cheer(8.6, 0.9).nod(9.6).shake(10.0).squash(10.4).trip(11.0, { dur: 0.8 });
  const n = window.__ms[1] || window.__ms[0];
  n.enter(0.2, { from: 'pop' }).dizzy(0.6, 1).sleep(1.8, 1).say(3.0, 'hi', { dur: 1 }).bonk(4.2).attention(5.2)
    .prop(6, 'magnifier').use(6.2, 'magnify', { dur: 1 }).prop(7.6, 'clipboard').use(7.8, 'write', { dur: 1 }).hat(9, 'cap').scale(9.2, 1.2, 0.3).hide(10, { pop: true }).show(10.6, { pop: true });
  const o = window.__ms[2] || window.__ms[0];
  o.enter(0.2, { from: 'pop' }).use(1, 'stamp').use(2.2, 'whistle').use(3, 'hammer', { times: 2 }).use(4, 'push').use(5, 'sip').prop(6.5, 'cart').walk(7, { to: [900, 800], dur: 1.2 })
    .prop(8.6, null).ride(9, { path: [[900, 800], [1000, 700], [1100, 800]], dur: 1 }).exit(10.5, { to: 'pop' });
  Mascot.props.forEach((p, i) => o.prop(0.3 + i * 0.01, p));
  Mascot.hats.forEach((h, i) => o.hat(0.3 + i * 0.01, h));
  Mascot.exprs.forEach((e, i) => o.expr(0.3 + i * 0.01, e));
} });`;

/** boot a film page. mascots: true | false | undefined (key absent). character: 'kit' | 'sample' | 'none' | (win) => void. */
function boot({ mascots, character = 'sample', scene = SCENE } = {}) {
  const win = new JSDOM('<!doctype html><html><body><div id="stage"></div></body></html>', { url: 'http://localhost/film/index.html', runScripts: 'outside-only', pretendToBeVisual: true }).window;
  windows.push(win);
  win.FILM_DATA = { layout: { duration: 12, fps: 60, vo: {}, scenes: [{ id: 's', start: 0, end: 12 }] }, vo: {}, plates: {}, ...(mascots === undefined ? {} : { mascots }) };
  win.eval(GSAP); win.eval(KIT); win.eval(ENGINE);
  if (typeof character === 'function') character(win); else if (character !== 'none') win.eval(SOURCES[character]);
  if (scene) win.eval(scene);
  win.F.build();
  return { win, F: win.F, Mascot: win.Mascot };
}
const warns = (F, prefix) => F.violations.filter((v) => v.startsWith(prefix));
const goodDef = (over = {}) => ({
  name: 'blob', box: { w: 50, h: 60, legs: 0 }, variants: { plain: { color: '#888888' } },
  build(ctx) { ctx.S('rect', { x: -25, y: -60, width: 50, height: 60, fill: ctx.color }, ctx.layer('body')); return {}; },
  draw() {},
  points() { return { prop: [25, -30, 0], head: [0, -60], eye: [10, -40], feet: [0, 0] }; },
  ...over,
});

test('every action and anchor runs on another body plan: no nose, antennae or legs, no violation, finite anchors', async () => {
  const { win, F, Mascot } = boot();
  assert.deepEqual(plain(Mascot.variants), ['plain', 'mint', 'plum']);
  for (const t of TIMES) {
    await F.seek(t);
    for (const m of win.__ms) for (const a of ANCHORS) {
      const p = m.anchor(a, t);
      assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), `${m.variant} ${a} at ${t}: ${JSON.stringify(p)}`);
    }
  }
  assert.deepEqual(plain(F.violations), []);
});

test('nose, hand and tip are aliases of prop', async () => {
  const { win, F } = boot();
  for (const t of [0.4, 4.4, 7.9]) {
    await F.seek(t);
    const m = win.__ms[0], prop = m.anchor('prop', t);
    for (const a of ['nose', 'hand', 'tip']) assert.deepEqual(plain(m.anchor(a, t)), plain(prop), a);
    assert.notDeepEqual(plain(m.anchor('head', t)), plain(prop));
  }
});

test('the character is the film\'s own: headwear and props move with its points, not a fixed anatomy', async () => {
  const { win, F } = boot();
  await F.seek(2);
  const m = win.__ms[1];     // mint: beanie + magnifier by default
  const head = m.anchor('head', 2), prop = m.anchor('prop', 2), top = m.anchor('top', 2);
  assert.ok(prop.x > head.x, 'the prop point is in front of the head');
  assert.ok(top.y < m.anchor('feet', 2).y, 'top is above the feet');
  assert.ok(win.document.querySelector('[data-mascot="mint"] svg path'), 'the character drew itself');
});

test('the kit placeholder: grey, flagged, one variant', () => {
  const { Mascot } = boot({ character: 'kit' });
  assert.deepEqual(plain(Mascot.character()), { name: 'placeholder', placeholder: true, variants: ['plain'], source: null });
  assert.ok(Object.isFrozen(Mascot.character()));
  assert.ok(!/worca/i.test(SOURCES.kit), 'the kit placeholder names no product');
});

test('offset() works for every anchor: finite values, and prop differs from head', () => {
  const { win } = boot();
  for (const m of win.__ms) {
    for (const a of ANCHORS) { const o = m.offset(a); assert.ok(Number.isFinite(o.x) && Number.isFinite(o.y), `${m.variant} ${a}: ${JSON.stringify(o)}`); }
    assert.notDeepEqual(plain(m.offset('prop')), plain(m.offset('head')));
  }
});

test('the character\'s own wear and props join the lists, and its head point places a hat', async () => {
  const { win, F, Mascot } = boot({ scene: `F.scene({ id: 's', build(S) { window.__a = S.mascot('plain', { x: 300, y: 800, size: 180 }).hat(0.1, 'bow'); window.__b = S.mascot('plain', { x: 300, y: 800, size: 180 }).hat(0.1, 'cap'); } });` });
  assert.ok(Mascot.hats.includes('bow') && Mascot.hats.includes('cap'));
  assert.ok(Mascot.props.includes('leaf') && Mascot.props.includes('magnifier'));
  await F.seek(1);
  const head = win.__a.anchor('head', 1), bow = win.__a.anchor('hat', 1), cap = win.__b.anchor('hat', 1);
  assert.ok(bow.y < head.y, 'the hat anchor is above the head point');
  assert.ok(cap.y < head.y);
  assert.notEqual(Math.round(bow.y), Math.round(cap.y), 'the hat anchor follows the hat\'s own height');
  assert.ok(Math.abs(head.y - win.__a.anchor('feet', 1).y) > 50, 'the head point is the character\'s (80 tall), not a fixed body');
  assert.deepEqual(plain(F.violations), []);
});

test('the head point of the character moves the head anchor, and an eye point moves where it looks', async () => {
  const mk = (head) => boot({ character: (w) => w.Mascot.register(goodDef({ points() { return { prop: [25, -30, 0], head, eye: [10, -40], feet: [0, 0] }; } })), scene: `F.scene({ id: 's', build(S) { window.__a = S.mascot('plain', { x: 300, y: 800, size: 180 }); } });` });
  const a = mk([0, -60]), b = mk([0, -30]);
  await a.F.seek(0.5); await b.F.seek(0.5);
  assert.ok(a.win.__a.anchor('head', 0.5).y < b.win.__a.anchor('head', 0.5).y);
});

test('an unknown anchor warns and answers the top point', async () => {
  const { win, F } = boot();
  await F.seek(0.5);
  const m = win.__ms[0], top = m.anchor('top', 0.5), odd = m.anchor('nowhere', 0.5);
  assert.deepEqual(plain(odd), plain(top));
  assert.ok(warns(F, 'mascot: unknown anchor').length >= 1, F.violations.join('|'));
});

test('the cart anchor sits in front of the character, and two mascots with no character warn once', async () => {
  const { win, F } = boot();
  await F.seek(0.5);
  const m = win.__ms[0];
  assert.ok(m.anchor('cart', 0.5).x > m.anchor('back', 0.5).x);
  assert.notDeepEqual(plain(m.anchor('cart', 0.5)), plain(m.anchor('top', 0.5)));
  const none = boot({ character: 'none', scene: `F.scene({ id: 's', build(S) { S.mascot('plain', { x: 100, y: 800 }); S.mascot('plain', { x: 400, y: 800 }); } });` });
  assert.equal(none.win.document.querySelectorAll('.mascot').length, 2);
  assert.equal(warns(none.F, 'mascot: no character registered').length, 1);
});

test('a points() that reads f.sway is accepted at register', () => {
  const { Mascot } = boot({ character: 'none', scene: null });
  assert.equal(Mascot.register(goodDef({ points(P, f) { return { prop: [25 + f.sway, -30, 0], head: [0, -60], eye: [10, -40], feet: [0, 0] }; } })), true);
});

const REFUSALS = [
  ['the name is invalid', (d) => { d.name = 'Bad Name'; }],
  ['there is no plain variant', (d) => { d.variants = { other: {} }; }],
  ['a variant name is invalid', (d) => { d.variants.Bad_One = {}; }],
  ['build is not a function', (d) => { d.build = null; }],
  ['draw is not a function', (d) => { d.draw = 3; }],
  ['points is not a function', (d) => { d.points = undefined; }],
  ['box.w is not a number', (d) => { d.box.w = 'wide'; }],
  ['box.h is over 100', (d) => { d.box.h = 101; }],
  ['box.h is zero', (d) => { d.box.h = 0; }],
  ['points has no prop', (d) => { d.points = () => ({ head: [0, 0], eye: [0, 0], feet: [0, 0] }); }],
  ['points has a prop without an angle', (d) => { d.points = () => ({ prop: [1, 2], head: [0, 0], eye: [0, 0], feet: [0, 0] }); }],
  ['points has no head', (d) => { d.points = () => ({ prop: [1, 2, 0], eye: [0, 0], feet: [0, 0] }); }],
  ['points has no eye', (d) => { d.points = () => ({ prop: [1, 2, 0], head: [0, 0], feet: [0, 0] }); }],
  ['points has no feet', (d) => { d.points = () => ({ prop: [1, 2, 0], head: [0, 0], eye: [0, 0], feet: [NaN, 0] }); }],
  ['build throws', (d) => { d.build = () => { throw new Error('boom'); }; }],
  ['points throws', (d) => { d.points = () => { throw new Error('boom'); }; }],
  ['draw throws', (d) => { d.draw = () => { throw new Error('boom'); }; }],
  ['draw throws only in one expression (dizzy)', (d) => { d.draw = (parts, P) => { if (P.spiral > 0.5) throw new Error('boom'); }; }],
  ['points is not finite when the character faces left', (d) => { d.points = (P, f) => ({ prop: [25, -30, f.facing < 0 ? NaN : 0], head: [0, -60], eye: [10, -40], feet: [0, 0] }); }],
  // No expression bends the pointer this far: only the extreme probe poses reach it.
  ['draw throws only at a channel extreme (pointer nA below -30)', (d) => { d.draw = (parts, P) => { if (P.nA < -30) throw new Error('boom'); }; }],
];
for (const [reason, mutate] of REFUSALS) {
  test(`register refuses a character when ${reason}, and changes nothing`, () => {
    const { F, Mascot } = boot({ character: 'none', scene: null });
    const good = goodDef();
    assert.equal(Mascot.register(good), true);
    const before = plain(Mascot.character());
    const bad = goodDef(); mutate(bad);
    assert.equal(Mascot.register(bad), false);
    assert.equal(warns(F, 'mascot-character: film/character.js was refused: ').length, 1, F.violations.join('|'));
    assert.deepEqual(plain(Mascot.character()), before);
    assert.deepEqual(plain(Mascot.variants), ['plain']);
  });
}

test('a registration after any create() is refused, so a page has one character', () => {
  const { win, F, Mascot } = boot({ character: 'none', scene: 'F.scene({ id: "s", build(S) { S.mascot("plain", { x: 100, y: 800 }); } });' });
  assert.equal(Mascot.register(goodDef()), false);
  assert.equal(warns(F, 'mascot-character: film/character.js was refused: registered after a mascot was created').length, 1);
  assert.equal(Mascot.character(), null);
  assert.ok(win.document.querySelector('.mascot'));
});

test('no character: create still works, one warning, character() stays null', async () => {
  const { win, F, Mascot } = boot({ character: 'none' });
  assert.equal(Mascot.character(), null);
  assert.deepEqual(plain(Mascot.variants), []);
  assert.equal(warns(F, 'mascot: no character registered').length, 1);
  await F.seek(3);
  assert.ok(win.__ms[0].anchor('prop', 3).x > 0);
});

test('rendering is a pure function of time: two boots agree, and seek order does not matter', async () => {
  // What is drawn: a hidden group (display none) keeps the attributes of the last frame it was shown on.
  const svgs = (win) => [...win.document.querySelectorAll('.mascot')].map((e) => {
    const c = e.cloneNode(true);
    c.querySelectorAll('[display="none"]').forEach((h) => h.remove());
    return c.outerHTML;
  }).join('\n');
  const a = boot(), b = boot();
  await a.F.seek(3.7); await b.F.seek(5); await b.F.seek(3.7);
  assert.equal(svgs(a.win), svgs(b.win));
  const c = boot();
  await c.F.seek(3.7);
  assert.equal(svgs(c.win), svgs(a.win));
});

// ── the kit's check (step 2) ──
// The check fires only when a scene created a mascot (D13): every row below creates one.
const ONE = 'F.scene({ id: "s", build(S) { S.mascot(Mascot.variants[0] || "plain", { x: 300, y: 800 }); } });';
const CHECK = [
  ['true', { mascots: true, character: 'none' }, [/registered no character/]],
  ['true', { mascots: true, character: 'kit' }, [/kit placeholder/]],
  ['true', { mascots: true, character: 'sample' }, []],
  ['false', { mascots: false, character: 'kit' }, []],
  ['key absent (the demo)', { mascots: undefined, character: 'kit' }, []],
  ['true, registration refused', { mascots: true, character: (w) => w.Mascot.register({ name: 'Bad' }) }, [/was refused: name is invalid/, /registered no character/]],
];
for (const [label, opts, expected] of CHECK) {
  test(`the character check, mascots ${label}, ${typeof opts.character === 'string' ? opts.character : 'a refused character'}: ${expected.length ? 'one violation' : 'none'}`, () => {
    const { F } = boot({ ...opts, scene: ONE });
    const got = warns(F, 'mascot-character: ');
    assert.equal(got.length, expected.length, got.join('|'));
    expected.forEach((re, i) => assert.match(got[i], re));
  });
}

for (const character of ['kit', 'none']) {
  test(`mascots on with no mascot created (none found): no violation, ${character} character`, () => {
    const { F, Mascot } = boot({ mascots: true, character, scene: 'F.scene({ id: "s", build(S) {} });' });
    assert.equal(Mascot.all.length, 0);
    assert.deepEqual(plain(warns(F, 'mascot-character: ')), []);
  });
}

test('source: product, attached and designed are accepted and returned; any other value is refused', () => {
  for (const source of ['product', 'attached', 'designed']) {
    const { Mascot } = boot({ character: 'none', scene: null });
    assert.equal(Mascot.register(goodDef({ source })), true, source);
    assert.equal(Mascot.character().source, source);
  }
  const { Mascot: none } = boot({ character: 'none', scene: null });
  assert.equal(none.register(goodDef()), true);
  assert.equal(none.character().source, null, 'no source: null');
  for (const source of ['owner', '', 7, null]) {
    const { F, Mascot } = boot({ character: 'none', scene: null });
    assert.equal(Mascot.register(goodDef({ source })), false, JSON.stringify(source));
    assert.deepEqual(plain(warns(F, 'mascot-character: ')), ['mascot-character: film/character.js was refused: source is invalid']);
  }
});

for (const tag of ['image', 'feImage', 'foreignObject']) {
  test(`a build that draws <${tag}> is refused: the art is traced as paths`, () => {
    const { F, Mascot } = boot({ character: 'none', scene: null });
    const def = goodDef({ build(ctx) { ctx.S('rect', { width: 5, height: 5 }, ctx.layer('body')); ctx.S(tag, { href: 'x.png' }, ctx.layer('body')); return {}; } });
    assert.equal(Mascot.register(def), false);
    assert.deepEqual(plain(warns(F, 'mascot-character: ')), ['mascot-character: film/character.js was refused: build draws an <image>: trace the art as paths']);
  });
}

test('the prefix is one literal in the kit', () => {
  const { F } = boot({ scene: null });
  assert.equal(F.MASCOT_CHARACTER, 'mascot-character: ');
});

test('the cart anchor is the top centre of the cart as drawn', async () => {
  const { win, F } = boot();
  await F.seek(7.4);
  const o = win.__ms[2];
  const cartG = [...o.el.querySelectorAll('svg > g')].find((g) => g.querySelector('rect[width="36"]'));
  assert.ok(cartG && cartG.getAttribute('display') !== 'none', 'the cart is shown');
  const [a, b, c, d, e, f] = /matrix\(([^)]*)\)/.exec(cartG.getAttribute('transform'))[1].split(/[\s,]+/).map(Number);
  const feet = o.anchor('feet', 7.4), cart = o.anchor('cart', 7.4), k = 180 / 100;
  assert.ok(Math.abs((cart.x - feet.x) / k - (a * 80 + c * -40 + e)) < 0.5, `x: ${(cart.x - feet.x) / k} vs ${a * 80 + c * -40 + e}`);
  assert.ok(Math.abs((cart.y - feet.y) / k - (b * 80 + d * -40 + f)) < 0.5, `y: ${(cart.y - feet.y) / k} vs ${b * 80 + d * -40 + f}`);
});

test("the character's own wear and prop update hooks get the same frame f as draw", async () => {
  const seen = { draw: [], wear: [], prop: [] };
  const def = goodDef({
    draw(parts, P, f) { seen.draw.push(f); },
    wear: { bow: { slot: 'head', build() {}, update(g, P, f) { seen.wear.push(f); } } },
    props: { leaf: { attach: 'prop', build() {}, update(g, P, f, t) { seen.prop.push([f, t]); } } },
  });
  const { F } = boot({ character: (w) => w.Mascot.register(def),
    scene: `F.scene({ id: 's', build(S) { S.mascot('plain', { x: 300, y: 800 }).hat(0, 'bow').prop(0, 'leaf'); } });` });
  seen.draw.length = 0;
  await F.seek(2);
  assert.equal(seen.wear.length, 1); assert.equal(seen.prop.length, 1);
  for (const f of [seen.wear[0], seen.prop[0][0]]) {
    assert.equal(typeof f, 'object');
    assert.deepEqual(plain(f), plain(seen.draw.at(-1)));
    assert.equal(f.hat, 'bow'); assert.equal(f.prop, 'leaf'); assert.ok(Number.isFinite(f.sway));
  }
  assert.equal(seen.prop[0][1], 2);
});

test('face and neck wear update hooks get the same frame f as draw, like head wear', async () => {
  const seen = { draw: [], face: [], neck: [] };
  const def = goodDef({
    draw(parts, P, f) { seen.draw.push(f); },
    wear: {
      specs: { slot: 'face', build() {}, update(g, P, f) { seen.face.push(f); } },
      scarf: { slot: 'neck', build() {}, update(g, P, f) { seen.neck.push(f); } },
    },
  });
  const { F } = boot({ character: (w) => w.Mascot.register(def),
    scene: `F.scene({ id: 's', build(S) { S.mascot('plain', { x: 300, y: 800 }).hat(0, 'specs').hat(0, 'scarf'); } });` });
  seen.draw.length = 0;
  await F.seek(2);
  assert.equal(seen.face.length, 1); assert.equal(seen.neck.length, 1);
  for (const f of [seen.face[0], seen.neck[0]]) {
    assert.equal(typeof f, 'object');
    assert.deepEqual(plain(f), plain(seen.draw.at(-1)));
    assert.equal(f.face, 'specs'); assert.equal(f.neck, 'scarf');
  }
});

test('a draw() that throws mid-film raises one blocking violation and fails the frame', async () => {
  const def = goodDef({ draw(parts, P, f) { if (f.t > 5.5 && f.t < 6.5) throw new Error('late boom'); } });
  const { F } = boot({ character: (w) => w.Mascot.register(def), scene: `F.scene({ id: 's', build(S) { S.mascot('plain', { x: 300, y: 800 }); } });` });
  await F.seek(1);
  assert.equal(warns(F, 'mascot-character: ').length, 0);
  await assert.rejects(async () => F.seek(6), /late boom/);
  const got = warns(F, 'mascot-character: ');
  assert.equal(got.length, 1);
  assert.match(got[0], /draw\(\) throws at t=6.*late boom/);
});

test('a points() that throws mid-film raises one blocking violation and fails the frame', async () => {
  const pts = goodDef().points;
  const def = goodDef({ points(P, f) { if (f.t > 5.5 && f.t < 6.5) throw new Error('late points'); return pts(); } });
  const { F } = boot({ character: (w) => w.Mascot.register(def), scene: `F.scene({ id: 's', build(S) { S.mascot('plain', { x: 300, y: 800 }); } });` });
  await F.seek(1);
  assert.equal(warns(F, 'mascot-character: ').length, 0);
  await assert.rejects(async () => F.seek(6), /late points/);
  const got = warns(F, 'mascot-character: ');
  assert.equal(got.length, 1, got.join('|'));
  assert.match(got[0], /points\(\) throws at t=6.*late points/);
});
