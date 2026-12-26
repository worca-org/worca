import { BOARD_CANVAS, RAIL_W } from './kind-view.mjs';
import { h } from '../dom.mjs';

const PAD = 12;
const GAP = 8;
const TILE_MAX_H = 72;
const TILE_MIN_H = 40;
const SCALE_STEPS = 1e6;
const THUMB_R = 4;
const RAIL_BG = '#0B0D11';
const STEP_KEYS = Object.freeze({ ArrowUp: -1, ArrowDown: 1 });

export function railTiles({ n, ch }) {
  const count = Number.isSafeInteger(n) && n > 0 ? n : 0;
  const fit = count > 0 ? (ch - 2 * PAD - GAP * (count - 1)) / count : TILE_MAX_H;
  const rawH = Math.max(TILE_MIN_H, Math.min(TILE_MAX_H, Number.isFinite(fit) ? fit : TILE_MAX_H));
  const s = Math.floor((rawH / BOARD_CANVAS.h) * SCALE_STEPS) / SCALE_STEPS;
  const tileW = BOARD_CANVAS.w * s;
  const tileH = BOARD_CANVAS.h * s;
  const frameH = count > 0 ? Math.ceil(count * tileH + (count - 1) * GAP) : 0;
  return { s, tileW, tileH, x: RAIL_W - tileW - PAD, top: PAD, gap: GAP, frameH };
}

export function deckIndexOf(id, runIds) {
  return Array.isArray(runIds) ? runIds.indexOf(id) : -1;
}

export function createDeckRail({ doc, host, openRailFrame, onGoto }) {
  let sections = [];
  let sectionsKey = '';
  let runIds = null;
  let visibleId = null;
  let ch = null;
  let geom = railTiles({ n: 0, ch: 0 });
  let ready = false;
  let postedS = null;
  let destroyed = false;
  let buttons = [];
  let frame = null;

  const make = (tag, cls) => h(doc, tag, cls);
  const rail = make('div', 'dz-rail');
  const scroll = make('div', 'dz-rail-scroll');
  const frameHost = make('div', 'dz-rail-frame-host');
  scroll.append(frameHost);
  rail.append(scroll);
  host.append(rail);

  function postBoard() {
    if (!ready || !frame) return;
    postedS = geom.s;
    frame.post('board', { cols: 1, s: geom.s, gap: GAP, pad: 0, padB: 0, r: THUMB_R, bg: RAIL_BG });
  }

  function onReady() {
    if (destroyed) return;
    ready = true;
    const iframe = frameHost.querySelector('iframe');
    if (iframe) {
      iframe.setAttribute('tabindex', '-1');
      iframe.setAttribute('aria-hidden', 'true');
    }
    postBoard();
  }

  frame = typeof openRailFrame === 'function' ? openRailFrame(frameHost, { onReady }) ?? null : null;

  function place() {
    scroll.style.height = `${geom.frameH + 2 * PAD}px`;
    Object.assign(frameHost.style, { left: `${geom.x}px`, top: `${geom.top}px`, width: `${geom.tileW}px`, height: `${geom.frameH}px` });
    buttons.forEach((b, i) => {
      Object.assign(b.style, {
        left: `${geom.x}px`, top: `${geom.top + i * (geom.tileH + GAP)}px`, width: `${geom.tileW}px`, height: `${geom.tileH}px`,
      });
    });
  }

  function paintRunIds() {
    for (const b of buttons) b.disabled = deckIndexOf(b.dataset.id, runIds) < 0;
  }

  function paintVisible() {
    for (const b of buttons) {
      if (b.dataset.id === visibleId) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    }
  }

  function go(b) {
    if (destroyed || b.disabled) return;
    const index = deckIndexOf(b.dataset.id, runIds);
    if (index >= 0) onGoto(index);
  }

  function onClick(e) {
    const b = e.target.closest?.('.dz-rail-tile');
    if (b && rail.contains(b)) go(b);
  }

  function onKey(e) {
    const step = Object.hasOwn(STEP_KEYS, e.key) ? STEP_KEYS[e.key] : 0;
    const from = step ? e.target.closest?.('.dz-rail-tile') : null;
    const at = from ? buttons.indexOf(from) : -1;
    if (at < 0) return;
    for (let i = at + step; i >= 0 && i < buttons.length; i += step) {
      if (buttons[i].disabled) continue;
      e.preventDefault();
      buttons[i].focus();
      go(buttons[i]);
      return;
    }
  }

  rail.addEventListener('click', onClick);
  rail.addEventListener('keydown', onKey);

  return {
    setSections(next) {
      if (destroyed) return;
      const list = Array.isArray(next) ? next : [];
      const key = JSON.stringify(list.map((s) => [s.id, s.job, s.status]));
      if (key === sectionsKey) return;
      sections = list;
      sectionsKey = key;
      for (const b of buttons) b.remove();
      buttons = sections.map((s, i) => {
        const b = make('button', s.status === 'failed' ? 'dz-rail-tile is-failed' : 'dz-rail-tile');
        b.type = 'button';
        b.dataset.id = s.id;
        b.setAttribute('aria-label', `Slide ${i + 1}: ${s.job}`);
        const num = make('span', 'dz-rail-num');
        num.textContent = String(i + 1);
        b.append(num);
        return b;
      });
      scroll.append(...buttons);
      if (ch !== null) geom = railTiles({ n: buttons.length, ch });
      place();
      paintRunIds();
      paintVisible();
      if (geom.s !== postedS) postBoard();
    },
    setRunIds(ids) {
      if (destroyed) return;
      runIds = Array.isArray(ids) ? [...ids] : null;
      paintRunIds();
    },
    setVisible(id) {
      if (destroyed) return;
      const b = buttons.find((x) => x.dataset.id === id);
      if (!b) return;
      visibleId = id;
      paintVisible();
      if (typeof b.scrollIntoView === 'function') b.scrollIntoView({ block: 'nearest' });
    },
    layout({ ch: h }) {
      if (destroyed || !Number.isFinite(h) || h === ch) return;
      ch = h;
      geom = railTiles({ n: buttons.length, ch });
      place();
      if (geom.s !== postedS) postBoard();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      rail.removeEventListener('click', onClick);
      rail.removeEventListener('keydown', onKey);
      rail.remove();
      frame?.destroy();
    },
  };
}
