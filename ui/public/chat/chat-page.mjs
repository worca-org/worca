import { createAskPanel } from '../ask-panel.mjs';
import { createVoiceController } from '../ask-voice.mjs';
import { registerDesignChatCards } from '../design/chat-cards.mjs';
import { notify } from '../feedback.mjs';
import { flagOn } from '../flags.mjs';
import { $, projectName } from '../page-util.mjs';
import { registerChatActionCards } from './action-cards.mjs';
import { createChatRoute } from './chat-route.mjs';
import { registerDirectionAddon } from './direction.mjs';
import { registerEnvironmentCard } from './environment-card.mjs';
import { registerFilesCard } from './files-card.mjs';
import { createHomeApp } from './home-app.mjs';
import { registerMemoryCard } from './memory-card.mjs';
import { createOpenLinks } from './open-links.mjs';
import { createPageContext } from './page-context.mjs';
import { createPinnedWorkflows } from './pinned-workflows.mjs';
import { registerQuestionCard } from './question-card.mjs';
import { createRunControls } from './run-controls.mjs';
import { registerChatRunLine } from './run-line-row.mjs';
import { registerRunProposalCard } from './run-proposal-card.mjs';
import { registerRunQuestionCard } from './run-question-card.mjs';
import { createRunSnapshots } from './run-snapshots.mjs';
import { registerScopeSwitchCard } from './scope-switch-card.mjs';
import { createSideColumn } from './side-column.mjs';
import { createChatWidgets } from './widgets-column.mjs';

