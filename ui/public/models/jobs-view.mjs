import { renderHarnessTiles } from './harness-tiles.mjs';
import { modelMark } from './brand-marks.mjs';
import { placeFlyout } from '../side-flyout.mjs';
import { button, h as make } from '../dom.mjs';
import { icon } from '../icons.mjs';

const str = (v) => (typeof v === 'string' && v ? v : '');
const withUpstream = (m) => ({ ...m, upstream: m.upstream || (m.upstreamModel ? { model: m.upstreamModel } : undefined) });

function block(doc, title, level) {
  const box = make(doc, 'div');
  box.dataset.minLevel = level;
  box.append(make(doc, 'h2', 'mdl-sect', title));
  return box;
}

function harnessLine(doc, vm) {
  const line = make(doc, 'div', 'mdl-jobs-line');
  line.dataset.minLevel = 'expert';
  const def = button(doc, 'Default for new runs', { size: 'sm', cls: 'mdl-default-btn' });
  def.setAttribute('aria-pressed', String(!!vm.isDefault));
  def.disabled = !vm.canDefault;
  if (str(vm.defaultTitle)) def.title = vm.defaultTitle;
  line.append(make(doc, 'span', 'mdl-jobs-reason', str(vm.reason)), def);
  return line;
}

function roleTile(doc, r) {
  const tile = button(doc, null, { cls: 'mdl-tile' });
  tile.dataset.setting = r.id;
  tile.setAttribute('aria-haspopup', 'menu');
  tile.setAttribute('aria-expanded', 'false');
  const effortText = str(r.effortText);
  const hasModel = !!(r.value && str(r.value.model));
  const emptyText = str(r.text) === "Each job's own default" ? "each job's own default" : str(r.text);
  const covers = Array.isArray(r.covers) && r.covers.length ? `Covers: ${r.covers.join(', ')}` : '';
  tile.setAttribute('aria-label', (hasModel ? `${r.name}: ${r.text}, ${effortText}`
    : `${r.name}: ${emptyText}${effortText ? `, ${effortText}` : ''}`) + (covers ? `. ${covers}` : ''));
  const model = make(doc, 'span', 'mdl-tile-model');
  if (r.model) model.append(modelMark(doc, withUpstream(r.model), 'md'));
  model.append(make(doc, 'span', 'mdl-tile-name', str(r.text)), icon(doc, 'chevron-down', 16));
  const eff = make(doc, 'span', 'mdl-tile-eff');
  const word = effortText.endsWith(' effort') ? effortText.slice(0, -' effort'.length) : '';
  if (word) eff.append(make(doc, 'b', null, word), doc.createTextNode(' effort'));
  else eff.textContent = effortText;
  tile.append(make(doc, 'span', 'mdl-tile-role', r.name), make(doc, 'span', 'mdl-tile-sub', str(r.sub)));
  if (covers) tile.append(make(doc, 'span', 'mdl-tile-covers', covers));
  tile.append(model, eff);
  return tile;
}

function jobRow(doc, r) {
  const row = make(doc, 'div', 'drow mdl-job-row');
  row.dataset.setting = r.id;
  const txt = make(doc, 'div', 'mdl-job-txt');
  txt.append(make(doc, 'span', 'mdl-job-name', r.name), make(doc, 'span', 'mdl-job-sub', str(r.sub)));
  const control = make(doc, 'div', 'drow-control');
  const effort = str(r.effort);
  const pick = button(doc, null, { cls: r.inherit ? 'mdl-pick inherit' : 'mdl-pick' });
  pick.setAttribute('aria-haspopup', 'menu');
  pick.setAttribute('aria-expanded', 'false');
  pick.setAttribute('aria-label', `Model for ${r.name}: ${r.text}${effort ? `, effort ${effort}` : ''}`);
  if (r.model) pick.append(modelMark(doc, withUpstream(r.model), 'sm'));
  pick.append(make(doc, 'span', 'mdl-pick-text', str(r.text)));
  if (effort) pick.append(make(doc, 'span', 'mdl-pick-eff', ` · ${effort}`));
  pick.append(icon(doc, 'chevron-down', 14));
  control.append(pick);
  if (r.canTest) {
    const t = button(doc, 'Test', { size: 'sm', variant: 'quiet', cls: 'mdl-job-test' });
    t.setAttribute('aria-label', `Test the model for ${r.name}`);
    control.append(t);
  }
  if (r.own) {
    const x = button(doc, null, { size: 'sm', variant: 'quiet', cls: 'btn-icon mdl-job-clear' });
    x.setAttribute('aria-label', `Remove the override for ${r.name}`);
    x.append(icon(doc, 'x', 14));
    control.append(x);
  }
  row.append(txt, control);
  return row;
}

