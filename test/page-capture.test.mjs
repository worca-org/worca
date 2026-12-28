import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPageCapture } from '../src/core/page-capture.mjs';

const noTimers = { setTimer: () => null, clearTimer: () => {} };
const VP = { width: 1, height: 1 };

const UNREADY = 'a popup, not ready yet';
function fakeBrowser({ probe = [], hops = [], headers = {}, painted = true, text = 'Hello', boom = null, duringShot = () => {} } = {}) {
  const seen = { verdicts: [], closedCtx: 0, closed: 0 };
  const listeners = {};
  const hop = (url, top) => listeners.request?.({ url: () => url, redirectedFrom: () => ({}), isNavigationRequest: () => !!top,
    frame: () => { if (top === UNREADY) throw new Error('Frame for this navigation request is not available'); return 'main'; } });
  const page = {
    on() {}, setDefaultTimeout() {}, mainFrame: () => 'main',
    goto: async () => {
      for (const [url, top] of hops) hop(url, top);
      listeners.request?.({ url: () => 'http://a/plain', redirectedFrom: () => null, isNavigationRequest: () => false, frame: () => 'main' });
      if (boom) throw new Error(boom);
      return { headers: () => headers, status: () => 200 };
    },
    waitForLoadState: async () => {}, waitForTimeout: async () => {}, title: async () => 'T',
    evaluate: async (fn, arg) => (fn.name === 'paintedInPage' ? painted : fn.name === 'textInPage' ? text.slice(0, arg) : { x: 0, y: 0, width: 10, height: 10 }),
    screenshot: async () => { await duringShot(hop); return Buffer.from('png'); },
  };
  const ctx = {
    on: (ev, fn) => { listeners[ev] = fn; },
    newPage: async () => page,
    route: async (_p, fn) => {
      for (const [url, top] of probe) {
        const req = { url: () => url, isNavigationRequest: () => top, frame: () => 'main' };
        await fn({ request: () => req, continue: () => seen.verdicts.push([url, true]), abort: () => seen.verdicts.push([url, false]) });
      }
    },
    routeWebSocket: async () => {}, close: async () => { seen.closedCtx += 1; },
  };
  return { seen, browser: { isConnected: () => true, newContext: async () => ctx, close: async () => { seen.closed += 1; }, on() {} } };
}
const capOf = (f, extra = {}) => createPageCapture({ launch: async () => f.browser, ...noTimers, ...extra });

test('every redirect hop passes the allow rule too: one it refuses refuses the whole capture', async () => {
  const opts = { url: 'http://a/ok', allow: async (u) => u.startsWith('http://a/'), viewport: VP, shot: true };
  await assert.rejects(capOf(fakeBrowser({ hops: [['http://127.0.0.1:4317/api/settings', true]] })).capture(opts), { code: 'REFUSED' });
  await assert.rejects(capOf(fakeBrowser({ hops: [['http://192.168.1.4/x.png', false]] })).capture(opts), { code: 'REFUSED' }, 'a subresource hop too');
  await assert.rejects(capOf(fakeBrowser({ hops: [['http://127.0.0.1:4317/api/x', true]], boom: 'net::ERR_ABORTED' })).capture(opts), { code: 'REFUSED' }, 'even when the load then fails');
  assert.ok(Buffer.isBuffer((await capOf(fakeBrowser({ hops: [['http://a/next', true]] })).capture(opts)).png), 'an allowed hop');
  await assert.rejects(capOf(fakeBrowser({ hops: [['http://a/x', true]] })).capture({ ...opts, allow: () => { throw new Error('rule broke'); } }), { code: 'REFUSED' }, 'a throwing rule refuses');
});

