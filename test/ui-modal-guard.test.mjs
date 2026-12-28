import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { guardModal, dialogOpen, typedSince, focusables, trapTab, trapTabKey, openModal, DISCARD_MESSAGE } from '../ui/public/modal-guard.mjs';
import { backdropClick, dragOut, pressEscape, discardPrompt, keepEditing, discardChanges } from './helpers/popups.mjs';
import { checkRows } from './helpers/rows.mjs';

const tick = () => new Promise((r) => setTimeout(r, 0));
const type = (win, input, v) => { input.value = v; input.dispatchEvent(new win.Event('input', { bubbles: true })); };
const isOpen = (m) => !m.classList.contains('hidden');

function page(opts = {}) {
  const { window } = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
  const doc = window.document;
  const add = (id) => {
    const m = doc.createElement('div');
    m.id = id;
    m.className = 'viewer-modal';
    m.innerHTML = '<div class="card"><input class="f" type="text"><button type="button" class="b">Go</button></div>';
    doc.body.append(m);
    return m;
  };
  const modal = add('m1');
  let closes = 0;
  const g = guardModal(modal, { close: () => { closes += 1; modal.classList.add('hidden'); }, ...opts }).opened();
  return { window, doc, modal, g, add, field: modal.querySelector('.f'), closes: () => closes };
}

test('a form never closes on a backdrop click; a decision or viewer closes only when press AND release land on the overlay', async () => {
  await checkRows([
    { name: 'form, untouched and typed: a backdrop click changes nothing and asks nothing', run: () => {
      const { window, doc, modal, field } = page({ kind: 'form' });
      backdropClick(window, modal);
      assert.ok(isOpen(modal));
      type(window, field, 'kept');
      backdropClick(window, modal);
      assert.ok(isOpen(modal));
      assert.equal(field.value, 'kept');
      assert.equal(discardPrompt(doc), null);
    } },
    ...['decision', 'viewer'].map((kind) => ({ name: `${kind}: press + release on the overlay closes it`, run: () => {
      const { window, modal } = page({ kind });
      backdropClick(window, modal);
      assert.equal(isOpen(modal), false);
    } })),
    { name: 'decision: a click inside the card, a selection dragged out, a release with no press — none closes it', run: () => {
      const { window, modal, field } = page({ kind: 'decision' });
      modal.querySelector('.b').click();
      dragOut(window, field, modal);
      modal.dispatchEvent(new window.Event('click', { bubbles: true }));
      assert.ok(isOpen(modal));
    } },
  ]);
});

