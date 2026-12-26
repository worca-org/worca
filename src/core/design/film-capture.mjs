import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { exportFilm } from '../../../assets/promo-kit/tools/export.mjs';
import { abortError } from '../async-util.mjs';

const NO_DNS = '--host-resolver-rules=MAP * ~NOTFOUND';

// Why: The request guard misses a WebSocket and a worker's fetch: these two settings stop them.
export const CAPTURE_CHROME = Object.freeze({ fileAccess: false, args: Object.freeze([NO_DNS]) });

const stopError = () => abortError('the video was stopped');

export async function guardCapture(browser, htmlPath) {
  const own = pathToFileURL(resolve(htmlPath)).href;
  const state = { left: false };
  let frame = null;
  browser.on((m) => {
    if (m.method !== 'Fetch.requestPaused' || m.sessionId !== browser.sessionId) return;
    const { requestId, request, resourceType, frameId } = m.params;
    const first = frame === null && resourceType === 'Document' && String(request?.url ?? '').split(/[?#]/)[0] === own;
    if (first) {
      frame = frameId;
      // Why: A page that closes first rejects this call; unhandled, that would crash the render.
      browser.page('Fetch.continueRequest', { requestId }).catch(() => {});
      return;
    }
    // Why: Without this catch, a browser that closes first kills the render with an unhandled rejection.
    browser.page('Fetch.failRequest', { requestId, errorReason: 'Aborted' }).catch(() => {});
    if (resourceType === 'Document' && frameId === frame && !state.left) {
      state.left = true;
      Promise.resolve(browser.close()).catch(() => {});
    }
  });
  await browser.page('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  return state;
}

function runFfmpeg(ffmpeg, args, signal) {
  return new Promise((res, rej) => {
    if (signal?.aborted) { rej(stopError()); return; }
    const p = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let err = '';
    const onAbort = () => { try { p.kill('SIGKILL'); } catch {} };
    signal?.addEventListener('abort', onAbort, { once: true });
    p.stderr?.on('data', (d) => { err = (err + d).slice(-2000); });
    p.on('error', (e) => { signal?.removeEventListener('abort', onAbort); rej(e); });
    p.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) rej(stopError());
      else if (code === 0) res();
      else rej(new Error(`ffmpeg could not mix the sound: ${err.trim().split('\n').at(-1) || `exit ${code}`}`));
    });
  });
}

export async function renderFilmJob(job, { chrome, ffmpeg, signal = null, onProgress = null } = {}) {
  if (job.mix) await runFfmpeg(ffmpeg, job.mix, signal);
  const guards = [];
  let made;
  try {
    made = await exportFilm({
      html: job.html, out: job.out, audio: job.audio, scale: job.scale, crf: job.crf, preset: job.preset, quality: job.quality,
      chrome, ffmpeg, workers: job.workers, signal, onProgress,
      chromeOptions: { fileAccess: CAPTURE_CHROME.fileAccess, args: [...CAPTURE_CHROME.args] },
      onBrowser: async (browser) => { guards.push(await guardCapture(browser, job.html)); },
    });
  } catch (e) {
    if (!signal?.aborted && guards.some((g) => g.left)) throw new Error('the film tried to open another page');
    throw e;
  }
  if (made.frames !== made.expectedFrames) throw new Error(`the video holds ${made.frames} of its ${made.expectedFrames} frames`);
  return { frames: made.frames, seconds: made.duration, bytes: made.bytes, violations: made.violations ?? [] };
}
