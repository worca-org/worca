// ui/public/chat/moments.mjs — the chat's moment track: a slim strip beside the conversation that shows where the
// chat's events are (the cards that stand for work or ask for something, and failed replies) and jumps to them. Pure classifiers and geometry, plus mountMomentTrack. The panel (ask-panel.mjs) hands the items over and does
// every scroll: nothing here writes the transcript's scrollTop.
import { RUN_STATES } from '../../../src/shared/run-model.mjs';
import { stripIntentLead } from '../../../src/shared/intent-leads.mjs';
import { plainText } from '../../../src/shared/workflow-tests/plain-text.mjs';
import { PROGRESS_CARD_TYPE } from '../ask-run-card.mjs';
import { ASK_COMPOSER_CARD_TYPES } from '../ask-composer-cards.mjs';
import { isEngineSetupNotice } from '../ask-engine.mjs';
import { parseQuotedMessage } from '../pinpoint-model.mjs';
import { renderStatusDot } from '../status-dot.mjs';
import { QUESTION_TYPE } from './question-card.mjs';
import { SCOPE_SWITCH_TYPE } from './scope-switch-card.mjs';

/** Every card type is in one of these two lists, and a test fails for a new type in neither. A card with no type is a
 *  run proposal. These ask for something or stand for work: */
export const MOMENT_CARD_TYPES = new Set([PROGRESS_CARD_TYPE, QUESTION_TYPE, ...ASK_COMPOSER_CARD_TYPES, SCOPE_SWITCH_TYPE,
  'ship', 'pull-request', 'run-stop', 'changes', 'route', 'req-change', 'metrics', 'policy', 'proxy', 'away', 'schedule',
  'model', 'web', 'clone', 'project', 'workspace', 'actions', 'mcp', 'workflow', 'script-approval', 'environment']);
/** And these are no anchor: receipts and file lists only show what happened; commands are too many to be events; a
 *  canvas edit is the Workflows chat's and a design card a design chat's, and neither chat has the track. */
export const NOT_MOMENT_CARD_TYPES = new Set(['receipt', 'files', 'command', 'canvas-edit', 'design-round', 'design-questions',
  'design-sound']);
const GONE_STATES = new Set(['declined', 'dismissed']);        // "Not now": the stub drops off the track
const DONE_STATES = new Set(['applied', 'saved', 'started', 'scheduled', 'answered']);
const RUN_DONE = new Set(['ready', 'in-review', 'merged']);

const firstLine = (text) => (String(text ?? '').split('\n').find((l) => l.trim()) || '').replace(/\s+/g, ' ').trim();
const cardTitle = (card, word) => firstLine(card.title || card.summary || card.brief || card.name) || word;
const markOf = (state) => (Object.hasOwn(RUN_STATES, state) ? { state, ...RUN_STATES[state] } : null);
const toneMark = (tone) => markOf({ wait: 'needs-you', fail: 'failed', ok: 'ready' }[tone]);
const toneOf = (state) => (state === 'proposed' ? 'wait' : DONE_STATES.has(state) ? 'ok' : 'other');
const anchor = (key, el, kind, tone, name, line, mark = null) => ({ key, el, kind, tone, name, line, label: `${name}, ${line}`, mark });

function cardAnchor({ block, el }, timed) {
  const card = block.card || {};
  const { state } = block;
  if (GONE_STATES.has(state) || (card.type && !MOMENT_CARD_TYPES.has(card.type))) return null;
  const make = (kind, tone, name, line, mark) => anchor(`c:${block.id}`, el, kind, tone, name, line, mark);
  // A run proposal that started (or failed with a run) draws as the live run card.
  if (card.type === PROGRESS_CARD_TYPE || (!card.type && (state === 'started' || (state === 'failed' && !!block.runId)))) {
    const feature = card.feature && typeof card.feature === 'object' ? card.feature : null;
    const status = el.querySelector('.run-status');
    const run = (status && status.dataset.state) || '';
    const tone = run === 'needs-you' ? 'wait' : run === 'failed' ? 'fail' : RUN_DONE.has(run) ? 'ok' : 'other';
    return make(feature ? 'feature' : 'run', tone, firstLine((feature && feature.title) || card.title || card.brief) || 'Run',
      (status && status.dataset.text) || (feature ? 'Feature' : 'Run'), markOf(run));
  }
  if (card.type === QUESTION_TYPE) {
    const tone = toneOf(state);
    const words = state === 'proposed' ? 'Waiting for you' : state === 'answered' ? 'Answered' : 'Not answered';
    return make('question', tone, firstLine(card.question || card.title || card.text) || 'Question', timed(words), toneMark(tone));
  }
  if (state === 'failed') return make('failed', 'fail', cardTitle(card, 'Proposal'), timed('Failed'), markOf('failed'));
  if (card.type === 'workflow-build') return make('plan', toneOf(state), cardTitle(card, 'Plan'), 'Plan');
  if (card.type === 'ship') {
    const tone = toneOf(state);
    return make('ship', tone, firstLine(card.title || (card.feature && card.feature.title)) || 'Ship', 'Ship', toneMark(tone));
  }
  return make('proposed', toneOf(state), cardTitle(card, 'Proposal'), state === 'proposed' ? 'Proposed' : 'Proposal');
}

