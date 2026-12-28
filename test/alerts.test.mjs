import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createAlerts, ALERT_KEYS } from '../ui/public/alerts.mjs';

function memStorage(seed = {}) {
  const m = new Map(Object.entries(seed));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, map: m };
}

function fakeNotification({ permission = 'granted', answer = 'granted' } = {}) {
  class N {
    constructor(title, opts = {}) {
      this.title = title; this.body = opts.body; this.tag = opts.tag; this.icon = opts.icon; this.badge = opts.badge; this.closed = false; this.onclick = null;
      N.shown.push(this);
    }
    close() { this.closed = true; }
  }
  N.shown = [];
  N.permission = permission;
  N.requests = 0;
  N.requestPermission = () => { N.requests += 1; N.permission = answer; return Promise.resolve(answer); };
  return N;
}

function fakeDoc({ visible = false, focused = false, html = '<!DOCTYPE html><html><head><title>Worca</title><link rel="icon" type="image/png" href="/assets/worca-favicon.png"></head><body></body></html>' } = {}) {
  const dom = new JSDOM(html, { url: 'http://localhost:4317/' });
  const doc = dom.window.document;
  const look = { visible, focused };
  Object.defineProperty(doc, 'visibilityState', { configurable: true, get: () => (look.visible ? 'visible' : 'hidden') });
  doc.hasFocus = () => look.focused;
  return { doc, look, window: dom.window };
}

function setup({ notify = true, badge, permission = 'granted', answer, visible = false, focused = false, nav = {}, storage, html, N } = {}) {
  const store = storage || memStorage({
    [ALERT_KEYS.notify]: notify ? '1' : '0',
    ...(badge === undefined ? {} : { [ALERT_KEYS.badge]: badge ? '1' : '0' }),
  });
  const Notif = N === undefined ? fakeNotification({ permission, answer }) : N;
  const { doc, look, window } = fakeDoc({ visible, focused, html });
  const opened = [];
  const win = Object.assign(new window.EventTarget(), { focused: 0, focus() { this.focused += 1; } });
  const drawn = [];
  const alerts = createAlerts({
    Notification: Notif, doc, nav, storage: store, win,
    onOpen: (target) => opened.push(target),
    drawFavicon: (href) => { drawn.push(href); return Promise.resolve('data:image/png;base64,DOT'); },
  });
  return { alerts, N: Notif, doc, look, window, store, opened, win, drawn };
}

const RUN = { runId: 'r1', title: 'Fix the login bug' };
function leave(a, how = 'hide') {
  a.look.focused = false;
  if (how === 'hide') { a.look.visible = false; a.doc.dispatchEvent(new a.window.Event('visibilitychange')); }
  else a.win.dispatchEvent(new a.window.Event('blur'));
}
const Q = (id, kind = 'gate', extra = {}) => ({ type: 'question', runId: 'r1', id, kind, ...extra });

test('a wait that lands while the tab is looked at notifies when the person looks away, if it is still waiting', () => {
  for (const how of ['hide', 'blur']) {
    const a = setup({ visible: true, focused: true });
    a.alerts.onQuestion(RUN, Q('q1'));
    a.alerts.onPaused({ runId: 'r2', title: 'Limited' }, 'usage_limit');
    a.alerts.onQuestion({ runId: 'r3', title: 'Answered' }, Q('q3'));
    assert.equal(a.N.shown.length, 0, 'nothing while looking');
    a.alerts.onResolved({ runId: 'r3' }, { id: 'q3' });
    leave(a, how);
    assert.deepEqual(a.N.shown.map((n) => n.tag), ['worca:r1:q1', 'worca:r2:pause'], `${how}: the answered one stays quiet`);
    leave(a, how);
    a.alerts.onQuestion(RUN, Q('q1'));
    assert.equal(a.N.shown.length, 2, `${how}: never twice`);
  }
});
