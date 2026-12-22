// test/ui-dom.test.mjs — the one DOM builder rule of the browser modules (ui/public/dom.mjs): what null, undefined, false,
// true and 0 become as text, as an attribute and as a child, and that a setter given the value already shown writes
// nothing (jsdom, no app).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import * as dom from '../ui/public/dom.mjs';
import * as askDom from '../ui/public/ask/dom.mjs';

const { window } = new JSDOM('<!doctype html><body></body>');
const doc = window.document;
const { h, attrs, hx, svg, button, setText, setAttr, setHidden } = dom;

/** How many DOM writes `fn` makes on `node`: a write of an equal value still counts as one. */
function writes(node, fn) {
  const seen = new window.MutationObserver(() => {});
  seen.observe(node, { attributes: true, childList: true, characterData: true, subtree: true });
  fn();
  const n = seen.takeRecords().length;
  seen.disconnect();
  return n;
}

test('h: the class and the text are optional, 0 is text and markup stays text', () => {
  assert.equal(h(doc, 'p', 'a b', 'hi').outerHTML, '<p class="a b">hi</p>');
  for (const none of [null, undefined, '']) {
    assert.equal(h(doc, 'p', none, none).outerHTML, '<p></p>', `${JSON.stringify(none)} leaves no class and no text`);
  }
  assert.equal(h(doc, 'p', '', 0).textContent, '0');
  assert.equal(h(doc, 'p', '', '<b>x</b>').children.length, 0, 'text is never markup');
});

test('attrs: null, undefined and false are absent, true is an empty value, 0 and the empty string stay', () => {
  const n = attrs(doc.createElement('input'), {
    'data-null': null, 'data-undefined': undefined, 'data-false': false, 'data-true': true, 'data-zero': 0, 'data-empty': '',
  });
  assert.deepEqual([...n.attributes].map((a) => [a.name, a.value]), [['data-true', ''], ['data-zero', '0'], ['data-empty', '']]);
  assert.equal(attrs(n, null), n, 'no map is no change');
});

test('hx: class, text, hidden and disabled are set as properties', () => {
  const b = hx(doc, 'button', { class: 'btn on', text: 'Go', hidden: true, disabled: true, type: 'button' });
  assert.deepEqual([b.className, b.textContent, b.hidden, b.disabled, b.getAttribute('type')], ['btn on', 'Go', true, true, 'button']);
  assert.equal(hx(doc, 'p', { text: 0 }).textContent, '0');
  assert.equal(hx(doc, 'p', { hidden: 'yes' }).outerHTML, '<p hidden=""></p>', 'any truthy value hides');
  // A property no attribute stands for: `disabled` on a <div> must not land as an attribute that does nothing.
  assert.equal(hx(doc, 'div', { disabled: true }).hasAttribute('disabled'), false);
});

test('hx: a null, undefined or false prop leaves no trace; aria-* states are strings', () => {
  for (const none of [null, undefined, false]) {
    const n = hx(doc, 'button', { class: none, text: none, hidden: none, disabled: none, title: none, 'data-x': none, onclick: none });
    assert.equal(n.outerHTML, '<button></button>', String(none));
  }
  assert.equal(hx(doc, 'p').outerHTML, '<p></p>', 'no props');
  assert.equal(hx(doc, 'p', null, 'a').outerHTML, '<p>a</p>', 'null props');
  const t = hx(doc, 'div', { 'aria-expanded': 'false', 'aria-hidden': 'true', 'data-needs-git': true, tabindex: 0 });
  assert.deepEqual([...t.attributes].map((a) => [a.name, a.value]),
    [['aria-expanded', 'false'], ['aria-hidden', 'true'], ['data-needs-git', ''], ['tabindex', '0']]);
});

test('hx: on* binds a function and drops anything else', () => {
  const seen = [];
  const b = hx(doc, 'button', { onclick: () => seen.push('click'), onKeydown: (e) => seen.push(e.key) });
  b.click();
  b.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter' }));
  assert.deepEqual(seen, ['click', 'Enter']);
  assert.equal(b.attributes.length, 0);
  for (const bad of ['alert(1)', true, 0, {}]) {
    assert.equal(hx(doc, 'button', { onclick: bad }).outerHTML, '<button></button>', `${JSON.stringify(bad)} is no handler`);
  }
});

test('hx: null, undefined and false kids are dropped, also inside a list; 0 and text stay', () => {
  const kid = h(doc, 'b', '', 'k');
  const n = hx(doc, 'div', {}, null, undefined, false, 'a', [null, kid, false, undefined, 0], '<i>');
  assert.equal(n.innerHTML, 'a<b>k</b>0&lt;i&gt;');
  assert.equal(n.childNodes.length, 4);
  assert.equal(n.childNodes[1], kid, 'a node goes in as it is');
});

test('svg: an SVG element under the same attribute and kid rule', () => {
  const path = svg(doc, 'path', { d: 'M0 0h1' });
  const s = svg(doc, 'svg', { class: 'ico', width: 16, 'aria-hidden': 'true', fill: null, focusable: false }, path, null, false);
  assert.equal(s.namespaceURI, 'http://www.w3.org/2000/svg');
  assert.equal(path.namespaceURI, s.namespaceURI);
  assert.equal(s.outerHTML, '<svg class="ico" width="16" aria-hidden="true"><path d="M0 0h1"></path></svg>');
  assert.equal(svg(doc, 'g').attributes.length, 0);
});