test('Escape: an untouched form closes; a changed one asks — Keep editing keeps it and the text, Discard closes it', async () => {
  await checkRows([
    { name: 'untouched closes at once', run: () => {
      const { window, doc, modal } = page();
      pressEscape(window);
      assert.equal(isOpen(modal), false);
      assert.equal(discardPrompt(doc), null);
    } },
    { name: 'changed: the question opens over it; Keep editing keeps the dialog, the text and the focus', run: async () => {
      const { window, doc, modal, field } = page();
      field.focus();
      type(window, field, 'draft');
      pressEscape(window, field);
      const q = discardPrompt(doc);
      assert.ok(q, 'asks first');
      assert.equal(q.querySelector('h2').textContent, 'Discard changes?');
      assert.equal(q.querySelector('.confirm-message').textContent, DISCARD_MESSAGE);
      assert.equal(doc.activeElement, q.querySelector('.discard-keep'), 'Keep editing is the default');
      keepEditing(doc);
      await tick();
      assert.equal(discardPrompt(doc), null);
      assert.ok(isOpen(modal));
      assert.equal(field.value, 'draft');
      assert.equal(doc.activeElement, field, 'focus goes back to the field');
    } },
    { name: 'changed: Discard closes it', run: async () => {
      const { window, doc, modal, field, closes } = page();
      type(window, field, 'draft');
      pressEscape(window);
      discardChanges(doc);
      await tick();
      assert.equal(isOpen(modal), false);
      assert.equal(closes(), 1);
    } },
    { name: 'a page change takes the question away, and nothing closes on its account', run: async () => {
      const { window, doc, field, closes } = page();
      type(window, field, 'draft');
      pressEscape(window);
      assert.ok(discardPrompt(doc));
      window.dispatchEvent(new window.Event('hashchange'));
      await tick();
      assert.deepEqual([discardPrompt(doc), closes()], [null, 0]);
    } },
    { name: 'Escape or a backdrop click on the question itself means Keep editing', run: async () => {
      const { window, doc, modal, field } = page();
      type(window, field, 'draft');
      pressEscape(window);
      pressEscape(window);
      await tick();
      assert.equal(discardPrompt(doc), null);
      assert.ok(isOpen(modal));
      pressEscape(window);
      backdropClick(window, discardPrompt(doc));
      await tick();
      assert.equal(discardPrompt(doc), null);
      assert.ok(isOpen(modal));
    } },
    { name: 'typed then reverted, a value filled by code, and markClean() are not changes', run: () => {
      const a = page();
      type(a.window, a.field, 'x'); type(a.window, a.field, '');
      pressEscape(a.window);
      assert.equal(isOpen(a.modal), false, 'reverted');
      const b = page();
      b.field.value = 'loaded later';
      pressEscape(b.window);
      assert.equal(isOpen(b.modal), false, 'filled by code');
      const c = page();
      type(c.window, c.field, 'saved');
      c.g.markClean();
      pressEscape(c.window);
      assert.equal(isOpen(c.modal), false, 'markClean');
    } },
    ...[
      ['a backdrop click', (p) => backdropClick(p.window, p.modal)],
      ['a click on the card', (p) => p.modal.querySelector('.card').click()],
      ['a click on a select that picks nothing', (p) => p.select.click()],
    ].map(([what, act]) => ({ name: `${what} is not a touch: what code filled in after opened() asks nothing`, run: () => {
      const p = page();
      p.modal.querySelector('.card').insertAdjacentHTML('beforeend', '<select><option>a</option><option>b</option></select>');
      p.select = p.modal.querySelector('select');
      p.field.value = 'loaded later';
      act(p);
      pressEscape(p.window);
      assert.equal(discardPrompt(p.doc), null);
      assert.equal(isOpen(p.modal), false);
    } })),
    { name: 'fill(): what a load brings is no change, and what the person changed before it stays theirs until they put it back', run: () => {
      const late = (p) => p.g.fill(() => p.modal.querySelector('.card').insertAdjacentHTML('beforeend', '<select><option>a</option></select>'));
      for (const before of ['', 'mine']) {
        const p = page();
        type(p.window, p.field, before);
        late(p);
        if (before) {
          pressEscape(p.window);
          assert.ok(discardPrompt(p.doc), 'the load does not hide the words');
          keepEditing(p.doc);
        } else type(p.window, p.field, 'later');
        type(p.window, p.field, '');
        pressEscape(p.window);
        assert.deepEqual([discardPrompt(p.doc), isOpen(p.modal)], [null, false], `put back, typed ${before ? 'before' : 'after'} the load`);
      }
    } },
    { name: 'fill() while what a pressed button brings is still on its way: that stays a change', run: () => {
      const p = page();
      p.modal.querySelector('.b').click();
      p.g.fill(() => {});
      p.field.value = 'drafted';
      pressEscape(p.window);
      assert.ok(discardPrompt(p.doc) && isOpen(p.modal));
    } },
    { name: 'fill() that sets a sent row aside takes what was changed in it along, and nothing else', run: () => {
      for (const alsoElsewhere of [false, true]) {
        const p = page();
        p.modal.querySelector('.card').insertAdjacentHTML('beforeend', '<div class="row"><input class="base" type="text" value="main"></div>');
        p.g.markClean();
        const row = p.modal.querySelector('.row');
        type(p.window, row.querySelector('.base'), 'dev');
        if (alsoElsewhere) type(p.window, p.field, 'mine');
        p.g.fill(() => { row.dataset.dirtyIgnore = ''; });
        pressEscape(p.window);
        assert.deepEqual([!!discardPrompt(p.doc), isOpen(p.modal)], [alsoElsewhere, alsoElsewhere]);
      }
    } },
    { name: 'fill() that draws the person\'s own field anew, or lands after a row they added or removed: it asks', run: () => {
      const a = page();
      type(a.window, a.field, 'mine');
      a.g.fill(() => { a.field.outerHTML = '<input class="f" type="text" value="mine">'; });
      const b = page();
      b.modal.querySelector('.b').addEventListener('click', () => b.modal.querySelector('.card').append(b.doc.createElement('input')));
      b.modal.querySelector('.b').click();
      b.g.fill(() => { b.field.value = 'loaded'; });
      const c = page();
      c.modal.querySelector('.card').append(c.doc.createElement('input'));
      c.g.markClean();
      c.modal.querySelector('.b').addEventListener('click', () => c.modal.querySelector('input:last-of-type').remove());
      c.modal.querySelector('.b').click();
      c.g.fill(() => { c.field.value = 'loaded'; });
      for (const p of [a, b, c]) {
        pressEscape(p.window);
        assert.ok(discardPrompt(p.doc) && isOpen(p.modal));
      }
    } },
    { name: 'a pick on a select, and a button that adds a field, are changes', run: () => {
      const a = page();
      a.modal.querySelector('.card').insertAdjacentHTML('beforeend', '<select><option>a</option><option>b</option></select>');
      a.g.markClean();
      const sel = a.modal.querySelector('select');
      sel.value = 'b';
      sel.dispatchEvent(new a.window.Event('change', { bubbles: true }));
      pressEscape(a.window);
      assert.ok(discardPrompt(a.doc), 'a pick asks');
      const b = page();
      b.modal.querySelector('.b').addEventListener('click', () => b.modal.querySelector('.card').append(b.doc.createElement('input')));
      b.modal.querySelector('.b').click();
      pressEscape(b.window);
      assert.ok(discardPrompt(b.doc), 'a row added by a button asks');
    } },
    { name: 'a pressed toggle (aria-pressed) is a change', run: () => {
      const { window, doc, modal, g } = page();
      const t = doc.createElement('button');
      t.type = 'button';
      t.setAttribute('aria-pressed', 'false');
      modal.querySelector('.card').append(t);
      g.markClean();
      modal.querySelector('.b').click();
      pressEscape(window);
      assert.equal(isOpen(modal), false, 'touched but nothing differs: closes');
      modal.classList.remove('hidden');
      g.opened();
      t.click();
      t.setAttribute('aria-pressed', 'true');
      pressEscape(window);
      assert.ok(discardPrompt(doc), 'a pressed toggle asks');
    } },
  ]);
});

