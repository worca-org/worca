// ui/public/chat/run-card-view.mjs — a followed run's card beside the chat (chat flow plan C12, D11): it paints a RunCard
// of src/shared/run-card.mjs and nothing else: no network, no panel. The head says the state and the clock, the line
// is the run page's own status line (paintRunLine), then the checks, what the run waits on, who works on what, the
// newest file and the result with its one action. A repaint writes only what changed (a MutationObserver sees nothing
// on an equal paint), so the focus and the line's motion stay. Every text goes in through textContent.
import { paintStatusDot } from '../status-dot.mjs';
import { icon } from '../icons.mjs';
import { paintRunLine } from '../run-line.mjs';
import { USER_AGENT_ICON } from '../graph/view.mjs';
import { RUN_STATES } from '../../../src/shared/run-model.mjs';
import { sanitizeIcon } from '../../../src/shared/graph/manifest.mjs';

/** At most this many agent rows (RunCard.agents holds at most 2). */
const AGENT_ROWS = 2;
/** The step colours the part restates (`.chat-run-ava.h-<fam>`, the status line's thirteen pairs). */
const FAMILIES = new Set(['flow', 'violet', 'blue', 'green', 'red', 'peach', 'amber', 'teal', 'pink', 'indigo', 'lime', 'cocoa',
  'slate']);
/** A step's glyph (its meta's path markup, sanitized) in the status line's own wrapper; the agent's glyph without one. */
const avaSvg = (glyph) => '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
  + 'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">'
  + `${sanitizeIcon(glyph) || USER_AGENT_ICON}</svg>`;
/** The RunCard states of a run that has ended: its clock reads `31m 02s`, a working one's `m:ss`. */
const ENDED = new Set(['ready', 'done', 'in-review', 'merged', 'failed', 'stopped']);
/** The word's ink, by the head's state (C12): amber while it asks, green when done, red when failed. */
const WORD_TONE = Object.freeze({ 'needs-you': 'ask', ready: 'done', done: 'done', 'in-review': 'done', merged: 'done', failed: 'failed' });
/** The result's actions that are Advanced, as Create PR is today. */
const ADVANCED_ACTS = new Set(['create-pr', 'fix-conflicts']);

/** el → { parts, card, handlers, opts, last }: the nodes this module built, what its listeners answer with, and the
 *  values last written where a write would queue a record even when equal (the dot, the line). */
const cards = new WeakMap();

function make(doc, tag, cls, parent) {
  const n = doc.createElement(tag);
  if (cls) n.className = cls;
  if (parent) parent.append(n);
  return n;
}
function setText(n, text) {
  const t = String(text ?? '');
  if (n.textContent !== t) n.textContent = t;
}
function setAttr(n, name, value) {
  if (value == null) {
    if (n.hasAttribute(name)) n.removeAttribute(name);
  } else if (n.getAttribute(name) !== String(value)) n.setAttribute(name, String(value));
}
function setHidden(n, hidden) {
  if (n.hidden !== !!hidden) n.hidden = !!hidden;
}
function setClass(n, cls, on) {
  if (n.classList.contains(cls) !== !!on) n.classList.toggle(cls, !!on);
}

const pad = (n) => String(n).padStart(2, '0');
/**
 * A clock's words: `m:ss` under an hour, then `1h 12m`; a finished run `31m 02s` (`42s` under a minute).
 * @param {{ms:number, since:number|null}|null} clock
 * @param {{now?:number, ended?:boolean}} [opts]
 * @returns {string}
 */
