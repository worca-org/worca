import { api, BROWSER, DEMO_BUILD, STORAGE_KEYS, TEST_BUILD } from './ext-api.mjs';
import { createPanelState, createPendingCaptures } from './panel-state.mjs';
import { COMMANDS } from './manifest.mjs';
import { cropPlan } from './capture-geometry.mjs';
import { sanitizeCaptureMeta } from './page-context.mjs';
import { bytesToBase64 } from '../../ui/public/attach-files.mjs';
import { createWorcaClient, DEFAULT_BASE_URL, selfOriginOf } from './worca-client.mjs';
import { servePinpointPort } from './pinpoint-proxy.mjs';
import { clipQuote } from '../../ui/public/pinpoint-model.mjs';

const MENU_ID = 'worca-ask-selection';
const DRAFT_TEXT_MAX = 2000;
const FONTS = [['Worca Poppins', '400', 'fonts/poppins-latin-400-normal.woff2'], ['Worca Poppins', '500', 'fonts/poppins-latin-500-normal.woff2'], ['Worca Poppins', '600', 'fonts/poppins-latin-600-normal.woff2'], ['Worca JetBrains Mono', '400', 'fonts/jetbrains-mono-latin-400-normal.woff2']];
const state = createPanelState();
const sidebars = new Map();
const contents = new Map();
const queuedQuotes = new Map();
const pending = createPendingCaptures();

// Why: The page's process can read all that a content script holds, so the token is never sent to one.
const getConfig = async () => {
  const s = await api.storage.local.get([STORAGE_KEYS.baseUrl, STORAGE_KEYS.token]);
  return { baseUrl: s[STORAGE_KEYS.baseUrl] || DEFAULT_BASE_URL, token: s[STORAGE_KEYS.token] || null };
};
const client = createWorcaClient({ fetch: (u, o) => fetch(u, o), getConfig, selfOrigin: selfOriginOf(api.runtime) });
const hostOf = (u) => { try { return new URL(u).hostname; } catch { return ''; } };
const toSidebar = (windowId, m) => { try { sidebars.get(windowId)?.postMessage(m); } catch {} };
const toContent = (tabId, m) => { try { const p = contents.get(tabId); if (!p) return false; p.postMessage(m); return true; } catch { return false; } };

let autoSelect = false;
const autoReady = api.storage.local.get(STORAGE_KEYS.pinpointOnSelect).then((s) => { autoSelect = s[STORAGE_KEYS.pinpointOnSelect] === true; }).catch(() => {});
api.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !(STORAGE_KEYS.pinpointOnSelect in changes)) return;
  autoSelect = changes[STORAGE_KEYS.pinpointOnSelect].newValue === true;
  for (const tabId of contents.keys()) if (state.isActiveTab(tabId)) toContent(tabId, { type: 'pinpoint-auto', on: autoSelect });
});
const activateMsg = () => ({ type: 'activate', autoSelect });
const startPendingCapture = (tabId) => { if (pending.take(tabId)) toContent(tabId, { type: 'capture-start' }); };

// Why: The browser opens a sidebar only inside the click or key press: after an await it stays shut.
function openPanel(windowId) {
  if (BROWSER === 'firefox') api.sidebarAction.open().catch?.(() => {});
  else api.sidePanel.open({ windowId }).catch(() => {});
}

async function tabBasics(tabId) {
  try { const t = await api.tabs.get(tabId); return t && t.url ? { url: t.url, title: t.title || '', selection: '' } : null; } catch { return null; }
}

async function inject(windowId, tabId) {
  if (contents.has(tabId)) {
    // Why: A script already in the tab sends no new hello: without this the sidebar shows the last tab's page.
    await autoReady;
    toContent(tabId, activateMsg());
    toContent(tabId, { type: 'collect', id: 'tab', withText: false });
    startPendingCapture(tabId);
    return;
  }
  try {
    await api.scripting.executeScript({ target: { tabId, allFrames: false }, files: ['content.js'] });
  } catch {
    const b = await tabBasics(tabId);
    toSidebar(windowId, { type: 'tab', tabId, readable: false, title: b && b.title, url: b && b.url, reason: 'Click the Worca button in the toolbar to use this page.' });
  }
}

async function focus(windowId, tabId) {
  const { deactivate, activate } = state.focus(windowId, tabId);
  if (deactivate != null) toContent(deactivate, { type: 'deactivate' });
  if (activate != null) { await inject(windowId, activate); return true; }
  return false;
}

