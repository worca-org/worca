import { mock } from 'node:test';
import { JSDOM } from 'jsdom';

let seq = 0;
const live = { h: null };
globalThis.chrome = {
  runtime: { id: 'wx-test', getURL: (p = '') => `chrome-extension://wx-test/${p}`, connect: () => live.h.connect() },
  windows: { getCurrent: async () => ({ id: 1 }) },
  tabs: { create: (o) => { live.h.tabsCreated.push(o); return Promise.resolve({ id: 99 }); } },
  commands: { getAll: async () => live.h.commands },
  storage: {
    local: {
      get: async (keys) => live.h.localGet(keys),
      set: async (o) => { Object.assign(live.h.store, o); },
      remove: async (k) => { for (const x of [].concat(k)) delete live.h.store[x]; },
    },
    session: { get: async (k) => (k in live.h.session ? { [k]: live.h.session[k] } : {}), set: async (o) => { Object.assign(live.h.session, o); } },
    onChanged: { addListener() {} },
  },
};

export const ok = (body, status = 200) => ({ status, body });
export const OFFLINE = 'offline';

export async function bootSidebar({ storage = {}, session = {}, route = () => null, commands = [], onPost = () => {} } = {}) {
  mock.timers.reset();
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const dom = new JSDOM('<!doctype html><html lang="en" data-theme="system"><body><div id="app" class="wx-app"></div></body></html>', { url: 'chrome-extension://wx-test/sidebar.html' });
  const w = dom.window;
  const h = {
    dom, win: w, doc: w.document, store: { ...storage }, session: { ...session }, posted: [], calls: [], headers: [], tabsCreated: [], sockets: [], route, commands, bgListeners: [],
    localGet(keys) {
      const out = {};
      for (const k of keys == null ? Object.keys(h.store) : [].concat(keys)) if (k in h.store) out[k] = h.store[k];
      return out;
    },
    connect() {
      const listeners = [];
      h.bgListeners = listeners;
      return { postMessage: (m) => { h.posted.push(m); onPost(m, h); }, onMessage: { addListener(fn) { listeners.push(fn); } }, onDisconnect: { addListener() {} } };
    },
    async fromBackground(m) { for (const fn of h.bgListeners) fn(m); await h.flush(); },
    async flush() { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); },
    async tick(ms) { mock.timers.tick(ms); await h.flush(); },
    $: (s) => w.document.querySelector(s),
    $$: (s) => [...w.document.querySelectorAll(s)],
    click(el) { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); return h.flush(); },
    type(value) { const input = h.$('textarea.ask-input'); input.value = value; input.dispatchEvent(new w.Event('input', { bubbles: true })); },
    frame(f, socket = h.sockets.at(-1)) { socket.onmessage({ data: JSON.stringify(f) }); return h.flush(); },
    change(el, value) { el.value = value; el.dispatchEvent(new w.Event('change', { bubbles: true })); return h.flush(); },
    paths: () => h.calls.map((c) => c.split(' ')[1].replace(/^https?:\/\/[^/]+/, '')),
  };
  live.h = h;
  class FakeSocket {
    constructor(url, protocols) { this.url = url; this.protocols = protocols; this.readyState = 1; this.sent = []; h.sockets.push(this); }
    send(d) { this.sent.push(d); }
    close() { this.readyState = 3; }
  }
  Object.assign(globalThis, {
    window: w, document: w.document, location: w.location, Option: w.Option, File: w.File, WebSocket: FakeSocket,
    requestAnimationFrame: (fn) => { fn(); return 1; },
    ResizeObserver: class { observe() {} disconnect() {} },
    addEventListener: (...a) => w.addEventListener(...a),
  });
  globalThis.fetch = async (url, opts = {}) => {
    const method = (opts.method || 'GET').toUpperCase();
    const u = new URL(url);
    h.headers.push(opts.headers || {});
    h.calls.push(`${method} ${u.origin}${u.pathname}${u.search}${opts.body ? ` ${opts.body}` : ''}`);
    const r = await h.route(`${u.pathname}${u.search}`, opts, method, u);
    if (r == null || r === OFFLINE) throw new TypeError('fetch failed');
    const status = r.status || 200;
    return { ok: status < 400, status, json: async () => r.body };
  };
  await import(`../../extension/src/sidebar/sidebar.mjs?harness=${++seq}`);
  await h.flush();
  return h;
}

export function stopSidebar() { mock.timers.reset(); }

export const SNAP = (id, context = null) => ({
  thread: { id, title: 'Rate limits', createdAt: 't', updatedAt: 't', model: null, effort: null, sessionId: null, context, totals: {} },
  messages: [{ id: 'askm_00000001', threadId: id, seq: 1, role: 'user', text: 'Why?', blocks: [], status: null, createdAt: 't' }],
  attachments: [], runLinks: [], inFlight: null, worktrees: [],
});

export function pairedRoutes(extra = null, { projects = [], workspaces = [], threads = [] } = {}) {
  return (path, opts, method) => {
    const r = extra ? extra(path, opts, method) : null;
    if (r !== null && r !== undefined) return r;
    if (path === '/api/extension/hello') return ok({ ok: true });
    if (path === '/api/extension/status') return ok({ ok: true });
    if (path === '/api/ask/models') return ok({ models: [] });
    if (path.startsWith('/api/ask/threads?')) return ok({ threads });
    if (path === '/api/projects') return ok({ projects });
    if (path === '/api/workspaces') return ok({ workspaces });
    return ok({});
  };
}