function jobCard(doc, s) {
  const card = make(doc, 'section', 'card drows mdl-job-card');
  card.id = `jobs-${s.key}`;
  card.dataset.section = s.key;
  card.dataset.minLevel = 'advanced';
  card.setAttribute('aria-label', s.title);
  const head = make(doc, 'div', 'card-head mdl-card-h');
  head.append(make(doc, 'h2', null, s.title), make(doc, 'span', 'badge', String(s.count)));
  if (str(s.overrideLabel)) {
    const over = button(doc, null, { size: 'sm', cls: 'mdl-override' });
    over.setAttribute('aria-haspopup', 'dialog');
    over.setAttribute('aria-expanded', 'false');
    over.append(icon(doc, 'plus', 14), doc.createTextNode(s.overrideLabel));
    head.append(over);
  }
  card.append(head);
  if (str(s.note)) card.append(make(doc, 'p', 'mdl-job-note', s.note));
  for (const r of s.rows || []) card.append(jobRow(doc, r));
  if (str(s.moreText) || s.canFold) {
    const more = make(doc, 'div', 'mdl-more-line');
    more.append(make(doc, 'span', null, str(s.moreText)));
    if (s.canFold) {
      const all = button(doc, s.showingAll ? 'Show less' : 'Show all', { size: 'sm', variant: 'quiet', cls: 'mdl-show-all' });
      all.dataset.minLevel = 'expert';
      more.append(all);
    }
    card.append(more);
  }
  return card;
}

export function renderJobs(vm, { doc = globalThis.document, engines = null, locks = [] } = {}) {
  const root = make(doc, 'div', 'mdl-jobs');
  const harness = block(doc, 'Harness', 'expert');
  harness.append(renderHarnessTiles(doc, { engines, locks, picked: vm.engine, defaultEngine: vm.defaultEngine, showDefault: true }));
  const roles = block(doc, 'Roles', 'simple');
  roles.id = 'jobs-roles';
  const tiles = make(doc, 'div', 'mdl-tiles');
  for (const r of vm.roles || []) tiles.append(roleTile(doc, r));
  roles.append(tiles);
  root.append(harness, harnessLine(doc, vm), roles);
  for (const s of vm.sections || []) root.append(jobCard(doc, s));
  const bar = make(doc, 'div', 'mdl-savebar');
  bar.hidden = !vm.dirty;
  bar.append(make(doc, 'span', 'note', str(vm.dirtyText)), button(doc, 'Discard', { cls: 'btn mdl-discard' }), button(doc, 'Save', { variant: 'primary', cls: 'mdl-save' }));
  root.append(bar);
  return root;
}

const GROUPS = Object.freeze([['deep', 'Follow Deep thinking'], ['quick', 'Follow Quick jobs'], ['everyday', 'Follow Everyday tasks'], [null, "Use Worca's default"]]);
const OPEN = new WeakMap();

