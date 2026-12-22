// test/helpers/marketplace-sheet-harness.mjs — one jsdom window and a fake Marketplace page for P6's sheet controllers
// (each builds its own P3 sheet layer): a scripted api ("METHOD url" → response or fn(body)), recorded acts / loads /
// toasts / navigations / cache drops, scripted confirm / prompt answers, and an instant wait() on a fake clock.
import { JSDOM } from 'jsdom';
import { settle as settleWindow } from './wait.mjs';

export const ok = (data) => ({ ok: true, status: 200, data });
export const fail = (status, data) => ({ ok: false, status, data });
export const settle = (n = 12) => settleWindow(null, n);
export const deferred = () => { let resolve; const p = new Promise((r) => { resolve = r; }); return { p, resolve }; };

export function sheetHarness({ trackDom = (d) => d, plugins = [], channelStatus = [], routes = {}, confirms = [], prompts = [] } = {}) {
  const { window } = trackDom(new JSDOM('<!doctype html><body><button id="opener" type="button">opener</button></body>',
    { url: 'http://localhost/#marketplace/installed' }));
  const doc = window.document;
  const calls = [];
  const asked = [];   // the calls marked `asks`: a POST that stores nothing
  const api = async (method, url, body, opts) => {
    calls.push([method, url, body]);
    if (opts?.asks) asked.push([method, url, body]);
    const r = routes[`${method} ${url}`];
    return (typeof r === 'function' ? await r(body || {}) : r) || fail(404, { error: 'no route' });
  };
  const listeners = new Set();
  const page = {
    state: { tab: 'installed', plugins, orphans: [], marketplaces: [], channelStatus, policy: null },
    loads: 0, acts: [],
    load() { this.loads += 1; return Promise.resolve(); },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    emit(next) { this.state = { ...this.state, ...next }; for (const fn of listeners) fn(this.state); },
    act(...a) { this.acts.push(a); },
  };
  const notified = [];
  const navigated = [];
  let clock = 0;
  const waits = [];
  const deps = {
    api, gitOn: () => true,
    notify: (t) => notified.push(t),
    navigate: (hash) => navigated.push(hash),
    invalidateAgentCaches: () => calls.push(['invalidate']),
    confirmModal: async (o) => { calls.push(['confirm', o.title]); return confirms.length ? confirms.shift() : true; },
    promptModal: async (o) => { calls.push(['prompt', o.title, o.message || '']); return prompts.length ? prompts.shift() : null; },
  };
  return { window, doc, calls, asked, page, deps, notified, navigated, waits,
    wait: async (ms) => { waits.push(ms); clock += ms; }, now: () => clock };
}
