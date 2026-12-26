import { marked } from 'marked';
import createDOMPurify from 'dompurify';
import { api, BROWSER, LEGACY_STORAGE_KEYS, STORAGE_KEYS, TEST_BUILD } from '../ext-api.mjs';
import { createWorcaClient, DEFAULT_BASE_URL, normalizeBaseUrl, selfOriginOf } from '../worca-client.mjs';
import { buildMessageBody, pickModel, validPick, reservedSlots } from '../compose.mjs';
import { CAPTURE_MAX } from '../page-context.mjs';
import { COMMANDS } from '../manifest.mjs';
import { ATTACH_MAX_FILES, bytesToBase64, carriesFiles, checkAttachment, createPasteNamer, pastedFiles } from '../../../ui/public/attach-files.mjs';
import { chatEngineOf, engineOfEntry, engineNotReady, pickerEngineName, needsHarness, SET_UP_HARNESS } from '../../../ui/public/ask-engine.mjs';
import { createThreadModel } from '../../../ui/public/ask-model.mjs';
import { createMarkdownRenderer } from '../../../ui/public/ask-markdown.mjs';
import { button } from '../../../ui/public/dom.mjs';
import { echoAttachments } from '../../../ui/public/chat/surface-client.mjs';
import { appendDraftText, buildQuoteChip, coerceEffort, iconButton, sizeInput } from '../../../ui/public/ask/composer-parts.mjs';
import * as V from './sidebar-view.mjs';

const doc = document;
const app = doc.getElementById('app');
const params = new URLSearchParams(location.search);
const st = {
  phase: 'loading', baseUrl: DEFAULT_BASE_URL, token: null, code: null,
  catalog: null, threads: [], threadId: null, model: null,
  quote: null, draft: '', tab: null, withText: false, scope: { pinned: false }, projects: [], workspaces: [], lists: 'loading',
  scopeNames: new Map(),
  ws: null, posting: false, error: null,
  sentQuotes: new Map(),
  files: [],
  pick: null,
  modelPane: 'main',
  action: null,
  actionOrigin: null,
  scopeChosen: false,
  pinpointOnSelect: false,
  pinShortcut: 'Alt+Shift+W',
  capturing: false,
};
let el = null;
let screen = null;
let pops = null;
const OFFLINE_RETRY_MS = TEST_BUILD && params.has('retryMs') ? Number(params.get('retryMs')) : 5000;
const rowEls = new Map();
const renderer = createMarkdownRenderer({ doc, load: async () => ({ marked, createDOMPurify }), hljsLoader: null });
const getConfig = async () => ({ baseUrl: st.baseUrl, token: st.token });
const client = createWorcaClient({ fetch: (u, o) => fetch(u, o), getConfig, selfOrigin: selfOriginOf(api.runtime) });
let bg = null;
let windowId = null;
let collectSeq = 0;
const collectWaits = new Map();

async function resolveWindowId() {
  if (TEST_BUILD && params.has('windowId')) return Number(params.get('windowId'));
  return (await api.windows.getCurrent()).id;
}

async function connectBackground() {
  bg = api.runtime.connect({ name: 'worca-sidebar' });
  bg.onMessage.addListener((m) => {
    if (m.type === 'tab') { st.tab = m; st.capturing = false; patchComposer(); void matchAction(); }
    else if (m.type === 'capture-state') st.capturing = m.on === true;
    else if (m.type === 'capture' && m.image && m.meta) { void addCapture(m.image, m.meta); }
    else if (m.type === 'capture-failed' || m.type === 'notice') { st.error = String(m.error || m.text || ''); patchComposer(); }
    else if (m.type === 'context') { collectWaits.get(m.id)?.(m.data); collectWaits.delete(m.id); }
    else if (m.type === 'quote' && m.quote && m.quote.text) {
      st.quote = m.quote;
      if (m.text) appendToDraft(m.text);
      patchComposer();
      el?.input.focus();
    }
  });
  bg.onDisconnect.addListener(() => { bg = null; setTimeout(connectBackground, 500); });
  const pinned = TEST_BUILD && params.has('tabId') ? Number(params.get('tabId')) : null;
  bg.postMessage({ type: 'hello', windowId, pinnedTabId: pinned });
}
// Why: Chrome stops an idle service worker after 30 seconds, which closes Pinpoint and a capture.
setInterval(() => { try { bg?.postMessage({ type: 'ping' }); } catch {} }, 20_000);
doc.addEventListener('keydown', (e) => {
  if (!st.capturing || e.key !== 'Escape') return;
  e.preventDefault();
  e.stopPropagation();
  st.capturing = false;
  try { bg?.postMessage({ type: 'capture-cancel' }); } catch {}
}, true);

