import { closeOpenViewer } from '../artifacts/viewer.mjs';
import { notify } from '../feedback.mjs';
import { flagOn } from '../flags.mjs';
import { hdHash } from '../history/history-detail.mjs';
import { safeJson } from '../http.mjs';
import { RD_TERMINAL } from '../runs/step-model.mjs';

export const CHAT_THREAD_RE = /^ask_[0-9a-f]{8}$/;

export function createChatRoute({ deps, page, side, latestPipelineRun }) {
  const { router, runs, parseHash, rdHash, showView, currentView } = deps;
  let chatEntryPending = false;
  let chatComposerAdd = null;

  function enterChatView(param = '', prevView = null) {
    const parts = String(param || '').split('/').filter(Boolean);
    const head = parts[0] || '';
    let threadId = CHAT_THREAD_RE.test(head) ? head : null;
    const designAlias = head === 'new' && parts[1] === 'design' && flagOn('design');
    const designAll = designAlias && parts.length === 3 && parts[2] === 'all';
    if (head && !threadId && (head !== 'new' || parts[1] !== 'run')) {
      // Why: replaceState can throw (Safari limits how often it may run); the chat must still open.
      try { window.history.replaceState(null, '', '#chat'); } catch {}
      deps.wfvReturn = 'chat';
      parts.length = 0;
    }
    const viaEntry = chatEntryPending;
    chatEntryPending = false;
    if (!head && prevView && prevView !== 'chat') {
      const pick = (viaEntry ? null : page.askPanel?.unreadThreadId?.()) || page.askPanel?.threadId?.() || null;
      if (pick) {
        threadId = pick;
        try { window.history.replaceState(null, '', `#chat/${pick}`); } catch {}
        deps.wfvReturn = `chat/${pick}`;
      }
    }
    page.askPanel?.open({ threadId });
    if (designAlias) page.chatHome?.showDesign({ designs: designAll });
    if (chatComposerAdd) {
      const add = chatComposerAdd;
      chatComposerAdd = null;
      chatAddToComposer(add);
    }
    if (parts[1] === 'run' && parts[2]) redirectOldRunAddress(parts[2], parts[3] || '');
  }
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
  function chatRoute(threadId, { replace = false, design = false } = {}) {
    if (router.currentShownView !== 'chat') return;
    const [, cur] = parseHash();
    const parts = String(cur || '').split('/');
    const tail = replace && parts[1] === 'run' ? `/${parts.slice(1).join('/')}` : '';
    const target = design ? 'chat/new/design' : threadId ? `chat/${threadId}${tail}` : (tail ? `chat/new${tail}` : 'chat');
    if (location.hash.slice(1) === target) return;
    if (replace) {
      try { window.history.replaceState(null, '', `#${target}`); } catch {}
      deps.wfvReturn = target;
      return;
    }
    location.hash = target;
  }
  function chatAddToComposer({ quote, text }) {
    if (quote) page.askPanel?.setQuote(quote);
    const add = String(text ?? '').trim();
    if (add) page.askPanel?.appendToComposer(add);
    else if (router.currentShownView === 'chat' || quote) document.querySelector('[data-chat-page] textarea.ask-input')?.focus();
  }
  function openChat({ text = '', threadId = null, quote = null } = {}) {
    const id = typeof threadId === 'string' && CHAT_THREAD_RE.test(threadId) ? threadId : '';
    if (page.askSide && page.askSide.available()) {
      closeOpenViewer(document, { restore: false });
      side.askEntryThread = id || null;
      try { page.askSide.show({ focus: true }); } finally { side.askEntryThread = null; }
      if (id) page.askPanel?.open({ threadId: id });
      if (quote) page.askPanel?.setQuote(quote);
      const text1 = String(text ?? '').trim();
      if (text1) page.askPanel?.appendToComposer(text1);
      else document.querySelector('#ask-side [data-chat-page] textarea.ask-input')?.focus();
      return;
    }
    if (!(router.currentShownView === 'chat' && !id)) {
      const target = id ? `chat/${id}` : 'chat';
      chatEntryPending = !id;
      chatComposerAdd = { quote, text };
      if (location.hash.slice(1) === target) showView('chat', id);
      else location.hash = target;
      return;
    }
    chatAddToComposer({ quote, text });
  }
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
    const from = location.hash;
    void fetch(`/api/ask/runs/${encodeURIComponent(r.pipelineId)}`)
      .then((res) => (res.ok ? safeJson(res) : null))
      .catch(() => null)
      .then((data) => { if (location.hash === from) land(runPageHashOf(data, tab, r.pipelineId)); });
  }

  function askAboutDiffComment(comment, replyCount = 0, runId = '') {
    const where = `${comment.path}:${comment.line} (${comment.side})`;
    const thread = replyCount ? `, ${replyCount} ${replyCount === 1 ? 'reply' : 'replies'}` : '';
    const run = runId ? `, run ${runId}` : '';
    openChat({ text: `[diff comment ${comment.id} — ${where}${thread}${run}] "${comment.body}"` });
  }
  function toolPickToChat(files, { note = '' } = {}) {
    if (!page.askPanel || !Array.isArray(files) || !files.length) return;
    if (currentView() !== 'chat') openChat();
    void page.askPanel.addFiles(files);
    if (note) notify({ tone: 'warn', title: 'Pick element', detail: note });
  }

  return { enterChatView, chatRoute, openChat, openRun, askAboutDiffComment, toolPickToChat };
}
