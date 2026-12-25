// ui/public/ask-panel.mjs — the Chat page (worca Chat P1; once the Ask Worca floating sheet, spec §10). One
// factory, everything in the closure: the module is evaluated once per test
// file even though app.js is re-imported with a cache-buster, so module scope
// holds no state. All markup is built with DOM APIs and textContent — no
// innerHTML for content anywhere in this file (the markdown renderer owns the
// only sanitized-HTML path). The parts that keep state of their own live in chat/ and
// share one ctx (see "the parts that keep state of their own"): scroll-pin, mcp-picker,
// scope-menu, model-menu, queue, stream and transcript.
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
import { mountMomentTrack, momentKeyAction } from './chat/moments.mjs';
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
import { appendDraftText, buildQuoteChip, checkMark, iconButton, sizeInput } from './ask/composer-parts.mjs';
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

/** The composer's resting placeholder; an add-on's setPlaceholder(null) comes back to it (worca Chat CONTRACT §2). */
const INPUT_PLACEHOLDER = 'Ask about any run, agent, or project…';

const ICONS = {
  plus: 'M12 5v14M5 12h14',
  chevronDown: 'M6 9l6 6 6-6',
  send: 'M12 19V5M6 11l6-6 6 6',
  down: 'M12 5v14M6 13l6 6 6-6',
  mic: ['M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z', 'M19 11a7 7 0 0 1-14 0', 'M12 18v3'],
  voiceTalk: ['M7.9 20A9 9 0 1 0 4 16.1L2 22z', 'M8 10h8M8 14h5'],           // chat bubble with text lines: speak in, read the reply
  voiceHandsFree: ['M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4'],               // waveform: a live conversation
  pin: ['M12 17v5', 'M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z'],
  search: ['M5 11a6 6 0 1 0 12 0a6 6 0 1 0-12 0', 'M20 20l-4.5-4.5'],    // the Workflows Library's search glyph
  expand: ['M14 4h6v6', 'M10 20H4v-6', 'M20 4l-6.5 6.5', 'M4 20l6.5-6.5'],      // Open in Chat (the side column's head)
  sideHide: ['M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z', 'M15 4v16', 'M8 10l2 2-2 2'],   // Hide chat
  requirements: ['M8 4h8l3 3v13H5V4h3', 'M9 11h6M9 15h4', 'M9 4v2h6V4'],      // Pull from Requirements (the sidebar's Requirements glyph)
  layers: ['M12 3l9 4.5-9 4.5-9-4.5z', 'M3 12l9 4.5 9-4.5', 'M3 16.5l9 4.5 9-4.5'],   // Sets for this chat
};
// One icon per voice mode; the mic button and the ▾ menu both draw from this.
const VOICE_MODE_ICONS = { dictate: ICONS.mic, talk: ICONS.voiceTalk, handsfree: ICONS.voiceHandsFree };

// The context window's details (popover and the tool panel Overview) come from one renderer (issue 1064, D4).
export { groupContexts, fmtElapsed } from './ask-context-view.mjs';
export function fmtAgents(n) {
  return Number.isFinite(n) && n > 0 ? `${n} agent${n === 1 ? '' : 's'}` : null;
}

/** When a chat was started: relative while it is recent, a short date once it is older than a month. null for a missing or
 *  unreadable stamp, so threadMeter leaves the date out. Callers pass the injected now(). */
export const fmtStarted = (iso, now = Date.now()) => relTime(iso, { now, empty: null });

/**
 * Where the chip picker's panel sits inside the sheet (sheet-relative px, from
 * sheet-relative chip edges). Every other .ask-pop is CSS-anchored (the header
 * corner, or the composer box's inset — style.css --ask-col-inset); a band chip
 * sits wherever the transcript scrolled it, and .ask-sheet
 * clips (overflow:hidden), so a downward-only anchor chops the menu's Effort row
 * off with no way to reach it. Prefer the space under the chip, flip above it
 * when the menu would not fit, and clamp into the sheet when neither side has
 * room — .ask-pop-chip's own max-height/overflow-y makes the rest reachable.
 * A sheetH of 0 (jsdom measures nothing) skips the clamp: no fake geometry.
 */
export function chipPickerTop({ top, bottom, panelH, sheetH, gap = 6 }) {
  const below = bottom + gap;
  const above = top - gap - panelH;
  let t = (below + panelH <= sheetH - gap) || above < gap ? below : above;
  if (sheetH > 0 && t + panelH > sheetH - gap) t = sheetH - panelH - gap;
  return Math.max(0, t);
}

const THREADS_REFRESH_MS = 250;
/** How long revealCard waits for a card whose frame has not been painted yet (plan 02 C7, 02-4). */
const REVEAL_WAIT_MS = 5000;
/** The History column (worca Chat P1): the user's open/closed choice (open by default), and the width
 *  below which it is an overlay with a scrim (style.css @media (max-width:1099px)). */
const HISTORY_KEY = 'worca-cc.chat.history';
const HISTORY_OVERLAY_BELOW = 1100;