function collectContext(withText) {
  return new Promise((resolve) => {
    const id = `c${++collectSeq}`;
    collectWaits.set(id, resolve);
    try { bg.postMessage({ type: 'collect', id, withText }); } catch { resolve(null); }
    setTimeout(() => { if (collectWaits.delete(id)) resolve(null); }, 3000);
  });
}

const draftKey = () => `worca.draft.${windowId}`;
async function loadDraft() {
  try { const s = await api.storage.session.get(draftKey()); return typeof s[draftKey()] === 'string' ? s[draftKey()] : ''; } catch { return ''; }
}
let draftTimer = 0;
function saveDraft() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => { api.storage.session.set({ [draftKey()]: st.draft }).catch?.(() => {}); }, 250);
}
function setDraft(v) { st.draft = v; saveDraft(); }
// Why: The page dies before the delay in saveDraft ends: write now, or the last typed words are lost.
addEventListener('pagehide', () => { clearTimeout(draftTimer); try { api.storage.session.set({ [draftKey()]: st.draft })?.catch?.(() => {}); } catch {} });
function appendToDraft(text) {
  setDraft(appendDraftText(st.draft, text));
  if (el) { el.input.value = st.draft; sizeInput(el.input); try { el.input.selectionStart = el.input.selectionEnd = el.input.value.length; } catch {} }
}

async function boot() {
  const s = await api.storage.local.get([STORAGE_KEYS.baseUrl, STORAGE_KEYS.token, STORAGE_KEYS.pinpointOnSelect, STORAGE_KEYS.askPick]);
  st.baseUrl = normalizeBaseUrl(s[STORAGE_KEYS.baseUrl]) || DEFAULT_BASE_URL;
  st.token = s[STORAGE_KEYS.token] || null;
  st.pinpointOnSelect = s[STORAGE_KEYS.pinpointOnSelect] === true;
  st.pick = s[STORAGE_KEYS.askPick] && typeof s[STORAGE_KEYS.askPick] === 'object' ? s[STORAGE_KEYS.askPick] : null;
  void loadShortcut();
  void api.storage.local.remove([...LEGACY_STORAGE_KEYS]).catch?.(() => {});
  void renderer.ensure();
  windowId = await resolveWindowId();
  // Why: Keep this order: the draft key needs windowId, and a late load overwrites text a quote just added.
  st.draft = await loadDraft();
  await connectBackground();
  await probe();
}

async function loadShortcut() {
  try {
    const all = api.commands && typeof api.commands.getAll === 'function' ? await api.commands.getAll() : [];
    const c = (all || []).find((x) => x && x.name === COMMANDS.pinpoint);
    if (!c) return;
    st.pinShortcut = c.shortcut || '';
    for (const set of [screen && screen.settings, el && el.settings]) set?.setShortcut(st.pinShortcut);
  } catch {}
}

async function probe() {
  try {
    await client.call('/api/extension/hello', { auth: false });
    if (!st.token) return setPhase('unpaired');
    await client.call('/api/extension/status');
    await enterPaired();
  } catch (err) {
    if (err.kind === 'unpaired') { await forgetToken(); return setPhase('unpaired'); }
    if (err.kind === 'remote') return setPhase('remote');
    st.offlineReason = err.kind === 'http' ? err.message : null;
    setPhase('offline');
    setTimeout(() => { if (st.phase === 'offline') void probe(); }, OFFLINE_RETRY_MS);
  }
}

// Why: Only the newest pairing loop may go on: an older one would paint its own screen over the live code.
let pairGen = 0;
async function startPairing() {
  const gen = ++pairGen;
  try {
    const r = await client.call('/api/extension/pair', { method: 'POST', auth: false, body: { name: `Worca for ${BROWSER[0].toUpperCase()}${BROWSER.slice(1)}`, browser: BROWSER } });
    if (gen !== pairGen) return;
    st.code = r.code;
    setPhase('pairing');
    for (;;) {
      await new Promise((res) => setTimeout(res, 1500));
      if (gen !== pairGen) return;
      let p;
      try { p = await client.call(`/api/extension/pair/${r.requestId}`, { auth: false, headers: { 'X-Worca-Pair-Poll': r.pollKey } }); }
      catch (err) { if (gen !== pairGen) return; return setPhase(err.status === 410 ? 'expired' : err.kind === 'offline' ? 'offline' : 'unpaired'); }
      if (gen !== pairGen) return;
      if (p.status === 'pending') continue;
      if (p.status === 'denied') return setPhase('denied');
      if (p.status === 'approved') {
        st.token = p.token;
        resetActionMatch();
        await api.storage.local.set({ [STORAGE_KEYS.token]: p.token, [STORAGE_KEYS.pairedId]: p.id });
        // Why: Already paired: without a retry here a failed first load leaves the pairing code on screen forever.
        return enterPaired().catch(() => probe());
      }
      return setPhase('expired');
    }
  } catch (err) {
    if (gen !== pairGen) return;
    setPhase(err.kind === 'remote' ? 'remote' : err.kind === 'offline' ? 'offline' : 'unpaired');
  }
}

