// test/ui-night-mode-unread.test.mjs — the account menu's Away row until the away settings were read once: the app keeps
// the last ones it read, so only a page whose first read is still out, or failed, shows this. Every other away-mode case
// is in ui-night-mode.test.mjs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

let failFirstRead = null;    // the GET /api/away-mode the app sends when it loads, held until a test fails it
const app = useSharedApp({ before, beforeEach: () => {}, after }, {
  fetchHandler: (url) => (url.split('?')[0].endsWith('/api/away-mode')
    ? new Promise((resolve) => { failFirstRead = () => resolve({ ok: false, status: 500, json: async () => ({ error: 'boom' }) }); })
    : null),
});

const awayRow = (doc) => doc.getElementById('acct-away');
const click = (node) => node.dispatchEvent(new app.window.Event('click', { bubbles: true }));

test('away row: before GET /api/away-mode answers, it is neither disabled nor "could not be read"', async () => {
  assert.ok(failFirstRead, 'the read is out');
  app.window.__np.timerTick();                        // the app's 1 s tick, which repaints the row
  const doc = app.document;
  const r = awayRow(doc);
  assert.deepEqual([r.dataset.state, r.getAttribute('aria-checked'), r.querySelector('.mi-hint').textContent], ['here', 'false', '']);
  assert.equal(awayRow(doc).getAttribute('aria-disabled'), null);
  assert.doesNotMatch(awayRow(doc).title, /could not be read/);
});

test('away row: unread settings: disabled, a click opens Settings › Runs and closes the menu', async () => {
  failFirstRead();
  await app.settle(4);
  const doc = app.document;
  assert.equal(awayRow(doc).getAttribute('aria-disabled'), 'true');
  assert.equal(awayRow(doc).title, 'Away mode settings could not be read.');
  click(doc.getElementById('side-acct'));
  click(awayRow(doc));
  await app.settle(4);
  assert.equal(app.calls.filter((c) => c.opts.method === 'POST' && c.url.endsWith('/api/settings')).length, 0);
  assert.equal(app.window.location.hash, '#settings/runs');
  assert.equal(doc.getElementById('acct-menu').hidden, true, 'the route closes the menu');
});