test('Discard closes nothing when a request started, or the dialog went away, while the question was up', async () => {
  for (const meanwhile of ['request', 'gone']) {
    let busy = false;
    const { window, doc, modal, field, closes } = page({ busy: () => busy });
    type(window, field, 'draft');
    pressEscape(window);
    if (meanwhile === 'request') busy = true; else modal.classList.add('hidden');
    discardChanges(doc);
    await tick();
    assert.deepEqual([discardPrompt(doc), closes()], [null, 0], meanwhile);
  }
});

test('an Escape that closes a dialog or opens the question is used up: the browser does not act on it as well', () => {
  const { window, doc, modal, field } = page();
  const escape = () => {
    const e = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    doc.dispatchEvent(e);
    return e.defaultPrevented;
  };
  type(window, field, 'draft');
  assert.deepEqual([escape(), !!discardPrompt(doc)], [true, true], 'it opened the question');
  keepEditing(doc);
  type(window, field, '');
  assert.deepEqual([escape(), isOpen(modal)], [true, false], 'it closed the dialog');
  assert.equal(escape(), false, 'with nothing open the key is the browser\'s');
});

test('only the pop-up on top answers; a pop-up hidden by code drops off; re-opening puts it back on top', () => {
  const { window, doc, modal, add } = page({ kind: 'decision' });
  const second = add('m2');
  const g2 = guardModal(second, { kind: 'decision', close: () => second.classList.add('hidden') }).opened();
  pressEscape(window);
  assert.equal(isOpen(second), false, 'the top one closes');
  assert.ok(isOpen(modal), 'the one under it stays');
  second.classList.remove('hidden');
  g2.opened();
  second.classList.add('hidden');
  backdropClick(window, modal);
  assert.equal(isOpen(modal), false, 'the lower one answers once the top one is gone');
  assert.equal(dialogOpen(doc), false);
});

