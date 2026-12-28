import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';

const trackDom = useDomRelease(afterEach);

const appPath = fileURLToPath(new URL('../ui/public/app.js', import.meta.url));

function fakeNotification(permission = 'granted') {
  class N {
    constructor(title, opts = {}) { this.title = title; this.body = opts.body; this.tag = opts.tag; this.closed = false; N.shown.push(this); }
    close() { this.closed = true; }
  }
  N.shown = [];
  N.permission = permission;
  N.requests = 0;
  N.requestPermission = () => { N.requests += 1; return Promise.resolve(N.permission); };
  return N;
}

async function boot({ alertsOn = true, unread = 0, storage = null, setup = null, url: pageUrl = 'http://localhost:4317/', route = null } = {}) {
  const dom = trackDom(new JSDOM(readIndexHtml(), { url: pageUrl }));
  const { window } = dom;
  window.Element.prototype.scrollIntoView = function () {};
  const wsBox = { ws: null };
  window.WebSocket = class {
    constructor() { this.readyState = 1; this._listeners = {}; wsBox.ws = this; }
    send() {} close() {}
    addEventListener(type, fn) { (this._listeners[type] ||= []).push(fn); }
    dispatch(type, evt) { (this._listeners[type] || []).forEach((fn) => fn(evt)); }
  };
  window.fetch = (url) => {
    const u = String(url);
    const own = route ? route(u) : undefined;
    if (own !== undefined) return Promise.resolve({ ok: true, status: 200, json: async () => own });
    if (u.includes('/api/counts'))
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ schedules: { scheduled: 0, missed: 0, recurring: 0, unread } }) });
    if (u.includes('/api/projects'))
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ projects: [] }) });
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ config: { steps: {}, customModels: [] }, models: [], efforts: [] }) });
  };
  if (storage) Object.defineProperty(window, 'localStorage', { configurable: true, value: storage });
  else if (alertsOn) window.localStorage.setItem('worca-cc.alerts.notify', '1');
  const N = fakeNotification();
  window.Notification = N;
  const look = { visible: false };
  Object.defineProperty(window.document, 'visibilityState', { configurable: true, get: () => (look.visible ? 'visible' : 'hidden') });
  window.document.hasFocus = () => look.visible;
  let focused = 0;
  window.focus = () => { focused += 1; };
  if (setup) setup(window);
  for (const k of ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator']) {
    try { Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true }); } catch {}
  }
  globalThis.window = window; globalThis.document = window.document;
  await import(pathToFileURL(appPath).href + `?b=${Date.now()}_${Math.random()}`);
  const tick = () => new Promise((r) => setTimeout(r, 0));
  await tick();
  const recv = (obj) => wsBox.ws.dispatch('message', { data: JSON.stringify(obj) });
  const $ = (sel) => window.document.querySelector(sel);
  return { window, N, look, tick, recv, $, focused: () => focused };
}

const HELLO = (runs) => ({ type: 'hello', runs });

test('a reconnect hello notifies a wait raised while the socket was down, once; one already seen does not notify again', async () => {
  const { N, look, tick, recv } = await boot();
  look.visible = true;
  recv(HELLO([{ runId: 'r1', title: 'Old wait', status: 'paused', pendingQuestion: { id: 'q1', kind: 'gate' } }]));
  look.visible = false;
  recv({ type: 'run-created', runId: 'r2', title: 'Live run', status: 'running' });
  recv({ type: 'question', runId: 'r2', id: 'q2', kind: 'gate', seq: 1 });
  await tick();
  assert.equal(N.shown.length, 1, 'only the live question notified');

  recv(HELLO([
    { runId: 'r1', title: 'Old wait', status: 'paused', pendingQuestion: { id: 'q1', kind: 'gate' } },
    { runId: 'r2', title: 'Live run', status: 'paused', pendingQuestion: { id: 'q2', kind: 'gate' } },
    { runId: 'r3', title: 'Waited while down', status: 'paused', pendingQuestion: { id: 'q3', kind: 'recovery' } },
  ]));
  recv({ type: 'question', runId: 'r3', id: 'q3', kind: 'recovery', seq: 1 });
  await tick();
  assert.equal(N.shown.length, 2, 'exactly one new notification');
  assert.equal(N.shown[1].tag, 'worca:r3:q3');
  assert.ok(N.shown[1].title.includes('Waited while down'));
});
