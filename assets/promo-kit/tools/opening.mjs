#!/usr/bin/env node
// The opening of a promo film: its first 3 s, a frame every 0.25 s, on one sheet, with the facts the review rules on —
// a blank first frame, the first visible change, a fade in from nothing (headless Chrome, deterministic seeks).
//   node promo-kit/tools/opening.mjs --promo <promoDir> --sheet <out.jpg> [--json <out.json>]
// Prints the result as JSON; `weak` lists what breaks the opening rules (empty: a strong opening).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, openFilm, parseArgs } from './cdp.mjs';
import { decodePNG } from './analyze.mjs';
import { contactSheet } from './sheet.mjs';

const OPENING_PIXEL_DELTA = 12;        // grey levels: a real change, not encoder noise
const OPENING_CHANGED_SHARE = 0.0002;  // 0.02 % of the pixels: a moving cursor, a typed word, a panel
const OPENING_FADE_SHARE = 0.05;       // a fade step changes much of the picture at once; typing or a cursor does not
const OPENING_FADE_MEAN = 2;           // grey levels per pixel on average: a slow fade moves every pixel a little each step
const OPENING_FADE_FROM = 1 / 4;       // of the peak contrast: a fade starts from a near-blank picture, not from a hook card
const OPENING_FADE_NEAR_BLANK = 3;     // grey levels, whatever comes later: a light plate pushed in before a bold card is no fade
export const FIRST_MOTION_BY = 1.5;    // seconds: something visibly changes by then

/** Facts about the opening from grey frames (one byte per pixel, all the same size) `every` seconds apart. */
export function openingStats(frames, every) {
  const rows = [];
  let prev = null;
  frames.forEach((data, i) => {
    let sum = 0, sq = 0, changed = 0, moved = 0;
    for (let k = 0; k < data.length; k++) {
      const v = data[k];
      sum += v; sq += v * v;
      if (prev) {
        const dv = Math.abs(v - prev[k]);
        moved += dv;
        if (dv > OPENING_PIXEL_DELTA) changed += 1;
      }
    }
    const mean = data.length ? sum / data.length : 0;
    rows.push({
      t: Math.round(i * every * 100) / 100,
      contrast: Math.round(Math.sqrt(Math.max(0, (data.length ? sq / data.length : 0) - mean * mean)) * 10) / 10,
      changed: prev && data.length ? Math.round((changed / data.length) * 10000) / 10000 : 0,
      moved: prev && data.length ? Math.round((moved / data.length) * 10) / 10 : 0,
    });
    prev = data;
  });
  const peak = rows.reduce((m, r) => Math.max(m, r.contrast), 0);
  const first = rows.find((r, i) => i > 0 && r.changed >= OPENING_CHANGED_SHARE);
  let rising = 0, from = 0, fadeIn = false;
  for (let i = 1; i < rows.length && !fadeIn && rows[i - 1].contrast < peak / 2; i++) {
    const step = rows[i].changed >= OPENING_FADE_SHARE || rows[i].moved >= OPENING_FADE_MEAN;
    rising = rows[i].contrast > rows[i - 1].contrast && step ? rising + 1 : 0;
    if (rising === 1) from = rows[i - 1].contrast;
    fadeIn = rising >= 2 && from <= Math.min(peak * OPENING_FADE_FROM, OPENING_FADE_NEAR_BLANK);
  }
  return {
    frames: rows,
    blank: rows.filter((r) => r.contrast <= 1.5).length,
    firstChangeAt: first ? first.t : null,
    fadeIn,
  };
}

/** What makes this opening weak, in words; [] for a strong one. */
export function openingVerdict(stats) {
  const weak = [];
  if (!stats.frames.length) return ['no frames could be read'];
  if (stats.frames[0].contrast <= 1.5) weak.push('the first frame is blank: the product must already be on screen at 0.0 s');
  if (stats.firstChangeAt === null || stats.firstChangeAt > FIRST_MOTION_BY) weak.push(`nothing moves by ${FIRST_MOTION_BY} s (first change: ${stats.firstChangeAt ?? 'none'})`);
  if (stats.fadeIn) weak.push('it fades in from a blank stage');
  return weak;
}

const grey = ({ width, height, rgb }) => {
  const out = new Uint8Array(width * height);
  for (let i = 0; i < out.length; i++) out[i] = (rgb[i * 3] * 299 + rgb[i * 3 + 1] * 587 + rgb[i * 3 + 2] * 114) / 1000;
  return out;
};

/** Render the first `seconds` at `every` s steps (12 frames), measure them, and write one sheet to `sheet`. */
export async function openingCheck({ html, sheet, chrome, seconds = 3, every = 0.25, scale = 0.25 } = {}) {
  const work = mkdtempSync(join(tmpdir(), 'promo-opening-'));
  try {
    const b = await launch({ scale, chrome });
    const files = []; const greys = [];
    try {
      const film = await openFilm(b, html);
      for (let i = 0; i * every < seconds - 1e-9; i++) {
        const t = +(i * every).toFixed(2);
        await film.seek(t);
        const buf = await b.capture({ format: 'png' });
        const f = join(work, `f${String(i).padStart(3, '0')}_${t.toFixed(2).padStart(7, '0')}.png`);
        writeFileSync(f, buf);
        files.push(f);
        greys.push(grey(decodePNG(buf)));
      }
    } finally { await b.close(); }
    const stats = openingStats(greys, every);
    if (sheet) { mkdirSync(dirname(resolve(sheet)), { recursive: true }); await contactSheet({ images: files, out: resolve(sheet), cols: 4, thumb: 480, chrome }); }
    return { sheet: sheet ? resolve(sheet) : null, every, ...stats, weak: openingVerdict(stats) };
  } finally { rmSync(work, { recursive: true, force: true }); }
}

const isMain = () => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (process.argv[1] && isMain()) {
  const A = parseArgs(process.argv.slice(2));
  if (!A.promo) { console.error('usage: opening.mjs --promo <promoDir> --sheet <out.jpg> [--json <out.json>]'); process.exit(1); }
  try {
    const r = await openingCheck({ html: join(resolve(A.promo), 'film', 'index.html'), sheet: A.sheet || null });
    const text = JSON.stringify({ ...r, frames: r.frames.map((f) => `${f.t}s contrast ${f.contrast} changed ${f.changed}`) }, null, 1);
    if (A.json) writeFileSync(resolve(A.json), text);
    console.log(text);
    process.exit(0);
  } catch (e) { console.error(e.stack || e.message); process.exit(1); }
}
