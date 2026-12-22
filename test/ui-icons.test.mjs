// test/ui-icons.test.mjs — the one stroke icon set (ui/public/icons.mjs) and the chat home's re-export.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { ICONS, icon, iconSvg, strokeSvg } from '../ui/public/icons.mjs';
import { HOME_ICONS, homeIcon } from '../ui/public/chat/home-icons.mjs';

test('every icon is a 2px round-capped stroke on a 24x24 box, aria-hidden', () => {
  for (const name of Object.keys(ICONS)) {
    const svg = iconSvg(name, 14);
    assert.match(svg, /viewBox="0 0 24 24"[^>]*stroke-width="2"[^>]*stroke-linecap="round"[^>]*aria-hidden="true"/, name);
    assert.match(svg, /width="14" height="14"/, name);
    assert.match(svg, /<(?:path|circle|rect) /, name);   // `more` is three filled dots
  }
});

test('the set has the replacements for the removed glyphs', () => {
  for (const name of ['x', 'more', 'check', 'chevron', 'chevron-left', 'chevron-down', 'chevron-up', 'play', 'plus', 'pause', 'arrow-up',
    'arrow-down', 'copy', 'refresh']) assert.ok(Object.hasOwn(ICONS, name), name);
});

test('the set has the run-state symbols and the PR state icons (runs redesign §2.1, §2.1a)', () => {
  for (const name of ['question', 'alert', 'pull-request', 'pull-request-draft', 'pull-request-closed', 'merge']) {
    assert.ok(Object.hasOwn(ICONS, name), name);
  }
});

