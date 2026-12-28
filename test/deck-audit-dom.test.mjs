import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { checkRows } from './helpers/rows.mjs';

const require = createRequire(import.meta.url);
const DeckAudit = require('../assets/deck-kit/deck-audit.js');

function stage(...sections) {
  const dom = new JSDOM(
    `<!doctype html><body><deck-stage width="1920" height="1080" noscale>${sections.join('')}</deck-stage></body>`,
    { url: 'http://localhost/proof.html' },
  );
  const { window } = dom;
  for (const el of window.document.querySelectorAll('[data-r]')) {
    const [left, top, width, height] = el.getAttribute('data-r').split(',').map(Number);
    el.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
    const scroll = el.getAttribute('data-scroll');
    const [sw, cw] = scroll ? scroll.split(',').map(Number) : [Math.round(width), Math.round(width)];
    Object.defineProperty(el, 'scrollWidth', { value: sw, configurable: true });
    Object.defineProperty(el, 'clientWidth', { value: cw, configurable: true });
  }
  const makeRange = window.document.createRange.bind(window.document);
  window.document.createRange = () => {
    const range = makeRange();
    const select = range.selectNodeContents.bind(range);
    range.selectNodeContents = (node) => { range.__node = node; return select(node); };
    range.getClientRects = () => {
      const el = range.__node && range.__node.parentElement;
      const tr = el && el.getAttribute('data-tr');
      if (!tr) return [];
      return tr.split(';').map((s) => {
        const [left, top, width, height] = s.split(',').map(Number);
        return { left, top, width, height, right: left + width, bottom: top + height };
      });
    };
    return range;
  };
  return window;
}

const SLIDE_BOX = 'data-r="0,0,1920,1080"';
const checksOf = (slide, check) => slide.issues.filter((i) => i.check === check);

test('geometry: overlaps (positive and negative controls), escapes and clipped', async () => {
  await checkRows([
    { name: 'overlaps: real text-on-text collisions report (line boxes and element-box fallback)', run: async () => {
      await checkRows([
        { name: 'overlaps: two non-nested text boxes landing on each other is a finding', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01">`
            + `<p class="subtitle" data-r="160,820,1600,140" data-tr="160,880,900,60" style="font-size:48px">A subtitle that grew</p>`
            + `<p class="meta" data-r="160,900,1600,60" data-tr="160,900,700,60" style="font-size:48px">March 2026 · internal</p>`
            + `</section>`,
          );
          const [slide] = DeckAudit.run(win.document, win).slides;
          const hits = checksOf(slide, 'overlaps');
          assert.equal(hits.length, 1, JSON.stringify(slide.issues));
          assert.match(hits[0].selector, /p\.subtitle|p\.meta/);
          assert.match(hits[0].detail, /^text overlaps \S+ by \d+×\d+px$/,
            'the detail names the other element and the overlapping area');
        } },
        { name: 'overlaps: body copy genuinely set on top of body copy still reports', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01">`
            + `<p class="subtitle" data-r="160,880,900,60" data-tr="160,880,900,60" style="font-size:48px">A subtitle that grew</p>`
            + `<p class="meta" data-r="160,890,700,60" data-tr="160,890,700,60" style="font-size:48px">March 2026</p>`
            + `</section>`,
          );
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.equal(checksOf(slide, 'overlaps').length, 1, JSON.stringify(slide.issues));
        } },
        { name: 'overlaps: with no line boxes available the element box is the fallback', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01">`
            + `<p class="a" data-r="160,820,900,140">stacked</p>`
            + `<p class="b" data-r="160,900,900,60">on top</p>`
            + `</section>`,
          );
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.equal(checksOf(slide, 'overlaps').length, 1, JSON.stringify(slide.issues));
        } },
      ]);
    } },
    { name: 'overlaps: box-only overlap, display-numeral leading, nested and abutting text are not collisions', run: async () => {
      await checkRows([
        { name: 'overlaps: a folio in the empty corner of a text box is not a collision', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="21">`
            + `<div class="split-cell is-gap" data-r="960,830,800,250" data-tr="1000,840,700,60">A line. It ends at the PR.</div>`
            + `<span class="folio" data-r="1700,1010,38,40" data-tr="1700,1010,38,40">21</span>`
            + `</section>`,
          );
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.deepEqual(checksOf(slide, 'overlaps'), [],
            'a box overlap with no glyph overlap is not a finding');
        } },
        { name: 'overlaps: a display numeral above a title is not a collision', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="05">`
            + `<div class="numeral" data-r="120,80,336,300" data-tr="120,80,336,300" style="font-size:250px">01</div>`
            + `<h2 class="title" data-r="120,350,900,290" data-tr="120,350,900,96" style="font-size:80px">The claim</h2>`
            + `</section>`,
          );
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.deepEqual(checksOf(slide, 'overlaps'), [], JSON.stringify(slide.issues));
        } },
        { name: 'overlaps: nested text and neighbours that merely sit side by side are clean', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01">`
            + `<p class="lead" data-r="160,200,1600,120">four of <strong data-r="400,200,200,120">six</strong> stages</p>`
            + `<div class="col-a" data-r="160,400,780,300">left</div>`
            + `<div class="col-b" data-r="980,400,780,300">right</div>`
            + `</section>`,
          );
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.deepEqual(checksOf(slide, 'overlaps'), [], JSON.stringify(slide.issues));
        } },
      ]);
    } },
    { name: 'live-surface checks still fire: escapes and clipped are unchanged', run: () => {
      const win = stage(
        `<section ${SLIDE_BOX} data-label="01">`
        + `<p class="wide" data-r="160,1000,1900,140">leaves the slide</p>`
        + `<p class="nowrap" data-r="160,200,800,80" data-scroll="1980,800">clipped text</p>`
        + `</section>`,
      );
      const [slide] = DeckAudit.run(win.document, win).slides;
      assert.equal(checksOf(slide, 'escapes').length, 1);
      assert.equal(checksOf(slide, 'clipped').length, 1);
    } },
  ]);
});

