import { createDialog, createSheet } from '../design-system/layers.mjs';
import { icon } from '../icons.mjs';
import { h as make } from '../dom.mjs';

function actionButtons(doc, actions, run) {
  return actions.map(([label, cls, fn]) => {
    const b = make(doc, 'button', cls.split(' ').filter((c) => c !== 'btn-sm').join(' '), label);
    b.type = 'button';
    b.addEventListener('click', (e) => { void run(() => fn(e)); });
    return b;
  });
}

export function createConnectorLayers({ doc, win }) {
  function controller(kindOfLayer) {
    let layer = null;
    let quiet = false;
    let hooks = new Set();
    let after = null;
    const dismissed = () => {
      if (quiet) return;
      const fns = [...hooks];
      const fn = after;
      hooks = new Set();
      after = null;
      for (const f of fns) f();
      if (fn) void fn();
    };
    const take = () => {
      if (!layer) return;
      const old = layer;
      layer = null;
      quiet = true;
      old.close();
      quiet = false;
    };
    const api = {
      open(title, bodyEl, actions = [], { width = 'md', kind = 'form' } = {}) {
        const replacing = !!layer && layer.isOpen();
        take();
        if (replacing) { hooks = new Set(); after = null; }
        const opener = doc.activeElement;
        let out = 0;
        const run = async (fn) => { out += 1; try { await fn(); } finally { out -= 1; } };
        const stops = () => out > 0;
        const own = kindOfLayer === 'dialog'
          ? createDialog({ doc, win, width, kind, onClose: dismissed, stops })
          : createSheet({ doc, win, kind, onClose: dismissed, stops });
        layer = own;
        const t = make(doc, 'h2', kindOfLayer === 'dialog' ? 'section-title' : 'subpage-title', title);
        t.id = kindOfLayer === 'dialog' ? 'mk-dialog-title' : 'mk-sheet-title';
        const foot = actionButtons(doc, actions, run);
        if (kindOfLayer === 'dialog') {
          const x = make(doc, 'button', 'btn btn-sm btn-quiet btn-icon mk-dlg-close');
          x.type = 'button';
          x.setAttribute('aria-label', 'Close');
          x.append(icon(doc, 'x', 16));
          x.addEventListener('click', () => own.close());
          own.replace({ head: [t, x], body: bodyEl, foot });
        } else {
          own.replace({ head: t, body: bodyEl, foot });
        }
        own.open(opener);
        return own;
      },
      close() { hooks = new Set(); after = null; take(); },
      onClose(fn) { hooks.add(fn); return () => hooks.delete(fn); },
      afterClose(fn) { after = fn; },
      shows: (node) => !!layer && layer.isOpen() && layer.body.contains(node),
    };
    return api;
  }
  const modal = controller('dialog');
  const sheet = controller('sheet');

  function confirm({ title, message = '', lose = [], keep = '', confirmLabel = 'Remove', danger = true }) {
    return new Promise((resolve) => {
      let done = false;
      const settle = (v) => { if (done) return; done = true; resolve(v); };
      const dlg = createDialog({ doc, win, width: 'sm', kind: 'decision', onClose: () => settle(false) });
      const t = make(doc, 'h2', 'section-title', title);
      t.id = 'mk-dialog-title';
      const x = make(doc, 'button', 'btn btn-sm btn-quiet btn-icon mk-dlg-close');
      x.type = 'button';
      x.setAttribute('aria-label', 'Close');
      x.append(icon(doc, 'x', 16));
      x.addEventListener('click', () => dlg.close());
      const body = make(doc, 'div');
      for (const line of String(message).split('\n').filter(Boolean)) body.appendChild(make(doc, 'p', '', line));
      if (lose.length) {
        const ul = make(doc, 'ul', 'cx-lose');
        for (const l of lose) { const li = make(doc, 'li'); li.append(icon(doc, 'trash', 14), make(doc, 'span', '', l)); ul.appendChild(li); }
        body.appendChild(ul);
      }
      if (keep) body.appendChild(make(doc, 'p', 'mk-meta', keep));
      const cancel = make(doc, 'button', 'btn btn-quiet', 'Cancel');
      cancel.type = 'button';
      cancel.dataset.autofocus = '';
      cancel.addEventListener('click', () => dlg.close());
      const go = make(doc, 'button', `btn ${danger ? 'btn-danger' : 'btn-primary'} mk-confirm`, confirmLabel);
      go.type = 'button';
      go.addEventListener('click', () => { settle(true); dlg.close(); });
      dlg.replace({ head: [t, x], body, foot: [cancel, go] });
      dlg.open(doc.activeElement);
    });
  }

  return { modal, sheet, confirm };
}
