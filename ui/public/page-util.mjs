// ui/public/page-util.mjs — small helpers several pages share: a lookup, an option, a date, a name for a folder, the two ways to
// report on a status line, and one reload for a burst of frames.
import { jsonResult, refusalText } from './http.mjs';
import { fmtUsd4 } from '../../src/shared/format.mjs';
import { notify, splitMessage } from './feedback.mjs';

export const $ = (sel, root = document) => (root || document).querySelector(sel);
export const $$ = (sel, root = document) => [...(root || document).querySelectorAll(sel)];

// A test-only size knob, read once per app.js instance (tests set window.__worcaTestHooks before
// their cache-busted import). Anything but a positive integer keeps the production value.
export function testHookInt(name, fallback) {
  const v = window.__worcaTestHooks?.[name];
  return Number.isInteger(v) && v > 0 ? v : fallback;
}

// Tooltip text for any cost figure: marks it as Claude Code's client-side
// estimate (not a bill) and reveals the exact value. '' when there's no number.
export function estTitle(n) {
  const exact = fmtUsd4(n);
  return exact
    ? `Estimated cost ${exact}: Claude Code client-side estimate (total_cost_usd), not authoritative billing`
    : '';
}

export function option(value, text) {
  const o = document.createElement('option');
  o.value = value;
  o.textContent = text;
  return o;
}

// Read a File as base64 (without the data: URL prefix).
export function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error || new Error('read failed'));
    reader.readAsDataURL(file);
  });
}

export const wsBasename = (p) => {
  if (!p) return '';
  const parts = String(p).replace(/[\\/]+$/, '').split(/[\\/]/);
  return parts[parts.length - 1] || String(p);
};
// List-view result lines. A result of a user action (ok / err / warn / info) becomes
// a toast, so a reload that clears the line can no longer erase it. Plain text (progress such
// as "Installing…") stays on the inline line; '' clears it. Load / refresh paths and standing
// states pass 'err-inline' / 'warn-inline': they stay on the inline line (red / amber), because
// a toast per background refresh (window focus, WS frame) would be noise the user never asked for.
export function reportStatus(line, base, text, kind, extra = {}) {
  if (kind === 'ok' || kind === 'err' || kind === 'warn' || kind === 'info') {
    if (line) { line.textContent = ''; line.className = base; }
    if (text) notify({ tone: kind, ...splitMessage(text), ...extra });
    return;
  }
  const inline = kind === 'err-inline' ? 'err' : kind === 'warn-inline' ? 'warn' : '';
  if (line) { line.textContent = text || ''; line.className = inline ? `${base} ${inline}` : base; }
}

/** One write at a time from a dialog. Its `busy` goes to pluginModal: nothing closes the dialog, or asks over it, before the answer. */
export function oneWrite() {
  let out = false;
  return { busy: () => out, run: (fn) => async () => { if (out) return; out = true; try { await fn(); } finally { out = false; } } };
}

/** `{ ok, status, data }` for the views that show `data.error`: with no answer it holds why, so no view prints "HTTP 0".
 *  `asks`: a POST that stores nothing (a test, a check, a preview), so a lost one leaves nothing to look up. */
export async function viewApi(method, url, body, { asks = false } = {}) {
  const r = await jsonResult(method, url, body);
  return r.status === 0 ? { ...r, data: { error: refusalText(0, null, asks ? 'GET' : method) } } : r;
}
export function pluginApi(method, url, body, opts) { return viewApi(method, url, body, opts); }

/** The workspace a run belongs to, '' for a project's. A saved run says so in its store key (`workspaces/<id>`), a
 *  live one in workspaceId. */
export function workspaceIdOf(r) {
  if (!r) return '';
  const id = r.target === 'workspace' && typeof r.projectKey === 'string' ? r.projectKey : r.workspaceId;
  return String(id || '').replace(/^workspaces\//, '');
}

/** The query naming the store a run's routes look in, for a live run or a History record: its workspace, else its
 *  project's key (a deep link's stub may lack the folder), else its folder. */
export function runScopeQuery(r) {
  const ws = workspaceIdOf(r);
  const scope = ws ? { workspaceId: ws } : r.projectKey ? { projectKey: r.projectKey } : { projectDir: r.projectDir || '' };
  return new URLSearchParams(scope).toString();
}

// Escape a value for use inside a quoted attribute selector. Prefers CSS.escape;
// the fallback escapes the chars that would break `[attr="..."]`.
export function cssEscape(s) {
  s = String(s == null ? '' : s);
  return (window.CSS && window.CSS.escape) ? window.CSS.escape(s) : s.replace(/["\\\]]/g, '\\$&');
}

// One row of the history empty/error state — a DIV (never an <li>).
export function histEmpty(text) {
  const div = document.createElement('div');
  div.className = 'hist-empty';
  div.textContent = text;
  return div;
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

export function fmtDate(v) {
  if (!v) return '';
  const d = typeof v === 'number' ? new Date(v) : new Date(String(v));
  if (isNaN(d.getTime())) return String(v);
  return d.toLocaleString();
}

// Project basename for display (e.g. "/a/b/proj" -> "proj").
export function projectName(dir) {
  if (!dir) return '(no project)';
  const parts = String(dir).replace(/[\\/]+$/, '').split(/[\\/]/);
  return parts[parts.length - 1] || dir;
}

// The Connectors page (mcp-view.mjs): one controller, made on first entry; its sub-route
// ('', 'sets/<id>', 'servers', 'skills') rides behind #connectors/.
export function mcpApi(method, path, body, opts) { return viewApi(method, path, body, opts); }

// A single Ask turn can write a dozen comments and EVERY write broadcasts, so the
// raw poke is a repaint storm: a comments refetch + repaint per frame for the run on
// screen. coalesce() runs the FIRST frame of a burst immediately — a poke caused by
// the user's own click must feel instant — and collapses every further frame inside
// the window into ONE trailing run. Trailing-edge only (debounce() in
// source-pane.mjs) would delay that first frame by the whole window, which is
// latency the local mutation path does not have.
export const COMMENT_POKE_MS = 250;
export function coalesce(fn, ms) {
  let timer = null;
  let queued = false;
  const run = () => {
    fn();
    timer = setTimeout(() => {
      timer = null;
      if (!queued) return;
      queued = false;
      run();
    }, ms);
    // A real browser's setTimeout returns a number (no .unref) -> a no-op there.
    // Under node:test, boot() copies only window/document/location/localStorage/
    // WebSocket/fetch/navigator onto globalThis, so this is NODE's setTimeout and
    // .unref stops a 250 ms tail from holding the event loop open.
    if (timer && typeof timer.unref === 'function') timer.unref();
  };
  return () => { if (timer == null) run(); else queued = true; };
}

// Double rAF: one frame is not always enough for the browser to commit the
// pre-transition style, and jsdom has no requestAnimationFrame unless
// pretendToBeVisual — fall back to a macrotask there.
function rafSafe(fn) {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(fn));
  else setTimeout(fn, 0);
}

// One frame without transitions: a resize, a layout flip and a detail -> detail swap all
// re-lay the page out, and none of them may slide.
export function holdAnim(shell) {
  if (!shell) return;
  shell.classList.add('no-anim');
  rafSafe(() => shell.classList.remove('no-anim'));
}