export function createAskPanel({ doc, win, fetch, sendWs, confirm, getPageContext, openNewPipeline, openComposer = null, showTerminal = () => {}, openEngineSetup = null, openAddModel = null, loadMarkdown, hljsLoader, storage, raf, now, runStore = null, createVoice = null, voiceLongPressMs = 500, chatDeps = null, onRoute = null, onUnread = null, composerActions = null, summariseCommands = () => true, getPageChips = () => [], getPageScope = () => null, sideActions = null, onToolScope = () => {}, onChatsClosed = () => {}, designChat = null, chatWidgets = null }) {
  const st = {
    open: false,
    threadId: null,
    designThread: null,       // the design chat whose dock the design slot shows (syncDesign), else null
    designId: null,           // the design the slot shows (the chat's active design; a chat can hold several)
    designs: [],              // the chat's designs {id, title, kind}, oldest first: the head's switch lists them
    designGen: 0,             // a design refresh's ticket: only the newest answer paints (refreshDesign, loadThread)
    loadGen: 0,               // a chat load's ticket: every load, new chat and send that makes one bumps it, and only the newest load paints
    designMount: 0,           // a ticket per mount: a replaced studio's late setComposer is ignored
    focusChains: new Map(),   // chat id → its focus PATCH chain in flight (focusDesign): { want, refresh, promise }
    listDesigns: false,       // View › Show › Designs is on: the chats list holds only chats with a design (onDesignsView)
    ext: null,                // the composer's extension (setComposerExt): a view's own controls (a design chat's)
    lentTips: [],             // [{btn, title}]: the ext's buttons whose title became a tip while lent (setComposerExt gives it back)
    model: null,              // createThreadModel for the active thread (Task 4+)
    picker: null,             // { model, effort } the next message runs on; the model menu (chat/model-menu.mjs) sets it as it is made
    // #397: the thread's project/workspace scope. pinned:false = No project: no page target rides along (CONTRACT §4).
    // label caches the display name once resolved.
    scope: { pinned: false, projectKey: null, workspaceId: null, label: null },
    scopeHeld: null,          // S39: the thread id whose scope PATCH a running reply refused; the next send carries it
    leftOut: new Set(),       // Ask worca beside the page: the page chips the person left out (ids on screen only)
    pageChipsSig: null,       // what the chip row shows now: a repaint that changes nothing keeps the row (and its focus)
    host: 'page',             // Ask worca beside the page: who shows the chat page — the Chat section or the side column ('dock')
    scopeFollowsPage: true,   // a new chat's scope follows the page in the side column until a pick in the pill or a send (L3)
    recent: [],               // the newest chats by activity (the side column's empty state shows 3)
    recentSig: null,          // the recent chats now on screen: a repaint that changes nothing keeps the rows (and their focus)
    recentFrom: null,         // the Chats column's list they last came from (onThreads): a repaint of the same list changes nothing
    recentGen: 0,             // the newest recent-rows answer wins (loadRecent; the column's own list bumps it too)
    recentStale: false,       // the Chat page skipped an apart fetch: the side column asks when it shows the chat page
    fitW: null,               // the composer field's width when a resize last fitted it (the side column slides in from 0px)
    sideSig: null,            // the side empty state's suggestions now on screen
    popover: null,           // {panel, trigger, onClose, build, refreshOn, refresh}
    contexts: [],             // the open chat's topics (thread.contexts), shown in the context popover
    threadsRefresh: null,     // the debounce timer behind the History popover's ask-run-status refetch
    worktrees: [],            // P4 §10: the chat's open worktrees (snapshot-fed)
    // MCP registry §9.4: the chat's picker choices (held here, sent with every message, PATCHed between turns),
    // the last POST /api/ask/mcp-preview body and whether it failed; gen drops a stale response, render repaints
    // an open picker, saving chains the PATCHes so they land in toggle order.
    mcp: { off: { sets: [], members: [] }, preview: null, failed: false, gen: 0, queued: false, render: null, saving: Promise.resolve() },
    commands: new Map(),      // blockId → command card handle (ask-command-card.mjs)
    moments: null,         // the moment track beside the conversation (chat/moments.mjs)
    widgets: null,         // the chat's widgets beside the conversation (chatWidgets.mount, chat/widgets-column.mjs)
    revealCard: null,      // { id, at } a card revealCard waits for until a flush paints it (02-4); a newer call replaces it
    momentHit: null,       // { el, timer } while a jump's target wears its ring
    pinned: true,
    leftAt: null,          // #958: { threadId, top, pinned } recorded when the page hides; read on the next show
    restoreTop: null,      // #958: a scrollTop the next applyPin() writes back (a same-chat return, unpinned)
    scrollSeen: null,      // #958: the transcript's last known scrollTop (its last scroll event or our last write), so
                           // a reader's scroll reads as up or down; null = unknown (the page hid), today's rule applies
    wantThread: undefined,    // the chat the page shows or is loading: an id, null = home (a new chat), undefined = none yet
    threadLoad: null,         // the last switchThread's load (a promise): Pinpoint's send waits on a chat still loading
    unread: false,            // what onUnread was last told (the Chat row's dot)
    historyStale: true,       // the History rows need a fetch at the next show (a refresh frame landed while hidden)
    historyAsPush: false,     // the column was opened as a push column: narrowing the window below 1100px closes it
    unreadThread: null,       // the chat whose reply lit the dot — the most recent one (chat/chat-route.mjs opens it from the Chat row)
    askedIn: new Set(),       // chats this tab sent a message in: only their replies (and the open chat's) light the dot
    pendingFiles: [],
    quote: null,          // Pinpoint (#669): {text, src?, code?} sent above the next message as a blockquote
    sending: false,
    subscribedFor: null,
    destroyed: false,
    voice: null,              // the voice controller (ask-voice.mjs), made on first mic use — docs/speech.md
    // A voice merge (docs/speech.md): the last voice send the server took ({threadId, userMessageId}), and the one-shot
    // fields the next draft takes: voiceDraft (the send came from voice), voiceSupersedes (the message it replaces),
    // voiceSendId (the controller's id for it: its 202 tells the controller which server turn answers it).
    voiceSent: null, voiceDraft: false, voiceSupersedes: null, voiceSendId: null,
    voiceLongPress: null,     // the mic's long-press timer
    voiceSwallowClick: false, // the click that ends a long-press must not also start dictation
    voiceNote: '',            // the voice state the input's placeholder shows ('' = voice off or failed): see updateSuggestion
    voiceSaid: 'off',         // the last voice state painted: each state is announced once, when it changes
    rowEls: null,
    seenRows: new Set(),      // #959: message ids this page has shown, in ANY chat (ids are unique): only a row never shown rises — see renderTranscript
    cardEls: null,
    cardOptions: null,
    answerPending: null,
    runPoked: false,
    addons: [],               // worca Chat CONTRACT §2: the mounted composer add-ons, [{ id, handle }] in registration order
    queues: new Map(),        // threadId → {items:[{key,text,quote,files}], paused, draining}: messages sent while a reply ran
    stopBy: null,             // who asked the live turn to stop: 'button' pauses the queue, 'voice' (barge-in) lets it send
    stopAfterSend: false,     // voice asked to stop while the send POST was out: stop that turn as soon as the 202 lands
    echo: null,               // the composer's send while its POST is out: {sendId, quoted, requirements, cleared}; its echo clears the composer
    hist: { idx: -1, draft: '' },   // ArrowUp history walk: idx into historyEntries(), -1 = not walking; the draft it replaced
    draftFor: undefined,      // whose draft the composer holds: a chat id or NEW_CHAT; null = nobody's (its chat's drafts were forgotten); undefined = no chat shown yet
    draftSwapping: false,     // swapDraft() is loading another draft: nothing is saved meanwhile
    basePlaceholder: INPUT_PLACEHOLDER,   // the add-ons' placeholder (addonCtx.setPlaceholder); a suggestion shows only over the default
    suggestion: null,         // the suggestion on screen ({messageId, text}) — what Tab accepts
    suggestDismissed: null,   // the reply id whose suggestion the user typed over (or accepted): never shown again
    attachOffs: [],           // unsubscribe functions of the Requirements attach (store, flag, button)
  };
  const el = {}; // element refs, filled by the builders
  const watchers = new Set();          // watch(): the tool panel Overview's listeners (issue 1064)
  const commandCardOf = new WeakMap();  // a command card handle → its block's card (session id, command)
  function emitWatch(kind) {
    for (const fn of [...watchers]) { try { fn(kind); } catch { /* a listener's own trouble */ } }
  }
  const renderer = createMarkdownRenderer({ doc, load: loadMarkdown, hljsLoader });
  // Requirements attach: ONE store for the composer on screen (it mirrors the `el.input` draft). It keeps nothing
  // itself: the features are part of each chat's draft (drafts below), loaded here as the chat changes.
  const attachStore = createAttachStore({ storage: null, key: 'worca-cc.attach.chat' });
  const attachFetch = jsonFetcher((...a) => fetch(...a));
  // One composer, one draft per chat and one for New chat: swapDraft() moves it, saveDraft() keeps it (storage).
  const drafts = createComposerDrafts({ storage, now });
  const goneChats = new Set();   // chats whose drafts were forgotten (an id is never used again)
  let allGone = 0;               // …and how often every chat's were
  /** revalidate() and the sent card hand their body over as a JSON string; the fetcher takes the object. */
  const resolveFetch = (url, opts = {}) => attachFetch(url, { method: opts.method, body: typeof opts.body === 'string' ? JSON.parse(opts.body) : opts.body });
  // Answer chips (ask-ref-chips.mjs): the PRs, issues, work items, runs and chats an answer names. The run chips follow
  // the run store like the run cards; lookups go out once an answer is done (renderAnswerPiece).
  const refChips = createRefChips({ doc, fetch, runStore, now, root: () => el.transcript || null, visible: () => st.open });
  // File links (issue 1064 §2): paths an answer names that exist in the chat's root open a Files tab of the tool panel.
  // Off with the "Open chat links in the panel" setting (chatDeps.linksInPanel), and not before the host has read it
  // (chatDeps.linksRead, issue 1064 D2): someone with the setting off never sends a resolve POST.
  const fileLinks = createFileLinks({ doc, fetch, now, threadId: () => st.threadId || null, root: () => el.transcript || null,
    enabled: () => chatDep('linksInPanel') !== false && chatDep('linksRead') !== false, onOpen: (t) => chatDep('openFileLink', t),
    webHint: (href) => chatDep('linkHint', href) ?? null });
  const orbs = createDotOrbs({ doc, win });   // the live turn's orb (ensureThinking), the Workflows chat's dot sphere

  // ---- storage --------------------------------------------------------------
  function readStoredThread() { try { return storage.getItem('worca-cc.ask.thread') || null; } catch { return null; } }
  function storeThread(id) {
    try {
      if (id) storage.setItem('worca-cc.ask.thread', id);
      else storage.removeItem('worca-cc.ask.thread');
    } catch { /* ignore */ }
  }

  /** The composer's text changed: size its box and keep the draft. Bound to the input event; every write from code (the
   *  clear after a send, appendToComposer) must call it too. */
  function fitInput() {
    sizeInput(el.input);
    saveDraft();
  }

  // ---- drafts (text, features, files and quote, per chat) ---------------------
  /** The key of the chat on screen, or loading (NEW_CHAT on the home). */
  function draftKeyNow() {
    return typeof st.wantThread === 'string' ? st.wantThread : st.threadId || NEW_CHAT;
  }
  /** What the composer holds becomes its owner's draft (an empty composer removes it). During a history walk the
   *  draft is the one the walk replaced, never the old message on screen. */
  function saveDraft() {
    if (st.draftSwapping || st.draftFor == null) return;
    drafts.put(st.draftFor, { text: st.hist.idx >= 0 ? st.hist.draft : el.input.value, features: attachStore.get(), files: st.pendingFiles, quote: st.quote });
  }
  /** Home without newThread (the first chat shown, a home never left): New chat's draft, in its features' scope. */
  function showHomeDraft() {
    if (st.draftFor === NEW_CHAT) return;
    swapDraft(NEW_CHAT);
    carryAttachedScope();
  }
  /** Chats that are gone (`ids`; null = every chat, New chat is none) lose their drafts. The composer of one of them
   *  belongs to nobody from here, so the switch away never writes it back. */
  function forgetDrafts(ids) {
    if (ids) for (const id of ids) goneChats.add(id); else allGone += 1;
    if (ids ? ids.includes(st.draftFor) : st.draftFor !== NEW_CHAT && !!st.draftFor) st.draftFor = null;
    drafts.dropMany(ids);
  }
  /** The composer moves to `nextKey`'s draft (a chat id, NEW_CHAT, or null): the outgoing one is saved, the incoming
   *  one shown. Called where the chat changes, never by a resync of the chat on screen. It fires no input event. */
  function swapDraft(nextKey) {
    if (nextKey === st.draftFor) return;
    // The first chat shown adds what was written to the composer before it (an append to the hidden page) to its draft.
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
    fitInput();
    renderChips();
    paintAttached();
    updateSendStop();
  }

  // ---- tiny DOM helpers -----------------------------------------------------
  function make(tag, className, text) {
    const n = doc.createElement(tag);
    if (className) n.className = className;
    if (text != null) n.textContent = text;
    return n;
  }
  /** Path data (ICONS) drawn in the panel's own weight. */
  function lineIcon(d, size = 17, stroke = 1.9) { return strokeSvg(doc, d, { size, stroke }); }
  /** The compact composer row's styled tooltip (composer-bar.css draws `data-tip`): it replaces the native `title`,
   *  and never touches the accessible name. */
  function setTip(btn, text) {
    btn.dataset.tip = text;
    btn.removeAttribute('title');
  }
  /** The History toggle's glyph: a page with a folded corner and lines of text (the saved chats). */
  function historyIcon() {
    return lineIcon(['M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z', 'M14 3v4a1 1 0 0 0 1 1h4',
      'M9 9h2', 'M9 13h6', 'M9 17h6'], 20, 1.5);
  }

  // ---- shell: the Chat page (worca Chat P1, CONTRACT §1) ---------------------
  // div.chat-page = the history column · its overlay scrim · the conversation column (head · home with the hero
  // slot · transcript · dock) · the widgets column and its scrim. The composer is ONE element that syncView() moves
  // between the hero slot (home) and the dock (thread).
  function buildRoot() {
    const page = make('div', 'chat-page');
    page.setAttribute('data-chat-page', '');
    page.dataset.view = 'home';
    page.dataset.fresh = 'yes';   // a new chat until syncView says otherwise (the head's New chat hides on it)
    page.dataset.host = 'page';
    page.dataset.widgets = 'none';   // column | chip | none: the chat's widgets (chat/widgets-column.mjs, plan 02 C10)
    st.historyAsPush = initialHistoryOpen();          // never below 1100px: there a load starts closed
    page.dataset.history = st.historyAsPush ? 'open' : 'closed';

    el.history = buildHistory();
    page.appendChild(el.history);
    el.scrim = make('div', 'chat-scrim');
    el.scrim.setAttribute('data-chat-scrim', '');
    el.scrim.hidden = true;
    el.scrim.addEventListener('click', () => {
      setHistoryOpen(false, { persist: false });
      try { historyToggle().focus(); } catch { /* detached */ }   // as Escape does
    });
    page.appendChild(el.scrim);

    const convo = make('div', 'chat-convo');
    el.convo = convo;
    const head = make('header', 'chat-head');
    el.head = head;                                   // mountChats adds the head's New chat + and meter
    const threadsBtn = iconButton(doc, 'btn btn-quiet btn-icon chat-head-btn chat-history-toggle', 'History', historyIcon(), () => toggleHistory());
    threadsBtn.setAttribute('data-ask-threads-btn', '');
    threadsBtn.setAttribute('aria-controls', 'chat-history');
    el.historyBtn = threadsBtn;
    head.appendChild(threadsBtn);
    el.title = make('div', 'ask-title', 'New chat');
    head.appendChild(el.title);
    // A design chat's facts beside its title (its kind, its ⋯): designChat.mount fills it, one head row for the chat.
    el.headSlot = make('span', 'chat-head-design');
    el.headSlot.hidden = true;
    head.appendChild(el.headSlot);
    head.appendChild(make('span', 'chat-head-spacer'));
    // Ask worca beside the page: the side column's head (style.css shows it only there) — the chat's title opens the
    // chats menu (the Chats column as a dropdown), then New chat, Open in Chat and Hide chat (chat/chat-page.mjs sideActions).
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
    el.sideEmpty = buildSideEmpty();                   // the side column's home (style.css: the column only)
    convo.appendChild(el.sideEmpty);

    el.transcript = make('div', 'ask-transcript');
    el.transcript.setAttribute('data-ask-scroll', '');
    el.transcript.addEventListener('scroll', updatePinFromScroll);
    el.transcript.addEventListener('wheel', noteScrollIntent, { passive: true });
    el.transcript.addEventListener('touchmove', noteScrollIntent, { passive: true });
    el.transcript.addEventListener('pointerdown', onScrollPress, true);   // capture: a card's stopPropagation cannot hide it
    // The transcript is only the scrollport; every row lands in this column, which style.css caps
    // (--ask-col-max) and centres. Scroll/pin logic keeps reading el.transcript.
    el.transcriptCol = make('div', 'ask-transcript-col');
    el.transcript.appendChild(el.transcriptCol);
    convo.appendChild(el.transcript);
    // Design (docs/design.md, "In the chat"): app.js mounts a chat's design here (designChat.mount). In a chat with a
    // design the slot moves to the end of the transcript (placeDesignSlot): the plan, the build's questions and feed
    // follow the chat's last message and scroll with it. Any other chat leaves it hidden beside the transcript.
    el.designSlot = make('div', 'chat-design');
    el.designSlot.setAttribute('data-chat-design', '');
    el.designSlot.hidden = true;
    convo.appendChild(el.designSlot);

    el.chatDock = make('div', 'chat-dock');
    el.chatDock.setAttribute('data-chat-dock', '');
    convo.appendChild(el.chatDock);
    el.composer = buildComposer();
    el.heroSlot.appendChild(el.composer);              // a new chat starts on home; syncView() moves it

    el.live = make('div', 'sr-only');
    el.live.setAttribute('aria-live', 'polite');
    convo.appendChild(el.live);

    el.jump = make('button', 'ask-jump');
    el.jump.type = 'button';
    el.jump.appendChild(lineIcon(ICONS.down, 12, 2.2));
    el.jump.appendChild(make('span', null, 'Jump to latest'));
    el.jump.hidden = true;
    el.jump.addEventListener('click', jumpToLatest);
    el.chatDock.appendChild(el.jump);                  // rides the dock's top edge, however tall the draft grows (style.css)
    convo.appendChild(buildDropTarget(convo));
    page.appendChild(convo);

    // The chat's widgets (plan 02 C7): a column beside the conversation, last on the page. Empty, and hidden
    // by its part (chat/chat-widgets.css), until the column module paints it.
    el.widgets = make('aside', 'chat-widgets');
    el.widgets.id = 'chat-widgets';
    el.widgets.setAttribute('data-chat-widgets', '');
    el.widgets.setAttribute('aria-label', 'Widgets');
    page.appendChild(el.widgets);
    // 02-3: the sheet's scrim. Where the column has no room the same aside opens over the page as a sheet; a press here
    // closes it (chat/widgets-column.mjs shows and hides it).
    el.widgetsScrim = make('div', 'chat-widgets-scrim');
    el.widgetsScrim.hidden = true;
    page.appendChild(el.widgetsScrim);

    el.sheet = convo;         // the popover host outside the composer — the floating sheet's role, its name kept
    el.page = page;
    paintHistory();
    mountChats();
    return page;
  }

  // The type tables, caps and early checks (#398, D16) live in attach-files.mjs, shared with the Workflows chat
  // dock. The server re-validates everything; these are just early clear messages. The run card's extras use this too.
  function bytesToBase64(bytes) { return attachBase64(bytes, (s) => win.btoa(s)); }

  function setComposerMsg(text) {
    el.composerMsg.textContent = text || '';
    el.composerMsg.hidden = !text;
  }

  function renderChips() {
    el.chips.replaceChildren();
    el.chips.hidden = !st.pendingFiles.length && !st.quote;
    // Pinpoint (#669): the quote the next message carries, above the attachments.
    if (st.quote) el.chips.appendChild(buildQuoteChip(doc, st.quote, () => { setQuote(null); focusComposer(); }));
    for (const f of st.pendingFiles) {
      const chip = make('span', 'ask-chip');
      if (f.attKind === 'image' && f.dataBase64) {
        // #398: composer thumbnail straight from the bytes just read — no
        // object-URL lifecycle to manage, the chip owns its data URI.
        const img = doc.createElement('img');
        img.className = 'ask-chip-thumb';
        img.alt = f.name;
        img.src = `data:${f.mime};base64,${f.dataBase64}`;
        chip.appendChild(img);
      }
      const nameEl = make('span', 'ask-chip-name', f.name);
      nameEl.title = `${f.name} · ${fmtBytes(f.bytes) || '0 B'}`;   // New run's tooltip, same formatter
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

  /** Set (or clear, with null) the quote the next message carries. */
  function setQuote(q) {
    if (st.destroyed) return false;
    const text = q && typeof q.text === 'string' ? q.text.trim() : '';
    st.quote = text ? { text, ...(q.src ? { src: String(q.src) } : {}), ...(q.code ? { code: true } : {}) } : null;
    renderChips();
    return !!st.quote;
  }

  /**
   * Pinpoint's chat actions (Disagree, Use this, Go deeper): quote `quote` and send `text` at once. A draft already in
   * the composer is never sent along — the quote and the text are added to it instead and wait for the user.
   */
  function sendQuoted({ quote, text }) {
    const add = String(text ?? '').trim();
    if (!add || st.destroyed) return false;
    setQuote(quote);
    if (el.input.value.trim() || (st.model && st.model.live())) { appendToComposer(add); return false; }
    el.input.value = add;
    fitInput();
    // Ask worca beside the page: the side column's first show is still loading the stored chat — send once it is there
    // (sendMessage refuses while a chat loads, and the old route to Chat never waited on one).
    const loading = typeof st.wantThread === 'string' && st.wantThread !== st.threadId ? st.threadLoad : null;
    const owner = st.draftFor;
    // The person moved on while it loaded: the text waits in its chat's draft, and the chat now shown sends nothing.
    (loading ? loading.catch(() => null) : Promise.resolve()).then(() => st.draftFor === owner && sendMessage()).catch(() => false).then((ok) => { if (!ok) focusComposer(); });
    return true;
  }

  async function addFiles(fileList) {
    // A file belongs to the draft it was added to, even when the chat changes while it is read.
    const owner = st.draftFor;
    const here = () => !owner || st.draftFor === owner;
    const held = () => (here() ? st.pendingFiles : drafts.get(owner).files);
    const wipes = allGone;
    const gone = () => goneChats.has(owner) || (wipes !== allGone && !!owner && owner !== NEW_CHAT);
    for (const f of [...(fileList || [])]) {
      // Type, D16 (a Codex chat refuses PDFs), size, count, message total — in that order, with those messages.
      // A re-pick replaces its earlier chip: the same file, or one of that name the browser can no longer read (edited on disk).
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
      if (gone()) return;                        // its chat was deleted during the read: no draft takes the file
      // The shown name is fixed here, against the chips held now: a replaced chip's name stays, a new file gets a free one.
      const replaced = held().filter((p) => p === target || sameFile(p, f));
      const rest = held().filter((p) => !replaced.includes(p));
      const name = replaced.length ? replaced[0].name : addedExtrasName(rest.map((p) => p.name), v.name);
      const item = { name, pickedName: f.name, file: f, bytes: f.size, lastModified: f.lastModified, dataBase64, attKind: v.attKind, mime: v.mime };
      // A re-pick keeps its chip's place: the new item takes the first replaced chip's index, the other replaced ones go.
      const at = replaced.length ? held().indexOf(replaced[0]) : -1;
      const files = at === -1 ? [...rest, item] : [...held().slice(0, at).filter((p) => !replaced.includes(p)), item,
        ...held().slice(at + 1).filter((p) => !replaced.includes(p))];
      if (here()) st.pendingFiles = files;
      else drafts.put(owner, { ...drafts.get(owner), files });
    }
    renderChips();
  }

  // Drag-and-drop and paste feed the same addFiles() as the "+" button: no
  // validation of their own. Only drags that carry files are touched (carriesFiles,
  // attach-files.mjs), so text and element drags (widgets-input.mjs list reordering) keep their defaults.

  /**
   * The whole sheet is the drop target. dragenter/dragleave fire on every child
   * crossed (enter on the new child lands before leave on the old one), so a
   * depth counter — not the event target — decides when the pointer really left;
   * drop and dragend reset it outright.
   */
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

  // Pasted files (attach-files.mjs): a unique "pasted-<timestamp>.<ext>" for the browser's generic
  // "image.png" (createPasteNamer), and a text paste carrying only a rendered image of that text stays text (pastedFiles).
  const namePastedFiles = createPasteNamer((parts, name, opts) => new win.File(parts, name, opts));

  function onComposerPaste(e) {
    const files = pastedFiles(e.clipboardData);
    if (!files) return;                               // a text paste goes ahead natively
    e.preventDefault();
    addFiles(namePastedFiles(files));
  }

  /** A reply is running in the open chat — streaming, or loaded but not yet adopted (inFlight). */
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
    // While a reply streams, Send stands beside Stop as soon as there is something to queue.
    const sendWas = el.send.hidden;
    const stopWas = el.stop.hidden;
    el.send.hidden = streaming && !el.input.value.trim();
    el.stop.hidden = !streaming;
    // The row refits only when Send or Stop shows or hides: this runs on every keystroke.
    if ((el.send.hidden !== sendWas || el.stop.hidden !== stopWas) && el.fitBar) el.fitBar();
    el.send.disabled = full;
    const label = !busy ? 'Send' : (full ? 'Queue full' : 'Add to queue');
    el.send.setAttribute('aria-label', label);
    setTip(el.send, label);
    updateSuggestion();
  }

  /** The open chat's context fill and window: the streaming call's while live, else the last turn's.
   *  A thread with turns but no ctx predates the metric — null, never a fake 0. */
  function currentCtx() {
    const totals = st.model ? st.model.totals() : { live: null };
    const liveUsage = totals.live && totals.live.usage ? totals.live.usage : null;
    const ctx = liveUsage && Number.isFinite(liveUsage.ctx) ? liveUsage.ctx : totals.ctx;
    // The window: this turn's once its result landed, else the thread's last known (same model, as a rule).
    const win = liveUsage && Number.isInteger(liveUsage.ctxWindow) ? liveUsage.ctxWindow : totals.ctxWindow;
    return { ctx: Number.isFinite(ctx) ? ctx : null, win: Number.isInteger(win) ? win : null, turns: totals.turns || 0 };
  }

  /** The meter's click opens the tool panel Overview on the Chat page (a chat with a row), the popover elsewhere (D5):
   *  the ring and the head meter announce a menu only while they open one. */
  const meterOpensPopover = () => !(st.host === 'page' && !isNewChat());
  function syncMeterPopup() {
    for (const b of [el.ctxBtn, el.headMeter]) {
      if (!b) continue;
      if (meterOpensPopover()) b.setAttribute('aria-haspopup', 'menu'); else b.removeAttribute('aria-haspopup');
    }
  }
  /** The ring's and the head meter's click: the Overview with Context open when the tool panel can show this chat there,
   *  else the context popover (the side column, a new chat, or the panel refused). */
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
    // The ring: the arc is the fill (full past the window), the figure is the hover.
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
    // Cost: the stored thread total; while a turn streams, "≈" + that total plus
    // this turn's live figure — the CLI's once its result landed, else the
    // display-only list-price estimate the ask-usage frame carries. ask-done
    // nulls `live` and replaces the totals in one frame, so the authoritative
    // figure takes over with no special case. No figure at all → empty cell,
    // never a fabricated $0.00 (P3-F5).
    const lv = totals.live;
    const liveCost = lv ? (Number.isFinite(lv.costUsd) ? lv.costUsd : (Number.isFinite(lv.estimatedCostUsd) ? lv.estimatedCostUsd : null)) : null;
    if (liveCost != null) el.meterCost.textContent = `≈${fmtUsd((Number.isFinite(totals.costUsd) ? totals.costUsd : 0) + liveCost)}`;
    else el.meterCost.textContent = totals.costUsd == null ? '' : (fmtUsd(totals.costUsd) || '');
    // #948 s2: the head meter. Its cost is el.meterCost's text just written (stored total, or "≈" with the
    // live figure), so the two never disagree.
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
      .catch(() => { /* the turn will end via its own frames */ });
  }

  // ---- voice mode (docs/speech.md) ------------------------------------------
  // One mic: click = one-shot dictation (text lands in the composer, not sent);
  // long-press or the caret menu = hands-free (listen → send → speak → listen).
  // The controller (ask-voice.mjs) owns audio; the panel owns the composer, the
  // turn and the lifecycle (voice off on close / New chat / switch / destroy).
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
      st.voiceSwallowClick = false;                 // a long-press that never produced a click must not eat the next one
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
      // The check marks the mode that is on now, or, with voice off, the one a click will start.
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
        // Barge-in, or a continuation merging into the message just sent: stop that turn — live, loaded
        // but not adopted yet, or (the POST still out) the one the server is about to start.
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

  // The mode a plain click starts: the last one started (menu, hold or click), remembered across
  // reloads. Dictate until the user picks another.
  const VOICE_MODE_KEY = 'worca-cc.ask.voiceMode';
  const VOICE_MODE_NAMES = { dictate: 'Dictate once', talk: 'Talk, read the replies', handsfree: 'Hands-free conversation' };
  function lastVoiceMode() {
    try { const m = storage.getItem(VOICE_MODE_KEY); if (m && VOICE_MODE_NAMES[m]) return m; } catch { /* default */ }
    return 'dictate';
  }
  /** The mic shows the mode's icon. Its tip says what a click does (the remembered mode, plus the hold hint unless
   *  that mode is hands-free already), or `Stop listening` while voice is on. `on` is the PAINTED state (paintVoice),
   *  never the controller's own flag. */
  function paintMicMode(shown, on) {
    if (!el.mic) return;
    el.mic.replaceChildren(lineIcon(VOICE_MODE_ICONS[shown] || ICONS.mic, 16, 1.9));
    const next = lastVoiceMode();
    setTip(el.mic, on ? 'Stop listening' : `${VOICE_MODE_NAMES[next]}${next === 'handsfree' ? '' : ' · hold for hands-free'}`);
  }
  function startVoice(mode) {
    if (st.destroyed) return;
    try { storage.setItem(VOICE_MODE_KEY, mode); } catch { /* sticky is a nicety */ }
    paintMicMode(mode, !!st.voiceNote);
    voice().start(mode);
  }
  function toggleHandsFree() { const v = voice(); if (v.active() && v.mode() === 'handsfree') stopVoice(); else startVoice('handsfree'); }
  function stopVoice() { if (st.voice && st.voice.active()) st.voice.stop(); }
  function handsFreeSpeaking() {
    return !!(st.voice && st.voice.active() && st.voice.mode() === 'handsfree' && st.voice.speaks && st.voice.speaks());
  }

  /** The voice state shows as the input's placeholder (updateSuggestion) and is announced once per change (L5): the
   *  loading progress details repeat `loading`, and `off` counts as a state, so a new start is announced again. */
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
    if (state === 'listening' && !voiceUsedBefore()) { try { storage.setItem(VOICE_USED_KEY, '1'); } catch { /* preload is a nicety */ } }
  }

  /** The newest user row the chat shows (hidden rows are already out of messages()). */
  function newestUserMessageId() {
    const rows = st.model ? st.model.messages() : [];
    for (let i = rows.length - 1; i >= 0; i -= 1) if (rows[i] && rows[i].role === 'user') return rows[i].id;
    return null;
  }

  /**
   * supersede: the text is a voice merge that replaces the message just sent. It asks the server to hide that turn only
   * when the composer held nothing typed and that message is still this chat's newest; otherwise it is a plain send.
   * sendId: the controller's id for an auto-send, handed back to it with the server's ids once the POST is taken.
   */
  function voiceTranscript(text, { autoSend, supersede } = {}, { sendId } = {}) {
    const cur = el.input.value;
    const wasEmpty = !cur.trim();
    el.input.value = cur && !/\s$/.test(cur) ? `${cur} ${text}` : `${cur}${text}`;
    st.hist = { idx: -1, draft: '' };             // an edit ends a history walk, as typing does
    fitInput();                                   // a programmatic write fires no input event
    if (!autoSend) { focusComposer(); return; }
    const sent = st.voiceSent;
    st.voiceDraft = true;
    st.voiceSendId = typeof sendId === 'string' ? sendId : null;
    st.voiceSupersedes = supersede && wasEmpty && sent && sent.threadId === st.threadId && newestUserMessageId() === sent.userMessageId
      ? sent.userMessageId : null;
    // While a reply runs (barge-in included) sendMessage() queues it like a typed send; the queue sends it after.
    voiceSend();
  }

  function voiceSend() {
    Promise.resolve()
      // Another send is out (the queue draining at the turn's end that a merge stopped): the words wait behind it.
      .then(() => (st.sending && el.input.value.trim()
        ? enqueueDraft({ text: el.input.value.trim(), quote: st.quote, files: st.pendingFiles, ...takeVoiceFields() })
        : sendMessage()))
      .catch(() => false)                          // sendMessage can throw on a malformed response body
      .then((ok) => {
        if (!ok && st.voice && st.voice.active()) st.voice.fail(el.composerMsg.hidden ? 'the message was not sent' : el.composerMsg.textContent);
      });
  }

  /** The one-shot voice fields for the draft being built: { voice: true, supersedes?, voiceSendId? } or {} for a typed send. */
  function takeVoiceFields() {
    const out = st.voiceDraft
      ? { voice: true, ...(st.voiceSupersedes ? { supersedes: st.voiceSupersedes } : {}), ...(st.voiceSendId ? { voiceSendId: st.voiceSendId } : {}) }
      : {};
    st.voiceDraft = false;
    st.voiceSupersedes = null;
    st.voiceSendId = null;
    return out;
  }

  /**
   * Send the composer's message — or `queued`, an item the queue drains ({text, quote, files, page, voice?, supersedes?}). While a reply runs the
   * composer's message joins this chat's queue instead ('queued'); a queued item that meets a running turn answers
   * 'busy' and stays first. true = sent, false = not sent (the reason is on the composer line).
   * @returns {Promise<boolean|'queued'|'busy'>}
   */
  async function sendMessage(queued = null) {
    if (st.sending || st.destroyed) return false;
    const draft = queued || { text: el.input.value.trim(), quote: st.quote, files: st.pendingFiles, requirements: [], ...takeVoiceFields() };
    let text = draft.text;
    if (!text) return false;
    // Pinpoint (#669): the quote chip rides as a blockquote above the text — for an add-on's direction too.
    const quoted = draft.quote;
    if (quoted) text = formatQuotedMessage(quoted, text);
    // A chat is still loading (a History pick, Back to a chat): the send would land in the chat being left — or, from
    // home, in a brand-new chat — while the address already names the loading one. The draft waits for it, and so do
    // the add-ons (a direction would reach the run of the chat being left).
    if (typeof st.wantThread === 'string' && st.wantThread !== st.threadId) return false;
    // worca Chat CONTRACT §2: an add-on may take the send first (P3's direction to a live run) — even while a reply
    // streams, since it never starts an Ask turn: true = handled, the input cleared; 'keep' = handled, the input kept
    // (the server refused it). Not taken: the add-ons may reword it (transformSend, e.g. P6's intent prefix) — that
    // text is what is sent and shown. The reword runs only for a send that goes ahead (never under a streaming reply).
    // A queued item already passed this when it was sent to the queue.
    const owner = st.draftFor;   // an await below lets the person move: the composer is then another chat's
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
        fitInput();                                  // a programmatic clear fires no input event
        updateSendStop();
        return true;
      }
    }
    // Attached Requirements features: a stale one (archived, deleted, not Ready, in another scope) blocks the send until
    // it is removed. The statuses are read fresh first; a failed read keeps what is known (the server decides at commit).
    if (!queued && attachStore.get().items.length && requirementsOn()) {
      st.sending = true;
      let blocked = null;
      try { await recheckAttached(); blocked = attachedBlock(); } finally { st.sending = false; }
      if (st.destroyed || st.draftFor !== owner) return false;
      if (blocked) { setComposerMsg(blocked); updateSendStop(); return false; }
    }
    if (!queued) { draft.requirements = attachedSeqs(); draft.features = requirementsOn() ? attachStore.get().items : []; }
    // A reply is running (or loaded, not yet adopted): the composer's message waits in this chat's queue.
    if (turnBusy()) return queued ? 'busy' : enqueueDraft(draft);
    // …or one the user started while an add-on decided (the same check, above the add-ons).
    if (typeof st.wantThread === 'string' && st.wantThread !== st.threadId) return false;
    if (st.ext && typeof st.ext.send === 'function') return sendThroughExt(draft, text, queued);
    const extNow = st.ext;   // a chat's design: its pins ride this message (payload), and clear once it is in (sent)
    if (st.addons.length) text = addonsTransform(text);
    st.sending = true;
    setComposerMsg(null);
    updateSendStop();      // Send/Stop do not move yet (nothing streams)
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
        // The user moved while the chat was being created (Back to a chat, a History pick): nothing is sent, the draft
        // stays — the swap below would otherwise drop that load and rewrite its address. The chat just made stays
        // empty and unseen: it is deleted, or History would list a "New chat" the user never started.
        if (st.destroyed || st.threadId || typeof st.wantThread === 'string') {
          const orphan = body && body.thread && body.thread.id;
          if (orphan && !st.destroyed) {
            Promise.resolve().then(() => fetch(`/api/ask/threads/${orphan}`, { method: 'DELETE' })).catch(() => { /* an empty leftover is harmless */ });
          }
          return false;
        }
        id = body.thread.id;
        st.loadGen += 1;                  // a pending loadThread() must not replace this fresh model
        st.threadId = id;
        drafts.move(NEW_CHAT, id);        // New chat's draft follows the chat it creates
        st.draftFor = id;
        onToolScope({ created: id });     // the tool panel: the same chat, now with an id (it keeps its open state)
        st.model = createThreadModel({ threadId: id });
        st.model.load({ thread: body.thread, messages: [], attachments: [], runLinks: [], inFlight: null });
        setContexts(body.thread && body.thread.contexts);
        renderTranscript();
        storeThread(id);
        st.wantThread = id;
        route(id, { replace: true });          // #chat → #chat/<id>, swapped: Back never lands on an empty new chat
      }
      const sentOff = st.mcp.off;
      // The composer's own send is tagged: the server's echo of the user row carries the tag, and the composer clears
      // as the bubble appears (pushServerFrame). The 202 comes only after the prompt is assembled, seconds later on
      // Windows. A drained queue item is not tagged: it never touches the composer.
      const sendId = queued ? null : `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
      const payload = {
        text,
        ...(sendId ? { sendId } : {}),
        model: st.picker.model,
        effort: st.picker.effort,
        // The browser's zone rides along: "tomorrow 02:00" is read in it (docs/scheduled-runs.md "Chat").
        context: { ...scopedContext(draft.page || pageContext()), timeZone: browserTimeZone() },
        // MCP registry §9.4: every message carries the picker's choices, so each turn runs what the picker shows —
        // a refused first message (429/403/400, network) or a PATCH still in flight would leave the stored ones behind.
        mcpOff: sentOff,
        // Hands-free voice: ask for a short spoken version first, only while hands-free really speaks (read at POST time).
        ...(handsFreeSpeaking() ? { handsFree: true } : {}),
        // A voice merge: the message it replaces (the server hides that turn, or refuses and the resend below goes plain).
        ...(draft.supersedes ? { supersedes: draft.supersedes } : {}),
        ...(draft.files.length ? { attachments: draft.files.map((f) => ({ name: f.name, dataBase64: f.dataBase64 })) } : {}),
        ...(extNow && typeof extNow.payload === 'function' ? (extNow.payload() || {}) : {}),
        // Flag off: no field at all (a queued item that waited past a flag flip drops it too).
        ...(requirementsOn() && draft.requirements && draft.requirements.length ? { requirements: draft.requirements } : {}),
      };
      const model = st.model;
      if (sendId) st.echo = { sendId, quoted, requirements: payload.requirements, cleared: false, owner: id, text: draft.text };
      // Taken, but this chat was left (and perhaps reopened) or reloaded before the answer: the composer clears only
      // if it is this chat's and still holds the message.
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
          // The earlier turn cannot be hidden (it changed something, or another message came): send it once more as a
          // plain message, so both turns stay visible and nothing is lost.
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
      // The user may have clicked New chat or switched threads during the POST: the
      // message is on the server and arrives with its thread; touching the composer
      // or the (now different or null) model here would be wrong (review of PR #376) —
      // but a queued message the server took is sent, and must leave its queue (else it is sent twice).
      if (st.destroyed || st.model !== model || st.threadId !== id) {
        if (accepted) settleLate();
        return !!queued && accepted;
      }
      if (!accepted) {
        let msg = `request failed (${res ? res.status : 'network'})`;
        let body = refusedBody;
        if (body && body.error) msg = body.error;
        else try { body = await res.json(); if (body && body.error) msg = body.error; } catch { /* keep the fallback */ }
        // Another turn (an event turn started at settle) got the chat first: the message waits for it.
        if (res && res.status === 409 && body && body.error === 'turn in flight') return queued ? 'busy' : enqueueDraft(draft);
        setComposerMsg(msg);
        if (payload.requirements) void recheckAttached();   // the person sees which feature the server refused
        return false;
      }
      st.scopeHeld = null;                           // S39: this message carried the held pick (its pinned is authoritative)
      if (extNow && st.ext === extNow && typeof extNow.sent === 'function') { try { extNow.sent(); } catch { /* the design's own trouble */ } }
      // A toggle made while this POST was out PATCHed a value the route then overwrote with sentOff: re-send the latest.
      if (st.mcp.off !== sentOff) patchMcpOff(id, st.mcp.off);
      const { userMessageId, assistantMessageId, attachments: stored, contexts, superseded, scope: switched } = await res.json();
      // Reading the body yields: the user may have left the chat meanwhile. Its contexts, scope and echo belong to the
      // chat they left; a `scope` applied here would move another chat's pill (review M2).
      if (st.destroyed || st.model !== model || st.threadId !== id) { settleLate(); return !!queued; }
      if (Array.isArray(contexts)) setContexts(contexts);   // an older server omits it: keep what is shown
      // A link in this message switched the No-project chat (docs/chat-home.md "Scope from a pasted link"): the pill
      // follows even when the ask-scope frame was missed, so the next send cannot switch the chat back.
      if (switched && typeof switched === 'object' && switched.pinned === true && typeof switched.projectKey === 'string') {
        applyServerScope(switched, switched.label);
      }
      st.model.noteLocalUserMessage({ id: userMessageId, text, attachments: echoAttachments(stored, draft.files) });
      // The server took a voice send: its reply is this turn, whatever else runs in the chat (an event, another tab).
      if (draft.voiceSendId && st.voice && st.voice.active() && st.voice.noteSent) st.voice.noteSent({ sendId: draft.voiceSendId, userMessageId, assistantMessageId });
      // A voice merge replaced the turn just sent: its bubble and its reply leave the chat (kept on the server, hidden).
      if (Array.isArray(superseded) && superseded.length) { st.model.markSuperseded(superseded, userMessageId); renderTranscript(); }
      // A typed send ends what a merge may replace; so does a voice send that carried files or a quote (never hidden).
      st.voiceSent = draft.voice && !quoted && !(draft.files && draft.files.length) ? { threadId: id, userMessageId } : null;
      if (st.stopAfterSend) stopTurn();
      st.askedIn.add(id);                            // its replies may light the Chat row's dot, even after a switch
      // No provisional title from the prompt: the header keeps "New chat" until
      // the ask-title frame lands (ask-model marks title dirty, the next flush repaints).
      // A drained queue item leaves the composer alone: it holds whatever the user is typing now. So does a send whose
      // echo already cleared it: the composer may hold the next message by now.
      // A next chat still loading owns the composer already.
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

  /** The composer after its message is in (the echo or the 202, whichever lands first): text, files, its quote and the
   *  features it carried go. Only once the server has the row: a refusal keeps text and features. */
  function clearSentDraft(quoted, requirements) {
    el.input.value = '';
    st.hist = { idx: -1, draft: '' };
    fitInput();                                    // a programmatic clear fires no input event
    st.pendingFiles = [];
    if (st.quote === quoted) st.quote = null;
    renderChips();
    dropAttached(requirements);
    if (el.hash) el.hash.close();
  }
  /** The message from chat `id` is in while the composer is another's: that chat's saved draft goes, unless it holds
   *  something else by now. The composer is left alone. */
  function settleSentElsewhere(id, sentText) {
    if (drafts.get(id).text.trim() === sentText) drafts.drop(id);
  }

  // ---- the composer's extension (docs/design.md "In the chat") ----------------------------------------------------
  /** The project the composer's scope names, or null (No project, or a workspace). */
  function scopeProjectKey() {
    return st.scope && st.scope.pinned && !st.scope.workspaceId && typeof st.scope.projectKey === 'string' && st.scope.projectKey ? st.scope.projectKey : null;
  }
  /** The extension takes the message instead of an Ask turn (a view's own send). Its answer is {ok} or
   *  {ok: false, error}; a sent message clears the composer as an Ask send does. */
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
      // The view took back or re-lent its controls (a switch, perhaps back): the chat that sent still drops the message.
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
  /** The extension took `draft` from `owner`'s composer: it leaves that composer, or that chat's saved draft when the
   *  composer is another's. With the controls `relent`, a composer that now holds something else is kept. */
  function settleExtSent(owner, draft, relent) {
    if (st.draftFor !== owner || (relent && drafts.get(owner).text.trim() !== draft.text)) { settleSentElsewhere(owner, draft.text); return; }
    el.input.value = '';
    st.hist = { idx: -1, draft: '' };
    fitInput();                                    // a programmatic clear fires no input event
    st.pendingFiles = [];
    if (st.quote === draft.quote) st.quote = null;
    renderChips();
  }
  /**
   * A view's own controls in this composer, so a view (a design chat) uses the chat's composer, not one of its own
   * (`null` takes them out). `ext`:
   * - `send({text, files, pick, projectKey})` takes every message: → `{ok}` or `{ok: false, error}`; or, instead,
   *   `payload()` → fields added to this chat's own message (a chat's design and its pins), and `sent()` once it is in;
   * - `pills` [{key, label(), title?(), caption, items() → [{text, checked, pick()}]}]: pills after the scope pill, each
   *   opening a menu of choices in the composer's popover;
   * - `nodes`: its own buttons, after the pills; `lead`: an element for the lead row (above the input);
   * - `endNodes`: its own buttons after the model button, before the voice control and Send (Design's gear);
   *   a lent button's `title` (the node, or a direct child button of it) shows as the row's tip while it is lent;
   * - `scope: 'fixed'` shows the chat's project without its menu; `sets: false` hides Sets; `placeholder`;
   * - `onScope(projectKey)` hears a scope pick.
   * → `{refresh, restore(text)}`: the view repaints its pills, or gives a refused first message back to the input.
   */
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
      if (el.fitBar) el.fitBar();                    // a lent gear or pill left the row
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
        fitInput();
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
            try { it.pick(); } catch { /* the view's own trouble */ }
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

  // ---- Requirements attach (the Chat composer): the store, the card strip, the `#` popover, the scope guard ------------
  const requirementsOn = () => flagOn('requirements', doc);
  /** Why a status blocks a send (the server's A-7 wording). `unavailable` (flag off) does not: nothing is sent. */
  const ATTACH_BLOCKS = Object.freeze({ archived: 'archived', missing: 'deleted', not_ready: 'not Ready', wrong_scope: 'not in this target' });

  /** The chat's scope as the attach modules read it: {scopeType, scopeKey}, or null (No project). */
  function attachScope() {
    if (!st.scope.pinned) return null;
    if (st.scope.projectKey) return { scopeType: 'project', scopeKey: st.scope.projectKey };
    if (st.scope.workspaceId) return { scopeType: 'workspace', scopeKey: st.scope.workspaceId };
    return null;
  }
  const recheckAttached = () => revalidate(attachStore, resolveFetch, attachScope(), requirementsOn).catch(() => ({ ok: false, changed: false }));
  const attachedSeqs = () => (requirementsOn() ? attachStore.get().items.map((i) => ({ seq: i.seq })) : []);
  const dropAttached = (reqs) => { for (const r of reqs || []) attachStore.remove(r.seq); };

  /** The A-7 line for the first attached item that cannot go, or null. */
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

  /** New chat's attached features keep their scope: it starts in it and stops following the page. */
  function carryAttachedScope() {
    const { items, scope } = attachStore.get();
    if (!requirementsOn() || !items.length || !scope.pinned) return false;
    st.scopeFollowsPage = false;
    setScope({ pinned: true, projectKey: scope.projectKey, workspaceId: scope.workspaceId, label: scope.label || null }, { persist: false, focus: false });
    if (!scope.label) resolveScopeLabel();
    return true;
  }

  /** Attaching a feature pins the chat's scope, so the page can no longer move it under the features (page-follow). */
  function pinAttachedScope() {
    if (!st.scope.pinned) return;
    st.scopeFollowsPage = false;
    attachStore.setScope({ pinned: true, projectKey: st.scope.projectKey, workspaceId: st.scope.workspaceId, label: st.scope.label || '' });
    setScope({ ...st.scope, pinned: true }, { focus: false });
  }

  /** The Requirements button of the compact bar: its icon, plus the count once features are attached. `mountChatAttach`
   *  calls it on mount and on every store commit, so it builds its children once and only repaints after that. */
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
        // A draft being loaded is not an attach: the scope on screen is still the chat's being left.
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
      // After mountChatAttach's own flag listener (listeners run in insertion order): its syncFlag() shows or hides the
      // button first, so the refit measures the new row.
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
    el.input.addEventListener('blur', () => { if (el.hash) el.hash.close(); });   // the popover never outlives the composer's focus
  }

  /** A two-choice dialog over the chat (Cancel / one action). Resolves true when the action was picked. */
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
  /** The two-choice question a person answers before attached features are dropped by a scope change. */
  async function askRemoveFeatures() {
    const remove = await askTwoChoice({
      title: 'Change the scope?', action: 'Remove features and change',
      text: 'The attached features belong to the current scope. Changing it removes them from this message.',
    });
    return remove ? 'remove' : 'cancel';
  }
  /** A person's scope change: asks first when features are attached; nothing is removed before the answer. */
  function guardedScope(apply, next = null) {
    return guardScopeChange({ store: scopeGuardStore, apply, revert: () => {}, ask: askRemoveFeatures, skip: () => scopeKeepsFeatures(next) });
  }
  /** The features a scope change would move: the composer's and those of the open chat's queued messages. */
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
  /** A scope change that cannot move the features out of their scope needs no question: the features' own scope
   *  again, or the first scope of a chat that has none (a chat whose row never got the features' scope). */
  function scopeKeepsFeatures(next) {
    if (!next || !next.pinned) return false;
    if (!st.scope.pinned) return true;
    const own = attachStore.get().scope;
    return !!own.pinned && (next.projectKey || null) === (own.projectKey || null) && (next.workspaceId || null) === (own.workspaceId || null);
  }
  /** Tab in the `#` popover: the next project, through the same guard. */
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

  /** The seqs of the `feature` blocks of the user message the card's assistant message answers (nearest user row above). */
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

  /** A sent feature block's read-only panel renders its snapshot with the chat's markdown renderer. */
  async function renderFeatureMarkdown(text, mount) {
    await renderer.ensure();
    const out = renderer.render(text);
    if (out.kind !== 'md') return text;
    mount.classList.add('ask-md');
    return out.frag;
  }

  // ---- composer keys: Enter sends, Tab takes the suggestion, ArrowUp/Down walk this chat's history --------------
  function onComposerKeydown(e) {
    if (e.isComposing) return;
    // The `#` popover claims Enter, Tab, Esc and the arrows while it is open: Enter there attaches, it never sends.
    if (el.hash && el.hash.handleKey(e)) return;
    const plain = !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey;
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); return; }
    // Ghost text: only Tab takes it (Enter on the empty input sends nothing); no suggestion → native focus move.
    if (e.key === 'Tab' && plain && st.suggestion && !el.input.value) { e.preventDefault(); acceptSuggestion(); return; }
    if (e.key === 'ArrowUp' && plain && historyUp()) { e.preventDefault(); return; }
    if (e.key === 'ArrowDown' && plain && historyDown()) { e.preventDefault(); return; }
    if (e.key === 'Escape' && st.hist.idx >= 0) { e.preventDefault(); e.stopPropagation(); historyCancel(); }
  }

  function onComposerInput() {
    fitInput();
    if (el.hash) { if (requirementsOn()) el.hash.onInput(); else el.hash.close(); }
    // An edit ends a history walk: the edited text is the draft now.
    if (st.hist.idx >= 0) st.hist = { idx: -1, draft: '' };
    // Anything typed after a reply retires that reply's suggestion — also one still being written.
    if (el.input.value) st.suggestDismissed = newestAssistantId();
    updateSendStop();
    saveDraft();
  }

  function newestAssistantId() {
    const rows = st.model ? st.model.messages() : [];
    for (let i = rows.length - 1; i >= 0; i -= 1) if (rows[i] && rows[i].role === 'assistant') return rows[i].id;
    return null;
  }

  // ---- ArrowUp history (this chat's sent messages, as stored) ---------------------------------------------------
  function historyEntries() {
    const out = [];
    for (const r of st.model ? st.model.messages() : []) {
      if (!r || r.role !== 'user' || typeof r.text !== 'string' || !r.text.trim()) continue;
      if (Array.isArray(r.blocks) && r.blocks.some((b) => b && b.synthetic)) continue;   // an event turn's row: nobody typed it
      if (out[out.length - 1] !== r.text) out.push(r.text);
    }
    return out;
  }
  function caretOnFirstLine() {
    const { selectionStart: a, selectionEnd: b, value } = el.input;
    return a === b && !value.slice(0, a).includes('\n');
  }
  // A walk starts only from an empty input or a caret at the very start: a typed newline is not the only line break —
  // a long paragraph wraps in the narrow dock, and ArrowUp there must move the caret, not replace the draft.
  // (On a one-line draft the native ArrowUp takes the caret to the start, so a second press starts the walk.)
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
    fitInput();                                      // a programmatic write fires no input event
    try { el.input.selectionStart = el.input.selectionEnd = text.length; } catch { /* jsdom */ }
    updateSendStop();
  }
  function historyUp() {
    if (switching()) return false;                   // the messages are still the chat's being left
    if (st.hist.idx < 0 ? !canStartHistory() : !caretOnFirstLine()) return false;
    const list = historyEntries();
    if (!list.length) return false;
    if (st.hist.idx < 0) st.hist = { idx: list.length, draft: el.input.value };
    const next = Math.min(st.hist.idx, list.length) - 1;
    if (next < 0) return true;                       // on the oldest: stay there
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

  // ---- ghost-text suggestion (ask-suggestion, live-only) --------------------------------------------------------
  function updateSuggestion() {
    if (!el.input || !el.suggestHint) return;
    const s = st.model && st.model.suggestion ? st.model.suggestion() : null;
    const q = queueOf(st.threadId);
    // Voice on owns the placeholder (st.voiceNote): no suggestion shows under it, so Tab cannot take one unseen.
    const show = !!s && !st.voiceNote && !el.input.value && st.basePlaceholder === INPUT_PLACEHOLDER
      && st.suggestDismissed !== s.messageId && !turnBusy() && !st.sending
      && !(q && q.items.length) && st.hist.idx < 0 && !switching();   // while a chat loads, `s` is the one being left's
    st.suggestion = show ? s : null;
    el.input.placeholder = st.voiceNote || (show ? s.text : st.basePlaceholder);
    el.input.classList.toggle('is-suggesting', show);
    el.suggestHint.textContent = show ? `Suggestion: ${s.text}. Press Tab to use it.` : '';
    if (show) el.input.setAttribute('aria-describedby', el.suggestHint.id);
    else el.input.removeAttribute('aria-describedby');
  }
  function acceptSuggestion() {
    const s = st.suggestion;
    if (!s) return;
    st.suggestDismissed = s.messageId;
    showHistory(s.text);                             // fills, fits, caret at the end, repaints (the suggestion hides)
    announce('Suggestion added');
  }

  function buildComposer() {
    const wrap = make('div', 'ask-composer');
    // The band is the padded outer strip; the rounded, bordered box inside it
    // holds chips → textarea → msg → row and shares the transcript column's cap
    // (style.css .ask-composer-box), so both centre together in a wide sheet.
    const box = make('div', 'ask-composer-box');
    el.composerBox = box;
    // The queue (messages sent while a reply runs): directly above the box, oldest card nearest the input.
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
    // The agents that work now in the runs this chat follows: one line, the last thing in the chat, on top of the message
    // box on every width; empty until chat/widgets-column.mjs fills it (chat/agents-line.mjs).
    el.agentsLine = make('div', 'chat-agents-host');
    el.agentsLine.setAttribute('data-chat-agents', '');
    wrap.appendChild(el.agentsLine);
    // The runs of this chat at work where the widgets have no room (chat flow C19): one row each, above the chip; hidden
    // until chat/widgets-column.mjs fills it (chat/live-strip.mjs).
    el.liveStrip = make('div', 'chat-live-strip');
    el.liveStrip.hidden = true;
    el.liveStrip.setAttribute('data-chat-live-strip', '');
    el.liveStrip.setAttribute('role', 'group');
    el.liveStrip.setAttribute('aria-label', 'Runs of this chat');
    wrap.appendChild(el.liveStrip);
    // The chat's widgets folded to one strip above the queue (plan 02 C11): hidden until chat/widgets-column.mjs fills it.
    el.widgetsChip = make('div', 'chat-widgets-chip');
    el.widgetsChip.hidden = true;
    el.widgetsChip.setAttribute('data-chat-widgets-chip', '');
    el.widgetsChip.setAttribute('role', 'group');
    el.widgetsChip.setAttribute('aria-label', 'Widgets');
    wrap.appendChild(el.widgetsChip);
    wrap.appendChild(el.queue);
    wrap.appendChild(box);

    // worca Chat CONTRACT §2: the add-ons' lead row (an intent chip, a direction chip…) above the attachments.
    el.lead = make('div', 'chat-composer-lead');
    el.lead.setAttribute('data-chat-composer-lead', '');
    box.appendChild(el.lead);

    // Ask worca beside the page: the page on screen as chips (paintPageChips), after the lead row (pinned first).
    el.pageChips = make('div', 'ask-page-chips');
    el.pageChips.setAttribute('data-ask-page-chips', '');
    el.pageChips.hidden = true;
    box.appendChild(el.pageChips);

    el.chips = make('div', 'ask-chips');
    el.chips.hidden = true;
    box.appendChild(el.chips);

    // Requirements attach: the attached features' cards, beside the file chips.
    el.attachCards = make('div', 'ask-chips ask-attach-cards');
    el.attachCards.setAttribute('data-ask-attach-cards', '');
    el.attachCards.hidden = true;
    box.appendChild(el.attachCards);

    el.input = doc.createElement('textarea');
    el.input.className = 'ask-input';
    el.input.rows = 1;
    el.input.placeholder = INPUT_PLACEHOLDER;
    el.input.setAttribute('aria-label', 'Message Chat');   // fixed: the placeholder may hold a suggestion
    el.input.addEventListener('keydown', onComposerKeydown);
    el.input.addEventListener('input', onComposerInput);
    el.input.addEventListener('paste', onComposerPaste);
    box.appendChild(el.input);
    mountHashSearch();

    // The suggestion's words for screen readers (aria-describedby while it shows; the placeholder alone is not enough).
    // Outside the box: the browser extension's composer mirrors the box's children one for one.
    el.suggestHint = make('span', 'sr-only');
    el.suggestHint.id = `ask-suggest-${Math.random().toString(36).slice(2, 10)}`;
    wrap.appendChild(el.suggestHint);

    el.composerMsg = make('div', 'ask-composer-msg');
    el.composerMsg.hidden = true;
    box.appendChild(el.composerMsg);

    const row = make('div', 'ask-composer-row');
    row.dataset.bar = 'compact';   // chat/composer-bar.css keys every rule of the compact row on this mark

    el.fileInput = doc.createElement('input');
    el.fileInput.type = 'file';
    el.fileInput.multiple = true;
    el.fileInput.hidden = true;
    el.fileInput.addEventListener('change', () => { addFiles(el.fileInput.files); el.fileInput.value = ''; });
    row.appendChild(el.fileInput);

    // #397: the scope selector — which project/workspace this chat is about,
    // independent of the page behind the sheet. It leads the row, and "+" sits right after it
    // (scope → attach → Requirements → spacer → meter …): the pill keeps its width (style.css
    // .ask-scope-btn flex:none), the spacer absorbs the slack. Its popover
    // (.ask-pop-scope) opens above the composer box, flush with its left edge.
    // The compact bar draws it as an icon button: the dashed folder alone while no project is picked (`is-bare`), the
    // folder and the name once one is; the dot marks a picked project whose name is hidden. No arrow.
    const scopeBtn = make('button', 'btn btn-sm btn-quiet ask-scope-btn is-bare');
    scopeBtn.type = 'button';
    scopeBtn.setAttribute('data-ask-scope-btn', '');
    setTip(scopeBtn, `Chat scope: ${NO_PROJECT_LABEL}`);
    scopeBtn.setAttribute('aria-haspopup', 'menu');
    scopeBtn.setAttribute('aria-expanded', 'false');
    scopeBtn.setAttribute('aria-label', `Chat scope: ${NO_PROJECT_LABEL}`);   // updateScopeButton() runs on the first scope change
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
    mountAttach(row);        // the Requirements button sits right after "+"
    // Never a two-letter stub (run 1): when the label would be cut below 56px, show the icon alone; the label stays in
    // the tooltip and the accessible name. The row's width changes with the level, the engine and the window.
    const fitScope = () => {
      scopeBtn.classList.remove('is-compact');
      const l = el.scopeLabel;
      if (l.scrollWidth > l.clientWidth + 1 && l.clientWidth < 56) scopeBtn.classList.add('is-compact');
    };
    el.fitScope = fitScope;
    // The row fits by measuring itself, not by the window's width (L3): while it really overflows it gives up its least
    // needed parts one tier at a time (data-fit 1-6, composer-bar.css). With every tier cleared the project name goes
    // first (fitScope). Tips never count: data-measure hides every one while the row is measured (R6).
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
    // The web font swaps in (font-display:swap) and widens the labels without resizing the row. jsdom has no doc.fonts.
    doc.fonts && doc.fonts.ready.then(() => { if (el.fitBar) el.fitBar(); });

    // MCP registry §9.4 + skills registry §6.8: the per-chat Sets picker — the layers icon and N (N = copies and skills
    // that start next turn), hidden while no set in play has a member or a skill. Styled as the scope pill; opens like
    // the model button's Effort sub-picker.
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
    // The composer's extension (setComposerExt): a view's own pills and buttons, after the scope and Sets.
    el.extSlot = make('span', 'ask-composer-ext');
    el.extSlot.setAttribute('data-ask-composer-ext', '');
    el.extSlot.hidden = true;
    row.appendChild(el.extSlot);
    el.composerRow = row;

    row.appendChild(make('span', 'ask-composer-spacer'));

    // The cost (an Advanced detail), then the context ring. The ring opens the context popover — the
    // window, this chat's topics, its agents and worktrees — so it shows at every interface level.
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
    el.modelBtnEngine = make('span', 'ask-model-btn-engine');   // #943: the engine, when the catalog offers more than one
    el.modelBtnEngine.hidden = true;
    el.modelBtnLabel = make('span', 'ask-model-btn-label', st.picker.model);
    el.modelBtnEffort = make('span', 'ask-model-btn-effort', st.picker.effort);
    modelBtn.appendChild(el.modelBtnEngine);
    modelBtn.appendChild(el.modelBtnLabel);
    modelBtn.appendChild(el.modelBtnEffort);
    modelBtn.appendChild(lineIcon(ICONS.chevronDown, 12, 2));
    modelBtn.addEventListener('click', () => openModelPopover(modelBtn));
    row.appendChild(modelBtn);
    // The extension's end (setComposerExt `endNodes`): a view's own buttons after the model, before the voice and Send.
    el.extEndSlot = make('span', 'ask-composer-ext ask-composer-ext-end');
    el.extEndSlot.setAttribute('data-ask-composer-ext-end', '');
    el.extEndSlot.hidden = true;
    row.appendChild(el.extEndSlot);
    // The composer add-ons' end (addonCtx.endEl): an add-on's own buttons after the model, before the voice and Send.
    // setComposerExt never touches it; the add-on that puts a node here or takes one out calls ctx.refit().
    el.addonEndSlot = make('span', 'ask-composer-ext ask-composer-addon-end');
    el.addonEndSlot.setAttribute('data-chat-composer-end', '');
    el.addonEndSlot.hidden = true;
    row.appendChild(el.addonEndSlot);

    el.send = make('button', 'btn btn-primary btn-icon ask-send');
    el.send.type = 'button';
    el.send.setAttribute('data-ask-send', '');
    el.send.setAttribute('aria-label', 'Send');
    setTip(el.send, 'Send');   // updateSendStop() rewrites both while a reply runs; it does not run on a fresh open
    el.send.appendChild(lineIcon(ICONS.send, 15, 2.2));
    el.send.addEventListener('click', () => sendMessage());   // the click event must never reach sendMessage(queued)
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

  /** Never under a dialog: the welcome (app.js shows it on Chat BEFORE the route opens the page) or a confirm keeps its
   *  focus. */
  function dialogUp() { return !!doc.querySelector('.viewer-modal:not(.hidden), dialog[open]'); }
  function focusComposer() {
    // …nor under the History overlay (below 1100px): closing it hands the focus on (a pick, a delete, Escape).
    if (historyOverlayOpen() || dialogUp()) return;
    try { el.input.focus({ preventScroll: true }); } catch { try { el.input.focus(); } catch { /* detached */ } }
  }

  /** The Chat row's dot (chat/side-column.mjs paints it through onUnread): a reply ended while the page was hidden — in the open
   *  chat, or in another chat this tab asked in. `threadId` = that chat; the most recent one wins. Off clears it. */
  function setUnread(on, threadId = null) {
    if (on && threadId) st.unreadThread = threadId;
    if (!on) st.unreadThread = null;
    if (st.unread === on) return;
    st.unread = on;
    if (typeof onUnread === 'function') { try { onUnread(on); } catch { /* the dot is a nicety */ } }
  }

  /**
   * The page became visible (chat/chat-route.mjs: the #chat route) — or, with `req`, is routed: `{ threadId: null }` = home
   * (a new chat; the draft stays), `{ threadId }` = that chat. Every hidden → shown step restores the same chat's place (or pins),
   * repaints the run cards and re-previews the Sets; the FIRST one also loads the model catalog and — only for a
   * bare open() with no route — the stored chat. (`req`, not `route`: route() is the address callback below.)
   */
  function openPage(req, { focus = true } = {}) {
    if (st.destroyed) return;
    const routed = !!(req && typeof req === 'object' && Object.prototype.hasOwnProperty.call(req, 'threadId'));
    const showing = !st.open;
    if (showing) {
      st.open = true;
      // Ask worca beside the page: a route that brings the side column back shows the chat it showed, so news in ANOTHER
      // chat (the dot's) is still unseen — the dot stays until that chat shows (switchThread) or the button opens it.
      const shownId = routed ? (typeof req.threadId === 'string' && req.threadId ? req.threadId : null) : threadIdNow();
      if (st.host !== 'dock' || !st.unreadThread || st.unreadThread === shownId) setUnread(false);
      // #958: back on the chat the page left: restore that place (the bottom when it was following). Another chat,
      // or home, opens at the bottom. Only from the Chat page to the Chat page: the side column slides in from 0px wide
      // and a host move changes the width, so a pixel place taken there lands on another message — it shows at the bottom.
      const back = st.leftAt;
      st.leftAt = null;
      const samePlace = back && back.host === 'page' && st.host === 'page';
      if (samePlace && back.threadId === shownId && !back.pinned) { st.pinned = false; st.restoreTop = back.top; }
      else { st.pinned = true; st.restoreTop = null; }
      ensureFirstOpen({ restore: !routed });
      composerCards().stale();   // the chat was hidden: a wizard may have saved a draft meanwhile
      scheduleFlush();
      repaintProgressCards({ hydrate: true });
      refChips.show();                               // run chips skipped the store events while hidden
      onPageChange();                                // the page may have changed while the chat was hidden
      scheduleMcpRefresh();                          // the page may have changed while Chat was hidden
      if (st.historyStale) loadHistory();            // the first show, or a refresh frame landed while hidden
      if (createVoice && voiceUsedBefore()) voice().preload();   // the mic is ready by the time it is clicked
    }
    if (routed) showThread(req.threadId);
    if (st.draftFor === undefined) {                 // a bare first open on home: no switch picked a draft
      const key = draftKeyNow();
      if (key === NEW_CHAT) showHomeDraft(); else swapDraft(key);
    }
    // Text appended while the page was hidden (openChat from another page) was measured at 0px under display:none:
    // size the textarea again now that it has a box.
    // Ask worca beside the page: a route that brings the side column back (focus:false) leaves the focus on the page.
    if (showing) {
      fitInput();
      if (el.fitBar) el.fitBar();                    // redundant in a browser (the show resizes the row), harmless
      if (focus) focusComposer();
      // Open History in Chat below 1100px: the History overlay is up, so the composer refused the focus; the overlay takes
      // it, as toggleHistory does — never <body>, and never under a dialog (the composer refused for that one too).
      if (focus && historyOverlayOpen() && !dialogUp() && (!doc.activeElement || doc.activeElement === doc.body)) { try { el.history.focus({ preventScroll: true }); } catch { /* detached */ } }
    }
  }

  /** Show chat `id` (null = home). A no-op for the chat already shown or loading, so the address echo of onRoute
   *  (hashchange → chat/chat-route.mjs enterChatView → open) never loads it twice. */
  function showThread(id) {
    const want = typeof id === 'string' && id ? id : null;
    if (st.wantThread === want) return;
    // Home that was never left (no chat shown or loading yet) is the new chat already: Open in Chat of a side column chat
    // with no row (its page scope, its Sets, its model pick) must not reset it on the way to chat/new.
    if (!want && st.wantThread === undefined && isNewChat()) { st.wantThread = null; storeThread(null); showHomeDraft(); return; }
    if (want) switchThread(want);
    else newThread();
    onToolScope();
  }

  /** The panel moved to another chat: chat/chat-route.mjs points the address at it (pushed, or swapped with `replace`). `design`:
   *  the Chat home's Design tab (#chat/new/design, an alias chat/chat-route.mjs swaps for #chat), not a chat. */
  function route(threadId, { replace = false, design = false } = {}) {
    if (typeof onRoute !== 'function') return;
    try { onRoute(threadId || null, design ? { replace, design: true } : { replace }); } catch { /* the address is a nicety */ }
  }

  /**
   * Append a plain-text reference to the composer WITHOUT sending, so several can
   * stack and the user presses send once. The caller routes to Chat first
   * (chat/chat-route.mjs openChat); a hidden page keeps the text for its next show. Returns false when
   * there is nothing to add.
   */
  function appendToComposer(text) {
    const add = String(text ?? '').trim();
    if (!add || st.destroyed) return false;
    el.input.value = appendDraftText(el.input.value, add);
    st.hist = { idx: -1, draft: '' };              // an edit ends a history walk, as typing does
    fitInput();                                    // a programmatic write fires no input event
    focusComposer();
    try { el.input.selectionStart = el.input.selectionEnd = el.input.value.length; } catch { /* jsdom */ }
    return true;
  }

  /** The page was hidden (app.js: another route). Voice stops and popovers close; focus belongs to the next page. */
  function closePage() {
    if (!st.open) return;
    // #958: display:none drops the scroller's offset: remember it (and the pin) for a return to this chat. A switch
    // still loading has no place worth keeping.
    const loading = typeof st.wantThread === 'string' && st.wantThread !== st.threadId;
    st.leftAt = st.threadId && !loading ? { threadId: st.threadId, top: el.transcript.scrollTop, pinned: st.pinned, host: st.host } : null;
    st.scrollSeen = null;   // display:none drops the offset; the restore write sets a fresh baseline
    stopVoice();
    closePopover({ focusTrigger: false });
    if (historyOverlayOpen()) setHistoryOpen(false, { persist: false });
    st.open = false;
  }

  /** Home (no message yet) or thread — CONTRACT §1 `chat-page[data-view]` — and the ONE composer follows: the hero
   *  slot on home, the dock on a thread. A chat still loading (a routed open from home, Back to a chat) is a thread
   *  already: home never flashes before it, and P6's home never starts a visit for it. No animation here (P6 adds
   *  the FLIP); keyboard focus survives the move. */
  function syncView() {
    if (!el.page) return;
    const loading = typeof st.wantThread === 'string' && st.wantThread !== st.threadId;
    // A chat with a design and no message yet (its first message on its way, a chat made again after Delete all) is a
    // thread: its design shows above the composer, never under the home's hero.
    const designed = !!st.designThread && st.designThread === st.threadId;
    const home = !loading && !designed && (!st.model || st.model.messages().length === 0);
    const view = home ? 'home' : 'thread';
    if (el.page.dataset.view !== view) el.page.dataset.view = view;
    // A new chat is already what New chat would make: the head's button hides (chat-shell.css).
    const fresh = home ? 'yes' : 'no';
    if (el.page.dataset.fresh !== fresh) el.page.dataset.fresh = fresh;
    const slot = home && st.host !== 'dock' ? el.heroSlot : el.chatDock;   // the side column has no hero: its composer stays docked
    if (el.composer.parentNode !== slot) {
      const hadFocus = el.composer.contains(doc.activeElement);
      slot.appendChild(el.composer);
      if (hadFocus) focusComposer();
    }
    paintHistoryCurrent();
    st.moments?.refresh();                           // a view, host or thread switch: the track follows it
    st.widgets?.relayout();                          // …and the widgets (a no-op while nothing changed)
  }

  /** A chat with a design (thread.designId) mounts its design (designChat, app.js) in the slot above the composer: the
   *  plan, the build's questions and feed, the head's kind and ⋯, and its pins, Point and gear in the composer. The
   *  chat stays a chat: this transcript draws its messages and the design's cards. Any other thread, or none, gives the
   *  slot back. */
  function syncDesign(thread) {
    const clearHead = () => { el.headSlot.replaceChildren(); el.headSlot.hidden = true; };
    const want = designChat && designChat.enabled?.() !== false && thread && typeof thread.id === 'string' && typeof thread.designId === 'string' && thread.designId
      ? thread.id : null;
    // The chats list is as the person left it (open by default) on a design's chat, as on any chat.
    // The same chat on the same design keeps its dock; a new list of the chat's designs only repaints the head's switch.
    if (want === st.designThread && (!want || thread.designId === st.designId)) {
      if (want && Array.isArray(thread.designs) && designsKey(thread.designs) !== designsKey(st.designs)) {
        st.designs = thread.designs.slice();
        try { designChat.setDesigns?.(st.designs); } catch { /* the dock's own trouble */ }
      }
      syncView();
      return;
    }
    if (st.designThread) { setComposerExt(null); try { designChat.unmount(); } catch { /* the dock's own trouble */ } }
    clearHead();
    st.designThread = want;
    st.designId = want ? thread.designId : null;
    st.designs = want && Array.isArray(thread.designs) ? thread.designs.slice() : [];
    el.designSlot.hidden = !want;
    el.designSlot.toggleAttribute('data-inline', !!want);
    placeDesignSlot(!!want);
    const mine = ++st.designMount;   // every remount or unmount: an older studio's late setComposer is ignored (A → B → A too)
    if (want) {
      el.headSlot.hidden = false;
      // The dock sends through this composer (setComposer): its pins, Point and gear join it, and its payload rides each send.
      try { designChat.mount(el.designSlot, { threadId: want, designId: thread.designId, designs: st.designs, onSwitch: (designId) => switchTo(want, designId), headSlot: el.headSlot, setTitle: (text) => paintTitle(text), setComposer: (ext) => (st.designMount === mine ? setComposerExt(ext) : null) }); }
      catch (e) { console.warn('[worca] the design chat failed to open', e); }
    }
    syncView();
  }
  /** The chat's designs as one comparable string (id, title, kind each). */
  function designsKey(list) {
    return (Array.isArray(list) ? list : []).map((d) => [d?.id, d?.title, d?.kind].join('\u0001')).join('\u0002');
  }
  /** The head's switch picked another design of chat `threadId`: it becomes the active one (focusDesign), and a refusal
   *  leaves the design that shows and says why. */
  async function switchTo(threadId, designId) {
    const r = await focusDesign(threadId, designId);
    if (!r.ok && r.code !== 'NOT_HERE') notify({ tone: 'err', title: failedTitle(r.error, 'Could not switch the design', 'The design may not have been switched'), detail: r.error, key: `ask-design-${threadId}` }, { doc });
    return r;
  }
  /** Make design `designId` chat `threadId`'s active one on the server (the Design tab in front, the head's switch), and
   *  show it. One PATCH at a time: a focus asked while one is in flight answers with that chain, which sends the last
   *  design asked for once the earlier answer is in, so the server ends on the last tab focused whatever the answer
   *  order. A refresh asked meanwhile (the PATCH's own design-attached frame) reads the chat once, after the chain.
   *  The chain is the chat's own (keyed by `threadId`): another chat's focus and refresh never join it or wait on it.
   *  → {ok:true} | {ok:false, code, error?}: NOT_HERE when the chat is not the one on screen with its design. */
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
          ++st.designGen;   // a refresh asked before this answer never paints over it
          syncDesign({ ...body.thread, id: threadId });
          return { ok: true };
        }
        return { ok: false, code: body && body.code, error: (body && typeof body.error === 'string' && body.error) || (res ? `HTTP ${res.status}` : UNREACHABLE_DETAIL) };
      } finally {
        st.focusChains.delete(threadId);   // a later focus of this chat joined this record, so it is still this one
        if (rec.refresh) void refreshDesign(threadId);
      }
    })();
    return rec.promise;
  }
