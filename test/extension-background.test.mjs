import { test } from 'node:test';
import assert from 'node:assert/strict';

const TOKEN = 'token-from-pairing';
const tabs = new Map();
const activeTab = new Map();
let menuId = null;
let lastId = 0;

const event = () => {
  const listeners = [];
  return { addListener: (fn) => listeners.push(fn), fire: (...args) => { for (const fn of listeners) fn(...args); } };
};
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve)); };

const chrome = {
  runtime: { id: 'wx-test', getURL: (path) => `chrome-extension://wx-test/${path}`, onInstalled: event(), onConnect: event() },
  storage: {
    local: { get: async (keys) => Object.fromEntries([].concat(keys).filter((key) => key === 'worca.token').map((key) => [key, TOKEN])) },
    onChanged: event(),
  },
  contextMenus: { create: (item) => { menuId = item.id; }, onClicked: event() },
  action: { onClicked: event() },
  commands: { onCommand: event() },
  sidePanel: { open: async () => {} },
  tabs: {
    get: async (id) => tabs.get(id),
    query: async ({ windowId }) => [activeTab.get(windowId)],
    onActivated: event(), onUpdated: event(), onRemoved: event(),
  },
  scripting: { executeScript: async ({ target }) => runScriptIn(tabs.get(target.tabId)) },
};

function connect(name, sender) {
  const port = { name, sender: { id: 'wx-test', ...sender }, got: [], onMessage: event(), onDisconnect: event(), disconnect() {} };
  port.postMessage = (message) => { port.got.push(structuredClone(message)); port.answer?.(message); };
  port.types = () => port.got.map((message) => message.type);
  chrome.runtime.onConnect.fire(port);
  return port;
}

function runScriptIn(tab) {
  if (!tab.readable) throw new Error('Cannot access contents of the page');
  if (!tab.script) {
    tab.script = connect('worca-content', { tab, frameId: 0, url: tab.url });
    tab.script.answer = ({ type, id }) => { if (type === 'collect') tab.script.onMessage.fire({ type: 'context', id, data: { url: tab.url, title: tab.title } }); };
  }
  tab.script.onMessage.fire({ type: 'hello' });
}

function openTab(windowId) {
  const id = ++lastId;
  const tab = { id, windowId, url: `https://page-${id}.test/`, title: `Page ${id}`, readable: true, script: null };
  tabs.set(id, tab);
  return tab;
}

async function show(tab) {
  activeTab.set(tab.windowId, tab);
  chrome.tabs.onActivated.fire({ tabId: tab.id, windowId: tab.windowId });
  await settle();
}

async function openSidebar(windowId) {
  const sidebar = connect('worca-sidebar');
  sidebar.onMessage.fire({ type: 'hello', windowId });
  await settle();
  sidebar.page = () => { const { url, readable } = sidebar.got.findLast((message) => message.type === 'tab'); return { url, readable }; };
  return sidebar;
}

async function openTabWithSidebar() {
  const tab = openTab(++lastId);
  await show(tab);
  return { tab, sidebar: await openSidebar(tab.windowId) };
}

globalThis.chrome = chrome;
await import('../extension/src/background.mjs');
chrome.runtime.onInstalled.fire();

test('the pairing token goes to Worca and never to a script in a page', async (t) => {
  const sentToWorca = [];
  t.mock.method(globalThis, 'fetch', async (url, { headers } = {}) => { sentToWorca.push(headers?.Authorization); return new Response('{"type":"done"}\n'); });
  const { tab } = await openTabWithSidebar();
  tab.script.onMessage.fire({ type: 'fonts' });
  const pinpoint = connect('worca-pinpoint', { tab, frameId: 0, url: tab.url });
  pinpoint.onMessage.fire({ type: 'pinpoint', body: { action: 'explain', quote: 'token bucket' } });
  await settle();
  await show(openTab(tab.windowId));
  await show(tab);
  assert.ok(sentToWorca.includes(`Bearer ${TOKEN}`));
  assert.ok(['activate', 'collect', 'fonts', 'deactivate'].every((type) => tab.script.types().includes(type)));
  assert.ok(pinpoint.types().includes('end'));
  assert.ok(!JSON.stringify([tab.script.got, pinpoint.got]).includes(TOKEN));
});

