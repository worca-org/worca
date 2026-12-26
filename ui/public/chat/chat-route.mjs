// ui/public/chat/chat-route.mjs — the Chat page's addresses (#chat, #chat/<id>, the old run panel address) and every way into a chat from
// elsewhere in the app: openChat, a run opened from a chat, a diff comment, a picked element.
import { closeOpenViewer } from '../artifacts/viewer.mjs';
import { notify } from '../feedback.mjs';
import { flagOn } from '../flags.mjs';
import { hdHash } from '../history/history-detail.mjs';
import { safeJson } from '../http.mjs';
import { RD_TERMINAL } from '../runs/step-model.mjs';

export const CHAT_THREAD_RE = /^ask_[0-9a-f]{8}$/;

export function createChatRoute({ deps, page, side, latestPipelineRun }) {
  const { router, runs, parseHash, rdHash, showView, currentView } = deps;
  let chatEntryPending = false;  // openChat() is routing to a bare #chat: enterChatView reopens the LAST chat, not an unread one
  let chatComposerAdd = null;    // openChat()'s {quote, text} while it routes: enterChatView adds it to the chat that opens

  /** #chat → home (a new chat) · #chat/<threadId> → that chat. The old run panel address, the chat's id (or 'new')
   *  followed by `run`, the run's id and a tab, is replaced by the run's own page (C14, redirectOldRunAddress). A first
   *  segment that is no chat id (a typo, a stale link) is home, and the address says so. */
  function enterChatView(param = '', prevView = null) {
    const parts = String(param || '').split('/').filter(Boolean);
    const head = parts[0] || '';
    let threadId = CHAT_THREAD_RE.test(head) ? head : null;
    // Home's own address is #chat: a typo'd or stale chat id, and a bare #chat/new (the worca logo), land there.
    // Every swap below also moves the Workflows view's Back target (showView recorded the address before the swap).
    // #chat/new/design and any tail after it (the chats list's New design, a hand-typed address) is an alias: the Chat
    // home, a new chat, the Design tab in front; #chat/new/design/all (and #design, showView) opens Your designs too.
    // The swap below makes every one of them #chat, flag on or off; no format is armed.
    const designAlias = head === 'new' && parts[1] === 'design' && flagOn('design');
    const designAll = designAlias && parts.length === 3 && parts[2] === 'all';
    if (head && !threadId && (head !== 'new' || parts[1] !== 'run')) {
      // Why: replaceState can throw (Safari limits how often it may run); the chat must still open.
      try { window.history.replaceState(null, '', '#chat'); } catch { /* sandboxed */ }
      deps.wfvReturn = 'chat';
      parts.length = 0;
    }
    // A bare #chat reached from ANOTHER page reopens a chat (the Runs page's D6 rule) and the address says which: the
    // chat whose reply is unread when the Chat row (or Back) brings the user here, else the chat the page last showed;
    // an entry point carrying text (openChat) always takes the last one. The boot (no previous page) and the worca
    // logo (#chat/new: `head` is set) are home — a new chat (U5).
    const viaEntry = chatEntryPending;
    chatEntryPending = false;
    if (!head && prevView && prevView !== 'chat') {
      const pick = (viaEntry ? null : page.askPanel?.unreadThreadId?.()) || page.askPanel?.threadId?.() || null;
      if (pick) {
        threadId = pick;
        try { window.history.replaceState(null, '', `#chat/${pick}`); } catch { /* sandboxed */ }
        deps.wfvReturn = `chat/${pick}`;
      }
    }
    page.askPanel?.open({ threadId });     // from a chat: a new chat (the home); on the home a no-op, so a draft and a chip stay
    if (designAlias) page.chatHome?.showDesign({ designs: designAll });
    if (chatComposerAdd) {
      const add = chatComposerAdd;
      chatComposerAdd = null;
      chatAddToComposer(add);
    }
    if (parts[1] === 'run' && parts[2]) redirectOldRunAddress(parts[2], parts[3] || '');
  }
  // C14: the old run panel address becomes the run's own page, swapped in place (no new history entry) once
  // GET /api/ask/runs/<id> answers: a live run its Running page, a saved run its History page. A run that is gone, or a
  // read that fails, lands on the chat (#chat with no chat yet). An address that left the old run address while the
  // read was out is left alone; a second route of the same address (a hashchange echo) shares the first read.
  let oldRunRead = '';
  function oldRunAddress() {
    const [view, param] = parseHash();
    const parts = String(param || '').split('/').filter(Boolean);
    return view === 'chat' && parts[1] === 'run' && parts[2] ? { thread: CHAT_THREAD_RE.test(parts[0]) ? parts[0] : '', id: parts[2] } : null;
  }
  function redirectOldRunAddress(id, tab) {
    const from = location.hash;
    if (oldRunRead === from) return;
    oldRunRead = from;
    void fetch(`/api/ask/runs/${encodeURIComponent(id)}`)
      .then((res) => (res.ok ? safeJson(res) : null))
      .catch(() => null)
      .then((data) => {
        if (oldRunRead === from) oldRunRead = '';
        const at = oldRunAddress();
        if (!at || at.id !== id) return;
        const to = runPageHashOf(data, tab, id) || (at.thread ? `chat/${at.thread}` : 'chat');
        location.replace(`#${to}`);
      });
  }
  /** The run page a GET /api/ask/runs/<id> answer names: the live run's Running page, else the saved run's History page
   *  (a workspace run's key is `workspaces/<key>`); '' when it names neither. `tab` is the Details tab asked for
   *  (Running calls Q&A `qa`, History `clarify`). */
  function runPageHashOf(data, tab = '', id = '') {
    const live = data && data.live && typeof data.live.runId === 'string' ? data.live.runId : '';
    if (live) {
      const t = tab === 'clarify' ? 'qa' : tab;
      return rdHash(live, t ? 'details' : 'glance', t);
    }
    const s = data && data.state && typeof data.state === 'object' ? data.state : null;
    if (!s) return '';
    const key = s.target === 'workspace' && s.workspaceKey ? `workspaces/${s.workspaceKey}` : (s.projectKey || '');
    const pid = typeof s.id === 'string' && s.id ? s.id : id;
    if (!key || !pid) return '';
    const t = tab === 'qa' ? 'clarify' : tab;
    return hdHash({ projectKey: key, id: pid }, t ? 'details' : 'glance', t);
  }
  /** The panel moved to another chat (a History row, New chat, a first send, a deleted chat): the address follows —
   *  pushed, so Back returns to the previous chat, or swapped (`replace`: a first send, a chat that is gone). Only
   *  while Chat shows; the echo (hashchange → enterChatView → open) is a no-op for the chat already shown. */
  function chatRoute(threadId, { replace = false, design = false } = {}) {
    if (router.currentShownView !== 'chat') return;
    // A swapped address keeps an old run address's tail while its redirect reads the run (C14): the chat part moves.
    const [, cur] = parseHash();
    const parts = String(cur || '').split('/');
    const tail = replace && parts[1] === 'run' ? `/${parts.slice(1).join('/')}` : '';
    // design: the chats list's New under View › Show › Designs, the alias of the Chat home's Design tab (enterChatView).
    const target = design ? 'chat/new/design' : threadId ? `chat/${threadId}${tail}` : (tail ? `chat/new${tail}` : 'chat');
    if (location.hash.slice(1) === target) return;
    if (replace) {
      try { window.history.replaceState(null, '', `#${target}`); } catch { /* sandboxed */ }
      deps.wfvReturn = target;                          // no hashchange, so showView never records the swapped address
      return;
    }
    location.hash = target;
  }
  /** openChat's quote and text, added to the composer of the chat on screen. */
  function chatAddToComposer({ quote, text }) {
    // Pinpoint (#669): a quoted span rides above the composer as a chip and goes with the next message.
    if (quote) page.askPanel?.setQuote(quote);
    const add = String(text ?? '').trim();
    if (add) page.askPanel?.appendToComposer(add);
    else if (router.currentShownView === 'chat' || quote) document.querySelector('[data-chat-page] textarea.ask-input')?.focus();
  }
  /** Every Ask entry point outside the chat (R3): go to Chat — home, or that chat — then add `text` to the composer
   *  WITHOUT sending, so several can stack and the user presses send once. */
  function openChat({ text = '', threadId = null, quote = null } = {}) {
    const id = typeof threadId === 'string' && CHAT_THREAD_RE.test(threadId) ? threadId : '';
    // Ask worca beside the page (L7): a page with the side column opens the chat there — no navigation. Chat and
    // Workflows have no column (available() is false), so they keep going to the Chat page below.
    if (page.askSide && page.askSide.available()) {
      closeOpenViewer(document, { restore: false });   // the route to Chat closed an artifact popup: never open the column under one
      side.askEntryThread = id || null;
      try { page.askSide.show({ focus: true }); } finally { side.askEntryThread = null; }
      if (id) page.askPanel?.open({ threadId: id });
      if (quote) page.askPanel?.setQuote(quote);
      const text1 = String(text ?? '').trim();
      if (text1) page.askPanel?.appendToComposer(text1);
      else document.querySelector('#ask-side [data-chat-page] textarea.ask-input')?.focus();
      return;
    }
    // Already on Chat and no chat named: stay put, the address too — the chat on screen stays.
    if (!(router.currentShownView === 'chat' && !id)) {
      const target = id ? `chat/${id}` : 'chat';
      chatEntryPending = !id;                    // a bare #chat from an entry point reopens the LAST chat (enterChatView)
      chatComposerAdd = { quote, text };         // the composer is still the chat being left until the route lands
      if (location.hash.slice(1) === target) showView('chat', id);   // no hashchange fires for the same address
      else location.hash = target;
      return;
    }
    chatAddToComposer({ quote, text });
  }
  /** chatDeps.openRun (C14): a run from a chat opens on the Runs page. The run: the pipeline's going run of this boot
   *  (D23: never a superseded paused copy, never a run a restarted server lost), else the run id while this server still
   *  knows it, else the saved run. A saved run's key is the ref's, else its History row's, else the one
   *  GET /api/ask/runs/<pipelineId> names (a widget row's ref carries none); a run nobody knows opens nothing. `opts.tab`
   *  opens that Details tab (Running calls Q&A `qa`, History `clarify`). Where the side column covers the page, it steps
   *  aside after, so the page shows. */
  function openRun(ref = {}, opts = {}) {
    const r = ref && typeof ref === 'object' ? ref : {};
    const tab = opts && typeof opts.tab === 'string' ? opts.tab : '';
    const land = (hash) => {
      if (!hash) return;
      location.hash = hash;
      page.askSide?.uncover?.();
    };
    const best = r.pipelineId ? latestPipelineRun(r.pipelineId, { currentBoot: true }) : null;
    const known = r.runId ? runs.get(r.runId) : null;
    const id = best && !RD_TERMINAL.includes(best.status) ? best.runId : (known && !known.staleBoot ? known.runId : '');
    const liveTab = tab === 'clarify' ? 'qa' : tab;
    if (id) { land(rdHash(id, liveTab ? 'details' : 'glance', liveTab)); return; }
    if (!r.pipelineId) {
      if (r.runId) land(rdHash(r.runId, liveTab ? 'details' : 'glance', liveTab));
      return;
    }
    const match = (p) => p && p.id === r.pipelineId && p.projectKey;
    const row = (deps.historyCache.historyAll || []).find(match) || (deps.historyCache.historyArchived || []).find(match);
    const key = r.workspaceId ? `workspaces/${r.workspaceId}` : (r.projectKey || (row && row.projectKey) || '');
    const savedTab = tab === 'qa' ? 'clarify' : tab;
    if (key) { land(hdHash({ projectKey: key, id: r.pipelineId }, savedTab ? 'details' : 'glance', savedTab)); return; }
    // A page moved to while the run is read keeps the screen: the answer opens nothing then.
    const from = location.hash;
    void fetch(`/api/ask/runs/${encodeURIComponent(r.pipelineId)}`)
      .then((res) => (res.ok ? safeJson(res) : null))
      .catch(() => null)
      .then((data) => { if (location.hash === from) land(runPageHashOf(data, tab, r.pipelineId)); });
  }

  // Append a reference to the chat composer WITHOUT sending, so several comments can
  // stack and the user presses send once. Plain text: the [worca context] block is
  // server-built and any attempt to forge one here is flattened server-side. A thread
  // that already has replies says so, so the model reads them (list_diff_comments
  // nests them) before it answers in the thread.
  function askAboutDiffComment(comment, replyCount = 0, runId = '') {
    const where = `${comment.path}:${comment.line} (${comment.side})`;
    const thread = replyCount ? `, ${replyCount} ${replyCount === 1 ? 'reply' : 'replies'}` : '';
    // The Chat page carries no run of its own (worca Chat R4): the reference names it, so the model can read the
    // thread with list_diff_comments({ id }).
    const run = runId ? `, run ${runId}` : '';
    openChat({ text: `[diff comment ${comment.id} — ${where}${thread}${run}] "${comment.body}"` });
  }
  /** Pick element (issue 1064 slice 3): the picked element's files go into the chat composer (D8) — the chat on screen,
   *  else the side column's (openChat), else the Chat page. A failed screenshot still sends the selector, and says why. */
  function toolPickToChat(files, { note = '' } = {}) {
    if (!page.askPanel || !Array.isArray(files) || !files.length) return;
    if (currentView() !== 'chat') openChat();
    void page.askPanel.addFiles(files);
    if (note) notify({ tone: 'warn', title: 'Pick element', detail: note });
  }

  return { enterChatView, chatRoute, openChat, openRun, askAboutDiffComment, toolPickToChat };
}