async function forgetToken() {
  st.token = null;
  resetActionMatch();
  await api.storage.local.remove([STORAGE_KEYS.token, STORAGE_KEYS.pairedId]);
}

async function enterPaired() {
  const [catalog, threads] = await Promise.all([
    client.call('/api/ask/models'),
    client.call('/api/ask/threads?limit=20'),
    loadLists(),
  ]);
  st.catalog = catalog;
  st.pick = validPick(catalog, st.pick, { lock: lockEngine() }) || pickModel(catalog);
  st.threads = threads.threads || [];
  if (st.threadId) st.threads = V.upsertThread(st.threads, { id: st.threadId });
  setPhase('paired');
  patchHead();
  patchComposer();
  void openSocket();
  void matchAction();
}

let listsGen = 0;
async function loadLists({ show = false } = {}) {
  const gen = ++listsGen;
  if (show) { st.lists = 'loading'; patchHead(); pops?.rebuild(); }
  try {
    const [projects, workspaces] = await Promise.all([client.call('/api/projects'), client.call('/api/workspaces')]);
    if (gen !== listsGen) return;
    st.projects = (projects.projects || []).filter((p) => p.exists !== false);
    st.workspaces = workspaces.workspaces || [];
    st.lists = 'ok';
    for (const p of st.projects) if (p.name) st.scopeNames.set(`p:${p.key}`, p.name);
    for (const w of st.workspaces) if (w.name) st.scopeNames.set(`w:${w.id}`, w.name);
  } catch {
    if (gen !== listsGen) return;
    st.lists = 'error';
  }
  patchHead();
  if (pops && el && pops.isOpen(el.scope)) pops.rebuild();
}

const reportLoadError = (err) => { st.error = err && err.message ? err.message : String(err); patchComposer(); };

async function openSocket() {
  const url = await client.wsUrl();
  const prev = st.ws;
  st.ws = null;
  try { prev?.close(); } catch {}
  const ws = new WebSocket(url, ['worca-ext', st.token]);
  st.ws = ws;
  ws.onmessage = (ev) => {
    if (st.ws !== ws) return;
    let f = null;
    try { f = JSON.parse(ev.data); } catch { return; }
    // Why: Frames sent while the socket was down are lost: only a new snapshot ends a turn that finished then.
    if (f.type === 'hello') { if (st.threadId) void openThread(st.threadId).catch(reportLoadError); return; }
    if (f.type === 'ask-title' && typeof f.threadId === 'string') { st.threads = V.retitleThread(st.threads, f.threadId, f.title); patchHead(); }
    if (!st.model || f.threadId !== st.threadId) return;
    const out = st.model.apply(f);
    if (out && out.gap) { void openThread(st.threadId).catch(reportLoadError); return; }
    if (f.type === 'ask-engine' && typeof f.model === 'string' && typeof f.effort === 'string') {
      st.pick = { model: f.model, effort: f.effort };
      patchModel();
      if (pops && el && pops.isOpen(el.model)) pops.rebuild();
    }
    if (f.type === 'ask-scope') adoptServerScope(f.scope, f.label);
    renderTranscript();
  };
  // Why: Closing the old socket fires this later: without the check it drops the new socket and its frames.
  ws.onclose = (ev) => {
    if (st.ws !== ws) return;
    st.ws = null;
    if (ev.code === 4003) { void onPairingEnded(); return; }
    if (holdReconnect) return;
    setTimeout(() => void probe(), 1500);
  };
}

async function onPairingEnded() {
  const used = st.token;
  // Why: Another window may have re-paired and stores its token up to 1.5 s
  // later: wait, and never delete that new token.
  await new Promise((res) => setTimeout(res, 2000));
  const s = await api.storage.local.get(STORAGE_KEYS.token);
  // Why: Another window may have paired again and stored its new token here; removing that ends its pairing.
  if (s[STORAGE_KEYS.token] === used) await forgetToken();
  else { st.token = s[STORAGE_KEYS.token] || null; resetActionMatch(); }
  await probe();
}

// Why: A slow answer for the chat before must not put its messages into the chat that is open now.
let loadGen = 0;

