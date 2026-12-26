import { jsonResult, refusalText } from './http.mjs';
import { fmtUsd4 } from '../../src/shared/format.mjs';
import { notify, splitMessage } from './feedback.mjs';

export const $ = (sel, root = document) => (root || document).querySelector(sel);
export const $$ = (sel, root = document) => [...(root || document).querySelectorAll(sel)];

export function testHookInt(name, fallback) {
  const v = window.__worcaTestHooks?.[name];
  return Number.isInteger(v) && v > 0 ? v : fallback;
}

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
export function reportStatus(line, base, text, kind, extra = {}) {
  if (kind === 'ok' || kind === 'err' || kind === 'warn' || kind === 'info') {
    if (line) { line.textContent = ''; line.className = base; }
    if (text) notify({ tone: kind, ...splitMessage(text), ...extra });
    return;
  }
  const inline = kind === 'err-inline' ? 'err' : kind === 'warn-inline' ? 'warn' : '';
  if (line) { line.textContent = text || ''; line.className = inline ? `${base} ${inline}` : base; }
}

export function oneWrite() {
  let out = false;
  return { busy: () => out, run: (fn) => async () => { if (out) return; out = true; try { await fn(); } finally { out = false; } } };
}

export async function viewApi(method, url, body, { asks = false } = {}) {
  const r = await jsonResult(method, url, body);
  return r.status === 0 ? { ...r, data: { error: refusalText(0, null, asks ? 'GET' : method) } } : r;
}
export function pluginApi(method, url, body, opts) { return viewApi(method, url, body, opts); }

export function workspaceIdOf(r) {
  if (!r) return '';
  const id = r.target === 'workspace' && typeof r.projectKey === 'string' ? r.projectKey : r.workspaceId;
  return String(id || '').replace(/^workspaces\//, '');
}

export function runScopeQuery(r) {
  const ws = workspaceIdOf(r);
  const scope = ws ? { workspaceId: ws } : r.projectKey ? { projectKey: r.projectKey } : { projectDir: r.projectDir || '' };
  return new URLSearchParams(scope).toString();
}

export function cssEscape(s) {
  s = String(s == null ? '' : s);
  return (window.CSS && window.CSS.escape) ? window.CSS.escape(s) : s.replace(/["\\\]]/g, '\\$&');
}

export function histEmpty(text) {
  const div = document.createElement('div');
  div.className = 'hist-empty';
  div.textContent = text;
  return div;
}

export function fmtDate(v) {
  if (!v) return '';
  const d = typeof v === 'number' ? new Date(v) : new Date(String(v));
  if (isNaN(d.getTime())) return String(v);
  return d.toLocaleString();
}

export function projectName(dir) {
  if (!dir) return '(no project)';
  const parts = String(dir).replace(/[\\/]+$/, '').split(/[\\/]/);
  return parts[parts.length - 1] || dir;
}

export function mcpApi(method, path, body, opts) { return viewApi(method, path, body, opts); }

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
    if (timer && typeof timer.unref === 'function') timer.unref();
  };
  return () => { if (timer == null) run(); else queued = true; };
}

function rafSafe(fn) {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(fn));
  else setTimeout(fn, 0);
}

export function holdAnim(shell) {
  if (!shell) return;
  shell.classList.add('no-anim');
  rafSafe(() => shell.classList.remove('no-anim'));
}
