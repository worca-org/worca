import { iconSvg } from './icons.mjs';

export const HEIGHT_KEY = 'worca-cc.logDrawer.height';
export const MIN_H = 120;
export const MAX_FRACTION = 0.7;
const KEY_STEP = 24;

function readStore(storage, key) { try { return storage ? storage.getItem(key) : null; } catch { return null; } }
function writeStore(storage, key, v) { try { if (storage) storage.setItem(key, v); } catch {} }

export function clampHeight(h, viewport) {
  const n = Number(h);
  if (!Number.isFinite(n) || n <= 0) return null;
  const max = Math.max(MIN_H, Math.floor((Number(viewport) || 0) * MAX_FRACTION));
  return Math.round(Math.min(Math.max(n, MIN_H), max));
}

export function createLogDrawer({ doc, win = {}, storage = null, onClose = null, onOpenInLogs = null, tools = null }) {
  const el = doc.createElement('section');
  el.className = 'wf-log-drawer';
  el.hidden = true;
  el.setAttribute('aria-label', 'Step log');
  el.innerHTML =
    '<div class="wf-log-resize" role="separator" aria-orientation="horizontal" tabindex="0" aria-label="Resize the step log"></div>' +
    '<header class="wf-log-head">' +
      '<span class="wf-log-title"></span><span class="wf-log-live" hidden>live</span>' +
      '<span class="wf-log-spacer"></span>' +
      '<button type="button" class="btn btn-sm wf-log-full">Open in Logs</button>' +
      `<button type="button" class="btn btn-sm btn-quiet btn-icon wf-log-close" aria-label="Close the step log" title="Close (Esc)">${iconSvg('x', 14)}</button>` +
    '</header>' +
    '<div class="log wf-log-body" tabindex="0"></div>';
  if (tools) el.querySelector('.wf-log-head').insertBefore(tools, el.querySelector('.wf-log-full'));
  const title = el.querySelector('.wf-log-title');
  const live = el.querySelector('.wf-log-live');
  const body = el.querySelector('.wf-log-body');
  const handle = el.querySelector('.wf-log-resize');
  let returnFocus = null;

  const viewport = () => Number(win.innerHeight) || 800;
  function setHeight(h, { persist = false } = {}) {
    const v = clampHeight(h, viewport());
    if (v == null) { el.style.removeProperty('--wf-log-h'); return null; }
    el.style.setProperty('--wf-log-h', `${v}px`);
    handle.setAttribute('aria-valuenow', String(v));
    if (persist) writeStore(storage, HEIGHT_KEY, String(v));
    return v;
  }
  const currentHeight = () => parseInt(el.style.getPropertyValue('--wf-log-h'), 10) || el.getBoundingClientRect().height || 0;

  function close() {
    if (el.hidden) return;
    el.hidden = true;
    const back = returnFocus;
    returnFocus = null;
    if (typeof onClose === 'function') onClose();
    if (back && back.isConnected && typeof back.focus === 'function') back.focus();
  }

  el.querySelector('.wf-log-close').addEventListener('click', close);
  el.querySelector('.wf-log-full').addEventListener('click', () => { if (typeof onOpenInLogs === 'function') onOpenInLogs(); });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.target === handle && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      setHeight(currentHeight() + (e.key === 'ArrowUp' ? KEY_STEP : -KEY_STEP), { persist: true });
    }
  });
  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = currentHeight();
    const move = (ev) => setHeight(startH + (startY - ev.clientY));
    const up = () => {
      doc.removeEventListener('pointermove', move);
      doc.removeEventListener('pointerup', up);
      setHeight(currentHeight(), { persist: true });
    };
    doc.addEventListener('pointermove', move);
    doc.addEventListener('pointerup', up);
  });

  setHeight(readStore(storage, HEIGHT_KEY));

  return {
    el,
    body,
    open({ label = '', isLive = false, opener = null } = {}) {
      title.textContent = label;
      live.hidden = !isLive;
      if (opener) returnFocus = opener;
      el.hidden = false;
    },
    setLive(on) { live.hidden = !on; },
    setSub(node) {
      const old = el.querySelector(':scope > .wf-log-sub');
      if (old === node) return;
      if (old) old.remove();
      if (node) el.insertBefore(node, body);
    },
    close,
    isOpen: () => !el.hidden,
    setHeight,
  };
}