test('busy blocks Escape, the backdrop and cancel(); cancel() closes a changed form without asking', async () => {
  let busy = true;
  const d = page({ kind: 'decision', busy: () => busy });
  pressEscape(d.window); backdropClick(d.window, d.modal); d.g.cancel();
  assert.ok(isOpen(d.modal), 'nothing closes while the request is out');
  busy = false;
  d.g.cancel();
  assert.equal(isOpen(d.modal), false);

  const f = page();
  f.modal.querySelector('.b').dataset.fbState = 'busy';
  pressEscape(f.window);
  assert.ok(isOpen(f.modal));
  delete f.modal.querySelector('.b').dataset.fbState;
  type(f.window, f.field, 'draft');
  f.g.cancel();
  assert.equal(isOpen(f.modal), false, 'Cancel never asks');
  assert.equal(discardPrompt(f.doc), null);
});

test('stops(): while work is out that closing stops, Escape closes a changed form at once; after it the form asks again', async () => {
  let out = true;
  const d = page({ stops: () => out });
  type(d.window, d.field, 'draft');
  backdropClick(d.window, d.modal);
  assert.ok(isOpen(d.modal), 'a backdrop click still never closes a form');
  pressEscape(d.window);
  assert.equal(isOpen(d.modal), false, 'Escape is Cancel here: a question would let the work go on behind it');
  assert.equal(discardPrompt(d.doc), null);

  out = false;
  d.modal.classList.remove('hidden');
  d.g.opened();
  type(d.window, d.field, 'draft two');
  pressEscape(d.window);
  assert.ok(isOpen(d.modal));
  assert.ok(discardPrompt(d.doc), 'nothing is out: a changed form asks');

  const h = page({ stops: () => true, busy: () => true });
  pressEscape(h.window);
  assert.ok(isOpen(h.modal), 'busy() wins: the dialog is held open');
});

test('release(), dialogOpen(), and an Escape a field already used (or an IME composition) is left alone', () => {
  const a = page({ kind: 'decision' });
  assert.equal(dialogOpen(a.doc), true);
  a.g.release();
  pressEscape(a.window);
  assert.ok(isOpen(a.modal), 'released: off the rules');

  const b = page({ kind: 'decision' });
  b.field.addEventListener('keydown', (e) => e.preventDefault());
  pressEscape(b.window, b.field);
  assert.ok(isOpen(b.modal), 'the field used that Escape');
  b.doc.dispatchEvent(new b.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, isComposing: true }));
  assert.ok(isOpen(b.modal), 'an IME composition owns Escape');
  pressEscape(b.window);
  assert.equal(isOpen(b.modal), false, 'a plain Escape still closes it');
});

test('a native <dialog> form: its close request runs the same rules and a changed one is never closed silently', () => {
  const { window } = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
  const doc = window.document;
  const dlg = doc.createElement('dialog');
  dlg.innerHTML = '<input class="f">';
  doc.body.append(dlg);
  dlg.setAttribute('open', '');
  guardModal(dlg, { kind: 'form', close: () => dlg.removeAttribute('open') }).opened();
  assert.equal(dialogOpen(doc), true);
  const f = dlg.querySelector('.f');
  type(window, f, 'name');
  const ev = new window.Event('cancel', { cancelable: true });
  dlg.dispatchEvent(ev);
  assert.equal(ev.defaultPrevented, true, 'the browser never closes it on its own');
  assert.ok(dlg.hasAttribute('open'));
  assert.ok(discardPrompt(doc), 'it asks');
});

