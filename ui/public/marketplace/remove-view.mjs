import { kindTile, glyphTile, chip } from './kinds.mjs';
import { button, h } from '../dom.mjs';
import { icon } from '../icons.mjs';
import { glyphOf } from './installed-model.mjs';

const list = (v) => (Array.isArray(v) ? v : []);

function head(doc, tile, title) {
  const t = h(doc, 'h2', 'section-title', title);
  t.id = 'mk-dialog-title';
  const close = button(doc, null, { variant: 'quiet', cls: 'btn-icon mk-dlg-close' });
  close.dataset.dlg = 'close';
  close.setAttribute('aria-label', 'Close');
  close.append(icon(doc, 'x', 16));
  return [tile, t, close];
}

function foot(doc, act, label, disabled = false) {
  const cancel = button(doc, 'Cancel', { variant: 'quiet' });
  cancel.dataset.dlg = 'cancel';
  const go = button(doc, label, { variant: 'danger', cls: 'mk-confirm' });
  go.dataset.dlg = act;
  go.disabled = !!disabled;
  return [cancel, go];
}

function err(doc) {
  const p = h(doc, 'p', 'hint err mk-dlg-err');
  p.setAttribute('role', 'alert');
  p.hidden = true;
  return p;
}

function sec(doc, id, title) {
  const s = h(doc, 'section', 'mk-sec');
  s.setAttribute('aria-labelledby', id);
  const t = h(doc, 'h3', 'subsection-title', title);
  t.id = id;
  s.append(t);
  return s;
}

export function renderRemoveDialog(doc, { name, iconKind, goesAway = [], changes = [] }) {
  const body = h(doc, 'div', 'mk-dlg-body');
  const goes = list(goesAway);
  if (goes.length) {
    const s = sec(doc, 'mk-dlg-goes', 'Goes away');
    const ul = h(doc, 'ul', 'mk-goes');
    for (const g of goes) {
      const li = h(doc, 'li');
      li.append(kindTile(doc, g.kind, { size: 'sm' }), h(doc, 'span', 'mk-goes-k', g.text));
      if (g.id != null) li.append(h(doc, 'span', 'mk-id mk-mono', String(g.id)));
      ul.append(li);
    }
    s.append(ul);
    body.append(s);
  }
  const ch = list(changes);
  if (ch.length) {
    const s = sec(doc, 'mk-dlg-changes', 'Changes');
    const ul = h(doc, 'ul', 'mk-changes');
    for (const c of ch) {
      const li = h(doc, 'li');
      li.append(chip(doc, 'n', c.set), h(doc, 'span', 'mk-meta', c.text));
      ul.append(li);
    }
    s.append(ul);
    body.append(s);
  }
  const opt = h(doc, 'div', 'mk-purge-opt');
  const label = h(doc, 'label', 'mk-check');
  const box = h(doc, 'input', 'mk-purge-box');
  box.type = 'checkbox';
  label.append(box, doc.createTextNode('Also delete its config, secrets and state'));
  opt.append(label, h(doc, 'p', 'mk-meta mk-consequence', 'Cannot be undone.'));
  body.append(opt, err(doc));
  return { head: head(doc, kindTile(doc, iconKind, { size: 'md' }), `Remove ${name}?`), body, foot: foot(doc, 'remove', 'Remove') };
}

export function renderBlockedDialog(doc, { name, iconKind, rows = [], note = '' }) {
  const body = h(doc, 'div', 'mk-dlg-body');
  const s = sec(doc, 'mk-dlg-used', 'Used by');
  const ul = h(doc, 'ul', 'mk-list mk-used');
  for (const r of list(rows)) {
    const li = h(doc, 'li', 'mk-list-row');
    const main = h(doc, 'div', 'mk-row-main');
    main.append(h(doc, 'div', 'mk-row-title mk-mono', r.title), h(doc, 'div', 'mk-meta', r.meta));
    li.append(kindTile(doc, r.kind, { size: 'sm' }), main);
    if (r.href) {
      const a = h(doc, 'a', 'mk-link mk-open', 'Open');
      a.dataset.dlg = 'open';
      a.setAttribute('href', r.href);
      a.append(icon(doc, 'chevron', 14));
      li.append(a);
    }
    ul.append(li);
  }
  s.append(ul);
  body.append(s, h(doc, 'p', 'mk-meta mk-used-note', note), err(doc));
  return { head: head(doc, kindTile(doc, iconKind, { size: 'md' }), `${name} is still in use`), body, foot: foot(doc, 'remove', 'Remove', true) };
}

export function renderPurgeDialog(doc, { name, iconKind }) {
  const body = h(doc, 'div', 'mk-dlg-body');
  body.append(h(doc, 'p', null, 'Deletes its config, secrets and state.'), h(doc, 'p', 'mk-meta mk-consequence', 'Cannot be undone.'), err(doc));
  return { head: head(doc, glyphTile(doc, glyphOf(iconKind), 'none', { size: 'md' }), `Purge ${name}?`), body, foot: foot(doc, 'purge', 'Purge') };
}

export function renderRemoveAllDialog(doc, { entries = [], failed = [], purge = false }) {
  const body = h(doc, 'div', 'mk-dlg-body');
  const s = sec(doc, 'mk-dlg-all', 'Plugins their marketplace no longer lists');
  const ul = h(doc, 'ul', 'mk-list mk-remove-all-list');
  for (const e of list(entries)) {
    const li = h(doc, 'li', 'mk-list-row');
    li.dataset.name = e.name;
    const why = list(failed).find((f) => f.name === e.name);
    li.append(h(doc, 'span', 'mk-pname', e.name));
    if (e.blocked) li.append(chip(doc, 'n', 'Still in use, will be kept'));
    else if (why) li.append(h(doc, 'span', 'mk-meta err', why.reason));
    ul.append(li);
  }
  s.append(ul);
  const count = list(entries).filter((e) => !e.blocked).length;
  const opt = h(doc, 'div', 'mk-purge-opt');
  const label = h(doc, 'label', 'mk-check');
  const box = h(doc, 'input', 'mk-purge-box');
  box.type = 'checkbox';
  box.checked = !!purge;
  label.append(box, doc.createTextNode('Also delete its config, secrets and state'));
  opt.append(label, h(doc, 'p', 'mk-meta mk-consequence', 'Cannot be undone.'));
  body.append(s, opt, err(doc));
  return {
    head: head(doc, glyphTile(doc, glyphOf('none'), 'none', { size: 'md' }), `Remove ${count} plugin${count === 1 ? '' : 's'}?`),
    body,
    foot: foot(doc, 'remove-all', `Remove ${count}`, count === 0),
  };
}
