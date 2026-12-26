import { paintStatusDot, DONE_CHECK } from '../status-dot.mjs';
import { icon } from '../icons.mjs';
import { setText, setAttr, setHidden } from '../dom.mjs';
import { paintRunLine } from '../run-line.mjs';
import { RUN_STATES } from '../../../src/shared/run-model.mjs';
import { MINUS, grouped } from './widget-pieces.mjs';
import { splitBranchTail } from '../../../src/shared/run-card-words.mjs';

const AGENT_ROWS = 2;
const ENDED = new Set(['ready', 'done', 'in-review', 'merged', 'failed', 'stopped']);
const ENDED_WELL = new Set(['ready', 'done', 'in-review', 'merged']);
const WORD_TONE = Object.freeze({ 'needs-you': 'ask', ready: 'done', done: 'done', 'in-review': 'done', merged: 'done', failed: 'failed' });
const ADVANCED_ACTS = new Set(['create-pr', 'fix-conflicts']);
const SPLIT_REST = /^(into|at|with) /;

const cards = new WeakMap();
let idSeq = 0;

function make(doc, tag, cls, parent) {
  const n = doc.createElement(tag);
  if (cls) n.className = cls;
  if (parent) parent.append(n);
  return n;
}
function setClass(n, cls, on) {
  if (n.classList.contains(cls) !== !!on) n.classList.toggle(cls, !!on);
}

const pad = (n) => String(n).padStart(2, '0');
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

function dotOf(state) {
  if (ENDED_WELL.has(state)) return { ...DONE_CHECK, state };
  return Object.hasOwn(RUN_STATES, state) ? { ...RUN_STATES[state], state } : null;
}
const shortWord = (state) => (state === 'done' ? 'Done' : Object.hasOwn(RUN_STATES, state) ? RUN_STATES[state].word : '');

