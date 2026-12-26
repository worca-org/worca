import { widgetView, bindTargets, widgetMark, aboutOf, rowsHero } from '../../../src/shared/chat-widgets/view.mjs';
import { RUN_STATES } from '../../../src/shared/run-model.mjs';
import { isObj } from '../../../src/shared/is.mjs';
import { createWidgetFacts } from './widget-facts.mjs';
import { failedTitle, UNREACHABLE_DETAIL } from '../action-errors.mjs';
import { createRunReads } from './run-source.mjs';
import { createRunCardFacts } from './run-card-facts.mjs';
import { paintRunCard } from './run-card-view.mjs';
import { paintLiveStrip, clearLiveStrip, isLive, headLiveOf, paintHeadLive, clearHeadLive } from './live-strip.mjs';
import { agentsLineOf, createAgentsLine } from './agents-line.mjs';
import { paintWidget, paintButtonFace } from './widget-card.mjs';
import { widgetsMode, readClosed, setClosed } from './widgets-layout.mjs';
import { keepFocus } from './keep-focus.mjs';
import { chatSubject } from '../feedback.mjs';
import { CREATE_PR_FAILED } from '../../../src/shared/ship-words.mjs';
import { paintStatusDot, DONE_CHECK } from '../status-dot.mjs';
import { icon } from '../icons.mjs';
import { h as make, setText, setAttr } from '../dom.mjs';

const POST_HEADERS = Object.freeze({ 'Content-Type': 'application/json' });
const widgetsUrl = (threadId) => `/api/ask/threads/${encodeURIComponent(threadId)}/widgets`;
const widgetUrl = (threadId, id) => `${widgetsUrl(threadId)}/${encodeURIComponent(id)}`;
const pressUrl = (threadId, widgetId, buttonId) =>
  `${widgetUrl(threadId, widgetId)}/buttons/${encodeURIComponent(buttonId)}/press`;
const followsUrl = (threadId) => `/api/ask/threads/${encodeURIComponent(threadId)}/follows`;
const groupUrl = (threadId, key) => `${widgetsUrl(threadId)}/groups/${encodeURIComponent(key).replace(/%3A/gi, ':')}`;
const FOLLOWS_AFTER_MS = 400;
const ANCHOR_LIT_MS = 1600;
const LINE_INSET = 2 * 9 + 2 * (1 + 18);
const goodFollow = (f) => isObj(f) && typeof f.key === 'string' && !!f.key && f.kind === 'run';
const STATE_WORDS = Object.freeze({ ready: 'ready', waiting: 'waiting for your answer', starting: 'starting', scheduled: 'scheduled' });

const CHIP_DOTS = Object.freeze({
  done: DONE_CHECK,
  work: Object.freeze({ ...RUN_STATES.working, state: 'working' }),
  ask: Object.freeze({ ...RUN_STATES['needs-you'], state: 'needs-you' }),
  wait: Object.freeze({ ...RUN_STATES.waiting, state: 'waiting' }),
  failed: Object.freeze({ ...RUN_STATES.failed, state: 'failed' }),
});

async function reasonOf(res) {
  try {
    const body = await res.json();
    if (body && typeof body.error === 'string' && body.error) return body.error;
  } catch {}
  return `HTTP ${res.status}`;
}