function styleAtMeasure(sectionHtml, extra = '') {
  const win = stage(sectionHtml);
  const seen = [];
  for (const sec of win.document.querySelectorAll('deck-stage > section')) {
    const rect = sec.getBoundingClientRect.bind(sec);
    sec.getBoundingClientRect = () => { seen.push(sec.getAttribute('style') || ''); return rect(); };
  }
  DeckAudit.run(win.document, win);
  return { seen, win, extra };
}

test('the audit forces only visibility and restores the author inline style exactly', async () => {
  await checkRows([
    { name: 'forceVisible keeps an author display, but gives display:none block flow', run: async () => {
      await checkRows([
        { name: 'the audit never forces display on a slide that already has layout', run: () => {
          const { seen } = styleAtMeasure(
            `<section ${SLIDE_BOX} data-label="01" style="display:grid;grid-template-columns:1fr 820px">`
            + `<h1 data-r="136,112,700,226">Left</h1><p data-r="900,112,820,280">Right</p></section>`,
          );
          assert.ok(seen.length >= 1);
          for (const style of seen) {
            assert.doesNotMatch(style, /display:\s*block/, 'block flow must not replace the author grid');
            assert.match(style, /display:\s*grid/, 'and the author display is still in force');
            assert.match(style, /visibility:\s*visible/, 'visibility is what actually needed forcing');
          }
        } },
        { name: 'a slide the author really hid still gets block flow, or it cannot be measured', run: () => {
          const { seen } = styleAtMeasure(
            `<section ${SLIDE_BOX} data-label="01" style="display:none">`
            + `<h1 data-r="136,112,700,226">Hidden</h1></section>`,
          );
          assert.match(seen[0], /display:\s*block/, 'display:none has no layout at all — override it');
        } },
      ]);
    } },
    { name: 'the audit restores the author inline style, and adds none where there was none', run: async () => {
      await checkRows([
        { name: 'the audit restores the author inline style instead of deleting it', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01" style="background:rgb(255,255,255)"><h1 data-r="40,40,800,90">One</h1></section>`,
            `<section ${SLIDE_BOX} data-label="02" style="background:rgb(17,17,17)"><h1 data-r="40,40,800,90">Two</h1></section>`,
          );
          DeckAudit.run(win.document, win);
          const [a, b] = win.document.querySelectorAll('deck-stage > section');
          assert.equal(a.getAttribute('style'), 'background:rgb(255,255,255)');
          assert.equal(b.getAttribute('style'), 'background:rgb(17,17,17)');
        } },
        { name: 'a slide with no inline style of its own ends up with none', run: () => {
          const win = stage(`<section ${SLIDE_BOX} data-label="01"><h1 data-r="40,40,800,90">One</h1></section>`);
          DeckAudit.run(win.document, win);
          assert.equal(win.document.querySelector('deck-stage > section').hasAttribute('style'), false);
        } },
      ]);
    } },
  ]);
});

const UNSTYLED_BODY = 'rgba(0, 0, 0, 0)';

