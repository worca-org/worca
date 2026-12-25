// ui/public/chat/chat-page.mjs — the Chat page in the app: the one chat panel (ask-panel.mjs), the deps object its cards read, the cards
// and add-ons registered for it, and the parts around it. Each part has its own file and its own state:
//   chat-route.mjs     its addresses, and the ways into a chat from other pages
//   side-column.mjs    the same chat beside another page
//   home-app.mjs       the home a new chat starts on; pinned-workflows.mjs, its pins
//   page-context.mjs   what the chat is told about the page on screen
//   run-snapshots.mjs  the runs it shows; run-controls.mjs, what they can be told to do
//   open-links.mjs     what its links and files open
// app.js calls wire, mount, mountHome and wireLinks in this order while it starts. `page` below is what the parts read of each other.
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
  let askPanel = null;           // assigned by mount(); every reader uses askPanel?.
  let chatSummariesPref = true;    // Settings › Chat › Summarise commands (#911): GET /api/settings chat.summariseCommands
  function setChatSummariesPref(chat) {
    const on = !(chat && chat.summariseCommands === false);
    if (on === chatSummariesPref) return;
    chatSummariesPref = on;
    askPanel?.refreshCommandCards();
  }
  // The ONE mutable deps object the Chat page's cards read at call time; registerCards, open-links.mjs and app.js (howtoButton) fill it.
  const chatDeps = {
    openRun: (ref, opts) => openRun(ref, opts),   // C14: a run from a chat opens on the Runs page
    openArtifact: (ref, artifact) => chatDeps.openRun(ref, { tab: 'artifacts' }),
    // #948 s2: Rename… in the Chats column, and the project or workspace name on a chat row.
    prompt: (o) => promptModal(o),
    scopeName: (s) => {
      if (s && s.projectKey) { const p = (state.projects || []).find((x) => x.key === s.projectKey); return p ? p.name || projectName(p.path) : ''; }
      if (s && s.workspaceId) { const w = (state.workspaces || []).find((x) => x.id === s.workspaceId); return w ? w.name : ''; }
      return '';
    },
  };
  /** Shaper s5, chat flow C18: the run lines of the chat (registerChatRunLine), so a round-changed frame re-reads a finished run. */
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

  /** The test hooks, and the logo. */
  function wire() {
    if (typeof window !== 'undefined' && window.__np) window.__np.askRunStore = askRunStore;
    if (typeof window !== 'undefined' && window.__np) window.__np.chatRunControls = chatRunControls;
    // The worca logo (#chat/new, home) on Chat home is a no-op: its push would be swapped back to #chat, leaving a Back
    // step that goes nowhere.
    for (const a of document.querySelectorAll('.brand a.logo, .brand a.logo-mark')) {
      a.addEventListener('click', (e) => { if (router.currentShownView === 'chat' && location.hash === '#chat') e.preventDefault(); });
    }
    // Test hook (worca Chat): the seams as an in-app caller sees them.
    if (typeof window !== 'undefined') {
      window.__np = Object.assign(window.__np || {}, {
        chat: {
          deps: chatDeps, enterChatView, openChat, getPageContext, getPageChips, getPageScope, paintChatUnread,
          get askSide() { return side.askSide; },
        },
      });
    }
  }

  /** Pin the chat to a project the Add project dialog just added (P4b panel API; a no-op without a key). */
  function scopeChatTo(project) {
    if (project && project.key) askPanel?.setScope?.({ pinned: true, projectKey: project.key, label: project.name });
  }
  /** Every card and composer add-on: their order is the order they show in, and all of them come before the panel. */
  function registerCards() {
    // Chat flow C18: a run in the chat is one line (chat/run-line-row.mjs); its Stop and View run reach these controls.
    chatRunCards = registerChatRunLine({ controls: chatRunControls, runStore: askRunStore });
    registerRunProposalCard({ controls: chatRunControls });   // plan 05 (05-2b): a plain run proposal is the four-line card
    chatDeps.runControls = chatRunControls;        // the panel's own run line (a progress block no builder took)
    registerDirectionAddon();                      // R10: the composer's "→ <run title>" chip
    // worca Chat P2 (CONTRACT §2/§4): the chat's action cards, registered before the chat mounts, and the ONE Ship it opener
    // — the pull-request card's button (P1's card ctx calls chatDeps.openShipIt with the card's ask link) and run cards (no
    // link).
    registerChatActionCards();
    chatDeps.openShipIt = openShipItFor;
    // Projects, any way P4: the scope menu's "Add project…" — P2: the dialog opens on New, and the project it adds becomes
    // the chat's scope (scopeChatTo, after a New, a Folder add or a clone done from that dialog).
    chatDeps.openAddProject = () => { void addProjectFlow({ mode: 'new', onAdded: scopeChatTo }); };
    registerScopeSwitchCard();
    registerEnvironmentCard();   // the environment card: a project's spec, build or sandbox settings (docs/environment-spec.md)
    registerQuestionCard();   // freeform chat D5: the ask_question card (Open in worca parity)
    // Plan 06 (C8): a run's question as its own card, drawn and answered by the run page's own renderers through the chat
    // run card's controls (v3 Δ6: chatRunControls.answer is the chat's delegate; a .qpanel's buttons send nothing alone).
    registerRunQuestionCard({ controls: { paintQuestion: chatPaintQuestion, releaseQuestion: chatReleaseQuestion, answer: (ref, id, payload) => chatRunControls.answer(ref, id, payload) } });
    // A chat's design cards (rounds, design questions, sound): drawn by the design open beside the chat (designChatHost).
    designChatCards = registerDesignChatCards({ doc: document, studio: () => deps.designStudio?.studio || null, enabled: () => flagOn('design') });
    // The chat files card (show_files) and its built-in file renderers, registered before the chat mounts too.
    registerFilesCard();
    home.registerChips();
  }

  function mount() {
    registerCards();
    // The Chat page (worca Chat P1): createAskPanel builds div.chat-page and it lives in <section data-view="chat">.
    // Mounted HERE, above the boot route, so a boot on Chat (the default) opens it at once. Extension registrations
    // (registerChatCard / registerComposerAddon, worca Chat CONTRACT §2) must run above this line. The panel fetches
    // only when Chat first shows (or on a hello for an open chat).
    // A chat's widgets beside the conversation (docs/chat.md, "Widgets on screen").
    chatWidgetsHost = createChatWidgets({
      fetch: (...a) => fetch(...a), storage: localStorage, now: () => Date.now(), runStore: askRunStore,
      controls: chatRunControls,     // a followed run's card (chat flow C12): Resume, Create PR, and whether a PR host exists
      openFile: (run, path, list) => chatDeps.openArtifact({ pipelineId: run }, { relPath: path }, list),   // a run card's files (C8)
      openRun: (ref) => chatDeps.openRun(ref),
      openGroup: (id) => { side.askSide?.uncover?.(); location.hash = `#group/${encodeURIComponent(id)}`; },
      openAttachment: (threadId, att) => chatDeps.openFiles({ threadId, index: 0,
        items: [{ attId: att.id, name: att.name, bytes: att.bytes, kind: att.kind }] }),
      notify: (o) => notify(o),
    });
    askPanel = createAskPanel({
      doc: document,
      designChat: deps.designChatHost,   // a design chat's dock (docs/design.md, "In the chat")
      win: window,
      fetch: (...args) => fetch(...args),
      // Shared terminal (#574): a click on a command card's folder shows its tab in the pane below (Ask's own commands never do).
      showTerminal: (sessionId) => deps.toolPanel?.showSession(sessionId),
      sendWs: (obj) => {
        const ws = state.ws;
        if (ws && state.wsReady) {
          try { ws.send(JSON.stringify(obj)); } catch { /* ignore */ }
        }
      },
      confirm: confirmModal,
      getPageContext,
      // Ask worca beside the page (R11): Open in New run from the chat is a page it opens, so a covering column steps aside.
      openNewPipeline: (prefill) => { side.askSide?.uncover(); openNewPipeline(prefill); },
      openComposer: (id) => { openWorkflowFromAsk(id, { reveal: true }); },
      composerActions: askComposerActions(),        // Ask's draft and graph cards: the Workflows chat's actions (ask-composer-cards.mjs)
      // Connect <engine> (engine-setup.mjs): the picker's rows for an engine not installed here, a signed-out Claude's notice.
      openEngineSetup: (engine) => { openEngineSetup(engine); },
      // The picker's "More harnesses": the Models view with Add model on that harness. OpenCode lists its own models, so
      // it opens at that list; every other sign-in opens at step 1 with the harness picked.
      // A model added there becomes the chat's pick on the way back.
      openAddModel: (engine) => { side.askSide?.uncover(); addModelOn(engine, { onAdded: (ids) => askPanel?.pickAddedModel(ids, engine) }); },
      loadMarkdown: loadAskMarkdown,
      hljsLoader: diffHljsLoader,
      storage: localStorage,
      raf: window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : ((fn) => setTimeout(fn, 0)),
      now: () => Date.now(),
      runStore: askRunStore,
      // Voice mode (docs/speech.md): the mic in the composer; the controller owns the audio.
      createVoice: (hooks) => createVoiceController({ win: window, doc: document, fetch: (...args) => fetch(...args), ...hooks }),
      // worca Chat (CONTRACT §3): the mutable deps later plans swap, the address, the Chat row's dot.
      chatDeps,
      chatWidgets: chatWidgetsHost,
      onRoute: chatRoute,
      onUnread: paintChatUnread,
      summariseCommands: () => chatSummariesPref,
      // Ask worca beside the page: the page on screen as chips and as a new side chat's scope, and the column's head buttons.
      getPageChips,
      onToolScope: (hint) => deps.toolPanel?.onContextChange(hint),         // a chat switch or a scope change moves no hash; hint.created: a new chat's id
      onChatsClosed: (ids) => { for (const id of ids || [null]) deps.toolPanel?.closeScope({ type: 'chat', id }); },   // null: every chat (a history clear)
      getPageScope,
      sideActions: {
        hide: () => side.askSide?.hide(),
        // L8: the thread moves to the Chat page; the column stays wanted, so the next page shows it again.
        // An empty chat goes as chat/new (home): a bare #chat would open another, unread chat instead (enterChatView).
        openInChat: (id) => { location.hash = id ? `chat/${id}` : 'chat/new'; },
        openHistoryInChat: () => { side.askHistoryOnChat = true; location.hash = askPanel.threadId() ? `chat/${askPanel.threadId()}` : 'chat/new'; },
        // R11: a page the chat opens itself (a topic row, Manage in Connectors, a run card's Open run) shows where the
        // column covers the page.
        uncover: () => side.askSide?.uncover(),
      },
    });
    ($('section.view[data-view="chat"]') || document.body).appendChild(askPanel.root);
    // Ask worca beside the page: the header toggle docks this same panel in aside#ask-side on every page but Chat,
    // Workflows and Design (syncAskSide decides per route). Made here, after the panel and before the boot route.
    side.mountAskSide();
  }

  /** The person's marks on the answers, and the home. After the panel, before the boot route. */
  function mountHome() {
    // Pinpoint (#669) on the chat's answers: Disagree, Use this and Go deeper send at once with the quote.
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
      if (type === 'log') return;                                // a log line changes no tile
      if (side.askSide?.shown()) askPanel?.pageChanged?.();           // Ask worca beside the page: a live run's name and status reach its chip
    });
  }

  /** The page is left: voice stops and popovers close, the panel keeps its chat for the way back. An armed intent no send
   *  carries is dropped, so a later visit never finds it armed. */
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