/** One transcript item → its anchor, or null. `item`: {kind:'card', row, block, el} or {kind:'reply-error', row, el}.
 *  Only events are anchors: never a message of the person's or a command. `when(iso)` words a time ('' when it
 *  cannot). */
export function anchorOf(item, { when = () => '' } = {}) {
  const { row, el } = item;
  const timed = (words) => [words, when(row.createdAt)].filter(Boolean).join(' · ');
  if (item.kind === 'reply-error') {
    const notice = (row.blocks || []).find((b) => b && b.kind === 'notice' && (b.errorClass || isEngineSetupNotice(b)));
    const name = firstLine(notice && notice.text) || firstLine(row.errorMessage) || 'This turn ended with an error.';
    return anchor(`e:${row.id}`, el, 'failed', 'fail', name, timed('Failed'), markOf('failed'));
  }
  return item.kind === 'card' ? cardAnchor(item, timed) : null;
}

/** anchorOf over the items, nulls dropped, document order kept. */
export function collectAnchors(items, opts) {
  return items.map((item) => anchorOf(item, opts)).filter(Boolean);
}

/** Where each anchor's mark sits on a track `trackHeight` tall (by its offset in the content, never spread evenly),
 *  and the band showing the part on screen. */
export function trackGeometry({ offsets, scrollTop, scrollHeight, clientHeight, trackHeight }) {
  if (!(scrollHeight > 0)) return { ticks: offsets.map(() => 0), band: { top: 0, height: 0 } };
  const at = (px) => (px * trackHeight) / scrollHeight;
  return {
    ticks: offsets.map((o) => Math.max(0, Math.min(trackHeight - 2, Math.round(at(o))))),
    band: { top: at(scrollTop), height: Math.max(8, at(clientHeight)) },
  };
}

/** The track's box beside the text column (relative to the conversation): just right of the column, moved inward to
 *  stay left of the scrollbar; `show: false` on a narrow window, or where it would cover the column or has no height. */
function legacyTrackRoom({ winWidth, convoRect, scrollerRect, colRect, scrollbarW, dockTop, width = 20, gap = 12 }) {
  if (winWidth <= 760) return { show: false };
  const left = Math.min(colRect.right + gap, scrollerRect.right - scrollbarW - width - 4);
  const top = scrollerRect.top + 16;
  const height = dockTop - 8 - top;
  if (left < colRect.right + 4 || height < 48) return { show: false };
  return { show: true, left: left - convoRect.left, top: top - convoRect.top, height };
}

// ---- moments: the rules --------------------------------------------------------------------------------------------

/** A row a person sent: a user row that is not an event turn's (a card button's row nobody typed). */
const isSent = (row) => !!row && row.role === 'user' && !(Array.isArray(row.blocks) && row.blocks.some((b) => b && b.synthetic));

/** The chat's rows → one turn per message a person sent, in chat order: `{ key, user, rows }`. `rows` is what follows
 *  the message up to the next sent one: the reply, the cards, an event turn and its reply, a card Worca posted out of
 *  turn. Rows before the first sent message are in no turn. */
export function turnsOf(rows) {
  const turns = [];
  for (const row of rows || []) {
    if (!row) continue;
    if (isSent(row)) turns.push({ key: `m:${row.id}`, user: row, rows: [] });
    else if (turns.length) turns[turns.length - 1].rows.push(row);
  }
  return turns;
}

/** A moment's heading: the person's own words on one line (no intent lead, no leading quote); with no words the first
 *  file's name, then the quote's first line, then "Message". */
