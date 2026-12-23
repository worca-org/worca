// ui/public/marketplace/storage-view.mjs — Pure DOM for the Storage sheet: what Worca keeps on disk for plugins and
// marketplaces, by category, with the delete actions. Returns detached elements; storage-sheet.mjs wires them.
import { sizeLabel } from '../../../src/shared/size-label.mjs';
import { chip } from './kinds.mjs';

const list = (v) => (Array.isArray(v) ? v : []);

function h(doc, tag, cls, text) {
  const n = doc.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

const size = (b) => (b == null ? 'too large to count' : sizeLabel(b));

function actBtn(doc, act, id, label, cls = 'btn btn-sm btn-quiet') {
  const b = h(doc, 'button', cls, label);
  b.type = 'button';
  b.dataset.act = act;
  if (id != null) b.dataset.id = id;
  b.dataset.focusKey = `${act}:${id ?? ''}`;
  return b;
}

function row(doc, title, meta, status, action) {
  const li = h(doc, 'li', 'mk-list-row mk-storage-row');
  const main = h(doc, 'div', 'mk-row-main');
  main.append(h(doc, 'div', 'mk-row-title', title), h(doc, 'div', 'mk-meta', meta));
  li.append(main, status);
  if (action) li.append(action);
  return li;
}

function section(doc, id, title, rows, empty) {
  const s = h(doc, 'section', 'mk-sec mk-storage-sec');
  s.setAttribute('aria-labelledby', id);
  const t = h(doc, 'h3', 'subsection-title', title);
  t.id = id;
  s.append(t);
  if (!rows.length) s.append(h(doc, 'p', 'mk-meta', empty));
  else { const ul = h(doc, 'ul', 'mk-list'); ul.append(...rows); s.append(ul); }
  return s;
}

/** The sheet body for one report (POST /api/plugins/storage): three sections and a totals line.
 *  `notice`: an inline message (a busy answer) shown above them. */
export function renderStorageBody(doc, report, { notice = '' } = {}) {
  const body = h(doc, 'div', 'mk-storage');
  if (notice) { const n = h(doc, 'p', 'hint err mk-storage-notice', notice); n.setAttribute('role', 'alert'); body.append(n); }
  const caches = list(report?.caches).map((c) => row(doc, c.label, size(c.bytes),
    c.inUse ? chip(doc, 'n', 'In use') : chip(doc, 'warn', 'Unused'),
    c.deletable ? actBtn(doc, 'delete-cache', c.id, 'Delete') : h(doc, 'span', 'mk-meta', c.reason || '')));
  const versions = list(report?.versions).map((v) => row(doc, v.id, size(v.bytes),
    v.deletable ? chip(doc, 'warn', 'Old') : chip(doc, 'n', 'Kept'),
    v.deletable ? null : h(doc, 'span', 'mk-meta', v.reason || '')));
  const leftovers = list(report?.leftovers).map((l) => row(doc, l.plugin,
    `${size(l.bytes)} · ${l.secrets} secret${l.secrets === 1 ? '' : 's'}`, chip(doc, 'n', 'Removed'),
    l.deletable ? actBtn(doc, 'delete-leftover', l.id, 'Delete') : h(doc, 'span', 'mk-meta', l.reason || '')));
  body.append(
    section(doc, 'mk-st-caches', 'Marketplace downloads', caches, 'Nothing downloaded.'),
    section(doc, 'mk-st-versions', 'Old versions', versions, 'No old versions.'),
    section(doc, 'mk-st-left', 'Removed plugins', leftovers, 'No leftovers.'),
  );
  if (report?.vault?.state === 'unavailable') {
    body.append(h(doc, 'p', 'hint mk-storage-vault', 'Saved secrets could not be counted: the vault is locked.'));
  }
  return body;
}

/** The foot: totals, Delete leftovers (only with leftovers), Clean up · size (only with something to clean). */
export function renderStorageFoot(doc, report) {
  const t = report?.totals || {};
  const cancel = h(doc, 'button', 'btn btn-quiet', 'Close');
  cancel.type = 'button';
  cancel.dataset.dlg = 'close';
  const total = h(doc, 'span', 'mk-meta mk-storage-total', `${size(t.bytes ?? 0)} on disk`);
  const nodes = [total, cancel];
  if (list(report?.leftovers).some((l) => l.deletable)) nodes.push(actBtn(doc, 'delete-leftovers', null, `Delete leftovers · ${size(t.leftoverBytes ?? 0)}`));
  if ((t.cleanableBytes ?? 0) > 0 || list(report?.caches).some((c) => c.deletable) || list(report?.versions).some((v) => v.deletable)) nodes.push(actBtn(doc, 'clean', null, `Clean up · ${size(t.cleanableBytes)}`, 'btn btn-primary'));
  return nodes;
}

/** The leftovers confirm: the plugin names and the "cannot be recovered" text; `only` limits it to one plugin. */
export function renderLeftoversConfirm(doc, report, only = null) {
  const body = h(doc, 'div', 'mk-dlg-body');
  const names = list(report?.leftovers).filter((l) => l.deletable && (!only || l.plugin === only)).map((l) => l.plugin);
  const ul = h(doc, 'ul', 'mk-list');
  for (const n of names) ul.append(h(doc, 'li', 'mk-list-row', n));
  const err = h(doc, 'p', 'hint err mk-dlg-err');
  err.setAttribute('role', 'alert');
  err.hidden = true;
  body.append(h(doc, 'p', null, 'These hold settings and secrets of removed plugins. They cannot be recovered.'), ul, err);
  return body;
}
