// ui/public/chat/stream.mjs — how a chat reaches the page and stays up to date: loading it, the frames the server sends while a reply
// runs, the re-read after a missed frame or a lost connection, and the one repaint per animation frame. An answer that a
// newer load has overtaken (st.loadGen) paints nothing.
import { createThreadModel } from '../ask-model.mjs';
import { dismissSubject, chatSubject } from '../feedback.mjs';
import { RUN_QUESTION_TYPE } from '../../../src/shared/run-question.mjs';
import { fmtElapsed } from '../ask-context-view.mjs';

/** Out-of-turn / other-thread frames that can move a History row's dots: a run a
 *  chat follows changed (tracking) or a turn started/ended there (thinking). */
// A followed run's question notice (ask-message) can turn a dot amber; a new title renames a row.
const THREADS_REFRESH_FRAMES = new Set(['ask-run-status', 'ask-start', 'ask-done', 'ask-error', 'ask-message', 'ask-title']);

/** ctx: { doc, fetch, sendWs, raf, now, st, el, chatsCol, … } plus the panel's functions named below, looked up when they are
 *  called where a later part owns them. `chatsCol` is read at each frame: the Chats column mounts after this. `destroy` ends the
 *  live turn's one-second tick. */
export function createStream(ctx) {
  const { doc, fetch, sendWs, raf, now, st, el, onToolScope, onChatsClosed, emitWatch, orbs, readStoredThread, storeThread, draftKeyNow,
    forgetDrafts, swapDraft, updateSendStop, updateMeters, stopVoice, clearSentDraft, settleSentElsewhere, updateSuggestion, announce,
    setUnread, route, syncView, syncDesign, paintTitle, threadIdNow, dropRecent, closePopover, rebuildPopover, scheduleThreadsRefresh,
    setWorktrees, refreshWorktrees, setContexts, newThread, proposalHolds, revealWaiting, composerCards, relayoutCards,
    describedGraphShowing, applyCommandFrame, repaintProgressCards, refreshRow, updateThinking, renderTranscript, rowOf,
    hasSelectionInside, renderAnswerFor, updateAddons, applyPin, mcpOffOf, scheduleMcpRefresh, applyThreadScope, applyServerScope,
    activeEngine, applyThreadPick, applyEnginePick, queueOf, drainQueue, pauseQueue, renderQueue } = ctx;
  let resyncing = false;
  let resyncAgain = false;       // a resync was asked for while one was out
  let elapsedTimer = null;       // the live turn's one-second tick
  let elapsedStart = null;
  let flushArmed = false;
  let rowPending = null;         // a row whose rebuild waits for the reader's selection to end

  async function loadThread(id) {
    const gen = ++st.loadGen;
    ++st.designGen;   // a design refresh asked before this load never paints over its newer answer
    let res = null;
    try { res = await fetch(`/api/ask/threads/${id}`); } catch { if (gen === st.loadGen) abandonWant(id); return null; }
    if (gen !== st.loadGen || st.destroyed) return null;
    if (!res || !res.ok) {
      if (res && res.status === 404 && readStoredThread() === id) storeThread(null);
      // A routed chat that is gone (a stale link, deleted elsewhere): home, and the address says so. Any other
      // failure (a 500, a proxy error) keeps the chat on screen and gives the want back (abandonWant).
      if (res && res.status === 404 && st.wantThread === id) { forgetDrafts([id]); newThread({ focus: st.host !== 'dock' }); route(null, { replace: true }); }
      else abandonWant(id);
      return null;
    }
    let snap = null;
    try { snap = await res.json(); } catch { if (gen === st.loadGen) abandonWant(id); return null; }
    if (gen !== st.loadGen || st.destroyed) return null;
    // A switch keeps the rise ledger: message ids are unique across chats, so a chat shown before rises in only
    // its new rows, and one never shown rises in whole. A resync or a reconnect re-loads the SAME thread and keeps it
    // too: those repaint rows the user is already reading, mid-turn.
    const switched = st.threadId !== id;
    if (switched) { stopVoice(); st.voiceSent = null; st.revealCard = null; }   // a reveal is its own chat's
    st.threadId = id;
    onToolScope();
    if (st.open && st.unread && st.unreadThread === id) setUnread(false);   // the dot's chat is on screen now
    // The engine this tab last knew. activeEngine, not thread.engine: a chat begun in this tab was loaded from
    // the create answer, whose engine is null until a reload.
    const wasEngine = !switched && st.model ? activeEngine() : null;
    st.model = createThreadModel({ threadId: id });
    st.model.load(snap);
    proposalHolds.serverCopy((cardId) => Boolean(st.model.findCard(cardId)));   // a resync is the server's copy
    syncDesign(snap.thread ? { ...snap.thread, id } : null);
    if (switched) { st.hist = { idx: -1, draft: '' }; st.suggestDismissed = null; }
    // A queue whose reply ended while this chat was not open (or while frames were missed) waits for Resume queue.
    const q = queueOf(id);
    if (q && q.items.length && !snap.inFlight && !q.draining) q.paused = true;
    renderQueue();
    paintTitle((snap.thread && snap.thread.title) || 'New chat');
    if (switched) st.scopeHeld = null;    // a held pick belongs to the chat it was made in
    // Restore the pin — a resync of the same chat does not undo a held pick (the stored row is older).
    if (switched || st.scopeHeld !== id) applyThreadScope(snap.thread && snap.thread.context);
    setContexts(snap.thread && snap.thread.contexts);
    // The picker follows the chat — on a SWITCH only: a resync of the same thread
    // would otherwise clobber a pick the user just made (its PATCH may not have landed).
    // And on a resync that finds the chat on another engine (moved in another tab while this one was offline):
    // the old pick would only be refused.
    const nowEngine = snap.thread && snap.thread.engine;
    if (switched || (wasEngine && nowEngine && nowEngine !== wasEngine)) applyThreadPick(snap.thread);
    if (switched) st.mcp.off = mcpOffOf(snap.thread && snap.thread.mcpOff);   // the chat's own choices
    scheduleMcpRefresh();
    renderTranscript();
    updateMeters();
    // The count rides the snapshot loadThread ALREADY fetched — no extra GET.
    // The model owns the list (load() seeded it). It belongs here, not in
    // switchThread: resync()/onHello() come through loadThread too.
    setWorktrees(st.model.worktrees());
    // A SWITCH opens at the bottom; a resync or reconnect of the same chat keeps the reader where they are.
    if (switched) { st.pinned = true; st.restoreTop = null; }
    scheduleFlush();
    stopElapsed();      // a mid-stream thread switch must not leave the old
    updateSendStop();   // turn's timer or stop button behind
    // Forced: the model above is fresh (no live turn), so the server must replay the running job into it — also when
    // this socket subscribed to the chat before (a switch A → B → A, a resync), or the row never goes live again.
    if (snap.inFlight) { subscribe(id, { force: true }); startElapsed(); }
    repaintProgressCards({ hydrate: true });   // thread load + reconnect (onHello → resync → loadThread): re-resolve + re-hydrate every card
    if (switched) emitWatch('thread');
    else st.widgets?.reload();                       // a reconnect's resync emits no watch: a signal lost offline is caught up
    return snap;
  }

  function switchThread(id) {
    if (!id) return Promise.resolve(null);
    st.wantThread = id;
    storeThread(id);
    swapDraft(id);
    syncView();                                      // a chat that loads is a thread already: no home flash
    st.threadLoad = loadThread(id);                  // sendQuoted waits on it
    return st.threadLoad;
  }
  /** A switch to `id` failed for a reason other than "gone" (offline, a 500): the page still shows the chat it showed,
   *  so the want, the stored pointer and the address go back to it — and a later pick of `id` tries again (showThread
   *  would otherwise skip it as "already loading"). */
  function abandonWant(id) {
    if (st.destroyed || st.wantThread !== id || st.threadId === id) return;
    st.wantThread = st.threadId;                     // null = home
    storeThread(st.threadId);
    swapDraft(draftKeyNow());
    syncView();
    route(st.threadId, { replace: true });
    // A reconnect or a seq gap during the switch skipped this chat's resync — or started one whose load the switch
    // then dropped as stale (st.loadGen): that one runs again once it settles.
    if (resyncing) resyncAgain = true;
    else resync();
  }

  function startElapsed(startedAtMs) {
    elapsedStart = Number.isFinite(startedAtMs) ? startedAtMs : now();
    if (elapsedTimer) clearInterval(elapsedTimer);
    // Bare setInterval on purpose (app.js's _timerTick precedent): in a browser
    // it IS window.setInterval; under node:test this module resolves it to
    // Node's global, whose Timeout can be unref'd — jsdom's window.setInterval
    // returns a bare number with no unref(), and a leaked 1s tick would hold
    // the event loop open for every turn a test leaves streaming.
    elapsedTimer = setInterval(() => scheduleFlush(), 1000);
    if (elapsedTimer && typeof elapsedTimer.unref === 'function') elapsedTimer.unref();
  }
  function stopElapsed() {
    if (elapsedTimer) { clearInterval(elapsedTimer); elapsedTimer = null; }
    elapsedStart = null;
    // The orb row is simply not rebuilt into a finished message, so the node is
    // left detached: back at rest here, the orb eases to a stop (a detached one
    // soon drops out of dot-orb's shared loop) and the next turn picks it up.
    if (el.orb) orbs.set(el.orb, 'rest');
  }
  function updateLiveElapsed() {
    if (elapsedStart != null && el.elapsed && st.model && st.model.live()) {
      el.elapsed.textContent = fmtElapsed(now() - elapsedStart);
    }
    updateThinking();
  }

  function afterFrame(frame) {
    if (frame.type === 'ask-start') { st.stopBy = null; startElapsed(Date.parse(frame.startedAt)); updateSendStop(); }
    // Stop still hidden is the "not adopted yet" signal: Send may stand beside Stop mid-reply (the queue).
    else if (typeof frame.seq === 'number' && frame.type !== 'ask-done' && frame.type !== 'ask-error' && st.model && st.model.live() && el.stop && el.stop.hidden) {
      // A JOB frame ADOPTED mid-turn (no ask-start seen — the ring buffer evicted
      // it, or a broadcast delta beat the subscribe replay): the turn is live now,
      // so the composer must show Stop and the timer must run.
      // Out-of-turn frames (ask-title — early now — ask-worktrees, ask-message)
      // never adopt: startElapsed() here would reset the running clock.
      startElapsed(); updateSendStop();
    }
    if (frame.type === 'ask-done' || frame.type === 'ask-error') {
      stopElapsed(); updateSendStop(); announce('answer finished');
      if (!st.open) setUnread(true, st.threadId);
      // Conversation chips: the turn's resolved list rides ask-done (an older server omits it: keep what is shown).
      if (frame.type === 'ask-done' && Array.isArray(frame.contexts)) setContexts(frame.contexts);
      // A finished turn may have created/removed/navigated worktrees. This must
      // NOT live in updateSendStop() — that also runs from loadThread, so a
      // running→idle latch there fires a SECOND snapshot GET on every resync.
      refreshWorktrees();
      // The queue: a clean finish sends the next message; an error or a Stop pauses it (a voice barge-in's stop
      // does not — the utterance queued behind it is meant to go now).
      const q = queueOf(st.threadId);
      if (q && q.items.length) {
        const status = frame.status || 'done';
        const clean = frame.type === 'ask-done' && (status === 'done' || (status === 'stopped' && st.stopBy === 'voice'));
        if (clean) drainQueue(); else pauseQueue();
      }
      st.stopBy = null;
    }
    else if (frame.type === 'ask-message' && frame.message && (askedNotice(frame.message) || (frame.unread && askedCard(frame.message)))) {
      announce('run needs an answer');   // the notice of an uncarded run, or the question's own card
    }
    if (frame.type === 'ask-engine') applyEnginePick(frame);
  }

  // Settings → "Delete all chat history" broadcast (seq-less, threadId-less): every
  // row is gone server-side, so a tab still holding st.threadId would keep a dead
  // chat in memory until its next fetch 404s. Reset exactly like the "+" button.
  const askedNotice = (m) => typeof m.text === 'string' && /is waiting for your answer/.test(m.text);
  const askedCard = (m) => Array.isArray(m.blocks) && m.blocks.some((b) => b && b.kind === 'card' && b.state === 'proposed'
    && b.card && b.card.type === RUN_QUESTION_TYPE);

  function onHistoryCleared() {
    closePopover({ focusTrigger: false });
    // The Chats column already dropped the rows (chats-column.mjs onFrame) and re-reads the list.
    if (st.threadId) { newThread({ focus: st.host !== 'dock' }); route(null, { replace: true }); }
  }

  function pushServerFrame(frame) {
    if (st.destroyed || !frame) return;
    // An accepted press's hold ends with the server's next copy of its card.
    let text = null;
    proposalHolds.serverCopy((cardId) => {
      if (text === null) { try { text = JSON.stringify(frame); } catch { text = ''; } }
      return text.includes(JSON.stringify(String(cardId)));
    });
    // A deleted chat takes its toasts with it, in every tab; a clear that names none removed every chat's.
    if (frame.type === 'ask-thread-deleted' || frame.type === 'ask-history-cleared') {
      const ids = Array.isArray(frame.threadIds) ? frame.threadIds.map(chatSubject) : null;
      if (ids) dismissSubject(ids, { doc });
      else if (frame.type === 'ask-history-cleared') dismissSubject((s) => s.startsWith(chatSubject('')), { doc });
      if (frame.type === 'ask-thread-deleted') return;
    }
    if (ctx.chatsCol) ctx.chatsCol.onFrame(frame);   // before the ask-command branch below returns
    if (frame.type === 'ask-history-cleared') {
      // The chats it removed (every one when it names none) leave the "asked in" set, and a Chat row dot lit for one
      // of them goes out: the Chat row never routes to a deleted chat.
      const gone = Array.isArray(frame.threadIds) ? frame.threadIds : [...st.askedIn];
      for (const id of gone) st.askedIn.delete(id);
      // …and so do their queues (every one when it names none).
      if (Array.isArray(frame.threadIds)) for (const id of frame.threadIds) st.queues.delete(id);
      else st.queues.clear();
      forgetDrafts(Array.isArray(frame.threadIds) ? frame.threadIds : null);   // …and their drafts
      dropRecent(Array.isArray(frame.threadIds) ? frame.threadIds : null);   // …and the side column's Recent chats
      onChatsClosed(Array.isArray(frame.threadIds) ? frame.threadIds : null);   // …and their tool tabs (null: every chat's)
      if (st.unread && (!Array.isArray(frame.threadIds) || frame.threadIds.includes(st.unreadThread))) setUnread(false);
      // A shared deployment's clear names the threads it removed: only a tab showing one of them resets.
      if (Array.isArray(frame.threadIds) && !frame.threadIds.includes(st.threadId)) { scheduleThreadsRefresh(); return; }
      onHistoryCleared();
      return;
    }
    if (frame.type === 'ask-command') {                         // a command card's live state, this chat only
      if (frame.threadId !== st.threadId) return;
      // Only the card: the terminal pane is never opened or switched for Ask's command (its tab waits there).
      applyCommandFrame(frame.command);
      return;
    }
    if (frame.type === 'ask-command-summary') {                 // the helper job's line for one row, in place
      if (frame.threadId !== st.threadId) return;
      // flipCard's ask-card / ask-message frame already put it on st.model's block, so a later build paints it too;
      // this frame repaints the row that is mounted now (buildCard keeps a cached row while mode and state hold).
      st.commands.get(String(frame.blockId || ''))?.setSummary?.(frame.summary);
      return;
    }
    if (frame.type === 'ask-scope') {                           // a server-side switch of the chat's scope
      // The open chat's pill follows it with no PATCH (the server stored it), so the next send keeps the new scope.
      if (frame.threadId === st.threadId && frame.scope && typeof frame.scope === 'object') {
        applyServerScope(frame.scope, frame.label);
      }
      return;
    }
    if (frame.type === 'ask-widgets') {                         // the chat's widgets changed; no payload
      if (frame.threadId === threadIdNow()) st.widgets?.onSignal(frame);
      return;
    }
    if (THREADS_REFRESH_FRAMES.has(frame.type)) scheduleThreadsRefresh();
    // A PR fix run's card landed, or its outcome did (ui/server/ask-followers.mjs askPrFixRun marks the frame unread), in a chat that
    // is not on screen: the Chat row's dot, as a finished reply lights it. Any chat of this person — worca posted it.
    if (frame.type === 'ask-message' && frame.unread === true && typeof frame.threadId === 'string'
      && (!st.open || frame.threadId !== st.threadId)) setUnread(true, frame.threadId);
    // The Chat row's dot: a reply in ANOTHER chat this tab asked in (the user switched chats before it
    // landed) ended while Chat was hidden. The open chat's own reply is afterFrame's.
    if ((frame.type === 'ask-done' || frame.type === 'ask-error') && !st.open && typeof frame.threadId === 'string'
      && frame.threadId !== st.threadId && st.askedIn.has(frame.threadId)) setUnread(true, frame.threadId);
    // A reply in a chat that is not open ended: its queue waits for the user (Resume queue) instead of sending unseen.
    if ((frame.type === 'ask-done' || frame.type === 'ask-error') && typeof frame.threadId === 'string' && frame.threadId !== st.threadId) {
      const q = queueOf(frame.threadId);
      if (q && q.items.length) q.paused = true;
    }
    // Defence-in-depth: the model's own threadId filter is the real router — this early return only saves an apply() call and cannot be observed from tests (the model would drop the frame identically).
    if (!st.model || frame.threadId !== st.threadId) return;
    // The echo of the composer's own send: the message is in, so it leaves the composer as its bubble appears.
    if (frame.type === 'ask-message' && frame.sendId && st.echo && frame.sendId === st.echo.sendId && !st.echo.cleared) {
      st.echo.cleared = true;
      if (st.draftFor === st.echo.owner) clearSentDraft(st.echo.quoted, st.echo.requirements);
      else settleSentElsewhere(st.echo.owner, st.echo.text);   // the next chat is loading: the composer is its
      updateSendStop();
    }
    const r = st.model.apply(frame);
    if (r && r.gap) { resync(); return; }
    if (!r || !r.ok) return;
    if (st.voice && st.voice.active() && frame.messageId) {
      const live = st.model && st.model.live();
      const same = live && live.messageId === frame.messageId;
      st.voice.onFrame(frame, same ? live.text : null, same ? live.spoken : null);
    }
    afterFrame(frame);
    if (frame.type === 'ask-done' || frame.type === 'ask-message') emitWatch('cards');
    scheduleFlush();
  }

  function subscribe(threadId, { force = false } = {}) {
    if (!threadId) return;
    if (!force && st.subscribedFor === threadId) return;
    st.subscribedFor = threadId;
    sendWs({ type: 'subscribe', threadId });
  }

  // Re-fetch + resubscribe (a seq gap or a reconnect re-syncs over
  // REST — the ring buffer replay then re-plays from seq 1 and the model's seq
  // dedupe/adoption absorb it). loadThread itself re-subscribes (forced) when the
  // snapshot still shows a turn in flight. Latched: one resync at a time.
  function resync() {
    if (resyncing || !st.threadId || st.destroyed) return;
    // A switch is loading: its own load brings fresh state, and re-loading the chat being left would bump st.loadGen and
    // drop the switch (the page would keep the old chat while the address names the new one).
    if (typeof st.wantThread === 'string' && st.wantThread !== st.threadId) return;
    resyncing = true;
    const id = st.threadId;
    Promise.resolve()
      .then(() => loadThread(id))
      .catch(() => { /* the thread may be gone; loadThread handled storage */ })
      .then(() => {
        resyncing = false;
        if (resyncAgain) { resyncAgain = false; resync(); }   // abandonWant asked while this one was out
      });
  }

  function onHello(list) {
    if (st.destroyed || !Array.isArray(list)) return;
    st.subscribedFor = null; // a fresh socket forgot every prior subscribe
    // A fresh socket may have dropped out-of-turn frames for ANY thread
    // (reconnect = re-subscribe + REST re-sync); re-sync whenever a thread
    // is active — the latch bounds it to one GET, and resync() re-subscribes
    // only when the snapshot still shows a turn in flight.
    if (st.threadId) resync();
  }

  function flushExtra() {
    if (!st.model) return;
    if (st.answerPending) { const pid = st.answerPending; st.answerPending = null; renderAnswerFor(pid); }
    if (rowPending) {
      const rid = rowPending;
      rowPending = null;
      const held = st.rowEls && st.rowEls.get(rid);
      if (held && hasSelectionInside(held)) { rowPending = rid; scheduleFlush(); }
      else { const row = rowOf(rid); if (row) refreshRow(row); }
    }
    const d = st.model.takeDirty();
    if (d.suggestion) updateSuggestion();
    if (d.title) paintTitle(st.model.thread().title || 'New chat');
    if (d.structure) {
      renderTranscript();
    } else {
      for (const id of d.messages) { const row = rowOf(id); if (row) refreshRow(row); }
      if (d.label && st.model.live()) {
        const liveId = st.model.live().messageId;
        const entry = st.rowEls && st.rowEls.get(liveId);
        // A whole-row rebuild would destroy a live selection — defer it
        // exactly like a throttled answer render.
        if (entry && hasSelectionInside(entry)) { rowPending = liveId; scheduleFlush(); }
        else { const row = rowOf(liveId); if (row) refreshRow(row); }
      }
      for (const id of d.blocks.keys()) {
        if (d.messages.has(id)) continue;
        if (d.label && st.model.live() && st.model.live().messageId === id) continue; // already rebuilt
        const entry = st.rowEls && st.rowEls.get(id);
        if (st.model.live() && st.model.live().messageId === id && entry && hasSelectionInside(entry)) { rowPending = id; scheduleFlush(); continue; }
        const row = rowOf(id);
        if (row) refreshRow(row);
      }
      for (const id of d.answer) renderAnswerFor(id);
    }
    if (d.meters) updateMeters();
    if (d.worktrees) setWorktrees(st.model.worktrees());
    if (d.runLinks) st.runPoked = true;   // a first `state` reveals the pipeline id; a resume moves the runId
    if (d.meters || d.worktrees) emitWatch('context');
    if (d.runLinks) emitWatch('links');
    // An open popover that subscribed to this flush's dirt is rebuilt in place
    // (same node — never reopened, never refocused). Runs AFTER the mirror and
    // the meters above: the worktrees build() reads st.worktrees.
    const pop = st.popover;
    if (pop && typeof pop.refreshOn === 'function' && pop.refreshOn(d)) rebuildPopover(pop);
    updateLiveElapsed();
  }

  // ---- one repaint per animation frame --------------------------------------
  function scheduleFlush() {
    if (flushArmed || st.destroyed) return;
    flushArmed = true;
    raf(() => { flushArmed = false; flush(); });
  }

  function flush() {
    if (st.destroyed) return;
    flushExtra();
    proposalHolds.settleEnding();   // after the cards painted the server's copies
    if (st.runPoked) repaintProgressCards();
    relayoutCards();
    if (st.open) void composerCards().sweep();   // a draft saved through its wizard is recorded saved
    if (st.open && describedGraphShowing()) void composerCards().describeGraphs();   // the graph wells' description footers
    applyPin();
    st.moments?.refresh();
    updateAddons();                                  // every render hands the add-ons the open chat
    // A row counts as SHOWN once a flush ends with it in the column. Marking it
    // inside renderTranscript() would be too early: loadThread paints once and the
    // structural flush behind it repaints immediately, and the browser only ever
    // shows the second element — a freshly loaded thread would never rise in.
    if (st.rowEls) for (const id of st.rowEls.keys()) st.seenRows.add(id);
    revealWaiting();
  }

  function destroy() {
    if (elapsedTimer) { clearInterval(elapsedTimer); elapsedTimer = null; }
  }

  return { switchThread, stopElapsed, pushServerFrame, subscribe, onHello, scheduleFlush, destroy };
}
