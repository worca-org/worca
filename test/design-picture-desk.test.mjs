import { test, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { encodePNG } from '../assets/promo-kit/tools/analyze.mjs';
import { designDir, designWorkDir, ensureDesignFolders, picturesDir } from '../src/core/design/paths.mjs';
import { createPictureDesk, savePicture } from '../src/core/design/pictures.mjs';

useTempHome(after, 'worca-design-picture-desk-');
const outs = [];
after(() => { for (const d of outs) rmSync(d, { recursive: true, force: true }); });
const D = 'd_0000000000a1';
const png = (w, h) => Buffer.from(encodePNG(w, h, new Uint8Array(w * h * 3).fill(90)));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (pred, ms = 60_000) => { const end = Date.now() + ms; while (!(await pred())) { if (Date.now() > end) throw new Error('timed out'); await sleep(10); } };
const answer = (bytes = png(384, 256), extra = {}) => ({ bytes, ext: 'png', w: 1, h: 1, model: 'm', ms: 5, costUsd: 0.04, ...extra });
const desks = [];
beforeEach(() => { rmSync(designDir(D), { recursive: true, force: true }); ensureDesignFolders(D); });
afterEach(async () => { for (const d of desks.splice(0)) await d.close(); });
function rig(over = {}) {
  const r = { books: [], rows: [], frames: [], calls: [], kept: [] };
  r.desk = createPictureDesk({ designId: D, buildId: 'b_000000000001', workDir: designWorkDir(D), pollMs: 20,
    generate: async (o) => { r.calls.push(o); return answer(); }, save: (o) => savePicture({ designId: D, ...o }),
    keep: (o) => r.kept.push(o), book: (o) => r.books.push(o), emit: (f) => r.frames.push(f),
    record: (row) => { r.rows.push({ ...row, id: r.rows.length + 1 }); return r.rows.at(-1); }, ...over });
  desks.push(r.desk); return r;
}
const ask = (name, fields = {}) => {
  const body = { v: 1, name, shape: 'wide', prompt: 'A studio, no text', at: new Date().toISOString(), ...fields };
  const t = join(picturesDir(D), `.${name}.${process.hrtime.bigint()}.tmp`); writeFileSync(t, JSON.stringify(body)); renameSync(t, join(picturesDir(D), `${name}.ask.json`));
  return body.at;
};
const doneOf = async (name, { at, ms = 5000 } = {}) => { let d; await until(() => { try { d = JSON.parse(readFileSync(join(picturesDir(D), `${name}.done.json`), 'utf8')); return !at || d.at === at; } catch { return false; } }, ms); return d; };

test('each ask is made once: a touched ask, or one written again with the same bytes, is never made or booked again', async () => {
  const r = rig(); r.desk.start(); const P = picturesDir(D); const f = join(P, 'hero.ask.json');
  const at = ask('hero'); await doneOf('hero', { at });
  const later = new Date(Date.now() + 60000); utimesSync(f, later, later);
  await doneOf('second', { at: ask('second') });
  const t = join(P, '.hero.again.tmp'); writeFileSync(t, readFileSync(f)); renameSync(t, f);
  await doneOf('third', { at: ask('third') });
  assert.deepEqual([r.calls.length, r.books.length, r.rows.length, r.kept.length], [3, 3, 3, 3], 'one each for the three pictures');
});