test('Discard changes? opens as a modal dialog, so it is above an open native dialog', () => {
  const { window, doc, field } = page();
  const shown = [];
  window.HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute('open', ''); shown.push(this); };
  type(window, field, 'draft');
  pressEscape(window);
  assert.ok(discardPrompt(doc));
  assert.deepEqual(shown, [discardPrompt(doc)]);
});

test('Discard changes?: Keep editing is a plain small button, Discard the danger one', () => {
  const { window, doc, field } = page();
  field.focus();
  type(window, field, 'draft');
  pressEscape(window, field);
  const q = discardPrompt(doc);
  assert.equal(q.querySelector('.discard-keep').className, 'btn discard-keep');
  assert.equal(q.querySelector('.discard-go').className, 'btn btn-danger discard-go');
  assert.ok(doc.querySelector('dialog.discard-modal .card.dlg > .dlg-foot .discard-go'), 'the shared dialog anatomy');
});

function tabPage(html) {
  const { window } = new JSDOM(`<!doctype html><body><button id="opener">Open</button><div id="card" tabindex="-1">${html}</div><button id="behind">Behind</button></body>`, { url: 'http://localhost/' });
  const doc = window.document;
  const $ = (id) => doc.getElementById(id);
  const tab = (target, init = {}) => {
    const e = new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true, composed: true, ...init });
    target.dispatchEvent(e);
    return e;
  };
  return { window, doc, $, card: $('card'), tab, at: () => doc.activeElement?.id };
}
const ids = (list) => list.map((n) => n.id);

test('focusables: what Tab stops on, in order', async () => {
  await checkRows([
    { name: 'links, buttons, fields and a tabindex of 0; never disabled, hidden, type=hidden or tabindex=-1', run: () => {
      const { card } = tabPage(`<a id="bare">no href</a><a id="link" href="#x">x</a><button id="off" disabled>x</button><button id="b">x</button>
        <input id="data" type="hidden"><input id="i"><textarea id="t"></textarea><select id="s"></select><div id="d" tabindex="0"></div>
        <button id="skip" tabindex="-1">x</button><h2 id="h" tabindex="-1">x</h2>
        <button id="gone" hidden>x</button><div hidden><button id="in-hidden">x</button></div><div class="hidden"><button id="in-class">x</button></div>`);
      assert.deepEqual(ids(focusables(card)), ['link', 'b', 'i', 't', 's', 'd']);
    } },
    { name: 'an element CSS hides is no stop where the browser can say so', run: () => {
      const { card, $ } = tabPage('<button id="a">a</button><button id="b">b</button>');
      $('a').checkVisibility = () => false;
      $('b').checkVisibility = () => true;
      assert.deepEqual(ids(focusables(card)), ['b']);
    } },
    { name: 'a frame, an embed and a player with controls are stops; a player without controls is not', run: () => {
      const { card } = tabPage(`<button id="a">a</button><iframe id="f"></iframe><embed id="e"><audio id="mute"></audio><audio id="au" controls></audio>
        <video id="v" controls></video><iframe id="off" tabindex="-1"></iframe>`);
      assert.deepEqual(ids(focusables(card)), ['a', 'f', 'e', 'au', 'v']);
    } },
    { name: 'a radio group is one stop: the picked radio, else its first; another group and a radio with no name stand alone', run: () => {
      const { card } = tabPage(`<input id="r1" type="radio" name="g"><input id="r2" type="radio" name="g" checked><input id="r3" type="radio" name="g">
        <input id="q1" type="radio" name="q" disabled><input id="q2" type="radio" name="q"><input id="q3" type="radio" name="q"><input id="lone" type="radio">`);
      assert.deepEqual(ids(focusables(card, { radioGroups: true })), ['r2', 'q2', 'lone']);
      assert.deepEqual(ids(focusables(card)), ['r1', 'r2', 'r3', 'q2', 'q3', 'lone'], 'only where it is asked for');
    } },
    { name: 'open shadow roots are walked in place, only where it is asked for; a hidden host is not', run: () => {
      const { doc, card, $ } = tabPage('<button id="a">a</button><div id="host"></div><div id="dark" hidden></div><button id="z">z</button>');
      for (const id of ['host', 'dark']) $(id).attachShadow({ mode: 'open' }).innerHTML = `<button id="in-${id}">x</button>`;
      assert.deepEqual(ids(focusables(card, { shadow: true })), ['a', 'in-host', 'z']);
      assert.deepEqual(ids(focusables(card)), ['a', 'z']);
      assert.ok(doc);
    } },
    { name: 'exclude: a stop the dialog put there for itself does not count', run: () => {
      const { card, $ } = tabPage('<button id="a">a</button><span id="end" tabindex="0"></span>');
      assert.deepEqual(ids(focusables(card, { exclude: $('end') })), ['a']);
    } },
  ]);
});