export function clockWords(clock, { now = Date.now(), ended = false } = {}) {
  if (!clock || typeof clock !== 'object') return '';
  const base = Number.isFinite(clock.ms) && clock.ms > 0 ? clock.ms : 0;
  const run = Number.isFinite(clock.since) && Number.isFinite(now) ? Math.max(0, now - clock.since) : 0;
  const s = Math.floor((base + run) / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (ended) return m > 0 ? `${m}m ${pad(s % 60)}s` : `${s % 60}s`;
  return `${m}:${pad(s % 60)}`;
}

/** The dot's model for a RunCard state; null for none. */
function dotOf(state) {
  return Object.hasOwn(RUN_STATES, state) ? { ...RUN_STATES[state], state } : null;
}

function build(doc) {
  const el = make(doc, 'section', 'chat-run-card');
  const head = make(doc, 'div', 'chat-run-head', el);
  const dot = make(doc, 'span', 'status-dot', head);
  const words = make(doc, 'div', 'chat-run-words', head);
  const word = make(doc, 'b', 'chat-run-word', words);
  const sub = make(doc, 'span', 'chat-run-sub', words);
  const time = make(doc, 'span', 'chat-run-time', head);
  const line = make(doc, 'div', 'chat-run-line', el);
  const strip = make(doc, 'div', 'chat-run-strip', el);
  const cells = make(doc, 'div', 'chat-cells', strip);
  const wait = make(doc, 'div', 'chat-run-wait', el);
  const waitDot = make(doc, 'span', 'chat-run-wait-dot', wait);
  waitDot.setAttribute('aria-hidden', 'true');
  const waitWords = make(doc, 'div', 'chat-run-wait-words', wait);
  const waitTitle = make(doc, 'b', 'chat-run-wait-title', waitWords);
  const waitText = make(doc, 'span', 'chat-run-wait-text', waitWords);
  const waitAct = make(doc, 'button', 'btn btn-sm btn-primary chat-run-wait-act', wait);
  waitAct.type = 'button';
  const agents = [];
  for (let i = 0; i < AGENT_ROWS; i += 1) {
    const row = make(doc, 'div', 'chat-run-agent', el);
    const ava = make(doc, 'span', 'chat-run-ava', row);
    ava.setAttribute('aria-hidden', 'true');
    const body = make(doc, 'div', 'chat-run-agent-words', row);
    const top = make(doc, 'div', 'chat-run-agent-top', body);
    const name = make(doc, 'span', 'chat-run-agent-name', top);
    const at = make(doc, 'span', 'chat-run-agent-time', top);
    const doing = make(doc, 'span', 'chat-run-agent-doing', body);
    agents.push({ row, ava, name, at, doing, fam: null, icon: null });
  }
  const more = make(doc, 'div', 'chat-run-more', el);
  const file = make(doc, 'button', 'row-btn chat-run-file', el);
  file.type = 'button';
  file.append(icon(doc, 'file', 14, 'ic chat-run-file-ic'));
  const fileName = make(doc, 'span', 'chat-run-file-name', file);
  const fileMore = make(doc, 'span', 'chat-run-file-more', file);
  const result = make(doc, 'div', 'chat-run-result', el);
  const resultText = make(doc, 'span', 'chat-run-result-text', result);
  const resultLink = make(doc, 'a', 'link-btn chat-run-result-link', result);
  resultLink.target = '_blank';
  resultLink.rel = 'noopener noreferrer';
  const resultAct = make(doc, 'button', 'btn btn-sm chat-run-result-act', result);
  resultAct.type = 'button';
  const resultOpen = make(doc, 'a', 'link-btn chat-run-result-open', result);
  resultOpen.href = '#';
  resultOpen.textContent = 'Open';
  const sum = make(doc, 'div', 'chat-run-sum', el);
  return {
    el,
    parts: { dot, word, sub, time, line, strip, cells, wait, waitDot, waitTitle, waitText, waitAct, agents, more, file,
      fileName, fileMore, result, resultText, resultLink, resultAct, resultOpen, sum },
  };
}

/** Calls the handler `name` of the card's current paint, when it has one. */
function call(el, name, ...args) {
  const st = cards.get(el);
  const fn = st && st.handlers && st.handlers[name];
  if (typeof fn === 'function') fn(...args);
}

/** What an action id does: Fix conflicts opens the run (C12, D19), as Open does. */
function actHandler(id) {
  if (id === 'answer') return 'answer';
  if (id === 'resume') return 'resume';
  if (id === 'create-pr') return 'createPr';
  return 'open';
}

function listen(el, p) {
  p.waitAct.addEventListener('click', () => {
    const st = cards.get(el);
    const act = st && st.card && st.card.wait && st.card.wait.act;
    if (act) call(el, actHandler(act.id));
  });
  p.resultAct.addEventListener('click', () => {
    const st = cards.get(el);
    const act = st && st.card && st.card.result && st.card.result.act;
    if (act) call(el, actHandler(act.id));
  });
  p.resultLink.addEventListener('click', (ev) => {
    const st = cards.get(el);
    if (!st || typeof st.handlers.viewPr !== 'function') return;   // the link opens the pull request itself
    ev.preventDefault();
    st.handlers.viewPr(p.resultLink.getAttribute('href') || '');
  });
  p.resultOpen.addEventListener('click', (ev) => {
    ev.preventDefault();
    call(el, 'open');
  });
  p.file.addEventListener('click', () => {
    const st = cards.get(el);
    const f = st && st.card && st.card.file;
    if (f) call(el, 'openFile', f.path);
  });
}

function paintWait(doc, p, wait, last) {
  setHidden(p.wait, !wait);
  if (!wait) return;
  setAttr(p.waitDot, 'data-kind', wait.kind);
  // `?` on amber while it asks, `!` on red when it failed, the clock or the pause icon on --field for the other two.
  const glyph = wait.kind === 'ask' ? 'text:?' : wait.kind === 'failed' ? 'text:!' : wait.kind === 'pause' ? 'icon:pause' : 'icon:schedule';
  if (last.glyph !== glyph) {
    last.glyph = glyph;
    if (glyph.startsWith('text:')) p.waitDot.textContent = glyph.slice(5);
    else p.waitDot.replaceChildren(icon(doc, glyph.slice(5), 14));
  }
  setText(p.waitTitle, wait.title);
  setText(p.waitText, wait.text);
  setHidden(p.waitText, !wait.text);
  setHidden(p.waitAct, !wait.act);
  if (wait.act) setText(p.waitAct, wait.act.label);
}

function paintAgents(p, card, opts, folded) {
  const list = Array.isArray(card.agents) ? card.agents : [];
  p.agents.forEach((a, i) => {
    const ag = list[i] || null;
    setHidden(a.row, folded || !ag);
    if (!ag) return;
    setClass(a.row, 'is-idle', !!ag.idle);
    const fam = FAMILIES.has(ag.fam) ? ag.fam : 'blue';
    if (a.fam !== fam) {
      if (a.fam) a.ava.classList.remove(`h-${a.fam}`);
      a.ava.classList.add(`h-${fam}`);
      a.fam = fam;
    }
    const glyph = typeof ag.icon === 'string' ? ag.icon : '';
    if (a.icon !== glyph) {
      a.icon = glyph;
      a.ava.innerHTML = avaSvg(glyph);
    }
    setText(a.name, ag.name);
    setText(a.at, clockWords(ag.time, { now: opts.now }));
    setHidden(a.at, !ag.time);
    setText(a.doing, ag.doing);
  });
}

function paintResult(p, result) {
  setHidden(p.result, !result);
  if (!result) return;
  setText(p.resultText, result.text);
  const act = result.act || null;
  const isLink = !!act && act.id === 'view-pr' && typeof act.href === 'string' && !!act.href;
  setHidden(p.resultLink, !isLink);
  if (isLink) {
    setAttr(p.resultLink, 'href', act.href);
    setText(p.resultLink, act.label);
  }
  const isBtn = !!act && !isLink;
  setHidden(p.resultAct, !isBtn);
  if (isBtn) setText(p.resultAct, act.label);
  const advanced = isBtn && ADVANCED_ACTS.has(act.id);
  setAttr(p.resultAct, 'data-min-level', advanced ? 'advanced' : null);
  // O6: at Simple the row still ends in an action.
  setHidden(p.resultOpen, !advanced);
}

/**
 * Paint `card` into `el` (built when null). Idempotent: an equal paint writes nothing.
 * @param {Document} doc
 * @param {Element|null} el a card this module built, or null
 * @param {object} card the RunCard (src/shared/run-card.mjs)
 * @param {{answer?:Function, resume?:Function, open?:Function, viewPr?:Function, createPr?:Function,
 *   openFile?:Function}} handlers
 * @param {{now?:number, width?:number, title?:string, folded?:boolean, sum?:string}} [opts] the clock's now, the line's
 *   width (the column's), the run's title (the card's name), whether its group is folded and the folded card's last line
 * @returns {Element}
 */
export function paintRunCard(doc, el, card, handlers = {}, opts = {}) {
  let st = el ? cards.get(el) : null;
  if (!st) {
    const built = build(doc);
    el = built.el;
    st = { parts: built.parts, card: null, handlers: {}, last: { state: null, line: undefined, width: undefined, glyph: null } };
    cards.set(el, st);
    listen(el, st.parts);
  }
  const c = card && typeof card === 'object' ? card : {};
  const o = opts && typeof opts === 'object' ? opts : {};
  const now = Number.isFinite(o.now) ? o.now : Date.now();
  const folded = o.folded === true;
  st.card = c;
  st.handlers = handlers && typeof handlers === 'object' ? handlers : {};
  const p = st.parts;
  const last = st.last;

  setAttr(el, 'aria-label', typeof o.title === 'string' && o.title ? o.title : c.word || 'Run');
  setAttr(el, 'data-state', c.state || '');
  setAttr(el, 'data-folded', folded ? 'true' : null);

  // The head: the dot (written only when the state changes: paintStatusDot always writes its class), the words, the clock.
  if (last.state !== c.state) {
    last.state = c.state;
    const m = dotOf(c.state);
    if (m) paintStatusDot(p.dot, m);
    else p.dot.className = 'status-dot';
  }
  setText(p.word, c.word || '');
  setAttr(p.word, 'data-tone', Object.hasOwn(WORD_TONE, c.state) ? WORD_TONE[c.state] : null);
  setText(p.sub, c.sub ? ` · ${c.sub}` : '');
  setHidden(p.sub, !c.sub);
  const ended = !!c.result || ENDED.has(c.state);
  setText(p.time, clockWords(c.clock, { now, ended }));
  setHidden(p.time, !c.clock);

  // The line: its painter installs no observer when it is given a width, and `narrow` then holds.
  const width = Number.isFinite(o.width) ? o.width : 0;
  if (last.line !== c.line || last.width !== width) {
    last.line = c.line;
    last.width = width;
    paintRunLine(p.line, c.line || null, { width, narrow: true });
  }

  // The checks of a pull request.
  const strip = Array.isArray(c.strip) && c.strip.length ? c.strip : null;
  setHidden(p.strip, !strip);
  if (strip) {
    while (p.cells.children.length > strip.length) p.cells.lastElementChild.remove();
    while (p.cells.children.length < strip.length) make(doc, 'span', 'chat-cell', p.cells);
    strip.forEach((s, i) => setAttr(p.cells.children[i], 'data-state', s));
    setAttr(p.cells, 'aria-label', `${strip.filter((s) => s === 'done').length} of ${strip.length} checks passed`);
    setAttr(p.cells, 'role', 'img');
  }

  paintWait(doc, p, c.wait || null, last);
  paintAgents(p, c, { now }, folded);
  setText(p.more, c.more || '');
  setHidden(p.more, folded || !c.more);

  const file = c.file && typeof c.file === 'object' && c.file.path ? c.file : null;
  setHidden(p.file, folded || !file);
  if (file) {
    setText(p.fileName, `Open ${file.name}`);
    setText(p.fileMore, file.more > 0 ? `+${file.more}` : '');
    setHidden(p.fileMore, !(file.more > 0));
  }

  paintResult(p, c.result || null);
  const sum = folded && typeof o.sum === 'string' ? o.sum : '';
  setText(p.sum, sum);
  setHidden(p.sum, !sum);
  return el;
}
