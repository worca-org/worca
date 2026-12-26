import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COMMANDS } from '../extension/src/manifest.mjs';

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

async function pageLoaded(tab) {
  chrome.tabs.onUpdated.fire(tab.id, { status: 'complete' }, tab);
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
  assert.deepEqual(tab.script.types(), ['activate', 'collect', 'fonts', 'deactivate', 'activate', 'collect']);
  assert.deepEqual(pinpoint.types(), ['head', 'chunk', 'end']);
  assert.ok(!JSON.stringify([tab.script.got, pinpoint.got]).includes(TOKEN));
});

test('back on a tab whose script still runs, the sidebar shows the page of that tab', async () => {
  const { tab, sidebar } = await openTabWithSidebar();
  const other = openTab(tab.windowId);
  await show(other);
  assert.deepEqual(sidebar.page(), { url: other.url, readable: true });
  await show(tab);
  assert.deepEqual(sidebar.page(), { url: tab.url, readable: true });
});

test('a page that cannot be read after a navigation is read on the next menu click, toolbar click or capture shortcut', async () => {
  for (const [way, use] of Object.entries({
    menu: (tab) => chrome.contextMenus.onClicked.fire({ menuItemId: menuId, selectionText: 'a quote' }, tab),
    toolbar: (tab) => chrome.action.onClicked.fire(tab),
    shortcut: (tab) => chrome.commands.onCommand.fire(COMMANDS.capture, tab),
  })) {
    const { tab, sidebar } = await openTabWithSidebar();
    tab.script.onDisconnect.fire();
    Object.assign(tab, { url: `https://next.test/${way}`, readable: false, script: null });
    await pageLoaded(tab);
    assert.deepEqual(sidebar.page(), { url: tab.url, readable: false }, way);
    tab.readable = true;
    use(tab);
    await settle();
    assert.deepEqual(sidebar.page(), { url: tab.url, readable: true }, way);
  }
});

test('the old port of a reloaded sidebar that closes last leaves the new sidebar connected to its page', async () => {
  const { tab, sidebar: old } = await openTabWithSidebar();
  const reloaded = await openSidebar(tab.windowId);
  old.onDisconnect.fire();
  assert.ok(!tab.script.types().includes('deactivate'));
  reloaded.onMessage.fire({ type: 'capture' });
  assert.equal(tab.script.types().at(-1), 'capture-start');
  tab.script.onMessage.fire({ type: 'capture-state', on: true });
  assert.deepEqual(reloaded.got.at(-1), { type: 'capture-state', on: true });
});

test('after a navigation inside the page, its script that still runs can start a capture', async () => {
  const { tab, sidebar } = await openTabWithSidebar();
  await pageLoaded(tab);
  sidebar.onMessage.fire({ type: 'capture' });
  await settle();
  assert.equal(tab.script.types().at(-1), 'capture-start');
  assert.ok(!sidebar.types().includes('capture-failed'));
});