export function momentTitle(userRow) {
  const { quote, rest } = parseQuotedMessage(stripIntentLead(userRow && userRow.text));
  const file = ((userRow && userRow.blocks) || []).find((b) => b && b.kind === 'attachment');
  return firstLine(rest) || firstLine(file && file.name) || firstLine(quote && quote.text) || 'Message';
}

const DESCRIPTION_MAX = 320;
const READ_MAX = 4000;         // of a reply's text: far more than the marks around 320 plain characters can take
/** What a failed reply says: its classified notice's first line, else its error line's, else the stock words. */
function errorWords(row) {
  const notice = (row.blocks || []).find((b) => b && b.kind === 'notice' && (b.errorClass || isEngineSetupNotice(b)));
  return firstLine(notice && notice.text) || firstLine(row.errorMessage) || 'This turn ended with an error.';
}

/** A moment's description: the first reply of the turn that has text (the live text for the row being streamed), as
 *  plain text on one line, cut at 320 characters. With no reply text: "Working…" while the turn runs, a failed reply's
 *  error words, "Stopped.", or ''. `live`: the model's live row ({ messageId, text }) or null; `busy`: a turn is in
 *  flight; `last`: this is the chat's last turn. Never the thinking, a tool call or a card: a row's text holds none. */
export function momentDescription(turn, { live = null, busy = false, last = false } = {}) {
  const replies = turn.rows.filter((r) => r && r.role === 'assistant');
  for (const row of replies) {
    const raw = (live && live.messageId === row.id && live.text) || row.text;
    const text = typeof raw === 'string' ? plainText(raw.slice(0, READ_MAX)).replace(/\s+/g, ' ').trim() : '';
    if (text) return text.slice(0, DESCRIPTION_MAX);
  }
  if ((live && turn.rows.some((r) => r && r.id === live.messageId)) || (last && busy)) return 'Working…';
  const failed = replies.find((r) => r.status === 'error');
  if (failed) return errorWords(failed);
  return replies.some((r) => r.status === 'stopped') ? 'Stopped.' : '';
}

/** One card → its status `{ tone, name, line, mark }`, or null for a card that is no moment card, declined or
 *  dismissed. `tone`: 'wait' | 'fail' | 'ok' | 'other'; `line`: the state words; `mark`: the status dot's model or null.
 *  A waiting card always reads "Waiting for you"; a run card keeps its live status text. */
export function cardStatus({ block, el }) {
  const card = block.card || {};
  const { state } = block;
  if (GONE_STATES.has(state) || (card.type && !MOMENT_CARD_TYPES.has(card.type))) return null;
  // A run proposal that started (or failed with a run) draws as the live run card.
  if (card.type === PROGRESS_CARD_TYPE || (!card.type && (state === 'started' || (state === 'failed' && !!block.runId)))) {
    const feature = card.feature && typeof card.feature === 'object' ? card.feature : null;
    const status = el && typeof el.querySelector === 'function' ? el.querySelector('.run-status') : null;
    const run = (status && status.dataset.state) || '';
    const tone = run === 'needs-you' ? 'wait' : run === 'failed' ? 'fail' : RUN_DONE.has(run) ? 'ok' : 'other';
    return { tone, name: firstLine((feature && feature.title) || card.title || card.brief) || 'Run',
      line: (status && status.dataset.text) || (feature ? 'Feature' : 'Run'), mark: markOf(run) };
  }
  const made = (tone, name, line, mark = null) => (tone === 'wait' ? { tone, name, line: 'Waiting for you', mark: toneMark('wait') } : { tone, name, line, mark });
  if (card.type === QUESTION_TYPE) {
    const tone = toneOf(state);
    return made(tone, firstLine(card.question || card.title || card.text) || 'Question', state === 'answered' ? 'Answered' : 'Not answered', toneMark(tone));
  }
  if (state === 'failed') return made('fail', cardTitle(card, 'Proposal'), 'Failed', markOf('failed'));
  if (card.type === 'workflow-build') return made(toneOf(state), cardTitle(card, 'Plan'), 'Plan');
  if (card.type === 'ship') {
    const tone = toneOf(state);
    return made(tone, firstLine(card.title || (card.feature && card.feature.title)) || 'Ship', 'Ship', toneMark(tone));
  }
  return made(toneOf(state), cardTitle(card, 'Proposal'), 'Proposal');
}