test('runAndPublish: waits for fonts, survives absent/hung/rejecting font APIs, clears its timer', async () => {
  await checkRows([
    { name: 'runAndPublish waits for the document fonts before measuring', run: async () => {
      const win = stage(`<section ${SLIDE_BOX} data-label="01"><h1 data-r="40,40,800,90">One</h1></section>`);
      let released = null;
      let measuredBeforeRelease = false;
      win.document.fonts = { ready: new Promise((r) => { released = r; }) };

      const done = DeckAudit.runAndPublish(win.document, win);
      await new Promise((r) => setTimeout(r, 10));
      measuredBeforeRelease = !!win.document.getElementById('deck-audit-report');
      assert.equal(measuredBeforeRelease, false, 'nothing is measured while the fonts are still loading');

      released();
      const report = await done;
      assert.equal(report.slides.length, 1);
      assert.ok(win.document.getElementById('deck-audit-report'), 'and the report is published after');
    } },
    { name: 'runAndPublish still publishes with no font API, a hung font promise or a rejecting one', run: async () => {
      await checkRows([
        { name: 'a document with no font API still publishes', run: async () => {
          const win = stage(`<section ${SLIDE_BOX} data-label="01"><h1 data-r="40,40,800,90">One</h1></section>`);
          delete win.document.fonts;
          const report = await DeckAudit.runAndPublish(win.document, win);
          assert.equal(report.slides.length, 1);
          assert.ok(win.document.getElementById('deck-audit-report'));
        } },
        { name: 'a font promise that never settles cannot hang the audit forever', run: async () => {
          const win = stage(`<section ${SLIDE_BOX} data-label="01"><h1 data-r="40,40,800,90">One</h1></section>`);
          win.document.fonts = { ready: new Promise(() => {}) };
          const report = await DeckAudit.runAndPublish(win.document, win, { fontTimeoutMs: 20 });
          assert.equal(report.slides.length, 1, 'measured anyway once the timeout elapsed');
        } },
        { name: 'a rejecting font promise still publishes a report', run: async () => {
          const win = stage(`<section ${SLIDE_BOX} data-label="01"><h1 data-r="40,40,800,90">One</h1></section>`);
          win.document.fonts = { ready: Promise.reject(new Error('face 404')) };
          const report = await DeckAudit.runAndPublish(win.document, win, { fontTimeoutMs: 20 });
          assert.equal(report.slides.length, 1, 'measured anyway');
          assert.ok(win.document.getElementById('deck-audit-report'), 'and published');
        } },
      ]);
    } },
    { name: 'fontsReady clears its ceiling timer once the fonts win', run: async () => {
      const win = stage(`<section ${SLIDE_BOX} data-label="01"><h1 data-r="40,40,800,90">One</h1></section>`);
      const live = new Set();
      const realSet = globalThis.setTimeout;
      const realClear = globalThis.clearTimeout;
      globalThis.setTimeout = (fn, ms) => { const t = realSet(fn, ms); live.add(t); return t; };
      globalThis.clearTimeout = (t) => { live.delete(t); return realClear(t); };
      try {
        win.document.fonts = { ready: Promise.resolve() };
        await DeckAudit.runAndPublish(win.document, win, { fontTimeoutMs: 30000 });
        assert.equal(live.size, 0, 'no 30s timer is left pending after the audit returns');
      } finally {
        globalThis.setTimeout = realSet;
        globalThis.clearTimeout = realClear;
      }
    } },
  ]);
});

test('run(): every slide regardless of hash; canvas mismatch and stage errors are reported', async () => {
  await checkRows([
    { name: 'run() measures every slide even when the URL already carries a #N hash', run: () => {
      const win = stage(
        `<section ${SLIDE_BOX} data-label="01"><h1 data-r="40,40,800,90">One</h1></section>`,
        `<section ${SLIDE_BOX} data-label="02"><h1 data-r="40,40,800,90">Two</h1></section>`,
        `<section ${SLIDE_BOX} data-label="03"><h1 data-r="40,40,800,90">Three</h1></section>`,
      );
      win.location.hash = '#1';
      const report = DeckAudit.run(win.document, win);
      assert.equal(report.slideCount, 3);
      assert.equal(report.slides.length, 3, 'every slide is measured, hash or no hash');
      assert.deepEqual(report.slides.map((s) => s.slide), [1, 2, 3]);
      assert.deepEqual(report.slides.map((s) => s.label), ['01', '02', '03']);
    } },
    { name: 'canvasMismatch: another size, a scaled stage and a half-declared canvas report; 1:1 does not', run: async () => {
      await checkRows([
        { name: 'a stage authored at another size is reported, not silently mismeasured', run: () => {
          const dom = new JSDOM(
            '<!doctype html><body><deck-stage width="1280" height="720" noscale>'
            + `<section data-r="0,0,1280,720" data-label="01"><h1 data-r="40,40,600,60">One</h1></section>`
            + '</deck-stage></body>', { url: 'http://localhost/proof.html' },
          );
          for (const el of dom.window.document.querySelectorAll('[data-r]')) {
            const [left, top, width, height] = el.getAttribute('data-r').split(',').map(Number);
            el.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height });
          }
          const report = DeckAudit.run(dom.window.document, dom.window);
          assert.equal(report.canvasMismatch, '1280×720');
          assert.deepEqual(report.canvas, { w: 1920, h: 1080 }, 'and it says what it measured against');
        } },
        { name: 'a scaled stage is reported as a canvas mismatch, not silently mismeasured', run: () => {
          const win = stage(
            `<section data-r="0,0,960,540" data-label="01">`
            + `<h1 data-r="40,40,800,90" style="font-size:72px">Half size</h1>`
            + `</section>`,
          );
          const report = DeckAudit.run(win.document, win);
          assert.ok(report.canvasMismatch, 'the report says the box is not the design box');
          assert.match(report.canvasMismatch, /960/, `names the rendered size: ${report.canvasMismatch}`);
        } },
        { name: 'the shipped 1920x1080 canvas reports no mismatch; a 1:1 stage reports no mismatch', run: () => {
          const win = stage(`<section ${SLIDE_BOX} data-label="01"><h1 data-r="40,40,800,90">One</h1></section>`);
          const report = DeckAudit.run(win.document, win);
          assert.equal(report.canvasMismatch, undefined, 'nothing to report at design size');
        } },
        { name: 'a half-declared canvas is still a mismatch', run: () => {
          const win = stage(`<section data-r="0,0,1280,1080" data-label="01"><h1 data-r="40,40,800,90">One</h1></section>`);
          win.document.querySelector('deck-stage').setAttribute('width', '1280');
          win.document.querySelector('deck-stage').removeAttribute('height');
          const report = DeckAudit.run(win.document, win);
          assert.ok(report.canvasMismatch, 'a declared 1280 width is a mismatch even with no height');
          assert.match(report.canvasMismatch, /1280/, report.canvasMismatch || '(none)');
        } },
      ]);
    } },
    { name: 'no usable deck-stage, or an empty one, is a stageError not a clean run', run: async () => {
      await checkRows([
        { name: 'a page with no usable deck-stage reports that, instead of a clean empty run', run: () => {
          const dom = new JSDOM('<!doctype html><body><main><section>not a deck</section></main></body>',
            { url: 'http://localhost/proof.html' });
          const report = DeckAudit.run(dom.window.document, dom.window);
          assert.equal(report.slideCount, 0);
          assert.ok(report.stageError, 'the report says nothing was measurable');
          assert.match(report.stageError, /deck-stage/, report.stageError || '(none)');
        } },
        { name: 'a deck-stage holding no sections is reported too', run: () => {
          const win = stage('');
          const report = DeckAudit.run(win.document, win);
          assert.ok(report.stageError, 'an empty stage is not a clean deck');
        } },
      ]);
    } },
  ]);
});

