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

