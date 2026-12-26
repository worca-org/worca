import { createPinpoint } from '../../../ui/public/pinpoint.mjs';
import { extractReadable } from '../readable.mjs';
import { createPortFetch } from './port-fetch.mjs';
import { SELECTION_MAX } from '../page-context.mjs';
import { TEST_BUILD } from '../ext-api.mjs';
import { startCapture as mountCapture } from './capture-overlay.mjs';
import { cssSelector, elementUnder, htmlSnippet } from '../../../src/shared/element-snippet.mjs';
import SHADOW_CSS from 'worca:shadow-css';

(() => {
  // Why: An element with id browser becomes globalThis.browser: a page with one would crash this script.
  const api = globalThis.browser?.runtime?.id ? globalThis.browser : globalThis.chrome;
  if (globalThis.__worcaContent) { globalThis.__worcaContent.hello(); return; }
  const port = api.runtime.connect({ name: 'worca-content' });
  let pp = null; let host = null; let pageSheet = null; let fontsAsked = false; let cancelCapture = null;

  function collect(withText) {
    const sel = String(window.getSelection ? window.getSelection().toString() : '').trim();
    const out = { url: location.href, title: document.title, selection: sel.slice(0, SELECTION_MAX) };
    if (withText) { const r = extractReadable(document); out.text = r.text; out.truncated = r.truncated; }
    return out;
  }

  function addHighlightRule() {
    const rule = '::highlight(pinpoint-active){background-color:Highlight;color:HighlightText}';
    try { pageSheet = new CSSStyleSheet(); pageSheet.replaceSync(rule); document.adoptedStyleSheets = [...document.adoptedStyleSheets, pageSheet]; }
    catch { pageSheet = document.createElement('style'); pageSheet.textContent = rule; (document.head || document.documentElement).append(pageSheet); }
  }
  function removeHighlightRule() {
    if (!pageSheet) return;
    if (pageSheet instanceof CSSStyleSheet) { try { document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== pageSheet); } catch {} }
    else pageSheet.remove();
    pageSheet = null;
  }

  function activate(autoSelect) {
    if (pp) { pp.setAuto(!!autoSelect); return; }
    const mount = (tag) => {
      const h = document.createElement(tag);
      h.setAttribute('data-worca-pinpoint', '');
      // Why: An open root in production would let the page's own scripts read the answers shown in Pinpoint.
      return { h, r: h.attachShadow({ mode: TEST_BUILD ? 'open' : 'closed' }) };
    };
    let made;
    try { made = mount('worca-pinpoint'); } catch { made = mount('div'); }
    host = made.h;
    const root = made.r;
    for (const [k, v] of [['position', 'fixed'], ['top', '0'], ['left', '0'], ['width', '0'], ['height', '0'], ['z-index', '2147483647'], ['display', 'block']]) host.style.setProperty(k, v, 'important');
    try { const s = new CSSStyleSheet(); s.replaceSync(SHADOW_CSS); root.adoptedStyleSheets = [s]; }
    catch { const s = document.createElement('style'); s.textContent = SHADOW_CSS; root.append(s); }
    const layer = document.createElement('div');
    layer.className = 'wx-layer';
    root.append(layer);
    document.documentElement.append(host);
    addHighlightRule();
    if (!fontsAsked) { fontsAsked = true; port.postMessage({ type: 'fonts' }); }
    pp = createPinpoint({ doc: document, win: window, fetch: createPortFetch(() => api.runtime.connect({ name: 'worca-pinpoint' })), trustedOnly: true, shadow: { host, root }, auto: !!autoSelect });
    if (!document.body) return;
    pp.addSurface(document.body, {
      kind: 'web',
      unit: (n) => (n && n.closest && n.closest('article, main')) || document.body,
      container: () => document.documentElement,
      layer: () => layer,
      source: () => location.hostname,
      draft: (quote, text) => port.postMessage({ type: 'send-to-chat', quote: { text: String((quote && quote.text) || '') }, text: String(text || '') }),
    });
  }

  function startCapture() {
    if (cancelCapture) return;
    pp?.close();
    // Why: postMessage throws after a disconnect: deactivate() would stop here and leave Pinpoint on the page.
    const ended = () => { cancelCapture = null; try { port.postMessage({ type: 'capture-state', on: false }); } catch {} };
    cancelCapture = mountCapture({
      doc: document, win: window, css: SHADOW_CSS, open: TEST_BUILD,
      onCancel: ended,
      onDone: (rect, skip) => {
        ended();
        const el = elementUnder(document, rect, skip);
        port.postMessage({ type: 'capture-rect', meta: {
          title: document.title, rect,
          viewport: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio || 1 },
          selector: el ? cssSelector(el) : null, snippet: el ? htmlSnippet(el) : '',
        } });
      },
    });
    port.postMessage({ type: 'capture-state', on: true });
  }

  function deactivate() {
    cancelCapture?.();
    if (pp) { pp.destroy(); pp = null; }
    if (host) { host.remove(); host = null; }
    removeHighlightRule();
  }

  port.onMessage.addListener((m) => {
    if (!m || typeof m.type !== 'string') return;
    if (m.type === 'activate') activate(m.autoSelect === true);
    else if (m.type === 'deactivate') deactivate();
    else if (m.type === 'pinpoint-auto') pp?.setAuto(m.on === true);
    else if (m.type === 'pinpoint-open') { if (!pp || !pp.openAtSelection()) port.postMessage({ type: 'pinpoint-none' }); }
    else if (m.type === 'capture-start') startCapture();
    else if (m.type === 'capture-cancel') cancelCapture?.();
    else if (m.type === 'collect') port.postMessage({ type: 'context', id: m.id, data: collect(!!m.withText) });
    else if (m.type === 'fonts') {
      for (const f of m.fonts || []) {
        try {
          const bytes = Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0));
          const face = new FontFace(f.family, bytes, { weight: f.weight, style: 'normal' });
          document.fonts.add(face);
          void face.load();
        } catch {}
      }
    }
  });
  port.onDisconnect.addListener(() => { deactivate(); delete globalThis.__worcaContent; });
  globalThis.__worcaContent = { hello: () => port.postMessage({ type: 'hello' }) };
  port.postMessage({ type: 'hello' });
})();