function build(doc) {
  const el = make(doc, 'section', 'chat-run-card');
  const top = make(doc, 'div', 'chat-run-top', el);
  const h = make(doc, 'h3', 'chat-run-title', top);
  const fold = make(doc, 'button', 'chat-run-fold', h);
  fold.type = 'button';
  const mark = make(doc, 'span', 'chat-run-mark', fold);
  mark.setAttribute('aria-hidden', 'true');
  const dot = make(doc, 'span', 'status-dot', mark);
  const name = make(doc, 'span', 'chat-run-name', fold);
  const short = make(doc, 'span', 'chat-run-short', fold);
  short.id = `crc-${++idSeq}-s`;
  fold.setAttribute('aria-describedby', short.id);
  const hides = make(doc, 'span', 'chat-run-hides', fold);
  hides.setAttribute('aria-hidden', 'true');
  fold.append(icon(doc, 'chevron-down', 14, 'ic chat-run-chev'));
  const time = make(doc, 'span', 'chat-run-time', top);
  const stateLine = make(doc, 'p', 'chat-run-state', el);
  const word = make(doc, 'span', 'chat-run-word', stateLine);
  const sub = make(doc, 'span', 'chat-run-sub', stateLine);
  const change = make(doc, 'p', 'chat-run-change', el);
  change.setAttribute('role', 'img');
  const wait = make(doc, 'div', 'chat-run-wait', el);
  const waitDot = make(doc, 'span', 'chat-run-wait-dot', wait);
  waitDot.setAttribute('aria-hidden', 'true');
  const waitWords = make(doc, 'div', 'chat-run-wait-words', wait);
  const waitTitle = make(doc, 'b', 'chat-run-wait-title', waitWords);
  const waitText = make(doc, 'span', 'chat-run-wait-text', waitWords);
  const line = make(doc, 'div', 'chat-run-line', el);
  const strip = make(doc, 'div', 'chat-run-strip', el);
  const cells = make(doc, 'div', 'chat-cells', strip);
  const stripNote = make(doc, 'div', 'chat-run-strip-note', strip);
  const foot = make(doc, 'div', 'chat-run-foot', el);
  const agents = [];
  for (let i = 0; i < AGENT_ROWS; i += 1) {
    const row = make(doc, 'div', 'chat-run-agent', foot);
    const pip = make(doc, 'span', 'chat-run-agent-dot', row);
    pip.setAttribute('aria-hidden', 'true');
    const words = make(doc, 'span', 'chat-run-agent-words', row);
    const nm = make(doc, 'b', 'chat-run-agent-name', words);
    const doing = make(doc, 'span', 'chat-run-agent-doing', words);
    agents.push({ row, name: nm, doing });
  }
  const more = make(doc, 'div', 'chat-run-more', foot);
  const file = make(doc, 'button', 'row-btn chat-run-file', foot);
  file.type = 'button';
  file.append(icon(doc, 'file', 15, 'ic chat-run-file-ic'));
  const fileName = make(doc, 'span', 'chat-run-file-name', file);
  const fileHead = make(doc, 'span', 'chat-run-file-head', fileName);
  const fileTail = make(doc, 'span', 'chat-run-file-tail', fileName);
  const fileMore = make(doc, 'span', 'chat-run-file-more', file);
  file.append(icon(doc, 'chevron', 14, 'ic chat-run-file-go'));
  const acts = make(doc, 'div', 'chat-run-acts', foot);
  const actOpen = make(doc, 'button', 'btn btn-pill btn-soft chat-run-act chat-run-act-open', acts);
  actOpen.type = 'button';
  actOpen.textContent = 'Open';
  const actMain = make(doc, 'button', 'btn btn-primary btn-pill btn-accent chat-run-act chat-run-act-main', acts);
  actMain.type = 'button';
  const actLabel = make(doc, 'span', 'chat-run-act-label', actMain);
  const actGo = make(doc, 'span', 'chat-run-act-go', actMain);
  actGo.setAttribute('aria-hidden', 'true');
  actGo.append(icon(doc, 'arrow-up', 14));
  const actLink = make(doc, 'a', 'btn btn-pill btn-soft chat-run-act chat-run-act-link', acts);
  actLink.target = '_blank';
  actLink.rel = 'noopener noreferrer';
  const actLinkLabel = make(doc, 'span', 'chat-run-act-label', actLink);
  actLink.append(icon(doc, 'external', 14));
  return {
    el,
    parts: { fold, mark, dot, name, short, hides, time, stateLine, word, sub, change, line, strip, cells, stripNote, wait, waitDot, waitTitle,
      waitText, foot, agents, more, file, fileName, fileHead, fileTail, fileMore, acts, actOpen, actMain, actLabel, actGo, actLink,
      actLinkLabel },
  };
}

function call(el, name, ...args) {
  const st = cards.get(el);
  const fn = st && st.handlers && st.handlers[name];
  if (typeof fn === 'function') fn(...args);
}

function actHandler(id) {
  if (id === 'answer') return 'answer';
  if (id === 'resume') return 'resume';
  if (id === 'create-pr') return 'createPr';
  return 'open';
}

function actOf(card) {
  const w = card && card.wait && card.wait.act;
  if (w) return w;
  return (card && card.result && card.result.act) || null;
}

function listen(el, p) {
  p.fold.addEventListener('click', () => call(el, 'fold'));
  p.actMain.addEventListener('click', () => {
    const st = cards.get(el);
    const act = st ? actOf(st.card) : null;
    if (act) call(el, actHandler(act.id));
  });
  p.actOpen.addEventListener('click', () => call(el, 'open'));
  p.actLink.addEventListener('click', (ev) => {
    const st = cards.get(el);
    if (!st || typeof st.handlers.viewPr !== 'function') return;
    ev.preventDefault();
    st.handlers.viewPr(p.actLink.getAttribute('href') || '');
  });
  p.file.addEventListener('click', () => {
    const st = cards.get(el);
    const f = st && st.card && st.card.file;
    if (!f) return;
    if (Array.isArray(f.list) && f.list.length) call(el, 'openFile', f.path, f.list);
    else call(el, 'openFile', f.path);
  });
}

