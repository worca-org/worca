import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { checkRows } from './helpers/rows.mjs';

const SRC = readFileSync(fileURLToPath(new URL('../assets/deck-kit/deck-stage.js', import.meta.url)), 'utf8');
const windows = [];
after(() => { for (const w of windows) w.close(); });

async function mount(skips, hash = '') {
  const sections = Array.from({ length: 6 }, (_, i) =>
    `<section data-label="0${i + 1}"${skips.includes(i) ? ' data-deck-skip=""' : ''}>S${i + 1}</section>`).join('');
  const dom = new JSDOM(
    `<!doctype html><body><deck-stage width="1920" height="1080">${sections}</deck-stage></body>`,
    { url: `http://localhost/deck.html${hash}`, runScripts: 'outside-only', pretendToBeVisual: true },
  );
  dom.window.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
  dom.window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  windows.push(dom.window);
  dom.window.eval(SRC);
  for (let i = 0; i < 40; i++) {
    if (dom.window.document.querySelector('section[data-deck-active]')) break;
    await new Promise((r) => setTimeout(r, 5));
  }
  const active = dom.window.document.querySelector('section[data-deck-active]');
  assert.ok(active, 'the stage never marked an active slide');
  return active.getAttribute('data-label');
}

test('mount and deep links land on a live slide (forward, then back; all-skipped clamps)', async () => {
  await checkRows([
    { name: 'mount lands on the first live slide, never on a skipped one', run: async () => {
      assert.equal(await mount([]), '01', 'nothing skipped: slide 1, as before');
      assert.equal(await mount([0]), '02', 'slide 1 skipped');
      assert.equal(await mount([0, 1, 4]), '03', 'a run of skipped slides is walked past');
    } },
    { name: 'a deep link onto a skipped slide moves to a live one', run: async () => {
      assert.equal(await mount([], '#4'), '04', 'an ordinary deep link is untouched');
      assert.equal(await mount([0], '#1'), '02', 'forward off a skipped slide');
      assert.equal(await mount([4], '#5'), '06', 'forward again');
      assert.equal(await mount([5], '#6'), '05', 'back when the tail is skipped');
    } },
    { name: 'a deck with every slide skipped keeps the clamp, rather than nowhere', run: async () => {
      assert.equal(await mount([0, 1, 2, 3, 4, 5]), '01');
    } },
  ]);
});

async function afterMutation(skips, mutate) {
  const sections = Array.from({ length: 4 }, (_, i) =>
    `<section data-label="0${i + 1}"${skips.includes(i) ? ' data-deck-skip=""' : ''}>S${i + 1}</section>`).join('');
  const dom = new JSDOM(
    `<!doctype html><body><deck-stage width="1920" height="1080">${sections}</deck-stage></body>`,
    { url: 'http://localhost/deck.html', runScripts: 'outside-only', pretendToBeVisual: true },
  );
  dom.window.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
  dom.window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  windows.push(dom.window);
  dom.window.eval(SRC);
  for (let i = 0; i < 40; i++) {
    if (dom.window.document.querySelector('section[data-deck-active]')) break;
    await new Promise((r) => setTimeout(r, 5));
  }
  mutate(dom.window.document.querySelector('deck-stage'));
  await new Promise((r) => setTimeout(r, 10));
  const active = dom.window.document.querySelector('section[data-deck-active]');
  assert.ok(active, 'the stage lost its active slide across the mutation');
  return active.getAttribute('data-label');
}

test('deleting a slide never parks the stage on a skipped one', async () => {
  assert.equal(await afterMutation([], (s) => s._deleteSlide(0)), '02',
    'nothing skipped: the next slide, as before');
  assert.equal(await afterMutation([1], (s) => s._deleteSlide(0)), '03',
    'the skipped neighbour is walked past');
  assert.equal(await afterMutation([2, 3], (s) => { s.goTo(1); s._deleteSlide(1); }), '01');
});