test('words and caption bands: live word count rules, caption exclusion and print fit', async () => {
  await checkRows([
    { name: 'a [data-deck-caption] band is excluded from words, legibility and escapes', run: async () => {
      await checkRows([
        { name: 'a [data-deck-caption] band is excluded from the live word count', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="07">`
            + `<h1 data-r="160,160,1600,120">Review is where the loop breaks</h1>`
            + `<p class="lead" data-r="160,320,1600,80">Four of six stages are unowned.</p>`
            + `<div data-deck-caption data-r="160,700,1600,300">`
            + `Anthropic's playbook names six stages of the software lifecycle and worca owns`
            + ` exactly two of them end to end today, which is the whole argument of this deck.`
            + `</div></section>`,
          );
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.equal(slide.words, 12, 'the caption is not live-surface copy');
        } },
        { name: 'a caption subtree is not measured for legibility either', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="07">`
            + `<h1 data-r="160,160,1600,120" style="font-size:72px">Title</h1>`
            + `<div data-deck-caption data-r="160,700,1600,300" style="font-size:20px">`
            + `<p data-r="160,700,1600,140" style="font-size:20px">Small print copy.</p></div>`
            + `</section>`,
          );
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.deepEqual(checksOf(slide, 'small'), [], 'the caption does not trip the 20px floor');
          assert.deepEqual(checksOf(slide, 'body'), [], 'the caption does not trip the 36px body floor');
          assert.equal(slide.minFontPx, 72, 'the smallest LIVE type is the 72px title');
        } },
        { name: 'a caption that escapes the slide box is not an escape either', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="07">`
            + `<h1 data-r="160,160,1600,120">Title</h1>`
            + `<div data-deck-caption data-r="160,1100,1600,400">Overflowing print prose.</div>`
            + `</section>`,
          );
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.deepEqual(checksOf(slide, 'escapes'), [], JSON.stringify(slide.issues));
        } },
      ]);
    } },
    { name: 'word count: sprites excluded, split words not inflated, whitespace and <br> separate', run: async () => {
      await checkRows([
        { name: 'a hidden icon sprite contributes no words either', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01">`
            + `<svg style="display:none"><symbol id="i-gate"><title>gate marker</title></symbol></svg>`
            + `<h1 data-r="160,160,1600,120">Two owned stages</h1></section>`,
          );
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.equal(slide.words, 3, 'the sprite\'s <title> text is not on the slide');
        } },
        { name: 'an inline span splitting a word does not inflate the word count', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01">`
            + `<h1 data-r="40,40,800,90">Every <span>work</span>flow is a loop</h1></section>`,
          );
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.equal(slide.words, 5, 'Every / workflow / is / a / loop');
        } },
        { name: 'words separated by real whitespace across elements still count separately', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01">`
            + `<h1 data-r="40,40,800,90">One <em>two</em> three</h1>`
            + `<p data-r="40,200,800,60">four five</p></section>`,
          );
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.equal(slide.words, 5);
        } },
        { name: 'a <br> separates words rather than fusing them', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01">`
            + `<h1 data-r="40,40,800,90" style="font-size:72px">Ship the deck<br>in one afternoon</h1>`
            + `</section>`,
          );
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.equal(slide.words, 6, '"deck" and "in" are two words, not "deckin"');
        } },
      ]);
    } },
    { name: 'caption band fit: overflow reported, fit and absent are clean', run: async () => {
      await checkRows([
        { name: 'a caption band that will not fit the printed page is reported', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01">`
            + `<h1 data-r="40,40,1600,900" style="font-size:72px">Full slide</h1>`
            + `<div data-deck-caption data-r="40,960,1600,260">The read-alone prose that will not fit.</div>`
            + `</section>`,
          );
          const [slide] = DeckAudit.run(win.document, win).slides;
          const found = slide.issues.filter((i) => i.check === 'caption');
          assert.equal(found.length, 1, `the clipped band is reported: ${JSON.stringify(slide.issues)}`);
          assert.match(found[0].detail, /caption/i, found[0].detail);
        } },
        { name: 'a caption band that fits is not reported', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01">`
            + `<h1 data-r="40,40,1600,300" style="font-size:72px">Short slide</h1>`
            + `<div data-deck-caption data-r="40,400,1600,260">Plenty of room.</div>`
            + `</section>`,
          );
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.deepEqual(slide.issues.filter((i) => i.check === 'caption'), []);
        } },
        { name: 'a deck with no caption band is unaffected', run: () => {
          const win = stage(`<section ${SLIDE_BOX} data-label="01"><h1 data-r="40,40,800,90">One</h1></section>`);
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.deepEqual(slide.issues.filter((i) => i.check === 'caption'), []);
        } },
      ]);
    } },
  ]);
});