test('the set has a pencil (a part\'s Change button), drawn with paths only and unlike the other glyphs', () => {
  assert.ok(Object.hasOwn(ICONS, 'pencil'), 'pencil');
  assert.match(ICONS.pencil, /^(?:<path d="[^"]+"(?:><\/path>|\s*\/>))+$/);
  assert.deepEqual(Object.keys(ICONS).filter((n) => n !== 'pencil' && ICONS[n] === ICONS.pencil), []);
});

test('warning is the canvas\'s triangle (run page restyle C14): three paths, unlike every other glyph, not the last key', () => {
  assert.equal(ICONS.warning, '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"></path><path d="M12 9v4"></path>'
    + '<path d="M12 17h.01"></path>');
  assert.deepEqual(Object.keys(ICONS).filter((n) => n !== 'warning' && ICONS[n] === ICONS.warning), []);
  assert.notEqual(Object.keys(ICONS).at(-1), 'warning');
});

test('stepped-out is the walking person (the away badge, the away row); away stays the moon', () => {
  assert.match(ICONS['stepped-out'], /^<path d="M14 2\.2a1\.8 1\.8 0 1 1 0 3\.6/);
  assert.equal((ICONS['stepped-out'].match(/<path /g) || []).length, 5);
  assert.match(ICONS.away, /^<path d="M19\.5 14\.5A8 8/);
});

test('an unknown or inherited name renders an empty box, as homeIcon did', () => {
  for (const name of ['nope', 'constructor']) assert.doesNotMatch(iconSvg(name), /<path/, name);
});

test('icon and iconSvg take a size or an options bag: the stroke and the fill change, the drawing does not', () => {
  const doc = new JSDOM('<body></body>').window.document;
  assert.equal(iconSvg('x', { size: 14 }), iconSvg('x', 14), 'a bag with only a size is the size');
  assert.equal(iconSvg('x', {}), iconSvg('x'), 'an empty bag is the default size and stroke');
  assert.equal(iconSvg('x', { size: 14, stroke: 1.8 }), iconSvg('x', 14).replace('stroke-width="2"', 'stroke-width="1.8"'));
  assert.equal(iconSvg('x', { size: 14, fill: 'currentColor' }), iconSvg('x', 14).replace('fill="none"', 'fill="currentColor"'));
  assert.equal(iconSvg('x', { size: 0 }), iconSvg('x', 16), 'a size that is no size is 16');
  const span = icon(doc, 'x', { size: 13, stroke: 2.2 }, 'my-ic');
  assert.deepEqual([span.className, span.style.width, span.style.height], ['my-ic', '13px', '13px']);
  const svg = span.querySelector('svg');
  assert.deepEqual([svg.getAttribute('width'), svg.getAttribute('stroke-width')], ['13', '2.2']);
  assert.equal(svg.innerHTML, ICONS.x);
});

test('strokeSvg: a bare svg on the same 24x24 box, sized and stroked by its options', () => {
  const doc = new JSDOM('<body></body>').window.document;
  const s = strokeSvg(doc, 'M6 9l6 6 6-6', { size: 13, stroke: 2.2, cls: 'chev' });
  assert.equal(s.namespaceURI, 'http://www.w3.org/2000/svg');
  assert.deepEqual(Object.fromEntries([...s.attributes].map((a) => [a.name, a.value])), { class: 'chev', width: '13', height: '13',
    viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.2', 'stroke-linecap': 'round',
    'stroke-linejoin': 'round', 'aria-hidden': 'true' });
  assert.equal(s.innerHTML, '<path d="M6 9l6 6 6-6"></path>');
  assert.equal(s.firstChild.namespaceURI, s.namespaceURI);
  const plain = strokeSvg(doc, 'M0 0h1');
  assert.equal(plain.getAttribute('stroke-width'), '2');
  for (const none of ['width', 'height', 'class']) assert.equal(plain.hasAttribute(none), false, `${none}: the stylesheet decides`);
});

test('strokeSvg: a shape is an icon name, a path or a list of them, in order; a text is never markup', () => {
  const doc = new JSDOM('<body></body>').window.document;
  assert.equal(strokeSvg(doc, 'x').innerHTML, ICONS.x, 'a name draws the set\'s icon');
  assert.equal(strokeSvg(doc, ['M0 0h1', 'more', 'M0 1h1']).innerHTML, `<path d="M0 0h1"></path>${ICONS.more}<path d="M0 1h1"></path>`);
  assert.equal(strokeSvg(doc, []).childNodes.length, 0, 'an empty list is the frame alone');
  const odd = strokeSvg(doc, '"><b>x</b>');
  assert.equal(odd.childElementCount, 1);
  assert.equal(odd.firstChild.getAttribute('d'), '"><b>x</b>');
  assert.equal(strokeSvg(doc, 'constructor').firstChild.getAttribute('d'), 'constructor', 'an inherited name is no icon');
});

test('home-icons is the same set; homeIcon keeps its sized, aria-hidden chat-ic span', () => {
  const doc = new JSDOM('<body></body>').window.document;
  assert.equal(HOME_ICONS, ICONS);
  const span = homeIcon(doc, 'run', 16);
  assert.equal(span.className, 'chat-ic');
  assert.equal(span.getAttribute('aria-hidden'), 'true');
  assert.equal(span.style.width, '16px');
  assert.equal(span.querySelector('svg').getAttribute('stroke-width'), '2');
  assert.equal(icon(doc, 'x', 12).className, 'ic');
});

test('the set has the Marketplace glyphs (marketplace CONTRACT §3.2); cube is the model cube; script stays the code glyph (L20)', () => {
  for (const name of ['search', 'key', 'external', 'git', 'folder', 'link', 'shield', 'pulse', 'gear', 'trash', 'spinner', 'bag',
    'tray', 'chat', 'plug', 'cube', 'agent', 'skill', 'layers', 'none']) assert.ok(Object.hasOwn(ICONS, name), name);
  assert.equal(ICONS.cube, ICONS.model);
  assert.equal(ICONS.script, '<path d="M8.5 8 4.5 12l4 4M15.5 8l4 4-4 4M13.5 5.5l-3 13"></path>');
  assert.equal(ICONS.none, '<rect x="5" y="5" width="14" height="14" rx="3" stroke-dasharray="3 3"></rect>');
  assert.equal(ICONS.tray, '<path d="M4 13h4l1.5 2.5h5L16 13h4"></path><path d="M5.5 5h13L21 13v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5z"></path>');
  assert.equal(ICONS.bag, '<path d="M5 8h14l-1.2 12H6.2L5 8z"></path><path d="M9 10V6.5a3 3 0 0 1 6 0V10"></path>');
});

test('R-arch-6: scale (Compliance) and person (no role) are in the set, as the mock draws them, 24x24 strokes', () => {
  assert.equal(ICONS.scale, '<path d="M12 4v16M8 20h8M5 7h14"></path><path d="M5 7l-2.5 6a2.6 2.6 0 0 0 5 0zM19 7l-2.5 6a2.6 2.6 0 0 0 5 0z"></path>');
  assert.equal(ICONS.person, '<circle cx="12" cy="8" r="3.5"></circle><path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5"></path>');
  const doc = new JSDOM('<body></body>').window.document;
  for (const name of ['scale', 'person']) {
    const svg = icon(doc, name, 14).querySelector('svg');
    assert.equal(svg.getAttribute('viewBox'), '0 0 24 24', name);
    assert.equal(svg.getAttribute('stroke-width'), '2', name);
    assert.equal(svg.getAttribute('stroke-linecap'), 'round', name);
    assert.ok(svg.childElementCount > 0, name);
  }
});

test('no icon key is written twice (a later one would silently replace the earlier glyph)', () => {
  const src = readFileSync(new URL('../ui/public/icons.mjs', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('export const ICONS = Object.freeze({'), src.indexOf('});', src.indexOf('export const ICONS')));
  const keys = [...body.matchAll(/^ {2}(?:'([\w-]+)'|(\w+)):/gm)].map((m) => m[1] || m[2]);
  assert.ok(keys.length > 20);
  assert.deepEqual(keys.filter((k, i) => keys.indexOf(k) !== i), []);
});

test('target, book-open and file-check exist, are unique, and briefcase/cloud stay last', () => {
  const keys = Object.keys(ICONS);
  assert.deepEqual(keys.slice(-2), ['briefcase', 'cloud']);
  for (const name of ['target', 'book-open', 'file-check']) assert.ok(Object.hasOwn(ICONS, name), name);
  const others = Object.entries(ICONS).filter(([k]) => !['target', 'book-open', 'file-check'].includes(k)).map(([, v]) => v);
  for (const name of ['target', 'book-open', 'file-check']) assert.ok(!others.includes(ICONS[name]), `${name} draws no other icon`);
  assert.equal(new Set(['target', 'book-open', 'file-check'].map((n) => ICONS[n])).size, 3);
});

test('rotate-ccw is the canvas\'s round glyph (the run status line\'s round chip), unlike refresh', () => {
  assert.equal(ICONS['rotate-ccw'], '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"></path><path d="M3 3v5h5"></path>');
  assert.notEqual(ICONS['rotate-ccw'], ICONS.refresh);
});

test('brain is the run page\'s Memory tab glyph (its More row): the canvas\'s nine paths, unlike every other glyph', () => {
  assert.ok(Object.hasOwn(ICONS, 'brain'), 'brain');
  assert.equal((ICONS.brain.match(/<path d="[^"]+"><\/path>/g) || []).length, 9);
  assert.match(ICONS.brain, /^(?:<path d="[^"]+"><\/path>)+$/);
  assert.deepEqual(Object.keys(ICONS).filter((n) => n !== 'brain' && ICONS[n] === ICONS.brain), []);
});

test('one tag glyph: Settings › Tags uses the same shapes as the tag icon', () => {
  const html = readFileSync(new URL('../ui/public/settings/settings.html', import.meta.url), 'utf8');
  const tab = html.match(/data-tab="tags"[^>]*>(.*?)<\/button>/s)[1];
  assert.ok(tab.includes(ICONS.tag), 'the Tags tab draws ICONS.tag');
});
