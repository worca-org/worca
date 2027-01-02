import { failedTitle, UNREACHABLE_DETAIL } from './action-errors.mjs';
import { browserTimeZone } from './schedule-sheet.mjs';
import { scheduleHref } from './scheduled-runs/schedule-links.mjs';
import { chooseSyncRefusal } from './branch-sync.mjs';
import { relTime } from '../../src/shared/format.mjs';
import { createThreadModel } from './ask-model.mjs';
import { fmtBytes } from './run-telemetry-view.mjs';
import { credentialBadge } from './credential-badges.mjs';
import { createMarkdownRenderer } from './ask-markdown.mjs';
import { createRefChips } from './ask-ref-chips.mjs';
import { createFileLinks } from './ask-file-links.mjs';
import { createDotOrbs } from './dot-orb.mjs';
import { renderAutoProposal, AUTO_PROPOSAL_ORDER_CARD } from './auto-proposal.mjs';
import { PROGRESS_CARD_TYPE } from './ask-run-card.mjs';
import { createRunReads } from './chat/run-source.mjs';
import { COMMAND_CARD_TYPE } from './ask-command-card.mjs';
import { buildTrace, scheduleTrace } from './auto-build.mjs';
import { engineLabel } from '../../src/shared/engine-switch.mjs';
import { chatSpawnsAgents, isEngineSetupNotice } from './ask-engine.mjs';
import { formatQuotedMessage } from './pinpoint-model.mjs';
import { ATTACH_MAX_MESSAGE_BYTES, bytesToBase64 as attachBase64, canReadFile, carriesFiles, checkAttachment, createPasteNamer, pastedFiles, sameFile } from './attach-files.mjs';
import { addedExtrasName } from '../../src/shared/extras-names.mjs';
import { notify, chatSubject } from './feedback.mjs';
import { DESIGN_GONE } from './tool-design.mjs';
import { currentLevel, levelShows } from './ui-level.mjs';
import { chatCardBuilder, composerAddons } from './chat/extensions.mjs';
import { CARD_ICO } from './chat/change-cards.mjs';
import { keepFocus } from './chat/keep-focus.mjs';
import { flagOn, onFlagChange } from './flags.mjs';
import { createAttachStore } from './requirements-attach/store.mjs';
import { createComposerDrafts, NEW_CHAT } from './chat/composer-drafts.mjs';
import { mountChatAttach, jsonFetcher } from './requirements-attach/entries.mjs';
import { renderAttachedCards, pullLabel } from './requirements-attach/cards.mjs';
import { attachHashSearch } from './requirements-attach/hash-search.mjs';
import { guardScopeChange } from './requirements-attach/scope-guard.mjs';
import { revalidate } from './requirements-attach/revalidate.mjs';
import { createDocumentModal } from './feature-pull/modal.mjs';
import { mountChatsColumn } from './chats-column.mjs';
import { CHATS_PAGE } from './chats-list.mjs';
import { chatPageKeyAction, keyHint, isMac, LIST_FIELD } from './list-keys.mjs';
import { openKeysSheet } from './keys-sheet.mjs';
import { gitOn } from './git-gate.mjs';
import { chatMark } from './chat-origin.mjs';
import { RUN_QUESTION_TYPE } from '../../src/shared/run-question.mjs';
import { CARD_TYPES } from '../../src/shared/chat-card-types.mjs';
import { postRunStart } from './chat/run-start.mjs';
import { RUN_PROPOSAL_BUILDER, createCardHolds, buildRunProposalCard } from './chat/run-proposal-card.mjs';
import { mountMomentTrack, momentKeyAction, turnsOf } from './chat/moments.mjs';
import { mountTopLine } from './chat/top-line.mjs';
import { mountMessageTime } from './chat/message-time.mjs';
import { createScrollPin } from './chat/scroll-pin.mjs';
import { createMcpPicker } from './chat/mcp-picker.mjs';
import { createScopeMenu } from './chat/scope-menu.mjs';
import { createModelMenu } from './chat/model-menu.mjs';
import { createQueue, QUEUE_MAX } from './chat/queue.mjs';
import { createStream } from './chat/stream.mjs';
import { createTranscript } from './chat/transcript.mjs';
import { echoAttachments } from './chat/surface-client.mjs';
import { closedProposal } from '../../src/shared/old-shaper-card.mjs';
import { NO_PROJECT_LABEL, scopeFromContext, scopeKind, scopeIcon, kindChip, projectKind } from './chat/scope-ui.mjs';
import { icon, strokeSvg } from './icons.mjs';
import { appendDraftText, buildQuoteChip, checkMark, iconButton, paintSuggestion, sizeInputForPlaceholder } from './ask/composer-parts.mjs';
import { withoutChips } from './ask-page-chips.mjs';
import { sideSuggestions } from './ask-side-suggest.mjs';
import { createAskComposerCards, ASK_COMPOSER_CARD_TYPES } from './ask-composer-cards.mjs';
import { jsonFetch, jsonResult, refusalText } from './http.mjs';
import { ctxLevel, ctxPercent, fmtCtx, ctxTitle, fmtUsd } from './ask-meter.mjs';
import { renderContextDetails, ctxRing, paintCtxRing, validContexts } from './ask-context-view.mjs';
export {
  fmtTokens, CTX_COMPACT_BUFFER, CTX_WARN, CTX_HIGH, CTX_COST_HINT,
  fmtWindow, ctxTrigger, ctxLevel, ctxPercent, fmtCtx, ctxTitle, fmtShare, ctxBreakdown, fmtUsd,
} from './ask-meter.mjs';

const INPUT_PLACEHOLDER = 'Ask about any run, agent, or project…';

const ICONS = {
  plus: 'M12 5v14M5 12h14',
  chevronDown: 'M6 9l6 6 6-6',
  send: 'M12 19V5M6 11l6-6 6 6',
  down: 'M12 5v14M6 13l6 6 6-6',
  mic: ['M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z', 'M19 11a7 7 0 0 1-14 0', 'M12 18v3'],
  voiceTalk: ['M7.9 20A9 9 0 1 0 4 16.1L2 22z', 'M8 10h8M8 14h5'],
  voiceHandsFree: ['M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4'],
  pin: ['M12 17v5', 'M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z'],
  search: ['M5 11a6 6 0 1 0 12 0a6 6 0 1 0-12 0', 'M20 20l-4.5-4.5'],
  expand: ['M14 4h6v6', 'M10 20H4v-6', 'M20 4l-6.5 6.5', 'M4 20l6.5-6.5'],
  sideHide: ['M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z', 'M15 4v16', 'M8 10l2 2-2 2'],
  requirements: ['M8 4h8l3 3v13H5V4h3', 'M9 11h6M9 15h4', 'M9 4v2h6V4'],
  layers: ['M12 3l9 4.5-9 4.5-9-4.5z', 'M3 12l9 4.5 9-4.5', 'M3 16.5l9 4.5 9-4.5'],
};
const VOICE_MODE_ICONS = { dictate: ICONS.mic, talk: ICONS.voiceTalk, handsfree: ICONS.voiceHandsFree };

export { groupContexts, fmtElapsed } from './ask-context-view.mjs';
export function fmtAgents(n) {
  return Number.isFinite(n) && n > 0 ? `${n} agent${n === 1 ? '' : 's'}` : null;
}

export const fmtStarted = (iso, now = Date.now()) => relTime(iso, { now, empty: null });

export function chipPickerTop({ top, bottom, panelH, sheetH, gap = 6 }) {
  const below = bottom + gap;
  const above = top - gap - panelH;
  let t = (below + panelH <= sheetH - gap) || above < gap ? below : above;
  if (sheetH > 0 && t + panelH > sheetH - gap) t = sheetH - panelH - gap;
  return Math.max(0, t);
}

const THREADS_REFRESH_MS = 250;
const REVEAL_WAIT_MS = 5000;
const HISTORY_KEY = 'worca-cc.chat.history';
const HISTORY_OVERLAY_BELOW = 1100;