/** The one status a turn shows `{ tone, text, line, mark }`, or null: of its cards (in the order each row draws them:
 *  inside the answer first, then the rest) and its failed replies (a status with no name), the first that waits, else
 *  the first that failed, else the last card's. `text`: "<name> · <state words>", or the state words alone.
 *  `cardEl(blockId)`: the element that shows a card, or null for a card that is not on the page (it counts as absent). */
export function momentStatus(turn, { cardEl = () => null } = {}) {
  const all = [];
  for (const row of turn.rows) {
    if (!row) continue;
    const cards = (row.blocks || []).filter((b) => b && b.kind === 'card');
    for (const block of [...cards.filter((b) => Number.isFinite(b.textAt)), ...cards.filter((b) => !Number.isFinite(b.textAt))]) {
      const el = cardEl(block.id);
      const status = el ? cardStatus({ block, el }) : null;
      if (status) all.push(status);
    }
    if (row.role === 'assistant' && row.status === 'error') all.push({ tone: 'fail', name: '', line: 'Failed', mark: markOf('failed') });
  }
  const shown = all.find((s) => s.tone === 'wait') || all.find((s) => s.tone === 'fail') || all[all.length - 1];
  return shown ? { tone: shown.tone, text: shown.name ? `${shown.name} · ${shown.line}` : shown.line, line: shown.line, mark: shown.mark } : null;
}

/** The index of the moment being read, -1 with none: the last whose message top (`offsets`, content px) is at or
 *  above `lead` px under the top of the view; the last moment when the view is at the end of the chat; else the first. */
export function currentMoment(offsets, { scrollTop, clientHeight, scrollHeight, lead = 80 }) {
  if (!offsets.length) return -1;
  if (scrollTop + clientHeight >= scrollHeight - 1) return offsets.length - 1;
  let at = 0;
  offsets.forEach((o, i) => { if (o <= scrollTop + lead) at = i; });
  return at;
}

/** Where the stack of `count` ticks (`pitch` px each) sits in a track `height` tall: `y` px down from its top, and
 *  whether ticks lie beyond the top (`above`) or the bottom (`below`). A stack that fits is centred; a taller one puts
 *  tick `at` in the middle, never pulling an end away from its edge. */
export function stackShift({ count, at, height, pitch = 12 }) {
  const stack = count * pitch;
  if (stack <= height) return { y: Math.round((height - stack) / 2), above: false, below: false };
  const y = Math.max(height - stack, Math.min(0, Math.round(height / 2 - (Math.max(0, at) * pitch + pitch / 2))));
  return { y, above: y < 0, below: y > height - stack };
}

/** The track's box at the conversation's left edge (relative to the conversation): `inset` px in, from the
 *  transcript's top to the dock's top. `show: false` on a narrow window, where the text column leaves no room on its
 *  left for the inset, the longest tick (`reach`) and a gap, or with no height to speak of. */
export function trackRoom({ winWidth, convoRect, scrollerRect, colRect, dockTop, inset = 10, reach = 30, gap = 12 }) {
  const height = dockTop - scrollerRect.top;
  if (winWidth <= 760 || colRect.left - convoRect.left < inset + reach + gap || height < 48) return { show: false };
  return { show: true, left: inset, top: scrollerRect.top - convoRect.top, height };
}

/** `[` the previous anchor, `]` the next one; null in a text field or with ⌘, Ctrl or Alt (Shift is fine: some
 *  layouts need it for brackets). */
export function momentKeyAction({ key, metaKey, ctrlKey, altKey, inField }) {
  if (inField || metaKey || ctrlKey || altKey) return null;
  return key === '[' ? 'prev' : key === ']' ? 'next' : null;
}

/** The index a step goes to, or -1 past either end: next to the last jump while that one is still on screen (a target
 *  near an end cannot be centred), else the first anchor past the middle of the view in that direction. */
export function stepTarget(offsets, { mid, top, bottom, dir, last }) {
  if (last != null && offsets[last] >= top && offsets[last] <= bottom) {
    const to = last + dir;
    return to >= 0 && to < offsets.length ? to : -1;
  }
  if (dir > 0) return offsets.findIndex((o) => o > mid + 1);
  for (let i = offsets.length - 1; i >= 0; i -= 1) if (offsets[i] < mid - 1) return i;
  return -1;
}

/**
 * The track in `host` (the conversation; it does not scroll). `items()`: the transcript's items in order;
 * `reveal(el)`: the panel scrolls to one; `raf`: the panel's frame scheduler.
 */
