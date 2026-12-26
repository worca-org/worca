import { isBoardKind } from '../../../src/shared/design-names.mjs';

export const BOARD_CANVAS = Object.freeze({ w: 1920, h: 1080 });

const PAD = 16;
const GAP = 12;
const TILE_MIN_W = 200;
const SCALE_STEPS = 1e6;
const DECK_BOARD_FOOT = 92;
const FILM_BOARD_FOOT = 86;
const TIMELINE_H = 128;
const PAGE_W = 1280;
const PAGE_H = 720;
export const RAIL_W = 148;
const RAIL_MIN_STAGE = 560;
const FIT_SIDES = 48;
const DECK_FIT_FOOT = 100;
const DECK_FIT_HUD = 76;
const DECK_FIT_TOP = 16;
const FILM_FIT_FOOT = 96;
const FILM_FIT_HUD = 76;
const FILM_FIT_TOP = 14;
const TILE_R = 8;
const BOARD_BG = '#101217';

const NOUNS = Object.freeze({ web: 'section', presentation: 'slide', pitch: 'slide', video: 'scene', document: 'section' });

export function unitNoun(kind, n) {
  const noun = Object.hasOwn(NOUNS, kind) ? NOUNS[kind] : NOUNS.web;
  return n === 1 ? noun : `${noun}s`;
}

export function boardLayout({ n, cw, availH, canvas }) {
  if (!Number.isSafeInteger(n) || n < 1) return null;
  const byW = (cols) => (cw - 2 * PAD - GAP * (cols - 1)) / cols;
  let cols = 1;
  let raw = -Infinity;
  for (let c = 1; c <= n; c += 1) {
    const rows = Math.ceil(n / c);
    const w = Math.min(byW(c), ((availH - GAP * (rows - 1)) / rows) * (canvas.w / canvas.h));
    if (w > raw) {
      raw = w;
      cols = c;
    }
  }
  let forced = false;
  if (raw < TILE_MIN_W) {
    cols = 1;
    for (let c = n; c >= 1; c -= 1) {
      if (byW(c) >= TILE_MIN_W) {
        cols = c;
        break;
      }
    }
    raw = byW(cols);
    forced = true;
  }
  const rows = Math.ceil(n / cols);
  const s = Math.floor((raw / canvas.w) * SCALE_STEPS) / SCALE_STEPS;
  const tileW = canvas.w * s;
  const tileH = canvas.h * s;
  const fits = !forced && rows * tileH + GAP * (rows - 1) <= availH + 0.5;
  return { cols, rows, s, tileW, tileH, gap: GAP, pad: PAD, fits };
}

function fitted(s) {
  const w = PAGE_W * s;
  return { w, h: (w * 9) / 16 };
}

export function stageRegions({ kind, docMode, cw, ch }) {
  const film = kind === 'video';
  const timeline = film ? { x: 0, y: ch - TIMELINE_H, w: cw, h: TIMELINE_H } : null;
  const out = {
    board: false, frame: { x: 0, y: 0, w: cw, h: ch }, availH: ch, padB: 0, rail: null, timeline, transport: false,
    hudRaised: film,
  };
  if (!isBoardKind(kind)) return out;
  if (docMode !== 'run') {
    if (!film) return { ...out, board: true, availH: ch - DECK_BOARD_FOOT, padB: DECK_BOARD_FOOT - PAD };
    return {
      ...out, board: true, frame: { x: 0, y: 0, w: cw, h: ch - TIMELINE_H }, availH: ch - TIMELINE_H - FILM_BOARD_FOOT,
      padB: FILM_BOARD_FOOT - PAD,
    };
  }
  if (film) {
    const { w, h } = fitted(Math.min((cw - FIT_SIDES) / PAGE_W, (ch - TIMELINE_H - FILM_FIT_FOOT) / PAGE_H));
    const y = Math.max(FILM_FIT_TOP, (ch - TIMELINE_H - FILM_FIT_HUD - h) / 2);
    return { ...out, frame: { x: (cw - w) / 2, y, w, h }, availH: h, transport: true };
  }
  const railW = cw < RAIL_MIN_STAGE ? 0 : RAIL_W;
  const { w, h } = fitted(Math.min((cw - railW - FIT_SIDES) / PAGE_W, (ch - DECK_FIT_FOOT) / PAGE_H));
  const frame = { x: railW + (cw - railW - w) / 2, y: Math.max(DECK_FIT_TOP, (ch - DECK_FIT_HUD - h) / 2), w, h };
  return { ...out, frame, availH: h, rail: railW > 0 ? { x: 0, y: 0, w: RAIL_W, h: ch } : null };
}

export function boardPost({ kind, docMode, n, cw, ch }) {
  if (!isBoardKind(kind) || docMode === 'run' || !(n > 0) || !(cw > 0) || !(ch > 0)) return null;
  const regions = stageRegions({ kind, docMode, cw, ch });
  const layout = boardLayout({ n, cw: regions.frame.w, availH: regions.availH, canvas: BOARD_CANVAS });
  if (!layout) return null;
  return { cols: layout.cols, s: layout.s, gap: layout.gap, pad: layout.pad, padB: regions.padB, r: TILE_R, bg: BOARD_BG };
}

export function kindChromeView({ kind, live, docMode, sections, stageW, stageH }) {
  return {
    kind, live, docMode, sections,
    regions: stageRegions({ kind, docMode, cw: stageW, ch: stageH }),
    board: boardPost({ kind, docMode, n: sections.length, cw: stageW, ch: stageH }),
  };
}

export function cursorLabel({ kind, job, part }) {
  return kind === 'video' && part === 'js' ? `${job} · timeline` : job;
}

export function guideSpan(clip) {
  if (!Array.isArray(clip) || clip.length !== 4) return null;
  const [x, y, w, h] = clip;
  return { h: [x, x + w], v: [y, y + h] };
}

export function tagSize(rect, s) {
  return [Math.round(rect[2] / s), Math.round(rect[3] / s)];
}