test('legibility floors: 20/36px boundaries, wrapped copy, exempt inlines, section-owned text', async () => {
  await checkRows([
    { name: 'the body floor applies to wrapped p/li copy, not to a non-body heading', run: async () => {
      await checkRows([
        { name: 'the body floor applies to copy wrapped inside a p or li', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01">`
            + `<ul data-r="40,200,800,300"><li data-r="40,200,800,60">`
            + `<span data-r="40,200,800,60" style="font-size:32px">Wrapped body copy</span></li></ul>`
            + `<p data-r="40,400,800,60"><em data-r="40,400,800,60" style="font-size:32px">Also wrapped</em></p>`
            + `</section>`,
          );
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.equal(checksOf(slide, 'body').length, 2, JSON.stringify(slide.issues));
        } },
        { name: 'a heading nested in a non-body element is not held to the body floor', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01">`
            + `<div data-r="40,40,800,90"><span data-r="40,40,800,90" style="font-size:36px">Kicker</span></div>`
            + `</section>`,
          );
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.deepEqual(checksOf(slide, 'body'), [], 'only p/li/blockquote copy carries the 36px floor');
        } },
      ]);
    } },
    { name: 'text owned directly by the section is measured too', run: () => {
      const win = stage(
        `<section ${SLIDE_BOX} data-label="03" style="font-size:19px;color:rgb(250,250,250)">`
        + `Rough numbers, Q3<h1 data-r="40,200,800,90" style="font-size:72px">Cost</h1></section>`,
      );
      const [slide] = DeckAudit.run(win.document, win).slides;
      assert.equal(checksOf(slide, 'small').length, 1, JSON.stringify(slide.issues));
      assert.match(checksOf(slide, 'small')[0].selector, /^section/);
    } },
    { name: 'a small inline inside body copy is exempt; a wrapper carrying all the copy is not', run: async () => {
      await checkRows([
        { name: 'a small inline inside body copy is not itself body copy', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01">`
            + `<li data-r="40,200,800,60" style="font-size:52px">`
            + `<span data-r="40,200,120,30" style="font-size:24px">3 min</span> Read the deck`
            + `</li></section>`,
          );
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.deepEqual(slide.issues.filter((i) => i.check === 'body'), [],
            'the 24px label is a design choice inside 52px copy, not undersized copy');
        } },
        { name: '...but a wrapper that carries ALL the copy still has to meet the floor', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01">`
            + `<li data-r="40,200,800,60"><span data-r="40,200,800,60" style="font-size:32px">Read the deck in one sitting</span></li>`
            + `</section>`,
          );
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.equal(slide.issues.filter((i) => i.check === 'body').length, 1,
            '32px copy in a span wrapper is still 32px copy');
        } },
      ]);
    } },
    { name: 'type floors: small 20px and body 36px boundaries', run: async () => {
      await checkRows([
        { name: 'the small floor is 20px: 20px passes, 19px reports', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01">`
            + `<p data-r="40,200,800,30"><span data-r="40,200,800,30" style="font-size:20px">At the floor</span></p>`
            + `</section>`,
            `<section ${SLIDE_BOX} data-label="02">`
            + `<p data-r="40,200,800,30"><span data-r="40,200,800,30" style="font-size:19px">Under it</span></p>`
            + `</section>`,
          );
          const [ok, under] = DeckAudit.run(win.document, win).slides;
          assert.deepEqual(checksOf(ok, 'small'), [], '20px is legal now');
          assert.equal(checksOf(under, 'small').length, 1, '19px is not');
          assert.match(checksOf(under, 'small')[0].detail, /floor 20px/);
        } },
        { name: 'the body floor is 36px: 36px passes, 35px reports', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01">`
            + `<p data-r="40,200,800,50"><span data-r="40,200,800,50" style="font-size:36px">At the floor</span></p>`
            + `</section>`,
            `<section ${SLIDE_BOX} data-label="02">`
            + `<p data-r="40,200,800,50"><span data-r="40,200,800,50" style="font-size:35px">Under it</span></p>`
            + `</section>`,
          );
          const [ok, under] = DeckAudit.run(win.document, win).slides;
          assert.deepEqual(checksOf(ok, 'body'), [], '36px body copy is legal now');
          assert.equal(checksOf(under, 'body').length, 1, '35px is not');
          assert.match(checksOf(under, 'body')[0].detail, /floor 36px/);
        } },
      ]);
    } },
  ]);
});

