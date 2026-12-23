// The Requirements page's shared builders on their own (ui/public/requirements/parts.mjs): the page's menus over a stand-in for
// its open state, and the small rules the page and its dialogs read the same way.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage } from './helpers/fake-host.mjs';
import { createMenus, failingChecks, h, linkOf, menuItem, readRange, scopeId, webHref } from '../ui/public/requirements/parts.mjs';

const page = usePage({ beforeEach, afterEach });

/** Two menus on a page whose open one lives outside the module, as the Requirements page keeps it. */
function menus(open = null) {
  const host = page.body('<main id="host"></main>').querySelector('#host');
  const state = { open };
  const picked = [];
  const { menu, setMenu } = createMenus({ host, openKey: () => state.open, setOpenKey: (key) => { state.open = key; } });
  const trigger = (key) => h('button', { type: 'button', 'data-ui': key }, key);
  const closed = menuItem('Off for now', () => picked.push('off'), { ui: 'mi-off' });
  closed.setAttribute('aria-disabled', 'true');
  host.append(menu('one', trigger('one'), [menuItem('Copy', () => picked.push('copy'), { ui: 'mi-copy' }), closed]),
    menu('two', trigger('two'), [menuItem('Archive', () => picked.push('archive'))], h('p', { class: 'why' }, 'Why not')));
  const shown = () => [...host.querySelectorAll('[role="menu"]')].map((el) => !el.hidden);
  const ui = (key) => host.querySelector(`[data-ui="${key}"]`);
  return { host, state, picked, setMenu, shown, ui };
}

test('a menu opens from its button, one at a time, and says so', () => {
  const { host, state, shown, ui } = menus();
  assert.deepEqual(shown(), [false, false]);
  page.click(ui('one'));
  assert.equal(state.open, 'one');
  assert.deepEqual(shown(), [true, false]);
  assert.equal(ui('one').getAttribute('aria-expanded'), 'true');
  page.click(ui('two'));
  assert.deepEqual(shown(), [false, true], 'the other menu closed');
  assert.equal(host.querySelector('[data-menu-pop]').hidden, false, 'the line under the list shows with it');
  assert.equal(ui('one').getAttribute('aria-expanded'), 'false');
  page.click(ui('two'));
  assert.equal(state.open, null);
  assert.deepEqual(shown(), [false, false]);
  assert.equal(host.querySelector('[data-menu-pop]').hidden, true);
});

test('a choice closes the menu; an item that is off keeps it open', () => {
  const { state, picked, shown, ui } = menus('one');
  assert.deepEqual(shown(), [true, false], 'the menu that was open is drawn open again');
  page.click(ui('mi-off'));
  assert.equal(state.open, 'one');
  page.click(ui('mi-copy'));
  assert.deepEqual([state.open, picked], [null, ['off', 'copy']]);
  assert.deepEqual(shown(), [false, false]);
});

test('Escape closes the open menu and gives the focus back to its button; a closed one lets the key through', () => {
  const { state, ui } = menus('one');
  ui('mi-copy').focus();
  const press = (node) => {
    const e = new page.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    node.dispatchEvent(e);
    return e.defaultPrevented;
  };
  assert.equal(press(ui('mi-copy')), true);
  assert.equal(state.open, null);
  assert.equal(page.document.activeElement, ui('one'));
  assert.equal(press(ui('one')), false, 'nothing is open: the key is for whoever is around it');
});

test('only a web address becomes a link', () => {
  assert.equal(webHref(' https://jira.example/browse/SHOP-1 '), 'https://jira.example/browse/SHOP-1');
  for (const u of ['javascript:alert(1)', 'data:text/html,x', '/browse/SHOP-1', null, 7]) assert.equal(webHref(u), null, String(u));
  assert.equal(linkOf({ export: { link: { key: 'SHOP-1' } } }).key, 'SHOP-1');
  assert.equal(linkOf({ export: null }), null);
});

test('the failing checks: every one that does not pass, or the ones the server names', () => {
  const goal = { key: 'goal', ok: true, label: 'A goal' };
  const criteria = { key: 'criteria', ok: false, label: 'Criteria' };
  const f = { readiness: { checks: [goal, criteria] } };
  assert.deepEqual(failingChecks(f), [criteria]);
  assert.deepEqual(failingChecks(f, ['goal', 'open_questions']), [goal, { key: 'open_questions', ok: false, label: 'Open questions', hint: '' }]);
  assert.deepEqual(failingChecks({}), []);
});

test('what reading the picked files costs: one price, a span, or the first guess', () => {
  assert.equal(readRange(['text', 'text'], { text: 0.05 }), '$0.05');
  assert.equal(readRange(['text', 'image'], { text: 0.05, image: 0.12 }), '$0.05–0.12');
  assert.equal(readRange(['binary'], { text: 0.05 }), '$0.05–0.20');
  assert.equal(scopeId({ scopeType: 'workspace', scopeKey: 'ws:1' }), 'workspace:ws:1');
});
