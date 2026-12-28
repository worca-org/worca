import { afterEach } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { installAppDom } from './app-dom.mjs';
import { useDomRelease } from './jsdom-release.mjs';
import { settle as settleWindow } from './wait.mjs';
import { readIndexHtml } from '../../src/core/read-index-html.mjs';

const trackDom = useDomRelease(afterEach);

const appPath = fileURLToPath(new URL('../../ui/public/app.js', import.meta.url));

export async function bootApp({ fetchHandler, hooks = null, local = null } = {}) {
  const dom = trackDom(new JSDOM(readIndexHtml(), { url: 'http://localhost:4317/' }));
  const { window } = dom;
  const { wsBox } = installAppDom(window);

  const calls = [];
  window.fetch = (url, opts) => {
    calls.push({ url: String(url), opts: opts || {} });
    if (fetchHandler) {
      const r = fetchHandler(String(url), opts || {});
      if (r) return r;
    }
    return Promise.resolve({
      ok: true,
      status: 200,
      json: async () => ({ projects: [], config: { steps: {}, customModels: [] }, models: [], efforts: [] }),
    });
  };

  for (const k of ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator']) {
    try {
      Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true });
    } catch {}
  }
  globalThis.window = window;
  globalThis.document = window.document;
  if (hooks) window.__worcaTestHooks = { ...hooks };
  for (const [k, v] of Object.entries(local || {})) window.localStorage.setItem(k, v);

  await import(pathToFileURL(appPath).href + `?b=${Date.now()}_${Math.random()}`);
  await settleWindow(window, 1);

  function dispatch(msg) {
    wsBox.ws.dispatch('message', { data: JSON.stringify(msg) });
  }
  function go(hash) {
    window.location.hash = hash;
    window.dispatchEvent(new window.Event('hashchange'));
  }
  const showRunning = () => {
    window.localStorage.removeItem('worca-cc.runs.last');
    go('runs');
  };
  const settle = (n) => settleWindow(window, n);

  return { window, dispatch, go, showRunning, settle, calls, wsBox };
}

export function helloRun(ctx, { runId, title = 'Demo run', ...extra } = {}) {
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({
    type: 'hello',
    runs: [{ runId, title, projectDir: '/tmp/p', status: 'running', kind: 'run',
      startedAt: '2026-01-01T00:00:00Z', ...extra }],
  });
}

export const runCard = (ctx, runId) =>
  ctx.window.document.querySelector(`#runs-list .runs-row[data-run-id="${runId}"]`);

export const runPanel = (ctx) => ctx.window.document.querySelector('#run-detail .rd-questions .qpanel');

export async function openRunPanel(ctx, { runId, question = null, run = {} }) {
  helloRun(ctx, { runId, ...run });
  if (question) ctx.dispatch({ type: 'question', runId, ...question });
  ctx.go(`running/${runId}`);
  await ctx.settle();
  return runPanel(ctx);
}

export function runPageOn(app) {
  return async function openRunPage({ fetchHandler, hooks, local } = {}) {
    const options = Object.fromEntries(Object.entries({ fetchHandler, hooks, local }).filter(([, v]) => v !== undefined));
    await app.fresh(options);
    const showRunning = () => {
      app.window.localStorage.removeItem('worca-cc.runs.last');
      app.go('runs');
    };
    return Object.assign(app, { showRunning });
  };
}