test('contrast over solid grounds: white-canvas fallback, translucent and host grounds, transparent text, 36/48px pivot', async () => {
  await checkRows([
    { name: 'an unbacked slide is measured against the white canvas; its own ground wins', run: async () => {
      await checkRows([
        { name: 'an unbacked slide is measured against the white canvas, not against black', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01">`
            + `<h1 data-r="40,40,800,90" style="color:rgb(17,17,17);font-size:72px">Dark on the canvas</h1>`
            + `</section>`,
          );
          win.document.body.style.backgroundColor = UNSTYLED_BODY;
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.deepEqual(checksOf(slide, 'contrast'), [], 'dark text on a white canvas is not a contrast failure');
        } },
        { name: 'white text on the white canvas IS a contrast failure', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01">`
            + `<h1 data-r="40,40,800,90" style="color:rgb(255,255,255);font-size:72px">Invisible</h1>`
            + `</section>`,
          );
          win.document.body.style.backgroundColor = UNSTYLED_BODY;
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.equal(checksOf(slide, 'contrast').length, 1, 'white on white must not read as 21:1');
        } },
        { name: 'a slide that paints its own dark ground still wins over the canvas', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01" style="background-color:rgb(17,17,17)">`
            + `<h1 data-r="40,40,800,90" style="color:rgb(255,255,255);font-size:72px">Light on dark</h1>`
            + `</section>`,
          );
          win.document.body.style.backgroundColor = UNSTYLED_BODY;
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.deepEqual(checksOf(slide, 'contrast'), [], JSON.stringify(slide.issues));
        } },
      ]);
    } },
    { name: 'a translucent ground is composited over the canvas; an opaque one is itself', run: async () => {
      await checkRows([
        { name: 'a translucent ground is composited over the canvas, not treated as opaque', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01" style="background-color:rgba(0,0,0,0.45)">`
            + `<p data-r="40,40,800,90" style="color:rgb(255,255,255);font-size:30px">Over a scrim</p>`
            + `</section>`,
          );
          win.document.body.style.backgroundColor = 'rgba(0, 0, 0, 0)';
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.equal(checksOf(slide, 'contrast').length, 1,
            'white on a 45% scrim over white is ~3.4:1 and must be reported');
        } },
        { name: 'a fully opaque ground is still measured as itself', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01" style="background-color:rgb(0,0,0)">`
            + `<p data-r="40,40,800,90" style="color:rgb(255,255,255);font-size:30px">On real black</p>`
            + `</section>`,
          );
          win.document.body.style.backgroundColor = 'rgba(0, 0, 0, 0)';
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.deepEqual(checksOf(slide, 'contrast'), [], 'white on black is 21:1');
        } },
      ]);
    } },
    { name: 'a <deck-stage> host ground never backs a slide; a slide ground still wins', run: async () => {
      await checkRows([
        { name: 'a dark <deck-stage> ground is behind the shadow canvas and never backs a slide', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01">`
            + `<h1 data-r="40,40,800,90" style="color:rgb(255,255,255);font-size:72px">Invisible</h1>`
            + `</section>`,
          );
          win.document.body.style.backgroundColor = UNSTYLED_BODY;
          win.document.querySelector('deck-stage').style.backgroundColor = 'rgb(20,20,25)';
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.equal(checksOf(slide, 'contrast').length, 1,
            'white text is measured against the white canvas, not the host ground');
        } },
        { name: '...and a slide that paints its own ground is unaffected by the host', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01" style="background-color:rgb(17,17,17)">`
            + `<h1 data-r="40,40,800,90" style="color:rgb(255,255,255);font-size:72px">Light on dark</h1>`
            + `</section>`,
          );
          win.document.body.style.backgroundColor = UNSTYLED_BODY;
          win.document.querySelector('deck-stage').style.backgroundColor = 'rgb(255,255,255)';
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.deepEqual(checksOf(slide, 'contrast'), [], 'the slide ground wins, as before');
        } },
      ]);
    } },
    { name: 'transparent text: gradient-clipped is clean, unpainted is reported', run: async () => {
      await checkRows([
        { name: 'a gradient-clipped headline is not a 1.00:1 contrast failure', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01" style="background-color:rgb(255,255,255)">`
            + `<h1 data-r="40,40,800,90" style="font-size:72px;color:transparent;`
            + `background-image:linear-gradient(90deg,rgb(255,0,0),rgb(0,0,255))">Gradient</h1>`
            + `</section>`,
          );
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.deepEqual(checksOf(slide, 'contrast'), [],
            'a ratio needs two colours; text painted by its own background has one');
        } },
        { name: 'transparent text with no background painting it is still reported', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01" style="background-color:rgb(255,255,255)">`
            + `<h1 data-r="40,40,800,90" style="font-size:72px;color:transparent">Invisible</h1>`
            + `</section>`,
          );
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.equal(checksOf(slide, 'contrast').length, 1, 'genuinely unpainted text is a finding');
        } },
      ]);
    } },
    { name: 'contrast pivot: 36px keeps 4.5:1, 48px gets 3:1', run: async () => {
      await checkRows([
        { name: '36px text keeps the 4.5:1 contrast floor', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01" style="background-color:rgb(255,255,255)">`
            + `<p data-r="40,200,800,50"><span data-r="40,200,800,50" style="font-size:36px;color:rgb(138,138,138)">Mid grey</span></p>`
            + `</section>`,
          );
          win.document.body.style.backgroundColor = UNSTYLED_BODY;
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.equal(checksOf(slide, 'contrast').length, 1, '3.45:1 at 36px must fail the 4.5:1 floor');
          assert.match(checksOf(slide, 'contrast')[0].detail, /floor 4\.5:1/);
        } },
        { name: '48px text gets the relaxed 3:1 floor', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01" style="background-color:rgb(255,255,255)">`
            + `<h1 data-r="40,40,800,60" style="font-size:48px;color:rgb(138,138,138)">Large grey</h1>`
            + `</section>`,
          );
          win.document.body.style.backgroundColor = UNSTYLED_BODY;
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.deepEqual(checksOf(slide, 'contrast'), [], '3.45:1 at 48px clears the 3:1 floor');
        } },
      ]);
    } },
  ]);
});