async function openThread(id) {
  const gen = ++loadGen;
  st.threadId = id;
  st.model = null;
  if (!id) { patchHead(); renderTranscript({ force: true }); return; }
  let snap;
  try {
    snap = await client.call(`/api/ask/threads/${encodeURIComponent(id)}`);
  } catch (err) {
    if (gen !== loadGen) return;
    if (err.status === 404) { st.threads = V.dropThread(st.threads, id); return openThread(null); }
    throw err;
  }
  if (gen !== loadGen) return;
  const m = createThreadModel({ threadId: id });
  m.load(snap);
  st.model = m;
  st.threads = V.upsertThread(st.threads, snap.thread);
  const ctx = snap.thread && snap.thread.context;
  for (const c of (snap.thread && Array.isArray(snap.thread.contexts) ? snap.thread.contexts : [])) {
    if (c && (c.kind === 'project' || c.kind === 'workspace') && typeof c.id === 'string' && c.label && c.label !== c.id) st.scopeNames.set(`${c.kind[0] === 'p' ? 'p' : 'w'}:${c.id}`, String(c.label));
  }
  st.scope = ctx && ctx.pinned ? { pinned: true, projectKey: ctx.projectKey || null, workspaceId: ctx.workspaceId || null } : { pinned: false };
  if (snap.thread && snap.thread.model) st.pick = pickModel(st.catalog, snap.thread) || st.pick;
  if (st.ws && st.ws.readyState === 1) st.ws.send(JSON.stringify({ type: 'subscribe', threadId: id }));
  patchHead();
  renderTranscript({ force: true });
  void maybeAutoPin();
}

function newChat() {
  st.error = null;
  st.scopeChosen = false;
  void openThread(null).then(() => maybeAutoPin());
}

let holdReconnect = false;
if (TEST_BUILD) {
  globalThis.__worcaSidebarTest = {
    holdSocket() { holdReconnect = true; st.ws?.close(); },
    releaseSocket() { holdReconnect = false; void probe(); },
    threadId: () => st.threadId,
    pick: () => st.pick,
    files: () => st.files.map((f) => f.name),
  };
}

const busy = () => st.posting || !!(st.model && st.model.inFlight());

