import { spawn } from 'node:child_process';
import { existsSync, rmSync, statSync } from 'node:fs';
import { findChrome } from '../../../assets/deck-preview/chrome.mjs';
import { signalTree } from '../engines/spawn.mjs';
import { escapeActive } from './html-scan.mjs';
import { previewCsp, safeInlineScript, stripBuildDoc } from './preview-doc.mjs';

const NONCE_RE = /^[A-Za-z0-9+/_-]+={0,2}$/;
const LEADING_DOCTYPE = /^[\t\n\f\r ]*<!doctype[^>]*>/i;

// Why: A browser also opens a link tag at a slash or a form feed; one left in lets the page call out.
const LINK_OPEN = /<(?=link(?:[\t\n\f\r />]|$))/gi;
const NO_DNS = '--host-resolver-rules=MAP * ~NOTFOUND';

export const RENDER_TIMEOUTS = Object.freeze({ thumbMs: 30000, pdfMs: 180000 });

export function designChrome(env = process.env) {
  return env.WORCA_CHROME === 'none' ? null : findChrome({ env });
}

export function renderCsp({ nonce = null } = {}) {
  if (nonce !== null && (typeof nonce !== 'string' || !NONCE_RE.test(nonce))) throw new TypeError('renderCsp: the nonce must be base64');
  return previewCsp({ mode: 'build', base: null, nonce: nonce ?? '' })
    .split('; ')
    .filter((d) => !d.startsWith('sandbox'))
    .map((d) => (nonce === null && d.startsWith('script-src') ? "script-src 'none'" : d))
    .join('; ');
}

export function staticDoc(html, { nonce = null, kitScript = null, extraCss = '' } = {}) {
  if (kitScript !== null && nonce === null) throw new TypeError('staticDoc: a kit script needs a nonce');
  const csp = renderCsp({ nonce });
  const doc = escapeActive(stripBuildDoc(html, { dropLinks: true })).replace(LINK_OPEN, () => '&lt;');
  const head = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}">`
    + (extraCss ? `<style>${extraCss}</style>` : '')
    + (kitScript === null ? '' : `<script nonce="${nonce}">${safeInlineScript(kitScript)}</script>`);
  const at = LEADING_DOCTYPE.exec(doc)?.[0].length ?? 0;
  return doc.slice(0, at) + head + doc.slice(at);
}

export function captureCsp() {
  return previewCsp({ mode: 'run', base: null, nonce: '' }).split('; ').filter((d) => !d.startsWith('sandbox')).join('; ');
}

export function captureDoc(html, { script }) {
  const head = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${captureCsp()}">`;
  const at = LEADING_DOCTYPE.exec(html)?.[0].length ?? 0;
  return `${html.slice(0, at)}${head}${html.slice(at)}\n<script>${safeInlineScript(script)}</script>`;
}

const liveChildren = new Map();
// Why: Without this a Chrome still running outlives worca: on macOS it may never exit by itself.
process.on('exit', () => {
  for (const [child, kill] of liveChildren) { try { kill(child, 'SIGKILL'); } catch {} }
});

function wroteFile(file) {
  try { return existsSync(file) && statSync(file).size > 0; } catch { return false; }
}

export function runChrome(chrome, args, { outFile, timeoutMs, signal = null, spawnImpl = spawn, kill = signalTree } = {}) {
  return new Promise((resolve) => {
    if (signal?.aborted) { resolve({ ok: false, reason: 'aborted' }); return; }
    let child;
    try {
      rmSync(outFile, { force: true });
      child = spawnImpl(chrome, [NO_DNS, ...args], { stdio: 'ignore', detached: process.platform !== 'win32', windowsHide: true });
    } catch (e) {
      resolve({ ok: false, reason: e.message });
      return;
    }
    liveChildren.set(child, kill);
    let settled = false;
    let timer = null;
    const finish = (why, { killIt = false, detail = '' } = {}) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (killIt) { try { kill(child, 'SIGKILL'); } catch {} }
      if (why === 'aborted') resolve({ ok: false, reason: 'aborted' });
      else if (wroteFile(outFile)) resolve({ ok: true });
      else resolve({ ok: false, reason: why === 'close' ? `no output (exit ${detail})` : detail });
    };
    const onAbort = () => finish('aborted', { killIt: true });
    child.on('close', (code, sig) => { liveChildren.delete(child); finish('close', { detail: String(code ?? sig) }); });
    child.on('error', (e) => { liveChildren.delete(child); finish('error', { detail: e.message }); });
    timer = setTimeout(() => finish('timeout', { killIt: true, detail: 'timed out' }), timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function createRenderQueue({ concurrency = 1 } = {}) {
  const waiting = [];
  let active = 0;
  const start = (job) => {
    active += 1;
    let result;
    try { result = Promise.resolve(job.fn()); } catch (e) { result = Promise.reject(e); }
    result.then(job.resolve, job.reject).finally(() => {
      active -= 1;
      const next = waiting.shift();
      if (next) start(next);
    });
  };
  return {
    run(fn, { front = false } = {}) {
      return new Promise((resolve, reject) => {
        const job = { fn, resolve, reject };
        if (active < concurrency) start(job);
        else if (front) waiting.unshift(job);
        else waiting.push(job);
      });
    },
  };
}

export const renderQueue = createRenderQueue();