test('contrast over gradient and image grounds: worst stop decides, unreadable stacks are skipped, layers composite', async () => {
  await checkRows([
    { name: 'gradient grounds: dark is clean for light copy, pale is caught', run: async () => {
      await checkRows([
        { name: 'a dark gradient ground is not a contrast failure for the light copy on it', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01" style="background:linear-gradient(rgb(11,11,15),rgb(26,26,46))">`
            + `<h1 data-r="40,40,800,80" style="font-size:64px;color:rgb(255,255,255)">Title</h1>`
            + `<p data-r="40,200,800,50" style="font-size:36px;color:rgb(255,255,255)">Body copy</p>`
            + `</section>`,
          );
          win.document.body.style.backgroundColor = UNSTYLED_BODY;
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.deepEqual(checksOf(slide, 'contrast'), [], JSON.stringify(slide.issues));
        } },
        { name: 'white copy on a pale gradient is still caught', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01" style="background:linear-gradient(rgb(255,255,255),rgb(244,244,244))">`
            + `<h1 data-r="40,40,800,80" style="font-size:64px;color:rgb(255,255,255)">Title</h1>`
            + `</section>`,
          );
          win.document.body.style.backgroundColor = UNSTYLED_BODY;
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.equal(checksOf(slide, 'contrast').length, 1, 'white on a white-ish wash must not pass');
        } },
      ]);
    } },
    { name: 'unmeasurable grounds (url photo, url() svg colour, gradient over photo, oklch) are skipped, never failed', run: async () => {
      await checkRows([
        { name: 'an unreadable image ground is not reported as a contrast failure', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01" style="background:url(hero.jpg)">`
            + `<h1 data-r="40,40,800,80" style="font-size:64px;color:rgb(255,255,255)">Title</h1>`
            + `</section>`,
          );
          win.document.body.style.backgroundColor = UNSTYLED_BODY;
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.deepEqual(checksOf(slide, 'contrast'), [], JSON.stringify(slide.issues));
        } },
        { name: 'a colour inside a url() is not mistaken for the ground', run: () => {
          const svg = `url("data:image/svg+xml,%3Csvg%3E%3Cpath fill='rgb(250,250,250)'/%3E%3C/svg%3E")`;
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01" style="background-color:rgb(11,11,15);background-image:${svg}">`
            + `<h1 data-r="40,40,800,80" style="font-size:60px;color:rgb(255,255,255)">Title</h1>`
            + `</section>`,
          );
          win.document.body.style.backgroundColor = UNSTYLED_BODY;
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.deepEqual(checksOf(slide, 'contrast'), [], JSON.stringify(slide.issues));
        } },
        { name: 'a gradient layered on a photo is still unmeasurable', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01" style="background-image:linear-gradient(rgba(0,0,0,.7),rgba(0,0,0,0)),url(hero.jpg)">`
            + `<h1 data-r="40,40,800,80" style="font-size:60px;color:rgb(20,20,20)">Title</h1>`
            + `</section>`,
          );
          win.document.body.style.backgroundColor = UNSTYLED_BODY;
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.deepEqual(checksOf(slide, 'contrast'), [], JSON.stringify(slide.issues));
        } },
        { name: 'a ground in a colour space we cannot read is skipped, not failed', run: () => {
          const win = stage(
            `<section ${SLIDE_BOX} data-label="01" style="background-color:oklch(0.15 0.02 260)">`
            + `<h1 data-r="40,40,800,80" style="font-size:60px;color:rgb(255,255,255)">Title</h1>`
            + `<p data-r="40,200,800,50" style="font-size:36px;color:rgb(255,255,255)">Body copy</p>`
            + `</section>`,
          );
          win.document.body.style.backgroundColor = UNSTYLED_BODY;
          const [slide] = DeckAudit.run(win.document, win).slides;
          assert.deepEqual(checksOf(slide, 'contrast'), [], JSON.stringify(slide.issues));
        } },
      ]);
    } },
    { name: 'a translucent gradient stop is composited, not read as solid', run: () => {
      const win = stage(
        `<section ${SLIDE_BOX} data-label="01" style="background-color:rgb(255,255,255);background-image:linear-gradient(rgba(0,0,0,0),rgba(0,0,0,0.6))">`
        + `<h1 data-r="40,40,800,80" style="font-size:60px;color:rgb(255,255,255)">Title</h1>`
        + `</section>`,
      );
      win.document.body.style.backgroundColor = UNSTYLED_BODY;
      const [slide] = DeckAudit.run(win.document, win).slides;
      assert.equal(checksOf(slide, 'contrast').length, 1, 'white on the transparent end must be caught');
    } },
    { name: 'a gradient with one unreadable stop is skipped, never partially measured', run: () => {
      const partial = (ground) => {
        const win = stage(
          `<section ${SLIDE_BOX} data-label="01" style="background-image:${ground}">`
          + `<h1 data-r="40,40,800,80" style="font-size:60px;color:rgb(255,255,255)">Title</h1>`
          + `</section>`,
        );
        win.document.body.style.backgroundColor = UNSTYLED_BODY;
        return checksOf(DeckAudit.run(win.document, win).slides[0], 'contrast');
      };
      assert.equal(partial('linear-gradient(rgb(11,11,15),rgb(250,250,250))').length, 1,
        'the readable pale end must still be caught');
      assert.deepEqual(partial('linear-gradient(rgb(11,11,15),oklch(0.98 0.01 250))'), []);
      assert.deepEqual(partial('linear-gradient(rgb(11,11,15),color-mix(in srgb, white 90%, blue))'), []);
    } },
    { name: 'gradient heads, colour hints and a none layer stay measurable', run: () => {
      const clean = (ground) => {
        const win = stage(
          `<section ${SLIDE_BOX} data-label="01" style="background-image:${ground}">`
          + `<h1 data-r="40,40,800,80" style="font-size:60px;color:rgb(255,255,255)">Title</h1>`
          + `</section>`,
        );
        win.document.body.style.backgroundColor = UNSTYLED_BODY;
        return checksOf(DeckAudit.run(win.document, win).slides[0], 'contrast');
      };
      for (const g of [
        'linear-gradient(45deg,rgb(11,11,15),rgb(26,26,46))',
        'linear-gradient(rgb(11,11,15),50%,rgb(26,26,46))',
        'radial-gradient(circle at center,rgb(11,11,15),rgb(26,26,46))',
        'none,linear-gradient(rgb(11,11,15),rgb(26,26,46))',
      ]) assert.deepEqual(clean(g), [], `white copy on ${g} is legible and must pass`);
    } },
    { name: 'a sized radial head is geometry, not an unreadable colour', run: () => {
      const check = (ground, color = 'rgb(255,255,255)') => {
        const win = stage(
          `<section ${SLIDE_BOX} data-label="01" style="background-image:${ground}">`
          + `<h1 data-r="40,40,800,80" style="font-size:60px;color:${color}">Title</h1>`
          + `</section>`,
        );
        win.document.body.style.backgroundColor = UNSTYLED_BODY;
        return checksOf(DeckAudit.run(win.document, win).slides[0], 'contrast');
      };
      const PALE = 'rgb(255,255,255),rgb(244,244,244)';
      const DARK = 'rgb(11,11,15),rgb(26,26,46)';
      for (const head of ['circle at center', '50% 50% at 50% 50%', '800px 400px at 20% 0%', 'farthest-corner at 50% 50%']) {
        assert.equal(check(`radial-gradient(${head},${PALE})`).length, 1,
          `white on a pale wash is invisible, whatever the head: ${head}`);
        assert.deepEqual(check(`radial-gradient(${head},${DARK})`), [], `and legible on a dark one: ${head}`);
      }
      assert.deepEqual(check(`conic-gradient(from 45deg at 50% 50%,${DARK})`), []);
    } },
    { name: 'background-image layers composite, top over bottom', run: () => {
      const check = (ground, color = 'rgb(255,255,255)') => {
        const win = stage(
          `<section ${SLIDE_BOX} data-label="01" style="background-image:${ground}">`
          + `<h1 data-r="40,40,800,80" style="font-size:60px;color:${color}">Title</h1>`
          + `</section>`,
        );
        win.document.body.style.backgroundColor = UNSTYLED_BODY;
        return checksOf(DeckAudit.run(win.document, win).slides[0], 'contrast');
      };
      const scrim = (a) => `linear-gradient(rgba(0,0,0,${a}),rgba(0,0,0,${a}))`;
      assert.deepEqual(check(`${scrim('.85')},linear-gradient(rgb(255,255,255),rgb(244,244,244))`), [],
        'a dark scrim over a light wash reads ~14:1 and must not block');
      assert.deepEqual(check(`${scrim('.2')},linear-gradient(rgb(11,11,15),rgb(26,26,46))`), [],
        'a faint scrim over a dark wash reads ~19:1');
      assert.deepEqual(check('linear-gradient(rgb(11,11,15),rgb(26,26,46)),linear-gradient(rgb(255,255,255),rgb(255,255,255))'), [],
        'an OPAQUE top layer hides the layer beneath it entirely');
      assert.equal(check('linear-gradient(rgba(255,255,255,.85),rgba(255,255,255,.85)),linear-gradient(rgb(11,11,15),rgb(26,26,46))').length, 1,
        'a pale scrim over a dark wash must still be caught');
    } },
  ]);
});