export function mountMomentTrack({ doc, win, host, scroller, column, dock, items, reveal, when, raf }) {
  const make = (tag, cls, parent) => { const n = doc.createElement(tag); n.className = cls; if (parent) parent.appendChild(n); return n; };
  const el = make('div', 'chat-moments', host);
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', 'Chat moments');
  el.hidden = true;
  make('div', 'chat-moments-line', el);
  const band = make('div', 'chat-moments-band', el);
  band.setAttribute('aria-hidden', 'true');
  const ticks = make('div', 'chat-moments-ticks', el);
  const card = make('div', 'pp-pop chat-moment-card', el);
  card.setAttribute('role', 'tooltip');
  const head = make('div', 'chat-moment-head', card);
  const name = make('b', 'chat-moment-name', head);
  const line = make('div', 'chat-moment-line', card);

  let records = [];            // [{item, anchor}] of the last frame, in transcript order
  let offsets = [];            // each anchor's offset in the content, as that frame measured it
  const nodes = new Map();     // anchor key → its tick button
  let signature = '';
  let trackHeight = 0;
  let openKey = null;          // the anchor the card shows
  let lastKey = null;          // the anchor of the previous jump
  let armed = false;
  let dead = false;

  const indexOf = (key) => records.findIndex((r) => r.anchor.key === key);
  const tickOf = (t) => (t && typeof t.closest === 'function' ? t.closest('button.chat-moment') : null);
  const measure = () => {
    const base = scroller.getBoundingClientRect().top - scroller.scrollTop;
    return records.map((r) => r.item.el.getBoundingClientRect().top - base);
  };

  function dismiss() {
    if (openKey === null) return false;
    openKey = null;
    card.classList.remove('is-open');
    return true;
  }
  /** The card for `key`, level with its tick and to its left. The anchor is read again: a run card's line is live. */
  function showCard(key) {
    const record = records[indexOf(key)];
    const tick = nodes.get(key);
    if (!record || !tick) return;
    const a = anchorOf(record.item, { when }) || record.anchor;
    openKey = key;
    head.replaceChildren(...(a.mark ? [renderStatusDot(doc, a.mark)] : []), name);
    name.textContent = a.name;
    line.textContent = a.line;
    tick.setAttribute('aria-label', a.label);
    card.style.left = '0px';                           // measured clear of the window's edge: its width is its own
    card.style.top = '0px';
    card.classList.add('is-open');                     // laid out first: its size places it
    const box = tick.getBoundingClientRect();
    const fit = (want, size, room) => Math.max(8, Math.min(want, (room || 0) - size - 8));
    card.style.left = `${fit(box.left - 8 - card.offsetWidth, card.offsetWidth, win.innerWidth)}px`;
    card.style.top = `${fit(box.top + box.height / 2 - card.offsetHeight / 2, card.offsetHeight, win.innerHeight)}px`;
  }

  /** One tab stop for the whole track: the focused tick, else the one nearest the middle of the view. */
  function setTabStop() {
    let stop = tickOf(doc.activeElement);
    if (!stop || !ticks.contains(stop)) {
      const mid = scroller.scrollTop + scroller.clientHeight / 2;
      let best = 0;
      offsets.forEach((o, i) => { if (Math.abs(o - mid) < Math.abs(offsets[best] - mid)) best = i; });
      stop = records[best] ? nodes.get(records[best].anchor.key) : null;
    }
    for (const n of nodes.values()) { const want = n === stop ? 0 : -1; if (n.tabIndex !== want) n.tabIndex = want; }
  }
  function paintBand() {
    if (dead || el.hidden) return;
    const g = trackGeometry({ offsets: [], scrollTop: scroller.scrollTop, scrollHeight: scroller.scrollHeight, clientHeight: scroller.clientHeight, trackHeight });
    band.style.top = `${g.band.top}px`;
    band.style.height = `${g.band.height}px`;
    setTabStop();
  }

  function hide() {
    el.hidden = true;
    dismiss();
  }
  /** Keyed by anchor: a kept one keeps its button (and so its focus and a press in progress). */
  function paintTicks(ys) {
    const keys = new Set(records.map((r) => r.anchor.key));
    for (const [key, n] of nodes) if (!keys.has(key)) { n.remove(); nodes.delete(key); }
    let at = ticks.firstChild;
    records.forEach(({ anchor: a }, i) => {
      let n = nodes.get(a.key);
      if (!n) {
        n = make('button', 'chat-moment');
        n.type = 'button';
        n.tabIndex = -1;
        n.dataset.key = a.key;
        nodes.set(a.key, n);
      }
      n.dataset.tone = a.tone;
      n.style.top = `${ys[i]}px`;
      if (n === at) at = at.nextSibling;
      else ticks.insertBefore(n, at);
    });
  }
  function paint() {
    if (dead) return;
    records = items().map((item) => ({ item, anchor: anchorOf(item, { when }) })).filter((r) => r.anchor);
    if (records.length < 2) { hide(); return; }
    // Every read first, then the writes.
    const colRect = column.getBoundingClientRect();
    const room = legacyTrackRoom({ winWidth: win.innerWidth, convoRect: host.getBoundingClientRect(), scrollerRect: scroller.getBoundingClientRect(),
      colRect, scrollbarW: (scroller.offsetWidth - scroller.clientWidth) / 2 || 14, dockTop: dock.getBoundingClientRect().top });
    if (!room.show) { hide(); return; }
    offsets = measure();
    trackHeight = room.height;
    const ys = trackGeometry({ offsets, scrollTop: scroller.scrollTop, scrollHeight: scroller.scrollHeight, clientHeight: scroller.clientHeight, trackHeight }).ticks;
    el.hidden = false;
    el.style.left = `${room.left}px`;
    el.style.top = `${room.top}px`;
    el.style.height = `${room.height}px`;
    const next = records.map((r, i) => `${r.anchor.key}:${r.anchor.tone}:${ys[i]}`).join('|');
    const changed = next !== signature;
    if (changed) { signature = next; paintTicks(ys); }
    for (const { anchor: a } of records) {
      const n = nodes.get(a.key);
      if (n.getAttribute('aria-label') !== a.label) n.setAttribute('aria-label', a.label);
    }
    if (openKey !== null) { if (!nodes.has(openKey)) dismiss(); else if (changed) showCard(openKey); }
    paintBand();
  }
  /** Coalesced to one frame. */
  function refresh() {
    if (armed || dead) return;
    armed = true;
    raf(() => { armed = false; paint(); });
  }

  function jump(i) {
    lastKey = records[i].anchor.key;
    reveal(records[i].item.el);
  }
  /** The `[` / `]` keys: one anchor back (-1) or on (1). → whether it moved. */
  function step(dir) {
    if (dead || el.hidden) return false;
    const at = measure();
    const top = scroller.scrollTop;
    const last = indexOf(lastKey);
    const to = stepTarget(at, { mid: top + scroller.clientHeight / 2, top, bottom: top + scroller.clientHeight, dir, last: last < 0 ? null : last });
    if (to < 0) return false;
    jump(to);
    return true;
  }

  ticks.addEventListener('click', (e) => {
    const n = tickOf(e.target);
    const i = n ? indexOf(n.dataset.key) : -1;
    if (i >= 0) jump(i);
  });
  const point = (e) => { const n = tickOf(e.target); if (n && n.dataset.key !== openKey) showCard(n.dataset.key); };
  ticks.addEventListener('pointerover', point);
  ticks.addEventListener('focusin', (e) => { const n = tickOf(e.target); if (n) { showCard(n.dataset.key); setTabStop(); } });
  ticks.addEventListener('focusout', dismiss);
  el.addEventListener('pointerleave', dismiss);
  ticks.addEventListener('keydown', (e) => {
    const by = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
    const n = tickOf(e.target);
    if (!by || !n || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    const to = records[indexOf(n.dataset.key) + by];
    if (to) nodes.get(to.anchor.key).focus({ preventScroll: true });
  });

  // The track follows what no flush of the panel announces: the run panel narrowing the conversation, a card growing,
  // a run card's state changing in place.
  const sizes = typeof win.ResizeObserver === 'function' ? new win.ResizeObserver(() => refresh()) : null;
  if (sizes) for (const n of [host, scroller, column]) sizes.observe(n);
  const states = typeof win.MutationObserver === 'function' ? new win.MutationObserver(() => refresh()) : null;
  if (states) states.observe(column, { subtree: true, childList: true, attributeFilter: ['data-state'] });

  function destroy() {
    if (dead) return;
    dead = true;
    if (sizes) sizes.disconnect();
    if (states) states.disconnect();
    el.remove();
  }

  return { el, refresh, paintBand, step, cardOpen: () => openKey !== null, dismiss, destroy };
}