function paintWait(doc, p, wait, last, note) {
  setHidden(p.wait, !wait || note);
  if (!wait) return;
  setAttr(p.waitDot, 'data-kind', wait.kind);
  const glyph = wait.kind === 'ask' ? 'text:?' : wait.kind === 'failed' ? 'text:!' : wait.kind === 'pause' ? 'icon:pause' : 'icon:schedule';
  if (last.glyph !== glyph) {
    last.glyph = glyph;
    if (glyph.startsWith('text:')) p.waitDot.textContent = glyph.slice(5);
    else p.waitDot.replaceChildren(icon(doc, glyph.slice(5), 12));
  }
  setText(p.waitTitle, wait.title);
  setText(p.waitText, wait.text);
  if (typeof wait.tip === 'string' && wait.tip) p.waitText.title = wait.tip; else p.waitText.removeAttribute('title');
  setHidden(p.waitText, !wait.text);
}

export function stateWords(card) {
  const c = card && typeof card === 'object' ? card : {};
  const short = typeof c.short === 'string' && c.short ? c.short : shortWord(c.state);
  const w = String(c.word || '');
  let word = w;
  let rest = '';
  if (c.state === 'needs-you' && c.wait && c.wait.kind === 'ask' && short) {
    word = short;
  } else if (short && w.startsWith(`${short} `) && SPLIT_REST.test(w.slice(short.length + 1))) {
    word = short;
    rest = w.slice(short.length + 1);
  }
  const prRef = typeof c.prRef === 'string' ? c.prRef : '';
  const sub = typeof c.sub === 'string' ? c.sub : '';
  const subPart = prRef && sub === prRef ? '' : sub;
  const detail = [rest, subPart].filter(Boolean).join(', ');
  const ch = c.changes && typeof c.changes === 'object' && Number.isFinite(c.changes.files) && c.changes.files > 0 ? c.changes : null;
  let change = '';
  let changeLabel = '';
  if (ch) {
    const n = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
    const [files, added, removed] = [ch.files, n(ch.added), n(ch.removed)];
    const fileWord = `${grouped(files)} ${files === 1 ? 'file' : 'files'}`;
    change = `${fileWord} \u00b7 +${grouped(added)} ${MINUS}${grouped(removed)}`;
    changeLabel = `${fileWord} changed, ${grouped(added)} ${added === 1 ? 'line' : 'lines'} added, ${grouped(removed)} removed`;
  }
  return {
    word,
    detail,
    facts: [prRef, change].filter(Boolean).join(' \u00b7 '),
    factsLabel: [prRef, changeLabel].filter(Boolean).join(', '),
  };
}

function paintAgents(p, card) {
  const list = Array.isArray(card.agents) ? card.agents : [];
  p.agents.forEach((a, i) => {
    const ag = list[i] || null;
    setHidden(a.row, !ag);
    if (!ag) return;
    setClass(a.row, 'is-idle', !!ag.idle);
    setText(a.name, ag.name);
    setText(a.doing, ag.doing ? ` ${ag.doing}` : '');
  });
}