function onMenuClick(info, tab) {
  if (info.menuItemId !== MENU_ID || !tab) return;
  openPanel(tab.windowId);
  const quote = { text: clipQuote(info.selectionText || ''), src: hostOf(info.frameUrl || info.pageUrl || tab.url) };
  if (sidebars.has(tab.windowId)) toSidebar(tab.windowId, { type: 'quote', quote });
  else queuedQuotes.set(tab.windowId, [...(queuedQuotes.get(tab.windowId) || []), { quote }]);
  // Why: After a navigation only this click gives access to the page: without inject it stays unread.
  if (state.isOpen(tab.windowId)) void focus(tab.windowId, tab.id).then((did) => { if (!did) return inject(tab.windowId, tab.id); });
}

api.runtime.onInstalled.addListener(() => {
  api.contextMenus.create({ id: MENU_ID, title: 'Worca Chat: ask about selection', contexts: ['selection'] }, () => void api.runtime.lastError);
});
api.contextMenus.onClicked.addListener(onMenuClick);

api.action.onClicked.addListener((tab) => {
  openPanel(tab.windowId);
  if (state.isOpen(tab.windowId)) void focus(tab.windowId, tab.id).then((did) => { if (!did) return inject(tab.windowId, tab.id); });
});

function onCommand(command, tab) {
  if (!tab || tab.id == null) return;
  if (command === COMMANDS.pinpoint) {
    if (state.isActiveTab(tab.id)) toContent(tab.id, { type: 'pinpoint-open' });
    return;
  }
  if (command !== COMMANDS.capture) return;
  const open = state.isOpen(tab.windowId);
  if (!open) openPanel(tab.windowId);
  pending.set(tab.id);
  if (state.isActiveTab(tab.id) && contents.has(tab.id)) { startPendingCapture(tab.id); return; }
  if (open) void focus(tab.windowId, tab.id).then((did) => { if (!did) return inject(tab.windowId, tab.id); });
}
api.commands.onCommand.addListener(onCommand);

api.tabs.onActivated.addListener(({ tabId, windowId }) => { if (state.isOpen(windowId)) void focus(windowId, tabId); });
api.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status !== 'complete') return;
  const w = state.windowOfActiveTab(tabId) ?? (tab && state.activeTabOf(tab.windowId) === tabId ? tab.windowId : null);
  if (w != null) { contents.delete(tabId); void inject(w, tabId); }
});
api.tabs.onRemoved.addListener((tabId) => contents.delete(tabId));

api.runtime.onConnect.addListener((port) => {
  if (port.sender && port.sender.id !== api.runtime.id) { port.disconnect(); return; }
  if (port.name === 'worca-sidebar') return onSidebar(port);
  if (port.name === 'worca-content') return onContent(port);
  if (port.name === 'worca-pinpoint') {
    return servePinpointPort(port, { client, allowed: () => !!(port.sender && port.sender.tab && port.sender.frameId === 0 && state.isActiveTab(port.sender.tab.id)) });
  }
  port.disconnect();
});

function onSidebar(port) {
  let windowId = null;
  port.onMessage.addListener(async (m) => {
    if (!m || typeof m.type !== 'string') return;
    if (m.type === 'hello') {
      windowId = m.windowId;
      sidebars.set(windowId, port);
      state.open(windowId, { pinnedTabId: TEST_BUILD && Number.isInteger(m.pinnedTabId) ? m.pinnedTabId : null });
      for (const q of queuedQuotes.get(windowId) || []) port.postMessage({ type: 'quote', ...q });
      queuedQuotes.delete(windowId);
      const [tab] = await api.tabs.query({ active: true, windowId });
      await focus(windowId, tab ? tab.id : null);
    } else if (m.type === 'collect') {
      const tabId = state.activeTabOf(windowId);
      if (tabId != null && toContent(tabId, { type: 'collect', id: m.id, withText: !!m.withText })) return;
      port.postMessage({ type: 'context', id: m.id, data: tabId != null ? await tabBasics(tabId) : null });
    } else if (m.type === 'capture') {
      const tabId = state.activeTabOf(windowId);
      if (tabId != null && toContent(tabId, { type: 'capture-start' })) return;
      port.postMessage({ type: 'capture-failed', error: 'Worca cannot capture this page. Click the Worca button in the toolbar (or press the capture shortcut) first.' });
    } else if (m.type === 'capture-cancel') {
      const tabId = state.activeTabOf(windowId);
      if (tabId != null) toContent(tabId, { type: 'capture-cancel' });
    }
  });
  port.onDisconnect.addListener(() => {
    // Why: After a sidebar reload the old port can close last: it must not shut the new sidebar down.
    if (windowId == null || sidebars.get(windowId) !== port) return;
    sidebars.delete(windowId);
    const tabId = state.close(windowId);
    if (tabId != null) toContent(tabId, { type: 'deactivate' });
  });
}

