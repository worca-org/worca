// test/app-dom.test.mjs — the browser stubs every app boot installs (test/helpers/app-dom.mjs), on a bare jsdom window.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { installAppDom } from './helpers/app-dom.mjs';

const trackDom = useDomRelease(after);
const newWindow = () => trackDom(new JSDOM('<!doctype html><p id="p"></p>', { url: 'http://localhost:4317/' })).window;
const frame = (msg) => ({ data: JSON.stringify(msg) });

test('the stubs are installed: scrollIntoView, and a socket that reads as open and is handed out in wsBox', () => {
  const window = newWindow();
  const { wsBox } = installAppDom(window);
  assert.doesNotThrow(() => window.document.getElementById('p').scrollIntoView({ block: 'nearest' }));

  assert.equal(wsBox.ws, null, 'no socket until the app opens one');
  const first = new window.WebSocket('ws://localhost:4317/ws');
  assert.equal(wsBox.ws, first);
  assert.equal(first.readyState, 1, 'open: app.js sends its subscribes only on an open socket');
  assert.doesNotThrow(() => { first.send('{}'); first.close(); });
  const second = new window.WebSocket('ws://localhost:4317/ws');
  assert.equal(wsBox.ws, second, 'a reconnect replaces the socket');
});

test('a message sent through wsBox reaches onSocketMessage before the listeners, in the order they were added', () => {
  const window = newWindow();
  const seen = [];
  const { wsBox } = installAppDom(window, { onSocketMessage: (data) => seen.push(['hook', data]) });
  const ws = new window.WebSocket('ws://localhost:4317/ws');
  ws.addEventListener('message', (evt) => seen.push(['first', evt.data]));
  ws.addEventListener('message', (evt) => seen.push(['second', evt.data]));
  ws.addEventListener('open', () => seen.push(['open']));

  const evt = frame({ type: 'hello', runs: [] });
  wsBox.ws.dispatch('message', evt);
  assert.deepEqual(seen, [['hook', evt.data], ['first', evt.data], ['second', evt.data]]);

  seen.length = 0;
  wsBox.ws.dispatch('open', {});
  assert.deepEqual(seen, [['open']], 'only a message reaches the hook');
});

test('without onSocketMessage a message still reaches the listeners, and an event nobody listens to is fine', () => {
  const window = newWindow();
  const { wsBox } = installAppDom(window);
  const seen = [];
  new window.WebSocket('ws://localhost:4317/ws').addEventListener('message', (evt) => seen.push(evt.data));
  wsBox.ws.dispatch('message', frame({ type: 'hello' }));
  assert.deepEqual(seen, ['{"type":"hello"}']);
  assert.doesNotThrow(() => wsBox.ws.dispatch('open', {}));
});

test('each window has its own socket box, so a late reconnect in an old window leaves the new one alone', () => {
  const [oldWindow, newOne] = [newWindow(), newWindow()];
  const oldBox = installAppDom(oldWindow).wsBox;
  const newBox = installAppDom(newOne).wsBox;
  const ws = new newOne.WebSocket('ws://localhost:4317/ws');
  const late = new oldWindow.WebSocket('ws://localhost:4317/ws');
  assert.equal(newBox.ws, ws);
  assert.equal(oldBox.ws, late);
});
