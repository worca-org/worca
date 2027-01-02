'use strict';

(() => {
  const { ipcRenderer } = require('electron');
  const CHROMES = ['inset', 'overlay', 'native'];
  const MODES = ['system', 'light', 'dark'];
  const ARG = '--worca-chrome=';
  const BADGE = 'worca:badge';
  const MAX_COUNT = 99999;
  const SEND_CHROMES = ['inset', 'overlay'];
  const STRIP = '.brand, .topnav';
  const TOOL_STRIPS = { inset: 'body.tool-maxed .tool-head', overlay: '.tool-head' };
  const WORKFLOWS_STRIP = 'body.view-workflows .view[data-view="workflows"]';
  const NO_DRAG = [
    'a', 'button', 'input', 'select', 'textarea', 'label', 'summary', '[role="button"]', '[tabindex]', '[contenteditable]', '.tool-tab-item',
    'dialog', '[popover]', '[role="dialog"]', '[role="alertdialog"]', '[role="menu"]', '[role="listbox"]', '[role="tooltip"]',
    '.viewer-modal', '.guide-scrim', '.guide-ring', '.guide-balloon', '.apv', '.req-help', '.ss', '.session-expired',
    '.chat-scrim', '.nav-fly', '.activity-pop', '.tsearch-pop', '.info-bubble', '.mention-popup', '.pp-bar',
    '.pp-pop', '.wfv-menu', '.term-pane', '.chart-tip', '.cr-picker', '.tl-pop', '.group-picker', '.label-picker',
    '.mk-tu-pop', '.req-dlg-wrap', '.pop', '.ask-pop', '.dz-export', '.dz-set-pop', '.dz-more', '.mdl-cols-pop', '.mdl-over-pop', '.wfv',
  ];

  const argv = Array.isArray(process.argv) ? process.argv : [];
  const given = argv.find((a) => typeof a === 'string' && a.startsWith(ARG));
  const chrome = given && CHROMES.includes(given.slice(ARG.length)) ? given.slice(ARG.length) : 'native';

  function mark() {
    const root = document.documentElement;
    if (!root) return false;
    root.setAttribute('data-shell', 'desktop');
    root.setAttribute('data-shell-chrome', chrome);
    return true;
  }

  if (!mark()) {
    const waiting = new MutationObserver(() => { if (mark()) waiting.disconnect(); });
    waiting.observe(document, { childList: true });
  }

  function systemDark() {
    try {
      return typeof window.matchMedia === 'function' && !!window.matchMedia('(prefers-color-scheme: dark)').matches;
    } catch {
      return false;
    }
  }

  let lastSent = null;
  function report() {
    const root = document.documentElement;
    if (!root) return;
    const theme = root.getAttribute('data-theme');
    const mode = MODES.includes(theme) ? theme : 'system';
    const scheme = mode === 'system' ? (systemDark() ? 'dark' : 'light') : mode;
    const rail = !!document.getElementById('side-rail')?.classList.contains('collapsed');
    const key = `${mode}|${scheme}|${rail}`;
    if (key === lastSent) return;
    lastSent = key;
    ipcRenderer.send('worca:shell-state', { mode, scheme, rail });
  }

  function readBadge() {
    const m = /^\((\d+)\) /.exec(document.title || '');
    const n = m ? Number(m[1]) : 0;
    const count = Number.isFinite(n) ? Math.min(n, MAX_COUNT) : 0;
    const link = document.querySelector('link[rel~="icon"]');
    const dot = /^data:/i.test((link && link.getAttribute('href')) || '');
    return { count, dot };
  }

  let lastBadge = null;
  function reportBadge() {
    const { count, dot } = readBadge();
    const key = `${count}|${dot}`;
    if (key === lastBadge) return;
    lastBadge = key;
    ipcRenderer.send(BADGE, { count, dot });
  }

  let started = false;
  window.addEventListener('DOMContentLoaded', () => {
    mark();
    if (started) return;
    started = true;
    report();
    const changed = new MutationObserver(report);
    if (document.documentElement) changed.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const rail = document.getElementById('side-rail');
    if (rail) changed.observe(rail, { attributes: true, attributeFilter: ['class'] });
    reportBadge();
    const head = document.head || document.documentElement;
    if (head) new MutationObserver(reportBadge).observe(head, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['href', 'rel'] });
    try {
      if (typeof window.matchMedia === 'function') window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', report);
    } catch {}
  });

  if (SEND_CHROMES.includes(chrome)) {
    const strip = `${STRIP}, ${TOOL_STRIPS[chrome]}`;
    const noDrag = NO_DRAG.join(', ');
    const onStrip = (event) => {
      if (!event || event.button !== 0) return false;
      const root = document.documentElement;
      if (chrome === 'inset' && root && root.hasAttribute('data-shell-fullscreen')) return false;
      let el = event.target;
      if (el && el.nodeType === 3) el = el.parentElement;
      if (!el || el.nodeType !== 1) return false;
      const s = el.closest(strip) || (el.matches(WORKFLOWS_STRIP) ? el : null);
      if (!s) return false;
      const nd = el.closest(noDrag);
      return !(nd && s.contains(nd));
    };
    document.addEventListener('dblclick', (event) => { if (onStrip(event)) ipcRenderer.send('worca:title-dblclick'); }, true);
    if (ipcRenderer.dragByMouse) {
      document.addEventListener('mousedown', (event) => { if (event.detail === 1 && onStrip(event)) ipcRenderer.send('worca:title-drag'); }, true);
    }
  }

  ipcRenderer.on('worca:shell-fullscreen', (_event, on) => {
    const root = document.documentElement;
    if (!root) return;
    if (on === true) root.setAttribute('data-shell-fullscreen', '');
    else root.removeAttribute('data-shell-fullscreen');
  });
})();