function onContent(port) {
  const tabId = port.sender && port.sender.tab ? port.sender.tab.id : null;
  if (tabId == null || port.sender.frameId !== 0) { port.disconnect(); return; }
  contents.set(tabId, port);
  port.onMessage.addListener(async (m) => {
    if (!m || typeof m.type !== 'string') return;
    const windowId = state.windowOfActiveTab(tabId);
    if (m.type === 'hello') {
      // Why: In-page navigation untracks a script that still runs: without this no message reaches it again.
      contents.set(tabId, port);
      if (windowId != null) {
        await autoReady;
        port.postMessage(activateMsg());
        port.postMessage({ type: 'collect', id: 'tab', withText: false });
        startPendingCapture(tabId);
      } else port.postMessage({ type: 'deactivate' });
    } else if (m.type === 'fonts') {
      port.postMessage({ type: 'fonts', fonts: await loadFonts() });
    } else if (m.type === 'context' && windowId != null) {
      if (m.id === 'tab') toSidebar(windowId, { type: 'tab', tabId, readable: !!m.data, title: m.data && m.data.title, url: m.data && m.data.url });
      else toSidebar(windowId, { type: 'context', id: m.id, data: m.data });
    } else if (m.type === 'send-to-chat' && windowId != null && m.quote && typeof m.quote.text === 'string') {
      const text = typeof m.text === 'string' ? m.text.trim().slice(0, DRAFT_TEXT_MAX) : '';
      toSidebar(windowId, { type: 'quote', quote: { text: clipQuote(m.quote.text), src: hostOf(port.sender.url) }, text });
    } else if (m.type === 'capture-state' && windowId != null) {
      toSidebar(windowId, { type: 'capture-state', on: m.on === true });
    } else if (m.type === 'capture-rect' && windowId != null) {
      void captureArea(port, tabId, windowId, m);
    } else if (m.type === 'pinpoint-none' && windowId != null) {
      toSidebar(windowId, { type: 'notice', text: 'Select some text on the page first, then press the shortcut again.' });
    }
  });
  port.onDisconnect.addListener(() => { if (contents.get(tabId) === port) contents.delete(tabId); });
}

let testCaptureSource = null;
async function captureVisible(windowId) {
  if (DEMO_BUILD && testCaptureSource) return testCaptureSource(windowId);
  try {
    return await api.tabs.captureVisibleTab(windowId, { format: 'png' });
  } catch (err) {
    if (testCaptureSource) return testCaptureSource(windowId);
    throw err;
  }
}

const CAPTURE_FAIL = 'Worca could not capture this page. Click the Worca button in the toolbar (or press the capture shortcut) and try again.';
async function captureArea(port, tabId, windowId, m) {
  try {
    const t = await api.tabs.get(tabId);
    if (!t || !t.active) return toSidebar(windowId, { type: 'capture-failed', error: 'Switch back to the page to capture it.' });
    const meta = sanitizeCaptureMeta(m.meta, { url: port.sender.url || t.url || '' });
    const dataUrl = await captureVisible(t.windowId);
    const bmp = await createImageBitmap(await (await fetch(dataUrl)).blob());
    const plan = cropPlan({ rect: meta.rect, viewport: meta.viewport, image: { width: bmp.width, height: bmp.height } });
    if (!plan) { bmp.close?.(); return toSidebar(windowId, { type: 'capture-failed', error: 'That area is too small to capture.' }); }
    const canvas = new OffscreenCanvas(plan.dw, plan.dh);
    canvas.getContext('2d').drawImage(bmp, plan.sx, plan.sy, plan.sw, plan.sh, 0, 0, plan.dw, plan.dh);
    bmp.close?.();
    const png = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
    toSidebar(windowId, { type: 'capture', image: { name: `screenshot-${Date.now()}.png`, mime: 'image/png', bytes: png.length, dataBase64: bytesToBase64(png), width: plan.dw, height: plan.dh }, meta });
  } catch {
    toSidebar(windowId, { type: 'capture-failed', error: CAPTURE_FAIL });
  }
}

let fontCache = null;
async function loadFonts() {
  if (fontCache) return fontCache;
  const b64 = (buf) => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
  fontCache = await Promise.all(FONTS.map(async ([family, weight, file]) => ({ family, weight, data: b64(await (await fetch(api.runtime.getURL(file))).arrayBuffer()) })));
  return fontCache;
}

if (TEST_BUILD) globalThis.__worcaTest = { build: DEMO_BUILD ? 'worca-demo-build' : 'test', focus, contextMenuClick: onMenuClick, command: onCommand, setCaptureSource: (fn) => { testCaptureSource = fn; } };