/** Chat `threadId`'s designs changed elsewhere (start_design, a switch in another tab, a delete): read the chat again
   *  and show its active design. Only the newest answer paints, and only for the chat still on screen; a failed read
   *  keeps what shows. */
  async function refreshDesign(threadId) {
    if (st.destroyed || !threadId || st.threadId !== threadId) return;
    const chain = st.focusChains.get(threadId);
    if (chain) { chain.refresh = true; return; }   // read once, after this chat's focus in flight
    const my = ++st.designGen;
    let snap = null;
    try {
      const res = await fetch(`/api/ask/threads/${threadId}`);
      snap = res && res.ok ? await res.json() : null;
    } catch { snap = null; }
    if (st.destroyed || my !== st.designGen || st.threadId !== threadId) return;
    if (snap && snap.thread) syncDesign({ ...snap.thread, id: threadId });
  }
  /** The design slot's place: after the transcript's last message (`inline`, a chat with a design), else beside the
   *  transcript, hidden (any other chat). */
  function placeDesignSlot(inline) {
    if (inline) { if (el.designSlot.parentNode !== el.transcript) el.transcript.appendChild(el.designSlot); }
    else if (el.designSlot.previousSibling !== el.transcript) el.transcript.after(el.designSlot);
  }
  /** The chat's title, in the Chat page's head and on the side column's chats menu button. */
  function paintTitle(text) {
    el.title.textContent = text;
    if (el.sideThreadLabel) el.sideThreadLabel.textContent = text;
  }
  function threadIdNow() { return (typeof st.wantThread === 'string' ? st.wantThread : st.threadId) || null; }
  /** The chat opens a page itself (a topic row, Manage in Connectors, a run card's Open run): where the side column
   *  covers the page it steps aside first (chat/chat-page.mjs sideActions.uncover), so that page shows. A no-op elsewhere. */
  function uncoverSide() {
    if (sideActions && typeof sideActions.uncover === 'function') sideActions.uncover();
  }
  function goToPage(href) {
    uncoverSide();
    if (win.location.hash !== href) win.location.hash = href.slice(1);
    // Beside the page (> 1080px) the column stays: a topic row or Manage in Connectors left with its menu, so the field
    // takes the focus, never <body>. Where the column stepped aside, uncover() gave it to the header button already.
    if (st.open && st.host === 'dock' && (!doc.activeElement || doc.activeElement === doc.body)) focusComposer();
  }

  // ---- Ask worca beside the page: the side column host ----------------------------
  /** The ONE chat page is shown by the Chat section ('page') or by the side column ('dock'): chat/side-column.mjs moves the root, this
   *  changes its looks (style.css .chat-page[data-host="dock"]) and its History (a dropdown in the column, the stored
   *  choice on the Chat page). Nothing is rebuilt or refetched: the thread, a live reply, the queue and the scope come along. */
  function setHost(next) {
    if ((next !== 'page' && next !== 'dock') || next === st.host || st.destroyed) return;
    st.host = next;
    el.page.dataset.host = next;
    closePopover({ focusTrigger: false });
    syncMeterPopup();
    setHistoryOpen(next === 'dock' ? false : initialHistoryOpen(), { persist: false });
    syncView();
    onPageChange();
    applyPin();                                      // a moved scroller can come back at the top: a pinned reply stays at the bottom
    if (next === 'dock' && st.recentStale) loadRecent();   // the Chat page skipped them (its view was not All)
  }
  /** A chat with no row yet (home): no thread, none loading. */
  function isNewChat() { return !st.threadId && typeof st.wantThread !== 'string'; }
  /** A new chat in the side column starts in the page's project or workspace (getPageScope; null = No project) and
   *  follows the page until the person picks in the pill or sends (L3). No PATCH: there is no row yet. */
  function followPageScope() {
    let next = null;
    try { next = getPageScope(pageContext()); } catch { next = null; }   // a chip left out is out of the scope too
    const want = next && next.pinned === true && (next.projectKey || next.workspaceId)
      ? { pinned: true, projectKey: next.projectKey || null, workspaceId: next.projectKey ? null : next.workspaceId, label: next.label || null }
      : { pinned: false };
    const cur = st.scope;
    if (cur.pinned === want.pinned && (cur.projectKey || null) === (want.projectKey || null) && (cur.workspaceId || null) === (want.workspaceId || null)) return;
    setScope(want, { persist: false, focus: false });
    if (want.pinned && !want.label) resolveScopeLabel();
  }
  /** The side column's home: what to ask about this page (ask-side-suggest.mjs), the newest chats, the way to the rest. */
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
  /** A recent chat's topics: the first one's name plus "+N", every name in the hover. Display-only. */
  function threadTopics(t) {
    const list = validContexts(t.contexts);
    if (!list.length) return null;
    const name = (c) => c.label || c.id;
    const span = make('span', 'ask-side-recent-topics', list.length > 1 ? `${name(list[0])} +${list.length - 1}` : name(list[0]));
    span.title = list.map((c) => `${name(c)}${c.source === 'chat' ? ' (mentioned)' : ''}`).join('\n');
    return span;
  }
  /** A recent chat's meter line: the start date leads, bold on the primary ink, then topics · context fill · cost ·
   *  agents in the meter's grey. An unusable createdAt drops the date and its separator with it. */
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
  /** The newest three chats of `threads` by activity: a Chats page puts pinned chats first, the recent rows do not. */
  function setRecent(threads) {
    const at = (t) => { const ms = Date.parse(t.updatedAt || t.createdAt || ''); return Number.isFinite(ms) ? ms : 0; };
    st.recent = (Array.isArray(threads) ? threads : []).filter((t) => t && t.id).sort((a, b) => at(b) - at(a)).slice(0, 3);
    paintSideRecent();
  }
  /** The recent rows when the Chats column's view cannot tell them: the All view's first page in activity order (pinned
   *  chats lead it, so a full page, not three). Only in the side column — setHost catches up; the newest answer wins and a
   *  failed one keeps the rows on screen. */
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
  /** Chats that are gone (a delete; a history clear, null = every one) leave the recent rows, whatever the column's view. */
  function dropRecent(ids) {
    const next = ids ? st.recent.filter((t) => !ids.includes(t.id)) : [];
    if (next.length === st.recent.length) return;
    st.recent = next;
    paintSideRecent();
  }
  function paintSideRecent() {
    if (!el.sideRecent) return;
    // Every page change repaints the empty state (a live run: every frame); rows rebuilt under a press or a keyboard focus
    // lose it, so only a change to what they show (a chat, its meter, its "3m ago") rebuilds them.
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
      b.addEventListener('click', () => { showThread(t.id); route(t.id); focusComposer(); });   // the row leaves with the empty state
      return b;
    }));
    el.sideRecentBox.hidden = !st.recent.length;
  }
  /** A suggestion's prefill (chat/home-app.mjs chatPrefill's rule): an empty composer takes it as is, a draft gets it on a new line.
   *  Nothing is sent. */
  function prefillComposer(text) {
    if (el.input.value.trim()) { appendToComposer(text); return; }
    el.input.value = text;
    el.input.dispatchEvent(new win.Event('input', { bubbles: true }));
    focusComposer();
    try { el.input.selectionStart = el.input.selectionEnd = text.length; } catch { /* jsdom */ }
  }

  // ---- layout changes ---------------------------------------------------------
  /** A window resize, the conversation column changing width with none (the rail, the history column, the run
   *  panel), or the transcript column growing with no frame (a card's graph or a registered card that grows from
   *  the run store — the ResizeObservers at the mount): card graphs re-measure, a pinned transcript stays at the
   *  bottom and an open context popover re-anchors. */
  function onWinResize() {
    if (st.destroyed || !st.open) return;
    // Ask worca beside the page: the side column slides in from 0px wide (and the grip narrows it), so a draft — or the
    // placeholder — measured while the field was narrow wraps differently now: fit it again when its width changes.
    const fitW = el.input.clientWidth;
    if (fitW !== st.fitW) { st.fitW = fitW; fitInput(); }
    // Narrowed past 1100px with the push column open: as an overlay it would cover the chat (and the focused composer).
    // Close it, as a load at that width does (initialHistoryOpen); the stored choice is kept.
    if (st.historyAsPush && overlayMode() && historyOpen()) setHistoryOpen(false, { persist: false });
    // Widened past 1100px with the overlay open: a push column now — narrowing again closes it too.
    if (historyOpen() && !overlayMode()) st.historyAsPush = true;
    paintHistory();                                  // crossing 1100px turns the column into an overlay, or back
    relayoutCards();
    applyPin();
    st.moments?.refresh();
    if (st.popover && st.popover.trigger === el.ctxBtn) anchorCtxPopover(st.popover.panel, el.ctxBtn);
  }

  // ---- keyboard + pointer routing ------------------------------------------
  function containsNode(rootEl, t) { return !!(t && t.nodeType && rootEl.contains(t)); }

  /** A dialog over the page (confirmModal, the stop modal, a viewer…) or a running tour owns Escape. */
  function modalUp() {
    return !!doc.querySelector('.viewer-modal:not(.hidden), .guide-layer');
  }

  /** Escape is the page's only while something of it is open: a popover. app.js's capture-phase Escape arms ask
   *  this BEFORE onDocKeydown closes anything. Never under a dialog, never from the terminal pane (vim, less), never
   *  one another handler already took (one Escape closes one thing), never while the page is inert (the phone drawer
   *  is open over it). */
  function ownsKey(e) {
    if (e.key !== 'Escape' || e.defaultPrevented || st.destroyed || !st.open || modalUp() || el.page.closest('[inert]')) return false;
    if (e.target && typeof e.target.closest === 'function' && e.target.closest('.term-pane')) return false;
    // A menu or group picker the Chats column opened closes itself first: one Escape closes one thing.
    if (doc.querySelector('.wfv-menu, .group-picker')) return false;
    return !!st.popover || historyOverlayOpen() || !!st.moments?.cardOpen() || !!st.widgets?.sheetOpen?.();
  }

  function onDocKeydown(e) {
    if (!ownsKey(e)) return;
    e.preventDefault();
    if (st.widgets?.sheetOpen?.()) { st.widgets.closeSheet(); return; }   // the widgets' sheet first (plan 02 C13)
    if (st.moments?.dismiss()) return;               // the moment card sits on top: it goes first
    if (st.popover) { closePopover({ focusTrigger: true }); return; }
    setHistoryOpen(false, { persist: false });       // the overlay (below 1100px) closes; focus back on its toggle
    try { historyToggle().focus(); } catch { /* detached */ }
  }

  /** A press outside the open popover (and its trigger) closes it. The page itself never closes on a press — the
   *  router owns it. A dialog (a confirm opened from a popover), the diff comment card, the shared terminal and the
   *  top bar search keep the popover. */
  function onDocPointerdown(e) {
    if (st.destroyed || !st.open) return;
    const t = e.target;
    if (!t || typeof t.closest !== 'function') return;
    // The side column's chats menu: its scrim covers only the column, so a press on the page beside it closes it too —
    // never one in a menu, group picker or keys sheet the Chats column opened (they sit outside the page, as dialogs do).
    if (st.host === 'dock' && historyOverlayOpen() && !el.page.contains(t) && !t.closest('.viewer-modal, #confirm-modal, .wfv-menu, .group-picker, .keys-modal')) setHistoryOpen(false, { persist: false });
    if (!st.popover) return;
    if (st.popover.panel.contains(t) || st.popover.trigger.contains(t)) return;
    if (t.closest('.viewer-modal, #confirm-modal, .info-bubble, .mention-popup, .hd-cmt-card, .term-pane, .tsearch')) return;
    closePopover({ focusTrigger: false });
  }

  // ---- popover primitive (spec §10.6 .ask-pop) ------------------------------
  function closePopover({ focusTrigger = true } = {}) {
    const p = st.popover;
    if (!p) return;
    st.popover = null;
    p.panel.remove();
    if (p.onClose) { try { p.onClose(); } catch { /* ignore */ } }
    if (focusTrigger) { try { p.trigger.focus(); } catch { /* ignore */ } }
  }

  function menuItems(panel) { return [...panel.querySelectorAll('[role="menuitem"]:not([disabled]),[role="menuitemcheckbox"]:not([disabled]),[role="menuitemradio"]:not([disabled])')]; }

  function onPopKeydown(e) {
    const p = st.popover;
    if (!p) return;
    const items = menuItems(p.panel);
    if (!items.length) return;
    const idx = items.indexOf(doc.activeElement);
    const go = (i) => { const item = items[(i + items.length) % items.length]; item.tabIndex = 0; try { item.focus(); } catch { /* ignore */ } };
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
    // The composer's own popovers ride the composer (it moves between the hero slot and the dock); every other one
    // (a card's chip picker, the @-popover, the History popover) is anchored to the conversation column.
    (el.composer && el.composer.contains(trigger) ? el.composer : el.sheet).appendChild(panel);
    // refreshOn(dirty) → true re-runs build() on that flush (chat/stream.mjs), so an
    // OPEN popover follows the live meters / worktrees instead of freezing at open.
    // refresh(panel) is the server-fed twin: scheduleThreadsRefresh calls it
    // (debounced) on out-of-turn frames the model never sees.
    st.popover = { panel, trigger, onClose: onClose || null, build, refreshOn: refreshOn || null, refresh: refresh || null };
    const first = menuItems(panel)[0];
    if (first) { first.tabIndex = 0; try { first.focus(); } catch { /* ignore */ } }
    return panel;
  }

  /** Rebuild an open popover in place. Keyboard focus inside it moves to the item at the same place in
   *  the new list (or to the trigger when the list got shorter than that), so Escape and the arrows keep working. */
  function rebuildPopover(pop) {
    const at = pop.panel.contains(doc.activeElement) ? menuItems(pop.panel).indexOf(doc.activeElement) : null;
    pop.panel.replaceChildren();
    pop.build(pop.panel);
    if (at === null) return;
    const item = at >= 0 ? menuItems(pop.panel)[at] : null;
    if (item) item.tabIndex = 0;
    try { (item || pop.trigger).focus(); } catch { /* ignore */ }
  }

  function menuItem(className, onPick) {
    const b = make('button', `menu-item ask-pop-item ${className}`.trim());
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    b.tabIndex = -1;
    if (onPick) b.addEventListener('click', onPick);
    return b;
  }

  // ---- the History column (worca Chat P1) -----------------------------------
  // CONTRACT §1 aside.chat-history: the Chats column's host (chats-column.mjs, mounted by mountChats). A push column, an
  // overlay with a scrim below 1100px (style.css). The page's data-history attribute is the truth (setHistoryOpen, P4
  // reads and sets it).
  function buildHistory() {
    const aside = make('aside', 'chat-history');
    aside.setAttribute('data-chat-history', '');
    aside.id = 'chat-history';
    aside.setAttribute('aria-label', 'Chats');
    aside.tabIndex = -1;                             // the overlay takes focus when it opens (toggleHistory)
    // Below 1100px the column is an overlay over the chat: focus leaving it (Tab past the last row, Shift+Tab out)
    // closes it, so the keyboard never walks the controls hidden under it. A menu, picker or dialog it opened keeps it.
    aside.addEventListener('focusout', (e) => {
      const to = e.relatedTarget;
      if (!historyOverlayOpen() || !to || aside.contains(to) || (typeof to.closest === 'function' && to.closest('.viewer-modal, .wfv-menu, .group-picker, .keys-modal'))) return;
      setHistoryOpen(false, { persist: false });
    });
    return aside;
  }
  // ---- Chats column (#948 s2) -----------------------------------------------------------------------------------
  let chatsCol = null;
  /** The chats list's View › Show is Designs (or not): its New names what it starts. The column reloads itself. */
  function setListDesigns(on) {
    st.listDesigns = !!on;
    if (!el.listNew) return;
    const name = st.listDesigns ? 'New design' : el.listNewName;
    el.listNew.title = name;
    el.listNew.setAttribute('aria-label', name);
  }
  /** The head's one New chat: a + right after the list toggle (mock 11). It carries [data-ask-new-btn], which the add-ons'
   *  capture-phase listeners read (chat/home-flip.mjs arms the glide, chat/intent.mjs drops the intent). Below 1100px
   *  the overlay closes first, as after a pick, so the new chat has its room and newThread() can focus its composer.
   *  `words` is the visible text; the list's copy reads "New", and the accessible name keeps "New chat ⌥⌘N". */
  function newChatPlus(words = 'New chat', { list = false } = {}) {
    // Like the Runs page's New run: a small primary button with its icon and its words (the key stays in the tooltip).
    // The list's New under View › Show › Designs (st.listDesigns) goes to the Chat home's Design tab (chat/chat-route.mjs's alias).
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
  function mountChats() {
    el.page.dataset.chats = 'on';
    el.listNew = newChatPlus('New', { list: true });   // New chat at the end of the chats list's head (the head's own shows only while the list is folded)
    el.listNewName = el.listNew.getAttribute('aria-label');
    el.listNew.classList.add('chat-list-new');
    // The page's How it works button (app.js: chatDeps.howtoButton, one per call) ends the list's head. The chat's own
    // head carries a second one while the list is folded (a phone, a folded column), as it does New chat: paintHistory.
    el.listHowto = chatDep('howtoButton', doc) || null;
    const currentId = () => (typeof st.wantThread === 'string' ? st.wantThread : st.threadId);
    const openChat = (id) => {
      const overlay = historyOverlayOpen();
      if (overlay) setHistoryOpen(false, { persist: false });   // the overlay gives the chat its room
      showThread(id);
      route(id);
      if (overlay) focusComposer();                // the picked row is hidden now: focus goes to the chat
    };
    chatsCol = mountChatsColumn({ host: el.history, newButton: el.listNew, howtoButton: el.listHowto, fetch, storage, win, now, level: () => currentLevel(doc),
      scopeName: (sc) => chatDep('scopeName', sc) || '', currentId,
      onOpen: openChat,
      // A run under its chat (View › Runs › Under chats): its Runs list row, and a click opens the run on the Runs page.
      runRows: (refs) => chatDep('chatRunRows', refs) || [],
      onOpenRun: (ref, chatId) => {
        if (chatId && chatId !== currentId()) openChat(chatId);
        else if (historyOverlayOpen()) setHistoryOpen(false, { persist: false });
        chatDep('openRun', ref);
      },
      onRename: (r) => { void renameThread(r); }, onDelete: (r) => { void deleteThread({ id: r.id, title: r.title }); },
      onHelp: (opener) => openChatKeys(opener),
      flagOn: (k) => flagOn(k, doc), confirm: (o) => confirm(o), requestRefresh: () => scheduleThreadsRefresh(),
      onDesignsView: (on) => setListDesigns(on),
      // #948 s3: Delete group removed these chats; the open one goes home, as a deleted chat does (deleteThread).
      onChatsArchived: (ids) => onChatsClosed(ids),
      onChatsGone: (ids) => {
        onChatsClosed(ids);
        for (const id of ids) { if (readStoredThread() === id) storeThread(null); st.askedIn.delete(id); st.queues.delete(id); }
        forgetDrafts(ids);
        if (st.unread && ids.includes(st.unreadThread)) setUnread(false);   // the dot never points at a chat that is gone
        dropRecent(ids);                             // nor does the side column's Recent chats
        if (ids.includes(st.threadId) || ids.includes(st.wantThread)) {
          if (historyOverlayOpen()) setHistoryOpen(false, { persist: false });
          newThread();
          route(null, { replace: true });
        }
      },
      // Ask worca beside the page: the side column's empty state shows the newest chats. The column's list holds them
      // only in its All view in activity order (or with every chat loaded); in any other view (Needs you, Archived, A–Z
      // with more to page) they come apart (loadRecent). "Loading chats…" (a view change) and a repaint of the same
      // list keep the rows on screen.
      onThreads: (threads, _view, { loaded = true, newest = false } = {}) => {
        if (!loaded || threads === st.recentFrom) return;
        st.recentFrom = threads;
        if (!newest) { loadRecent(); return; }
        st.recentGen += 1;                           // an older apart fetch never paints over these
        setRecent(threads);
      } });
    // Ask worca beside the page: the dropdown's way to the whole list (style.css shows the footer only in the side column),
    // after the column's own parts (mountChatsColumn replaces the host's children).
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
    el.historyBtn.after(el.headPlus = newChatPlus());
    // What the chat's runs do (chat flow C19): a label, not a control, chat/widgets-column.mjs paints; hidden while none
    // is live. Before the meter: the Widgets button stays between the meter and the tools.
    el.headLive = make('span', 'chat-head-live');
    el.headLive.hidden = true;
    el.headLive.setAttribute('data-chat-head-live', '');
    el.head.appendChild(el.headLive);
    // D28: the open chat's figures, once, as the context popover's button (the composer's .ask-meter hides by CSS).
    el.headMeter = make('button', 'btn btn-sm btn-quiet chat-head-meter');
    el.headMeter.type = 'button';
    el.headMeter.setAttribute('aria-haspopup', 'menu');
    el.headMeter.setAttribute('aria-expanded', 'false');
    el.headMeter.addEventListener('click', () => openContext(el.headMeter));
    el.head.appendChild(el.headMeter);
    // The chat's Widgets button (plan 02 C11): an empty slot chat/widgets-column.mjs fills, between the meter and the tools.
    el.widgetsHead = make('span', 'chat-widgets-head');
    el.head.appendChild(el.widgetsHead);
    // The tool panel's header icons (issue 1064): an empty host app.js fills (tool-panel.mjs syncIcons). The page only:
    // the side column's head hides it by CSS.
    el.head.appendChild(Object.assign(make('span', 'tool-icons chat-tool-icons'), { role: 'group' }));
    el.head.lastChild.setAttribute('data-tool-icons', '');
    el.head.lastChild.setAttribute('aria-label', 'Tools');
    // How it works is the last thing on the head's row, after the tools, as it ends the list's head.
    el.headHowto = chatDep('howtoButton', doc) || null;
    if (el.headHowto) el.head.appendChild(el.headHowto);
    paintHistory();
    updateMeters();
    loadHistory();                                // hidden (a boot on another page): stale until Chat shows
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
    openKeysSheet({ doc, opener, page: 'chat', advanced: levelShows(currentLevel(doc), 'advanced'), fallback: () => chatsCol && chatsCol.focusTarget() });
  }
  function onChatKeys(e) {
    if (!chatsCol || !st.open || st.destroyed || e.defaultPrevented || modalUp() || el.page.closest('[inert]')) return;
    const t = e.target;
    // Ask worca beside the page: the side column takes the Chat keys only from inside it — the page beside it keeps its own.
    if (st.host === 'dock' && !(t && el.page.contains(t))) return;
    const inField = !!(t && typeof t.closest === 'function' && t.closest(LIST_FIELD));
    const act = chatPageKeyAction({ key: e.key, code: e.code, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, inField }, { mac: isMac(win) });
    if (act) {
      e.preventDefault();
      if (act === 'new-chat') el.headPlus.click();              // the click the intent / home-flip hooks see
      else if (act === 'toggle-list') toggleHistory();
      else if (act === 'focus-list') { if (!historyOpen()) setHistoryOpen(true, { persist: !overlayMode() }); chatsCol.focusList(); }
      else {
        const id = chatsCol.neighbour(st.threadId, act === 'next-chat' ? 1 : -1);
        if (id) { showThread(id); route(id); }
      }
      return;
    }
    // [ and ]: the previous or next moment of the Chat page's conversation. In a text field the key types.
    const jump = momentKeyAction({ key: e.key, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, inField });
    if (jump && st.host === 'page' && st.moments?.step(jump === 'next' ? 1 : -1)) { e.preventDefault(); return; }
    if (e.key === '?' && !inField && !e.metaKey && !e.ctrlKey && !e.altKey && !st.popover && !doc.querySelector('.wfv-menu, .keys-modal')) {
      e.preventDefault();
      openChatKeys(t);
    }
  }

  /** The column is an overlay below 1100px and always in the side column (a dropdown under its head). */
  function overlayMode() { return st.host === 'dock' || (win.innerWidth || 0) < HISTORY_OVERLAY_BELOW; }
  /** The control that opens the column: the History button on the Chat page, the chats menu in the side column. */
  function historyToggle() { return st.host === 'dock' ? el.sideThread : el.historyBtn; }
  function historyOpen() { return !!el.page && el.page.dataset.history === 'open'; }
  function historyOverlayOpen() { return historyOpen() && overlayMode(); }
  /** Closed under an overlay width; else the stored choice; else open: Chat shows its chats list by default. */
  function initialHistoryOpen() {
    if (overlayMode()) return false;
    let stored = null;
    try { stored = storage.getItem(HISTORY_KEY); } catch { stored = null; }
    return stored !== 'closed';
  }
  /** Open or close the column — synchronously, on the page's data-history. persist:false keeps the stored choice
   *  (an overlay's open/close). */
  function setHistoryOpen(open, { persist = true } = {}) {
    if (!el.page) return;
    el.page.dataset.history = open ? 'open' : 'closed';
    st.historyAsPush = !!open && !overlayMode();
    if (open && overlayMode()) st.widgets?.closeSheet?.();   // one overlay at a time: the Chats list over the widgets' sheet
    paintHistory();
    if (persist) { try { storage.setItem(HISTORY_KEY, open ? 'open' : 'closed'); } catch { /* a remembered choice is a nicety */ } }
  }
  function toggleHistory() {
    const opening = !historyOpen();
    setHistoryOpen(opening, { persist: !overlayMode() });
    if (opening && st.open) loadHistory();          // fresh rows whenever the column opens
    // The overlay sits before the chat in the DOM: keyboard users land in it, not behind it.
    if (opening && overlayMode()) { try { el.history.focus({ preventScroll: true }); } catch { /* detached */ } }
  }
  /** The toggle's pressed state and the overlay's scrim follow the column. */
  function paintHistory() {
    if (!el.page) return;
    const open = historyOpen();
    if (el.historyBtn) el.historyBtn.setAttribute('aria-pressed', String(open));
    if (el.sideThread) el.sideThread.setAttribute('aria-expanded', String(open && st.host === 'dock'));
    if (el.scrim) el.scrim.hidden = !(open && overlayMode());
    // How it works belongs to the Chat page: beside another page (the dock) that page has its own. On the Chat page
    // it is the list's while the list shows, the head's while it is folded.
    const docked = st.host === 'dock';
    if (el.listHowto) el.listHowto.hidden = docked;
    if (el.headHowto) el.headHowto.hidden = docked || open;
    st.widgets?.relayout();                          // the Chats list pushes the page; every resize and host change come here too
  }

  /** Refresh the Chats column. While Chat is hidden it only marks the list stale; the next show fetches it. */
  function loadHistory() {
    if (!chatsCol) return;
    if (!st.open) { st.historyStale = true; return; }
    st.historyStale = false;
    void chatsCol.refresh().then((ok) => { if (ok === false) st.historyStale = true; });   // failed: the next show asks again
  }

  /** A refresh frame landed (a run some chat follows moved, a turn started or ended, a question notice, a title):
   *  refetch the list, debounced — a run transition fans out one frame per linked chat. Sits BEFORE
   *  pushServerFrame's threadId filter: the frame is usually for ANOTHER chat. While Chat is hidden it only marks the
   *  list stale; the next show fetches it. */
  function scheduleThreadsRefresh() {
    if (st.destroyed) return;
    if (!st.open) { st.historyStale = true; return; }
    if (st.threadsRefresh) return;
    st.threadsRefresh = setTimeout(() => {
      st.threadsRefresh = null;
      if (st.destroyed) return;
      if (st.open) loadHistory();
      else st.historyStale = true;                   // Chat was left inside the debounce: the next show fetches it
    }, THREADS_REFRESH_MS);
    if (st.threadsRefresh && typeof st.threadsRefresh.unref === 'function') st.threadsRefresh.unref();
  }

  /** Mark the chat the page shows (or is loading). */
  function paintHistoryCurrent() {
    if (chatsCol) chatsCol.paintCurrent();
  }

  // ---- the page beside the chat (its scope menu: chat/scope-menu.mjs) -------
  /** Ask worca beside the page: what a message (and the MCP preview) says about the page — the page context minus the
   *  chips the person left out (ask-page-chips.mjs withoutChips), read at send time. */
  function pageContext() {
    const page = getPageContext() || {};
    if (!st.leftOut.size) return page;
    return withoutChips(page, readPageChips(), st.leftOut);
  }
  function readPageChips() {
    try { const c = getPageChips(); return Array.isArray(c) ? c : []; } catch { return []; }
  }
  /** The page on screen changed (a route, a Details tab, a Diff file, a chip left out) or the chat was shown. */
  function onPageChange() {
    paintPageChips();
    if (st.host === 'dock' && st.scopeFollowsPage && isNewChat()) followPageScope();
    paintSideEmpty();
  }
  /** The composer's page chips (getPageChips): each names a part of the page on screen, its × leaves it out of the next
   *  messages. leftOut keeps only ids on screen, so a chip comes back on a later visit; a left-out run takes its file. */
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
      if (!st.scope.pinned) scheduleMcpRefresh();   // No project: the page is what the Sets preview reads
      focusComposer();
    });
    c.appendChild(x);
    return c;
  }

  // ---- worktrees (P4 §10) ---------------------------------------------------
  function setWorktrees(list) {
    const ids = (l) => l.map((w) => w && w.worktreeId).join(',');
    const next = Array.isArray(list) ? list : [];
    if (ids(next) !== ids(st.worktrees)) scheduleMcpRefresh();   // an open worktree brings its project's sets (D17)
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
        // The model owns the list (ask-worktrees frames land there too) and the
        // flush repaints an open popover; the count is ALSO written synchronously
        // — deleteWorktree and the tests read it right after the awaited refetch.
        if (st.model) { st.model.setWorktrees(list); scheduleFlush(); }
        setWorktrees(list);
        return st.worktrees;
      });
  }

  /** DELETE `url`; a refusal (`title`) or a network failure (`lost`) raises an error toast in this panel's own
   *  document (#555). Returns true only when the server accepted it. */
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
    await refreshWorktrees();   // the refetch shows the truth either way
  }

  // ---- context popover (window fill, topics, agents, worktrees) -------------
  /** The open chat's topics; an open context popover (whatever opened it) is rebuilt in place (same node, focus kept). */
  function setContexts(list) {
    st.contexts = validContexts(list);
    const pop = st.popover;
    if (pop && pop.build === buildCtxPopover) rebuildPopover(pop);
    emitWatch('context');
  }

  const CTX_POP_WIDTH = 340;                                      // .ask-pop-ctx width

  /** The chat's sub-agent blocks, in transcript order. */
  function agentBlocks() {
    const agents = [];
    if (st.model) {
      for (const row of st.model.messages()) {
        for (const b of row.blocks || []) if (b && b.kind === 'agent') agents.push(b);
      }
    }
    return agents;
  }
  const copyPath = (path) => { try { win.navigator.clipboard.writeText(path); } catch { /* unsupported */ } };
  /** What the Context renderer draws: the window, the topics, the agents and (git on) the worktrees. The agents keep
   *  their Expert gate on the box (data-min-level), so a level change shows or hides them live. A chat that cannot
   *  start sub-agents (chatSpawnsAgents) has no Agents section, unless it already holds some (an engine switch). */
  function contextData() {
    const c = currentCtx();
    const thread = st.model && typeof st.model.thread === 'function' ? st.model.thread() : null;
    const agents = agentBlocks();
    return { ctx: c.ctx, win: c.win, turns: c.turns, contexts: st.contexts, agents, worktrees: st.worktrees,
      showAgents: agents.length > 0 || chatSpawnsAgents(thread && thread.mode, pickerEngine()), showWorktrees: gitOn(doc), now };
  }
  /** The popover's rows close it first (the Overview's rows do not: contextActions). */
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
    // Heal the worktree list on open (one snapshot GET): it lands in the model and the
    // dirty.worktrees flush rebuilds the popover — one render path.
    refreshWorktrees();
  }

  /** Right edge flush with the trigger: the meter moves with the interface level and the controls
   *  beside it, so a fixed CSS offset would miss it. Kept 6px inside its host (the composer); re-run on resize. */
  function anchorCtxPopover(panel, trigger) {
    const host = panel.parentElement || el.sheet;
    const sr = host.getBoundingClientRect();
    const tr = trigger.getBoundingClientRect();
    if (sr.width > 0) panel.style.right = `${Math.max(0, Math.min(sr.right - tr.right, sr.width - CTX_POP_WIDTH - 6))}px`;
  }

  // ---- thread actions -------------------------------------------------------
  /** `focus:false`: a chat that went away by itself (a 404, all history cleared) — the side column beside a page never
   *  takes the focus for that. */
  function newThread({ focus = true } = {}) {
    stopVoice();
    st.voiceSent = null;                // a merge never replaces a message of another chat
    st.loadGen += 1;                    // a load still in flight must not resurrect the old thread
    st.threadId = null;
    st.wantThread = null;               // home: a new chat
    swapDraft(NEW_CHAT);
    st.model = null;
    syncDesign(null);
    st.hist = { idx: -1, draft: '' };
    st.suggestDismissed = null;
    st.subscribedFor = null;
    stopElapsed();
    storeThread(null);
    paintTitle('New chat');
    st.scopeHeld = null;                // S39: a held pick belongs to the chat it was made in
    applyThreadScope(null);             // U5: a brand-new chat starts in No project
    st.scopeFollowsPage = true;         // Ask worca beside the page: in the side column it starts in the page's scope (L3)
    if (!carryAttachedScope() && st.host === 'dock') followPageScope();
    setContexts([]);
    restoreBrowserPick();               // …and on the browser-level pick, not the last chat's
    st.mcp.off = { sets: [], members: [] };   // …and with every MCP server on
    scheduleMcpRefresh();
    pruneCardEls();                     // st.model is already null — renderTranscript's keep set cannot see the old ids
    renderTranscript();
    updateMeters();
    setWorktrees([]);
    renderQueue();                      // the open chat is none: no cards (the other chats keep theirs)
    updateSendStop();
    setComposerMsg(null);
    updateAddons();                     // CONTRACT §2: the add-ons see the new (empty) chat
    emitWatch('thread');
    if (focus) focusComposer();
  }

  async function deleteThread(t) {
    closePopover({ focusTrigger: false });
    // A delete from the Chats column keeps the focus in the column (below 1100px the composer sits under the overlay).
    const from = el.history && el.history.contains(doc.activeElement) ? doc.activeElement : null;
    const back = () => {
      if (!from) { focusComposer(); return; }
      try { (from.isConnected ? from : el.history).focus({ preventScroll: true }); } catch { /* detached */ }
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
    st.askedIn.delete(t.id);                         // a stopped turn's late reply never lights the Chat row for it
    if (st.unread && st.unreadThread === t.id) setUnread(false);   // the dot never points at a chat that is gone (as ask-history-cleared)
    dropRecent([t.id]);                              // nor does the side column's Recent chats
    onChatsClosed([t.id]);
    st.queues.delete(t.id);                          // its queued messages go with it (newThread below repaints)
    forgetDrafts([t.id]);                            // …and its draft
    loadHistory();                                   // the column drops the row
    // The chat shown — or the one still loading (its GET may answer after the delete) — goes home; an overlay closes,
    // as after a pick, so the new chat has its room.
    if (st.threadId === t.id || st.wantThread === t.id) {
      if (historyOverlayOpen()) setHistoryOpen(false, { persist: false });
      newThread();                                   // clears + focuses the textarea (D14)
      route(null, { replace: true });
    } else back();
  }

  // ---- what a message is made of: its files, notices and dividers (chat/transcript.mjs places them) ---------------
  function buildAttachmentPill(b) {
    // #398: an image attachment renders as a thumbnail served by the download
    // route (sniff-verified mime, inline disposition); everything else keeps the
    // name pill. The id comes from the 202 body or the ask-message broadcast; an
    // echo without one (older server) pills until the snapshot.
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
    // The quiet line (05-1, S12): a lead ("You answered", "You pressed") in --ink-3, a space (.ask-notice is not flex),
    // then the text.
    if (typeof b.lead === 'string' && b.lead) {
      n.appendChild(make('span', 'ask-notice-lead', b.lead));
      n.appendChild(doc.createTextNode(' '));
      n.appendChild(make('span', 'ask-notice-text', b.text || ''));
    } else n.appendChild(make('span', null, b.text || ''));
    if (b.href) {
      n.appendChild(doc.createTextNode(' '));
      const a = make('a', 'ask-notice-link', b.hrefLabel || 'open');
      if (isEngineSetupNotice(b)) { a.target = '_blank'; a.rel = 'noopener'; }   // §4.6: the engine's setup docs
      a.setAttribute('href', b.href);
      n.appendChild(a);
    }
    if (b.claudeSetup && typeof openEngineSetup === 'function') {
      // Claude Code is not on this machine: Connect Claude Code says where to get it and checks again.
      n.appendChild(doc.createTextNode(' '));
      const a = make('a', 'ask-notice-link', 'Set up…');
      a.href = '#';
      a.setAttribute('data-ask-claude-setup', '');
      a.addEventListener('click', (e) => { e.preventDefault(); openEngineSetup('claude'); });
      n.appendChild(a);
    }
    if (b.mcp) {
      // MCP registry §9.1 (D17): the worktree join notice's "Sets" opens the per-chat picker (skills registry §6.8).
      n.appendChild(doc.createTextNode(' · '));
      const mcp = make('button', 'ask-notice-mcp', 'Sets');
      mcp.type = 'button';
      mcp.addEventListener('click', () => { if (el.mcpBtn) openMcpPopover(el.mcpBtn); });
      n.appendChild(mcp);
    }
    // The raw failure evidence, for those who debug: expert only — the human
    // line above is the explanation at every level.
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

  // P4 (canvas Switched): a scope switch's divider row — the new scope's icon, `Switched to <name>` and its kind chip,
  // centered between two hairlines. A project's Git/Folder chip comes from the cached /api/projects; No project and an
  // unknown project get none.
  function buildDivider(b) {
    const text = String(b.text || '');
    const d = make('div', 'ask-divider');
    d.setAttribute('role', 'separator');
    d.setAttribute('aria-label', text);
    const inner = make('span', 'ask-divider-in');
    if (b.engineSwitch) {   // #943: "Switched from Codex to Claude", between two hairlines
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

  // ---- the cards' lists (the scope label and popover, the run proposal card's ctx) -------------------------------
  // The four lists are cached for the panel's lifetime (the scope label / popover read
  // them on every open). `fresh: true` refetches and REPLACES the cache.
  function loadCardOptions({ fresh = false } = {}) {
    if (st.cardOptions && !fresh) return st.cardOptions;
    let guardrailsDefault = null;   // /api/guardrails' `default`: the four-line card's chips and Advanced read it (C11)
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
      // Verified against the GET /api/guardrails route — the envelope key is
      // `guardrails`, NOT `sets` (as new-run/guardrail-picker.mjs reads it). The
      // wrong key renders an empty select, Start posts guardrailsId:'' and
      // /api/run silently coerces that to 'permissive'.
      grab('/api/guardrails', 'guardrails'),
      grab('/api/workspaces', 'workspaces'),
    ]).then(([projects, workflows, guardrails, workspaces]) => ({ projects, workflows, guardrails, workspaces, guardrailsDefault }));
    return st.cardOptions;
  }

  // D3: as much as one message may carry; /api/run's JSON window (ui/server.mjs) is sized for it at base64's 4/3
  const RP_EXTRAS_MAX_BYTES = ATTACH_MAX_MESSAGE_BYTES;
  /** The pills as /api/run extras. {extras} or {error}. `threadId`: the card's chat, read by the caller before its first
   *  await; without one, the chat open at the call (never re-read between two files: a chat switch moves st.threadId). */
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
      extras.push({ name: p.name, dataBase64: bytesToBase64(new Uint8Array(buf)) });   // the composer's helper (:345) takes a view
    }
    return { extras };
  }

  // ---- Workflow card (spec §8.3, mockup 2026-09-05 §A-§C, plan PD4/PD7/PD12-15) ---------------------------------
  const TUNABLE_KEYS = ['model', 'effort', 'fanOut', 'askQuestions'];
  /** The answer's `nodes`: a DIFF against the proposal (the qpanel's rule, runs/question-panel.mjs renderWorkflowBody). */
  function diffNodes(base, edits) {
    const nodes = {};
    for (const [id, sel] of Object.entries(edits || {})) {
      const diff = {};
      for (const k of TUNABLE_KEYS) if (sel[k] !== undefined && sel[k] !== ((base || {})[id] || {})[k]) diff[k] = sel[k];
      if (Object.keys(diff).length) nodes[id] = diff;
    }
    return nodes;
  }

  /** The card's target: the workspace (+ member count once proposed), else the project name or key; '' on old cards. */
  const wfTargetLine = (card) => card.workspaceId
    ? `workspace · ${card.workspaceName || card.workspaceId}${Array.isArray(card.members) && card.members.length ? ` · ${card.members.length} projects` : ''}`
    : (card.projectName || card.projectKey || '');
  function wfTargetEl(text) {
    const el = make('div', 'ask-wfcard-meta ask-wfcard-target', text);
    el.setAttribute('data-ask-wf-target', '');
    return el;
  }

  /** A proposed Auto card as a NEW unsaved workflow: the graph the card shows (its well's template — the positions the
   *  card drew), every agent's template config (it carries the proposal's model and effort) with only the chips' edits
   *  applied, as Save stores them (diffNodes, then src/core/ask/workflow-deps.mjs applyTunables: '' clears a key).
   *  card.nodes is a display row whose fanOut/askQuestions are resolved defaults: never baked in. Assemble's domain is
   *  'coding'. */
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
  /** The workflow card's way into the Workflows composer (its graph well's Expand, "Open full screen in Workflows"): a
   *  saved card opens its row; a proposed one matching a saved workflow opens that row (a new copy would invite a
   *  duplicate); a NEW proposal opens as a new unsaved workflow through the build card's path (app.js
   *  askComposerActions().openBuild). null = no way in: the well shows no Expand. */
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

  /** "Saved to Workflows: <name>" under a saved card's name (#1126). The name is a real link to the row's address;
   *  with the app's openComposer the click takes the card's own way in (the Library then shows the row). */
  function savedToLine(workflowId, name) {
    const line = make('div', 'ask-wfcard-savedto', 'Saved to Workflows: ');
    const a = make('a', 'ask-wfcard-savedlink', name || workflowId);
    a.href = `#workflows/${encodeURIComponent(workflowId)}`;
    a.setAttribute('data-ask-wf-link', '');
    a.addEventListener('click', (e) => {
      if (typeof openComposer !== 'function') return;      // a bare host: the href navigates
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
    // Old cards (no target fields) stay the bare stub; otherwise the stub keeps its text and the target sits under it.
    const stub = (el) => {
      if (!target) return { el };
      const wrap = make('div', 'ask-wfcard-stubwrap');
      wrap.append(el, wfTargetEl(target));
      return { el: wrap };
    };
    if (block.state === 'declined') return stub(make('div', 'ask-card-stub', `Declined: ${name || 'workflow proposal'}`));
    if (block.state === 'failed') return stub(make('div', 'ask-card-stub ask-card-failed', `Proposal failed: ${block.error || 'unknown error'}`));
    // State modifier = `is-<state>` (v6): `ask-wfcard-${state}` would make the SAVED root carry the same class as the check line below.
    const rootEl = make('div', `ask-card ask-wfcard is-${block.state}`);
    rootEl.setAttribute('data-ask-wfcard', block.state);
    const head = make('div', 'ask-wfcard-head');
    // The name (body) is the card's one headline; the head says the state as a chip, with the round and, once saved, Auto.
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
    const editable = proposed && !matched;                       // PD4: only a NEW row takes a name and chip edits
    const wf = { nodes: {}, name };
    // The Workflows canvas rendering in a pannable well (graph/proposal-host.mjs). Its Expand opens the workflow in the
    // composer (wfOpenAction) — the only Open a proposed card has; footers read Ask's library (composerCards describe).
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
      // The chip says Saved and the tag says Auto: the line stays only when it says something new.
      if (card.adopted) saved.after(make('div', 'ask-wfcard-savedline', 'Uses a workflow you already had'));
      else if (block.workflowId) saved.after(savedToLine(block.workflowId, name));   // a new row: say where it went (#1126)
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
      // A 200 means the row exists now: drop the cached option lists so every later consumer sees it.
      save.addEventListener('click', () => postCard(block, rootEl, { state: 'saved', name: handle.getName(), nodes: diffNodes(card.nodes, wf.nodes) }, save)
        .then((out) => { if (out) st.cardOptions = null; }));
      actions.append(make('span', 'ask-card-actions-spacer'), decline, save);
    } else {
      const open = btn('link-btn ask-card-open-np', 'Open in Workflows', 'data-ask-wf-open');
      open.disabled = !(typeof openComposer === 'function' && block.workflowId);   // v7: an inert button beats a dead click
      open.addEventListener('click', () => { if (typeof openComposer === 'function' && block.workflowId) openComposer(block.workflowId); });
      // No "Run with this": the save already fired the event turn, which proposes the run
      // itself (thenRun) or offers one in chat — a card verb would only queue a second paid turn.
      actions.append(open);
    }
    rootEl.appendChild(actions);
    if (editable) {
      // PD12: paintBand re-creates the chips on every repaint, so the click is delegated from the card root.
      rootEl.addEventListener('click', (e) => {
        const chip = e.target && e.target.closest ? e.target.closest('.bchip[data-chip]') : null;
        if (!chip) return;
        const nodeEl = chip.closest('[data-node-id]');
        if (!nodeEl) return;
        e.stopPropagation();
        openChipPicker(chip, nodeEl.dataset.nodeId, card, wf, handle);
      });
    }
    rootEl.__wf = { handle, wf };                                  // tests (like the qpanel's panel.__wf)
    return { el: rootEl, handle, dispose: () => handle.destroy(), animate: proposed && !!prev && prev.state === 'building' };
  }

  /** The model · effort picker (mockup §C): the panel's popover chrome, anchored under the chip. Rows are menuitems (PD28). */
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
            const keep = list.includes(cur().effort) ? cur().effort : (list[1] || list[0] || '');   // the qpanel's rule (runs/question-panel.mjs buildTunablesTable)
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
    if (!panel) return;                                             // same chip toggled the open picker shut
    // Anchor under the chip (the composer's popovers are CSS-anchored; a chip lives anywhere in the transcript).
    const cr = chip.getBoundingClientRect();
    const sr = el.sheet.getBoundingClientRect();
    const width = 288;
    let left = cr.left - sr.left;
    if (left + width > el.sheet.clientWidth - 6) left = Math.max(6, el.sheet.clientWidth - width - 6);
    panel.style.left = `${Math.max(0, left)}px`;
    // Vertical: measured, then flipped/clamped — the sheet chops whatever hangs out of it.
    panel.style.top = `${chipPickerTop({
      top: cr.top - sr.top, bottom: cr.bottom - sr.top, panelH: panel.offsetHeight || 0, sheetH: el.sheet.clientHeight,
    })}px`;
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
    chip.setAttribute('aria-expanded', 'true');
  }

  /** POST the card endpoint; the flip FRAME renders the next state (never a local flip). Returns the body or null. */
  async function postCard(block, rootEl, body, btn = null) {
    const err = rootEl.querySelector('.ask-card-err');
    if (err) err.textContent = '';
    // `posting` marks OUR disable so the per-flush run-button sync leaves it alone.
    if (btn) { btn.disabled = true; btn.dataset.posting = '1'; }
    const release = () => { if (btn) { btn.disabled = false; delete btn.dataset.posting; } };
    const { ok, status, data: out } = await jsonResult('POST', `/api/ask/threads/${st.threadId}/cards/${block.id}`, body, { fetch });
    // v6: re-enable on success for EVERY verb. For save/decline the flip frame replaces this element within milliseconds anyway;
    // a click landing in that window is answered 409 by the route's state check (+ askCardBusy) — harmless.
    release();
    if (!ok) {
      const why = refusalText(status, out);
      // One turn per thread: the route refuses every card verb that starts one while a
      // reply streams. Say what to do instead of echoing the wire's `turn in flight`.
      if (err) err.textContent = status === 409 && why === 'turn in flight' ? 'Chat is still replying. Try again once the answer lands.' : why;
      return null;
    }
    // A failed event turn ALSO posts a system notice row (the server's failedEventTurn):
    // for save/decline the flip has already rebuilt this element, so the row is the only
    // message that survives. This line is what the run verb — which never flips — shows.
    if (out.turn && out.turn.error && err) err.textContent = `Chat could not reply: ${out.turn.error}`;
    return out;
  }

  // ---- extension cards (worca Chat CONTRACT §2, ui/public/chat/extensions.mjs) --------------------------------
  /** Call a chatDeps member at CALL time: chat/chat-page.mjs passes one mutable object and later plans reassign its members
   *  (P5 openArtifact, P2 openShipIt), so a card built before a swap reaches the new function. */
  function chatDep(name, ...args) {
    const fn = chatDeps && typeof chatDeps[name] === 'function' ? chatDeps[name] : null;
    return fn ? fn(...args) : undefined;
  }
  /** POST under the open chat's route; resolves with the parsed body, throws an Error with .status and .body on a
   *  refusal (status 0 and body null when there is no chat, no `tail` or the network failed). */
  async function postThreadJson(tail, body) {
    if (!st.threadId || !tail) throw Object.assign(new Error('no chat to post to'), { status: 0, body: null });
    try {
      return await jsonFetch('POST', `/api/ask/threads/${st.threadId}/${tail}`, body, { fetch });
    } catch (e) { throw Object.assign(e, { body: e.status ? e.data : null }); }
  }
  /** ctx.postCard: POST the card route. */
  function postCardJson(block, body) {
    return postThreadJson(block && block.id ? `cards/${block.id}` : '', body || {});
  }
  /** Shaper s5: ctx.postChanges — "Ask for changes" from a finished card (`ref` = {pipelineId} or {featureId}). The
   *  server mints the changes card; it arrives through the thread's ask-message frame. Throws {status, body} when refused. */
  function postChangesJson(ref, text) {
    return postThreadJson('changes', { ...(ref || {}), text });
  }
  /** The open chat's run link for a card / pipeline / run — pipeline id first, then the card id, then the run id —
   *  as { runId, pipelineId, status }, or null (chat flow C18: a run's line reads its status word from it before its
   *  first read, and `Run not found` only for a link that ended). */
  function runLinkFor({ cardId = null, pipelineId = null, runId = null } = {}) {
    if (!st.model) return null;
    const link = (pipelineId && st.model.runLinkByPipeline(pipelineId)) || st.model.runLinkForCard(cardId)
      || (runId ? (() => { const l = st.model.runLinks().get(runId); return l ? { runId, ...l } : null; })() : null);
    return link ? { runId: link.runId || null, pipelineId: link.pipelineId || null, status: link.status || null } : null;
  }
  /** The run proposal card's press holds, per card id (issue 6): they outlive a card rebuilt by a chat switch. */
  const proposalHolds = createCardHolds();
  /** The source branch a person picked on a proposed card, by card id: a card built again (a chat switch) shows it. */
  const proposalPicks = new Map();
  /** The panel's one set of run reads: a run's line, its card and its widget rows ask the server once a period. */
  const runReads = createRunReads({ fetch, now });
  /** The ONE ctx every registered card builder gets (CONTRACT §2, plus openShipIt for P2 and runLinkFor for P3). */
  const cardCtx = {
    doc, win, fetch, runReads, now,
    threadId: () => st.threadId,
    postCard: (block, body) => postCardJson(block, body),
    pressCard: postCard,   // a button's press: the button is held while the post is out, a refusal is written on the card
    postChanges: (ref, text) => postChangesJson(ref, text),                               // Shaper s5
    confirm,
    runStore,
    openRun: (ref, opts) => chatDep('openRun', ref, opts),
    openArtifact: (ref, artifact) => chatDep('openArtifact', ref, artifact),
    downloadArtifact: (ref, artifact) => chatDep('downloadArtifact', ref, artifact),
    openFiles: (o) => chatDep('openFiles', o),
    revealInfo: () => chatDep('revealInfo'),
    revealFile: (o) => chatDep('revealFile', o),
    // A getter: the host assigns chatDeps.openInPanel after the panel is built. No panel → undefined, and the files
    // card opens the pop-up (D3: a click is never swallowed).
    get openInPanel() { return typeof chatDeps?.openInPanel === 'function' ? (o) => chatDep('openInPanel', o) : undefined; },
    linksInPanel: () => chatDep('linksInPanel') !== false,   // issue 1064: files cards open non-images in a Files tab (on unless explicitly off)
    openShipIt: (ref, link) => chatDep('openShipIt', ref, link),
    runLinkFor: (ref) => runLinkFor(ref || {}),
    appendToComposer: (text) => appendToComposer(text),
    announce: (text) => announce(text),
    setScope: (scope) => setScopeFromApi(scope),
    focusComposer: () => focusComposer(),
    // The four-line run proposal card (plan 05, C11, 05-2b).
    cardHolds: proposalHolds,
    cardPicks: proposalPicks,
    startRun: (body) => postRunStart(body, { fetch, chooseSyncRefusal, askTwoChoice }),
    // Several runs in a row (plan 05 C15, 05-5): plan 04's card door, and the sequence the answered line reads.
    startSequence: (block, opts) => postSequenceStart(block, opts),
    readSequence: (id) => cardJson(`/api/run-sequences/${encodeURIComponent(id)}`),
    runDefaults: (target) => cardRunDefaults(target),
    tagRules: (target) => cardJson(`/api/tag-dimensions${cardTargetQuery(target)}`),
    branchesOf: (projectDir, opts) => cardBranches(projectDir, opts),
    cardOptions: () => loadCardOptions(),
    cardExtras: (attachments, threadId) => collectCardExtras({ pills: Array.isArray(attachments) ? attachments.filter((a) => a && a.id) : [] }, threadId || st.threadId),
    requirementsFor: (cardId) => requirementsForCard(cardId),
    openNewRun: (prefill) => openNewPipeline(prefill),
    // The one line after an answer (plan 05, C10/C11, 05-3).
    revealCard: (cardId) => revealCard(cardId),
    openSchedules: (ref) => goToPage(scheduleHref(ref || {})),
  };
  /** C11 (05-3): scroll a card of the open chat to the middle and focus its first enabled button. False when the card
   *  is not on screen. A card with no element yet (a widget's press answers before its `ask-message` frame lands) is
   *  waited for: the end of flush() reveals it once painted, for REVEAL_WAIT_MS at most (02-4, C7). One wait at a time:
   *  any later call replaces it; a switch to another chat ends it (loadThread). */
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
  /** Chat flow C12: the newest open question card of a run (`card.run` or `card.runId` is the run's) scrolled to and
   *  focused through revealCard. False when the chat holds none, or it is not on screen. The question card names no id
   *  of its own (chat/run-question-card.mjs), so the one the panel built it for is stamped on it first. */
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
  /** The end of a flush: the card revealCard waits for, once a frame painted it. */
  function revealWaiting() {
    const w = st.revealCard;
    if (!w) return;
    if (now() - w.at > REVEAL_WAIT_MS) { st.revealCard = null; return; }
    if (cardOnScreen(w.id)) revealCard(w.id);
  }
  /** The agents line's jump (chat/widgets-column.mjs): an element of the conversation (a run's anchor) scrolled to the
   *  middle of the view as the reader's own scroll, so the pin to the end cannot pull them back (revealMoment's rule:
   *  where it lands decides whether they stay at the latest). False for an element that is not in the conversation. */
  function revealNode(node) {
    const t = el.transcript;
    if (!node || !t || !t.contains(node) || node.closest('[hidden]')) return false;
    const max = Math.max(0, t.scrollHeight - t.clientHeight);
    const box = node.getBoundingClientRect();
    const to = Math.min(max, Math.max(0, box.top - t.getBoundingClientRect().top + t.scrollTop - (t.clientHeight - box.height) / 2));
    st.pinned = max - to < 24;                       // updatePinFromScroll's "at the bottom"
    st.pinWrite = null;
    st.restoreTop = null;
    noteScrollIntent();                              // the scroll is the reader's own
    if (el.jump) el.jump.hidden = st.pinned;
    if (typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'center', behavior: motionOk() ? 'smooth' : 'auto' });
    return true;
  }
  /** `?projectDir=…` or `?workspaceId=…` of a card's target; '' for No project (the user's defaults). */
  function cardTargetQuery(target) {
    const t = target || {};
    if (t.workspaceId) return `?workspaceId=${encodeURIComponent(t.workspaceId)}`;
    if (t.projectDir) return `?projectDir=${encodeURIComponent(t.projectDir)}`;
    return '';
  }
  /** ctx.startSequence (05-5): POST plan 04's card door with the card's chat and id, and the branch picked on its line 4
   *  (one under Remote with `syncBeforeStart`, so the first run starts from the remote's copy).
   *  → { ok: true, id } or { ok: false, status, error, code?, members? }; a network failure carries `cause`. */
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
  /** A GET's JSON body, or null on any failure. */
  async function cardJson(url) {
    try {
      const r = await fetch(url);
      return r && r.ok ? await r.json() : null;
    } catch { return null; }
  }
  /** The defaults of the moment for a card's target: `{ engine, execEnv, prOpen, guardrails, chatSourceBranch }` (the
   *  gate's mode, source, Fixed branch and needs) from GET /api/run-defaults and /api/guardrails' `default`, kept 60s
   *  per target; null when the read failed. */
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
  /** GET /api/branches → `{ status: 'ok' | 'empty' | 'failed', branches, current }`. With `fresh` the server fetches
   *  the project's remote first (it keeps a fetch 45 s), and the answer also has `remote`: `{ name, branches, stale? }`
   *  (stale: the remote could not be reached, the names are from the last fetch), or null when there is none to list. */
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
  /** Ask Worca's drafted agent / script cards and its graph card (ask-composer-cards.mjs): the Workflows chat's cards
   *  without a canvas, their actions app.js's (composerActions). Made on first use (never during construction). */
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
  /** The registered builder a block renders with, or null. The key (lead ruling, P3): every block the built-in
   *  progress card would take — a track_run card AND a typeless run proposal that started (or failed with a runId) —
   *  looks up `progress`; anything else its own type. A registered type is never a progress block (below). */
  function registeredCardBuilder(block) {
    // A plain run proposal (no type, no Shaper fields) draws the four-line card in every state, its one line after an
    // answer, when that card is registered (the app registers it). Unregistered (the panel harness), a plain card that
    // is not a progress block draws the same card, and a started one stays the progress card. Plan 05, C9/C10 (05-3,
    // 05-7). A track_run card stays the progress card (isProgressBlock).
    if (isPlainRunProposal(block)) {
      const rp = chatCardBuilder(RUN_PROPOSAL_BUILDER);
      if (rp) return rp;
      if (!isProgressBlock(block)) return buildRunProposalCard;
    }
    const key = isProgressBlock(block) ? PROGRESS_CARD_TYPE : (block.card && block.card.type);
    return typeof key === 'string' && key ? chatCardBuilder(key) : null;
  }
  /** The closed line of an old Shaper proposal: its title (else its brief or summary) after the words, or the words alone. */
  function closedProposalLine(card) {
    const name = String(card.title || card.brief || card.summary || '').split('\n').find((l) => l.trim()) || '';
    return name.trim() ? `Not available any more · ${name.trim()}` : 'Not available any more';
  }
  /** A typeless proposal that is not an old Shaper one (src/shared/old-shaper-card.mjs closedProposal: one closed
   *  line, no button; plan 05, 05-7). A started one is still its run's progress card; a scheduled old one is still its
   *  pending run (a nudge card's Schedule… stored the plain request, which still fires), so it keeps its line. */
  function isPlainRunProposal(block) {
    const card = (block && block.card) || {};
    return !card.type && (!closedProposal(card) || block.state === 'scheduled');
  }
  /** A registered card's payload revision (its `card` object): buildCard and tailSignature compare it, so a change
   *  that keeps the state (a result filled in) still reaches the card. */
  function cardRev(block) {
    try { return JSON.stringify((block && block.card) ?? null); } catch { return ''; }
  }
  /** Plan 05 (C10, Δ2): the revision of a card whose handle takes its states in place (`statesInPlace`): the block's
   *  state, run, schedule, newer card and error beside its `card`. A moved ticket or an edited series changes
   *  `scheduledFor` or `sentence` in the same state; any change reaches `handle.blockChanged`. Chat flow C4: a card
   *  Worca is starting (`starting`) that it then held (`held`) keeps `proposed` too. */
  function blockRev(block) {
    const b = block || {};
    try {
      return JSON.stringify([b.state ?? null, b.runId ?? null, b.scheduledFor ?? null, b.scheduleId ?? null, b.sentence ?? null,
        b.after ?? null, b.supersededBy ?? null, b.error ?? null, b.card ?? null, b.starting ?? null, b.held ?? null]);
    } catch { return ''; }
  }
  /** The revision buildCard and tailSignature compare for a registered card: the whole block for an in-place handle. */
  function registeredRev(block, handle) {
    return handle && handle.statesInPlace === true ? blockRev(block) : cardRev(block);
  }

  /** A block that renders as the live run progress card: a track_run card, or a run proposal the user started.
   *  A `failed` proposal WITH a runId is a run that errored after launch — still the card; without one it is a
   *  rejected proposal and stays the stub. */
  function isProgressBlock(block) {
    const card = block.card || {};
    if (card.type === PROGRESS_CARD_TYPE) return true;
    if (card.type && chatCardBuilder(card.type)) return false;      // an extension type is never a run card, whatever its state
    if (ASK_COMPOSER_CARD_TYPES.includes(card.type)) return false;   // Ask's draft / graph cards are never run cards
    if (CARD_TYPES.has(card.type) || card.type === COMMAND_CARD_TYPE || card.type === 'workflow' || card.type === 'run-sequence') return false;
    return block.state === 'started' || (block.state === 'failed' && !!block.runId);
  }

  // ---- the moment track (chat/moments.mjs) ----------------------------------
  /** The chat's rows, for moments.mjs to read its moments from (one per message you sent). The Chat page's own thread
   *  only: none in the side column, on the home or in a design's chat. */
  function momentRows() {
    if (st.host !== 'page' || el.page.dataset.view !== 'thread' || st.designThread || !st.model || !st.rowEls) return [];
    return st.model.messages();
  }
  /** A row's or a card's element while it is on the page; else null, and the track counts it absent. */
  const onPage = (n) => (n && n.isConnected ? n : null);

  const MOMENT_HIT_MS = 1400;
  function clearMomentHit() {
    if (!st.momentHit) return;
    clearTimeout(st.momentHit.timer);
    st.momentHit.el.classList.remove('chat-moment-hit');
    st.momentHit = null;
  }
  /** A jump to the message in `row`: it lands 24px under the top of the view (its scroll-margin-top), and the reader
   *  leaves the bottom, so a stream cannot pull them back. Where it lands decides that: a message of the last screenful,
   *  or a chat that fits the view, can only land at the bottom, so the reader stays at the latest (no scroll would come
   *  to pin them again). Its bubble takes the focus and a ring; a message with no bubble (only a quote) takes them on
   *  the row. */
  function revealMoment(row) {
    const t = el.transcript;
    const max = Math.max(0, t.scrollHeight - t.clientHeight);
    const margin = parseFloat(win.getComputedStyle(row).scrollMarginTop) || 0;
    const to = Math.min(max, Math.max(0, row.getBoundingClientRect().top - t.getBoundingClientRect().top + t.scrollTop - margin));
    st.pinned = max - to < 24;                       // updatePinFromScroll's "at the bottom"
    st.pinWrite = null;
    st.restoreTop = null;
    noteScrollIntent();                              // the scroll is the reader's own
    if (el.jump) el.jump.hidden = st.pinned;
    const target = row.querySelector(':scope > .ask-user-bubble') || row;
    if (!target.hasAttribute('tabindex') && target.tabIndex < 0) target.setAttribute('tabindex', '-1');
    target.focus({ preventScroll: true });
    row.scrollIntoView({ block: 'start', behavior: motionOk() ? 'smooth' : 'auto' });
    clearMomentHit();
    void target.offsetWidth;                         // the same message again: restart the fade
    target.classList.add('chat-moment-hit');
    st.momentHit = { el: target, timer: setTimeout(clearMomentHit, MOMENT_HIT_MS) };
  }

  // ---- composer add-ons (worca Chat CONTRACT §2) ----------------------------
  /** Addon ctx.thread(): the open chat as plain data, or null before the chat has a row. */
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
    scope: () => ({ pinned: st.scope.pinned, projectKey: st.scope.projectKey, workspaceId: st.scope.workspaceId }),   // the live scope pill
    runStore,
    setPlaceholder: (text) => { st.basePlaceholder = typeof text === 'string' && text ? text : INPUT_PLACEHOLDER; updateSuggestion(); },
    focus: () => focusComposer(),
    announce: (text) => announce(text),
    /** The bottom row's slot for an add-on's own buttons (after the model, before the voice control and Send). */
    get endEl() { return el.addonEndSlot; },
    /** An add-on put a control in the bar or took one out: the end slot shows only while it holds a node, its titled
     *  buttons (a node, or a child of it) take the row's styled tip, and the bar fits again. The add-on owns its nodes,
     *  so no title is given back. */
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
    attachedFiles: () => st.pendingFiles.length,     // how many files the composer holds
    /** The composer's files as a fresh array of { name, dataBase64 }: an add-on that takes the send hands them on (a new
     *  design keeps them for its first message). */
    attachedFileData: () => st.pendingFiles.map(({ name, dataBase64 }) => ({ name, dataBase64 })),
    /** The add-on's send went through: the files it took (the `attachedFileData` it read) left with it, so their chips go; a file
     *  attached while the send was in flight stays. A failed or canceled send keeps them all. Without a list, every file goes. */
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
  /** Whether an add-on took the send, in registration order: true (clear the input), 'keep' (keep it), or false.
   *  Any other return, and a throwing hook, counts as not taken. */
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
  /** CONTRACT §2 (lead amendment): fold transformSend over the add-ons in registration order. A throw, a non-string
   *  or an empty result keeps the text it was given (the server refuses an empty message). */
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
      if (typeof a.handle.destroy === 'function') { try { a.handle.destroy(); } catch { /* a dead add-on never blocks teardown */ } }
    }
  }

  // ---- the parts that keep state of their own (chat/) -------------------------
  // One ctx for all of them: the page they work in, the panel's own state and elements, and the panel's functions they call.
  const ctx = { doc, win, fetch, now, raf, storage, st, el, confirm, chatDeps, onToolScope, openEngineSetup, openAddModel,
    make, setTip, goToPage, closePopover, menuItems, openPopover, menuItem, focusComposer, pageContext, scopeProjectKey, recheckAttached,
    guardedScope, loadCardOptions, chatDep, readStoredThread, turnBusy,
    resolveFetch, fitInput, lineIcon, renderChips, motionOk, updateSendStop, sendMessage, settleSentElsewhere, requirementsOn, attachScope,
    dropAttached, announce, sendWs, onChatsClosed, emitWatch, orbs, storeThread, draftKeyNow, forgetDrafts, swapDraft, updateMeters, stopVoice,
    clearSentDraft, updateSuggestion, setUnread, route, syncView, syncDesign, paintTitle, threadIdNow, dropRecent, rebuildPopover,
    scheduleThreadsRefresh, setWorktrees, refreshWorktrees, setContexts, newThread, proposalHolds, revealWaiting, composerCards, updateAddons,
    showTerminal, runStore, summariseCommands, commandCardOf, renderer, refChips, fileLinks, renderFeatureMarkdown, containsNode,
    buildAttachmentPill, buildNotice, buildDivider, buildWorkflowCard, postCardJson, cardCtx, registeredCardBuilder, closedProposalLine,
    registeredRev, isProgressBlock,
    get chatsCol() { return chatsCol; },   // mounted later, and gone with the page
    // What the parts call of each other, looked up when it is called.
    applyPin: () => applyPin(), keepInPlace: (control, change) => keepInPlace(control, change), mcpOffOf: (off) => mcpOffOf(off), scheduleMcpRefresh: () => scheduleMcpRefresh(),
    scopedContext: (page) => scopedContext(page), applyThreadScope: (context) => applyThreadScope(context),
    applyServerScope: (scope, label) => applyServerScope(scope, label), activeEngine: () => activeEngine(),
    applyThreadPick: (thread) => applyThreadPick(thread), applyEnginePick: (pick) => applyEnginePick(pick), queueOf: (id) => queueOf(id),
    drainQueue: () => drainQueue(), pauseQueue: (id) => pauseQueue(id), renderQueue: () => renderQueue(),
    switchThread: (id) => switchThread(id), pushServerFrame: (frame) => pushServerFrame(frame), scheduleFlush: () => scheduleFlush(),
    relayoutCards: () => relayoutCards(), describedGraphShowing: () => describedGraphShowing(), applyCommandFrame: (view) => applyCommandFrame(view),
    repaintProgressCards: (how) => repaintProgressCards(how), refreshRow: (row) => refreshRow(row), updateThinking: () => updateThinking(),
    renderTranscript: () => renderTranscript(), rowOf: (id) => rowOf(id), hasSelectionInside: (entry) => hasSelectionInside(entry),
    renderAnswerFor: (id) => renderAnswerFor(id) };
  const scrollPin = createScrollPin(ctx);
  const { noteScrollIntent, onScrollPress, updatePinFromScroll, applyPin, keepInPlace, jumpToLatest } = scrollPin;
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

  // ---- mount ----------------------------------------------------------------
  const root = buildRoot();
  const focusKeep = keepFocus(el.transcriptCol, doc);   // #958: every row and card keeps its focused control
  scrollPin.listen();
  mountAddons();
  doc.addEventListener('keydown', onDocKeydown, true);
  doc.addEventListener('keydown', onChatKeys);       // #948 s2: the Chat page keys
  doc.addEventListener('pointerdown', onDocPointerdown, true);
  // A mode change (ui-level.mjs applyLevel) re-decides every activity toggle: a mode that hides the rows opens nothing.
  // It also shows or hides composer row controls (data-min-level), so the row refits.
  const onLevelChange = () => {
    if (st.rowEls) for (const entry of st.rowEls.values()) if (entry.relevel) entry.relevel();
    if (el.fitBar) el.fitBar();
  };
  doc.addEventListener('worca:level', onLevelChange);
  win.addEventListener('resize', onWinResize);
  // MCP registry §9.4: in Auto the page is the scope, so a route change re-previews the picker.
  const onHashChange = () => { onPageChange(); if (!st.scope.pinned) scheduleMcpRefresh(); };
  win.addEventListener('hashchange', onHashChange);
  win.addEventListener('pagehide', saveDraft);      // a reload or a closed tab keeps the last keys
  // The rail, the history column and the widgets column change the conversation column's width with no window
  // resize; observe the column itself (guarded: jsdom has no ResizeObserver — P5's idiom). The transcript column
  // too: a card that grows after the flush that pinned it (a graph laying out, P3's card answering the run store)
  // must not leave a pinned transcript short of the bottom.
  let dockRo = null;
  // The docked composer floats over the transcript (style.css .chat-dock): its height is the transcript's bottom
  // clearance, re-read whenever a draft, a chip row or an attachment grows or shrinks it.
  let clearRo = null;
  if (typeof win.ResizeObserver === 'function') {
    dockRo = new win.ResizeObserver(onWinResize);
    dockRo.observe(el.sheet);
    dockRo.observe(el.transcriptCol);
    dockRo.observe(el.designSlot);                   // a chat's design grows under the last message (a plan, a build line)
    clearRo = new win.ResizeObserver(paintDockClearance);
    clearRo.observe(el.chatDock);
  }
  function paintDockClearance() {
    if (st.destroyed) return;
    const h = el.chatDock.offsetHeight;
    if (h > 0) {                                     // 0: home hides the dock
      el.sheet.style.setProperty('--chat-dock-h', `${h}px`);
      // Ask worca beside the page: where the side column covers the page the toasts rise above its composer (style.css).
      doc.body?.style.setProperty('--ask-side-dock-h', `${h}px`);
      applyPin();
    }
  }

  // The moment track sits beside the scroller, never in it: it stays put, and renderTranscript's cleanup of the column
  // cannot take it. Mounted after the panel's own observers: it watches the conversation too, with its own.
  st.moments = mountMomentTrack({ doc, win, host: el.convo, scroller: el.transcript, column: el.transcriptCol, dock: el.chatDock,
    rows: momentRows, rowEl: (id) => onPage(st.rowEls?.get(id)?.el), cardEl: (id) => onPage(st.cardEls?.get(id)?.el),
    live: () => st.model?.live() || null, busy: () => !!st.model?.inFlight(), reveal: revealMoment, now, raf });
  // The track lies over the transcript's gutter but outside the scroller: a wheel there scrolls the transcript too.
  st.moments.el.addEventListener('wheel', (e) => {
    if (e.ctrlKey) return;                           // a pinch zoom
    noteScrollIntent();
    el.transcript.scrollTop += e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.transcript.clientHeight : 1);
  }, { passive: true });

  // The chat's widgets (plan 02 C7, C8): chat/chat-page.mjs's host paints the aside; the panel tells it the chat, the view and every
  // change of the page's width; the chip's slot, the head's slot and the scrim are the sheet's (02-3).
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
    revealQuestion: (ref) => revealQuestion(ref),   // chat flow C12: a run card's Answer
    revealNode: (node) => revealNode(node),         // the agents line's jump to a run's anchor
    closeChats: () => { if (historyOverlayOpen()) setHistoryOpen(false, { persist: false }); },   // the sheet opens alone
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
    for (const off of st.attachOffs.splice(0)) { try { off(); } catch { /* teardown never throws */ } }
    if (st.threadsRefresh) { clearTimeout(st.threadsRefresh); st.threadsRefresh = null; }
    stream.destroy();
    orbs.destroy();
    doc.removeEventListener('keydown', onDocKeydown, true);
    doc.removeEventListener('keydown', onChatKeys);
    if (chatsCol) { chatsCol.destroy(); chatsCol = null; }
    doc.removeEventListener('pointerdown', onDocPointerdown, true);
    doc.removeEventListener('worca:level', onLevelChange);
    focusKeep.destroy();
    scrollPin.destroy();
    win.removeEventListener('resize', onWinResize);
    win.removeEventListener('hashchange', onHashChange);
    win.removeEventListener('pagehide', saveDraft);
    if (st.moments) st.moments.destroy();
    clearMomentHit();
    st.widgets?.destroy();
    st.widgets = null;
    if (dockRo) { dockRo.disconnect(); dockRo = null; }
    if (clearRo) { clearRo.disconnect(); clearRo = null; }
    if (el.scopeRo) { el.scopeRo.disconnect(); el.scopeRo = null; }
    transcript.destroy();
    refChips.destroy();
    fileLinks.destroy();
    pruneCardEls();                                  // every card graph mount and its ResizeObserver goes with the sheet
    destroyAddons();
    queue.destroy();
    clearTimeout(st.voiceLongPress);
    if (st.voice) { const v = st.voice; st.voice = null; Promise.resolve(v.destroy()).catch(() => {}); }
    root.remove();
  }

  // ---- what the tool panel's Overview reads (issue 1064) ----------------------
  /** `fn(kind)` on 'context' (meters, worktrees, topics), 'links' (run links), 'cards' (ask-done / ask-message of the
   *  open chat), 'commands' (an ask-command frame) and 'thread' (the open chat changed). → unsubscribe. */
  function watch(fn) {
    if (typeof fn !== 'function' || st.destroyed) return () => {};
    watchers.add(fn);
    return () => { watchers.delete(fn); };
  }
  /** A chat switch is under way: st.commands, the meters and the picker still hold the previous chat. */
  function switching() { return typeof st.wantThread === 'string' && st.wantThread !== st.threadId; }
  /** The open chat's context window (null for a new chat): what the Overview's Context section draws. */
  function contextSnapshot() {
    if (isNewChat() || switching()) return null;
    const d = contextData();
    return { threadId: threadIdNow(), ctx: d.ctx, win: d.win, turns: d.turns, pct: ctxPercent(d.ctx, d.win), level: ctxLevel(d.ctx, d.win),
      contexts: d.contexts.slice(), agents: d.agents, worktrees: d.worktrees.slice(), showAgents: d.showAgents, showWorktrees: d.showWorktrees };
  }
  /** The labels the composer's model picker shows: the engine and the model the next message runs on. */
  function threadFacts() {
    if (isNewChat() || switching()) return null;
    const entry = catalogEntry(st.picker.model);
    return { threadId: threadIdNow(), engineLabel: engineLabel(pickerEngine()) || '', modelLabel: (entry ? entry.label : st.picker.model) || '' };
  }
  /** The chat's command cards that are running now (their live view says so). */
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
    contextChanged: () => onHashChange(),           // the page context changed with no hashchange (replaceState)
    pageChanged: () => onPageChange(),              // Ask worca beside the page: a Details tab or a Diff file changed (no hashchange)
    /** The chat `threadId`'s active design changed (start_design, a switch, a delete): with none left its design goes
     *  at once; else the chat is read again and its active design shows (refreshDesign). */
    setDesign(threadId, designId) {
      if (st.destroyed || !threadId || st.threadId !== threadId) return;
      if (typeof designId === 'string' && designId) { void refreshDesign(threadId); return; }
      ++st.designGen;   // a refresh read before the delete never brings the design back
      // No design left: its Design tabs close (app.js designTabs.sync); the flag off mounts and asks nothing.
      if (designChat && designChat.enabled?.() !== false) { try { designChat.syncTabs?.(threadId, [], { cleared: true }); } catch { /* the page's own trouble */ } }
      syncDesign({ id: threadId, designId: null });
    },
    /** Make design `designId` chat `threadId`'s active one (the Design tab in front): focusDesign. */
    focusDesign: (threadId, designId) => focusDesign(threadId, designId),
    /** Read chat `threadId` again and show its active design (a delete in this tab, a frame). */
    refreshDesign: (threadId) => refreshDesign(threadId),
    /** Chat `id` is not the chat on screen yet (it loads) and its chats-list row has a design. The chat on screen
     *  answers through its mounted design (app.js designStudio). */
    designChatLoading: (id) => typeof id === 'string' && !!id && st.threadId !== id && !!chatsCol && chatsCol.hasDesign(id),
    /** The design flag flipped: a stored Designs view reads as All while it is off (chats-column.mjs refreshFlags). */
    refreshChatFlags() { chatsCol?.refreshFlags(); },
    setHost,                                        // Ask worca beside the page: 'page' (the Chat section) or 'dock' (the side column)
    host: () => st.host,
    runsChanged: () => { if (chatsCol) chatsCol.runsChanged(); },   // a run moved: the runs under the chats repaint
    appendToComposer,
    addFiles: (files) => addFiles(files),           // Pick element (issue 1064 slice 3): files the "+" checks take, as chips
    setQuote,
    sendQuoted,
    pushServerFrame,
    refreshCommandCards,
    refreshAnswers: () => rerenderAnswers(),      // the chat links setting changed: answers render again
    pickAddedModel,                               // a model added from the picker's More harnesses becomes the pick
    onHello,
    ownsKey,
    setScope: (scope) => setScopeFromApi(scope),
    revealCard,                                     // plan 05 (C11): a card of the open chat, scrolled to and focused; false when not on screen
    optionsChanged: () => { st.cardOptions = null; },   // projects-changed / workspaces-changed: the next read refetches
    contextSnapshot,                                // the tool panel Overview (issue 1064): its Context, Environment and Background
    contextActions,
    threadFacts,
    runningCommands,
    stopCommand,
    watch,
    destroy,
  });
}
