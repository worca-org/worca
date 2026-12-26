import { createRequire, registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { installAppDom } from './app-dom.mjs';
import { useDomRelease } from './jsdom-release.mjs';
import { settle } from './wait.mjs';
import { readIndexHtml } from '../../src/core/read-index-html.mjs';
import { applyFlags, currentFlags } from '../../ui/public/flags.mjs';
import { applyLevel } from '../../ui/public/ui-level.mjs';
import { dialogOpen } from '../../ui/public/modal-guard.mjs';

const appPath = fileURLToPath(new URL('../../ui/public/app.js', import.meta.url));
const require = createRequire(import.meta.url);

const appLoads = new Set();
registerHooks({
  resolve(specifier, context, nextResolve) {
    const r = nextResolve(specifier, context);
    try { if (new URL(r.url).pathname.endsWith('/ui/public/app.js')) appLoads.add(r.url); } catch {}
    return r;
  },
});

const lateIntervals = new Set();
let recordIntervals = false;
const startInterval = globalThis.setInterval;
globalThis.setInterval = function (...args) {
  const handle = startInterval.apply(this, args);
  if (recordIntervals) lateIntervals.add(handle);
  return handle;
};

const DEFAULT_BODY = () => ({ projects: [], config: { steps: {}, customModels: [] }, models: [], efforts: [] });
const FRESH_KEYS = new Set(['fetchHandler', 'local', 'session', 'hooks', 'flags', 'level', 'hash']);
const LOAD_KEYS = new Set(['url', 'html', 'setup', 'matchMedia', 'innerWidth', 'resetHash']);
const GLOBALS = ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator'];
const OVERLAYS = 'body > .wfv-menu, #toasts > .toast, .card-alert';

let claimed = false;

export function restoreAfter(t, obj, key) {
  const had = Object.getOwnPropertyDescriptor(obj, key);
  t.after(() => { if (had) Object.defineProperty(obj, key, had); else delete obj[key]; });
}

export function useSharedApp(hooks, options = {}) {
  if (claimed) throw new Error('useSharedApp: one shared app per test file');
  claimed = true;
  const {
    url = 'http://localhost:4317/', html = null, hooks: fileHooks = null, local = null, session = null, flags = null,
    level = null, matchMedia = null, innerWidth = null, setup = null, fetchHandler = null, resetHash = '',
  } = options;

  const calls = [];
  const runIds = new Set();
  const noteRunIds = (data) => {
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    if (msg?.runId) runIds.add(msg.runId);
    for (const r of Array.isArray(msg?.runs) ? msg.runs : []) if (r?.runId) runIds.add(r.runId);
  };
  let booted = false;
  let bootFlags = null;
  let bootLevel;
  let handler = fetchHandler;
  let resets = 0;
  let ids = 0;

  const recordingFetch = (u, opts) => {
    calls.push({ url: String(u), opts: opts || {} });
    for (const h of handler === fetchHandler ? [handler] : [handler, fetchHandler]) {
      if (!h) continue;
      const r = h(String(u), opts || {});
      if (r) return r;
    }
    return Promise.resolve({ ok: true, status: 200, json: async () => DEFAULT_BODY() });
  };

  const app = {
    window: null,
    document: null,
    calls,
    wsBox: null,
    recv(msg) {
      if (msg?.type === 'pipelines-changed') app.window?.__np?.resetHistoryReload?.();
      app.wsBox.ws.dispatch('message', { data: JSON.stringify(msg) });
    },
    dispatch(msg) { app.recv(msg); },
    go(hash) {
      app.window.location.hash = hash;
      app.window.dispatchEvent(new app.window.Event('hashchange'));
    },
    settle: (n) => settle(app.window, n),
    uid(prefix = 'r') { return `${prefix}${++ids}`; },
    importCount() { return appLoads.size; },
    fresh: (perTest) => fresh(perTest),
  };

  const copyGlobals = () => {
    const { window } = app;
    window.fetch = recordingFetch;
    for (const k of GLOBALS) {
      try { Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true }); } catch {}
    }
    globalThis.window = window;
    globalThis.document = window.document;
    globalThis.fetch = recordingFetch;
  };
  const seed = (storage, items) => { for (const [k, v] of Object.entries(items || {})) storage.setItem(k, v); };
  const setHooks = (extra) => {
    if (!fileHooks && !extra) delete app.window.__worcaTestHooks;
    else app.window.__worcaTestHooks = { ...fileHooks, ...extra };
  };

  async function fresh(perTest = {}) {
    for (const key of Object.keys(perTest || {})) {
      if (LOAD_KEYS.has(key)) throw new Error(`useSharedApp: ${key} is read when app.js loads; pass it to useSharedApp(…) instead`);
      if (!FRESH_KEYS.has(key)) throw new Error(`useSharedApp: unknown fresh() option ${key}`);
    }
    if (!booted) throw new Error('useSharedApp: the app is not booted yet');
    const { window, document } = app;
    // Why: Work the last test queued may start an interval, so let it run before the intervals are cleared.
    await app.settle(3);
    handler = fetchHandler;
    copyGlobals();
    for (const h of lateIntervals) clearInterval(h);
    lateIntervals.clear();
    const seen = [...runIds];
    app.recv({ type: 'hello', runs: seen.map((runId) => ({ runId, status: 'paused', kind: 'run' })), bootId: `shared-app-boot-${++resets}` });
    if (seen.length) app.recv({ type: 'pipelines-changed', removedRunIds: seen });
    await app.settle(3);
    window.__np?.resetHistoryReload?.();
    for (let i = 0; i < 8 && dialogOpen(document); i += 1) {
      document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await app.settle(1);
      document.querySelector('dialog.discard-modal[open] .discard-go')?.click();
      await app.settle(1);
    }
    for (const d of document.querySelectorAll('dialog[open]')) {
      try { d.close(); } catch {}
      d.removeAttribute('open');
    }
    const stuck = document.querySelector('.viewer-modal:not(.hidden)');
    if (stuck) throw new Error(`useSharedApp: Escape does not close the open pop-up ${stuck.id || stuck.className}; close it at the end of its test`);
    for (const el of document.querySelectorAll(OVERLAYS)) el.remove();
    window.localStorage.clear();
    window.sessionStorage.clear();
    seed(window.localStorage, local);
    seed(window.sessionStorage, session);
    seed(window.localStorage, perTest.local);
    seed(window.sessionStorage, perTest.session);
    applyFlags(bootFlags, document);
    if (perTest.flags) applyFlags(perTest.flags, document);
    const nextLevel = perTest.level ?? level ?? bootLevel;
    if (nextLevel != null) applyLevel(nextLevel, document);
    else delete document.documentElement.dataset.level;
    setHooks(perTest.hooks);
    app.go(perTest.hash ?? resetHash);
    await app.settle(3);
    handler = perTest.fetchHandler ?? fetchHandler;
    calls.length = 0;
    return app;
  }

  const trackDom = useDomRelease(hooks.after);

  hooks.before(async () => {
    const dom = trackDom(new JSDOM(html ?? readIndexHtml(), { url }));
    const { window } = dom;
    app.window = window;
    app.document = window.document;
    app.wsBox = installAppDom(window, { onSocketMessage: noteRunIds }).wsBox;
    if (matchMedia) window.matchMedia = matchMedia;
    if (innerWidth != null) Object.defineProperty(window, 'innerWidth', { value: innerWidth, configurable: true, writable: true });
    if (level != null) window.document.documentElement.dataset.level = level;
    if (flags) applyFlags(flags, window.document);
    copyGlobals();
    setHooks(null);
    seed(window.localStorage, local);
    seed(window.sessionStorage, session);
    if (setup) setup(window);

    require(appPath);
    await settle(app.window, 1);
    app.wsBox.ws?.dispatch('open', {});

    bootFlags = currentFlags(window.document);
    bootLevel = window.document.documentElement.dataset.level;
    recordIntervals = true;
    booted = true;
  });

  hooks.beforeEach(() => fresh());

  hooks.after(() => {
    recordIntervals = false;
    for (const h of lateIntervals) clearInterval(h);
    lateIntervals.clear();
    if (!booted) return;
    const n = appLoads.size;
    if (n !== 1) throw new Error(`useSharedApp: app.js was imported ${n} times in this file; expected 1`);
  });

  return app;
}
