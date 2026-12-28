import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { checkRows } from './helpers/rows.mjs';

const SRC = readFileSync(fileURLToPath(new URL('../assets/deck-kit/deck-enhance.js', import.meta.url)), 'utf8');
const windows = [];
after(() => { for (const w of windows) w.close(); });

function boot({ hash = '', activeIndex = null, steps = 0, stepsOn = 0 } = {}) {
  const sections = Array.from({ length: 7 }, (_, i) => {
    const active = i === activeIndex ? ' data-deck-active=""' : '';
    const reveals = i === stepsOn && steps
      ? Array.from({ length: steps }, (_, n) => `<p data-step="${n + 1}">r${n + 1}</p>`).join('')
      : '';
    return `<section data-label="0${i + 1}"${active}><h1>S${i + 1}</h1>${reveals}</section>`;
  }).join('');
  const dom = new JSDOM(
    `<!doctype html><body><deck-stage width="1920" height="1080">${sections}</deck-stage></body>`,
    { url: `http://localhost/deck.html${hash}`, runScripts: 'outside-only' },
  );
  windows.push(dom.window);
  dom.window.eval(SRC);
  return dom.window;
}

async function booted(opts) {
  const win = boot(opts);
  for (let i = 0; i < 40 && !win.__deckEnhanceRan; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(win.__deckEnhanceRan, true, 'deck-enhance never booted in the harness');
  return win;
}

const activeLabels = (win) => [...win.document.querySelectorAll('section.is-active')]
  .map((s) => s.getAttribute('data-label'));

test('boot picks the showing slide: active marker, then hash, else slide 1 (incl. out-of-range hash)', async () => {
  const cases = [
    ['boot follows deck-stage\'s own active marker, not slide 1', { hash: '#7', activeIndex: 6 }, ['07'],
      'the stage is on slide 7, so deck-enhance must be too'],
    ['with no marker yet, boot follows the URL hash deck-stage restores from', { hash: '#4' }, ['04']],
    ['a bare load with no hash and no marker still starts on slide 1', undefined, ['01']],
    ['an out-of-range hash falls back to slide 1 rather than nothing', { hash: '#99' }, ['01']],
  ];
  await checkRows(cases.map(([name, opts, want, message]) => ({ name, run: async () => {
    const win = await booted(opts);
    assert.deepEqual(activeLabels(win), want, message);
  } })));
});

test('the step cursor starts on the slide actually showing, not on slide 1', async () => {
  const win = await booted({ hash: '#7', activeIndex: 6, steps: 3 });
  const ev = new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
  win.dispatchEvent(ev);
  const revealed = win.document.querySelectorAll('section[data-label="01"] .step-visible').length;
  assert.equal(revealed, 0, 'no step was revealed on the slide nobody can see');
});

test('a re-broadcast of the same slide index does not rewind its reveals', async () => {
  const win = await booted({ activeIndex: 0, steps: 3 });
  const slide = win.document.querySelectorAll('section')[0];

  win.postMessage({ slideIndexChanged: 0, deckTotal: 7 }, '*');
  await new Promise((r) => setTimeout(r, 10));
  win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  await new Promise((r) => setTimeout(r, 10));
  const revealed = slide.querySelectorAll('[data-step].step-visible').length;
  assert.ok(revealed > 0, `steps revealed to begin with: ${revealed}`);

  win.postMessage({ slideIndexChanged: 0, deckTotal: 7 }, '*');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(slide.querySelectorAll('[data-step].step-visible').length, revealed,
    'an unrelated rail mutation leaves the reveals where they were');
});

test('rail deletes keep the presented slide reveals; the heir of the index starts clean', async () => {
  await checkRows([
    { name: 'deleting another slide leaves the presented slide\'s reveals intact', run: async () => {
      const win = await booted({ activeIndex: 4, steps: 3, stepsOn: 4 });
      const sections = [...win.document.querySelectorAll('section')];
      const presented = sections[4];
      win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      await new Promise((r) => setTimeout(r, 10));
      const revealed = presented.querySelectorAll('[data-step].step-visible').length;
      assert.ok(revealed > 0, `steps revealed to begin with: ${revealed}`);

      sections[1].remove();
      win.postMessage({ slideIndexChanged: 3, deckTotal: 6, deckSkipped: [] }, '*');
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(presented.querySelectorAll('[data-step].step-visible').length, revealed,
        'deleting an unrelated thumbnail rewound the slide being presented');
    } },
    { name: 'the slide that inherits the index starts from nothing', run: async () => {
      const win = await booted({ activeIndex: 4, steps: 3, stepsOn: 4 });
      const sections = [...win.document.querySelectorAll('section')];
      const heir = sections[5];
      heir.innerHTML += '<p data-step="1" class="step-visible">stale</p>';

      sections[4].remove();
      win.postMessage({ slideIndexChanged: 4, deckTotal: 6, deckSkipped: [] }, '*');
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(heir.querySelectorAll('[data-step].step-visible').length, 0,
        'the slide that took the index kept a stale reveal');
    } },
  ]);
});

test('a focused rail thumbnail keeps ArrowUp/ArrowDown for itself', async () => {
  const win = await booted({ activeIndex: 0, steps: 3 });
  const slide = win.document.querySelectorAll('section')[0];

  const loose = win.document.createElement('div');
  win.document.body.appendChild(loose);
  const consumed = loose.dispatchEvent(
    new win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true, composed: true }));
  assert.equal(consumed, false, 'deck-enhance no longer owns ArrowDown off the rail');
  const revealed = slide.querySelectorAll('[data-step].step-visible').length;
  assert.ok(revealed > 0, 'ArrowDown off the rail should have revealed a step');

  const thumb = win.document.createElement('div');
  thumb.className = 'thumb';
  win.document.body.appendChild(thumb);
  const passed = thumb.dispatchEvent(
    new win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true, composed: true }));
  assert.equal(passed, true, 'the rail\'s own navigation key is still swallowed before it arrives');
  assert.equal(slide.querySelectorAll('[data-step].step-visible').length, revealed,
    'walking the rail must not also step the reveals of the slide on screen');
});
