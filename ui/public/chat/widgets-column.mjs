// ui/public/chat/widgets-column.mjs — a chat's widgets beside the conversation (plan 02 C8, README S8). app.js makes
// one host with createChatWidgets; the panel mounts it on `aside.chat-widgets` and tells it the chat on screen, the view
// and every change of the page's width (ask-panel.mjs, C7). It loads the stored column of the chat on screen
// (`GET /api/ask/threads/:id/widgets`), paints it in the stored order (the browser never sorts, D2), folds and hides with
// Undo, and opens a row's file, attachment, run or sequence. Behind the Labs flag `chatWidgets`: off, the column is
// empty and nothing is asked. Where the column has no room the cards fold to one chip above the message box (C11); a
// press opens the same aside over the page as a sheet, with a scrim. The chat head's Widgets button closes the column
// for this chat, and is the only way to open it again (the closed list is the browser's, widgets-layout.mjs). Bound
// rows read the browser's facts (widget-facts.mjs): a run the tab holds moves with its frames, with no chat turn and no
// widget request. No state in module scope.
import { widgetView, bindTargets, widgetMark } from '../../../src/shared/chat-widgets/view.mjs';
import { RUN_STATES } from '../../../src/shared/run-model.mjs';
import { createWidgetFacts } from './widget-facts.mjs';
import { paintWidget } from './widget-card.mjs';
import { widgetsMode, readClosed, setClosed } from './widgets-layout.mjs';
import { keepFocus } from './keep-focus.mjs';
import { chatSubject } from '../feedback.mjs';
import { paintStatusDot, DONE_CHECK } from '../status-dot.mjs';
import { icon } from '../icons.mjs';

const POST_HEADERS = Object.freeze({ 'Content-Type': 'application/json' });
const widgetsUrl = (threadId) => `/api/ask/threads/${encodeURIComponent(threadId)}/widgets`;
const widgetUrl = (threadId, id) => `${widgetsUrl(threadId)}/${encodeURIComponent(id)}`;

/** The chip's mark: a view's mark (`widgetMark`) → the shared status dot's model, as the card paints its rows. */
const CHIP_DOTS = Object.freeze({
  done: DONE_CHECK,
  work: Object.freeze({ ...RUN_STATES.working, state: 'working' }),
  ask: Object.freeze({ ...RUN_STATES['needs-you'], state: 'needs-you' }),
  wait: Object.freeze({ ...RUN_STATES.waiting, state: 'waiting' }),
  failed: Object.freeze({ ...RUN_STATES.failed, state: 'failed' }),
});

function make(doc, tag, cls) {
  const n = doc.createElement(tag);
  n.className = cls;
  return n;
}
/** Writes only a change. */
function setText(n, text) { if (n.textContent !== text) n.textContent = text; }
function setAttr(n, name, value) { if (n.getAttribute(name) !== value) n.setAttribute(name, value); }

/** The server's own words for a refusal, else the status. */
async function reasonOf(res) {
  try {
    const body = await res.json();
    if (body && typeof body.error === 'string' && body.error) return body.error;
  } catch { /* no body */ }
  return `HTTP ${res.status}`;
}

/**
 * @param {{ fetch: Function, storage?: Storage|null, now?: () => number, runStore?: object|null,
 *   flagOn?: () => boolean, onFlag?: (fn: (on: boolean) => void) => () => void,
 *   openFile: (run: string, path: string) => void, openRun: (ref: object) => void, openGroup: (id: string) => void,
 *   openAttachment: (threadId: string, att: object) => void, notify: (o: object) => void, pressTimeoutMs?: number }} deps
 * @returns {{ mount(slots: object, ctx: object): { onSignal(frame), relayout(), reload(), sheetOpen(), closeSheet(), destroy() } }}
 */
