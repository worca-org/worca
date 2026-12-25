// ui/public/chat/side-column.mjs — Ask worca beside the page: the column that docks the one chat on every page but Chat, Workflows and
// Design, its button in the header, and the dots of an unread reply.
import { createAskSide, sideTier } from '../ask-side.mjs';
import { $ } from '../page-util.mjs';

export function createSideColumn({ deps, page }) {
  const { localStorage, applySidebarCollapsed, repaintNavMode } = deps;
  let askSide = null;            // Ask worca beside the page: the side column's controller (ask-side.mjs), made after askPanel
  let askHistoryOnChat = false;  // the column's "Open History in Chat": the Chat page opens its History column once it hosts the chat
  let askEntryThread = null;     // openChat({ threadId }) on a hidden column: the chat it opens on (askSide onShow), never the stored one first

  /** Ask worca beside the page: which host the ONE chat page has on this route (showView, after the leave-Chat block and
   *  before enterChatView). Chat: the page — the column and its button hide, the person's choice kept. Workflows and
   *  Design: no column (Workflows has no top bar, Design its own chat). Every other page: the button, and the column
   *  when the person left it open. */
  function syncAskSide(name) {
    if (!askSide || !page.askPanel) return;
    const btn = $('#topnav-ask');
    if (name === 'chat') {
      askSide.setAvailable(false);
      if (btn) btn.hidden = true;
      const section = $('section.view[data-view="chat"]');
      if (section && page.askPanel.root.parentNode !== section) section.appendChild(page.askPanel.root);
      page.askPanel.setHost('page');
      if (askHistoryOnChat) { askHistoryOnChat = false; page.askPanel.setHistoryOpen(true, { persist: false }); }
      return;
    }
    askHistoryOnChat = false;
    const noColumn = name === 'workflows' || name === 'design';
    if (btn) btn.hidden = noColumn;
    askSide.setAvailable(!noColumn);
  }
  /** Below 1081px the side column covers the main column: the page behind it is inert while it shows (with the phone drawer's). */
  function paintAskSideCover() {
    const covers = !!(askSide && askSide.shown()) && sideTier(window.innerWidth || 0) !== 'push';
    $('.main')?.toggleAttribute('inert', covers || deps.mobileNavOpen);
  }
  /** The Chat row's dot (ask-panel onUnread): a reply in the chat the page shows finished while Chat was not on screen. */
  function paintChatUnread(on) {
    const dot = document.getElementById('nav-chat-unread');
    if (dot) dot.hidden = !on;
    // Ask worca beside the page (L13): the header toggle mirrors the Chat row's dot.
    const askDot = document.getElementById('topnav-ask-dot');
    if (askDot) askDot.hidden = !on;
    document.getElementById('topnav-ask')?.setAttribute('aria-label', on ? 'Ask worca, new reply' : 'Ask worca');
    const row = document.querySelector('.nav button[data-nav="chat"]');
    if (!row) return;
    if (on) row.setAttribute('aria-label', 'Chat, new reply');
    else row.removeAttribute('aria-label');
  }
  /** Built after the panel and before the boot route: the header toggle docks this same panel in aside#ask-side. */
  function mountAskSide() {
    if ($('#ask-side') && $('#topnav-ask')) {
      askSide = createAskSide({
        doc: document,
        win: window,
        storage: localStorage,
        aside: $('#ask-side'),
        button: $('#topnav-ask'),
        getTermW: () => (deps.toolPanel?.isOpen() ? (parseInt(document.body?.style.getPropertyValue('--term-w'), 10) || 460) : 0),
        onShow: ({ focus, button }) => {
          const host = $('#ask-side [data-ask-side-host]');
          if (host && page.askPanel.root.parentNode !== host) host.appendChild(page.askPanel.root);
          page.askPanel.setHost('dock');
          // L13: the header button lands where the Chat row does, on the chat whose reply lit the dot; an entry point naming a
          // chat (openChat({ threadId })) opens that one; a route or any other entry point keeps the chat the column showed.
          const want = askEntryThread || (button ? page.askPanel.unreadThreadId() : null);
          page.askPanel.open(want ? { threadId: want } : undefined, { focus });
        },
        onHide: () => page.askPanel?.close(),
        onLayout: () => {
          const was = document.body.classList.contains('rail-collapsed');
          applySidebarCollapsed();
          // A fold the column forces (or gives back) repaints the menu as the rail tier does: Runs' title, the run tiles, the bands.
          if (document.body.classList.contains('rail-collapsed') !== was) repaintNavMode();
          paintAskSideCover();
        },
      });
      // L12: the terminal pane narrows the page too — its open, its close and a drag of its width (--term-w on the body)
      // re-ask the rail question.
      if (typeof window.MutationObserver === 'function') {
        const body = document.body;
        const termSig = () => `${body.classList.contains('term-open')}:${body.style.getPropertyValue('--term-w')}`;
        let term = termSig();
        new window.MutationObserver(() => {
          if (document.body !== body) return;                    // a torn-down page (tests boot one app per window)
          const now = termSig();
          if (now !== term) { term = now; askSide.relayout(); }
        }).observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
      }
      // A Details tab or a Diff file changes the page context with no hashchange (replaceState, a class): the chips follow.
      $('.main')?.addEventListener('click', () => { if (askSide.shown()) queueMicrotask(() => page.askPanel?.pageChanged?.()); });
      // A page link in the chat (a run, a project it names) opens that page: where the column covers the page it steps
      // aside so the page shows. A link the chat handles itself, or one opened in a new tab, leaves it be.
      $('#ask-side').addEventListener('click', (e) => {
        if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        if (e.target?.closest?.('a[href^="#"]')) askSide.uncover();
      });
    }
  }

  return {
    syncAskSide, paintAskSideCover, paintChatUnread, mountAskSide,
    get askSide() { return askSide; },
    get askHistoryOnChat() { return askHistoryOnChat; }, set askHistoryOnChat(v) { askHistoryOnChat = v; },
    get askEntryThread() { return askEntryThread; }, set askEntryThread(v) { askEntryThread = v; },
  };
}
