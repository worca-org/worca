// test/ui-shape-work-line.test.mjs — Shaper small runs, slice 7 (G6): the one split line of a working run
// (ui/public/shape/work-line.mjs): lead (run number or title), stage, detail and tail, one line, the detail cut first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const doc = new JSDOM('<!doctype html><body></body>').window.document;
/** The module under test, loaded per test: each test fails on its own while it is missing. */
const load = () => import('../ui/public/shape/work-line.mjs');
const PARTS = ['lead', 'stage', 'detail', 'tail'];
const part = (el, name) => el.querySelectorAll(`.run-work-${name}`);

async function paint(parts, el = doc.createElement('span')) {
  const { paintWorkLine } = await load();
  paintWorkLine(el, parts);
  return el;
}

test('paintWorkLine paints one lead, stage, detail and tail under .run-work-line, keeping the element\'s own classes', async () => {
  const el = doc.createElement('span');
  el.className = 'runs-row-sub';
  await paint({ lead: 'Run 9', stage: 'Review', detail: 'fixing 1 finding', tail: 'worca-cc' }, el);
  assert.ok(el.classList.contains('run-work-line'));
  assert.ok(el.classList.contains('runs-row-sub'));
  for (const name of PARTS) assert.equal(part(el, name).length, 1, name);
  assert.match(part(el, 'lead')[0].textContent, /Run 9/);
  assert.match(part(el, 'stage')[0].textContent, /Review/);
  assert.doesNotMatch(part(el, 'stage')[0].textContent, /fixing|Run 9|worca-cc/);
  assert.match(part(el, 'detail')[0].textContent, /fixing 1 finding/);
  assert.doesNotMatch(part(el, 'detail')[0].textContent, /Review|Run 9|worca-cc/);
  assert.match(part(el, 'tail')[0].textContent, /worca-cc/);
});

test('textContent is the unsplit line and the title holds the whole line, empty parts left out', async () => {
  for (const [parts, line] of [
    [{ lead: 'Run 9', stage: 'Review', detail: 'fixing 1 finding', tail: 'worca-cc' }, 'Run 9 · Review · fixing 1 finding · worca-cc'],
    [{ lead: 'Run 9', stage: 'Review', detail: 'fixing 1 finding' }, 'Run 9 · Review · fixing 1 finding'],
    [{ stage: 'Review', detail: 'fixing 1 finding' }, 'Review · fixing 1 finding'],
    [{ lead: 'Retry logic', stage: 'Build', detail: '' }, 'Retry logic · Build'],
    [{ stage: 'Plan' }, 'Plan'],
  ]) {
    const el = await paint(parts);
    assert.equal(el.textContent, line, JSON.stringify(parts));
    assert.equal(el.getAttribute('title'), line, JSON.stringify(parts));
  }
});

test('a repaint replaces the parts in place', async () => {
  const el = await paint({ lead: 'Run 9', stage: 'Build', detail: 'writing tests', tail: 'worca-cc' });
  await paint({ lead: 'Run 9', stage: 'Review', detail: 'fixing 2 findings', tail: 'worca-cc' }, el);
  for (const name of PARTS) assert.equal(part(el, name).length, 1, name);
  assert.equal(el.textContent, 'Run 9 · Review · fixing 2 findings · worca-cc');
  assert.equal(el.getAttribute('title'), el.textContent);
});

test('R-arch-6: work-line.mjs imports neither runs-list.mjs nor run-status-card.mjs', () => {
  const src = readFileSync(new URL('../ui/public/shape/work-line.mjs', import.meta.url), 'utf8');
  const froms = [...src.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
  for (const f of froms) assert.doesNotMatch(f, /runs-list\.mjs|run-status-card\.mjs/, f);
});

/** The declarations shape-it.css gives one part of a split line: every rule naming run-work that matches it, in order. */
function declsOf(part) {
  const host = doc.createElement('div');
  host.innerHTML = '<span class="run-work-line"><span class="run-work-lead"></span><span class="run-work-stage"></span>'
    + '<span class="run-work-detail"></span><span class="run-work-tail"></span></span>';
  const el = host.querySelector(`.run-work-${part}`);
  const css = readFileSync(new URL('../ui/public/shape/shape-it.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const out = {};
  for (const [, sel, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!sel.includes('run-work') || !el.matches(sel.trim())) continue;
    for (const d of body.split(';')) {
      const at = d.indexOf(':');
      if (at > 0) out[d.slice(0, at).trim()] = d.slice(at + 1).trim();
    }
  }
  return out;
}
const noShrink = (d) => d.flex === 'none' || d['flex-shrink'] === '0' || /^\S+\s+0(\s|$)/.test(d.flex || '');

test('G6 CSS: one line; the stage never shrinks; the detail is cut with an ellipsis', () => {
  const line = declsOf('line');
  assert.equal(line.display, 'flex');
  assert.equal(line['white-space'], 'nowrap');
  assert.match(line['min-width'] || '', /^0/);
  const detail = declsOf('detail');
  assert.equal(detail['text-overflow'], 'ellipsis');
  assert.equal(detail.overflow, 'hidden');
  assert.match(detail['min-width'] || '', /^0/);
  assert.ok(!noShrink(detail), `the detail shrinks: ${JSON.stringify(detail)}`);
  const stage = declsOf('stage');
  assert.ok(noShrink(stage), `the stage word is never cut: ${JSON.stringify(stage)}`);
});