export function createChatWidgets({ fetch, storage = null, now = () => Date.now(), runStore = null, flagOn = () => false,
  onFlag = () => () => {}, openFile, openRun, openGroup, openAttachment, notify }) {   // pressTimeoutMs (02-4)

  /**
   * @param {{ page: HTMLElement, column: HTMLElement, scrim: HTMLElement|null, chip: HTMLElement|null, head: HTMLElement|null }} slots
   * @param {object} ctx  the panel's: doc, win, threadId(), view(), host(), chatsPushWidth(), panelWidth(), watch(fn),
   *   announce(text), attachment(id), revealCard(cardId), closeChats()
   */
  function mount(slots, ctx) {
    const { page, column } = slots;
    const chip = slots.chip || null;
    const scrim = slots.scrim || null;
    const head = slots.head || null;
    const doc = ctx.doc;
    let destroyed = false;
    let gen = 0;                 // the newest load; an older answer is dropped
    let thread = null;           // the chat whose column is shown or loading
    let data = null;             // its answer: { rev, widgets, folded: Set, holds }, null while none came
    const hiding = new Set();    // ids hidden here whose POST has not answered (or answered ok) — left out of the paint
    const cards = new Map();     // widget id → { el, key }
    const seen = new Map();      // chat id → Set of widget ids shown in this page (a card rises in once)
    let firstView = null;        // the first shown widget's view: the chip's title and mark
    let sheet = null;            // { opener } while the aside is open as a sheet over the page
    let chipParts = null;        // the chip's button and its parts, built on the first chip
    const keeper = keepFocus(column, doc);

    // The bound rows' facts; a change repaints the cards whose view changed (paint compares each view's JSON).
    const live = createWidgetFacts({ runStore, fetch, now, onChange: () => { if (!destroyed && data) paint(); } });
    const facts = (kind, id) => live.facts(kind, id);
    const visible = () => (data ? data.widgets.filter((w) => w && !hiding.has(w.id)) : []);
    const say = (o) => notify({ ...o, subject: chatSubject(thread) });
    /** The chat the column should show now, or null (no flag, not a thread, nothing on screen). */
    const wanted = () => (flagOn() && ctx.view() === 'thread' && ctx.threadId()) || null;

    const closedHere = () => !!thread && readClosed(storage).includes(thread);

    function setMode() {
      const mode = widgetsMode({
        count: visible().length,
        thread: thread && ctx.view() === 'thread' ? thread : null,
        pageW: page.clientWidth,
        chatsW: ctx.chatsPushWidth(),
        panelW: ctx.panelWidth(),
        winW: ctx.win.innerWidth || 0,
        dock: ctx.host() === 'dock',
        closed: closedHere(),
      });
      const shown = mode === 'chip' && !chip ? 'none' : mode;   // a page with no chip slot shows no chip
      if (page.dataset.widgets !== shown) page.dataset.widgets = shown;
      // The sheet is the chip's: room again (the column) or nothing to show closes it by itself.
      if (sheet && shown !== 'chip') {
        const inside = column.contains(doc.activeElement);
        closeSheet({ focus: false });
        if (inside && shown === 'none') { try { page.querySelector('textarea.ask-input')?.focus(); } catch { /* detached */ } }
      }
      paintChip(shown);
      paintToggle(shown);
    }

    // ---- the chip (C11): the first widget's mark, its title and "+N" for the others; its button part waits for 01-4
    function buildChip() {
      const open = make(doc, 'button', 'chat-widgets-chip-open');
      open.type = 'button';
      open.setAttribute('aria-haspopup', 'dialog');
      open.setAttribute('aria-controls', 'chat-widgets');
      open.setAttribute('aria-expanded', 'false');
      const mark = make(doc, 'span', 'chat-widgets-chip-mark');
      const title = make(doc, 'span', 'chat-widgets-chip-title');
      const more = make(doc, 'span', 'chat-widgets-chip-more');
      more.hidden = true;
      open.append(mark, title, more);
      open.addEventListener('click', () => openSheet(open));
      chip.replaceChildren(open);
      return { open, mark, title, more };
    }

    function paintChipMark(box, mark) {
      const m = mark && Object.hasOwn(CHIP_DOTS, mark) ? CHIP_DOTS[mark] : null;
      if (!m) { if (box.firstChild) box.replaceChildren(); return; }
      let dot = box.firstElementChild;
      if (!dot) { dot = doc.createElement('span'); box.append(dot); }
      paintStatusDot(dot, m);
    }

    function paintChip(shown) {
      if (!chip) return;
      const on = shown === 'chip';
      if (chip.hidden !== !on) chip.hidden = !on;
      if (!on) return;
      const parts = chipParts || (chipParts = buildChip());
      const n = visible().length - 1;
      const title = String((firstView && firstView.title) ?? '');
      setText(parts.title, title);
      setText(parts.more, n > 0 ? `+${n}` : '');
      if (parts.more.hidden !== !(n > 0)) parts.more.hidden = !(n > 0);
      setAttr(parts.open, 'aria-label', n > 0 ? `Show widgets: ${title} and ${n} more` : `Show widgets: ${title}`);
      setAttr(parts.open, 'aria-expanded', String(!!sheet));
      paintChipMark(parts.mark, firstView ? widgetMark(firstView) : null);
    }

    // ---- the head's button (C11): hidden with no widget and in the side column; pressed while the cards show
    let toggle = null;
    if (head) {
      toggle = make(doc, 'button', 'btn btn-quiet btn-icon chat-head-btn chat-widgets-toggle');
      toggle.type = 'button';
      toggle.setAttribute('aria-label', 'Widgets');
      toggle.title = 'Widgets';
      toggle.setAttribute('aria-controls', 'chat-widgets');
      toggle.setAttribute('aria-pressed', 'false');
      toggle.hidden = true;
      toggle.append(icon(doc, 'panel-right', 16));
      toggle.addEventListener('click', () => pressToggle());
      head.append(toggle);
    }

    function paintToggle(shown) {
      if (!toggle) return;
      const hide = shown === 'none' || ctx.host() === 'dock';
      if (toggle.hidden !== hide) toggle.hidden = hide;
      setAttr(toggle, 'aria-pressed', String(shown === 'column' || !!sheet));
    }

    /** Column → closed (the chip); chip because closed → open (the column, else the sheet); chip for want of room → the sheet. */
    function pressToggle() {
      if (destroyed || !thread) return;
      if (sheet) { closeSheet(); return; }
      const shown = page.dataset.widgets;
      if (shown === 'column') { setClosed(storage, thread, true); setMode(); return; }
      if (shown !== 'chip') return;
      if (closedHere()) {
        setClosed(storage, thread, false);
        setMode();
        if (page.dataset.widgets !== 'chip') return;
      }
      openSheet(toggle);
    }

    // ---- the sheet (C11, D14): the same aside over the page, a scrim behind it
    function openSheet(opener) {
      if (destroyed || sheet || page.dataset.widgets !== 'chip') return;
      sheet = { opener: opener || null };
      page.dataset.widgetsSheet = 'open';
      column.setAttribute('role', 'dialog');
      if (scrim && scrim.hidden) scrim.hidden = false;
      try { if (typeof ctx.closeChats === 'function') ctx.closeChats(); } catch { /* the panel's own trouble */ }
      paintChip(page.dataset.widgets);
      paintToggle(page.dataset.widgets);
      const first = column.querySelector(':scope > section.chat-widget .chat-widget-fold');
      try { first?.focus(); } catch { /* detached */ }
    }

    function closeSheet({ focus = true } = {}) {
      if (!sheet) return;
      const { opener } = sheet;
      sheet = null;
      delete page.dataset.widgetsSheet;
      column.removeAttribute('role');
      if (scrim && !scrim.hidden) scrim.hidden = true;
      paintChip(page.dataset.widgets);
      paintToggle(page.dataset.widgets);
      if (focus && opener && opener.isConnected) { try { opener.focus(); } catch { /* detached */ } }
    }

    // Escape on the sheet. The panel's onDocKeydown (document capture) closes it first and prevents the default, so this
    // stands down then: one Escape closes one thing.
    const onColumnKey = (e) => {
      if (e.key !== 'Escape' || !sheet || e.defaultPrevented) return;
      e.preventDefault();
      closeSheet();
    };
    column.addEventListener('keydown', onColumnKey);
    const onScrim = () => closeSheet();
    if (scrim) scrim.addEventListener('click', onScrim);

    function clear() {
      gen += 1;
      thread = null;
      data = null;
      firstView = null;
      hiding.clear();
      for (const c of cards.values()) c.el.remove();
      cards.clear();
      live.want([]);
    }

    const handlers = {
      open: (target) => openTarget(target),
      fold: (view) => fold(view),
      hide: (view) => hide(view),
      press: () => {},           // 02-4
    };

    function paint() {
      const list = visible();
      const keep = new Set(list.map((w) => w.id));
      for (const [id, c] of cards) if (!keep.has(id)) { c.el.remove(); cards.delete(id); }
      let seenHere = seen.get(thread);
      if (!seenHere) { seenHere = new Set(); seen.set(thread, seenHere); }
      live.want(list.flatMap((w) => bindTargets(w)));
      let prev = null;
      firstView = null;
      for (const w of list) {
        const view = widgetView(w, facts, { holds: data.holds, folded: data.folded.has(w.id) });
        if (!firstView) firstView = view;
        const key = JSON.stringify(view);
        let c = cards.get(w.id);
        if (!c) {
          const el = paintWidget(doc, null, view, handlers);
          if (!seenHere.has(w.id)) {
            el.setAttribute('data-enter', '');
            // Dropped once the rise ran: an ancestor hidden and shown again would replay it.
            el.addEventListener('animationend', () => el.removeAttribute('data-enter'), { once: true });
          }
          seenHere.add(w.id);
          c = { el, key };
          cards.set(w.id, c);
        } else if (c.key !== key) {
          paintWidget(doc, c.el, view, handlers);
          c.key = key;
        }
        const at = prev ? prev.nextSibling : column.firstChild;
        if (at !== c.el) column.insertBefore(c.el, at);
        prev = c.el;
      }
      setMode();
    }

    async function load(id) {
      const my = ++gen;
      thread = id;
      let res;
      let body = null;
      try {
        res = await fetch(widgetsUrl(id));
        if (res.ok) body = await res.json();
      } catch {
        return;                  // offline, or no body: keep what is shown
      }
      if (destroyed || my !== gen) return;   // a switch or a newer load bumped gen: an older answer paints nothing
      if (res.status === 404) data = { rev: 0, widgets: [], folded: new Set(), holds: {} };   // the flag is off on the server
      else if (!res.ok) return;  // another failure keeps what is shown
      else {
        data = {
          rev: Number(body && body.rev) || 0,
          widgets: Array.isArray(body && body.widgets) ? body.widgets.filter((w) => w && typeof w.id === 'string') : [],
          folded: new Set(Array.isArray(body && body.folded) ? body.folded : []),
          holds: body && body.holds && typeof body.holds === 'object' ? body.holds : {},
        };
      }
      hiding.clear();
      paint();
    }

    /** The chat on screen changed, or the flag, or the view: clear at once and load; else only lay out. */
    function relayout() {
      if (destroyed) return;
      const want = wanted();
      if (want !== thread) {
        clear();
        if (want) load(want);
      }
      setMode();
    }

    function reload() {
      if (destroyed) return;
      const want = wanted();
      if (!want) { relayout(); return; }
      if (want !== thread) clear();
      live.again();              // a failed fact read is asked again now: the server may be back
      load(want);
    }

    function onSignal(frame) {
      if (destroyed || !frame || !thread || frame.threadId !== thread || !wanted()) return;
      if (!data || Number(frame.rev) > data.rev) load(thread);
    }

    function openTarget(target) {
      if (!target) return;
      if (target.file) openFile(target.file.run, target.file.path);
      else if (target.run) openRun(live.refOf(target.run) ?? { pipelineId: target.run });   // the fullest reference known
      else if (target.group) openGroup(target.group);
      else if (target.attachment) {
        const att = ctx.attachment(target.attachment);
        if (att) openAttachment(thread, att);
        else say({ tone: 'info', title: 'This file is no longer in the chat.' });
      }
    }

    async function post(id, body) {
      try {
        const res = await fetch(widgetUrl(thread, id), { method: 'POST', headers: POST_HEADERS, body: JSON.stringify(body) });
        return res.ok ? { ok: true } : { ok: false, status: res.status, detail: await reasonOf(res) };
      } catch (e) {
        return { ok: false, status: 0, detail: (e && e.message) || 'No answer' };
      }
    }

    async function fold(view) {
      if (!data || !thread) return;
      const id = view.id;
      const at = thread;
      const next = !data.folded.has(id);
      const flip = (on) => { if (on) data.folded.add(id); else data.folded.delete(id); paint(); };
      flip(next);
      const out = await post(id, { folded: next });
      if (out.ok || destroyed || thread !== at || !data) return;
      flip(!next);
      say({ tone: 'err', title: 'Could not fold the widget.', detail: out.detail });
    }

    function focusAfterHide(id) {
      const el = cards.get(id)?.el;
      let next = el ? el.nextElementSibling : null;
      while (next && !next.matches('section.chat-widget')) next = next.nextElementSibling;
      return () => {
        const target = (next && next.isConnected && next.querySelector('.chat-widget-fold'))
          || page.querySelector('textarea.ask-input');
        try { target?.focus(); } catch { /* detached */ }
      };
    }

    async function hide(view) {
      if (!data || !thread) return;
      const id = view.id;
      const title = String(view.title ?? '');
      const at = thread;
      const focusNext = focusAfterHide(id);
      hiding.add(id);
      paint();
      focusNext();
      const out = await post(id, { hidden: true });
      if (destroyed || thread !== at) return;
      if (!out.ok) {
        hiding.delete(id);
        paint();
        say({ tone: 'err', title: 'Could not hide the widget.', detail: out.detail });
        return;
      }
      say({ tone: 'info', title: 'Hidden', detail: title, key: 'chat-widget-hidden', action: { label: 'Undo', run: () => undo(at, id) } });
    }

    async function undo(at, id) {
      if (destroyed) return;
      let res;
      try {
        res = await fetch(widgetUrl(at, id), { method: 'POST', headers: POST_HEADERS, body: JSON.stringify({ hidden: false }) });
      } catch (e) {
        notify({ tone: 'err', title: 'Could not show the widget again.', detail: (e && e.message) || 'No answer', subject: chatSubject(at) });
        return;
      }
      if (destroyed) return;
      if (res.status === 409) {
        notify({ tone: 'warn', title: "It can't come back now.", detail: 'The chat changed what is shown since. Ask the chat to show it again.',
          subject: chatSubject(at) });
        return;
      }
      if (!res.ok) {
        notify({ tone: 'err', title: 'Could not show the widget again.', detail: await reasonOf(res), subject: chatSubject(at) });
        return;
      }
      if (thread === at && wanted() === at) load(at);
    }

    // The width rule reads the page and the Chats list, never the conversation: its width follows the decision (C10).
    let ro = null;
    if (typeof ctx.win.ResizeObserver === 'function') {
      ro = new ctx.win.ResizeObserver(() => relayout());
      ro.observe(page);
      const chats = page.querySelector(':scope > .chat-history');
      if (chats) ro.observe(chats);
    }
    const unwatch = ctx.watch((kind) => {
      if (kind !== 'thread' || destroyed) return;
      const want = wanted();
      if (want && want !== thread) relayout();   // else relayout already loads it, or it loads now
    });
    const unflag = onFlag((on) => {
      if (destroyed) return;
      if (!on) { clear(); setMode(); return; }
      relayout();
    });

    return Object.freeze({
      onSignal,
      relayout,
      reload,
      sheetOpen: () => !!sheet,
      closeSheet: () => closeSheet(),
      destroy() {
        if (destroyed) return;
        closeSheet({ focus: false });
        destroyed = true;
        gen += 1;
        column.removeEventListener('keydown', onColumnKey);
        if (scrim) scrim.removeEventListener('click', onScrim);
        if (toggle) { toggle.remove(); toggle = null; }
        if (chip) { chip.replaceChildren(); chip.hidden = true; chipParts = null; }
        if (ro) { ro.disconnect(); ro = null; }
        try { unwatch(); } catch { /* the panel's own trouble */ }
        try { unflag(); } catch { /* the flags module's own trouble */ }
        keeper.destroy();
        live.destroy();
      },
    });
  }

  return Object.freeze({ mount });
}