export function createChatPage({ deps }) {
  const {
    state, router, localStorage, loadAskMarkdown, diffHljsLoader, pinpoint, promptModal, openShipItFor, addProjectFlow, confirmModal,
    openNewPipeline, openWorkflowFromAsk, askComposerActions, openEngineSetup, addModelOn,
  } = deps;
  let askPanel = null;
  let chatSummariesPref = true;
  function setChatSummariesPref(chat) {
    askPanel?.setSuggestionsOn(!(chat && chat.suggestions === false));
    const on = !(chat && chat.summariseCommands === false);
    if (on === chatSummariesPref) return;
    chatSummariesPref = on;
    askPanel?.refreshCommandCards();
  }
  let workspacesAsked = false;
  function askWorkspaces() {
    if (workspacesAsked) return;
    workspacesAsked = true;
    void Promise.resolve(deps.withWorkspaces()).catch(() => {});
  }
  const chatDeps = {
    openRun: (ref, opts) => openRun(ref, opts),
    openArtifact: (ref, artifact) => chatDeps.openRun(ref, { tab: 'artifacts' }),
    prompt: (o) => promptModal(o),
    scopeName: (s) => {
      if (s && s.projectKey) { const p = (state.projects || []).find((x) => x.key === s.projectKey); return p ? p.name || projectName(p.path) : ''; }
      if (s && s.workspaceId) { const w = (state.workspaces || []).find((x) => x.id === s.workspaceId); if (!w) askWorkspaces(); return w ? w.name : ''; }
      return '';
    },
  };
  let chatRunCards = null;
  let chatWidgetsHost = null;
  let designChatCards = null;

  const page = {
    chatDeps,
    get askPanel() { return askPanel; }, get chatWidgetsHost() { return chatWidgetsHost; }, get chatRunCards() { return chatRunCards; },
    get designChatCards() { return designChatCards; }, get chatSummariesPref() { return chatSummariesPref; },
    get askSide() { return side.askSide; }, get chatHome() { return home.chatHome; },
    get chatLinksPref() { return links.chatLinksPref; }, get previewPortGate() { return links.previewPortGate; },
  };
  const { askRunStore, latestPipelineRun, pokeAskRuns } = createRunSnapshots({ deps });
  const { chatRunControls, chatLiveRun, chatPaintQuestion, chatReleaseQuestion } = createRunControls({ deps, chatDeps, latestPipelineRun, pokeAskRuns });
  const { getPageContext, toolPageContext, getPageChips, getPageScope } = createPageContext({ deps, page });
  const side = createSideColumn({ deps, page });
  const { enterChatView, chatRoute, openChat, openRun, askAboutDiffComment, toolPickToChat } = createChatRoute({ deps, page, side, latestPipelineRun });
  const { loadHomePins, toggleHomePin, homePinned } = createPinnedWorkflows();
  const home = createHomeApp({ deps, page, loadHomePins, setChatSummariesPref, scopeChatTo });
  const links = createOpenLinks({ deps, page, chatDeps });
  const { syncAskSide, paintAskSideCover, paintChatUnread } = side;
  const { openChatFile, setChatLinksPref, setPreviewPortGate, wireLinks } = links;

  function wire() {
    if (typeof window !== 'undefined' && window.__np) window.__np.askRunStore = askRunStore;
    if (typeof window !== 'undefined' && window.__np) window.__np.chatRunControls = chatRunControls;
    for (const a of document.querySelectorAll('.brand a.logo, .brand a.logo-mark')) {
      a.addEventListener('click', (e) => { if (router.currentShownView === 'chat' && location.hash === '#chat') e.preventDefault(); });
    }
    if (typeof window !== 'undefined') {
      window.__np = Object.assign(window.__np || {}, {
        chat: {
          deps: chatDeps, enterChatView, openChat, getPageContext, getPageChips, getPageScope, paintChatUnread,
          get askSide() { return side.askSide; },
        },
      });
    }
  }

  function scopeChatTo(project) {
    if (project && project.key) askPanel?.setScope?.({ pinned: true, projectKey: project.key, label: project.name });
  }
  function registerCards() {
    chatRunCards = registerChatRunLine({ controls: chatRunControls, runStore: askRunStore });
    registerRunProposalCard({ controls: chatRunControls });
    chatDeps.runControls = chatRunControls;
    registerDirectionAddon();
    registerChatActionCards();
    chatDeps.openShipIt = openShipItFor;
    chatDeps.openAddProject = () => { void addProjectFlow({ mode: 'new', onAdded: scopeChatTo }); };
    registerScopeSwitchCard();
    registerEnvironmentCard();
    registerQuestionCard();
    registerMemoryCard();
    registerRunQuestionCard({ controls: { paintQuestion: chatPaintQuestion, releaseQuestion: chatReleaseQuestion, answer: (ref, id, payload) => chatRunControls.answer(ref, id, payload) } });
    designChatCards = registerDesignChatCards({ doc: document, studio: () => deps.designStudio?.studio || null, enabled: () => flagOn('design') });
    registerFilesCard();
    home.registerChips();
  }

  function mount() {
    registerCards();
    chatWidgetsHost = createChatWidgets({
      fetch: (...a) => fetch(...a), storage: localStorage, now: () => Date.now(), runStore: askRunStore,
      controls: chatRunControls,
      openFile: (run, path, list) => chatDeps.openArtifact({ pipelineId: run }, { relPath: path }, list),
      openRun: (ref) => chatDeps.openRun(ref),
      openGroup: (id) => { side.askSide?.uncover?.(); location.hash = `#group/${encodeURIComponent(id)}`; },
      openAttachment: (threadId, att) => chatDeps.openFiles({ threadId, index: 0,
        items: [{ attId: att.id, name: att.name, bytes: att.bytes, kind: att.kind }] }),
      notify: (o) => notify(o),
    });
    askPanel = createAskPanel({
      doc: document,
      designChat: deps.designChatHost,
      win: window,
      fetch: (...args) => fetch(...args),
      showTerminal: (sessionId) => deps.toolPanel?.showSession(sessionId),
      sendWs: (obj) => {
        const ws = state.ws;
        if (ws && state.wsReady) {
          try { ws.send(JSON.stringify(obj)); } catch {}
        }
      },
      confirm: confirmModal,
      getPageContext,
      openNewPipeline: (prefill) => { side.askSide?.uncover(); openNewPipeline(prefill); },
      openComposer: (id) => { openWorkflowFromAsk(id, { reveal: true }); },
      composerActions: askComposerActions(),
      openEngineSetup: (engine) => { openEngineSetup(engine); },
      openAddModel: (engine) => { side.askSide?.uncover(); addModelOn(engine, { onAdded: (ids) => askPanel?.pickAddedModel(ids, engine) }); },
      loadMarkdown: loadAskMarkdown,
      hljsLoader: diffHljsLoader,
      storage: localStorage,
      raf: window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : ((fn) => setTimeout(fn, 0)),
      now: () => Date.now(),
      runStore: askRunStore,
      createVoice: (hooks) => createVoiceController({ win: window, doc: document, fetch: (...args) => fetch(...args), ...hooks }),
      chatDeps,
      chatWidgets: chatWidgetsHost,
      onRoute: chatRoute,
      onUnread: paintChatUnread,
      summariseCommands: () => chatSummariesPref,
      getPageChips,
      onToolScope: (hint) => deps.toolPanel?.onContextChange(hint),
      onChatsClosed: (ids) => { for (const id of ids || [null]) deps.toolPanel?.closeScope({ type: 'chat', id }); },
      getPageScope,
      sideChatsHost: $('#side-chats'), sideChatsActions: $('#side-chats-acts'),
      goChat: (id, { design = false } = {}) => {
        const want = design ? 'chat/new/design' : id ? `chat/${id}` : 'chat/new';
        if (location.hash.slice(1) !== want) location.hash = want;
      },
      closeSideNav: deps.closeSideNav, toggleSideRail: deps.toggleSideRail, revealSideList: deps.revealSideList,
      sideActions: {
        hide: () => side.askSide?.hide(),
        openInChat: (id) => { location.hash = id ? `chat/${id}` : 'chat/new'; },
        openHistoryInChat: () => { side.askListOnChat = true; location.hash = askPanel.threadId() ? `chat/${askPanel.threadId()}` : 'chat/new'; },
        uncover: () => side.askSide?.uncover(),
      },
    });
    ($('section.view[data-view="chat"]') || document.body).appendChild(askPanel.root);
    side.mountAskSide();
  }

  function mountHome() {
    pinpoint.addSurface(askPanel.root, {
      kind: 'chat',
      unit: (el) => el.closest('.ask-msg-assistant .ask-answer.ask-md'),
      container: () => askPanel.root.querySelector('.ask-transcript') || askPanel.root,
      bounds() {
        const t = (askPanel.root.querySelector('.ask-transcript') || askPanel.root).getBoundingClientRect();
        const box = askPanel.root.querySelector('.ask-composer-box');
        const top = box ? box.getBoundingClientRect().top - 8 : t.bottom;
        return { left: t.left, right: t.right, top: t.top, bottom: Math.min(t.bottom, top > t.top ? top : t.bottom) };
      },
      draft(quote, text) {
        askPanel.setQuote(quote);
        if (text) askPanel.appendToComposer(text);
        else askPanel.root.querySelector('textarea.ask-input')?.focus();
      },
      send: (quote, text) => askPanel.sendQuoted({ quote, text }),
    });
    home.mount();
    askRunStore.subscribe((runId, type) => {
      if (type === 'log') return;
      if (side.askSide?.shown()) askPanel?.pageChanged?.();
    });
  }

  function leave() {
    askPanel?.close();
    home.chatIntent.leave();
    home.chatDesignFormat.clear();
  }

  return Object.assign(page, {
    askRunStore, latestPipelineRun, pokeAskRuns, chatRunControls, chatLiveRun, chatPaintQuestion, chatReleaseQuestion,
    setChatSummariesPref, setChatLinksPref, setPreviewPortGate, openChatFile, toolPageContext,
    enterChatView, openChat, askAboutDiffComment, toolPickToChat, syncAskSide, paintAskSideCover, toggleHomePin, loadHomePins, homePinned,
    wire, mount, mountHome, wireLinks, leave,
  });
}