test('Tab wraps at both ends and leaves the middle to the browser', async () => {
  const THREE = '<button id="a">a</button><button id="b">b</button><button id="off" disabled>x</button><button id="c">c</button><button id="gone" hidden>x</button>';
  await checkRows([
    { name: 'from the last stop to the first, back from the first to the last, nothing in between', run: () => {
      const { card, tab, at, $ } = tabPage(THREE);
      trapTab(card);
      $('c').focus();
      assert.equal(tab($('c')).defaultPrevented, true);
      assert.equal(at(), 'a');
      assert.equal(tab($('a'), { shiftKey: true }).defaultPrevented, true);
      assert.equal(at(), 'c');
      $('b').focus();
      assert.equal(tab($('b')).defaultPrevented, false);
      assert.equal(tab($('b'), { shiftKey: true }).defaultPrevented, false);
      assert.equal(at(), 'b');
    } },
    { name: 'the panel itself is before the first stop', run: () => {
      const { card, tab, at } = tabPage(THREE);
      trapTab(card);
      card.focus();
      tab(card, { shiftKey: true });
      assert.equal(at(), 'c');
      card.focus();
      tab(card);
      assert.equal(at(), 'a');
    } },
    { name: 'nothing to stop on: the focus goes to the panel and stays there', run: () => {
      const { card, tab, at, $ } = tabPage('<button id="a" disabled>a</button><p id="p" tabindex="-1">Loading</p>');
      trapTab(card);
      $('p').focus();
      assert.equal(tab($('p')).defaultPrevented, true);
      assert.equal(at(), 'card');
    } },
    { name: 'another key, a Tab with a modifier and a Tab a widget used are left alone', run: () => {
      const { window, card, tab, at, $ } = tabPage(THREE);
      trapTab(card);
      $('c').focus();
      for (const init of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { key: 'Enter' }]) assert.equal(tab($('c'), init).defaultPrevented, false, JSON.stringify(init));
      const used = (e) => e.preventDefault();
      $('c').addEventListener('keydown', used);
      tab($('c'));
      assert.equal(at(), 'c', 'the widget kept it');
      assert.ok(window);
    } },
    { name: 'trapTabKey says whether it took the key, and brings focus from outside back in', run: () => {
      const { window, card, at, $ } = tabPage(THREE);
      const press = (init = {}) => new window.KeyboardEvent('keydown', { key: 'Tab', cancelable: true, ...init });
      $('behind').focus();
      assert.equal(trapTabKey(card, press()), true);
      assert.equal(at(), 'a');
      $('behind').focus();
      assert.equal(trapTabKey(card, press({ shiftKey: true })), true);
      assert.equal(at(), 'c');
      $('b').focus();
      assert.equal(trapTabKey(card, press()), false);
      assert.equal(trapTabKey(card, press({ key: 'Escape' })), false);
    } },
    { name: 'a radio group at the end: Tab from any of its radios goes round', run: () => {
      const { card, tab, at, $ } = tabPage('<button id="a">a</button><input id="r1" type="radio" name="g"><input id="r2" type="radio" name="g">');
      trapTab(card, { radioGroups: true });
      $('r2').checked = true;
      $('r2').focus();
      tab($('r2'));
      assert.equal(at(), 'a');
      tab($('a'), { shiftKey: true });
      assert.equal(at(), 'r2', 'back onto the picked one');
      $('r2').checked = false;
      tab($('r2'));
      assert.equal(at(), 'a', 'nothing picked: the group is still the last stop');
    } },
    { name: 'a stop in a shadow root is the last one, and focus inside it is inside the dialog', run: () => {
      const { card, tab, at, $ } = tabPage('<button id="a">a</button><div id="host"></div>');
      const root = $('host').attachShadow({ mode: 'open' });
      root.innerHTML = '<button id="s1">1</button><button id="s2">2</button>';
      trapTab(card, { shadow: true });
      $('a').focus();
      tab($('a'), { shiftKey: true });
      assert.equal(root.activeElement?.id, 's2');
      assert.equal(tab(root.getElementById('s2'), { shiftKey: true }).defaultPrevented, false, 'the browser goes to s1');
      root.getElementById('s2').focus();
      tab(root.getElementById('s2'));
      assert.equal(at(), 'a');
    } },
    { name: 'a player with controls as the last stop', run: () => {
      const { card, tab, at, $ } = tabPage('<button id="a">a</button><video id="v" controls></video>');
      let focused = 0;
      $('v').focus = () => { focused += 1; };
      trapTab(card);
      $('a').focus();
      assert.equal(tab($('a'), { shiftKey: true }).defaultPrevented, true);
      assert.equal(focused, 1);
      assert.equal(at(), 'a');
    } },
    { name: 'wrapFrom: Shift+Tab from the title goes to the last stop, Tab from it is the browser\'s; yields: a menu keeps its Tab', run: () => {
      const { card, tab, at, $ } = tabPage('<h2 id="h" tabindex="-1">Title</h2><button id="a">a</button><button id="c">c</button>');
      trapTab(card, { wrapFrom: (n) => n.tagName === 'H2', yields: (n) => n.id === 'c' && card.dataset.menu === 'on' });
      $('h').focus();
      assert.equal(tab($('h')).defaultPrevented, false);
      tab($('h'), { shiftKey: true });
      assert.equal(at(), 'c');
      card.dataset.menu = 'on';
      assert.equal(tab($('c')).defaultPrevented, false);
      assert.equal(at(), 'c');
    } },
  ]);
});