function paintActs(p, card) {
  const act = actOf(card);
  setHidden(p.acts, !act);
  if (!act) return;
  const isLink = act.id === 'view-pr' && typeof act.href === 'string' && !!act.href;
  const isOpen = !isLink && act.id === 'open';
  const isMain = !isLink && !isOpen;
  const advanced = isMain && ADVANCED_ACTS.has(act.id);
  setAttr(p.acts, 'data-act', isLink ? 'view-pr' : String(act.id || ''));
  setHidden(p.actLink, !isLink);
  if (isLink) {
    setAttr(p.actLink, 'href', act.href);
    setText(p.actLinkLabel, act.label);
  }
  setHidden(p.actMain, !isMain);
  if (isMain) setText(p.actLabel, act.label);
  setAttr(p.actMain, 'data-min-level', advanced ? 'advanced' : null);
  setHidden(p.actGo, !(isMain && act.id === 'answer'));
  setHidden(p.actOpen, !(isOpen || advanced));
}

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
  const title = typeof o.title === 'string' ? o.title : '';
  const hides = Number.isInteger(o.hides) && o.hides > 0 ? o.hides : 0;
  const empty = !c.state && !c.word;
  const small = folded || empty;
  st.card = c;
  st.handlers = handlers && typeof handlers === 'object' ? handlers : {};
  const p = st.parts;
  const last = st.last;

  setAttr(el, 'aria-label', title || c.word || 'Run');
  setAttr(el, 'data-state', c.state || '');
  setAttr(el, 'data-folded', folded ? 'true' : null);
  setAttr(el, 'data-empty', empty ? 'true' : null);

  setText(p.name, title || 'Run');
  setAttr(p.name, 'title', title || 'Run');
  setAttr(p.fold, 'aria-expanded', String(!folded));
  const tail = hides ? ` and its ${hides} ${hides === 1 ? 'card' : 'cards'}` : '';
  setAttr(p.fold, 'aria-label', `${folded ? 'Unfold' : 'Fold'} ${title || 'run'}${tail}`);
  setText(p.hides, hides ? `+${hides}` : '');
  setHidden(p.hides, !folded || !hides);
  if (last.state !== c.state) {
    last.state = c.state;
    const m = dotOf(c.state);
    if (m) paintStatusDot(p.dot, m);
    else p.dot.className = 'status-dot';
  }
  setHidden(p.mark, !folded || !dotOf(c.state));
  const short = typeof c.short === 'string' && c.short ? c.short : shortWord(c.state);
  setText(p.short, short);
  setAttr(p.short, 'data-tone', Object.hasOwn(WORD_TONE, c.state) ? WORD_TONE[c.state] : null);
  setHidden(p.short, !folded || !short);
  const ended = !!c.result || ENDED.has(c.state);
  setText(p.time, clockWords(c.clock, { now, ended }));
  setHidden(p.time, small || !c.clock);

  const words = stateWords(c);
  setText(p.word, words.word);
  setAttr(p.word, 'data-tone', Object.hasOwn(WORD_TONE, c.state) ? WORD_TONE[c.state] : null);
  setHidden(p.word, !words.word);
  setText(p.sub, words.detail);
  setHidden(p.sub, !words.detail);
  setHidden(p.stateLine, small || !(words.word || words.detail));
  setText(p.change, words.facts);
  if (words.facts) setAttr(p.change, 'aria-label', words.factsLabel);
  setHidden(p.change, small || !words.facts);

  const width = Number.isFinite(o.width) ? o.width : 0;
  if (last.line !== c.line || last.width !== width) {
    last.line = c.line;
    last.width = width;
    paintRunLine(p.line, c.line || null, { width, narrow: true });
  }
  const noLine = !c.line || !Array.isArray(c.line.steps) || !c.line.steps.length;
  setHidden(p.line, small || noLine);

  const strip = Array.isArray(c.strip) && c.strip.length ? c.strip : null;
  const wait = c.wait || null;
  setHidden(p.strip, small || !strip);
  if (strip) {
    while (p.cells.children.length > strip.length) p.cells.lastElementChild.remove();
    while (p.cells.children.length < strip.length) make(doc, 'span', 'chat-cell', p.cells);
    strip.forEach((s, i) => setAttr(p.cells.children[i], 'data-state', s));
    setAttr(p.cells, 'aria-label', `${strip.filter((s) => s === 'done').length} of ${strip.length} checks passed`);
    setAttr(p.cells, 'role', 'img');
    setText(p.stripNote, wait ? [wait.title, wait.text].filter(Boolean).join(' · ') : '');
  }

  paintWait(doc, p, small ? null : wait, last, !!strip);
  paintAgents(p, c);
  setText(p.more, c.more || '');
  setHidden(p.more, !c.more);

  const file = c.file && typeof c.file === 'object' && c.file.path ? c.file : null;
  setHidden(p.file, !file);
  if (file) {
    const [head, tail] = splitBranchTail(file.name);
    setText(p.fileHead, head);
    setText(p.fileTail, tail);
    setAttr(p.fileName, 'title', String(file.name ?? ''));
    setAttr(p.file, 'aria-label', `Open ${file.name}`);
    setText(p.fileMore, file.more > 0 ? `+${file.more}` : '');
    setHidden(p.fileMore, !(file.more > 0));
  }

  paintActs(p, c);
  setHidden(p.foot, small);
  return el;
}