export function createAskPanel({ doc, win, fetch, sendWs, confirm, getPageContext, openNewPipeline, openComposer = null, showTerminal = () => {}, openEngineSetup = null, openAddModel = null, loadMarkdown, hljsLoader, storage, raf, now, runStore = null, createVoice = null, voiceLongPressMs = 500, chatDeps = null, onRoute = null, onUnread = null, composerActions = null, summariseCommands = () => true, getPageChips = () => [], getPageScope = () => null, sideActions = null, onToolScope = () => {}, onChatsClosed = () => {}, designChat = null,
  sideChatsHost = null, sideChatsActions = null, goChat = () => {}, closeSideNav = () => {}, toggleSideRail = () => {}, revealSideList = () => false, chatWidgets = null }) {
  const st = {
    open: false,
    threadId: null,
    designThread: null,
    designId: null,
    designs: [],
    designGen: 0,
    loadGen: 0,
    designMount: 0,
    focusChains: new Map(),
    listDesigns: false,
    ext: null,
    lentTips: [],
    model: null,
    picker: null,
    scope: { pinned: false, projectKey: null, workspaceId: null, label: null },
    scopeHeld: null,
    leftOut: new Set(),
    pageChipsSig: null,
    host: 'page',
    scopeFollowsPage: true,
    recent: [],
    recentSig: null,
    recentFrom: null,
    recentGen: 0,
    recentStale: false,
    fitW: null,
    sideSig: null,
    popover: null,
    contexts: [],
    threadsRefresh: null,
    worktrees: [],
    mcp: { off: { sets: [], members: [] }, preview: null, failed: false, gen: 0, queued: false, render: null, saving: Promise.resolve() },
    commands: new Map(),
    moments: null,
    widgets: null,
    revealCard: null,
    momentHit: null,
    pinned: true,
    leftAt: null,
    restoreTop: null,
    scrollSeen: null,
    wantThread: undefined,
    threadLoad: null,
    unread: false,
    historyStale: false,
    historyAsPush: false,
    unreadThread: null,
    askedIn: new Set(),
    pendingFiles: [],
    quote: null,
    sending: false,
    subscribedFor: null,
    destroyed: false,
    voice: null,
    voiceSent: null, voiceDraft: false, voiceSupersedes: null, voiceSendId: null,
    voiceLongPress: null,
    voiceSwallowClick: false,
    voiceNote: '',
    voiceSaid: 'off',
    rowEls: null,
    seenRows: new Set(),
    cardEls: null,
    cardOptions: null,
    answerPending: null,
    runPoked: false,
    addons: [],
    queues: new Map(),
    stopBy: null,
    stopAfterSend: false,
    echo: null,
    hist: { idx: -1, draft: '' },
    draftFor: undefined,
    draftSwapping: false,
    basePlaceholder: INPUT_PLACEHOLDER,
    suggestion: null,
    suggestionsOff: false,
    suggestDismissed: null,
    attachOffs: [],
  };
  const el = {};
  const watchers = new Set();
  const commandCardOf = new WeakMap();
  function emitWatch(kind) {
    for (const fn of [...watchers]) { try { fn(kind); } catch {} }
  }
  const renderer = createMarkdownRenderer({ doc, load: loadMarkdown, hljsLoader });
  const attachStore = createAttachStore({ storage: null, key: 'worca-cc.attach.chat' });
  const attachFetch = jsonFetcher((...a) => fetch(...a));
  const drafts = createComposerDrafts({ storage, now });
  const goneChats = new Set();
  let allGone = 0;
  const resolveFetch = (url, opts = {}) => attachFetch(url, { method: opts.method, body: typeof opts.body === 'string' ? JSON.parse(opts.body) : opts.body });
  const refChips = createRefChips({ doc, fetch, runStore, now, root: () => el.transcript || null, visible: () => st.open });
  const fileLinks = createFileLinks({ doc, fetch, now, threadId: () => st.threadId || null, root: () => el.transcript || null,
    enabled: () => chatDep('linksInPanel') !== false && chatDep('linksRead') !== false, onOpen: (t) => chatDep('openFileLink', t),
    webHint: (href) => chatDep('linkHint', href) ?? null });
  const orbs = createDotOrbs({ doc, win });

  function readStoredThread() { try { return storage.getItem('worca-cc.ask.thread') || null; } catch { return null; } }
  function storeThread(id) {
    try {
      if (id) storage.setItem('worca-cc.ask.thread', id);
      else storage.removeItem('worca-cc.ask.thread');
    } catch {}
  }

  function sizeInputAndSaveDraft() {
    sizeInputForPlaceholder(el.input, st.suggestion?.text);
    saveDraft();
  }

  function draftKeyNow() {
    return typeof st.wantThread === 'string' ? st.wantThread : st.threadId || NEW_CHAT;
  }
  function saveDraft() {
    if (st.draftSwapping || st.draftFor == null) return;
    drafts.put(st.draftFor, { text: st.hist.idx >= 0 ? st.hist.draft : el.input.value, features: attachStore.get(), files: st.pendingFiles, quote: st.quote });
  }
  function showHomeDraft() {
    if (st.draftFor === NEW_CHAT) return;
    swapDraft(NEW_CHAT);
    carryAttachedScope();
  }
  function forgetDrafts(ids) {
    if (ids) for (const id of ids) goneChats.add(id); else allGone += 1;
    if (ids ? ids.includes(st.draftFor) : st.draftFor !== NEW_CHAT && !!st.draftFor) st.draftFor = null;
    drafts.dropMany(ids);
  }
  function swapDraft(nextKey) {
    if (nextKey === st.draftFor) return;
    const early = st.draftFor === undefined ? { text: el.input.value, files: st.pendingFiles, quote: st.quote } : null;
    saveDraft();
    st.draftSwapping = true;
    const next = drafts.get(nextKey);
    el.input.value = early?.text ? [next.text.replace(/\s*$/, ''), early.text].filter(Boolean).join('\n') : next.text;
    st.pendingFiles = early?.files.length ? early.files : next.files;
    st.quote = early?.quote || next.quote;
    attachStore.replace(next.features);
    st.hist = { idx: -1, draft: '' };
    st.draftFor = nextKey;
    st.draftSwapping = false;
    if (el.hash) el.hash.close();
    sizeInputAndSaveDraft();
    renderChips();
    paintAttached();
    updateSendStop();
  }

  function make(tag, className, text) {
    const n = doc.createElement(tag);
    if (className) n.className = className;
    if (text != null) n.textContent = text;
    return n;
  }
  function lineIcon(d, size = 17, stroke = 1.9) { return strokeSvg(doc, d, { size, stroke }); }
  function setTip(btn, text) {
    btn.dataset.tip = text;
    btn.removeAttribute('title');
  }
  function historyIcon() {
    return lineIcon(['M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z', 'M14 3v4a1 1 0 0 0 1 1h4',
      'M9 9h2', 'M9 13h6', 'M9 17h6'], 20, 1.5);
  }

  function buildRoot() {
    const page = make('div', 'chat-page');
    page.setAttribute('data-chat-page', '');
    page.dataset.view = 'home';
    page.dataset.fresh = 'yes';
    page.dataset.host = 'page';
    page.dataset.widgets = 'none';
    page.dataset.history = 'closed';

    el.history = buildHistory();
    page.appendChild(el.history);
    el.scrim = make('div', 'chat-scrim');
    el.scrim.setAttribute('data-chat-scrim', '');
    el.scrim.hidden = true;
    el.scrim.addEventListener('click', () => {
      setHistoryOpen(false, { persist: false });
      try { historyToggle().focus(); } catch {}
    });
    page.appendChild(el.scrim);

    const convo = make('div', 'chat-convo');
    el.convo = convo;
    const head = make('header', 'chat-head');
    el.head = head;
    const threadsBtn = iconButton(doc, 'btn btn-quiet btn-icon chat-head-btn chat-history-toggle', 'History', historyIcon(), () => toggleHistory());
    threadsBtn.setAttribute('data-ask-threads-btn', '');
    threadsBtn.setAttribute('aria-controls', 'chat-history');
    el.historyBtn = threadsBtn;
    head.appendChild(threadsBtn);
    el.title = make('div', 'ask-title', 'New chat');
    head.appendChild(el.title);
    el.headSlot = make('span', 'chat-head-design');
    el.headSlot.hidden = true;
    head.appendChild(el.headSlot);
    head.appendChild(make('span', 'chat-head-spacer'));
    el.sideThread = make('button', 'ask-side-thread');
    el.sideThread.type = 'button';
    el.sideThread.setAttribute('data-ask-side-thread', '');
    el.sideThread.setAttribute('aria-haspopup', 'dialog');
    el.sideThread.setAttribute('aria-controls', 'chat-history');
    el.sideThread.setAttribute('aria-expanded', 'false');
    el.sideThreadLabel = make('span', 'ask-side-thread-t', 'New chat');
    el.sideThread.append(el.sideThreadLabel, lineIcon(ICONS.chevronDown, 14, 2));
    el.sideThread.addEventListener('click', () => toggleHistory());
    head.appendChild(el.sideThread);
    const sideNew = iconButton(doc, 'btn btn-quiet btn-icon chat-head-btn ask-side-btn', 'New chat', ICONS.plus, () => {
      if (historyOverlayOpen()) setHistoryOpen(false, { persist: false });
      newThread();
      route(null);
    });
    sideNew.setAttribute('data-ask-new-btn', '');
    sideNew.setAttribute('data-ask-side-new', '');
    head.appendChild(sideNew);
    const inChat = iconButton(doc, 'btn btn-quiet btn-icon chat-head-btn ask-side-btn', 'Open in Chat', ICONS.expand, () => {
      if (sideActions && typeof sideActions.openInChat === 'function') sideActions.openInChat(threadIdNow());
    });
    inChat.setAttribute('data-ask-open-in-chat', '');
    head.appendChild(inChat);
    const hide = iconButton(doc, 'btn btn-quiet btn-icon chat-head-btn ask-side-btn', 'Hide chat', ICONS.sideHide, () => {
      if (sideActions && typeof sideActions.hide === 'function') sideActions.hide();
    });
    hide.setAttribute('data-ask-side-hide', '');
    head.appendChild(hide);
    convo.appendChild(head);

    el.home = make('div', 'chat-home');
    el.home.setAttribute('data-chat-home', '');
    el.heroSlot = make('div', 'chat-hero-slot');
    el.heroSlot.setAttribute('data-chat-hero-slot', '');
    el.home.appendChild(el.heroSlot);
    convo.appendChild(el.home);
    el.sideEmpty = buildSideEmpty();
    convo.appendChild(el.sideEmpty);

    el.transcript = make('div', 'ask-transcript');
    el.transcript.setAttribute('data-ask-scroll', '');
    el.transcript.addEventListener('scroll', updatePinFromScroll);
    el.transcript.addEventListener('wheel', noteScrollIntent, { passive: true });
    el.transcript.addEventListener('touchmove', noteScrollIntent, { passive: true });
    el.transcript.addEventListener('pointerdown', onScrollPress, true);
    el.transcriptCol = make('div', 'ask-transcript-col');
    el.transcript.appendChild(el.transcriptCol);
    convo.appendChild(el.transcript);
    el.designSlot = make('div', 'chat-design');
    el.designSlot.setAttribute('data-chat-design', '');
    el.designSlot.hidden = true;
    convo.appendChild(el.designSlot);

    el.chatDock = make('div', 'chat-dock');
    el.chatDock.setAttribute('data-chat-dock', '');
    convo.appendChild(el.chatDock);
    el.composer = buildComposer();
    el.heroSlot.appendChild(el.composer);

    el.live = make('div', 'sr-only');
    el.live.setAttribute('aria-live', 'polite');
    convo.appendChild(el.live);

    el.jump = make('button', 'btn btn-icon btn-raised ask-jump is-away');
    el.jump.type = 'button';
    el.jump.setAttribute('aria-label', 'Jump to latest');
    el.jump.title = 'Jump to latest';
    el.jump.appendChild(lineIcon(ICONS.down, 14, 2.2));
    const jumpDot = make('span', 'btn-dot');
    jumpDot.setAttribute('aria-hidden', 'true');
    jumpDot.hidden = true;
    el.jump.appendChild(jumpDot);
    el.jump.addEventListener('click', () => scrollPin.onJumpClick());
    el.chatDock.appendChild(el.jump);
    convo.appendChild(buildDropTarget(convo));
    page.appendChild(convo);

    el.widgets = make('aside', 'chat-widgets');
    el.widgets.id = 'chat-widgets';
    el.widgets.setAttribute('data-chat-widgets', '');
    el.widgets.setAttribute('aria-label', 'Widgets');
    page.appendChild(el.widgets);
    el.widgetsScrim = make('div', 'chat-widgets-scrim');
    el.widgetsScrim.hidden = true;
    page.appendChild(el.widgetsScrim);

    el.sheet = convo;
    el.page = page;
    paintHistory();
    mountChats();
    return page;
  }

  function bytesToBase64(bytes) { return attachBase64(bytes, (s) => win.btoa(s)); }

  function setComposerMsg(text) {
    el.composerMsg.textContent = text || '';
    el.composerMsg.hidden = !text;
  }

  function renderChips() {
    el.chips.replaceChildren();
    el.chips.hidden = !st.pendingFiles.length && !st.quote;
    if (st.quote) el.chips.appendChild(buildQuoteChip(doc, st.quote, () => { setQuote(null); focusComposer(); }));
    for (const f of st.pendingFiles) {
      const chip = make('span', 'ask-chip');
      if (f.attKind === 'image' && f.dataBase64) {
        const img = doc.createElement('img');
        img.className = 'ask-chip-thumb';
        img.alt = f.name;
        img.src = `data:${f.mime};base64,${f.dataBase64}`;
        chip.appendChild(img);
      }
      const nameEl = make('span', 'ask-chip-name', f.name);
      nameEl.title = `${f.name} · ${fmtBytes(f.bytes) || '0 B'}`;
      chip.appendChild(nameEl);
      const x = make('button', 'ask-chip-x');
      x.append(icon(doc, 'x', 12));
      x.type = 'button';
      x.setAttribute('aria-label', `Remove ${f.name}`);
      x.addEventListener('click', () => {
        st.pendingFiles = st.pendingFiles.filter((p) => p !== f);
        renderChips();
      });
      chip.appendChild(x);
      el.chips.appendChild(chip);
    }
    saveDraft();
  }

  function setQuote(q) {
    if (st.destroyed) return false;
    const text = q && typeof q.text === 'string' ? q.text.trim() : '';
    st.quote = text ? { text, ...(q.src ? { src: String(q.src) } : {}), ...(q.code ? { code: true } : {}) } : null;
    renderChips();
    return !!st.quote;
  }

  function sendQuoted({ quote, text }) {
    const add = String(text ?? '').trim();
    if (!add || st.destroyed) return false;
    setQuote(quote);
    if (el.input.value.trim() || (st.model && st.model.live())) { appendToComposer(add); return false; }
    el.input.value = add;
    sizeInputAndSaveDraft();
    const loading = typeof st.wantThread === 'string' && st.wantThread !== st.threadId ? st.threadLoad : null;
    const owner = st.draftFor;
    (loading ? loading.catch(() => null) : Promise.resolve()).then(() => st.draftFor === owner && sendMessage()).catch(() => false).then((ok) => { if (!ok) focusComposer(); });
    return true;
  }

  async function addFiles(fileList) {
    const owner = st.draftFor;
    const here = () => !owner || st.draftFor === owner;
    const held = () => (here() ? st.pendingFiles : drafts.get(owner).files);
    const wipes = allGone;
    const gone = () => goneChats.has(owner) || (wipes !== allGone && !!owner && owner !== NEW_CHAT);
    for (const f of [...(fileList || [])]) {
      let target = held().find((p) => sameFile(p, f)) || null;
      if (!target) {
        for (const p of held()) {
          if (p.file && p.pickedName === f.name && !(await canReadFile(p.file))) { target = p; break; }
        }
      }
      const v = checkAttachment(f, { pending: held().filter((p) => p !== target), engine: pickerEngine() });
      if (!v.ok) { setComposerMsg(v.error); continue; }
      let dataBase64 = '';
      try {
        dataBase64 = bytesToBase64(new Uint8Array(await f.arrayBuffer()));
      } catch { setComposerMsg(`could not read ${v.name}`); continue; }
      if (gone()) return;
      const replaced = held().filter((p) => p === target || sameFile(p, f));
      const rest = held().filter((p) => !replaced.includes(p));
      const name = replaced.length ? replaced[0].name : addedExtrasName(rest.map((p) => p.name), v.name);
      const item = { name, pickedName: f.name, file: f, bytes: f.size, lastModified: f.lastModified, dataBase64, attKind: v.attKind, mime: v.mime };
      const at = replaced.length ? held().indexOf(replaced[0]) : -1;
      const files = at === -1 ? [...rest, item] : [...held().slice(0, at).filter((p) => !replaced.includes(p)), item,
        ...held().slice(at + 1).filter((p) => !replaced.includes(p))];
      if (here()) st.pendingFiles = files;
      else drafts.put(owner, { ...drafts.get(owner), files });
    }
    renderChips();
  }

  function buildDropTarget(sheet) {
    const overlay = make('div', 'ask-drop');
    overlay.setAttribute('data-ask-drop', '');
    overlay.setAttribute('aria-hidden', 'true');
    overlay.hidden = true;
    overlay.appendChild(make('span', 'ask-drop-label', 'Drop files to attach'));
    let depth = 0;
    const show = (on) => { overlay.hidden = !on; };
    const reset = () => { depth = 0; show(false); };
    sheet.addEventListener('dragenter', (e) => {
      if (!carriesFiles(e.dataTransfer)) return;
      e.preventDefault();
      depth += 1;
      show(true);
    });
    sheet.addEventListener('dragover', (e) => {
      if (!carriesFiles(e.dataTransfer)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    });
    sheet.addEventListener('dragleave', (e) => {
      if (!carriesFiles(e.dataTransfer)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) show(false);
    });
    sheet.addEventListener('drop', (e) => {
      if (!carriesFiles(e.dataTransfer)) return;
      e.preventDefault();
      reset();
      addFiles(e.dataTransfer.files);
    });
    sheet.addEventListener('dragend', reset);
    return overlay;
  }

  const namePastedFiles = createPasteNamer((parts, name, opts) => new win.File(parts, name, opts));

  function onComposerPaste(e) {
    const files = pastedFiles(e.clipboardData);
    if (!files) return;
    e.preventDefault();
    addFiles(namePastedFiles(files));
  }

  function turnBusy() { return !!(st.model && (st.model.live() || st.model.inFlight())); }
  function motionOk() {
    try { return !(win.matchMedia && win.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch { return true; }
  }

  function updateSendStop() {
    if (!el.send) return;
    const streaming = !!(st.model && st.model.live());
    const busy = turnBusy();
    const q = queueOf(st.threadId);
    const full = busy && !!q && q.items.length >= QUEUE_MAX;
    const sendWas = el.send.hidden;
    const stopWas = el.stop.hidden;
    el.send.hidden = streaming && !el.input.value.trim();
    el.stop.hidden = !streaming;
    if ((el.send.hidden !== sendWas || el.stop.hidden !== stopWas) && el.fitBar) el.fitBar();
    el.send.disabled = full;
    const label = !busy ? 'Send' : (full ? 'Queue full' : 'Add to queue');
    el.send.setAttribute('aria-label', label);
    setTip(el.send, label);
    updateSuggestion();
  }

  function currentCtx() {
    const totals = st.model ? st.model.totals() : { live: null };
    const liveUsage = totals.live && totals.live.usage ? totals.live.usage : null;
    const ctx = liveUsage && Number.isFinite(liveUsage.ctx) ? liveUsage.ctx : totals.ctx;
    const win = liveUsage && Number.isInteger(liveUsage.ctxWindow) ? liveUsage.ctxWindow : totals.ctxWindow;
    return { ctx: Number.isFinite(ctx) ? ctx : null, win: Number.isInteger(win) ? win : null, turns: totals.turns || 0 };
  }

  const meterOpensPopover = () => !(st.host === 'page' && !isNewChat());
  function syncMeterPopup() {
    for (const b of [el.ctxBtn, el.headMeter]) {
      if (!b) continue;
      if (meterOpensPopover()) b.setAttribute('aria-haspopup', 'menu'); else b.removeAttribute('aria-haspopup');
    }
  }
  function openContext(trigger) {
    if (!meterOpensPopover() && chatDep('openOverview', { threadId: threadIdNow(), section: 'context' }) === true) {
      if (st.popover && st.popover.build === buildCtxPopover) closePopover({ focusTrigger: false });
      return;
    }
    openCtxPopover(trigger);
  }

  function updateMeters() {
    if (!el.ctxBtn) return;
    const totals = st.model ? st.model.totals() : { live: null };
    const { ctx, win } = currentCtx();
    const pct = ctxPercent(ctx, win);
    const fill = pct != null ? +Math.min(100, (ctx / win) * 100).toFixed(2) : 0;
    const level = ctxLevel(ctx, win);
    paintCtxRing(el.ctxRing, { pct: fill, level });
    syncMeterPopup();
    const figure = fmtCtx(ctx, win);
    if (figure) el.ctxBtn.title = `${figure}${pct != null ? ` · ${pct}%` : ''}`;
    else el.ctxBtn.removeAttribute('title');
    el.ctxBtn.classList.toggle('is-ctx-warn', level === 'warn');
    el.ctxBtn.classList.toggle('is-ctx-high', level === 'high');
    el.ctxBtn.setAttribute('aria-label', pct != null ? `Context window, ${pct}% full` : 'Context window');
    const lv = totals.live;
    const liveCost = lv ? (Number.isFinite(lv.costUsd) ? lv.costUsd : (Number.isFinite(lv.estimatedCostUsd) ? lv.estimatedCostUsd : null)) : null;
    if (liveCost != null) el.meterCost.textContent = `≈${fmtUsd((Number.isFinite(totals.costUsd) ? totals.costUsd : 0) + liveCost)}`;
    else el.meterCost.textContent = totals.costUsd == null ? '' : (fmtUsd(totals.costUsd) || '');
    if (el.headMeter) {
      el.headMeter.textContent = [pct != null ? `${pct}%` : '', el.meterCost.textContent, fmtAgents(totals.agents) || '']
        .filter(Boolean).join(' · ');
      el.headMeter.setAttribute('aria-label', pct != null ? `Context window, ${pct}% full` : 'Context window');
      if (figure) el.headMeter.title = el.ctxBtn.title; else el.headMeter.removeAttribute('title');
    }
  }

  function stopTurn() {
    if (!st.threadId) return;
    Promise.resolve()
      .then(() => fetch(`/api/ask/threads/${st.threadId}/stop`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }))
      .catch(() => {});
  }

  const VOICE_LABELS = { loading: 'Starting mic…', listening: 'Listening…', transcribing: 'Transcribing…', thinking: 'Thinking…', speaking: 'Speaking…', error: 'Voice error' };

  function buildVoiceControls() {
    const wrap = make('span', 'ask-voice');
    el.mic = make('button', 'btn btn-icon ask-voice-mic');
    el.mic.type = 'button';
    el.mic.setAttribute('data-ask-mic', '');
    el.mic.setAttribute('aria-pressed', 'false');
    el.mic.setAttribute('aria-label', 'Voice input');
    el.mic.addEventListener('pointerdown', (ev) => {
      if (ev.button !== undefined && ev.button !== 0) return;
      st.voiceSwallowClick = false;
      clearTimeout(st.voiceLongPress);
      st.voiceLongPress = setTimeout(() => {
        st.voiceLongPress = null;
        st.voiceSwallowClick = true;
        toggleHandsFree();
      }, voiceLongPressMs);
    });
    const cancelPress = () => { if (st.voiceLongPress) { clearTimeout(st.voiceLongPress); st.voiceLongPress = null; } };
    el.mic.addEventListener('pointerup', cancelPress);
    el.mic.addEventListener('pointerleave', cancelPress);
    el.mic.addEventListener('click', () => {
      if (st.voiceSwallowClick) { st.voiceSwallowClick = false; return; }
      const v = voice();
      if (v.active()) { stopVoice(); return; }
      startVoice(lastVoiceMode());
    });
    paintMicMode(lastVoiceMode(), false);
    wrap.appendChild(el.mic);

    const caret = make('button', 'btn btn-quiet btn-icon ask-voice-caret');
    caret.type = 'button';
    caret.setAttribute('data-ask-voice-caret', '');
    caret.setAttribute('aria-label', 'Voice options');
    setTip(caret, 'Voice options');
    caret.appendChild(lineIcon(ICONS.chevronDown, 11, 2));
    caret.addEventListener('click', () => openVoicePopover(caret));
    wrap.appendChild(caret);
    return wrap;
  }

  function openVoicePopover(trigger) {
    openPopover({ panelClass: 'ask-pop-voice', trigger, build: (p) => {
      p.appendChild(make('div', 'ask-pop-caption', 'Voice'));
      const v = st.voice;
      const current = v && v.active() ? v.mode() : lastVoiceMode();
      const item = (label, mode, onPick) => {
        const it = menuItem('ask-voice-item', () => { closePopover({ focusTrigger: false }); onPick(); });
        it.dataset.mode = mode;
        if (VOICE_MODE_ICONS[mode]) it.appendChild(lineIcon(VOICE_MODE_ICONS[mode], 16, 1.9));
        it.appendChild(make('span', 'ask-model-name', label));
        if (mode === current) it.appendChild(checkMark(doc));
        return it;
      };
      p.appendChild(item('Dictate once', 'dictate', () => startVoice('dictate')));
      p.appendChild(item('Talk, read the replies', 'talk', () => startVoice('talk')));
      p.appendChild(item('Hands-free conversation', 'handsfree', () => startVoice('handsfree')));
      if (st.voice && st.voice.active()) p.appendChild(item('Turn voice off', 'off', () => stopVoice()));
    } });
  }

  function voice() {
    if (!st.voice) {
      st.voice = createVoice({
        onState: paintVoice,
        onTranscript: voiceTranscript,
        onBargeIn: () => {
          if (turnBusy()) { st.stopBy = 'voice'; stopTurn(); } else if (st.sending) { st.stopBy = 'voice'; st.stopAfterSend = true; }
        },
        onNotice: (msg) => setComposerMsg(msg),
      });
    }
    return st.voice;
  }

  const VOICE_USED_KEY = 'worca-cc.ask.voiceUsed';
  function voiceUsedBefore() { try { return storage.getItem(VOICE_USED_KEY) === '1'; } catch { return false; } }

  const VOICE_MODE_KEY = 'worca-cc.ask.voiceMode';
  const VOICE_MODE_NAMES = { dictate: 'Dictate once', talk: 'Talk, read the replies', handsfree: 'Hands-free conversation' };
  function lastVoiceMode() {
    try { const m = storage.getItem(VOICE_MODE_KEY); if (m && VOICE_MODE_NAMES[m]) return m; } catch {}
    return 'dictate';
  }
  function paintMicMode(shown, on) {
    if (!el.mic) return;
    el.mic.replaceChildren(lineIcon(VOICE_MODE_ICONS[shown] || ICONS.mic, 16, 1.9));
    const next = lastVoiceMode();
    setTip(el.mic, on ? 'Stop listening' : `${VOICE_MODE_NAMES[next]}${next === 'handsfree' ? '' : ' · hold for hands-free'}`);
  }
  function startVoice(mode) {
    if (st.destroyed) return;
    try { storage.setItem(VOICE_MODE_KEY, mode); } catch {}
    paintMicMode(mode, !!st.voiceNote);
    voice().start(mode);
  }
  function toggleHandsFree() { const v = voice(); if (v.active() && v.mode() === 'handsfree') stopVoice(); else startVoice('handsfree'); }
  function stopVoice() { if (st.voice && st.voice.active()) st.voice.stop(); }
  function handsFreeSpeaking() {
    return !!(st.voice && st.voice.active() && st.voice.mode() === 'handsfree' && st.voice.speaks && st.voice.speaks());
  }

  function paintVoice(state, { mode, detail } = {}) {
    if (!el.mic) return;
    const on = state !== 'off' && state !== 'error';
    st.voiceNote = !on ? '' : state === 'loading' ? detail || VOICE_LABELS.loading : VOICE_LABELS[state] || '';
    paintMicMode(on && mode ? mode : lastVoiceMode(), on);
    el.mic.setAttribute('aria-pressed', on ? 'true' : 'false');
    el.mic.classList.toggle('is-on', on);
    el.mic.classList.toggle('is-handsfree', on && (mode === 'handsfree' || mode === 'talk'));
    el.mic.classList.toggle('is-error', state === 'error');
    updateSuggestion();
    if (state === 'error') setComposerMsg(detail || 'voice stopped');
    const prev = st.voiceSaid;
    st.voiceSaid = state;
    const said = st.voiceNote || VOICE_LABELS[state];
    if (state !== prev && state !== 'off' && said) announce(said);
    if (state === 'listening' && !voiceUsedBefore()) { try { storage.setItem(VOICE_USED_KEY, '1'); } catch {} }
  }

  function newestUserMessageId() {
    const rows = st.model ? st.model.messages() : [];
    for (let i = rows.length - 1; i >= 0; i -= 1) if (rows[i] && rows[i].role === 'user') return rows[i].id;
    return null;
  }

  function voiceTranscript(text, { autoSend, supersede } = {}, { sendId } = {}) {
    const cur = el.input.value;
    const wasEmpty = !cur.trim();
    el.input.value = cur && !/\s$/.test(cur) ? `${cur} ${text}` : `${cur}${text}`;
    st.hist = { idx: -1, draft: '' };
    sizeInputAndSaveDraft();
    if (!autoSend) { focusComposer(); return; }
    const sent = st.voiceSent;
    st.voiceDraft = true;
    st.voiceSendId = typeof sendId === 'string' ? sendId : null;
    st.voiceSupersedes = supersede && wasEmpty && sent && sent.threadId === st.threadId && newestUserMessageId() === sent.userMessageId
      ? sent.userMessageId : null;
    voiceSend();
  }

  function voiceSend() {
    Promise.resolve()
      .then(() => (st.sending && el.input.value.trim()
        ? enqueueDraft({ text: el.input.value.trim(), quote: st.quote, files: st.pendingFiles, ...takeVoiceFields() })
        : sendMessage()))
      .catch(() => false)
      .then((ok) => {
        if (!ok && st.voice && st.voice.active()) st.voice.fail(el.composerMsg.hidden ? 'the message was not sent' : el.composerMsg.textContent);
      });
  }

  function takeVoiceFields() {
    const out = st.voiceDraft
      ? { voice: true, ...(st.voiceSupersedes ? { supersedes: st.voiceSupersedes } : {}), ...(st.voiceSendId ? { voiceSendId: st.voiceSendId } : {}) }
      : {};
    st.voiceDraft = false;
    st.voiceSupersedes = null;
    st.voiceSendId = null;
    return out;
  }

  async function sendMessage(queued = null) {
    if (st.sending || st.destroyed) return false;
    const draft = queued || { text: el.input.value.trim(), quote: st.quote, files: st.pendingFiles, requirements: [], ...takeVoiceFields() };
    let text = draft.text;
    if (!text) return false;
    const quoted = draft.quote;
    if (quoted) text = formatQuotedMessage(quoted, text);
    if (typeof st.wantThread === 'string' && st.wantThread !== st.threadId) return false;
    const owner = st.draftFor;
    if (!queued && st.addons.length) {
      st.sending = true;
      let taken = false;
      try { taken = await addonsTakeSend(text); } finally { st.sending = false; }
      if (st.destroyed) return false;
      if (taken === 'keep') { updateSendStop(); return true; }
      if (st.draftFor !== owner) {
        if (taken) settleSentElsewhere(owner, draft.text);
        updateSendStop();
        return !!taken;
      }
      if (taken) {
        if (st.quote === quoted) setQuote(null);
        el.input.value = '';
        sizeInputAndSaveDraft();
        updateSendStop();
        return true;
      }
    }
    if (!queued && attachStore.get().items.length && requirementsOn()) {
      st.sending = true;
      let blocked = null;
      try { await recheckAttached(); blocked = attachedBlock(); } finally { st.sending = false; }
      if (st.destroyed || st.draftFor !== owner) return false;
      if (blocked) { setComposerMsg(blocked); updateSendStop(); return false; }
    }
    if (!queued) { draft.requirements = attachedSeqs(); draft.features = requirementsOn() ? attachStore.get().items : []; }
    if (turnBusy()) return queued ? 'busy' : enqueueDraft(draft);
    if (typeof st.wantThread === 'string' && st.wantThread !== st.threadId) return false;
    if (st.ext && typeof st.ext.send === 'function') return sendThroughExt(draft, text, queued);
    const extNow = st.ext;
    if (st.addons.length) text = addonsTransform(text);
    st.sending = true;
    setComposerMsg(null);
    updateSendStop();
    try {
      let id = st.threadId;
      if (!id) {
        let r = null;
        try {
          r = await fetch('/api/ask/threads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
        } catch { r = null; }
        if (!r) { setComposerMsg(`The chat may not have been created. ${UNREACHABLE_DETAIL}`); return false; }
        if (r.status !== 201 && !r.ok) { setComposerMsg('could not create the thread'); return false; }
        const body = await r.json();
        if (st.destroyed || st.threadId || typeof st.wantThread === 'string') {
          const orphan = body && body.thread && body.thread.id;
          if (orphan && !st.destroyed) {
            Promise.resolve().then(() => fetch(`/api/ask/threads/${orphan}`, { method: 'DELETE' })).catch(() => {});
          }
          return false;
        }
        id = body.thread.id;
        st.loadGen += 1;
        st.threadId = id;
        drafts.move(NEW_CHAT, id);
        st.draftFor = id;
        onToolScope({ created: id });
        st.model = createThreadModel({ threadId: id });
        st.model.load({ thread: body.thread, messages: [], attachments: [], runLinks: [], inFlight: null });
        setContexts(body.thread && body.thread.contexts);
        renderTranscript();
        storeThread(id);
        st.wantThread = id;
        route(id, { replace: true });
      }
      const sentOff = st.mcp.off;
      const sendId = queued ? null : `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
      const payload = {
        text,
        ...(sendId ? { sendId } : {}),
        model: st.picker.model,
        effort: st.picker.effort,
        context: { ...scopedContext(draft.page || pageContext()), timeZone: browserTimeZone() },
        mcpOff: sentOff,
        ...(handsFreeSpeaking() ? { handsFree: true } : {}),
        ...(draft.supersedes ? { supersedes: draft.supersedes } : {}),
        ...(draft.files.length ? { attachments: draft.files.map((f) => ({ name: f.name, dataBase64: f.dataBase64 })) } : {}),
        ...(extNow && typeof extNow.payload === 'function' ? (extNow.payload() || {}) : {}),
        ...(requirementsOn() && draft.requirements && draft.requirements.length ? { requirements: draft.requirements } : {}),
      };
      const model = st.model;
      if (sendId) st.echo = { sendId, quoted, requirements: payload.requirements, cleared: false, owner: id, text: draft.text };
      const settleLate = () => {
        if (queued || (st.echo && st.echo.cleared)) return;
        if (st.draftFor === id && drafts.get(id).text.trim() === draft.text) clearSentDraft(quoted, payload.requirements);
        else settleSentElsewhere(id, draft.text);
      };
      let res = null;
      let refusedBody = null;
      try {
        res = await fetch(`/api/ask/threads/${id}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
        if (res && res.status === 409 && payload.supersedes) {
          try { refusedBody = await res.json(); } catch { refusedBody = null; }
          if (refusedBody && refusedBody.code === 'supersede-refused') {
            delete payload.supersedes;
            refusedBody = null;
            res = await fetch(`/api/ask/threads/${id}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
          }
        }
      } catch {
        setComposerMsg("The message may not have been sent. Worca's server could not be reached. Once the connection is back, check the chat before you send it again.");
        return false;
      }
      const accepted = !!res && res.status === 202;
      if (st.destroyed || st.model !== model || st.threadId !== id) {
        if (accepted) settleLate();
        return !!queued && accepted;
      }
      if (!accepted) {
        let msg = `request failed (${res ? res.status : 'network'})`;
        let body = refusedBody;
        if (body && body.error) msg = body.error;
        else try { body = await res.json(); if (body && body.error) msg = body.error; } catch {}
        if (res && res.status === 409 && body && body.error === 'turn in flight') return queued ? 'busy' : enqueueDraft(draft);
        setComposerMsg(msg);
        if (payload.requirements) void recheckAttached();
        return false;
      }
      st.scopeHeld = null;
      if (extNow && st.ext === extNow && typeof extNow.sent === 'function') { try { extNow.sent(); } catch {} }
      if (st.mcp.off !== sentOff) patchMcpOff(id, st.mcp.off);
      const { userMessageId, assistantMessageId, attachments: stored, contexts, superseded, scope: switched } = await res.json();
      if (st.destroyed || st.model !== model || st.threadId !== id) { settleLate(); return !!queued; }
      if (Array.isArray(contexts)) setContexts(contexts);
      if (switched && typeof switched === 'object' && switched.pinned === true && typeof switched.projectKey === 'string') {
        applyServerScope(switched, switched.label);
      }
      st.model.noteLocalUserMessage({ id: userMessageId, text, attachments: echoAttachments(stored, draft.files) });
      if (draft.voiceSendId && st.voice && st.voice.active() && st.voice.noteSent) st.voice.noteSent({ sendId: draft.voiceSendId, userMessageId, assistantMessageId });
      if (Array.isArray(superseded) && superseded.length) { st.model.markSuperseded(superseded, userMessageId); renderTranscript(); }
      st.voiceSent = draft.voice && !quoted && !(draft.files && draft.files.length) ? { threadId: id, userMessageId } : null;
      if (st.stopAfterSend) stopTurn();
      st.askedIn.add(id);
      if (!queued && !(st.echo && st.echo.cleared)) {
        if (st.draftFor === id) clearSentDraft(quoted, payload.requirements);
        else settleSentElsewhere(id, draft.text);
      }
      subscribe(id);
      st.pinned = true;
      scheduleFlush();
      return true;
    } finally {
      st.sending = false;
      st.stopAfterSend = false;
      st.echo = null;
      updateSendStop();
    }
  }

  function clearSentDraft(quoted, requirements) {
    el.input.value = '';
    st.hist = { idx: -1, draft: '' };
    sizeInputAndSaveDraft();
    st.pendingFiles = [];
    if (st.quote === quoted) st.quote = null;
    renderChips();
    dropAttached(requirements);
    if (el.hash) el.hash.close();
  }
  function settleSentElsewhere(id, sentText) {
    if (drafts.get(id).text.trim() === sentText) drafts.drop(id);
  }

  function scopeProjectKey() {
    return st.scope && st.scope.pinned && !st.scope.workspaceId && typeof st.scope.projectKey === 'string' && st.scope.projectKey ? st.scope.projectKey : null;
  }
  async function sendThroughExt(draft, text, queued) {
    const ext = st.ext;
    const owner = st.draftFor;
    st.sending = true;
    setComposerMsg(null);
    updateSendStop();
    let r = null;
    try {
      r = await ext.send({ text, files: draft.files.slice(), pick: { model: st.picker.model, effort: st.picker.effort }, projectKey: scopeProjectKey() });
    } catch (err) {
      r = { ok: false, error: (err && err.message) || 'Not sent.' };
    } finally {
      st.sending = false;
    }
    const sent = !!(r && r.ok);
    if (st.destroyed) return sent;
    if (st.ext !== ext) {
      if (sent && !queued) { settleExtSent(owner, draft, true); updateSendStop(); }
      return sent;
    }
    if (!sent) {
      if (r && r.error && !r.quiet) setComposerMsg(r.error);
      updateSendStop();
      return false;
    }
    if (!queued) settleExtSent(owner, draft, false);
    updateSendStop();
    return true;
  }
  function settleExtSent(owner, draft, relent) {
    if (st.draftFor !== owner || (relent && drafts.get(owner).text.trim() !== draft.text)) { settleSentElsewhere(owner, draft.text); return; }
    el.input.value = '';
    st.hist = { idx: -1, draft: '' };
    sizeInputAndSaveDraft();
    st.pendingFiles = [];
    if (st.quote === draft.quote) st.quote = null;
    renderChips();
  }
  function setComposerExt(ext) {
    for (const { btn, title } of st.lentTips.splice(0)) {
      btn.title = title;
      delete btn.dataset.tip;
    }
    if (st.ext) {
      const was = st.ext;
      st.ext = null;
      if (st.popover && (el.extSlot.contains(st.popover.trigger) || el.extEndSlot.contains(st.popover.trigger))) closePopover({ focusTrigger: false });
      el.extSlot.replaceChildren();
      el.extSlot.hidden = true;
      el.extEndSlot.replaceChildren();
      el.extEndSlot.hidden = true;
      if (was.lead && was.lead.parentNode === el.lead) was.lead.remove();
      if (was.placeholder) { st.basePlaceholder = INPUT_PLACEHOLDER; updateSuggestion(); }
      delete el.composerRow.dataset.extSets;
      el.scopeBtn.disabled = false;
    }
    if (!ext || (typeof ext.send !== 'function' && typeof ext.payload !== 'function') || st.destroyed) {
      syncView();
      if (el.fitBar) el.fitBar();
      return null;
    }
    st.ext = ext;
    const pills = (Array.isArray(ext.pills) ? ext.pills : []).map((p) => {
      const b = make('button', 'btn btn-sm btn-quiet ask-scope-btn ask-ext-pill');
      b.type = 'button';
      b.dataset.askExtPill = p.key;
      b.setAttribute('aria-haspopup', 'menu');
      b.setAttribute('aria-expanded', 'false');
      b.append(make('span', 'ask-scope-label'), lineIcon(ICONS.chevronDown, 11, 2));
      b.addEventListener('click', () => openExtPill(p, b));
      return b;
    });
    const nodes = Array.isArray(ext.nodes) ? ext.nodes : [];
    const endNodes = Array.isArray(ext.endNodes) ? ext.endNodes : [];
    el.extSlot.replaceChildren(...pills, ...nodes);
    el.extSlot.hidden = !el.extSlot.childElementCount;
    el.extEndSlot.replaceChildren(...endNodes);
    el.extEndSlot.hidden = !el.extEndSlot.childElementCount;
    for (const node of [...nodes, ...endNodes]) {
      for (const btn of [node, ...node.children]) {
        const title = btn.tagName === 'BUTTON' ? btn.getAttribute('title') : null;
        if (!title) continue;
        st.lentTips.push({ btn, title });
        setTip(btn, title);
      }
    }
    if (ext.lead) el.lead.appendChild(ext.lead);
    if (ext.placeholder) { st.basePlaceholder = ext.placeholder; updateSuggestion(); }
    if (ext.sets === false) el.composerRow.dataset.extSets = 'off';
    if (ext.scope === 'fixed') el.scopeBtn.disabled = true;
    paintExt();
    syncView();
    if (el.fitBar) el.fitBar();
    return {
      refresh: () => { if (st.ext === ext) paintExt(); },
      restore: (text) => {
        if (st.ext !== ext || el.input.value.trim() || typeof text !== 'string') return;
        el.input.value = text;
        sizeInputAndSaveDraft();
        updateSendStop();
      },
    };
  }
  function paintExt() {
    const ext = st.ext;
    if (!ext) return;
    for (const p of Array.isArray(ext.pills) ? ext.pills : []) {
      const b = el.extSlot.querySelector(`[data-ask-ext-pill="${p.key}"]`);
      if (!b) continue;
      const label = String(p.label());
      b.querySelector('.ask-scope-label').textContent = label;
      const title = typeof p.title === 'function' ? p.title() : `${p.caption}: ${label}`;
      b.title = title;
      b.setAttribute('aria-label', title);
    }
    if (ext.scope === 'fixed') setTip(el.scopeBtn, `${el.scopeBtn.dataset.tip.replace(/ · .*$/, '')} · set when the design started`);
    updateSendStop();
  }
  function openExtPill(p, trigger) {
    const panel = openPopover({
      panelClass: 'ask-pop-scope ask-pop-ext',
      trigger,
      onClose: () => trigger.setAttribute('aria-expanded', 'false'),
      build: (pop) => {
        const c = make('div', 'ask-pop-caption', p.caption);
        c.setAttribute('role', 'presentation');
        pop.appendChild(c);
        for (const it of p.items()) {
          const row = menuItem('ask-scope-item', () => {
            closePopover();
            try { it.pick(); } catch {}
            paintExt();
          });
          row.setAttribute('role', 'menuitemradio');
          row.setAttribute('aria-checked', it.checked ? 'true' : 'false');
          row.appendChild(make('span', 'ask-model-name', it.text));
          const slot = make('span', 'ask-scope-check');
          slot.setAttribute('aria-hidden', 'true');
          if (it.checked) slot.appendChild(checkMark(doc));
          row.appendChild(slot);
          pop.appendChild(row);
        }
      },
    });
    if (!panel) return;
    panel.setAttribute('aria-label', p.caption);
    trigger.setAttribute('aria-expanded', 'true');
  }

  const requirementsOn = () => flagOn('requirements', doc);
  const ATTACH_BLOCKS = Object.freeze({ archived: 'archived', missing: 'deleted', not_ready: 'not Ready', wrong_scope: 'not in this target' });

  function attachScope() {
    if (!st.scope.pinned) return null;
    if (st.scope.projectKey) return { scopeType: 'project', scopeKey: st.scope.projectKey };
    if (st.scope.workspaceId) return { scopeType: 'workspace', scopeKey: st.scope.workspaceId };
    return null;
  }
  const recheckAttached = () => revalidate(attachStore, resolveFetch, attachScope(), requirementsOn).catch(() => ({ ok: false, changed: false }));
  const attachedSeqs = () => (requirementsOn() ? attachStore.get().items.map((i) => ({ seq: i.seq })) : []);
  const dropAttached = (reqs) => { for (const r of reqs || []) attachStore.remove(r.seq); };

  function attachedBlock() {
    if (!requirementsOn()) return null;
    const bad = attachStore.get().items.find((i) => Object.hasOwn(ATTACH_BLOCKS, i.status));
    return bad ? `Remove ${bad.id ?? `FEAT-${bad.seq}`} "${bad.title ?? ''}" (${ATTACH_BLOCKS[bad.status]}) to continue.` : null;
  }

  function paintAttached() {
    if (!el.attachCards) return;
    const items = attachStore.get().items;
    renderAttachedCards(el.attachCards, items, { onRemove: (seq) => attachStore.remove(seq), flagOn: requirementsOn });
    el.attachCards.hidden = !items.length;
  }

  function carryAttachedScope() {
    const { items, scope } = attachStore.get();
    if (!requirementsOn() || !items.length || !scope.pinned) return false;
    st.scopeFollowsPage = false;
    setScope({ pinned: true, projectKey: scope.projectKey, workspaceId: scope.workspaceId, label: scope.label || null }, { persist: false, focus: false });
    if (!scope.label) resolveScopeLabel();
    return true;
  }

  function pinAttachedScope() {
    if (!st.scope.pinned) return;
    st.scopeFollowsPage = false;
    attachStore.setScope({ pinned: true, projectKey: st.scope.projectKey, workspaceId: st.scope.workspaceId, label: st.scope.label || '' });
    setScope({ ...st.scope, pinned: true }, { focus: false });
  }

  function paintPull(button, n) {
    let count = button.querySelector(':scope > .ask-bar-n');
    if (!count) {
      count = make('span', 'ask-bar-n');
      button.replaceChildren(lineIcon(ICONS.requirements, 16, 1.9), count);
    }
    count.textContent = n ? String(n) : '';
    count.hidden = !n;
    button.classList.toggle('is-bare', n === 0);
    const name = n ? `${pullLabel(n)} from Requirements` : 'Pull from Requirements';
    button.setAttribute('aria-label', name);
    setTip(button, name);
    if (el.fitBar) el.fitBar();
  }

  function mountAttach(row) {
    el.attachBtn = make('button', 'btn btn-sm btn-quiet ask-pull-btn');
    el.attachBtn.type = 'button';
    el.attachBtn.setAttribute('data-ask-pull-btn', '');
    el.attachBtn.setAttribute('aria-haspopup', 'dialog');
    row.appendChild(el.attachBtn);
    let count = attachStore.get().items.length;
    st.attachOffs.push(
      attachStore.subscribe(() => {
        paintAttached();
        const n = attachStore.get().items.length;
        const grew = n > count;
        count = n;
        if (grew && !st.draftSwapping) pinAttachedScope();
        updateSendStop();
      }),
      attachStore.subscribe(() => saveDraft()),
      onFlagChange('requirements', () => { paintAttached(); if (!requirementsOn() && el.hash) el.hash.close(); }),
      mountChatAttach({
        button: el.attachBtn, store: attachStore, getScope: () => st.scope, doc, flagOn: requirementsOn, fetchJson: attachFetch,
        setScope: (next) => guardedScope(() => { applyPickedScope(next); if (!next.label) resolveScopeLabel(); }, next),
        paint: paintPull,
      }),
      onFlagChange('requirements', () => { if (el.fitBar) el.fitBar(); }),
    );
    paintAttached();
  }

  function mountHashSearch() {
    const searchFn = ({ scopeType, scopeKey, q = '', exclude = [] }) => {
      const params = new URLSearchParams({ scopeType, scopeKey, q });
      if (exclude.length) params.set('exclude', exclude.join(','));
      return attachFetch(`/api/requirements/search?${params}`);
    };
    const position = (ta) => {
      const r = ta.getBoundingClientRect();
      return { top: chipPickerTop({ top: r.top, bottom: r.bottom, panelH: 210, sheetH: win.innerHeight || 0 }), left: Math.max(0, r.left) };
    };
    el.hash = attachHashSearch({
      textarea: el.input, getScope: () => (requirementsOn() ? attachScope() : null), store: attachStore, searchFn,
      onProjectCycle: () => { void cycleAttachProject(); }, position, doc,
    });
    el.input.addEventListener('blur', () => { if (el.hash) el.hash.close(); });
  }

  function askTwoChoice({ title, text, action }) {
    return new Promise((resolve) => {
      const modal = createDocumentModal({ document: doc });
      let answer = false;
      const cancel = make('button', 'btn', 'Cancel');
      cancel.type = 'button';
      const go = make('button', 'btn btn-primary', action);
      go.type = 'button';
      cancel.addEventListener('click', () => modal.close(true));
      go.addEventListener('click', () => { answer = true; modal.close(true); });
      const card = make('div', 'req-dlg');
      card.setAttribute('role', 'dialog');
      card.setAttribute('aria-label', title);
      card.append(
        make('h3', null, title),
        make('p', 'hint', text),
        (() => { const b = make('div', 'req-dlg-btns'); b.append(cancel, go); return b; })(),
      );
      modal.open(card, { trigger: el.scopeBtn, first: cancel, onClose: () => resolve(answer) });
    });
  }
  async function askRemoveFeatures() {
    const remove = await askTwoChoice({
      title: 'Change the scope?', action: 'Remove features and change',
      text: 'The attached features belong to the current scope. Changing it removes them from this message.',
    });
    return remove ? 'remove' : 'cancel';
  }
  function guardedScope(apply, next = null) {
    return guardScopeChange({ store: scopeGuardStore, apply, revert: () => {}, ask: askRemoveFeatures, skip: () => scopeKeepsFeatures(next) });
  }
  const scopeGuardStore = {
    get: () => {
      const queued = ((queueOf(st.threadId) || { items: [] }).items).flatMap((it) => it.features || []);
      return { items: [...attachStore.get().items, ...queued] };
    },
    clear: () => {
      attachStore.clear();
      for (const it of (queueOf(st.threadId) || { items: [] }).items) { it.requirements = []; it.features = []; }
      renderQueue();
    },
  };
  function scopeKeepsFeatures(next) {
    if (!next || !next.pinned) return false;
    if (!st.scope.pinned) return true;
    const own = attachStore.get().scope;
    return !!own.pinned && (next.projectKey || null) === (own.projectKey || null) && (next.workspaceId || null) === (own.workspaceId || null);
  }
  async function cycleAttachProject() {
    const opts = await loadCardOptions();
    const projects = (opts.projects || []).filter((p) => p && p.key);
    if (!projects.length) return;
    const at = projects.findIndex((p) => st.scope.pinned && p.key === st.scope.projectKey);
    const next = projects[(at + 1) % projects.length];
    if (st.destroyed || (st.scope.pinned && next.key === st.scope.projectKey)) return;
    await guardedScope(() => applyPickedScope({ pinned: true, projectKey: next.key, label: next.name }), { pinned: true, projectKey: next.key });
    if (el.hash) el.hash.onInput();
  }

  function requirementsForCard(cardId) {
    if (!st.model || !requirementsOn() || cardId == null) return [];
    const rows = st.model.messages();
    const at = rows.findIndex((r) => (r.blocks || []).some((b) => b && b.kind === 'card' && b.id === cardId));
    for (let i = at - 1; i >= 0; i -= 1) {
      if (!rows[i] || rows[i].role !== 'user') continue;
      const seqs = [...new Set((rows[i].blocks || []).filter((b) => b && b.kind === 'feature' && Number.isInteger(b.seq)).map((b) => b.seq))];
      return seqs.map((seq) => ({ seq }));
    }
    return [];
  }

  async function renderFeatureMarkdown(text, mount) {
    await renderer.ensure();
    const out = renderer.render(text);
    if (out.kind !== 'md') return text;
    mount.classList.add('ask-md');
    return out.frag;
  }

  function onComposerKeydown(e) {
    if (e.isComposing) return;
    if (el.hash && el.hash.handleKey(e)) return;
    const plain = !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey;
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); return; }
    if (e.key === 'Tab' && plain && st.suggestion && !el.input.value) { e.preventDefault(); acceptSuggestion(); return; }
    if (e.key === 'ArrowUp' && plain && historyUp()) { e.preventDefault(); return; }
    if (e.key === 'ArrowDown' && plain && historyDown()) { e.preventDefault(); return; }
    if (e.key === 'Escape' && st.hist.idx >= 0) { e.preventDefault(); e.stopPropagation(); historyCancel(); }
  }

  function onComposerInput() {
    sizeInputAndSaveDraft();
    if (el.hash) { if (requirementsOn()) el.hash.onInput(); else el.hash.close(); }
    if (st.hist.idx >= 0) st.hist = { idx: -1, draft: '' };
    if (el.input.value) st.suggestDismissed = newestAssistantId();
    updateSendStop();
    saveDraft();
  }

  function newestAssistantId() {
    const rows = st.model ? st.model.messages() : [];
    for (let i = rows.length - 1; i >= 0; i -= 1) if (rows[i] && rows[i].role === 'assistant') return rows[i].id;
    return null;
  }

  function historyEntries() {
    const out = [];
    for (const r of st.model ? st.model.messages() : []) {
      if (!r || r.role !== 'user' || typeof r.text !== 'string' || !r.text.trim()) continue;
      if (Array.isArray(r.blocks) && r.blocks.some((b) => b && b.synthetic)) continue;
      if (out[out.length - 1] !== r.text) out.push(r.text);
    }
    return out;
  }
  function caretOnFirstLine() {
    const { selectionStart: a, selectionEnd: b, value } = el.input;
    return a === b && !value.slice(0, a).includes('\n');
  }
  function canStartHistory() {
    const { selectionStart: a, selectionEnd: b, value } = el.input;
    return !value || (a === 0 && b === 0);
  }
  function caretOnLastLine() {
    const { selectionStart: a, selectionEnd: b, value } = el.input;
    return a === b && !value.slice(b).includes('\n');
  }
  function showHistory(text) {
    el.input.value = text;
    sizeInputAndSaveDraft();
    try { el.input.selectionStart = el.input.selectionEnd = text.length; } catch {}
    updateSendStop();
  }
  function historyUp() {
    if (switching()) return false;
    if (st.hist.idx < 0 ? !canStartHistory() : !caretOnFirstLine()) return false;
    const list = historyEntries();
    if (!list.length) return false;
    if (st.hist.idx < 0) st.hist = { idx: list.length, draft: el.input.value };
    const next = Math.min(st.hist.idx, list.length) - 1;
    if (next < 0) return true;
    st.hist.idx = next;
    showHistory(list[next]);
    return true;
  }
  function historyDown() {
    if (st.hist.idx < 0 || !caretOnLastLine()) return false;
    const list = historyEntries();
    const next = st.hist.idx + 1;
    if (next >= list.length) { const { draft } = st.hist; st.hist = { idx: -1, draft: '' }; showHistory(draft); }
    else { st.hist.idx = next; showHistory(list[next]); }
    return true;
  }
  function historyCancel() {
    const { draft } = st.hist;
    st.hist = { idx: -1, draft: '' };
    showHistory(draft);
  }

  function updateSuggestion() {
    if (!el.input || !el.suggestHint) return;
    const s = st.model && st.model.suggestion ? st.model.suggestion() : null;
    const q = queueOf(st.threadId);
    const show = !!s && !st.suggestionsOff && !st.voiceNote && !el.input.value && st.basePlaceholder === INPUT_PLACEHOLDER
      && st.suggestDismissed !== s.messageId && !turnBusy() && !st.sending
      && !(q && q.items.length) && st.hist.idx < 0 && !switching();
    st.suggestion = show ? s : null;
    paintSuggestion(el.input, el.suggestHint, { text: show ? s.text : '', placeholder: st.voiceNote || (show ? s.text : st.basePlaceholder) });
  }
  function acceptSuggestion() {
    const s = st.suggestion;
    if (!s) return;
    st.suggestDismissed = s.messageId;
    showHistory(s.text);
    announce('Suggestion added');
  }

  function buildComposer() {
    const wrap = make('div', 'ask-composer');
    const box = make('div', 'ask-composer-box');
    el.composerBox = box;
    el.queue = make('div', 'ask-queue');
    el.queue.setAttribute('data-ask-queue', '');
    el.queue.hidden = true;
    const qbar = make('div', 'ask-queue-bar');
    el.queueNote = make('span', 'ask-queue-note');
    el.queueResume = make('button', 'ask-queue-resume', 'Resume queue');
    el.queueResume.type = 'button';
    el.queueResume.setAttribute('data-ask-queue-resume', '');
    el.queueResume.hidden = true;
    el.queueResume.addEventListener('click', resumeQueue);
    qbar.append(el.queueNote, el.queueResume);
    el.queueList = make('ol', 'ask-queue-list');
    el.queueList.setAttribute('aria-label', 'Queued messages');
    el.queue.append(qbar, el.queueList);
    el.agentsLine = make('div', 'chat-agents-host');
    el.agentsLine.setAttribute('data-chat-agents', '');
    wrap.appendChild(el.agentsLine);
    el.liveStrip = make('div', 'chat-live-strip');
    el.liveStrip.hidden = true;
    el.liveStrip.setAttribute('data-chat-live-strip', '');
    el.liveStrip.setAttribute('role', 'group');
    el.liveStrip.setAttribute('aria-label', 'Runs of this chat');
    wrap.appendChild(el.liveStrip);
    el.widgetsChip = make('div', 'chat-widgets-chip');
    el.widgetsChip.hidden = true;
    el.widgetsChip.setAttribute('data-chat-widgets-chip', '');
    el.widgetsChip.setAttribute('role', 'group');
    el.widgetsChip.setAttribute('aria-label', 'Widgets');
    wrap.appendChild(el.widgetsChip);
    wrap.appendChild(el.queue);
    wrap.appendChild(box);

    el.lead = make('div', 'chat-composer-lead');
    el.lead.setAttribute('data-chat-composer-lead', '');
    box.appendChild(el.lead);

    el.pageChips = make('div', 'ask-page-chips');
    el.pageChips.setAttribute('data-ask-page-chips', '');
    el.pageChips.hidden = true;
    box.appendChild(el.pageChips);

    el.chips = make('div', 'ask-chips');
    el.chips.hidden = true;
    box.appendChild(el.chips);

    el.attachCards = make('div', 'ask-chips ask-attach-cards');
    el.attachCards.setAttribute('data-ask-attach-cards', '');
    el.attachCards.hidden = true;
    box.appendChild(el.attachCards);

    el.input = doc.createElement('textarea');
    el.input.className = 'ask-input';
    el.input.rows = 1;
    el.input.placeholder = INPUT_PLACEHOLDER;
    el.input.setAttribute('aria-label', 'Message Chat');
    el.input.addEventListener('keydown', onComposerKeydown);
    el.input.addEventListener('input', onComposerInput);
    el.input.addEventListener('paste', onComposerPaste);
    box.appendChild(el.input);
    mountHashSearch();

    el.suggestHint = make('span', 'sr-only');
    el.suggestHint.id = `ask-suggest-${Math.random().toString(36).slice(2, 10)}`;
    wrap.appendChild(el.suggestHint);

    el.composerMsg = make('div', 'ask-composer-msg');
    el.composerMsg.hidden = true;
    box.appendChild(el.composerMsg);

    const row = make('div', 'ask-composer-row');
    row.dataset.bar = 'compact';

    el.fileInput = doc.createElement('input');
    el.fileInput.type = 'file';
    el.fileInput.multiple = true;
    el.fileInput.hidden = true;
    el.fileInput.addEventListener('change', () => { addFiles(el.fileInput.files); el.fileInput.value = ''; });
    row.appendChild(el.fileInput);

    const scopeBtn = make('button', 'btn btn-sm btn-quiet ask-scope-btn is-bare');
    scopeBtn.type = 'button';
    scopeBtn.setAttribute('data-ask-scope-btn', '');
    setTip(scopeBtn, `Chat scope: ${NO_PROJECT_LABEL}`);
    scopeBtn.setAttribute('aria-haspopup', 'menu');
    scopeBtn.setAttribute('aria-expanded', 'false');
    scopeBtn.setAttribute('aria-label', `Chat scope: ${NO_PROJECT_LABEL}`);
    el.scopeIco = scopeIcon(doc, 'unset', 16);
    el.scopeIcoKind = 'unset';
    el.scopeLabel = make('span', 'ask-scope-label', NO_PROJECT_LABEL);
    const scopeDot = make('span', 'ask-scope-dot');
    scopeDot.setAttribute('aria-hidden', 'true');
    scopeBtn.append(el.scopeIco, el.scopeLabel, scopeDot);
    scopeBtn.addEventListener('click', () => openScopePopover(scopeBtn));
    el.scopeBtn = scopeBtn;
    row.appendChild(scopeBtn);
    const attach = iconButton(doc, 'btn btn-quiet btn-icon', 'Attach files', ICONS.plus, () => el.fileInput.click());
    attach.setAttribute('data-ask-attach-btn', '');
    setTip(attach, 'Attach files');
    row.appendChild(attach);
    mountAttach(row);
    const fitScope = () => {
      scopeBtn.classList.remove('is-compact');
      const l = el.scopeLabel;
      if (l.scrollWidth > l.clientWidth + 1 && l.clientWidth < 56) scopeBtn.classList.add('is-compact');
    };
    el.fitScope = fitScope;
    const fitBar = () => {
      delete row.dataset.fit;
      row.dataset.measure = '';
      fitScope();
      for (let tier = 1; tier <= 6 && row.scrollWidth > row.clientWidth; tier += 1) row.dataset.fit = String(tier);
      delete row.dataset.measure;
    };
    el.fitBar = fitBar;
    const RO = doc.defaultView && doc.defaultView.ResizeObserver;
    if (typeof RO === 'function') { el.scopeRo = new RO(() => fitBar()); el.scopeRo.observe(row); }
    doc.fonts && doc.fonts.ready.then(() => { if (el.fitBar) el.fitBar(); });

    const mcpBtn = make('button', 'btn btn-sm btn-quiet ask-scope-btn ask-mcp-btn ask-sets-btn');
    mcpBtn.type = 'button';
    mcpBtn.setAttribute('data-ask-mcp-btn', '');
    setTip(mcpBtn, 'Sets for this chat');
    mcpBtn.setAttribute('aria-label', 'Sets for this chat');
    mcpBtn.hidden = true;
    mcpBtn.dataset.minLevel = 'advanced';
    el.mcpBtnLabel = make('span', 'ask-scope-label ask-bar-n', '0');
    mcpBtn.append(lineIcon(ICONS.layers, 16, 1.9), el.mcpBtnLabel);
    mcpBtn.addEventListener('click', () => openMcpPopover(mcpBtn));
    el.mcpBtn = mcpBtn;
    row.appendChild(mcpBtn);
    el.extSlot = make('span', 'ask-composer-ext');
    el.extSlot.setAttribute('data-ask-composer-ext', '');
    el.extSlot.hidden = true;
    row.appendChild(el.extSlot);
    el.composerRow = row;

    row.appendChild(make('span', 'ask-composer-spacer'));

    const meter = make('span', 'ask-meter');
    meter.setAttribute('data-ask-meter', '');
    el.meterCost = make('span', 'ask-meter-cost', '');
    el.meterCost.dataset.minLevel = 'advanced';
    meter.appendChild(el.meterCost);
    const ctxBtn = make('button', 'btn btn-sm btn-quiet btn-icon ask-ctx-ring');
    ctxBtn.type = 'button';
    ctxBtn.setAttribute('data-ask-ctx-btn', '');
    ctxBtn.setAttribute('aria-haspopup', 'menu');
    ctxBtn.setAttribute('aria-expanded', 'false');
    ctxBtn.setAttribute('aria-label', 'Context window');
    ctxBtn.appendChild(el.ctxRing = ctxRing(doc));
    ctxBtn.addEventListener('click', () => openContext(ctxBtn));
    el.ctxBtn = ctxBtn;
    meter.appendChild(ctxBtn);
    row.appendChild(meter);

    const modelBtn = make('button', 'btn btn-sm btn-quiet ask-model-btn');
    modelBtn.type = 'button';
    modelBtn.setAttribute('data-ask-model-btn', '');
    modelBtn.dataset.minLevel = 'advanced';
    el.modelBtnEngine = make('span', 'ask-model-btn-engine');
    el.modelBtnEngine.hidden = true;
    el.modelBtnLabel = make('span', 'ask-model-btn-label', st.picker.model);
    el.modelBtnEffort = make('span', 'ask-model-btn-effort', st.picker.effort);
    modelBtn.appendChild(el.modelBtnEngine);
    modelBtn.appendChild(el.modelBtnLabel);
    modelBtn.appendChild(el.modelBtnEffort);
    modelBtn.appendChild(lineIcon(ICONS.chevronDown, 12, 2));
    modelBtn.addEventListener('click', () => openModelPopover(modelBtn));
    row.appendChild(modelBtn);
    el.extEndSlot = make('span', 'ask-composer-ext ask-composer-ext-end');
    el.extEndSlot.setAttribute('data-ask-composer-ext-end', '');
    el.extEndSlot.hidden = true;
    row.appendChild(el.extEndSlot);
    el.addonEndSlot = make('span', 'ask-composer-ext ask-composer-addon-end');
    el.addonEndSlot.setAttribute('data-chat-composer-end', '');
    el.addonEndSlot.hidden = true;
    row.appendChild(el.addonEndSlot);

    el.send = make('button', 'btn btn-primary btn-icon ask-send');
    el.send.type = 'button';
    el.send.setAttribute('data-ask-send', '');
    el.send.setAttribute('aria-label', 'Send');
    setTip(el.send, 'Send');
    el.send.appendChild(lineIcon(ICONS.send, 15, 2.2));
    el.send.addEventListener('click', () => sendMessage());
    if (createVoice) row.appendChild(buildVoiceControls());
    row.appendChild(el.send);

    el.stop = make('button', 'btn btn-icon ask-stop');
    el.stop.type = 'button';
    el.stop.setAttribute('data-ask-stop', '');
    el.stop.setAttribute('aria-label', 'Stop');
    setTip(el.stop, 'Stop');
    el.stop.hidden = true;
    const stopRect = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    stopRect.setAttribute('width', '10');
    stopRect.setAttribute('height', '10');
    stopRect.setAttribute('viewBox', '0 0 24 24');
    stopRect.setAttribute('fill', 'currentColor');
    stopRect.setAttribute('aria-hidden', 'true');
    const rect = doc.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('x', '6'); rect.setAttribute('y', '6');
    rect.setAttribute('width', '12'); rect.setAttribute('height', '12');
    rect.setAttribute('rx', '2');
    stopRect.appendChild(rect);
    el.stop.appendChild(stopRect);
    el.stop.addEventListener('click', () => { st.stopBy = 'button'; stopTurn(); });
    row.appendChild(el.stop);

    box.appendChild(row);
    return wrap;
  }

  function announce(text) { el.live.textContent = text; }

  function dialogUp() { return !!doc.querySelector('.viewer-modal:not(.hidden), dialog[open]'); }
  function focusComposer() {
    if (historyOverlayOpen() || dialogUp()) return;
    try { el.input.focus({ preventScroll: true }); } catch { try { el.input.focus(); } catch {} }
  }

  function setUnread(on, threadId = null) {
    const was = `${st.unread}:${st.unreadThread}`;
    if (on && threadId) st.unreadThread = threadId;
    if (!on) st.unreadThread = null;
    if (st.unread !== on) {
      st.unread = on;
      if (typeof onUnread === 'function') { try { onUnread(on); } catch {} }
    }
    if (`${st.unread}:${st.unreadThread}` !== was) paintHistoryCurrent();
  }

  function openPage(req, { focus = true } = {}) {
    if (st.destroyed) return;
    const routed = !!(req && typeof req === 'object' && Object.prototype.hasOwnProperty.call(req, 'threadId'));
    const showing = !st.open;
    if (showing) {
      st.open = true;
      const shownId = routed ? (typeof req.threadId === 'string' && req.threadId ? req.threadId : null) : threadIdNow();
      if (st.host !== 'dock' || !st.unreadThread || st.unreadThread === shownId) setUnread(false);
      const back = st.leftAt;
      st.leftAt = null;
      const samePlace = back && back.host === 'page' && st.host === 'page';
      const samePlaceBack = !!(samePlace && back.threadId === shownId && !back.pinned);
      if (samePlaceBack) { st.pinned = false; st.restoreTop = back.top; }
      else { st.pinned = true; st.restoreTop = null; }
      scrollPin.resetPlace({ keep: samePlaceBack });
      st.topLine?.reset();
      st.topLine?.refresh({ instant: true });
      st.messageTime?.reset();
      ensureFirstOpen({ restore: !routed });
      composerCards().stale();
      scheduleFlush();
      repaintProgressCards({ hydrate: true });
      refChips.show();
      onPageChange();
      scheduleMcpRefresh();
      if (st.historyStale) loadHistory({ side: false });
      paintHistoryCurrent();
      if (createVoice && voiceUsedBefore()) voice().preload();
    }
    if (routed) showThread(req.threadId);
    if (st.draftFor === undefined) {
      const key = draftKeyNow();
      if (key === NEW_CHAT) showHomeDraft(); else swapDraft(key);
    }
    if (showing) {
      sizeInputAndSaveDraft();
      if (el.fitBar) el.fitBar();
      if (focus) focusComposer();
      if (focus && historyOverlayOpen() && !dialogUp() && (!doc.activeElement || doc.activeElement === doc.body)) { try { el.history.focus({ preventScroll: true }); } catch {} }
    }
  }

  function showThread(id) {
    const want = typeof id === 'string' && id ? id : null;
    if (st.wantThread === want) return;
    if (!want && st.wantThread === undefined && isNewChat()) { st.wantThread = null; storeThread(null); showHomeDraft(); return; }
    if (want) switchThread(want);
    else newThread();
    onToolScope();
  }

  function route(threadId, { replace = false, design = false } = {}) {
    if (typeof onRoute !== 'function') return;
    try { onRoute(threadId || null, design ? { replace, design: true } : { replace }); } catch {}
  }

  function appendToComposer(text) {
    const add = String(text ?? '').trim();
    if (!add || st.destroyed) return false;
    el.input.value = appendDraftText(el.input.value, add);
    st.hist = { idx: -1, draft: '' };
    sizeInputAndSaveDraft();
    focusComposer();
    try { el.input.selectionStart = el.input.selectionEnd = el.input.value.length; } catch {}
    return true;
  }

  function closePage() {
    if (!st.open) return;
    const loading = typeof st.wantThread === 'string' && st.wantThread !== st.threadId;
    st.leftAt = st.threadId && !loading ? { threadId: st.threadId, top: el.transcript.scrollTop, pinned: st.pinned, host: st.host } : null;
    st.scrollSeen = null;
    stopVoice();
    closePopover({ focusTrigger: false });
    if (historyOverlayOpen()) setHistoryOpen(false, { persist: false });
    st.open = false;
    paintHistoryCurrent();
  }

  function syncView() {
    if (!el.page) return;
    const loading = typeof st.wantThread === 'string' && st.wantThread !== st.threadId;
    const designed = !!st.designThread && st.designThread === st.threadId;
    const home = !loading && !designed && (!st.model || st.model.messages().length === 0);
    const view = home ? 'home' : 'thread';
    if (el.page.dataset.view !== view) el.page.dataset.view = view;
    const fresh = home ? 'yes' : 'no';
    if (el.page.dataset.fresh !== fresh) el.page.dataset.fresh = fresh;
    const slot = home && st.host !== 'dock' ? el.heroSlot : el.chatDock;
    if (el.composer.parentNode !== slot) {
      const hadFocus = el.composer.contains(doc.activeElement);
      slot.appendChild(el.composer);
      if (hadFocus) focusComposer();
    }
    paintHistoryCurrent();
    st.moments?.refresh();
    st.topLine?.refresh();
    st.widgets?.relayout();
  }

  function syncDesign(thread) {
    const clearHead = () => { el.headSlot.replaceChildren(); el.headSlot.hidden = true; };
    const want = designChat && designChat.enabled?.() !== false && thread && typeof thread.id === 'string' && typeof thread.designId === 'string' && thread.designId
      ? thread.id : null;
    if (want === st.designThread && (!want || thread.designId === st.designId)) {
      if (want && Array.isArray(thread.designs) && designsKey(thread.designs) !== designsKey(st.designs)) {
        st.designs = thread.designs.slice();
        try { designChat.setDesigns?.(st.designs); } catch {}
      }
      syncView();
      return;
    }
    if (st.designThread) { setComposerExt(null); try { designChat.unmount(); } catch {} }
    clearHead();
    st.designThread = want;
    st.designId = want ? thread.designId : null;
    st.designs = want && Array.isArray(thread.designs) ? thread.designs.slice() : [];
    el.designSlot.hidden = !want;
    el.designSlot.toggleAttribute('data-inline', !!want);
    placeDesignSlot(!!want);
    const mine = ++st.designMount;
    if (want) {
      el.headSlot.hidden = false;
      try { designChat.mount(el.designSlot, { threadId: want, designId: thread.designId, designs: st.designs, onSwitch: (designId) => switchTo(want, designId), headSlot: el.headSlot, setTitle: (text) => paintTitle(text), setComposer: (ext) => (st.designMount === mine ? setComposerExt(ext) : null) }); }
      catch (e) { console.warn('[worca] the design chat failed to open', e); }
    }
    syncView();
  }
  function designsKey(list) {
    return (Array.isArray(list) ? list : []).map((d) => [d?.id, d?.title, d?.kind].join('\u0001')).join('\u0002');
  }
  async function switchTo(threadId, designId) {
    const r = await focusDesign(threadId, designId);
    if (!r.ok && r.code !== 'NOT_HERE') notify({ tone: 'err', title: failedTitle(r.error, 'Could not switch the design', 'The design may not have been switched'), detail: r.error, key: `ask-design-${threadId}` }, { doc });
    return r;
  }
  function focusDesign(threadId, designId) {
    if (st.destroyed || st.threadId !== threadId || st.designThread !== threadId) return Promise.resolve({ ok: false, code: 'NOT_HERE' });
    if (!st.designs.some((d) => d && d.id === designId)) return Promise.resolve({ ok: false, code: 'NOT_IN_CHAT', error: DESIGN_GONE });
    const own = st.focusChains.get(threadId);
    if (!own && designId === st.designId) return Promise.resolve({ ok: true });
    if (own) { own.want = designId; return own.promise; }
    const rec = { want: designId, refresh: false, promise: null };
    st.focusChains.set(threadId, rec);
    rec.promise = (async () => {
      try {
        let res = null;
        let body = null;
        for (;;) {
          const sent = rec.want;
          res = null;
          body = null;
          try {
            res = await fetch(`/api/ask/threads/${encodeURIComponent(threadId)}`, { method: 'PATCH',
              headers: { 'content-type': 'application/json' }, body: JSON.stringify({ activeDesignId: sent }) });
            body = await res.json().catch(() => null);
          } catch { res = null; }
          if (st.destroyed || st.threadId !== threadId) return { ok: false, code: 'NOT_HERE' };
          if (rec.want === sent) break;
        }
        if (res && res.ok && body && body.thread) {
          ++st.designGen;
          syncDesign({ ...body.thread, id: threadId });
          return { ok: true };
        }
        return { ok: false, code: body && body.code, error: (body && typeof body.error === 'string' && body.error) || (res ? `HTTP ${res.status}` : UNREACHABLE_DETAIL) };
      } finally {
        st.focusChains.delete(threadId);
        if (rec.refresh) void refreshDesign(threadId);
      }
    })();
    return rec.promise;
  }
  async function refreshDesign(threadId) {
    if (st.destroyed || !threadId || st.threadId !== threadId) return;
    const chain = st.focusChains.get(threadId);
    if (chain) { chain.refresh = true; return; }
    const my = ++st.designGen;
    let snap = null;
    try {
      const res = await fetch(`/api/ask/threads/${threadId}`);
      snap = res && res.ok ? await res.json() : null;
    } catch { snap = null; }
    if (st.destroyed || my !== st.designGen || st.threadId !== threadId) return;
    if (snap && snap.thread) syncDesign({ ...snap.thread, id: threadId });
  }
  function placeDesignSlot(inline) {
    if (inline) { if (el.designSlot.parentNode !== el.transcript) el.transcript.appendChild(el.designSlot); }
    else if (el.designSlot.previousSibling !== el.transcript) el.transcript.after(el.designSlot);
  }
  function paintTitle(text) {
    el.title.textContent = text;
    if (el.sideThreadLabel) el.sideThreadLabel.textContent = text;
  }
  function threadIdNow() { return (typeof st.wantThread === 'string' ? st.wantThread : st.threadId) || null; }
  function uncoverSide() {
    if (sideActions && typeof sideActions.uncover === 'function') sideActions.uncover();
  }
  function goToPage(href) {
    uncoverSide();
    if (win.location.hash !== href) win.location.hash = href.slice(1);
    if (st.open && st.host === 'dock' && (!doc.activeElement || doc.activeElement === doc.body)) focusComposer();
  }

  function setHost(next) {
    if ((next !== 'page' && next !== 'dock') || next === st.host || st.destroyed) return;
    st.host = next;
    el.page.dataset.host = next;
    closePopover({ focusTrigger: false });
    syncMeterPopup();
    setHistoryOpen(false, { persist: false });
    if (next === 'dock') ensureDockCol();
    syncView();
    onPageChange();
    applyPin();
    if (next === 'dock' && st.recentStale) loadRecent();
  }
  function isNewChat() { return !st.threadId && typeof st.wantThread !== 'string'; }
  function followPageScope() {
    let next = null;
    try { next = getPageScope(pageContext()); } catch { next = null; }
    const want = next && next.pinned === true && (next.projectKey || next.workspaceId)
      ? { pinned: true, projectKey: next.projectKey || null, workspaceId: next.projectKey ? null : next.workspaceId, label: next.label || null }
      : { pinned: false };
    const cur = st.scope;
    if (cur.pinned === want.pinned && (cur.projectKey || null) === (want.projectKey || null) && (cur.workspaceId || null) === (want.workspaceId || null)) return;
    setScope(want, { persist: false, focus: false });
    if (want.pinned && !want.label) resolveScopeLabel();
  }
  function buildSideEmpty() {
    const box = make('div', 'ask-side-empty');
    box.setAttribute('data-ask-side-empty', '');
    el.sideEmptyH = make('h2', 'ask-side-empty-h', 'Ask worca');
    el.sideSuggest = make('div', 'ask-side-suggest');
    el.sideSuggest.setAttribute('data-ask-side-suggest', '');
    const recent = make('div', 'ask-side-recent');
    recent.hidden = true;
    recent.appendChild(make('div', 'ask-side-recent-cap', 'Recent chats'));
    el.sideRecentBox = recent;
    el.sideRecent = make('div', 'ask-side-recent-list');
    recent.appendChild(el.sideRecent);
    const all = make('button', 'btn btn-sm btn-quiet ask-side-history', 'History');
    all.type = 'button';
    all.addEventListener('click', () => toggleHistory());
    recent.appendChild(all);
    box.append(el.sideEmptyH, el.sideSuggest, recent);
    return box;
  }
  function paintSideEmpty() {
    if (!el.sideEmpty || st.host !== 'dock') return;
    const ctx = pageContext();
    const run = readPageChips().find((c) => c && c.kind === 'run' && !st.leftOut.has(c.id));
    const s = sideSuggestions(ctx, { runStatus: run && run.status ? run.status : '', diffPath: ctx.diffPath || '' });
    const sig = JSON.stringify(s);
    if (sig !== st.sideSig) {
      st.sideSig = sig;
      el.sideEmptyH.textContent = s.heading;
      el.sideSuggest.replaceChildren(...s.items.map((text) => {
        const b = make('button', 'ask-side-opt', text);
        b.type = 'button';
        b.addEventListener('click', () => prefillComposer(text));
        return b;
      }));
    }
    paintSideRecent();
  }
  function threadTopics(t) {
    const list = validContexts(t.contexts);
    if (!list.length) return null;
    const name = (c) => c.label || c.id;
    const span = make('span', 'ask-side-recent-topics', list.length > 1 ? `${name(list[0])} +${list.length - 1}` : name(list[0]));
    span.title = list.map((c) => `${name(c)}${c.source === 'chat' ? ' (mentioned)' : ''}`).join('\n');
    return span;
  }
  function threadMeter(t) {
    const meter = make('span', 'ask-side-recent-meter');
    const tot = t.totals || {};
    const when = fmtStarted(t.createdAt, now());
    if (when) meter.appendChild(make('span', 'ask-side-recent-when', when));
    const fillText = fmtCtx(tot.ctx, tot.ctxWindow);
    let fill = fillText;
    if (fillText && Number.isInteger(tot.ctxWindow) && tot.ctxWindow > 0) {
      const level = ctxLevel(tot.ctx, tot.ctxWindow);
      fill = make('span', `ask-side-recent-fill${level === 'warn' ? ' is-ctx-warn' : level === 'high' ? ' is-ctx-high' : ''}`, fillText);
      const title = ctxTitle(tot.ctx, tot.ctxWindow);
      if (title) fill.title = title;
    }
    const parts = [threadTopics(t), fill, fmtUsd(tot.costUsd), fmtAgents(tot.agents)].filter(Boolean);
    parts.forEach((p, i) => {
      if (when || i > 0) meter.appendChild(doc.createTextNode(' · '));
      meter.appendChild(typeof p === 'string' ? doc.createTextNode(p) : p);
    });
    return meter;
  }
  function setRecent(threads) {
    const at = (t) => { const ms = Date.parse(t.updatedAt || t.createdAt || ''); return Number.isFinite(ms) ? ms : 0; };
    st.recent = (Array.isArray(threads) ? threads : []).filter((t) => t && t.id).sort((a, b) => at(b) - at(a)).slice(0, 3);
    paintSideRecent();
  }
  function loadRecent() {
    if (st.host !== 'dock') { st.recentStale = true; return; }
    st.recentStale = false;
    const gen = ++st.recentGen;
    Promise.resolve()
      .then(() => fetch(`/api/ask/threads?show=all&sort=activity&limit=${CHATS_PAGE}`))
      .then((r) => (r && r.ok ? r.json() : null))
      .catch(() => null)
      .then((body) => {
        if (st.destroyed || gen !== st.recentGen || !body || !Array.isArray(body.threads)) return;
        setRecent(body.threads);
      });
  }
  function dropRecent(ids) {
    const next = ids ? st.recent.filter((t) => !ids.includes(t.id)) : [];
    if (next.length === st.recent.length) return;
    st.recent = next;
    paintSideRecent();
  }
  function paintSideRecent() {
    if (!el.sideRecent) return;
    const sig = JSON.stringify(st.recent.map((t) => [t, fmtStarted(t.createdAt, now())]));
    if (sig === st.recentSig) return;
    st.recentSig = sig;
    el.sideRecent.replaceChildren(...st.recent.map((t) => {
      const b = make('button', 'ask-side-recent-row');
      b.type = 'button';
      b.dataset.threadId = t.id;
      const title = make('span', 'ask-side-recent-t', t.title || 'New chat');
      const mark = chatMark(doc, t);
      if (mark) title.prepend(mark);
      b.appendChild(title);
      b.appendChild(threadMeter(t));
      b.addEventListener('click', () => { showThread(t.id); route(t.id); focusComposer(); });
      return b;
    }));
    el.sideRecentBox.hidden = !st.recent.length;
  }
  function prefillComposer(text) {
    if (el.input.value.trim()) { appendToComposer(text); return; }
    el.input.value = text;
    el.input.dispatchEvent(new win.Event('input', { bubbles: true }));
    focusComposer();
    try { el.input.selectionStart = el.input.selectionEnd = text.length; } catch {}
  }

  function onWinResize() {
    if (st.destroyed || !st.open) return;
    const fitW = el.input.clientWidth;
    if (fitW !== st.fitW) { st.fitW = fitW; sizeInputAndSaveDraft(); }
    paintHistory();
    relayoutCards();
    applyPin();
    st.moments?.refresh();
    st.topLine?.refresh();
    if (st.popover && st.popover.trigger === el.ctxBtn) anchorCtxPopover(st.popover.panel, el.ctxBtn);
  }

  function containsNode(rootEl, t) { return !!(t && t.nodeType && rootEl.contains(t)); }

  function modalUp() {
    return !!doc.querySelector('.viewer-modal:not(.hidden), .guide-layer');
  }

  function ownsKey(e) {
    if (e.key !== 'Escape' || e.defaultPrevented || st.destroyed || !st.open || modalUp() || el.page.closest('[inert]')) return false;
    if (e.target && typeof e.target.closest === 'function' && e.target.closest('.term-pane')) return false;
    if (doc.querySelector('.wfv-menu, .group-picker')) return false;
    return !!st.popover || historyOverlayOpen() || !!st.moments?.cardOpen() || !!st.widgets?.sheetOpen?.();
  }

  function onDocKeydown(e) {
    if (!ownsKey(e)) return;
    e.preventDefault();
    if (st.widgets?.sheetOpen?.()) { st.widgets.closeSheet(); return; }
    if (st.moments?.dismiss()) return;
    if (st.popover) { closePopover({ focusTrigger: true }); return; }
    setHistoryOpen(false, { persist: false });
    try { historyToggle().focus(); } catch {}
  }

  function onDocPointerdown(e) {
    if (st.destroyed || !st.open) return;
    const t = e.target;
    if (!t || typeof t.closest !== 'function') return;
    if (st.host === 'dock' && historyOverlayOpen() && !el.page.contains(t) && !t.closest('.viewer-modal, #confirm-modal, .wfv-menu, .group-picker, .keys-modal')) setHistoryOpen(false, { persist: false });
    if (!st.popover) return;
    if (st.popover.panel.contains(t) || st.popover.trigger.contains(t)) return;
    if (t.closest('.viewer-modal, #confirm-modal, .info-bubble, .mention-popup, .hd-cmt-card, .term-pane, .tsearch')) return;
    closePopover({ focusTrigger: false });
  }

  function closePopover({ focusTrigger = true } = {}) {
    const p = st.popover;
    if (!p) return;
    st.popover = null;
    p.panel.remove();
    if (p.onClose) { try { p.onClose(); } catch {} }
    if (focusTrigger) { try { p.trigger.focus(); } catch {} }
  }

  function menuItems(panel) { return [...panel.querySelectorAll('[role="menuitem"]:not([disabled]),[role="menuitemcheckbox"]:not([disabled]),[role="menuitemradio"]:not([disabled])')]; }

  function onPopKeydown(e) {
    const p = st.popover;
    if (!p) return;
    const items = menuItems(p.panel);
    if (!items.length) return;
    const idx = items.indexOf(doc.activeElement);
    const go = (i) => { const item = items[(i + items.length) % items.length]; item.tabIndex = 0; try { item.focus(); } catch {} };
    if (e.key === 'ArrowDown') { e.preventDefault(); go(idx + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); go(idx - 1); }
    else if (e.key === 'Home') { e.preventDefault(); go(0); }
    else if (e.key === 'End') { e.preventDefault(); go(items.length - 1); }
    else if ((e.key === 'Enter' || e.key === ' ') && idx >= 0) { e.preventDefault(); items[idx].click(); }
  }

  function openPopover({ panelClass, trigger, build, onClose, refreshOn, refresh }) {
    if (st.popover && st.popover.trigger === trigger) { closePopover({ focusTrigger: false }); return null; }
    closePopover({ focusTrigger: false });
    const panel = make('div', `menu ask-pop ${panelClass}`);
    panel.setAttribute('role', 'menu');
    panel.addEventListener('keydown', onPopKeydown);
    build(panel);
    (el.composer && el.composer.contains(trigger) ? el.composer : el.sheet).appendChild(panel);
    st.popover = { panel, trigger, onClose: onClose || null, build, refreshOn: refreshOn || null, refresh: refresh || null };
    const first = menuItems(panel)[0];
    if (first) { first.tabIndex = 0; try { first.focus(); } catch {} }
    return panel;
  }

  function rebuildPopover(pop) {
    const at = pop.panel.contains(doc.activeElement) ? menuItems(pop.panel).indexOf(doc.activeElement) : null;
    pop.panel.replaceChildren();
    pop.build(pop.panel);
    if (at === null) return;
    const item = at >= 0 ? menuItems(pop.panel)[at] : null;
    if (item) item.tabIndex = 0;
    try { (item || pop.trigger).focus(); } catch {}
  }

  function menuItem(className, onPick) {
    const b = make('button', `menu-item ask-pop-item ${className}`.trim());
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    b.tabIndex = -1;
    if (onPick) b.addEventListener('click', onPick);
    return b;
  }

  function buildHistory() {
    const aside = make('aside', 'chat-history');
    aside.setAttribute('data-chat-history', '');
    aside.id = 'chat-history';
    aside.setAttribute('aria-label', 'Chats');
    aside.tabIndex = -1;
    aside.addEventListener('focusout', (e) => {
      const to = e.relatedTarget;
      if (!historyOverlayOpen() || !to || aside.contains(to) || (typeof to.closest === 'function' && to.closest('.viewer-modal, .wfv-menu, .group-picker, .keys-modal'))) return;
      setHistoryOpen(false, { persist: false });
    });
    return aside;
  }

  let sideCol = null;
  let dockCol = null;
  const cols = () => [sideCol, dockCol].filter(Boolean);
  const hostCol = () => (st.host === 'dock' ? dockCol : sideCol);
  function setListDesigns(on) {
    st.listDesigns = !!on;
    for (const [b, name] of [[el.listNew, el.listNewName], [el.sideNew, 'New chat']]) {
      if (!b) continue;
      const label = st.listDesigns ? 'New design' : name;
      b.title = label;
      b.setAttribute('aria-label', label);
    }
  }
  function newChatPlus(words = 'New chat', { list = false } = {}) {
    const b = iconButton(doc, 'btn btn-sm btn-primary chat-head-btn chat-new-plus', `New chat ${keyHint(['alt', 'mod', 'N'], isMac(win))}`,
      lineIcon(ICONS.plus, 14, 2), () => {
        if (historyOverlayOpen()) setHistoryOpen(false, { persist: false });
        if (list && st.listDesigns) { route(null, { design: true }); return; }
        newThread();
        route(null);
      });
    b.append(doc.createTextNode(words));
    b.setAttribute('data-ask-new-btn', '');
    return b;
  }
  const pageChatId = () => (typeof st.wantThread === 'string' ? st.wantThread : st.threadId);
  function openChat(id) {
    const overlay = historyOverlayOpen();
    if (overlay) setHistoryOpen(false, { persist: false });
    showThread(id);
    route(id);
    if (overlay) focusComposer();
  }
  const onChatPage = () => st.host === 'page' && st.open;
  function chatsListDeps() {
    return { fetch, storage, win, now, level: () => currentLevel(doc),
      scopeName: (sc) => chatDep('scopeName', sc) || '',
      runRows: (refs) => chatDep('chatRunRows', refs) || [],
      onRename: (r) => { void renameThread(r); }, onDelete: (r) => { void deleteThread({ id: r.id, title: r.title }); },
      onHelp: (opener) => openChatKeys(opener),
      flagOn: (k) => flagOn(k, doc), confirm: (o) => confirm(o), requestRefresh: () => scheduleThreadsRefresh(),
      onDesignsView: (on) => setListDesigns(on),
      onChatsArchived: (ids) => onChatsClosed(ids),
      onChatsGone: (ids) => {
        onChatsClosed(ids);
        for (const id of ids) { if (readStoredThread() === id) storeThread(null); st.askedIn.delete(id); st.queues.delete(id); }
        forgetDrafts(ids);
        if (st.unread && ids.includes(st.unreadThread)) setUnread(false);
        dropRecent(ids);
        if (ids.includes(st.threadId) || ids.includes(st.wantThread)) {
          if (historyOverlayOpen()) setHistoryOpen(false, { persist: false });
          newThread();
          route(null, { replace: true });
        }
      } };
  }
  function sideNewButton() {
    const b = make('button', 'btn btn-sm btn-quiet btn-icon side-chats-new');
    b.append(lineIcon(ICONS.plus, 14, 2));
    b.type = 'button';
    b.setAttribute('data-side-new', '');
    b.setAttribute('aria-label', 'New chat');
    b.title = 'New chat';
    b.addEventListener('click', () => {
      if (onChatPage()) {
        if (st.listDesigns) route(null, { design: true });
        else { newThread(); route(null); }
      } else goChat(null, { design: st.listDesigns });
      closeSideNav();
    });
    return b;
  }
  function ensureDockCol() {
    if (dockCol || st.destroyed || !el.history) return;
    el.listNew = newChatPlus('New', { list: true });
    el.listNewName = el.listNew.getAttribute('aria-label');
    el.listNew.classList.add('chat-list-new');
    el.listHowto = chatDep('howtoButton', doc) || null;
    dockCol = mountChatsColumn({ host: el.history, newButton: el.listNew, howtoButton: el.listHowto, ...chatsListDeps(),
      currentId: pageChatId,
      onOpen: openChat,
      onOpenRun: (ref, chatId) => {
        if (chatId && chatId !== pageChatId()) openChat(chatId);
        else if (historyOverlayOpen()) setHistoryOpen(false, { persist: false });
        chatDep('openRun', ref);
      },
      onViewChange: (v) => sideCol?.syncView(v),
      onThreads: (threads, _view, { loaded = true, newest = false } = {}) => {
        if (!loaded || threads === st.recentFrom) return;
        st.recentFrom = threads;
        if (!newest) { loadRecent(); return; }
        st.recentGen += 1;
        setRecent(threads);
      } });
    setListDesigns(st.listDesigns);
    const foot = make('div', 'chat-history-foot');
    const inChat = make('button', 'btn btn-sm btn-quiet chat-history-in-chat', 'Open History in Chat');
    inChat.type = 'button';
    inChat.setAttribute('data-ask-history-in-chat', '');
    inChat.addEventListener('click', () => {
      setHistoryOpen(false, { persist: false });
      if (sideActions && typeof sideActions.openHistoryInChat === 'function') sideActions.openHistoryInChat();
    });
    foot.appendChild(inChat);
    el.history.appendChild(foot);
    paintHistory();
    st.historyStale = true;
    if (st.open) loadHistory({ side: false });
  }
  function mountChats() {
    el.page.dataset.chats = 'on';
    if (sideChatsHost) {
      el.sideNew = sideNewButton();
      sideCol = mountChatsColumn({ host: sideChatsHost, idPrefix: 'side-chats', variant: 'side', search: true, newButton: el.sideNew, actionsHost: sideChatsActions,
        ...chatsListDeps(),
        currentId: () => (onChatPage() ? pageChatId() : null),
        unreadId: () => (st.unread ? st.unreadThread : null),
        onOpen: (id) => { if (onChatPage()) openChat(id); else goChat(id); closeSideNav(); },
        onOpenRun: (ref, chatId) => {
          if (onChatPage()) {
            if (chatId && chatId !== pageChatId()) openChat(chatId);
            chatDep('openRun', ref);
          } else chatDep('openRun', ref, chatId ? { threadId: chatId } : {});
          closeSideNav();
        },
        onViewChange: (v) => dockCol?.syncView(v) });
    }
    el.historyBtn.after(el.headPlus = newChatPlus());
    el.headLive = make('span', 'chat-head-live');
    el.headLive.hidden = true;
    el.headLive.setAttribute('data-chat-head-live', '');
    el.head.appendChild(el.headLive);
    el.headMeter = make('button', 'btn btn-sm btn-quiet chat-head-meter');
    el.headMeter.type = 'button';
    el.headMeter.setAttribute('aria-haspopup', 'menu');
    el.headMeter.setAttribute('aria-expanded', 'false');
    el.headMeter.addEventListener('click', () => openContext(el.headMeter));
    el.head.appendChild(el.headMeter);
    el.widgetsHead = make('span', 'chat-widgets-head');
    el.head.appendChild(el.widgetsHead);
    el.head.appendChild(Object.assign(make('span', 'tool-icons chat-tool-icons'), { role: 'group' }));
    el.head.lastChild.setAttribute('data-tool-icons', '');
    el.head.lastChild.setAttribute('aria-label', 'Tools');
    el.headHowto = chatDep('howtoButton', doc) || null;
    if (el.headHowto) el.head.appendChild(el.headHowto);
    paintHistory();
    updateMeters();
    loadHistory();
  }
  async function renameThread(r) {
    const v = await chatDep('prompt', { title: 'Rename chat', fields: [{ id: 'title', label: 'Title', value: r.title, required: true }] });
    const title = v && typeof v.title === 'string' ? v.title.trim() : '';
    if (!title || title === r.title) return;
    const res = await fetch(`/api/ask/threads/${encodeURIComponent(r.id)}`, { method: 'PATCH',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title }) }).catch(() => null);
    if (!res || !res.ok) {
      notify({ tone: 'err', title: res ? 'Could not rename the chat' : 'The chat may not have been renamed',
        detail: res ? (await res.json().catch(() => ({}))).error || '' : UNREACHABLE_DETAIL, subject: chatSubject(r.id) }, { doc });
      return;
    }
    if (r.id === st.threadId) paintTitle(title);
    loadHistory();
  }
  function openChatKeys(opener) {
    openKeysSheet({ doc, opener, page: 'chat', advanced: levelShows(currentLevel(doc), 'advanced'), fallback: () => hostCol()?.focusTarget() });
  }
  function onChatKeys(e) {
    const col = hostCol();
    if (!col || !st.open || st.destroyed || e.defaultPrevented || modalUp()) return;
    const t = e.target;
    if (st.host === 'dock' && !(t && el.page.contains(t))) return;
    const inField = !!(t && typeof t.closest === 'function' && t.closest(LIST_FIELD));
    const act = chatPageKeyAction({ key: e.key, code: e.code, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, inField }, { mac: isMac(win) });
    if (act !== 'toggle-list' && el.page.closest('[inert]')) return;
    if (act) {
      e.preventDefault();
      if (act === 'new-chat') el.headPlus.click();
      else if (act === 'toggle-list') { if (st.host === 'page') toggleSideRail(); else toggleHistory(); }
      else if (act === 'focus-list') {
        if (st.host === 'page') { revealSideList(); raf(() => { if (!st.destroyed) col.focusList(); }); }
        else { if (!historyOpen()) setHistoryOpen(true, { persist: !overlayMode() }); col.focusList(); }
      } else {
        const id = col.neighbour(st.threadId, act === 'next-chat' ? 1 : -1);
        if (id) { showThread(id); route(id); }
      }
      return;
    }
    const jump = momentKeyAction({ key: e.key, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, inField });
    if (jump && st.host === 'page' && st.moments?.step(jump === 'next' ? 1 : -1)) { e.preventDefault(); return; }
    if (e.key === '?' && !inField && !e.metaKey && !e.ctrlKey && !e.altKey && !st.popover && !doc.querySelector('.wfv-menu, .keys-modal')) {
      e.preventDefault();
      openChatKeys(t);
    }
  }

  function overlayMode() { return st.host === 'dock' || (win.innerWidth || 0) < HISTORY_OVERLAY_BELOW; }
  function historyToggle() { return st.host === 'dock' ? el.sideThread : null; }
  function historyOpen() { return !!el.page && el.page.dataset.history === 'open'; }
  function historyOverlayOpen() { return historyOpen() && overlayMode(); }
  function setHistoryOpen(open, { persist = true } = {}) {
    if (!el.page) return false;
    if (st.host === 'page') {
      el.page.dataset.history = 'closed';
      st.historyAsPush = false;
      paintHistory();
      return false;
    }
    el.page.dataset.history = open ? 'open' : 'closed';
    st.historyAsPush = !!open && !overlayMode();
    if (open && overlayMode()) st.widgets?.closeSheet?.();
    paintHistory();
    if (persist) { try { storage.setItem(HISTORY_KEY, open ? 'open' : 'closed'); } catch {} }
    return true;
  }
  function toggleHistory() {
    const opening = !historyOpen();
    setHistoryOpen(opening, { persist: !overlayMode() });
    if (opening && st.open) loadHistory();
    if (opening && overlayMode()) { try { el.history.focus({ preventScroll: true }); } catch {} }
  }
  function paintHistory() {
    if (!el.page) return;
    const open = historyOpen();
    if (el.historyBtn) el.historyBtn.setAttribute('aria-pressed', String(open));
    if (el.sideThread) el.sideThread.setAttribute('aria-expanded', String(open && st.host === 'dock'));
    if (el.scrim) el.scrim.hidden = !(open && overlayMode());
    const docked = st.host === 'dock';
    if (el.historyBtn) el.historyBtn.hidden = !docked;
    if (el.listHowto) el.listHowto.hidden = docked;
    if (el.headHowto) el.headHowto.hidden = docked || open;
    st.widgets?.relayout();
  }

  function loadHistory({ side = true } = {}) {
    if (side && sideCol) void sideCol.refresh();
    if (!dockCol) return;
    if (!(st.open && st.host === 'dock')) { st.historyStale = true; return; }
    st.historyStale = false;
    void dockCol.refresh().then((ok) => { if (ok === false) st.historyStale = true; });
  }

  function scheduleThreadsRefresh() {
    if (st.destroyed) return;
    if (st.threadsRefresh) return;
    st.threadsRefresh = setTimeout(() => {
      st.threadsRefresh = null;
      if (st.destroyed) return;
      loadHistory();
    }, THREADS_REFRESH_MS);
    if (st.threadsRefresh && typeof st.threadsRefresh.unref === 'function') st.threadsRefresh.unref();
  }

  function paintHistoryCurrent() {
    for (const c of cols()) c.paintCurrent();
  }

  function pageContext() {
    const page = getPageContext() || {};
    if (!st.leftOut.size) return page;
    return withoutChips(page, readPageChips(), st.leftOut);
  }
  function readPageChips() {
    try { const c = getPageChips(); return Array.isArray(c) ? c : []; } catch { return []; }
  }
  function onPageChange() {
    for (const c of cols()) c.scopesChanged();
    paintPageChips();
    if (st.host === 'dock' && st.scopeFollowsPage && isNewChat()) followPageScope();
    paintSideEmpty();
  }
  function paintPageChips() {
    if (!el.pageChips || st.destroyed) return;
    const chips = readPageChips();
    const ids = new Set(chips.map((c) => c && c.id));
    for (const id of [...st.leftOut]) if (!ids.has(id)) st.leftOut.delete(id);
    const shown = chips.filter((c) => c && !st.leftOut.has(c.id) && !(c.parent && st.leftOut.has(c.parent)));
    const sig = JSON.stringify(shown.map((c) => [c.id, c.caption, c.name, c.icon, c.leaveOut]));
    if (sig === st.pageChipsSig) return;
    st.pageChipsSig = sig;
    el.pageChips.replaceChildren(...shown.map(pageChipEl));
    el.pageChips.hidden = !shown.length;
  }
  function pageChipEl(chip) {
    const c = make('span', 'ask-page-chip');
    c.dataset.chipId = chip.id;
    c.dataset.kind = chip.kind;
    c.appendChild(icon(doc, chip.icon, 13));
    c.appendChild(make('span', 'ask-page-chip-cap', chip.caption));
    const name = make('b', 'ask-page-chip-name', chip.name);
    name.title = chip.name;
    c.appendChild(name);
    const x = make('button', 'ask-page-chip-x');
    x.type = 'button';
    x.setAttribute('aria-label', chip.leaveOut);
    x.title = chip.leaveOut;
    x.appendChild(icon(doc, 'x', 12));
    x.addEventListener('click', () => {
      st.leftOut.add(chip.id);
      onPageChange();
      if (!st.scope.pinned) scheduleMcpRefresh();
      focusComposer();
    });
    c.appendChild(x);
    return c;
  }

  function setWorktrees(list) {
    const ids = (l) => l.map((w) => w && w.worktreeId).join(',');
    const next = Array.isArray(list) ? list : [];
    if (ids(next) !== ids(st.worktrees)) scheduleMcpRefresh();
    st.worktrees = next;
  }

  function refreshWorktrees() {
    if (!st.threadId) { setWorktrees([]); return Promise.resolve([]); }
    const tid = st.threadId;
    return Promise.resolve()
      .then(() => fetch(`/api/ask/threads/${tid}`))
      .then((r) => (r && r.ok ? r.json() : null))
      .catch(() => null)
      .then((snap) => {
        if (st.threadId !== tid) return st.worktrees;
        const list = snap && Array.isArray(snap.worktrees) ? snap.worktrees : [];
        if (st.model) { st.model.setWorktrees(list); scheduleFlush(); }
        setWorktrees(list);
        return st.worktrees;
      });
  }

  async function deleteOrReport(url, title, lost, key, subject = null) {
    const { ok, status, data } = await jsonResult('DELETE', url, null, { fetch });
    if (ok) return true;
    notify({ tone: 'err', title: failedTitle(status, title, lost), detail: status ? data.error || `request failed (${status})` : refusalText(0), key, subject }, { doc });
    return false;
  }

  async function deleteWorktree(w) {
    const ok = await confirm({
      title: 'Remove this worktree?',
      message: `${w.projectKey} @ ${w.ref} is checked out at ${w.path}. The checkout is deleted; branches are untouched.`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    await deleteOrReport(`/api/ask/threads/${st.threadId}/worktrees/${w.worktreeId}`, 'Could not remove the worktree', 'The worktree may not have been removed', `ask-wt-del-${w.worktreeId}`, chatSubject(st.threadId));
    await refreshWorktrees();
  }

  function setContexts(list) {
    st.contexts = validContexts(list);
    const pop = st.popover;
    if (pop && pop.build === buildCtxPopover) rebuildPopover(pop);
    emitWatch('context');
  }

  const CTX_POP_WIDTH = 340;

  function agentBlocks() {
    const agents = [];
    if (st.model) {
      for (const row of st.model.messages()) {
        for (const b of row.blocks || []) if (b && b.kind === 'agent') agents.push(b);
      }
    }
    return agents;
  }
  const copyPath = (path) => { try { win.navigator.clipboard.writeText(path); } catch {} };
  function contextData() {
    const c = currentCtx();
    const thread = st.model && typeof st.model.thread === 'function' ? st.model.thread() : null;
    const agents = agentBlocks();
    return { ctx: c.ctx, win: c.win, turns: c.turns, contexts: st.contexts, agents, worktrees: st.worktrees,
      showAgents: agents.length > 0 || chatSpawnsAgents(thread && thread.mode, pickerEngine()), showWorktrees: gitOn(doc), now };
  }
  const ctxActions = Object.freeze({
    openTopic: (href) => { closePopover({ focusTrigger: false }); goToPage(href); },
    removeWorktree: (w) => { closePopover({ focusTrigger: false }); deleteWorktree(w); },
    copyPath,
  });
  function buildCtxPopover(p) { renderContextDetails(doc, p, contextData(), ctxActions, { menu: true }); }

  function openCtxPopover(trigger) {
    const panel = openPopover({
      panelClass: 'ask-pop-ctx', trigger, refreshOn: (d) => d.meters || d.worktrees,
      onClose: () => trigger.setAttribute('aria-expanded', 'false'),
      build: buildCtxPopover,
    });
    if (!panel) return;
    panel.setAttribute('aria-label', 'Context window');
    anchorCtxPopover(panel, trigger);
    trigger.setAttribute('aria-expanded', 'true');
    refreshWorktrees();
  }

  function anchorCtxPopover(panel, trigger) {
    const host = panel.parentElement || el.sheet;
    const sr = host.getBoundingClientRect();
    const tr = trigger.getBoundingClientRect();
    if (sr.width > 0) panel.style.right = `${Math.max(0, Math.min(sr.right - tr.right, sr.width - CTX_POP_WIDTH - 6))}px`;
  }

  function newThread({ focus = true } = {}) {
    stopVoice();
    st.voiceSent = null;
    st.loadGen += 1;
    st.threadId = null;
    st.wantThread = null;
    swapDraft(NEW_CHAT);
    st.model = null;
    syncDesign(null);
    st.hist = { idx: -1, draft: '' };
    st.suggestDismissed = null;
    st.subscribedFor = null;
    stopElapsed();
    storeThread(null);
    paintTitle('New chat');
    st.scopeHeld = null;
    applyThreadScope(null);
    st.scopeFollowsPage = true;
    if (!carryAttachedScope() && st.host === 'dock') followPageScope();
    setContexts([]);
    restoreBrowserPick();
    st.mcp.off = { sets: [], members: [] };
    scheduleMcpRefresh();
    pruneCardEls();
    renderTranscript();
    updateMeters();
    setWorktrees([]);
    renderQueue();
    updateSendStop();
    setComposerMsg(null);
    updateAddons();
    emitWatch('thread');
    if (focus) focusComposer();
  }

  async function deleteThread(t) {
    closePopover({ focusTrigger: false });
    const listHost = [sideChatsHost, el.history].find((h) => h && h.contains(doc.activeElement)) || null;
    const from = listHost ? doc.activeElement : null;
    const back = () => {
      if (!from) { focusComposer(); return; }
      try { (from.isConnected ? from : listHost).focus({ preventScroll: true }); } catch {}
    };
    const ok = await confirm({
      title: 'Delete this chat?',
      message: `“${t.title || 'New chat'}” and its transcript are removed${t.worktrees ? ` along with ${t.worktrees} worktree${t.worktrees === 1 ? '' : 's'}` : ''}. This cannot be undone.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) { back(); return; }
    if (!(await deleteOrReport(`/api/ask/threads/${t.id}`, 'Could not delete the chat', 'The chat may not have been deleted', `ask-thread-del-${t.id}`, chatSubject(t.id)))) { back(); return; }
    if (readStoredThread() === t.id) storeThread(null);
    st.askedIn.delete(t.id);
    if (st.unread && st.unreadThread === t.id) setUnread(false);
    dropRecent([t.id]);
    onChatsClosed([t.id]);
    st.queues.delete(t.id);
    forgetDrafts([t.id]);
    loadHistory();
    if (st.threadId === t.id || st.wantThread === t.id) {
      if (historyOverlayOpen()) setHistoryOpen(false, { persist: false });
      newThread();
      route(null, { replace: true });
    } else back();
  }

  function buildAttachmentPill(b) {
    if (b.attKind === 'image' && b.id && st.threadId) {
      const link = make('a', 'ask-attachment-thumb-link');
      link.href = `/api/ask/threads/${st.threadId}/attachments/${b.id}`;
      link.target = '_blank';
      link.rel = 'noopener';
      const img = doc.createElement('img');
      img.className = 'ask-attachment-thumb';
      img.alt = b.name || '(image)';
      img.loading = 'lazy';
      img.src = link.href;
      link.appendChild(img);
      return link;
    }
    const pill = make('span', 'extra-pill ask-attachment-pill');
    pill.appendChild(make('span', 'extra-pill-name', b.name || '(attachment)'));
    return pill;
  }

  function buildNotice(b) {
    const n = make('div', 'ask-notice');
    if (typeof b.lead === 'string' && b.lead) {
      n.appendChild(make('span', 'ask-notice-lead', b.lead));
      n.appendChild(doc.createTextNode(' '));
      n.appendChild(make('span', 'ask-notice-text', b.text || ''));
    } else n.appendChild(make('span', null, b.text || ''));
    if (b.href) {
      n.appendChild(doc.createTextNode(' '));
      const a = make('a', 'ask-notice-link', b.hrefLabel || 'open');
      if (isEngineSetupNotice(b)) { a.target = '_blank'; a.rel = 'noopener'; }
      a.setAttribute('href', b.href);
      n.appendChild(a);
    }
    if (b.claudeSetup && typeof openEngineSetup === 'function') {
      n.appendChild(doc.createTextNode(' '));
      const a = make('a', 'ask-notice-link', 'Set up…');
      a.href = '#';
      a.setAttribute('data-ask-claude-setup', '');
      a.addEventListener('click', (e) => { e.preventDefault(); openEngineSetup(b.setupEngine || 'claude'); });
      n.appendChild(a);
    }
    if (b.mcp) {
      n.appendChild(doc.createTextNode(' · '));
      const mcp = make('button', 'ask-notice-mcp', 'Sets');
      mcp.type = 'button';
      mcp.addEventListener('click', () => { if (el.mcpBtn) openMcpPopover(el.mcpBtn); });
      n.appendChild(mcp);
    }
    if (b.errorClass && b.detail) {
      const det = doc.createElement('details');
      det.className = 'ask-error-details';
      det.dataset.minLevel = 'expert';
      det.appendChild(make('summary', null, 'Details'));
      det.appendChild(make('div', 'ask-error-detail-text', b.detail));
      n.appendChild(det);
    }
    return n;
  }

  function buildDivider(b) {
    const text = String(b.text || '');
    const d = make('div', 'ask-divider');
    d.setAttribute('role', 'separator');
    d.setAttribute('aria-label', text);
    const inner = make('span', 'ask-divider-in');
    if (b.engineSwitch) {
      d.classList.add('ask-divider-engine');
      inner.appendChild(make('span', 'ask-divider-t', text));
      d.appendChild(inner);
      return d;
    }
    const s = scopeFromContext(b.scope);
    inner.append(scopeIcon(doc, scopeKind(s), 13), make('span', 'ask-divider-t', text));
    if (s.workspaceId) inner.appendChild(kindChip(doc, 'ws'));
    else if (s.projectKey) {
      loadCardOptions().then((o) => {
        const p = o.projects.find((x) => x && x.key === s.projectKey);
        const c = p ? kindChip(doc, projectKind(p)) : null;
        if (c && !st.destroyed) inner.appendChild(c);
      });
    }
    d.appendChild(inner);
    return d;
  }

  function loadCardOptions({ fresh = false } = {}) {
    if (st.cardOptions && !fresh) return st.cardOptions;
    let guardrailsDefault = null;
    const grab = (url, key) => Promise.resolve()
      .then(() => fetch(url))
      .then((r) => (r && r.ok ? r.json() : null))
      .catch(() => null)
      .then((body) => {
        if (key === 'guardrails' && body && typeof body.default === 'string' && body.default) guardrailsDefault = body.default;
        if (Array.isArray(body)) return body;
        if (body && Array.isArray(body[key])) return body[key];
        return [];
      });
    st.cardOptions = Promise.all([
      grab('/api/projects', 'projects'),
      grab('/api/workflows', 'workflows'),
      grab('/api/guardrails', 'guardrails'),
      grab('/api/workspaces', 'workspaces'),
    ]).then(([projects, workflows, guardrails, workspaces]) => ({ projects, workflows, guardrails, workspaces, guardrailsDefault }));
    return st.cardOptions;
  }

  const RP_EXTRAS_MAX_BYTES = ATTACH_MAX_MESSAGE_BYTES;
  async function collectCardExtras(local, threadId = st.threadId) {
    const pills = local.pills || [];
    if (!pills.length) return { extras: [] };
    if (pills.reduce((n, p) => n + (p.bytes || 0), 0) > RP_EXTRAS_MAX_BYTES) return { error: `attachments exceed ${RP_EXTRAS_MAX_BYTES / (1024 * 1024)} MB: remove one` };
    const extras = [];
    for (const p of pills) {
      let res = null;
      try { res = await fetch(`/api/ask/threads/${threadId}/attachments/${p.id}`); } catch { res = null; }
      if (!res || !res.ok || typeof res.arrayBuffer !== 'function') return { error: `could not read attachment ${p.name}` };
      let buf = null;
      try { buf = await res.arrayBuffer(); } catch { return { error: `could not read attachment ${p.name}` }; }
      extras.push({ name: p.name, dataBase64: bytesToBase64(new Uint8Array(buf)) });
    }
    return { extras };
  }

  const TUNABLE_KEYS = ['model', 'effort', 'fanOut', 'askQuestions'];
  function diffNodes(base, edits) {
    const nodes = {};
    for (const [id, sel] of Object.entries(edits || {})) {
      const diff = {};
      for (const k of TUNABLE_KEYS) if (sel[k] !== undefined && sel[k] !== ((base || {})[id] || {})[k]) diff[k] = sel[k];
      if (Object.keys(diff).length) nodes[id] = diff;
    }
    return nodes;
  }

  const wfTargetLine = (card) => card.workspaceId
    ? `workspace · ${card.workspaceName || card.workspaceId}${Array.isArray(card.members) && card.members.length ? ` · ${card.members.length} projects` : ''}`
    : (card.projectName || card.projectKey || '');
  function wfTargetEl(text) {
    const el = make('div', 'ask-wfcard-meta ask-wfcard-target', text);
    el.setAttribute('data-ask-wf-target', '');
    return el;
  }

  function wfDraft(card, wf, name, tpl) {
    const nodes = (tpl.nodes || []).map((n) => {
      if (!n || n.kind !== 'agent') return n;
      const sel = wf.nodes[n.id] || {};
      const config = { ...(n.config || {}) };
      for (const k of TUNABLE_KEYS) {
        if (sel[k] === undefined) continue;
        if (sel[k] === '') delete config[k]; else config[k] = sel[k];
      }
      return { ...n, config };
    });
    return { name: String(name || card.name || ''), domain: card.domain || 'coding', nodes, wires: tpl.wires || [] };
  }
  function wfOpenAction(block, card, wf, handleOf) {
    const rowId = block.state === 'saved' ? (block.workflowId || null) : (card.match && card.match.id) || null;
    if (block.state !== 'proposed' || rowId) return typeof openComposer === 'function' && rowId ? () => openComposer(rowId) : null;
    const openBuild = composerActions && typeof composerActions.openBuild === 'function' ? composerActions.openBuild : null;
    if (!openBuild) return null;
    return () => {
      const handle = handleOf();
      const tpl = handle && handle.well ? handle.well.template() : null;
      return tpl ? openBuild(wfDraft(card, wf, handle.getName(), tpl)) : undefined;
    };
  }

  function savedToLine(workflowId, name) {
    const line = make('div', 'ask-wfcard-savedto', 'Saved to Workflows: ');
    const a = make('a', 'ask-wfcard-savedlink', name || workflowId);
    a.href = `#workflows/${encodeURIComponent(workflowId)}`;
    a.setAttribute('data-ask-wf-link', '');
    a.addEventListener('click', (e) => {
      if (typeof openComposer !== 'function') return;
      e.preventDefault();
      openComposer(workflowId);
    });
    line.appendChild(a);
    return line;
  }

  function buildWorkflowCard(block, prev) {
    const card = block.card || {};
    const name = card.name || '';
    const target = wfTargetLine(card);
    const stub = (el) => {
      if (!target) return { el };
      const wrap = make('div', 'ask-wfcard-stubwrap');
      wrap.append(el, wfTargetEl(target));
      return { el: wrap };
    };
    if (block.state === 'declined') return stub(make('div', 'ask-card-stub', `Declined: ${name || 'workflow proposal'}`));
    if (block.state === 'failed') return stub(make('div', 'ask-card-stub ask-card-failed', `Proposal failed: ${block.error || 'unknown error'}`));
    const rootEl = make('div', `ask-card ask-wfcard is-${block.state}`);
    rootEl.setAttribute('data-ask-wfcard', block.state);
    const head = make('div', 'ask-wfcard-head');
    head.appendChild(make('span', 'ask-wfcard-state', block.state === 'saved' ? 'Saved' : 'Proposed workflow'));
    head.appendChild(make('span', 'ask-wfcard-round', `round ${card.round || 1}`));
    if (block.state === 'saved') { head.appendChild(make('span', 'ask-wfcard-spacer')); head.appendChild(make('span', 'ask-wfcard-tag', 'Auto')); }
    rootEl.appendChild(head);
    if (target) rootEl.appendChild(wfTargetEl(target));
    if (block.state === 'building') {
      const trace = buildTrace(doc, { mode: card.mode });
      rootEl.appendChild(trace.el);
      const stop = scheduleTrace(trace, { win, mode: card.mode });
      return { el: rootEl, dispose: stop };
    }
    const proposed = block.state === 'proposed';
    const matched = !!(card.match && card.match.id);
    const editable = proposed && !matched;
    const wf = { nodes: {}, name };
    const handle = renderAutoProposal({ ...card, reasoning: card.reasoning || card.note || '' }, {
      doc, order: proposed ? AUTO_PROPOSAL_ORDER_CARD : ['name', 'graph', 'loops'],
      editableName: editable, pick: editable, onName: (v) => { wf.name = v; },
      canvas: true, descriptionOf: composerCards().describe, onExpand: wfOpenAction(block, card, wf, () => handle),
    });
    if (!proposed) {
      const saved = make('div', 'ask-wfcard-saved');
      saved.appendChild(lineIcon(CARD_ICO.check, 15, 2.4));
      saved.appendChild(make('span', null, name));
      handle.parts.name.replaceWith(saved);
      if (card.adopted) saved.after(make('div', 'ask-wfcard-savedline', 'Uses a workflow you already had'));
      else if (block.workflowId) saved.after(savedToLine(block.workflowId, name));
    } else if (matched) {
      const hint = make('div', 'ask-wfcard-hint', 'Model and effort come from that saved workflow. Edit them in the Workflows view.');
      handle.parts.match.after(hint);
    }
    rootEl.appendChild(handle.el);
    rootEl.appendChild(make('div', 'ask-card-err'));
    const actions = make('div', 'ask-wfcard-actions');
    const btn = (cls, text, attr, icon) => {
      const b = make('button', cls, text); b.type = 'button'; b.setAttribute(attr, '');
      if (icon) b.prepend(lineIcon(icon, 12, 2.2));
      return b;
    };
    if (proposed) {
      const decline = btn('btn btn-sm btn-quiet ask-card-not-now', 'Decline', 'data-ask-wf-decline');
      decline.addEventListener('click', () => postCard(block, rootEl, { state: 'declined' }, decline));
      const save = btn('btn btn-sm btn-primary', card.thenRun ? 'Save & propose' : 'Save as workflow', 'data-ask-wf-save', CARD_ICO.save);
      save.addEventListener('click', () => postCard(block, rootEl, { state: 'saved', name: handle.getName(), nodes: diffNodes(card.nodes, wf.nodes) }, save)
        .then((out) => { if (out) st.cardOptions = null; }));
      actions.append(make('span', 'ask-card-actions-spacer'), decline, save);
    } else {
      const open = btn('link-btn ask-card-open-np', 'Open in Workflows', 'data-ask-wf-open');
      open.disabled = !(typeof openComposer === 'function' && block.workflowId);
      open.addEventListener('click', () => { if (typeof openComposer === 'function' && block.workflowId) openComposer(block.workflowId); });
      actions.append(open);
    }
    rootEl.appendChild(actions);
    if (editable) {
      rootEl.addEventListener('click', (e) => {
        const chip = e.target && e.target.closest ? e.target.closest('.bchip[data-chip]') : null;
        if (!chip) return;
        const nodeEl = chip.closest('[data-node-id]');
        if (!nodeEl) return;
        e.stopPropagation();
        openChipPicker(chip, nodeEl.dataset.nodeId, card, wf, handle);
      });
    }
    rootEl.__wf = { handle, wf };
    return { el: rootEl, handle, dispose: () => handle.destroy(), animate: proposed && !!prev && prev.state === 'building' };
  }

  function openChipPicker(chip, nodeId, card, wf, handle) {
    const node = card.nodes && card.nodes[nodeId];
    if (!node) return;
    const models = Array.isArray(card.models) ? card.models : [];
    const cur = () => ({ ...node, ...(wf.nodes[nodeId] || {}) });
    const effortsOf = (mid) => (models.find((m) => m.id === mid) || {}).efforts || [];
    const set = (patch) => { wf.nodes[nodeId] = { ...(wf.nodes[nodeId] || {}), ...patch }; handle.setNodeTunables(nodeId, patch); };
    const panel = openPopover({
      panelClass: 'ask-pop-chip', trigger: chip,
      onClose: () => chip.setAttribute('aria-expanded', 'false'),
      build: (p) => {
        p.appendChild(make('div', 'ask-pop-cap', `Model · ${node.label || nodeId}`));
        for (const m of models) {
          const item = menuItem(`ask-model-item${m.id === cur().model ? ' on' : ''}`, () => {
            const list = effortsOf(m.id);
            const keep = list.includes(cur().effort) ? cur().effort : (list[1] || list[0] || '');
            set({ model: m.id, effort: keep });
            closePopover({ focusTrigger: true });
          });
          item.appendChild(make('span', 'ask-model-name', m.label || m.id));
          const cb = credentialBadge(m.id);
          if (cb) {
            const t = make('span', `ask-model-tag ${cb.missing ? 'is-err' : 'is-key'}`, cb.text);
            t.title = cb.title;
            item.appendChild(t);
          }
          if (m.id === cur().model) item.appendChild(checkMark(doc));
          p.appendChild(item);
        }
        p.appendChild(make('div', 'ask-pop-divider'));
        const row = make('div', 'ask-pop-effort');
        row.appendChild(make('span', 'ask-pop-effort-label', 'Effort'));
        for (const e of effortsOf(cur().model)) {
          const b = menuItem(`ask-effort-pill${e === cur().effort ? ' on' : ''}`, () => { set({ effort: e }); closePopover({ focusTrigger: true }); });
          b.textContent = e;
          row.appendChild(b);
        }
        if (!cur().model) row.appendChild(make('span', 'ask-pop-effort-none', 'pick a model first'));
        p.appendChild(row);
      },
    });
    if (!panel) return;
    const cr = chip.getBoundingClientRect();
    const sr = el.sheet.getBoundingClientRect();
    const width = 288;
    let left = cr.left - sr.left;
    if (left + width > el.sheet.clientWidth - 6) left = Math.max(6, el.sheet.clientWidth - width - 6);
    panel.style.left = `${Math.max(0, left)}px`;
    panel.style.top = `${chipPickerTop({
      top: cr.top - sr.top, bottom: cr.bottom - sr.top, panelH: panel.offsetHeight || 0, sheetH: el.sheet.clientHeight,
    })}px`;
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
    chip.setAttribute('aria-expanded', 'true');
  }

  async function postCard(block, rootEl, body, btn = null) {
    const err = rootEl.querySelector('.ask-card-err');
    if (err) err.textContent = '';
    if (btn) { btn.disabled = true; btn.dataset.posting = '1'; }
    const release = () => { if (btn) { btn.disabled = false; delete btn.dataset.posting; } };
    const { ok, status, data: out } = await jsonResult('POST', `/api/ask/threads/${st.threadId}/cards/${block.id}`, body, { fetch });
    release();
    if (!ok) {
      const why = refusalText(status, out);
      if (err) err.textContent = status === 409 && why === 'turn in flight' ? 'Chat is still replying. Try again once the answer lands.' : why;
      return null;
    }
    if (out.turn && out.turn.error && err) err.textContent = `Chat could not reply: ${out.turn.error}`;
    return out;
  }

  function chatDep(name, ...args) {
    const fn = chatDeps && typeof chatDeps[name] === 'function' ? chatDeps[name] : null;
    return fn ? fn(...args) : undefined;
  }
  async function postThreadJson(tail, body) {
    if (!st.threadId || !tail) throw Object.assign(new Error('no chat to post to'), { status: 0, body: null });
    try {
      return await jsonFetch('POST', `/api/ask/threads/${st.threadId}/${tail}`, body, { fetch });
    } catch (e) { throw Object.assign(e, { body: e.status ? e.data : null }); }
  }
  function postCardJson(block, body) {
    return postThreadJson(block && block.id ? `cards/${block.id}` : '', body || {});
  }
  function postChangesJson(ref, text) {
    return postThreadJson('changes', { ...(ref || {}), text });
  }
  function runLinkFor({ cardId = null, pipelineId = null, runId = null } = {}) {
    if (!st.model) return null;
    const link = (pipelineId && st.model.runLinkByPipeline(pipelineId)) || st.model.runLinkForCard(cardId)
      || (runId ? (() => { const l = st.model.runLinks().get(runId); return l ? { runId, ...l } : null; })() : null);
    return link ? { runId: link.runId || null, pipelineId: link.pipelineId || null, status: link.status || null } : null;
  }
  const proposalHolds = createCardHolds();
  const proposalPicks = new Map();
  const runReads = createRunReads({ fetch, now });
  const cardCtx = {
    doc, win, fetch, runReads, now,
    threadId: () => st.threadId,
    postCard: (block, body) => postCardJson(block, body),
    pressCard: postCard,
    postChanges: (ref, text) => postChangesJson(ref, text),
    confirm,
    runStore,
    openRun: (ref, opts) => chatDep('openRun', ref, opts),
    openArtifact: (ref, artifact) => chatDep('openArtifact', ref, artifact),
    downloadArtifact: (ref, artifact) => chatDep('downloadArtifact', ref, artifact),
    openFiles: (o) => chatDep('openFiles', o),
    revealInfo: () => chatDep('revealInfo'),
    revealFile: (o) => chatDep('revealFile', o),
    get openInPanel() { return typeof chatDeps?.openInPanel === 'function' ? (o) => chatDep('openInPanel', o) : undefined; },
    linksInPanel: () => chatDep('linksInPanel') !== false,
    openShipIt: (ref, link) => chatDep('openShipIt', ref, link),
    runLinkFor: (ref) => runLinkFor(ref || {}),
    appendToComposer: (text) => appendToComposer(text),
    announce: (text) => announce(text),
    setScope: (scope) => setScopeFromApi(scope),
    focusComposer: () => focusComposer(),
    cardHolds: proposalHolds,
    cardPicks: proposalPicks,
    startRun: (body) => postRunStart(body, { fetch, chooseSyncRefusal, askTwoChoice }),
    startSequence: (block, opts) => postSequenceStart(block, opts),
    readSequence: (id) => cardJson(`/api/run-sequences/${encodeURIComponent(id)}`),
    runDefaults: (target) => cardRunDefaults(target),
    tagRules: (target) => cardJson(`/api/tag-dimensions${cardTargetQuery(target)}`),
    branchesOf: (projectDir, opts) => cardBranches(projectDir, opts),
    cardOptions: () => loadCardOptions(),
    cardExtras: (attachments, threadId) => collectCardExtras({ pills: Array.isArray(attachments) ? attachments.filter((a) => a && a.id) : [] }, threadId || st.threadId),
    requirementsFor: (cardId) => requirementsForCard(cardId),
    openNewRun: (prefill) => openNewPipeline(prefill),
    revealCard: (cardId) => revealCard(cardId),
    openSchedules: (ref) => goToPage(scheduleHref(ref || {})),
  };
  function cardOnScreen(cardId) {
    const host = el.transcript;
    if (!host) return null;
    return [...host.querySelectorAll('[data-card-id]')].find((n) => n.dataset.cardId === String(cardId)) || null;
  }
  function revealCard(cardId) {
    const host = el.transcript;
    if (!cardId || !host) return false;
    const card = cardOnScreen(cardId);
    if (!card) { st.revealCard = { id: String(cardId), at: now() }; return false; }
    st.revealCard = null;
    if (card.closest('[hidden]')) return false;
    if (typeof card.scrollIntoView === 'function') card.scrollIntoView({ block: 'center' });
    const btn = [...card.querySelectorAll('button')].find((b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true' && !b.closest('[hidden]'));
    if (btn) btn.focus();
    else { if (!card.hasAttribute('tabindex')) card.tabIndex = -1; card.focus(); }
    return true;
  }
  function revealQuestion(ref) {
    const pid = ref && typeof ref.pipelineId === 'string' ? ref.pipelineId : '';
    const rid = ref && typeof ref.runId === 'string' ? ref.runId : '';
    if (!pid && !rid) return false;
    let id = null;
    for (const row of st.model ? st.model.messages() : []) {
      for (const b of Array.isArray(row && row.blocks) ? row.blocks : []) {
        if (!b || b.kind !== 'card' || b.state !== 'proposed' || !b.card || b.card.type !== RUN_QUESTION_TYPE) continue;
        if ((pid && b.card.run === pid) || (rid && b.card.runId === rid)) id = b.id;
      }
    }
    if (!id) return false;
    const built = st.cardEls ? st.cardEls.get(id) : null;
    if (!built || !built.el || !built.el.isConnected) return false;
    if (built.el.dataset.cardId !== id) built.el.dataset.cardId = id;
    return revealCard(id);
  }
  function revealWaiting() {
    const w = st.revealCard;
    if (!w) return;
    if (now() - w.at > REVEAL_WAIT_MS) { st.revealCard = null; return; }
    if (cardOnScreen(w.id)) revealCard(w.id);
  }
  function revealNode(node) {
    const t = el.transcript;
    if (!node || !t || !t.contains(node) || node.closest('[hidden]')) return false;
    const max = Math.max(0, t.scrollHeight - t.clientHeight);
    const box = node.getBoundingClientRect();
    const to = Math.min(max, Math.max(0, box.top - t.getBoundingClientRect().top + t.scrollTop - (t.clientHeight - box.height) / 2));
    st.pinned = max - to < 24;
    st.pinWrite = null;
    st.restoreTop = null;
    noteScrollIntent();
    scrollPin.paintJump();
    if (typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'center', behavior: motionOk() ? 'smooth' : 'auto' });
    return true;
  }
  function cardTargetQuery(target) {
    const t = target || {};
    if (t.workspaceId) return `?workspaceId=${encodeURIComponent(t.workspaceId)}`;
    if (t.projectDir) return `?projectDir=${encodeURIComponent(t.projectDir)}`;
    return '';
  }
  async function postSequenceStart(block, { sourceBranch = '', syncBeforeStart = null } = {}) {
    const body = { askThreadId: st.threadId, askCardId: block && block.id };
    if (sourceBranch) body.sourceBranch = sourceBranch;
    if (sourceBranch && typeof syncBeforeStart === 'boolean') body.syncBeforeStart = syncBeforeStart;
    let res;
    try {
      res = await fetch('/api/run-sequences', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    } catch (err) { return { ok: false, status: 0, error: UNREACHABLE_DETAIL, cause: err }; }
    let out = null;
    try { out = await res.json(); } catch { out = null; }
    if (res.ok) return { ok: true, id: out && out.id };
    return { ok: false, status: res.status, error: (out && out.error) || `request failed (${res.status})`,
      ...(out && out.code ? { code: out.code } : {}), ...(out && Array.isArray(out.members) ? { members: out.members } : {}) };
  }
  async function cardJson(url) {
    try {
      const r = await fetch(url);
      return r && r.ok ? await r.json() : null;
    } catch { return null; }
  }
  const RUN_DEFAULTS_TTL_MS = 60_000;
  function cardRunDefaults(target) {
    const q = cardTargetQuery(target);
    if (!st.cardDefaults) st.cardDefaults = new Map();
    const hit = st.cardDefaults.get(q);
    const at = typeof now === 'function' ? now() : Date.now();
    if (hit && at - hit.at < RUN_DEFAULTS_TTL_MS) return hit.p;
    const p = Promise.all([cardJson(`/api/run-defaults${q}`), loadCardOptions()]).then(([d, opts]) => {
      if (!d || typeof d !== 'object') { st.cardDefaults.delete(q); return null; }
      const g = d.chatSourceBranch;
      return {
        engine: (d.engine && d.engine.value) || null,
        execEnv: (d.execEnv && d.execEnv.value) || null,
        prOpen: (d.pr && d.pr.open && d.pr.open.value) || null,
        guardrails: (opts && opts.guardrailsDefault) || null,
        chatSourceBranch: g && Array.isArray(g.needs) ? { mode: g.mode, source: g.source, branch: g.branch || null, needs: g.needs } : null,
      };
    });
    st.cardDefaults.set(q, { at, p });
    return p;
  }
  async function cardBranches(projectDir, { fresh = false } = {}) {
    const body = await cardJson(`/api/branches?projectDir=${encodeURIComponent(projectDir || '')}${fresh ? '&fresh=1' : ''}`);
    if (!body) return { status: 'failed', branches: [], current: null, ...(fresh ? { remote: null } : {}) };
    const names = (list) => (Array.isArray(list) ? list.filter((b) => typeof b === 'string') : []);
    const branches = names(body.branches);
    const out = { status: branches.length ? 'ok' : 'empty', branches, current: typeof body.current === 'string' ? body.current : null };
    if (!fresh) return out;
    const r = body.remote && typeof body.remote === 'object' && typeof body.remote.name === 'string' ? body.remote : null;
    return { ...out, remote: r ? { name: r.name, branches: names(r.branches), ...(body.stale ? { stale: true } : {}) } : null };
  }
  function composerCards() {
    if (!st.composerCards) {
      st.composerCards = createAskComposerCards({
        doc, fetch, now,
        blocks: () => {
          const out = [];
          if (st.model) for (const row of st.model.messages()) for (const b of row.blocks || []) if (b && b.kind === 'card') out.push(b);
          return out;
        },
        postCard: (block, body) => postCardJson(block, body),
        actions: composerActions || {},
        openComposer,
        onChange: () => scheduleFlush(),
      });
    }
    return st.composerCards;
  }
  function registeredCardBuilder(block) {
    if (isPlainRunProposal(block)) {
      const rp = chatCardBuilder(RUN_PROPOSAL_BUILDER);
      if (rp) return rp;
      if (!isProgressBlock(block)) return buildRunProposalCard;
    }
    const key = isProgressBlock(block) ? PROGRESS_CARD_TYPE : (block.card && block.card.type);
    return typeof key === 'string' && key ? chatCardBuilder(key) : null;
  }
  function closedProposalLine(card) {
    const name = String(card.title || card.brief || card.summary || '').split('\n').find((l) => l.trim()) || '';
    return name.trim() ? `Not available any more · ${name.trim()}` : 'Not available any more';
  }
  function isPlainRunProposal(block) {
    const card = (block && block.card) || {};
    return !card.type && (!closedProposal(card) || block.state === 'scheduled');
  }
  function cardRev(block) {
    try { return JSON.stringify((block && block.card) ?? null); } catch { return ''; }
  }
  function blockRev(block) {
    const b = block || {};
    try {
      return JSON.stringify([b.state ?? null, b.runId ?? null, b.scheduledFor ?? null, b.scheduleId ?? null, b.sentence ?? null,
        b.after ?? null, b.supersededBy ?? null, b.error ?? null, b.card ?? null, b.starting ?? null, b.held ?? null]);
    } catch { return ''; }
  }
  function registeredRev(block, handle) {
    return handle && handle.statesInPlace === true ? blockRev(block) : cardRev(block);
  }

  function isProgressBlock(block) {
    const card = block.card || {};
    if (card.type === PROGRESS_CARD_TYPE) return true;
    if (card.type && chatCardBuilder(card.type)) return false;
    if (ASK_COMPOSER_CARD_TYPES.includes(card.type)) return false;
    if (CARD_TYPES.has(card.type) || card.type === COMMAND_CARD_TYPE || card.type === 'workflow' || card.type === 'run-sequence') return false;
    return block.state === 'started' || (block.state === 'failed' && !!block.runId);
  }

  function momentRows() {
    if (st.host !== 'page' || el.page.dataset.view !== 'thread' || st.designThread || !st.model || !st.rowEls) return [];
    return st.model.messages();
  }
  const onPage = (n) => (n && n.isConnected ? n : null);

  const MOMENT_HIT_MS = 1400;
  function clearMomentHit() {
    if (!st.momentHit) return;
    clearTimeout(st.momentHit.timer);
    st.momentHit.el.classList.remove('chat-moment-hit');
    st.momentHit = null;
  }
  function revealMoment(row) {
    const t = el.transcript;
    const max = Math.max(0, t.scrollHeight - t.clientHeight);
    const margin = parseFloat(win.getComputedStyle(row).scrollMarginTop) || 0;
    const to = Math.min(max, Math.max(0, row.getBoundingClientRect().top - t.getBoundingClientRect().top + t.scrollTop - margin));
    st.pinned = max - to < 24;
    st.pinWrite = null;
    st.restoreTop = null;
    noteScrollIntent();
    scrollPin.paintJump();
    const target = row.querySelector(':scope > .ask-user-bubble') || row;
    if (!target.hasAttribute('tabindex') && target.tabIndex < 0) target.setAttribute('tabindex', '-1');
    target.focus({ preventScroll: true });
    row.scrollIntoView({ block: 'start', behavior: motionOk() ? 'smooth' : 'auto' });
    clearMomentHit();
    void target.offsetWidth;
    target.classList.add('chat-moment-hit');
    st.momentHit = { el: target, timer: setTimeout(clearMomentHit, MOMENT_HIT_MS) };
  }

  function threadSnapshot() {
    if (!st.model) return null;
    const t = st.model.thread() || {};
    return {
      ...t,
      id: st.threadId,
      live: !!st.model.live(),
      inFlight: !!st.model.inFlight(),
      messages: st.model.messages(),
      runLinks: [...st.model.runLinks()].map(([runId, l]) => ({ runId, ...l })),
    };
  }
  const addonCtx = {
    doc, fetch,
    threadId: () => st.threadId,
    thread: () => threadSnapshot(),
    scope: () => ({ pinned: st.scope.pinned, projectKey: st.scope.projectKey, workspaceId: st.scope.workspaceId }),
    runStore,
    setPlaceholder: (text) => { st.basePlaceholder = typeof text === 'string' && text ? text : INPUT_PLACEHOLDER; updateSuggestion(); },
    focus: () => focusComposer(),
    announce: (text) => announce(text),
    get endEl() { return el.addonEndSlot; },
    refit: () => {
      const end = el.addonEndSlot;
      end.hidden = !end.childElementCount;
      for (const node of end.children) {
        for (const btn of [node, ...node.children]) {
          const title = btn.tagName === 'BUTTON' ? btn.getAttribute('title') : null;
          if (title) setTip(btn, title);
        }
      }
      if (el.fitBar) el.fitBar();
    },
    attachedFiles: () => st.pendingFiles.length,
    attachedFileData: () => st.pendingFiles.map(({ name, dataBase64 }) => ({ name, dataBase64 })),
    clearAttachedFiles: (sent) => {
      if (!st.pendingFiles.length) return;
      if (Array.isArray(sent)) {
        const left = [...st.pendingFiles];
        for (const f of sent) {
          const i = left.findIndex((p) => p.name === f.name && p.dataBase64 === f.dataBase64);
          if (i >= 0) left.splice(i, 1);
        }
        st.pendingFiles = left;
      } else st.pendingFiles = [];
      renderChips();
    },
  };
  function mountAddons() {
    for (const addon of composerAddons()) {
      try {
        const handle = addon.mount(el.lead, addonCtx);
        st.addons.push({ id: addon.id, handle: handle && typeof handle === 'object' ? handle : {} });
      } catch (err) { console.warn(`[worca] composer add-on "${addon.id}" failed to mount`, err); }
    }
  }
  function updateAddons() {
    if (!st.addons.length) return;
    const thread = threadSnapshot();
    for (const a of st.addons) {
      if (typeof a.handle.update !== 'function') continue;
      try { a.handle.update(thread); } catch (err) { console.warn(`[worca] composer add-on "${a.id}" update failed`, err); }
    }
  }
  async function addonsTakeSend(text) {
    for (const a of st.addons) {
      if (typeof a.handle.beforeSend !== 'function') continue;
      let r = false;
      try { r = await a.handle.beforeSend(text); } catch (err) { console.warn(`[worca] composer add-on "${a.id}" beforeSend failed`, err); }
      if (r === true) return true;
      if (r === 'keep') return 'keep';
    }
    return false;
  }
  function addonsTransform(text) {
    let out = text;
    for (const a of st.addons) {
      if (typeof a.handle.transformSend !== 'function') continue;
      try {
        const next = a.handle.transformSend(out);
        if (typeof next === 'string' && next.trim()) out = next;
      } catch (err) { console.warn(`[worca] composer add-on "${a.id}" transformSend failed`, err); }
    }
    return out;
  }
  function destroyAddons() {
    for (const a of st.addons.splice(0)) {
      if (typeof a.handle.destroy === 'function') { try { a.handle.destroy(); } catch {} }
    }
  }

  const ctx = { doc, win, fetch, now, raf, storage, st, el, confirm, chatDeps, onToolScope, openEngineSetup, openAddModel,
    make, setTip, goToPage, closePopover, menuItems, openPopover, menuItem, focusComposer, pageContext, scopeProjectKey, recheckAttached,
    guardedScope, loadCardOptions, chatDep, readStoredThread, turnBusy,
    resolveFetch, sizeInputAndSaveDraft, lineIcon, renderChips, motionOk, updateSendStop, sendMessage, settleSentElsewhere, requirementsOn, attachScope,
    dropAttached, announce, sendWs, onChatsClosed, emitWatch, orbs, storeThread, draftKeyNow, forgetDrafts, swapDraft, updateMeters, stopVoice,
    clearSentDraft, updateSuggestion, setUnread, route, syncView, syncDesign, paintTitle, threadIdNow, dropRecent, rebuildPopover,
    scheduleThreadsRefresh, setWorktrees, refreshWorktrees, setContexts, newThread, proposalHolds, revealWaiting, composerCards, updateAddons,
    showTerminal, runStore, summariseCommands, commandCardOf, renderer, refChips, fileLinks, renderFeatureMarkdown, containsNode,
    buildAttachmentPill, buildNotice, buildDivider, buildWorkflowCard, postCardJson, cardCtx, registeredCardBuilder, closedProposalLine,
    registeredRev, isProgressBlock,
    chatLists: () => cols(),
    applyPin: () => applyPin(), keepInPlace: (control, change) => keepInPlace(control, change), mcpOffOf: (off) => mcpOffOf(off), scheduleMcpRefresh: () => scheduleMcpRefresh(),
    scopedContext: (page) => scopedContext(page), applyThreadScope: (context) => applyThreadScope(context),
    applyServerScope: (scope, label) => applyServerScope(scope, label), activeEngine: () => activeEngine(),
    applyThreadPick: (thread) => applyThreadPick(thread), applyEnginePick: (pick) => applyEnginePick(pick), queueOf: (id) => queueOf(id),
    drainQueue: () => drainQueue(), pauseQueue: (id) => pauseQueue(id), renderQueue: () => renderQueue(),
    switchThread: (id) => switchThread(id), pushServerFrame: (frame) => pushServerFrame(frame), scheduleFlush: () => scheduleFlush(),
    relayoutCards: () => relayoutCards(), describedGraphShowing: () => describedGraphShowing(), applyCommandFrame: (view) => applyCommandFrame(view),
    repaintProgressCards: (how) => repaintProgressCards(how), refreshRow: (row) => refreshRow(row), updateThinking: () => updateThinking(),
    renderTranscript: () => renderTranscript(), rowOf: (id) => rowOf(id), hasSelectionInside: (entry) => hasSelectionInside(entry),
    renderAnswerFor: (id) => renderAnswerFor(id),
    revealNode: (node) => revealNode(node), switching: () => switching(), watch: (fn) => watch(fn),
    noteReplyEnded: () => scrollPin.noteReplyEnded() };
  const scrollPin = createScrollPin(ctx);
  const { noteScrollIntent, onScrollPress, updatePinFromScroll, applyPin, keepInPlace } = scrollPin;
  const { mcpOffOf, scheduleMcpRefresh, patchMcpOff, openMcpPopover } = createMcpPicker(ctx);
  const { scopedContext, applyPickedScope, setScope, setScopeFromApi, applyThreadScope, applyServerScope, resolveScopeLabel, openScopePopover } = createScopeMenu(ctx);
  const { catalogEntry, activeEngine, pickerEngine, restoreBrowserPick, applyThreadPick, ensureFirstOpen, pickAddedModel, applyEnginePick, openModelPopover } = createModelMenu(ctx);
  const queue = createQueue(ctx);
  const { queueOf, enqueueDraft, drainQueue, pauseQueue, resumeQueue, renderQueue } = queue;
  const stream = createStream(ctx);
  const { switchThread, stopElapsed, pushServerFrame, subscribe, onHello, scheduleFlush } = stream;
  const transcript = createTranscript(ctx);
  const { pruneCardEls, relayoutCards, describedGraphShowing, stopCommand, applyCommandFrame, refreshCommandCards, repaintProgressCards,
    refreshRow, updateThinking, rerenderAnswers, renderTranscript, rowOf, hasSelectionInside, renderAnswerFor } = transcript;

  const root = buildRoot();
  const focusKeep = keepFocus(el.transcriptCol, doc);
  scrollPin.listen();
  mountAddons();
  doc.addEventListener('keydown', onDocKeydown, true);
  doc.addEventListener('keydown', onChatKeys);
  doc.addEventListener('pointerdown', onDocPointerdown, true);
  const onLevelChange = () => {
    if (st.rowEls) for (const entry of st.rowEls.values()) if (entry.relevel) entry.relevel();
    if (el.fitBar) el.fitBar();
  };
  doc.addEventListener('worca:level', onLevelChange);
  win.addEventListener('resize', onWinResize);
  const onHashChange = () => { onPageChange(); if (!st.scope.pinned) scheduleMcpRefresh(); };
  win.addEventListener('hashchange', onHashChange);
  win.addEventListener('pagehide', saveDraft);
  let dockRo = null;
  let clearRo = null;
  if (typeof win.ResizeObserver === 'function') {
    dockRo = new win.ResizeObserver(onWinResize);
    dockRo.observe(el.sheet);
    dockRo.observe(el.transcriptCol);
    dockRo.observe(el.designSlot);
    clearRo = new win.ResizeObserver(paintDockClearance);
    clearRo.observe(el.chatDock);
  }
  function paintDockClearance() {
    if (st.destroyed) return;
    const h = el.chatDock.offsetHeight;
    if (h > 0) {
      el.sheet.style.setProperty('--chat-dock-h', `${h}px`);
      doc.body?.style.setProperty('--ask-side-dock-h', `${h}px`);
      applyPin();
    }
  }

  st.moments = mountMomentTrack({ doc, win, host: el.convo, scroller: el.transcript, column: el.transcriptCol, dock: el.chatDock,
    rows: momentRows, rowEl: (id) => onPage(st.rowEls?.get(id)?.el), cardEl: (id) => onPage(st.cardEls?.get(id)?.el),
    live: () => st.model?.live() || null, busy: () => !!st.model?.inFlight(), reveal: revealMoment, now, raf });
  st.topLine = mountTopLine({ doc, win, scroller: el.transcript, column: el.transcriptCol, page: el.page,
    turns: () => turnsOf(st.model?.messages() || []), rowEl: (id) => onPage(st.rowEls?.get(id)?.el), reveal: revealMoment, raf, motionOk,
    measureCards: scrollPin.measureCards, paintJump: scrollPin.paintJump, switching });
  function messageSurface(target) {
    if (!target || typeof target.closest !== 'function' || !el.transcript.contains(target)) return null;
    const go = target.closest('.msg-line-go');
    if (go) {
      const row = rowOf(st.topLine?.shownId());
      return row ? { row, surface: go } : null;
    }
    const surface = target.closest('.ask-user-bubble, .ask-msg-assistant');
    const wrap = surface && surface.closest('.ask-msg-user, .ask-msg-assistant');
    if (!wrap || !st.rowEls) return null;
    for (const [id, entry] of st.rowEls) {
      if (entry.el !== wrap) continue;
      const row = rowOf(id);
      return row ? { row, surface } : null;
    }
    return null;
  }
  st.messageTime = mountMessageTime({ doc, win, scroller: el.transcript, column: el.transcriptCol, page: el.page, now,
    rowFor: messageSurface, isLive: (row) => st.model?.live()?.messageId === row.id,
    blocked: () => dialogUp() || modalUp() || !!st.popover || historyOverlayOpen() || !!st.moments?.cardOpen() || !!st.widgets?.sheetOpen?.()
      || !!doc.querySelector('.wfv-menu, .group-picker') });
  watch((kind) => {
    if (kind !== 'thread') return;
    st.topLine.reset();
    st.messageTime.reset();
    st.topLine.refresh({ instant: true });
  });
  st.moments.el.addEventListener('wheel', (e) => {
    if (e.ctrlKey) return;
    noteScrollIntent();
    el.transcript.scrollTop += e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.transcript.clientHeight : 1);
  }, { passive: true });

  const widgetsCtx = {
    doc, win, runReads,
    threadId: () => threadIdNow(),
    view: () => el.page.dataset.view,
    host: () => st.host,
    chatsPushWidth: () => (historyOpen() && !overlayMode() ? el.history.getBoundingClientRect().width : 0),
    watch: (fn) => watch(fn),
    announce: (text) => announce(text),
    attachment: (id) => {
      const a = (st.model ? st.model.attachments() : []).find((x) => x && x.id === id);
      return a ? { id: a.id, name: a.name, bytes: a.bytes, kind: a.kind, mime: a.mime } : null;
    },
    revealCard: (cardId) => revealCard(cardId),
    revealQuestion: (ref) => revealQuestion(ref),
    revealNode: (node) => revealNode(node),
    closeChats: () => { if (historyOverlayOpen()) setHistoryOpen(false, { persist: false }); },
  };
  st.widgets = chatWidgets ? chatWidgets.mount({ page: el.page, column: el.widgets, scrim: el.widgetsScrim || null,
    chip: el.widgetsChip || null, head: el.widgetsHead || null, strip: el.liveStrip || null, live: el.headLive || null,
    agents: el.agentsLine || null }, widgetsCtx) : null;

  function destroy() {
    if (st.destroyed) return;
    st.destroyed = true;
    watchers.clear();
    closePopover({ focusTrigger: false });
    if (el.hash) el.hash.close();
    for (const off of st.attachOffs.splice(0)) { try { off(); } catch {} }
    if (st.threadsRefresh) { clearTimeout(st.threadsRefresh); st.threadsRefresh = null; }
    stream.destroy();
    orbs.destroy();
    doc.removeEventListener('keydown', onDocKeydown, true);
    doc.removeEventListener('keydown', onChatKeys);
    for (const c of cols()) c.destroy();
    sideCol = null;
    dockCol = null;
    doc.removeEventListener('pointerdown', onDocPointerdown, true);
    doc.removeEventListener('worca:level', onLevelChange);
    focusKeep.destroy();
    scrollPin.destroy();
    win.removeEventListener('resize', onWinResize);
    win.removeEventListener('hashchange', onHashChange);
    win.removeEventListener('pagehide', saveDraft);
    if (st.moments) st.moments.destroy();
    st.topLine?.destroy();
    st.messageTime?.destroy();
    clearMomentHit();
    st.widgets?.destroy();
    st.widgets = null;
    if (dockRo) { dockRo.disconnect(); dockRo = null; }
    if (clearRo) { clearRo.disconnect(); clearRo = null; }
    if (el.scopeRo) { el.scopeRo.disconnect(); el.scopeRo = null; }
    transcript.destroy();
    refChips.destroy();
    fileLinks.destroy();
    pruneCardEls();
    destroyAddons();
    queue.destroy();
    clearTimeout(st.voiceLongPress);
    if (st.voice) { const v = st.voice; st.voice = null; Promise.resolve(v.destroy()).catch(() => {}); }
    root.remove();
  }

  function watch(fn) {
    if (typeof fn !== 'function' || st.destroyed) return () => {};
    watchers.add(fn);
    return () => { watchers.delete(fn); };
  }
  function switching() { return typeof st.wantThread === 'string' && st.wantThread !== st.threadId; }
  function contextSnapshot() {
    if (isNewChat() || switching()) return null;
    const d = contextData();
    return { threadId: threadIdNow(), ctx: d.ctx, win: d.win, turns: d.turns, pct: ctxPercent(d.ctx, d.win), level: ctxLevel(d.ctx, d.win),
      contexts: d.contexts.slice(), agents: d.agents, worktrees: d.worktrees.slice(), showAgents: d.showAgents, showWorktrees: d.showWorktrees };
  }
  function threadFacts() {
    if (isNewChat() || switching()) return null;
    const entry = catalogEntry(st.picker.model);
    return { threadId: threadIdNow(), engineLabel: engineLabel(pickerEngine()) || '', modelLabel: (entry ? entry.label : st.picker.model) || '' };
  }
  function runningCommands() {
    const out = [];
    if (switching()) return out;
    for (const [blockId, h] of st.commands) {
      const v = h && h.view;
      if (!v || v.status !== 'running') continue;
      const card = commandCardOf.get(h) || {};
      out.push({ blockId, sessionId: v.sessionId || card.sessionId || null, command: v.command || card.command || '',
        startedAt: v.startedAt || null, runBy: v.runBy || null });
    }
    return out;
  }
  const contextActions = Object.freeze({ openTopic: goToPage, removeWorktree: deleteWorktree, copyPath, refresh: refreshWorktrees });

  return Object.freeze({
    root,
    open: openPage,
    close: closePage,
    isOpen: () => st.open,
    threadId: () => (typeof st.wantThread === 'string' ? st.wantThread : st.threadId) || null,
    scope: () => ({ pinned: !!st.scope?.pinned, projectKey: st.scope?.projectKey || null, workspaceId: st.scope?.workspaceId || null }),
    setHistoryOpen: (open, opts) => setHistoryOpen(open, opts),
    unreadThreadId: () => (st.unread ? st.unreadThread : null),
    contextChanged: () => onHashChange(),
    pageChanged: () => onPageChange(),
    setDesign(threadId, designId) {
      if (st.destroyed || !threadId || st.threadId !== threadId) return;
      if (typeof designId === 'string' && designId) { void refreshDesign(threadId); return; }
      ++st.designGen;
      if (designChat && designChat.enabled?.() !== false) { try { designChat.syncTabs?.(threadId, [], { cleared: true }); } catch {} }
      syncDesign({ id: threadId, designId: null });
    },
    focusDesign: (threadId, designId) => focusDesign(threadId, designId),
    refreshDesign: (threadId) => refreshDesign(threadId),
    designChatLoading: (id) => typeof id === 'string' && !!id && st.threadId !== id && !!(sideCol?.hasDesign(id) || dockCol?.hasDesign(id)),
    refreshChatFlags() { for (const c of cols()) c.refreshFlags(); },
    setHost,
    host: () => st.host,
    runsChanged: () => { for (const c of cols()) c.runsChanged(); },
    focusSideList() {
      revealSideList();
      if (sideCol && !sideCol.focusList()) { try { sideChatsHost.focus({ preventScroll: true }); } catch {} }
    },
    appendToComposer,
    addFiles: (files) => addFiles(files),
    setQuote,
    sendQuoted,
    pushServerFrame,
    refreshCommandCards,
    setSuggestionsOn: (on) => { st.suggestionsOff = on === false; updateSuggestion(); },
    refreshAnswers: () => rerenderAnswers(),
    pickAddedModel,
    onHello,
    ownsKey,
    setScope: (scope) => setScopeFromApi(scope),
    revealCard,
    optionsChanged: () => { st.cardOptions = null; },
    contextSnapshot,
    contextActions,
    threadFacts,
    runningCommands,
    stopCommand,
    watch,
    destroy,
  });
}
