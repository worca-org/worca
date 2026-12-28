import { KIND_ICONS, kindWord, tileMeta } from './library.mjs';
import { h } from '../dom.mjs';
import { END_BUILD_STATUSES, OPEN_BUILD_STATUSES } from '../../../src/shared/design-names.mjs';
import { isObj } from '../../../src/shared/is.mjs';

export const PAGE = 10;
const NO_DESIGNS = 'No designs yet. Pick a format above to start one.';

const LOADING_DELAY_MS = 300;
const REFETCH_MS = 200;
const LIST_URL = '/api/design';

const titleOf = (row) => (isObj(row) && typeof row.title === 'string' && row.title ? row.title : 'Untitled design');

let gridSeq = 0;

export function filterDesigns(rows, query) {
  const words = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return rows.slice();
  return rows.filter((row) => {
    const hay = `${titleOf(row)} ${kindWord(isObj(row) ? row.kind : null)}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

export function shownDesigns(rows, { query = '', count = PAGE } = {}) {
  if (String(query ?? '').trim()) return { list: filterDesigns(rows, query), more: false };
  return { list: rows.slice(0, count), more: rows.length > count };
}

export function createDesignsGrid({ doc, win, fetch: fetchFn, navigate, now = () => Date.now() }) {
  const make = (tag, cls, text) => h(doc, tag, cls, text);

  const el = make('div', 'dz-designs');
  const body = make('div', 'dz-lib-body');
  const find = make('input', 'input dz-find');
  find.type = 'search';
  find.placeholder = 'Search designs';
  find.setAttribute('aria-label', 'Search designs');
  find.hidden = true;
  const grid = make('div', 'dz-grid');
  grid.id = `dz-grid-${++gridSeq}`;
  const none = make('p', 'empty-line dz-find-none');
  const foot = make('div', 'dz-lib-foot');
  const button = make('button', 'btn btn-sm', 'More designs');
  button.type = 'button';
  button.setAttribute('data-dz-more-designs', '');
  button.setAttribute('aria-controls', grid.id);
  foot.append(button);
  body.append(grid, foot);
  body.hidden = true;
  el.append(body);

  let destroyed = false;
  let seq = 0;
  let loadingTimer = null;
  let refetchTimer = null;
  let loadLine = null;
  let errLine = null;
  let rows = [];
  let painted = null;
  let count = PAGE;
  const tiles = new Map();

  function noPicture(kind) {
    const icon = make('span', 'dz-thumb-none');
    icon.innerHTML = Object.hasOwn(KIND_ICONS, kind) ? KIND_ICONS[kind] : KIND_ICONS.web;
    return icon;
  }

  function paintThumb(span, row) {
    if (typeof row.thumb !== 'string' || !row.thumb) {
      span.replaceChildren(noPicture(row.kind));
      return;
    }
    const img = make('img');
    img.setAttribute('alt', '');
    img.setAttribute('loading', 'lazy');
    img.addEventListener('error', () => {
      if (img.parentNode === span) span.replaceChildren(noPicture(row.kind));
    });
    img.setAttribute('src', row.thumb);
    span.replaceChildren(img);
  }

  function tileFor(row) {
    const href = `#design/${encodeURIComponent(row.id)}`;
    const tile = make('a', 'dz-tile');
    tile.setAttribute('href', href);
    const thumb = make('span', 'dz-thumb');
    const meta = make('span', 'dz-tile-m', tileMeta(row, now()));
    tile.append(thumb, make('span', 'dz-tile-t', titleOf(row)), meta);
    paintThumb(thumb, row);
    tile.addEventListener('click', (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      navigate?.(href);
    });
    tiles.set(row.id, { row, thumb, meta });
    return tile;
  }

  function paint(focusTo = null) {
    const answered = painted !== null;
    const few = rows.length <= PAGE;
    if (few) find.value = '';
    find.hidden = few;
    const query = find.value.trim();
    const { list, more } = shownDesigns(rows, { query, count });
    const hadFocus = doc.activeElement === button;
    tiles.clear();
    grid.replaceChildren(...list.map(tileFor));
    body.hidden = !answered;
    const line = query && !list.length ? `No designs match “${query}”.` : answered && !rows.length ? NO_DESIGNS : '';
    if (line) {
      none.textContent = line;
      if (none.previousElementSibling !== grid) grid.after(none);
    } else {
      none.remove();
    }
    foot.hidden = !more;
    if (!more && (hadFocus || focusTo !== null)) ((focusTo !== null && grid.children[focusTo]) || grid.lastElementChild)?.focus();
  }

  function paintList(list) {
    const next = list.filter((d) => isObj(d) && typeof d.id === 'string' && d.id);
    const json = JSON.stringify(next);
    if (json === painted) return;
    rows = next;
    painted = json;
    paint();
  }

  function patchRow(designId, patch) {
    const row = rows.find((r) => r.id === designId);
    if (!row) return;
    Object.assign(row, patch);
    painted = JSON.stringify(rows);
    const t = tiles.get(designId);
    if (!t) return;
    if ('status' in patch) t.meta.textContent = tileMeta(row, now());
    if ('thumb' in patch) paintThumb(t.thumb, row);
  }

  function showFailure() {
    const retry = make('button', 'btn btn-sm', 'Try again');
    retry.type = 'button';
    retry.addEventListener('click', () => { void load(); });
    const acts = make('span', 'el-acts');
    acts.append(retry);
    const line = make('p', 'empty-line is-err dz-lib-err');
    line.setAttribute('role', 'alert');
    line.append(make('span', 'el-t', 'Could not load designs'), make('span', null, 'Nothing changed.'), acts);
    errLine?.remove();
    errLine = line;
    el.append(line);
  }

  function showLoading() {
    loadingTimer = null;
    errLine?.remove();
    errLine = null;
    loadLine = make('p', 'empty-line dz-lib-load', 'Loading designs…');
    loadLine.setAttribute('aria-busy', 'true');
    el.append(loadLine);
  }

  function endLoading() {
    if (loadingTimer !== null) win.clearTimeout(loadingTimer);
    loadingTimer = null;
    loadLine?.remove();
    loadLine = null;
  }

  async function load() {
    if (destroyed) return;
    const my = ++seq;
    if (!loadLine && loadingTimer === null) loadingTimer = win.setTimeout(showLoading, LOADING_DELAY_MS);
    let list = null;
    try {
      const res = await fetchFn(LIST_URL);
      list = res.ok ? await res.json() : null;
    } catch {
      list = null;
    }
    if (destroyed || my !== seq) return;
    endLoading();
    if (Array.isArray(list)) {
      errLine?.remove();
      errLine = null;
      paintList(list);
    } else {
      showFailure();
    }
  }

  function refetchSoon() {
    if (refetchTimer !== null) return;
    refetchTimer = win.setTimeout(() => {
      refetchTimer = null;
      if (!el.closest('.hidden, [hidden]')) void load();
    }, REFETCH_MS);
  }

  find.addEventListener('input', () => paint());
  find.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || e.defaultPrevented || find.value === '') return;
    find.value = '';
    paint();
    e.preventDefault();
  });
  button.addEventListener('click', () => {
    const from = grid.children.length;
    count += PAGE;
    paint(from);
  });
  paint();

  return {
    el,
    find,
    open: () => load(),
    reset() {
      if (destroyed) return;
      count = PAGE;
      find.value = '';
      paint();
    },
    pushFrame(f) {
      if (destroyed || !isObj(f)) return;
      if (f.type === 'design-build') {
        if (OPEN_BUILD_STATUSES.includes(f.status)) patchRow(f.designId, { status: f.status });
        else if (END_BUILD_STATUSES.includes(f.status)) refetchSoon();
      } else if (f.type === 'design-thumb') {
        if (typeof f.thumb === 'string' || f.thumb === null) patchRow(f.designId, { thumb: f.thumb });
      } else if (f.type === 'design-restored') {
        refetchSoon();
      }
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      endLoading();
      if (refetchTimer !== null) win.clearTimeout(refetchTimer);
      refetchTimer = null;
      tiles.clear();
      el.remove();
      find.remove();
    },
  };
}