test('openModal: shows, takes the baseline, focuses, traps Tab on the document and gives the focus back', async () => {
  const make = (p, id = 'dlg') => {
    const modal = p.doc.createElement('div');
    modal.id = id;
    modal.className = 'viewer-modal';
    modal.innerHTML = `<div class="card"><input id="${id}-f"><button type="button" id="${id}-b">Save</button></div>`;
    return { modal, card: modal.firstElementChild };
  };
  await checkRows([
    { name: 'Tab with the focus on <body> comes back in; done() removes the dialog, the listener and the guard entry', run: () => {
      const p = tabPage('');
      p.$('opener').focus();
      const m = openModal(p.doc, { ...make(p), opener: p.$('opener') });
      assert.equal(p.at(), 'dlg-f', 'the first stop takes the focus');
      assert.equal(m.guard.isTop(), true);
      p.doc.activeElement.blur();
      assert.equal(p.doc.activeElement, p.doc.body);
      assert.equal(p.tab(p.doc).defaultPrevented, true);
      assert.equal(p.at(), 'dlg-f');
      p.tab(p.doc, { shiftKey: true });
      assert.equal(p.at(), 'dlg-b');
      m.done();
      assert.equal(p.$('dlg'), null);
      assert.equal(m.guard.isTop(), false);
      assert.equal(p.at(), 'opener');
      assert.equal(p.tab(p.doc).defaultPrevented, false, 'the listener is gone');
      p.$('behind').focus();
      m.done();
      assert.equal(p.at(), 'behind', 'a second done() does nothing');
    } },
    { name: '`first` takes the focus; an opener that left the page hands it to `fallback`', run: () => {
      const p = tabPage('');
      const { modal, card } = make(p);
      const m = openModal(p.doc, { modal, card, opener: p.$('opener'), fallback: () => p.$('behind'), first: modal.querySelector('button') });
      assert.equal(p.at(), 'dlg-b');
      p.$('opener').remove();
      m.done();
      assert.equal(p.at(), 'behind');
    } },
    { name: 'Escape closes an untouched form through `close`, else through done(); a changed one asks', run: async () => {
      const p = tabPage('');
      let closes = 0;
      const m = openModal(p.doc, { ...make(p), close: () => { closes += 1; m.done(); } });
      pressEscape(p.window);
      assert.equal(closes, 1);
      assert.equal(p.$('dlg'), null);
      openModal(p.doc, make(p));
      type(p.window, p.$('dlg-f'), 'draft');
      pressEscape(p.window);
      assert.ok(discardPrompt(p.doc));
      discardChanges(p.doc);
      await tick();
      assert.equal(p.$('dlg'), null);
    } },
    { name: 'busy and isDirty are the guard\'s', run: () => {
      const p = tabPage('');
      let busy = true;
      openModal(p.doc, { ...make(p), busy: () => busy, isDirty: () => true });
      pressEscape(p.window);
      assert.ok(p.$('dlg'));
      assert.equal(discardPrompt(p.doc), null, 'busy: nothing happens');
      busy = false;
      pressEscape(p.window);
      assert.ok(discardPrompt(p.doc), 'dirty: it asks');
    } },
    { name: 'a covered dialog ignores Tab: only the one on top, the question included, answers it', run: async () => {
      const p = tabPage('');
      const under = openModal(p.doc, make(p, 'under'));
      const over = openModal(p.doc, make(p, 'over'));
      assert.deepEqual([under.guard.isTop(), over.guard.isTop()], [false, true]);
      p.doc.activeElement.blur();
      p.tab(p.doc);
      assert.equal(p.at(), 'over-f');
      over.done();
      assert.equal(under.guard.isTop(), true);
      type(p.window, p.$('under-f'), 'draft');
      pressEscape(p.window);
      assert.equal(under.guard.isTop(), false, 'the question is on top now');
      const keep = discardPrompt(p.doc).querySelector('.discard-keep');
      assert.equal(p.doc.activeElement, keep);
      assert.equal(p.tab(keep).defaultPrevented, false, 'the dialog under it does not pull the focus back');
      assert.equal(p.doc.activeElement, keep);
      keepEditing(p.doc);
      await tick();
      assert.equal(under.guard.isTop(), true);
    } },
  ]);
});

test('typedSince: only a pop-up shown after the click, and changed, keeps a late one away', async () => {
  await checkRows([
    { name: 'the pop-up the click came from, changed before or after it, does not', run: () => {
      const { window, doc, field } = page();
      type(window, field, 'before');
      const typed = typedSince(doc);
      type(window, field, 'after');
      assert.equal(typed(), false);
    } },
    { name: 'one shown since then does once something is typed in it, and no more when it is closed', run: () => {
      const { window, doc, add } = page();
      const typed = typedSince(doc);
      const late = add('m2');
      guardModal(late).opened();
      assert.equal(typed(), false, 'nothing typed: the late one may take its place');
      type(window, late.querySelector('.f'), 'kept');
      assert.equal(typed(), true);
      late.classList.add('hidden');
      assert.equal(typed(), false);
    } },
    { name: 'the same shell shown anew with another form counts as shown since then', run: () => {
      const { window, doc, modal, g } = page();
      const typed = typedSince(doc);
      modal.querySelector('.card').innerHTML = '<input class="f" type="text" value="another form">';
      g.opened();
      type(window, modal.querySelector('.f'), 'kept');
      assert.equal(typed(), true);
    } },
  ]);
});