export function createChatWidgets({ fetch, storage = null, now = () => Date.now(), runStore = null, controls = null,
  openFile, openRun, openGroup, openAttachment, notify, pressTimeoutMs = 15000 }) {
  const mounts = new Set();

  function mount(slots, ctx) {
    const { page, column } = slots;
    const chip = slots.chip || null;
    const scrim = slots.scrim || null;
    const head = slots.head || null;
    const strip = slots.strip || null;
    const liveLabel = slots.live || null;
    const agentsHost = slots.agents || null;
    const doc = ctx.doc;
    let destroyed = false;
    let gen = 0;
    let thread = null;
    let data = null;
    const hiding = new Set();
    const cards = new Map();
    const seen = new Map();
    let firstView = null;
    let sheet = null;
    let chipParts = null;
    const pressing = new Set();
    const btnStates = new Map();
    let follows = null;
    let fgen = 0;
    let groupFold = {};
    const groups = new Map();
    const seenGroups = new Map();
    let firstGroup = null;
    let firstLoose = null;
    let looseCount = 0;
    const groupCards = new Map();
    const planCards = new Map();
    const plansFolded = new Set();
    let stripKeys = new Set();
    let lineW = 0;
    let refollow = null;
    let lit = null;
    const keeper = keepFocus(column, doc);

    const reads = ctx.runReads || createRunReads({ fetch, now });
    const live = createWidgetFacts({ runStore, fetch, reads, now, onChange: () => { if (!destroyed && data) paint(); } });
    const facts = (kind, id) => live.facts(kind, id);
    const runFacts = createRunCardFacts({ runStore, fetch, reads, now, doc,
      onChange: () => { if (!destroyed && thread) paint(); },
      canCreatePr: () => { try { return !!controls && typeof controls.prHost === 'function' && controls.prHost() !== false; } catch { return false; } },
      shown: (f) => groupShown(f.key) || stripShown(f.key) || agentsShown() });
    const agentsLine = agentsHost ? createAgentsLine(doc, { onJump: (key) => jumpToAnchor(key) }) : null;
    if (agentsLine) agentsHost.replaceChildren(agentsLine.el);
    const visible = () => (data ? data.widgets.filter((w) => w && !hiding.has(w.id)) : []);
    const shownFollows = () => follows || [];
    const say = (o) => notify({ ...o, subject: chatSubject(thread) });
    const wanted = () => (ctx.view() === 'thread' && ctx.threadId()) || null;

    const closedHere = () => !!thread && readClosed(storage).includes(thread);

    function setMode() {
      const mode = widgetsMode({
        count: shownFollows().length + visible().length,
        thread: thread && ctx.view() === 'thread' ? thread : null,
        pageW: page.clientWidth,
        chatsW: ctx.chatsPushWidth(),
        winW: ctx.win.innerWidth || 0,
        dock: ctx.host() === 'dock',
        closed: closedHere(),
      });
      const shown = mode === 'chip' && !chip ? 'none' : mode;
      if (page.dataset.widgets !== shown) page.dataset.widgets = shown;
      if (sheet && shown !== 'chip') {
        const inside = column.contains(doc.activeElement);
        closeSheet({ focus: false });
        if (inside && shown === 'none') { try { page.querySelector('textarea.ask-input')?.focus(); } catch {} }
      }
      paintStrip(shown);
      paintChip(shown);
      paintToggle(shown);
      paintLabel();
    }

    const liveFollows = () => shownFollows().filter((f) => isLive(f, groupCards.get(f.key) ?? null));
    const stripOn = (shown) => !!strip && shown === 'chip' && liveFollows().length > 0;

    function paintStrip(shown) {
      if (!strip) return;
      const on = stripOn(shown);
      if (strip.hidden !== !on) strip.hidden = !on;
      if (!on) { stripKeys = new Set(); return; }
      const rows = liveFollows().map((f) => ({ key: f.key, title: String(f.title ?? ''), card: groupCards.get(f.key) ?? null }));
      paintLiveStrip(doc, strip, rows, { now: now(), onPress: (key, btn) => openSheet(btn, key) });
      stripKeys = new Set(rows.slice(0, strip.querySelectorAll(':scope > .chat-live-row').length).map((r) => r.key));
    }

    function stripShown(key) {
      return !!strip && !strip.hidden && stripKeys.has(key) && !strip.closest('.hidden, [hidden]');
    }

    function paintLabel() {
      if (!liveLabel) return;
      const head = thread ? headLiveOf(shownFollows().map((f) => ({ follow: f, card: groupCards.get(f.key) ?? null }))) : null;
      paintHeadLive(doc, liveLabel, head);
    }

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

    function paintChipMark(box, m) {
      if (!m) { if (box.firstChild) box.replaceChildren(); return; }
      let dot = box.firstElementChild;
      if (!dot) { dot = doc.createElement('span'); box.append(dot); }
      paintStatusDot(dot, m);
    }

    function paintChip(shown) {
      if (!chip) return;
      const on = shown === 'chip' && !(stripOn(shown) && looseCount === 0);
      if (chip.hidden !== !on) chip.hidden = !on;
      if (!on) return;
      const parts = chipParts || (chipParts = buildChip());
      const besideStrip = stripOn(shown);
      const group = besideStrip ? null : firstGroup;
      const view = besideStrip ? firstLoose : firstView;
      const n = besideStrip ? looseCount - 1 : shownFollows().length + visible().length - 1;
      const title = String((group ? group.title : view && view.title) ?? '');
      setText(parts.title, title);
      setText(parts.more, n > 0 ? `+${n}` : '');
      if (parts.more.hidden !== !(n > 0)) parts.more.hidden = !(n > 0);
      setAttr(parts.open, 'aria-label', n > 0 ? `Show widgets: ${title} and ${n} more` : `Show widgets: ${title}`);
      setAttr(parts.open, 'aria-expanded', String(!!sheet));
      const mark = group ? null : view ? widgetMark(view) : null;
      paintChipMark(parts.mark, group ? (Object.hasOwn(RUN_STATES, group.state) ? { ...RUN_STATES[group.state], state: group.state } : null)
        : mark && Object.hasOwn(CHIP_DOTS, mark) ? CHIP_DOTS[mark] : null);
      paintChipButton(parts, group, view);
    }

    function paintChipButton(parts, group, view) {
      const button = !group && view && Array.isArray(view.buttons) ? view.buttons[0] : null;
      if (!button) {
        if (parts.btn) { parts.btn.remove(); parts.btn = null; }
        return;
      }
      if (!parts.btn) {
        parts.btn = make(doc, 'button', 'btn btn-pill btn-soft');
        parts.btn.type = 'button';
        parts.btn.addEventListener('click', () => {
          const v = parts.view;
          const b = v && Array.isArray(v.buttons) ? v.buttons[0] : null;
          if (b) press(v, b);
        });
      }
      parts.view = view;
      if (parts.btn.parentNode !== chip || chip.lastElementChild !== parts.btn) chip.append(parts.btn);
      const cls = (button.state || 'ready') === 'ready' ? 'btn btn-primary btn-pill btn-accent' : 'btn btn-pill btn-soft';
      if (parts.btn.className !== cls) parts.btn.className = cls;
      paintButtonFace(doc, parts.btn, button);
    }

    let toggle = null;
    if (head) {
      toggle = make(doc, 'button', 'btn btn-quiet btn-icon chat-head-btn chat-widgets-toggle');
      toggle.type = 'button';
      toggle.setAttribute('aria-label', 'Widgets');
      toggle.title = 'Widgets';
      toggle.setAttribute('aria-controls', 'chat-widgets');
      toggle.setAttribute('aria-pressed', 'false');
      toggle.hidden = true;
      toggle.append(icon(doc, 'widgets', 16));
      toggle.addEventListener('click', () => pressToggle());
      head.append(toggle);
    }

    function paintToggle(shown) {
      if (!toggle) return;
      const hide = shown === 'none' || ctx.host() === 'dock';
      if (toggle.hidden !== hide) toggle.hidden = hide;
      setAttr(toggle, 'aria-pressed', String(shown === 'column' || !!sheet));
    }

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

    function openSheet(opener, key = null) {
      if (destroyed || sheet || page.dataset.widgets !== 'chip') return;
      sheet = { opener: opener || null };
      page.dataset.widgetsSheet = 'open';
      column.setAttribute('role', 'dialog');
      if (scrim && scrim.hidden) scrim.hidden = false;
      try { if (typeof ctx.closeChats === 'function') ctx.closeChats(); } catch {}
      paintChip(page.dataset.widgets);
      paintToggle(page.dataset.widgets);
      const at = key ? groups.get(key) : null;
      const first = (at && at.el.isConnected && at.card ? at.card.querySelector('.chat-run-fold') : null)
        || column.querySelector(':scope > .chat-run-group .chat-run-fold')
        || column.querySelector(':scope > section.chat-widget .chat-widget-fold');
      try { first?.focus(); } catch {}
      if (at && at.el.isConnected && typeof at.el.scrollIntoView === 'function') {
        try { at.el.scrollIntoView({ block: 'start' }); } catch {}
      }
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
      if (focus && opener && opener.isConnected) { try { opener.focus(); } catch {} }
    }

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
      fgen += 1;
      thread = null;
      data = null;
      firstView = null;
      firstGroup = null;
      firstLoose = null;
      looseCount = 0;
      groupCards.clear();
      follows = null;
      groupFold = {};
      if (refollow) { clearTimeout(refollow); refollow = null; }
      hiding.clear();
      for (const c of cards.values()) c.el.remove();
      cards.clear();
      for (const g of groups.values()) g.el.remove();
      groups.clear();
      for (const c of planCards.values()) c.el.remove();
      planCards.clear();
      if (agentsLine) agentsLine.paint(null);
      unlight();
      live.want([]);
      runFacts.want([]);
    }

    const handlers = {
      open: (target) => openTarget(target),
      fold: (view) => fold(view),
      hide: (view) => hide(view),
      press: (view, button) => press(view, button),
    };

    const guardKey = (at, widgetId, buttonId) => `${at}\n${widgetId}/${buttonId}`;

    function withBusy(view) {
      if (!Array.isArray(view.buttons) || !view.buttons.length) return view;
      return { ...view, buttons: view.buttons.map((b) => (pressing.has(guardKey(thread, view.id, b.id)) ? { ...b, busy: true } : b)) };
    }

    function sayStates(view) {
      let known = btnStates.get(thread);
      if (!known) { known = new Map(); btnStates.set(thread, known); }
      for (const b of Array.isArray(view.buttons) ? view.buttons : []) {
        const k = `${view.id}/${b.id}`;
        const was = known.get(k);
        const now = b.state || 'ready';
        known.set(k, now);
        if (was !== undefined && was !== now) ctx.announce(`${String(b.label ?? '')}: ${STATE_WORDS[now] || now}`);
      }
    }

    const foldedOf = (f) => (groupFold[f.key] === 'folded' ? true : groupFold[f.key] === 'open' ? false : !!f.ended);
    const foldHides = (f) => groupFold[f.key] === 'folded';
    const keepsShown = (view) => Array.isArray(view && view.buttons) && view.buttons.some((b) => isObj(b) && (b.state || 'ready') === 'ready');

    function dockIndex(fl) {
      const by = new Map();
      for (const f of fl) for (const id of runFacts.runsOf(f)) if (!by.has(`run:${id}`)) by.set(`run:${id}`, f.key);
      return by;
    }

    function buildGroup() {
      const el = make(doc, 'div', 'chat-run-group');
      el.setAttribute('role', 'group');
      const g = { el, card: null, follow: null };
      g.handlers = cardHandlers(g);
      return g;
    }

    function cardHandlers(g) {
      const ref = () => runFacts.refOf(g.follow);
      const openIt = () => openRun(ref());
      return {
        answer: () => {
          const r = ref();
          let revealed = false;
          try { revealed = typeof ctx.revealQuestion === 'function' && ctx.revealQuestion(r) === true; } catch {}
          if (!revealed) openRun(r);
        },
        resume: () => { if (controls && typeof controls.resume === 'function') controls.resume(ref()); else openRun(ref()); },
        open: openIt,
        createPr: async () => {
          if (!controls || typeof controls.openShipIt !== 'function') { openIt(); return; }
          let out = null;
          try { out = await controls.openShipIt(ref()); } catch (e) { out = { opened: false, error: e && e.message ? e.message : String(e) }; }
          if (!destroyed && isObj(out) && out.opened === false && out.error) say({ tone: 'err', title: CREATE_PR_FAILED, detail: String(out.error) });
        },
        openFile: (path, list) => {
          const pid = ref().pipelineId;
          if (!pid) return;
          if (Array.isArray(list) && list.length) openFile(pid, path, list);
          else openFile(pid, path);
        },
        viewPr: (href) => { if (href) { try { ctx.win.open(href, '_blank', 'noopener'); } catch {} } },
        fold: () => { if (g.follow) foldGroup(g.follow); },
      };
    }

    function opensRunFile(f, views) {
      const ids = runFacts.runsOf(f);
      return views.some((view) => isObj(view) && Array.isArray(view.rows) && view.rows.some((row) => isObj(row)
        && isObj(row.opens) && isObj(row.opens.file) && ids.has(row.opens.file.run)));
    }

    function paintGroup(g, f, folded, hides, fileTaken = false) {
      const title = String(f.title ?? '');
      setAttr(g.el, 'aria-label', title);
      setAttr(g.el, 'data-key', f.key);
      setAttr(g.el, 'data-folded', String(folded));
      const card = runFacts.cardOf(f, { fileTaken });
      g.card = paintRunCard(doc, g.card, card || {}, g.handlers, { now: now(), width: lineW, title, folded, hides });
      if (g.el.firstChild !== g.card) g.el.insertBefore(g.card, g.el.firstChild);
      return card;
    }

    function plansView(f) {
      if (f.plans !== true) return null;
      const p = runFacts.plansOf(f);
      if (!p || !Array.isArray(p.rows) || !p.rows.length) return null;
      return { id: `plans:${f.key}`, title: 'Plans', sub: p.sub, folded: plansFolded.has(f.key), hero: rowsHero(p.rows), rows: p.rows, hideable: false };
    }

    function placePlans(f, view, hide, seenHere) {
      const key = JSON.stringify(view);
      let c = planCards.get(f.key);
      const handlers = { open: (target) => openTarget(target),
        fold: () => { if (plansFolded.has(f.key)) plansFolded.delete(f.key); else plansFolded.add(f.key); paint(); } };
      if (!c) {
        c = { el: paintWidget(doc, null, view, handlers), key };
        planCards.set(f.key, c);
      } else if (c.key !== key) {
        paintWidget(doc, c.el, view, handlers);
        c.key = key;
      }
      if (c.el.hidden !== hide) c.el.hidden = hide;
      if (!hide && !seenHere.has(view.id)) {
        ctx.announce(`Shown beside the chat: ${view.title}`);
        const el = c.el;
        el.setAttribute('data-enter', '');
        el.addEventListener('animationend', () => el.removeAttribute('data-enter'), { once: true });
        seenHere.add(view.id);
      }
      return c;
    }

    function placeCard(w, view, hide, seenHere) {
      const key = JSON.stringify(view);
      let c = cards.get(w.id);
      if (!c) {
        c = { el: paintWidget(doc, null, view, handlers), key };
        cards.set(w.id, c);
      } else if (c.key !== key) {
        paintWidget(doc, c.el, view, handlers);
        c.key = key;
      }
      if (c.el.hidden !== hide) c.el.hidden = hide;
      if (!hide && !seenHere.has(w.id)) {
        ctx.announce(`Shown beside the chat: ${String(view.title ?? '')}`);
        const el = c.el;
        el.setAttribute('data-enter', '');
        el.addEventListener('animationend', () => el.removeAttribute('data-enter'), { once: true });
        seenHere.add(w.id);
      }
      return c;
    }

    function paint() {
      const list = visible();
      const fl = shownFollows();
      const keep = new Set(list.map((w) => w.id));
      for (const [id, c] of cards) if (!keep.has(id)) { c.el.remove(); cards.delete(id); }
      const fkeep = new Set(fl.map((f) => f.key));
      for (const [key, g] of groups) if (!fkeep.has(key)) { g.el.remove(); groups.delete(key); }
      for (const [key, c] of planCards) if (!fkeep.has(key)) { c.el.remove(); planCards.delete(key); }
      for (const key of groupCards.keys()) if (!fkeep.has(key)) groupCards.delete(key);
      let seenHere = seen.get(thread);
      if (!seenHere) { seenHere = new Set(); seen.set(thread, seenHere); }
      let seenG = seenGroups.get(thread);
      if (!seenG) { seenG = new Set(); seenGroups.set(thread, seenG); }
      live.want(list.flatMap((w) => bindTargets(w)));
      const views = new Map();
      firstView = null;
      for (const w of list) {
        const view = withBusy(widgetView(w, facts, { holds: data.holds, folded: data.folded.has(w.id) }));
        sayStates(view);
        views.set(w.id, view);
      }
      const dock = dockIndex(fl);
      const docked = new Map();
      const loose = [];
      for (const w of list) {
        const a = aboutOf(w);
        const key = a && a.run ? dock.get(`run:${a.run}`) : null;
        if (key) { if (!docked.has(key)) docked.set(key, []); docked.get(key).push(w); }
        else loose.push(w);
      }
      const cw = column.clientWidth;
      lineW = cw > LINE_INSET ? cw - LINE_INSET : 0;
      firstGroup = null;
      const order = [];
      for (const f of fl) {
        let g = groups.get(f.key);
        if (!g) { g = buildGroup(); groups.set(f.key, g); }
        g.follow = f;
        const folded = foldedOf(f);
        const mine = docked.get(f.key) || [];
        const plans = plansView(f);
        const personFold = foldHides(f);
        const hideable = (plans ? 1 : 0) + mine.filter((w) => !keepsShown(views.get(w.id))).length;
        const fileTaken = opensRunFile(f, [...mine.map((w) => views.get(w.id)), plans]);
        const card = paintGroup(g, f, folded, folded && !personFold ? 0 : hideable, fileTaken);
        groupCards.set(f.key, card || null);
        if (!firstGroup) firstGroup = { title: String(f.title ?? ''), state: card ? card.state : null };
        if (!seenG.has(f.key)) { seenG.add(f.key); ctx.announce(`Shown beside the chat: ${String(f.title ?? '')}`); }
        let prev = g.card;
        if (plans) {
          if (!firstView) firstView = plans;
          const c = placePlans(f, plans, personFold, seenHere);
          if (prev.nextSibling !== c.el) g.el.insertBefore(c.el, prev.nextSibling);
          prev = c.el;
        } else if (planCards.has(f.key)) {
          planCards.get(f.key).el.remove();
          planCards.delete(f.key);
        }
        for (const w of mine) {
          const view = views.get(w.id);
          if (!firstView) firstView = view;
          const c = placeCard(w, view, personFold && !keepsShown(view), seenHere);
          if (prev.nextSibling !== c.el) g.el.insertBefore(c.el, prev.nextSibling);
          prev = c.el;
        }
        order.push(g.el);
      }
      firstLoose = loose.length ? views.get(loose[0].id) : null;
      looseCount = loose.length;
      for (const w of loose) {
        const view = views.get(w.id);
        if (!firstView) firstView = view;
        order.push(placeCard(w, view, false, seenHere).el);
      }
      let prev = null;
      for (const el of order) {
        const at = prev ? prev.nextSibling : column.firstChild;
        if (at !== el) column.insertBefore(el, at);
        prev = el;
      }
      paintAgents(fl);
      setMode();
    }

    function paintAgents(fl) {
      if (!agentsLine) return;
      const runs = thread && ctx.view() === 'thread'
        ? fl.filter((f) => !f.ended).map((f) => ({ key: f.key, title: String(f.title ?? ''), agents: runFacts.agentsOf(f) })) : [];
      agentsLine.paint(agentsLineOf(runs));
    }

    function agentsShown() {
      return !!agentsLine && agentsLine.shown() && agentsHost.isConnected && !agentsHost.closest('.hidden, [hidden]');
    }

    function anchorOf(f) {
      if (f.cardId) {
        const card = [...page.querySelectorAll('[data-card-id]')].find((n) => n.dataset.cardId === f.cardId) || null;
        const own = card ? card.querySelector('.rpc-anchor') : null;
        if (own) return own;
      }
      const ids = runFacts.runsOf(f);
      for (const a of page.querySelectorAll('.rpc-anchor')) {
        const d = a.dataset;
        if ((d.run && ids.has(d.run)) || (d.liveRun && ids.has(d.liveRun)) || (f.sequence && d.sequence === f.sequence)) return a;
      }
      return null;
    }

    function unlight() {
      if (!lit) return;
      clearTimeout(lit.timer);
      lit.el.removeAttribute('data-lit');
      lit = null;
    }

    function jumpToAnchor(key) {
      const f = shownFollows().find((x) => x.key === key);
      if (destroyed || !f) return;
      const a = anchorOf(f);
      if (!a || a.closest('[hidden]')) return;
      let moved = false;
      try { moved = typeof ctx.revealNode === 'function' && ctx.revealNode(a) === true; } catch {}
      if (!moved && typeof a.scrollIntoView === 'function') a.scrollIntoView({ block: 'center' });
      unlight();
      const el = a.closest('.rpc-card') || a;
      el.setAttribute('data-lit', 'true');
      lit = { el, timer: setTimeout(() => { if (lit && lit.el === el) unlight(); }, ANCHOR_LIT_MS) };
    }

    function groupShown(key) {
      const g = groups.get(key);
      if (!g || !g.el.isConnected || g.el.closest('.hidden, [hidden]')) return false;
      const m = page.dataset.widgets;
      return m === 'column' || (m === 'chip' && !!sheet);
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
        return;
      }
      if (destroyed || my !== gen) return;
      if (res.status === 404) {
        data = { rev: 0, widgets: [], folded: new Set(), holds: {}, writers: {} };
        groupFold = {};
      } else if (!res.ok) return;
      else {
        data = {
          rev: Number(body && body.rev) || 0,
          widgets: Array.isArray(body && body.widgets) ? body.widgets.filter((w) => w && typeof w.id === 'string') : [],
          folded: new Set(Array.isArray(body && body.folded) ? body.folded : []),
          holds: body && body.holds && typeof body.holds === 'object' ? body.holds : {},
          writers: isObj(body && body.writers) ? body.writers : {},
        };
        groupFold = isObj(body && body.groupFold) ? { ...body.groupFold } : {};
      }
      hiding.clear();
      paint();
    }

    async function loadFollows(id) {
      const my = ++fgen;
      let res;
      let body = null;
      try {
        res = await fetch(followsUrl(id));
        if (res.ok) body = await res.json();
      } catch {
        return;
      }
      if (destroyed || my !== fgen || thread !== id) return;
      if (res.status === 404) follows = [];
      else if (!res.ok) return;
      else follows = Array.isArray(body && body.follows) ? body.follows.filter(goodFollow) : [];
      runFacts.want(follows);
      paint();
    }

    function refollowSoon() {
      if (destroyed || !thread) return;
      if (refollow) clearTimeout(refollow);
      const at = thread;
      refollow = setTimeout(() => {
        refollow = null;
        if (!destroyed && thread === at && wanted() === at) loadFollows(at);
      }, FOLLOWS_AFTER_MS);
    }

    const startedNew = (blocks) => Array.isArray(blocks) && blocks.some((b) => isObj(b) && b.kind === 'card' && b.state === 'started'
      && !shownFollows().some((f) => f.cardId === b.id));

    function onFrame(frame) {
      if (destroyed || !isObj(frame) || !thread || !wanted()) return;
      if (frame.type === 'run-groups-changed') {
        if (shownFollows().some((f) => f.sequence)) refollowSoon();
        return;
      }
      if (frame.type === 'pipelines-changed') {
        if (shownFollows().length) refollowSoon();
        if (frame.settledRunId) runFacts.again(String(frame.settledRunId));
        return;
      }
      if (frame.type === 'run-pr-changed' || frame.type === 'pr-watch-changed') {
        if (frame.pipelineId) runFacts.again(String(frame.pipelineId));
        return;
      }
      if (frame.threadId !== thread) return;
      if (frame.type === 'ask-run-status') refollowSoon();
      else if (frame.type === 'ask-card' && startedNew([frame.block])) refollowSoon();
      else if (frame.type === 'ask-message' && isObj(frame.message) && startedNew(frame.message.blocks)) refollowSoon();
    }

    function relayout() {
      if (destroyed) return;
      const want = wanted();
      if (want !== thread) {
        clear();
        if (want) { load(want); loadFollows(want); }
      }
      setMode();
      const cw = column.clientWidth;
      if (groups.size && (cw > LINE_INSET ? cw - LINE_INSET : 0) !== lineW) paint();
    }

    function reload() {
      if (destroyed) return;
      const want = wanted();
      if (!want) { relayout(); return; }
      if (want !== thread) clear();
      live.again();
      load(want);
      loadFollows(want);
    }

    function onSignal(frame) {
      if (destroyed || !frame || !thread || frame.threadId !== thread || !wanted()) return;
      if (!data || Number(frame.rev) > data.rev) load(thread);
    }

    function openTarget(target) {
      if (!target) return;
      if (target.file) openFile(target.file.run, target.file.path);
      else if (target.run) openRun(live.refOf(target.run) ?? { pipelineId: target.run });
      else if (target.group) openGroup(target.group);
      else if (target.attachment) {
        const att = ctx.attachment(target.attachment);
        if (att) openAttachment(thread, att);
        else say({ tone: 'info', title: 'This file is no longer in the chat.' });
      }
    }

    async function postPress(at, widgetId, buttonId) {
      let timer = null;
      const late = new Promise((resolve) => { timer = setTimeout(() => resolve({ failed: 'Worca did not answer in time. Check what was changed before you try again.' }), pressTimeoutMs); });
      const asked = (async () => {
        try {
          const res = await fetch(pressUrl(at, widgetId, buttonId), { method: 'POST' });
          let body = null;
          try { body = await res.json(); } catch {}
          return { status: res.status, ok: res.ok, body: body && typeof body === 'object' ? body : {} };
        } catch (e) {
          return { failed: UNREACHABLE_DETAIL };
        }
      })();
      try { return await Promise.race([asked, late]); } finally { clearTimeout(timer); }
    }

    async function press(view, button) {
      if (destroyed || !thread || !data || !view || !button) return;
      const at = thread;
      const key = guardKey(at, view.id, button.id);
      if (pressing.has(key)) return;
      if ((button.state || 'ready') !== 'ready') return;
      const label = String(button.label ?? '');
      pressing.add(key);
      paint();
      const out = await postPress(at, view.id, button.id);
      pressing.delete(key);
      if (destroyed) return;
      if (thread === at && data) paint();
      if (thread !== at || wanted() !== at) return;
      if (out.failed) { say({ tone: 'err', title: `"${label}" may not have been pressed.`, detail: out.failed }); return; }
      const err = typeof out.body.error === 'string' ? out.body.error : '';
      if (out.ok) {
        if (typeof out.body.cardId === 'string' && out.body.cardId) ctx.revealCard(out.body.cardId);
        return;
      }
      if (out.status === 409 && err === 'busy') { say({ tone: 'warn', title: 'The chat is replying. Try again in a moment.' }); return; }
      if (out.status === 409 && err === 'refused') {
        say({ tone: 'warn', title: `This can't be started any more: ${String(out.body.reason ?? '')}` });
        return;
      }
      if (out.status === 409 && err === 'pressing') return;
      if ((out.status === 409 && err === 'changed') || out.status === 404) { load(at); return; }
      say({ tone: 'err', title: `Could not press "${label}".`, detail: err || `HTTP ${out.status}` });
    }

    async function post(id, body) {
      try {
        const res = await fetch(widgetUrl(thread, id), { method: 'POST', headers: POST_HEADERS, body: JSON.stringify(body) });
        return res.ok ? { ok: true } : { ok: false, status: res.status, detail: await reasonOf(res) };
      } catch (e) {
        return { ok: false, status: 0, detail: UNREACHABLE_DETAIL };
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
      say({ tone: 'err', title: failedTitle(out.status, 'Could not fold the widget.', `The widget may not have been ${next ? 'folded' : 'unfolded'}.`), detail: out.detail });
    }

    function focusAfterHide(id) {
      const el = cards.get(id)?.el;
      const card = (n) => !!n && n.matches('section.chat-widget') && !n.hidden;
      let next = el ? el.nextElementSibling : null;
      while (next && !card(next)) next = next.nextElementSibling;
      const group = el && el.parentElement && el.parentElement.matches('.chat-run-group') ? el.parentElement : null;
      if (!next && group) {
        next = el.previousElementSibling;
        while (next && !card(next)) next = next.previousElementSibling;
      }
      const fold = group ? group.querySelector('.chat-run-fold') : null;
      return () => {
        const target = (next && next.isConnected && next.querySelector('.chat-widget-fold'))
          || (fold && fold.isConnected ? fold : null)
          || page.querySelector('textarea.ask-input');
        try { target?.focus(); } catch {}
      };
    }

    async function foldGroup(f) {
      if (destroyed || !thread) return;
      const at = thread;
      const key = f.key;
      const had = Object.hasOwn(groupFold, key) ? groupFold[key] : undefined;
      const next = !foldedOf(f);
      groupFold = { ...groupFold, [key]: next ? 'folded' : 'open' };
      paint();
      let out;
      try {
        const res = await fetch(groupUrl(at, key), { method: 'POST', headers: POST_HEADERS, body: JSON.stringify({ folded: next }) });
        out = res.ok ? { ok: true } : { ok: false, detail: await reasonOf(res) };
      } catch (e) {
        out = { ok: false, status: 0, detail: UNREACHABLE_DETAIL };
      }
      if (out.ok || destroyed || thread !== at) return;
      const back = { ...groupFold };
      if (had === undefined) delete back[key]; else back[key] = had;
      groupFold = back;
      paint();
      say({ tone: 'err', title: failedTitle(out.status, `Could not ${next ? 'fold' : 'open'} the run.`, `The run may not have been ${next ? 'folded' : 'opened'}.`), detail: out.detail });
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
        say({ tone: 'err', title: failedTitle(out.status, 'Could not hide the widget.', 'The widget may not have been hidden.'), detail: out.detail });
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
        notify({ tone: 'err', title: 'The widget may still be hidden.', detail: UNREACHABLE_DETAIL, subject: chatSubject(at) });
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
      if (want && want !== thread) relayout();
    });

    const handle = Object.freeze({
      onSignal,
      onFrame,
      relayout,
      reload,
      sheetOpen: () => !!sheet,
      closeSheet: () => closeSheet(),
      destroy() {
        if (destroyed) return;
        closeSheet({ focus: false });
        destroyed = true;
        mounts.delete(handle);
        gen += 1;
        fgen += 1;
        if (refollow) { clearTimeout(refollow); refollow = null; }
        column.removeEventListener('keydown', onColumnKey);
        if (scrim) scrim.removeEventListener('click', onScrim);
        if (toggle) { toggle.remove(); toggle = null; }
        if (chip) { chip.replaceChildren(); chip.hidden = true; chipParts = null; }
        if (strip) { clearLiveStrip(strip); strip.hidden = true; }
        clearHeadLive(liveLabel);
        unlight();
        if (agentsLine) agentsLine.el.remove();
        if (ro) { ro.disconnect(); ro = null; }
        try { unwatch(); } catch {}
        keeper.destroy();
        live.destroy();
        runFacts.destroy();
      },
    });
    mounts.add(handle);
    return handle;
  }

  function onFrame(frame) {
    for (const m of [...mounts]) { try { m.onFrame(frame); } catch {} }
  }

  return Object.freeze({ mount, onFrame });
}