test('button: btn, then the size, the variant and the extra classes, and always type="button"', () => {
  const cls = (opts) => button(doc, 'Go', opts).className;
  assert.equal(cls({ size: 'sm', variant: 'primary', cls: 'x-save wide' }), 'btn btn-sm btn-primary x-save wide');
  assert.equal(cls({ size: 'lg' }), 'btn btn-lg');
  assert.equal(cls({ variant: 'quiet' }), 'btn btn-quiet');
  assert.equal(cls({ variant: 'danger', cls: 'x' }), 'btn btn-danger x');
  assert.equal(cls({ size: null, variant: '', cls: 'chip on' }), 'chip on', 'with neither a size nor a variant the class goes in as it is');
  assert.equal(button(doc, 'Go').outerHTML, '<button type="button">Go</button>', 'no options: no class at all');
  for (const opts of [{}, { size: 'sm' }, { cls: 'x' }]) assert.equal(button(doc, 'Go', opts).getAttribute('type'), 'button');
});

test('button: the icon goes first, the label is the aria-label, and nothing leaves no trace', () => {
  const glyph = svg(doc, 'svg');
  const b = button(doc, 'Open <b>', { icon: glyph, title: 'Open it', label: 'Open the file' });
  assert.equal(b.firstChild, glyph, 'the ready node itself');
  assert.equal(b.innerHTML, '<svg></svg>Open &lt;b&gt;');
  assert.deepEqual([b.title, b.getAttribute('aria-label')], ['Open it', 'Open the file']);
  for (const none of [null, undefined, '']) {
    assert.equal(button(doc, none, { cls: none, icon: null, title: none, label: none }).outerHTML, '<button type="button"></button>', JSON.stringify(none));
  }
  assert.equal(button(doc, 0).textContent, '0');
  assert.equal(button(doc, null, { icon: svg(doc, 'svg') }).childNodes.length, 1, 'an icon button holds no empty text');
});

test('button: data goes onto the dataset, null and undefined are left out, the empty value stays', () => {
  const b = button(doc, 'Go', { data: { act: 'save', rowId: 7, on: '', off: null, gone: undefined } });
  assert.deepEqual([...b.attributes].map((a) => [a.name, a.value]), [['type', 'button'], ['data-act', 'save'], ['data-row-id', '7'], ['data-on', '']]);
});

test('button: onClick hears a click with its event; without one a click does nothing', () => {
  const seen = [];
  const b = button(doc, 'Go', { onClick: (e) => seen.push(e.type, e.currentTarget === b) });
  b.click();
  assert.deepEqual(seen, ['click', true]);
  button(doc, 'Go', { onClick: null }).click();
});

test('setText: writes a new text once, an unchanged one never; nothing is the empty text', () => {
  const p = h(doc, 'p', '', 'one');
  assert.equal(writes(p, () => setText(p, 'one')), 0);
  assert.ok(writes(p, () => setText(p, 'two')) > 0);
  assert.equal(p.textContent, 'two');
  setText(p, 0);
  assert.equal(p.textContent, '0');
  assert.equal(writes(p, () => setText(p, 0)), 0, 'a number equals its text');
  for (const none of [null, undefined, false]) {
    setText(p, 'x');
    setText(p, none);
    assert.equal(p.textContent, '', String(none));
    assert.equal(writes(p, () => setText(p, none)), 0, `${none} on an empty node`);
  }
});

test('setAttr: the attribute rule, with no write for an equal value and a remove for null', () => {
  const p = doc.createElement('p');
  assert.equal(writes(p, () => setAttr(p, 'title', null)), 0, 'nothing to remove');
  setAttr(p, 'title', 'a');
  assert.equal(p.getAttribute('title'), 'a');
  assert.equal(writes(p, () => setAttr(p, 'title', 'a')), 0);
  setAttr(p, 'tabindex', 0);
  assert.equal(p.getAttribute('tabindex'), '0');
  assert.equal(writes(p, () => setAttr(p, 'tabindex', 0)), 0, 'a number equals its text');
  setAttr(p, 'data-on', true);
  assert.equal(p.getAttribute('data-on'), '');
  assert.equal(writes(p, () => setAttr(p, 'data-on', true)), 0);
  for (const none of [null, undefined, false]) {
    setAttr(p, 'title', 'a');
    setAttr(p, 'title', none);
    assert.equal(p.hasAttribute('title'), false, String(none));
  }
  setAttr(p, 'aria-expanded', 'false');
  assert.equal(p.getAttribute('aria-expanded'), 'false');
});

test('setHidden: writes only a change, and any value counts as true or false', () => {
  const p = doc.createElement('p');
  assert.equal(writes(p, () => setHidden(p, false)), 0);
  assert.equal(writes(p, () => setHidden(p, undefined)), 0);
  setHidden(p, 'yes');
  assert.equal(p.hidden, true);
  assert.equal(writes(p, () => setHidden(p, true)), 0);
  assert.equal(writes(p, () => setHidden(p, 'yes')), 0, 'a truthy value equals the state it set');
  setHidden(p, '');
  assert.equal(p.hidden, false);
});

test('the chat forms share the builder: ask/dom.mjs hands out the same functions', () => {
  assert.equal(askDom.h, dom.h);
  assert.equal(askDom.attrs, dom.attrs);
});
