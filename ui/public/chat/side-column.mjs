import { createAskSide, sideTier } from '../ask-side.mjs';
import { $ } from '../page-util.mjs';

export function createSideColumn({ deps, page }) {
  const { localStorage, applySidebarCollapsed, repaintNavMode } = deps;
  let askSide = null;
  let askHistoryOnChat = false;
  let askEntryThread = null;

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
  function paintAskSideCover() {
    const covers = !!(askSide && askSide.shown()) && sideTier(window.innerWidth || 0) !== 'push';
    $('.main')?.toggleAttribute('inert', covers || deps.mobileNavOpen);
  }
  function paintChatUnread(on) {
    const dot = document.getElementById('nav-chat-unread');
    if (dot) dot.hidden = !on;
    const askDot = document.getElementById('topnav-ask-dot');
    if (askDot) askDot.hidden = !on;
    document.getElementById('topnav-ask')?.setAttribute('aria-label', on ? 'Ask worca, new reply' : 'Ask worca');
    const row = document.querySelector('.nav button[data-nav="chat"]');
    if (!row) return;
    if (on) row.setAttribute('aria-label', 'Chat, new reply');
    else row.removeAttribute('aria-label');
  }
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
          const want = askEntryThread || (button ? page.askPanel.unreadThreadId() : null);
          page.askPanel.open(want ? { threadId: want } : undefined, { focus });
        },
        onHide: () => page.askPanel?.close(),
        onLayout: () => {
          const was = document.body.classList.contains('rail-collapsed');
          applySidebarCollapsed();
          if (document.body.classList.contains('rail-collapsed') !== was) repaintNavMode();
          paintAskSideCover();
        },
      });
      if (typeof window.MutationObserver === 'function') {
        const body = document.body;
        const termSig = () => `${body.classList.contains('term-open')}:${body.style.getPropertyValue('--term-w')}`;
        let term = termSig();
        new window.MutationObserver(() => {
          if (document.body !== body) return;
          const now = termSig();
          if (now !== term) { term = now; askSide.relayout(); }
        }).observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
      }
      $('.main')?.addEventListener('click', () => { if (askSide.shown()) queueMicrotask(() => page.askPanel?.pageChanged?.()); });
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
