import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { buildOne } from '../tools/build-extension.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const { out } = await buildOne('chrome', { dist: tmpDir('wx-content-'), env: {} });
const releasedScript = readFileSync(join(out, 'content.js'), 'utf8');

function runInPage(t, html) {
  const { window } = new JSDOM(`<!doctype html><body>${html}</body>`, { url: 'https://page.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(() => window.close());
  const sent = [];
  let receive;
  const port = { postMessage: (message) => sent.push(message.type), onMessage: { addListener: (fn) => { receive = fn; } }, onDisconnect: { addListener() {} } };
  window.chrome = { runtime: { id: 'wx-test', connect: () => port } };
  window.eval(releasedScript);
  return { window, sent, receive };
}

test('the scripts of a page cannot look into Pinpoint or the capture overlay', (t) => {
  const { window, receive } = runInPage(t, '<p>text</p>');
  receive({ type: 'activate' });
  receive({ type: 'capture-start' });
  for (const name of ['data-worca-pinpoint', 'data-worca-capture']) {
    const host = window.document.querySelector(`[${name}]`);
    assert.ok(host, `${name} is on the page`);
    assert.equal(host.shadowRoot, null, name);
  }
});

test('the script starts in a page that has an element with the id browser', (t) => {
  const { window, sent } = runInPage(t, '<p id="browser">text</p>');
  assert.equal(window.browser, window.document.querySelector('p'), 'the element took the name');
  assert.deepEqual(sent, ['hello']);
});

test('the extension API is never a page element with the id browser, and is browser in Firefox', async (t) => {
  t.after(() => { delete globalThis.browser; delete globalThis.chrome; });
  globalThis.chrome = { runtime: { id: 'wx-test' } };
  globalThis.browser = new JSDOM('<p id="browser"></p>').window.browser;
  assert.equal((await import('../extension/src/ext-api.mjs?page-element')).api, globalThis.chrome);
  globalThis.browser = { runtime: { id: 'wx-firefox' } };
  assert.equal((await import('../extension/src/ext-api.mjs?firefox')).api, globalThis.browser);
});
