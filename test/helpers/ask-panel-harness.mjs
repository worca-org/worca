import { JSDOM } from 'jsdom';
import { sleep } from './wait.mjs';
import { createAskPanel } from '../../ui/public/ask-panel.mjs';

function makeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    _map: map,
  };
}

export function makePanel(overrides = {}) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost:4317/' });
  const { window } = dom;
  if (overrides.platform) Object.defineProperty(window.navigator, 'platform', { value: overrides.platform, configurable: true });
  const resizeObservers = [];
  if (overrides.resizeObserver) {
    window.ResizeObserver = class FakeResizeObserver {
      constructor(cb) { this.cb = cb; this.targets = []; this.disconnected = false; resizeObservers.push(this); }
      observe(t) { this.targets.push(t); }
      unobserve(t) { this.targets = this.targets.filter((x) => x !== t); }
      disconnect() { this.targets = []; this.disconnected = true; }
    };
  }
  const orbFrames = { armed: [], cancelled: new Set(), paints: new Map(), t: 0, run: null };
  if (overrides.orb) {
    let id = 0;
    window.requestAnimationFrame = (fn) => { orbFrames.armed.push({ id: ++id, fn }); return id; };
    window.cancelAnimationFrame = (n) => { orbFrames.cancelled.add(n); };
    Object.defineProperty(window, 'performance', { value: { now: () => orbFrames.t }, configurable: true });
    window.HTMLCanvasElement.prototype.getContext = function getContext() {
      const cv = this;
      const log = (a) => { if (!orbFrames.paints.has(cv)) orbFrames.paints.set(cv, []); orbFrames.paints.get(cv).push(a); };
      return { scale() {}, clearRect() {}, beginPath() {}, fill() {}, fillStyle: '', arc(x, y, r) { log([x, y, r]); } };
    };
    Object.defineProperty(window.document, 'hidden', { value: false, configurable: true });
  }
  orbFrames.run = () => {
    const pending = orbFrames.armed.filter((f) => !orbFrames.cancelled.has(f.id));
    orbFrames.armed = [];
    for (const f of pending) f.fn();
  };
  const fetchCalls = [];
  const wsSends = [];
  const rafQueue = [];
  const lastRafs = new Map();
  const storage = overrides.storage || makeStorage();
  const deps = {
    doc: window.document,
    win: window,
    fetch: (url, opts) => {
      fetchCalls.push({ url: String(url), opts: opts || {} });
      const h = overrides.fetchHandler;
      if (h) return Promise.resolve(h(String(url), opts || {}));
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    },
    sendWs: (obj) => { wsSends.push(obj); },
    confirm: overrides.confirm || (async () => true),
    getPageContext: overrides.getPageContext || (() => ({})),
    openNewPipeline: overrides.openNewPipeline || (() => {}),
    loadMarkdown: overrides.loadMarkdown || (async () => { throw new Error('markdown disabled in this suite'); }),
    hljsLoader: overrides.hljsLoader || { forLanguage: async () => null },
    storage,
    raf: (fn) => { rafQueue.push(fn); lastRafs.set(String(fn), fn); return rafQueue.length; },
    now: overrides.now || (() => 1_000_000),
    ...(overrides.chatDeps ? { chatDeps: overrides.chatDeps } : {}),
    ...(overrides.deps || {}),
  };
  if (overrides.innerWidth) Object.defineProperty(window, 'innerWidth', { value: overrides.innerWidth, configurable: true });
  const panel = createAskPanel(deps);
  window.document.body.appendChild(panel.root);
  const flush = () => {
    if (!rafQueue.length) rafQueue.push(...lastRafs.values());
    for (let i = 0; i < 5 && rafQueue.length; i++) rafQueue.splice(0).forEach((fn) => fn());
  };
  const tick = () => sleep(0);
  return { panel, window, doc: window.document, fetchCalls, wsSends, flush, tick, storage, resizeObservers, orbFrames };
}

export async function openChat(ctx, id) {
  ctx.panel.open({ threadId: id });
  await ctx.tick();
  await ctx.tick();
  ctx.flush();
}

export async function deleteFromList(ctx, id) {
  const row = () => ctx.doc.querySelector(`[data-chat-history] .runs-item[data-row-key="chat:${id}"]`);
  if (!row()) ctx.doc.querySelector('[data-chat-history] [data-section="older"] .runs-sec-head')?.click();
  row().querySelector('.runs-more').click();
  [...ctx.doc.querySelectorAll('.wfv-menu [role="menuitem"]')].find((b) => b.querySelector('.wfv-menu-l')?.textContent === 'Delete…').click();
  await ctx.tick();
  await ctx.tick();
}

export function key(window, target, key, init = {}) {
  const e = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  (target || window.document).dispatchEvent(e);
  return e;
}

export function pointerdown(window, target) {
  const e = new window.Event('pointerdown', { bubbles: true, cancelable: true });
  target.dispatchEvent(e);
  return e;
}

export function pointer(window, type, init = {}) {
  const buttons = type === 'pointerup' || type === 'pointercancel' ? 0 : 1;
  return new window.PointerEvent(type, { pointerId: 1, button: 0, buttons, bubbles: true, cancelable: true, ...init });
}

export function userScroll(ctx, t, top) {
  t.dispatchEvent(new ctx.window.Event('wheel', { bubbles: true }));
  t.scrollTop = top;
  t.dispatchEvent(new ctx.window.Event('scroll'));
}
