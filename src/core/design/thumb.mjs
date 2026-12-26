import { randomBytes } from 'node:crypto';
import { mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromeNoSandbox, screenshotArgs } from '../../../assets/deck-preview/chrome.mjs';
import { assembleDesign } from './assemble.mjs';
import { readExportPlan } from './export.mjs';
import { thumbStillCss } from './kinds.mjs';
import { designWorkDir, distDir, thumbFile } from './paths.mjs';
import { designChrome, RENDER_TIMEOUTS, renderQueue, runChrome, staticDoc } from './render.mjs';
import { getDesign } from './store.mjs';
import { errText } from '../../shared/error-text.mjs';

const FAIL_WAIT_MS = 600_000;
const NO_CHROME_WAIT_MS = 60_000;
const DEFAULT_WIDTH = 1440;

function fileStat(file) {
  try {
    const s = statSync(file(), { throwIfNoEntry: false });
    return s?.isFile() ? s : null;
  } catch {
    return null;
  }
}

function distStamp(id) {
  return fileStat(() => join(distDir(id), 'index.html'))?.mtimeMs ?? null;
}

export function thumbViewport(plan) {
  const w = plan?.canvas?.w;
  const width = Number.isInteger(w) && w > 0 ? w : DEFAULT_WIDTH;
  return { width, height: Math.round((width * 10) / 16) };
}

export function thumbUrl(id) {
  const s = fileStat(() => thumbFile(id));
  return s ? `/api/design/${id}/thumb?v=${Math.floor(s.mtimeMs)}` : null;
}

export function needsThumb(id) {
  const dist = distStamp(id);
  if (dist === null) return false;
  const thumb = fileStat(() => thumbFile(id));
  return !thumb || thumb.mtimeMs < dist;
}

export function createThumbs({
  chrome = designChrome, queue = renderQueue, run = runChrome, notify = () => {}, now = Date.now, held = () => false,
} = {}) {
  const inFlight = new Set();
  const failedAt = new Map();
  let noChromeAt = null;

  const current = (id, stamp) => getDesign(id)?.status === 'done' && distStamp(id) === stamp && !held(id);

  async function render(id, stamp, bin) {
    if (!current(id, stamp)) return;
    const design = getDesign(id);
    const plan = readExportPlan(design);
    const html = staticDoc(assembleDesign({ workDir: designWorkDir(id), plan, mode: 'standalone', sound: false }).html, { extraCss: thumbStillCss(design.kind) });
    const tmp = mkdtempSync(join(tmpdir(), 'worca-design-thumb-'));
    try {
      const htmlPath = join(tmp, 'index.html');
      const pngPath = join(tmp, 'thumb.png');
      writeFileSync(htmlPath, html);
      const args = screenshotArgs({ htmlPath, pngPath, ...thumbViewport(plan), noSandbox: chromeNoSandbox() });
      const r = await run(bin, args, { outFile: pngPath, timeoutMs: RENDER_TIMEOUTS.thumbMs });
      if (!r?.ok) throw new Error(r?.reason || 'no picture');
      const part = `${thumbFile(id)}.tmp-${randomBytes(4).toString('hex')}`;
      try {
        await copyFile(pngPath, part);
        // Why: A restore can rebuild dist/ during the copy: without this check the old picture would stay.
        if (!current(id, stamp)) { rmSync(part, { force: true }); return; }
        renameSync(part, thumbFile(id));
      } catch (e) {
        try { rmSync(part, { force: true }); } catch {}
        if (e?.code === 'ENOENT') return;
        throw e;
      }
      failedAt.delete(id);
      const thumb = thumbUrl(id);
      if (thumb) notify({ type: 'design-thumb', designId: id, thumb, ts: Date.now() });
    } finally {
      try { rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch {}
    }
  }

  function ensure(design) {
    try {
      const id = design?.id;
      if (design?.status !== 'done' || !needsThumb(id) || inFlight.has(id)) return;
      const dist = distStamp(id);
      const failed = failedAt.get(id);
      if (failed && failed.dist === dist && now() - failed.at < FAIL_WAIT_MS) return;
      if (noChromeAt !== null && now() - noChromeAt < NO_CHROME_WAIT_MS) return;
      const bin = chrome();
      if (!bin) {
        noChromeAt = now();
        return;
      }
      noChromeAt = null;
      inFlight.add(id);
      let job;
      try { job = queue.run(() => render(id, dist, bin)); } catch (e) { job = Promise.reject(e); }
      Promise.resolve(job)
        .catch((e) => {
          failedAt.set(id, { at: now(), dist });
          console.warn(`[worca-design] thumbnail of ${id} failed: ${errText(e)}`);
        })
        .finally(() => inFlight.delete(id));
    } catch (e) {
      console.warn(`[worca-design] thumbnail check failed: ${errText(e)}`);
    }
  }

  return { ensure };
}
