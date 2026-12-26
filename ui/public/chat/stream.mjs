import { createThreadModel } from '../ask-model.mjs';
import { dismissSubject, chatSubject } from '../feedback.mjs';
import { RUN_QUESTION_TYPE } from '../../../src/shared/run-question.mjs';
import { fmtElapsed } from '../ask-context-view.mjs';

const THREADS_REFRESH_FRAMES = new Set(['ask-run-status', 'ask-start', 'ask-done', 'ask-error', 'ask-message', 'ask-title']);

export function createStream(ctx) {
  const { doc, fetch, sendWs, raf, now, st, el, onToolScope, onChatsClosed, emitWatch, orbs, readStoredThread, storeThread, draftKeyNow,
    forgetDrafts, swapDraft, updateSendStop, updateMeters, stopVoice, clearSentDraft, settleSentElsewhere, updateSuggestion, announce,
    setUnread, route, syncView, syncDesign, paintTitle, threadIdNow, dropRecent, closePopover, rebuildPopover, scheduleThreadsRefresh,
    setWorktrees, refreshWorktrees, setContexts, newThread, proposalHolds, revealWaiting, composerCards, relayoutCards,
    describedGraphShowing, applyCommandFrame, repaintProgressCards, refreshRow, updateThinking, renderTranscript, rowOf,
    hasSelectionInside, renderAnswerFor, updateAddons, applyPin, mcpOffOf, scheduleMcpRefresh, applyThreadScope, applyServerScope,
    activeEngine, applyThreadPick, applyEnginePick, queueOf, drainQueue, pauseQueue, renderQueue } = ctx;
  let resyncing = false;
  let resyncAgain = false;
  let elapsedTimer = null;
  let elapsedStart = null;
  let flushArmed = false;
  let rowPending = null;

  async function loadThread(id) {
    const gen = ++st.loadGen;
    ++st.designGen;
    let res = null;
    try { res = await fetch(`/api/ask/threads/${id}`); } catch { if (gen === st.loadGen) abandonWant(id); return null; }
    if (gen !== st.loadGen || st.destroyed) return null;
    if (!res || !res.ok) {
      if (res && res.status === 404 && readStoredThread() === id) storeThread(null);
      if (res && res.status === 404 && st.wantThread === id) { forgetDrafts([id]); newThread({ focus: st.host !== 'dock' }); route(null, { replace: true }); }
      else abandonWant(id);
      return null;
    }
    let snap = null;
    try { snap = await res.json(); } catch { if (gen === st.loadGen) abandonWant(id); return null; }
    if (gen !== st.loadGen || st.destroyed) return null;
    const switched = st.threadId !== id;
    if (switched) { stopVoice(); st.voiceSent = null; st.revealCard = null; }
    st.threadId = id;
    onToolScope();
    if (st.open && st.unread && st.unreadThread === id) setUnread(false);
    const wasEngine = !switched && st.model ? activeEngine() : null;
    st.model = createThreadModel({ threadId: id });
    st.model.load(snap);
    proposalHolds.serverCopy((cardId) => Boolean(st.model.findCard(cardId)));
    syncDesign(snap.thread ? { ...snap.thread, id } : null);
    if (switched) { st.hist = { idx: -1, draft: '' }; st.suggestDismissed = null; }
    const q = queueOf(id);
    if (q && q.items.length && !snap.inFlight && !q.draining) q.paused = true;
    renderQueue();
    paintTitle((snap.thread && snap.thread.title) || 'New chat');
    if (switched) st.scopeHeld = null;
    if (switched || st.scopeHeld !== id) applyThreadScope(snap.thread && snap.thread.context);
    setContexts(snap.thread && snap.thread.contexts);
    const nowEngine = snap.thread && snap.thread.engine;
    if (switched || (wasEngine && nowEngine && nowEngine !== wasEngine)) applyThreadPick(snap.thread);
    if (switched) st.mcp.off = mcpOffOf(snap.thread && snap.thread.mcpOff);
    scheduleMcpRefresh();
    renderTranscript();
    updateMeters();
    setWorktrees(st.model.worktrees());
    if (switched) { st.pinned = true; st.restoreTop = null; }
    scheduleFlush();
    stopElapsed();
    updateSendStop();
    if (snap.inFlight) { subscribe(id, { force: true }); startElapsed(); }
    repaintProgressCards({ hydrate: true });
    if (switched) emitWatch('thread');
    else st.widgets?.reload();
    return snap;
  }

  function switchThread(id) {
    if (!id) return Promise.resolve(null);
    st.wantThread = id;
    storeThread(id);
    swapDraft(id);
    syncView();
    st.threadLoad = loadThread(id);
    return st.threadLoad;
  }
  function abandonWant(id) {
    if (st.destroyed || st.wantThread !== id || st.threadId === id) return;
    st.wantThread = st.threadId;
    storeThread(st.threadId);
    swapDraft(draftKeyNow());
    syncView();
    route(st.threadId, { replace: true });
    if (resyncing) resyncAgain = true;
    else resync();
  }

  function startElapsed(startedAtMs) {
    elapsedStart = Number.isFinite(startedAtMs) ? startedAtMs : now();
    if (elapsedTimer) clearInterval(elapsedTimer);
    // Why: Without unref() the tick holds a test process open; jsdom's window.setInterval has none.
    elapsedTimer = setInterval(() => scheduleFlush(), 1000);
    if (elapsedTimer && typeof elapsedTimer.unref === 'function') elapsedTimer.unref();
  }
  function stopElapsed() {
    if (elapsedTimer) { clearInterval(elapsedTimer); elapsedTimer = null; }
    elapsedStart = null;
    if (el.orb) orbs.set(el.orb, 'rest');
  }
  function updateLiveElapsed() {
    if (elapsedStart != null && el.elapsed && st.model && st.model.live()) {
      el.elapsed.textContent = fmtElapsed(now() - elapsedStart);
    }
    updateThinking();
  }

  function afterFrame(frame) {
    if (frame.type === 'ask-start') { st.stopBy = null; startElapsed(Date.parse(frame.startedAt)); updateSendStop(); } else if (typeof frame.seq === 'number' && frame.type !== 'ask-done' && frame.type !== 'ask-error' && st.model && st.model.live() && el.stop && el.stop.hidden) {
      startElapsed(); updateSendStop();
    }
    if (frame.type === 'ask-done' || frame.type === 'ask-error') {
      stopElapsed(); updateSendStop(); announce('answer finished');
      if (!st.open) setUnread(true, st.threadId);
      if (frame.type === 'ask-done' && Array.isArray(frame.contexts)) setContexts(frame.contexts);
      refreshWorktrees();
      const q = queueOf(st.threadId);
      if (q && q.items.length) {
        const status = frame.status || 'done';
        const clean = frame.type === 'ask-done' && (status === 'done' || (status === 'stopped' && st.stopBy === 'voice'));
        if (clean) drainQueue(); else pauseQueue();
      }
      st.stopBy = null;
    }
    else if (frame.type === 'ask-message' && frame.message && (askedNotice(frame.message) || (frame.unread && askedCard(frame.message)))) {
      announce('run needs an answer');
    }
    if (frame.type === 'ask-engine') applyEnginePick(frame);
  }

  const askedNotice = (m) => typeof m.text === 'string' && /is waiting for your answer/.test(m.text);
  const askedCard = (m) => Array.isArray(m.blocks) && m.blocks.some((b) => b && b.kind === 'card' && b.state === 'proposed'
    && b.card && b.card.type === RUN_QUESTION_TYPE);

  function onHistoryCleared() {
    closePopover({ focusTrigger: false });
    if (st.threadId) { newThread({ focus: st.host !== 'dock' }); route(null, { replace: true }); }
  }

  function pushServerFrame(frame) {
    if (st.destroyed || !frame) return;
    let text = null;
    proposalHolds.serverCopy((cardId) => {
      if (text === null) { try { text = JSON.stringify(frame); } catch { text = ''; } }
      return text.includes(JSON.stringify(String(cardId)));
    });
    if (frame.type === 'ask-thread-deleted' || frame.type === 'ask-history-cleared') {
      const ids = Array.isArray(frame.threadIds) ? frame.threadIds.map(chatSubject) : null;
      if (ids) dismissSubject(ids, { doc });
      else if (frame.type === 'ask-history-cleared') dismissSubject((s) => s.startsWith(chatSubject('')), { doc });
      if (frame.type === 'ask-thread-deleted') return;
    }
    if (ctx.chatsCol) ctx.chatsCol.onFrame(frame);
    if (frame.type === 'ask-history-cleared') {
      const gone = Array.isArray(frame.threadIds) ? frame.threadIds : [...st.askedIn];
      for (const id of gone) st.askedIn.delete(id);
      if (Array.isArray(frame.threadIds)) for (const id of frame.threadIds) st.queues.delete(id);
      else st.queues.clear();
      forgetDrafts(Array.isArray(frame.threadIds) ? frame.threadIds : null);
      dropRecent(Array.isArray(frame.threadIds) ? frame.threadIds : null);
      onChatsClosed(Array.isArray(frame.threadIds) ? frame.threadIds : null);
      if (st.unread && (!Array.isArray(frame.threadIds) || frame.threadIds.includes(st.unreadThread))) setUnread(false);
      if (Array.isArray(frame.threadIds) && !frame.threadIds.includes(st.threadId)) { scheduleThreadsRefresh(); return; }
      onHistoryCleared();
      return;
    }
    if (frame.type === 'ask-command') {
      if (frame.threadId !== st.threadId) return;
      applyCommandFrame(frame.command);
      return;
    }
    if (frame.type === 'ask-command-summary') {
      if (frame.threadId !== st.threadId) return;
      st.commands.get(String(frame.blockId || ''))?.setSummary?.(frame.summary);
      return;
    }
    if (frame.type === 'ask-scope') {
      if (frame.threadId === st.threadId && frame.scope && typeof frame.scope === 'object') {
        applyServerScope(frame.scope, frame.label);
      }
      return;
    }
    if (frame.type === 'ask-widgets') {
      if (frame.threadId === threadIdNow()) st.widgets?.onSignal(frame);
      return;
    }
    if (THREADS_REFRESH_FRAMES.has(frame.type)) scheduleThreadsRefresh();
    if (frame.type === 'ask-message' && frame.unread === true && typeof frame.threadId === 'string'
      && (!st.open || frame.threadId !== st.threadId)) setUnread(true, frame.threadId);
    if ((frame.type === 'ask-done' || frame.type === 'ask-error') && !st.open && typeof frame.threadId === 'string'
      && frame.threadId !== st.threadId && st.askedIn.has(frame.threadId)) setUnread(true, frame.threadId);
    if ((frame.type === 'ask-done' || frame.type === 'ask-error') && typeof frame.threadId === 'string' && frame.threadId !== st.threadId) {
      const q = queueOf(frame.threadId);
      if (q && q.items.length) q.paused = true;
    }
    if (!st.model || frame.threadId !== st.threadId) return;
    if (frame.type === 'ask-message' && frame.sendId && st.echo && frame.sendId === st.echo.sendId && !st.echo.cleared) {
      st.echo.cleared = true;
      if (st.draftFor === st.echo.owner) clearSentDraft(st.echo.quoted, st.echo.requirements);
      else settleSentElsewhere(st.echo.owner, st.echo.text);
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

  function resync() {
    if (resyncing || !st.threadId || st.destroyed) return;
    if (typeof st.wantThread === 'string' && st.wantThread !== st.threadId) return;
    resyncing = true;
    const id = st.threadId;
    Promise.resolve()
      .then(() => loadThread(id))
      // Why: Without this catch one failed load leaves `resyncing` true and the chat never re-reads again.
      .catch(() => {})
      .then(() => {
        resyncing = false;
        if (resyncAgain) { resyncAgain = false; resync(); }
      });
  }

  function onHello(list) {
    if (st.destroyed || !Array.isArray(list)) return;
    st.subscribedFor = null;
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
        if (entry && hasSelectionInside(entry)) { rowPending = liveId; scheduleFlush(); }
        else { const row = rowOf(liveId); if (row) refreshRow(row); }
      }
      for (const id of d.blocks.keys()) {
        if (d.messages.has(id)) continue;
        if (d.label && st.model.live() && st.model.live().messageId === id) continue;
        const entry = st.rowEls && st.rowEls.get(id);
        if (st.model.live() && st.model.live().messageId === id && entry && hasSelectionInside(entry)) { rowPending = id; scheduleFlush(); continue; }
        const row = rowOf(id);
        if (row) refreshRow(row);
      }
      for (const id of d.answer) renderAnswerFor(id);
    }
    if (d.meters) updateMeters();
    if (d.worktrees) setWorktrees(st.model.worktrees());
    if (d.runLinks) st.runPoked = true;
    if (d.meters || d.worktrees) emitWatch('context');
    if (d.runLinks) emitWatch('links');
    const pop = st.popover;
    if (pop && typeof pop.refreshOn === 'function' && pop.refreshOn(d)) rebuildPopover(pop);
    updateLiveElapsed();
  }

  function scheduleFlush() {
    if (flushArmed || st.destroyed) return;
    flushArmed = true;
    raf(() => { flushArmed = false; flush(); });
  }

  function flush() {
    if (st.destroyed) return;
    flushExtra();
    proposalHolds.settleEnding();
    if (st.runPoked) repaintProgressCards();
    relayoutCards();
    if (st.open) void composerCards().sweep();
    if (st.open && describedGraphShowing()) void composerCards().describeGraphs();
    applyPin();
    st.moments?.refresh();
    updateAddons();
    if (st.rowEls) for (const id of st.rowEls.keys()) st.seenRows.add(id);
    revealWaiting();
  }

  function destroy() {
    if (elapsedTimer) { clearInterval(elapsedTimer); elapsedTimer = null; }
  }

  return { switchThread, stopElapsed, pushServerFrame, subscribe, onHello, scheduleFlush, destroy };
}