export function openOverrideMenu({ doc, win, anchor, section, onPick }) {
  const prev = OPEN.get(doc);
  if (prev) {
    prev.close();
    if (prev.anchor === anchor) return { close() {} };
  }
  const view = win || doc.defaultView;
  const sec = section && typeof section === 'object' ? section : {};
  const label = str(sec.overrideLabel);
  const choices = Array.isArray(sec.choices) ? sec.choices.filter((c) => c && str(c.id)) : [];
  const root = make(doc, 'div', 'menu mdl-over-pop');
  root.setAttribute('role', 'dialog');
  if (label) root.setAttribute('aria-label', label);
  let closed = false;

  let field = null;
  if (sec.key === 'steps') {
    field = make(doc, 'input', 'input input-sm');
    field.type = 'search';
    field.placeholder = 'Find a step';
    field.setAttribute('aria-label', 'Find a step');
    field.setAttribute('autocomplete', 'off');
    root.append(field);
  }
  const list = make(doc, 'div');
  list.setAttribute('role', 'menu');
  if (label) list.setAttribute('aria-label', label);
  root.append(list);

  const groups = [];
  for (const [role, words] of GROUPS) {
    const mine = choices.filter((c) => (c.group || null) === role);
    if (!mine.length) continue;
    const head = make(doc, 'div', 'menu-h');
    head.setAttribute('role', 'presentation');
    const n = make(doc, 'span', 'mdl-over-n', String(mine.length));
    head.append(make(doc, 'span', null, words), n);
    list.append(head);
    const items = mine.map((c) => {
      const b = button(doc, null, { cls: 'menu-item' });
      b.setAttribute('role', 'menuitem');
      b.tabIndex = -1;
      b.dataset.setting = c.id;
      b.append(make(doc, 'span', null, str(c.name)));
      if (c.taken) {
        b.disabled = true;
        b.setAttribute('aria-disabled', 'true');
        b.append(make(doc, 'span', 'mdl-over-hint', 'has its own model'));
      }
      b.addEventListener('click', () => {
        if (b.disabled) return;
        close(true);
        if (typeof onPick === 'function') onPick(c.id);
      });
      list.append(b);
      return { b, name: str(c.name).toLowerCase() };
    });
    groups.push({ head, n, items });
  }
  let none = null;
  if (field) {
    none = make(doc, 'div', 'menu-h mdl-over-none', 'No step matches');
    none.setAttribute('role', 'presentation');
    none.hidden = true;
    list.append(none);
  }

  const enabled = () => [...list.querySelectorAll('[role="menuitem"]')].filter((b) => !b.hidden && !b.disabled);
  const rove = (b) => {
    for (const x of list.querySelectorAll('[role="menuitem"]')) x.tabIndex = -1;
    if (b) b.tabIndex = 0;
  };
  const focusItem = (b) => {
    if (!b) return;
    rove(b);
    try { b.focus(); } catch {}
  };
  const place = () => placeFlyout(root, anchor, { mode: 'down', fit: true, win: view });

  function filter() {
    const q = field.value.trim().toLowerCase();
    let any = false;
    for (const g of groups) {
      let shown = 0;
      for (const it of g.items) {
        const on = !q || it.name.includes(q);
        it.b.hidden = !on;
        if (on) shown += 1;
      }
      g.head.hidden = !shown;
      g.n.textContent = String(shown);
      if (shown) any = true;
    }
    none.hidden = any;
    rove(enabled()[0]);
    place();
  }

  function close(refocus) {
    if (closed) return;
    closed = true;
    doc.removeEventListener('keydown', onEscape, true);
    doc.removeEventListener('pointerdown', onPointerDown, true);
    doc.removeEventListener('focusin', onFocusIn, true);
    doc.removeEventListener('scroll', onScroll, true);
    if (view) view.removeEventListener('resize', place);
    root.remove();
    anchor.setAttribute('aria-expanded', 'false');
    if (OPEN.get(doc)?.anchor === anchor) OPEN.delete(doc);
    if (refocus) { try { anchor.focus(); } catch {} }
  }

  function onEscape(e) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    close(true);
  }
  const outside = (t) => !!t && t.nodeType === 1 && !root.contains(t) && !anchor.contains(t);
  function onPointerDown(e) { if (outside(e.target)) close(false); }
  function onFocusIn(e) { if (outside(e.target)) close(false); }
  function onScroll(e) { if (!(e.target && e.target.nodeType === 1 && root.contains(e.target))) place(); }

  if (field) {
    field.addEventListener('input', filter);
    field.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown') return;
      e.preventDefault();
      focusItem(enabled()[0]);
    });
  }
  list.addEventListener('keydown', (e) => {
    const items = enabled();
    if (!items.length) return;
    const at = items.indexOf(doc.activeElement);
    const go = (i) => focusItem(items[(i + items.length) % items.length]);
    if (e.key === 'ArrowDown') { e.preventDefault(); go(at + 1); }
    else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (at === 0 && field) { try { field.focus(); } catch {} }
      else go(at < 0 ? -1 : at - 1);
    }
    else if (e.key === 'Home') { e.preventDefault(); go(0); }
    else if (e.key === 'End') { e.preventDefault(); go(items.length - 1); }
  });

  doc.body.append(root);
  place();
  anchor.setAttribute('aria-expanded', 'true');
  const handle = { anchor, close: () => close(false) };
  OPEN.set(doc, handle);
  rove(enabled()[0]);
  if (field) { try { field.focus(); } catch {} }
  else focusItem(enabled()[0]);
  doc.addEventListener('keydown', onEscape, true);
  doc.addEventListener('pointerdown', onPointerDown, true);
  doc.addEventListener('focusin', onFocusIn, true);
  doc.addEventListener('scroll', onScroll, true);
  if (view) view.addEventListener('resize', place);
  return { close: () => close(false) };
}