async function send() {
  if (!el) return;
  const text = el.input.value.trim();
  if (!text || busy()) return;
  if (st.files.length + reserved(st.files.some((f) => f.capture)) > ATTACH_MAX_FILES) {
    st.error = `A message carries at most ${ATTACH_MAX_FILES} attachments, the page context included. Remove a file.`;
    patchComposer();
    return;
  }
  st.posting = true;
  st.error = null;
  patchComposer();
  const files = st.files;
  // Why: openThread resets st.scope, and a reconnect can call it during any wait below: keep the chosen one.
  const scope = st.scope;
  try {
    if (!st.threadId) {
      const gen0 = loadGen;
      const r = await client.call('/api/ask/threads', { method: 'POST', body: {} });
      st.threads = V.upsertThread(st.threads, r.thread);
      if (loadGen !== gen0) { st.posting = false; patchComposer(); return; }
      await openThread(r.thread.id);
      // Why: Another chat may have been opened meanwhile, and this message would then be sent into it.
      if (st.threadId !== r.thread.id) { st.posting = false; patchComposer(); return; }
      // Why: openThread set the new chat's empty scope: left so, the next message takes it off its project.
      st.scope = scope;
      patchHead();
    }
    // Why: The user can open another chat during the waits here: the message must not land in that one.
    const threadId = st.threadId;
    const ctx = await collectContext(st.withText);
    const quote = st.quote;
    const thread = st.model && st.threadId === threadId ? st.model.thread() : null;
    const body = buildMessageBody({ text, quote, ctx, withText: st.withText, catalog: st.catalog, scope, thread, pick: st.pick, files, action: st.action, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    const r = await client.call(`/api/ask/threads/${encodeURIComponent(threadId)}/messages`, { method: 'POST', body });
    if (quote) st.sentQuotes.set(r.userMessageId, quote);
    if (st.model && st.threadId === threadId) st.model.noteLocalUserMessage({ id: r.userMessageId, text: body.text, attachments: echoAttachments(r.attachments) });
    const sw = r && r.scope;
    if (st.threadId === threadId && sw && typeof sw === 'object' && sw.pinned === true && typeof sw.projectKey === 'string') adoptServerScope(sw, sw.label);
    // Why: Clear only after the message is sent, or a failed send loses the text. And clear the state
    // before the input: el can be null here, and the sent text would come back.
    setDraft('');
    st.quote = null;
    // Why: A file or screenshot added while the message was on its way is not sent yet: keep it.
    st.files = st.files.filter((f) => !files.includes(f));
    st.withText = false;
    if (el) { el.input.value = ''; sizeInput(el.input); }
  } catch (err) {
    st.error = err.kind === 'offline' ? 'Your message may not have been sent. Check the chat before you send it again.'
      : err.status === 409 && !err.code && /in flight/i.test(err.message || '') ? 'Chat is still replying; try again once the answer lands.' : err.message;
    if (err.kind === 'offline') { st.posting = false; return setPhase('offline'); }
  }
  st.posting = false;
  patchComposer();
  renderTranscript();
}

async function stop() {
  if (st.threadId) await client.call(`/api/ask/threads/${encodeURIComponent(st.threadId)}/stop`, { method: 'POST', body: {} }).catch(() => null);
}

function adoptServerScope(scope, label) {
  const s = scope && typeof scope === 'object' ? scope : {};
  st.scope = s.pinned === true ? { pinned: true, projectKey: s.projectKey || null, workspaceId: s.workspaceId || null } : { pinned: false };
  if (st.scope.pinned && typeof label === 'string' && label) st.scopeNames.set(st.scope.workspaceId ? `w:${st.scope.workspaceId}` : `p:${st.scope.projectKey}`, label);
  patchScope();
  if (pops && el && pops.isOpen(el.scope)) pops.rebuild();
}

async function setScope(value) {
  const [kind, id] = String(value).split(':');
  st.scope = kind === 'p' ? { pinned: true, projectKey: id } : kind === 'w' ? { pinned: true, workspaceId: id } : { pinned: false };
  patchScope();
  if (st.threadId) {
    const scope = st.scope.pinned ? (st.scope.workspaceId ? { pinned: true, workspaceId: st.scope.workspaceId } : { pinned: true, projectKey: st.scope.projectKey }) : { pinned: false };
    await client.call(`/api/ask/threads/${encodeURIComponent(st.threadId)}`, { method: 'PATCH', body: { scope } }).catch((e) => { st.error = e.message; patchComposer(); });
  }
}

const catalogEntry = (id) => ((st.catalog && st.catalog.models) || []).find((x) => x.id === id) || null;
const lockEngine = () => (st.model ? chatEngineOf(st.model.messages(), st.pick && st.pick.model, st.catalog, st.model.thread() && st.model.thread().engine) : null);
const pickerEngine = () => lockEngine() || engineOfEntry(catalogEntry(st.pick && st.pick.model));
const reserved = (hasCapture) => reservedSlots({ tab: st.tab, withText: st.withText, quote: st.quote, hasCapture });

async function addFiles(list) {
  st.error = null;
  for (const f of [...(list || [])]) {
    const v = checkAttachment(f, { pending: st.files, engine: pickerEngine() });
    if (!v.ok) { st.error = v.error; continue; }
    const r = reserved(st.files.some((x) => x.capture));
    if (v.others.length + r >= ATTACH_MAX_FILES) { st.error = `At most ${ATTACH_MAX_FILES - r} files with this page's context`; break; }
    let dataBase64 = '';
    try { dataBase64 = bytesToBase64(new Uint8Array(await f.arrayBuffer())); } catch { st.error = `could not read ${v.name}`; continue; }
    st.files = [...v.others, { name: v.name, bytes: f.size, dataBase64, attKind: v.attKind, mime: v.mime }];
  }
  patchComposer();
}

async function addCapture(image, meta) {
  if (st.files.filter((x) => x.capture).length >= CAPTURE_MAX) { st.error = `At most ${CAPTURE_MAX} screenshots per message`; patchComposer(); return; }
  if (st.files.length + reserved(true) >= ATTACH_MAX_FILES) { st.error = 'Remove a file to add this screenshot'; patchComposer(); return; }
  st.files = [...st.files, { name: image.name, bytes: image.bytes, dataBase64: image.dataBase64, attKind: 'image', mime: 'image/png', capture: meta }];
  st.error = null;
  patchComposer();
  el?.input.focus();
}

const namePasted = createPasteNamer((parts, name, opts) => new File(parts, name, opts));
function onPaste(e) {
  const fs = pastedFiles(e.clipboardData);
  if (!fs) return;
  e.preventDefault();
  void addFiles(namePasted(fs));
}

function wireDrop(target, overlay) {
  let depth = 0;
  const show = (on) => { overlay.hidden = !on; };
  const reset = () => { depth = 0; show(false); };
  target.addEventListener('dragenter', (e) => { if (!carriesFiles(e.dataTransfer)) return; e.preventDefault(); depth += 1; show(true); });
  target.addEventListener('dragover', (e) => { if (!carriesFiles(e.dataTransfer)) return; e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; });
  target.addEventListener('dragleave', (e) => { if (!carriesFiles(e.dataTransfer)) return; depth = Math.max(0, depth - 1); if (!depth) show(false); });
  target.addEventListener('drop', (e) => { if (!carriesFiles(e.dataTransfer)) return; e.preventDefault(); reset(); void addFiles(e.dataTransfer.files); });
  target.addEventListener('dragend', reset);
}

async function setPick(next) {
  st.pick = next;
  st.modelPane = 'main';
  void api.storage.local.set({ [STORAGE_KEYS.askPick]: next })?.catch?.(() => {});
  patchModel();
  if (st.threadId) {
    await client.call(`/api/ask/threads/${encodeURIComponent(st.threadId)}`, { method: 'PATCH', body: { model: next.model, effort: next.effort } })
      .catch((e) => { st.error = e.message; patchComposer(); });
  }
}

function openModel(btn) {
  st.modelPane = 'main';
  pops.open(btn, 'ask-pop-model', (panel) => V.fillModelPopover(doc, panel, {
    catalog: st.catalog, pick: st.pick, lock: lockEngine(), pane: st.modelPane,
    onModel: (id) => { pops.close({ focusTrigger: false }); void setPick({ model: id, effort: coerceEffort(catalogEntry(id), st.pick && st.pick.effort) }); el?.input.focus(); },
    onEffort: (eff) => { pops.close({ focusTrigger: false }); if (st.pick) void setPick({ model: st.pick.model, effort: eff }); el?.input.focus(); },
    onPane: (p) => { st.modelPane = p; pops.rebuild(); },
  }));
}

const scopeView = () => V.scopeModel({ status: st.lists, projects: st.projects, workspaces: st.workspaces, scope: st.scope, names: st.scopeNames });
function openScope(btn) {
  pops.open(btn, 'ask-pop-scope', (panel) => V.fillScopePopover(doc, panel, scopeView(), {
    onPick: (v) => { st.scopeChosen = true; pops.close(); void setScope(v); },
    onRetry: () => { void loadLists({ show: true }); },
    onOpen: () => { pops.close(); api.tabs.create({ url: st.baseUrl }); },
  }));
}

const actionCache = new Map();
const ACTION_TTL_MS = 30_000;
const ACTION_CACHE_MAX = 50;
let actionGen = 0;
let actionLoading = null;
const freshMatch = (origin) => { const hit = actionCache.get(origin); return hit && Date.now() - hit.at < ACTION_TTL_MS ? hit : null; };
function resetActionMatch() {
  actionGen += 1;
  actionCache.clear();
  actionLoading = null;
  st.actionOrigin = null;
  st.action = null;
}
async function matchAction() {
  let origin = null;
  try { const u = new URL(st.tab && st.tab.url); origin = /^https?:$/.test(u.protocol) ? u.origin : null; } catch { origin = null; }
  if (st.phase !== 'paired') return;
  const same = origin === st.actionOrigin;
  if (same && (!origin || freshMatch(origin) || actionLoading === origin)) return;
  st.actionOrigin = origin;
  if (!same) st.action = null;
  if (!origin) { patchComposer(); return; }
  const gen = actionGen;
  const hit = freshMatch(origin);
  let match = hit ? hit.match : undefined;
  if (match === undefined) {
    actionLoading = origin;
    try { match = (await client.call(`/api/extension/actions/match?origin=${encodeURIComponent(origin)}`)).match || null; } catch { match = null; }
    if (gen !== actionGen) return;
    if (actionLoading === origin) actionLoading = null;
    const t = Date.now();
    for (const [o, h] of actionCache) if (t - h.at >= ACTION_TTL_MS) actionCache.delete(o);
    actionCache.set(origin, { at: t, match });
    while (actionCache.size > ACTION_CACHE_MAX) actionCache.delete(actionCache.keys().next().value);
  }
  // Why: The tab can change during the lookup: the run of the old page would pin the chat to its project.
  if (st.actionOrigin !== origin) return;
  st.action = match;
  await maybeAutoPin();
  patchComposer();
}

async function maybeAutoPin() {
  const a = st.action;
  if (!a || st.scope.pinned || st.scopeChosen || (!a.projectKey && !a.workspaceId)) return;
  await setScope(a.workspaceId ? `w:${a.workspaceId}` : `p:${a.projectKey}`);
}

async function setPinpointOnSelect(on) {
  st.pinpointOnSelect = !!on;
  for (const set of [screen && screen.settings, el && el.settings]) set?.setPinpoint(st.pinpointOnSelect);
  await api.storage.local.set({ [STORAGE_KEYS.pinpointOnSelect]: st.pinpointOnSelect });
}

const openInWorca = () => api.tabs.create({ url: `${st.baseUrl}/${st.threadId ? `#chat/${st.threadId}` : '#chat'}` });

function setPhase(p) {
  st.phase = p;
  if (p === 'paired') { if (!el) mountPaired(); return; }
  el = null;
  pops?.close({ focusTrigger: false });
  pops = null;
  rowEls.clear();
  const kind = p === 'loading' ? 'offline' : p;
  const s = stateScreen();
  s.box.className = `wx-state wx-${kind}`;
  const row = V.make(doc, 'div', 'wx-state-actions');
  const btn = (cls, label, onClick) => row.append(button(doc, label, { cls, onClick }));
  if (['unpaired', 'denied', 'expired'].includes(p)) btn('btn btn-primary', p === 'unpaired' ? 'Connect' : 'Ask again', () => void startPairing());
  if (p === 'offline' || p === 'loading') btn('btn', 'Try again', () => void probe());
  if (p === 'pairing') btn('btn', 'Open Worca', openInWorca);
  s.body.replaceChildren(...V.stateNodes(doc, kind, { baseUrl: st.baseUrl, reason: p === 'offline' ? st.offlineReason : null, code: st.code && `${st.code.slice(0, 3)} ${st.code.slice(3)}` }), row);
  s.settings.sync(st.baseUrl);
  if (s.box.parentNode !== app) app.replaceChildren(s.box);
}

function stateScreen() {
  if (screen) return screen;
  const box = V.make(doc, 'div', 'wx-state');
  const body = V.make(doc, 'div', 'wx-state-body');
  const settings = V.buildSettings(doc, { value: st.baseUrl, onSave: (v) => void saveBaseUrl(v, settings), pinpointOnSelect: st.pinpointOnSelect, onPinpoint: (on) => void setPinpointOnSelect(on) });
  settings.setShortcut(st.pinShortcut);
  box.append(body, settings.el);
  screen = { box, body, settings };
  return screen;
}

async function saveBaseUrl(raw, settings = screen.settings) {
  const v = normalizeBaseUrl(raw);
  if (!v) { settings.invalid('Use http://127.0.0.1:<port> or http://localhost:<port>'); return; }
  st.baseUrl = v;
  settings.reset(v);
  await api.storage.local.set({ [STORAGE_KEYS.baseUrl]: v });
  pairGen += 1;
  await forgetToken();
  void probe();
}

function mountPaired() {
  const page = V.make(doc, 'div', 'chat-page');
  page.dataset.view = 'thread';
  page.dataset.history = 'closed';
  const convo = V.make(doc, 'div', 'chat-convo');
  const head = V.make(doc, 'div', 'chat-head');
  const threads = V.make(doc, 'select', 'wx-select');
  threads.setAttribute('aria-label', 'Chat');
  threads.onchange = () => { if (threads.value) { st.scopeChosen = false; void openThread(threads.value).catch(reportLoadError); } else newChat(); };
  const newBtn = V.buildNewChatButton(doc, 'chat-head-btn', () => newChat());
  const settingsBtn = iconButton(doc, 'btn btn-quiet btn-icon chat-head-btn', 'Settings', V.ICON.settings, () => {
    settings.el.hidden = !settings.el.hidden;
    if (!settings.el.hidden) settings.el.open = true;
  });
  settingsBtn.setAttribute('data-wx-settings-btn', '');
  head.append(threads, newBtn, settingsBtn);
  const settings = V.buildSettings(doc, { value: st.baseUrl, onSave: (v) => void saveBaseUrl(v, settings), pinpointOnSelect: st.pinpointOnSelect, onPinpoint: (on) => void setPinpointOnSelect(on) });
  settings.setShortcut(st.pinShortcut);
  settings.el.hidden = true;
  settings.el.classList.add('wx-settings-paired');
  const transcript = V.make(doc, 'div', 'ask-transcript');
  transcript.setAttribute('data-ask-scroll', '');
  const col = V.make(doc, 'div', 'ask-transcript-col');
  transcript.appendChild(col);
  const dock = V.make(doc, 'div', 'chat-dock');
  const composer = V.buildComposer(doc, {
    placeholder: 'Ask about this page…', onInput: (v) => setDraft(v), onSend: () => void send(), onStop: () => void stop(),
    onFiles: (fs) => void addFiles(fs), onPaste,
    onCapture: () => { st.error = null; patchComposer(); try { bg?.postMessage({ type: 'capture' }); } catch {} },
    onScope: (btn) => openScope(btn), onModel: (btn) => openModel(btn),
    onCtx: (btn) => pops.open(btn, 'ask-pop-ctx', (p) => V.fillCtxPopover(doc, p, V.meterState(st.model ? st.model.totals() : {}))),
  });
  dock.appendChild(composer.el);
  const drop = V.buildDropOverlay(doc);
  convo.append(head, settings.el, transcript, dock, drop);
  page.appendChild(convo);
  app.replaceChildren(page);
  pops = V.createPopovers(doc, composer.el);
  wireDrop(convo, drop);
  el = { page, threads, settings, transcript, col, dock, drop, ...composer };
  el.input.value = st.draft;
  requestAnimationFrame(() => sizeInput(el.input));
  new ResizeObserver(() => page.style.setProperty('--chat-dock-h', `${dock.offsetHeight}px`)).observe(dock);
  patchHead();
  patchComposer();
  renderTranscript({ force: true });
}

function patchHead() {
  if (!el) return;
  el.threads.replaceChildren(...V.threadOptions(st.threads, st.threadId).map((o) => new Option(o.label, o.value, false, o.selected)));
  patchScope();
}

function patchScope() { if (el) V.patchScopePill(el.scope, el.scopeLabel, scopeView()); }

function patchModel() {
  if (!el) return;
  const btn = el.modelLabel.parentNode;
  const models = (st.catalog && st.catalog.models) || [];
  const opts = { active: lockEngine(), notReady: st.catalog && st.catalog.notReady, current: st.pick && st.pick.model };
  if (needsHarness(st.catalog, models.filter((m) => m && !m.hidden), { ...opts, lock: opts.active })) {
    el.modelLabel.textContent = SET_UP_HARNESS;
    el.modelEffort.textContent = '';
    el.modelEffort.hidden = true;
    el.modelEngine.textContent = '';
    el.modelEngine.hidden = true;
    if (btn) { delete btn.dataset.engine; btn.dataset.setup = ''; }
    return;
  }
  const entry = catalogEntry(st.pick && st.pick.model);
  const eng = pickerEngine();
  const notReady = engineNotReady(st.catalog, eng);
  const flagged = !!notReady || (!!entry && (entry.costUnreliable === true || (Array.isArray(entry.secretsMissing) && entry.secretsMissing.length > 0)));
  el.modelLabel.textContent = (entry ? entry.label || entry.id : (st.pick ? st.pick.model : '')) + (flagged ? ' ⚠' : '');
  el.modelEffort.textContent = entry && entry.noEffort ? '' : (st.pick ? st.pick.effort : '');
  el.modelEffort.hidden = !!(entry && entry.noEffort);
  const engName = pickerEngineName(models, eng, opts);
  el.modelEngine.textContent = engName;
  el.modelEngine.hidden = !engName;
  if (btn) { btn.dataset.engine = eng; delete btn.dataset.setup; }
}

function patchMeter() {
  if (!el) return;
  const s = V.meterState(st.model ? st.model.totals() : {});
  const key = JSON.stringify(s);
  if (key === el.meterKey) return;
  el.meterKey = key;
  V.patchMeter(el, s);
  if (pops && pops.isOpen(el.ctxBtn)) pops.rebuild();
}

function patchComposer() {
  if (!el) return;
  const chipsKey = [st.quote, st.files, st.tab && st.tab.title, !!(st.tab && st.tab.readable), st.withText];
  if (!el.chipsKey || chipsKey.some((v, i) => v !== el.chipsKey[i])) {
    el.chipsKey = chipsKey;
    const chips = [];
    if (st.quote) chips.push(buildQuoteChip(doc, st.quote, () => { st.quote = null; patchComposer(); el.input.focus(); }));
    for (const f of st.files) chips.push(V.buildFileChip(doc, f, () => { st.files = st.files.filter((x) => x !== f); patchComposer(); el.input.focus(); }));
    chips.push(V.buildPageChip(doc, { title: st.tab && st.tab.title, readable: !!(st.tab && st.tab.readable), on: st.withText }, () => { st.withText = !st.withText; patchComposer(); }));
    el.chips.replaceChildren(...chips);
  }
  el.chips.hidden = false;
  el.lead.replaceChildren(V.buildSendsNote(doc, st.tab, st.withText, !!st.quote, { screenshots: st.files.filter((f) => f.capture).length, action: st.action }));
  el.msg.textContent = st.error || '';
  el.msg.hidden = !st.error;
  const b = busy();
  el.send.hidden = b;
  el.stop.hidden = !b;
  patchScope();
  patchModel();
  patchMeter();
}

const rowText = (r) => { const live = st.model && st.model.live(); return live && live.messageId === r.id ? live.text : (r.text || ''); };
const rowLive = (r) => { const live = st.model && st.model.live(); return !!(live && live.messageId === r.id); };
const entryFor = (r) => V.buildRow(doc, r, { text: rowText, live: rowLive, renderer, sentQuote: st.sentQuotes.get(r.id) || null, openInWorca });

function renderTranscript({ force = false } = {}) {
  if (!el) return;
  if (!st.model) { el.col.replaceChildren(); rowEls.clear(); patchComposer(); return; }
  const d = st.model.takeDirty();
  const rows = st.model.messages();
  const nearBottom = el.transcript.scrollHeight - el.transcript.scrollTop - el.transcript.clientHeight < 80;
  if (force || d.structure || rows.some((r) => !rowEls.has(r.id)) || rowEls.size !== rows.length) {
    rowEls.clear();
    el.col.replaceChildren(...rows.map((r) => { const e = entryFor(r); rowEls.set(r.id, e); return e.el; }));
  } else {
    const rebuild = new Set([...d.messages, ...d.blocks.keys()]);
    for (const id of rebuild) {
      const r = rows.find((x) => x.id === id); const old = rowEls.get(id);
      if (!r || !old) continue;
      const e = entryFor(r); old.el.replaceWith(e.el); rowEls.set(id, e);
    }
    for (const id of d.answer) {
      if (rebuild.has(id)) continue;
      const r = rows.find((x) => x.id === id); const e = rowEls.get(id);
      if (r && e && e.answer) V.renderAnswerInto(e.answer, rowText(r), renderer, { live: rowLive(r) });
    }
  }
  if (nearBottom || force) el.transcript.scrollTop = el.transcript.scrollHeight;
  patchComposer();
}

void boot();
