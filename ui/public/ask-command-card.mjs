import { paintStatusDot } from './status-dot.mjs';
import { RUN_STATES } from '../../src/shared/run-model.mjs';
import { button, h } from './dom.mjs';
import { iconSvg, icon } from './icons.mjs';
import { copyButton, copyFromButton } from './copy-button.mjs';
import { fmtCmdDur, elapsedMs, isFailed, groupHeadParts, groupOpen } from './ask-command-group.mjs';
export { isFailed };

export const COMMAND_CARD_TYPE = 'command';

export function pillOf(v) {
  if (!v || v.status === 'running') return { text: 'running', family: 'peach' };
  if (v.status === 'stopped') return { text: v.stoppedBy === 'ask:cap' ? 'stopped (30-min cap)' : 'stopped', family: 'amber' };
  if (v.status === 'interrupted') return { text: 'interrupted', family: 'amber' };
  if (v.exitCode == null) return { text: 'ended', family: 'amber' };
  return { text: `exit ${v.exitCode}`, family: v.exitCode === 0 ? 'green' : 'red' };
}

function outputLabel(v) {
  const n = String(v.tail).replace(/\n+$/, '').split('\n').length;
  return `Output · ${v.truncated ? 'last ' : ''}${n} line${n === 1 ? '' : 's'}`;
}

const DONE_DOT = Object.freeze({ state: 'done', word: 'Done', dot: 'green', pulse: false, symbol: null });
const ENDED_DOT = Object.freeze({ ...RUN_STATES.stopped, state: 'ended', word: 'Ended' });

export function dotOf(v) {
  if (!v || v.status === 'running') return { ...RUN_STATES.working, state: 'working' };
  if (v.status === 'stopped' || v.status === 'interrupted') return { ...RUN_STATES.stopped, state: 'stopped' };
  if (v.exitCode == null) return ENDED_DOT;
  return v.exitCode === 0 ? DONE_DOT : { ...RUN_STATES.failed, state: 'failed' };
}

export function metaOf(v, now = Date.now()) {
  const dur = fmtCmdDur(elapsedMs(v, now));
  if (!v || v.status === 'running' || (v.status === 'done' && v.exitCode === 0)) return dur;
  return `${pillOf(v).text} · ${dur}`;
}

const OPS = ['&&', '||', '|', ';'];

export function commandTokens(cmd) {
  const s = String(cmd || '');
  const out = [];
  const push = (t, text) => {
    const last = out[out.length - 1];
    if (t === 'text' && last && last.t === 'text') last.s += text; else out.push({ t, s: text });
  };
  let i = 0;
  let head = true;
  while (i < s.length) {
    const c = s[i];
    if (c === ' ' || c === '\t' || c === '\n') {
      if (c === '\n' && s[i - 1] !== '\\') head = true;
      push('text', c); i += 1; continue;
    }
    const op = OPS.find((o) => s.startsWith(o, i));
    if (op) { push('op', op); i += op.length; head = true; continue; }
    let j = i;
    while (j < s.length && !/[\s|;]/.test(s[j]) && !s.startsWith('&&', j)) {
      if (s[j] === '"' || s[j] === "'") {
        const q = s[j];
        j += 1;
        while (j < s.length && s[j] !== q) j += s[j] === '\\' && q === '"' ? 2 : 1;
      }
      j += 1;
    }
    j = Math.min(j, s.length);
    const word = s.slice(i, j);
    const t = word[0] === '"' || word[0] === "'" ? 'str' : head ? 'cmd' : /^--?[^-\s]/.test(word) ? 'flag' : 'text';
    push(t, word);
    head = false;
    i = j;
  }
  return out;
}

// Why: Set as HTML, a command with <img onerror> in quotes would run code in the page.
export function commandSpans(doc, cmd) {
  return commandTokens(cmd).map((k) => (k.t === 'text' ? doc.createTextNode(k.s) : h(doc, 'span', `ask-cmd-tk-${k.t}`, k.s)));
}

function cardCopyButton(doc, read, name) {
  const btn = copyButton(doc, { name, cls: 'ask-cmd-copy' });
  btn.addEventListener('click', () => { void copyFromButton(btn, read()); });
  return btn;
}

const SHELL_CLOSED = 'This command\'s shell has closed (it was idle, or Worca restarted). Its output stays here.';
function showOrSayClosed(control, show, relabel = () => {}) {
  Promise.resolve(show()).then((shown) => {
    if (shown !== false) return;
    control.disabled = true;
    control.title = SHELL_CLOSED;
    relabel();
  }, () => {});
}

function stopButton(doc, label, onClick) {
  return button(doc, null, { size: 'sm', variant: 'quiet', cls: 'btn-icon ask-cmd-stop', icon: icon(doc, 'stop-square', 14),
    title: label, label, onClick: (e) => { e.currentTarget.disabled = true; onClick(); } });
}

export function longCommand(cmd) {
  const s = String(cmd || '');
  return s.split('\n').length > 3 || s.length > 180;
}

export function createCommandCard({ doc, card, onStop, onShow = () => {}, expanded = false, onToggle = () => {},
  keepInPlace = (control, change) => change(), summarise = false, rowOpen, onRowToggle = () => {}, now = () => Date.now(), onTick = () => {} }) {
  if (summarise) return createCommandRow({ doc, card, onStop, onShow, keepInPlace, rowOpen, onRowToggle, now, onTick });
  const el = h(doc, 'div', 'ask-card ask-cmd');
  el.dataset.blockId = card.blockId;
  const head = h(doc, 'div', 'ask-cmd-head');
  const pill = h(doc, 'span', 'ask-cmd-pill st-peach', 'running');
  const stop = stopButton(doc, 'Stop this command', () => onStop(card.sessionId));
  const folder = h(doc, 'button', 'ask-cmd-folder', card.folder || '');
  folder.type = 'button';
  folder.title = 'Show in the terminal';
  folder.addEventListener('click', () => showOrSayClosed(folder, () => onShow(card.sessionId)));
  head.append(h(doc, 'span', 'ask-cmd-kicker', 'Command'), pill, folder, h(doc, 'span', 'ask-rc-spacer'), stop);
  const line = h(doc, 'div', 'ask-cmd-line', `$ ${card.command}`);
  const more = h(doc, 'button', 'btn btn-sm btn-quiet ask-cmd-more', 'Show all');
  more.type = 'button';
  more.hidden = !longCommand(card.command);
  more.setAttribute('aria-expanded', 'false');
  more.addEventListener('click', () => keepInPlace(more, () => {
    const opened = line.classList.toggle('is-open');
    more.textContent = opened ? 'Show less' : 'Show all';
    more.setAttribute('aria-expanded', String(opened));
  }));
  const warning = h(doc, 'div', 'ask-cmd-warning', card.warning || '');
  warning.hidden = !card.warning;
  const toggle = h(doc, 'button', 'ask-cmd-toggle');
  toggle.type = 'button';
  toggle.hidden = true;
  const chev = h(doc, 'span', 'ask-cmd-chev', '›');
  chev.setAttribute('aria-hidden', 'true');
  const toggleLabel = h(doc, 'span', 'ask-cmd-toggle-label', '');
  toggle.append(chev, toggleLabel);
  const out = h(doc, 'pre', 'ask-cmd-out');
  out.hidden = true;
  el.append(head, line, more, warning, toggle, out);
  let view = null;
  let open = !!expanded;
  function paintOutput() {
    const has = !!out.textContent;
    toggle.hidden = !has;
    toggle.setAttribute('aria-expanded', String(open));
    out.hidden = !has || !open;
    if (!out.hidden) out.scrollTop = out.scrollHeight;
  }
  toggle.addEventListener('click', () => {
    keepInPlace(toggle, () => { open = !open; paintOutput(); });
    onToggle(open);
  });
  return {
    el,
    update(v) {
      view = v;
      const p = pillOf(v);
      pill.textContent = p.text;
      pill.className = `ask-cmd-pill st-${p.family}`;
      const live = !v || v.status === 'running';
      stop.hidden = !live;
      if (!live) stop.disabled = false;
      out.textContent = v && v.tail ? v.tail : '';
      toggleLabel.textContent = out.textContent ? outputLabel(v) : '';
      paintOutput();
      el.classList.toggle('is-live', live);
    },
    get view() { return view; },
    destroy() { el.remove(); },
  };
}

function createCommandRow({ doc, card, onStop, onShow, keepInPlace, rowOpen, onRowToggle, now, onTick }) {
  const el = h(doc, 'div', 'ask-card ask-cmd is-sum');
  el.dataset.blockId = card.blockId;
  const row = h(doc, 'div', 'ask-cmd-row');
  const btn = h(doc, 'button', 'ask-cmd-row-btn');
  btn.type = 'button';
  const dot = h(doc, 'span');
  const sum = h(doc, 'span', `ask-cmd-sum${card.summary ? '' : ' is-raw'}`, card.summary || card.command);
  sum.title = card.command;
  const meta = h(doc, 'span', 'ask-cmd-meta', '');
  btn.append(dot, sum, meta);
  const stop = stopButton(doc, 'Stop this command', () => onStop(card.sessionId));
  const chev = h(doc, 'span', 'ask-cmd-chev', '›');
  chev.setAttribute('aria-hidden', 'true');
  row.append(btn, stop, chev);
  const detail = h(doc, 'div', 'ask-cmd-detail');
  const cmdBox = h(doc, 'div', 'ask-cmd-cmd');
  const code = h(doc, 'code', 'ask-cmd-code');
  code.append(h(doc, 'span', 'ask-cmd-dollar', '$ '), ...commandSpans(doc, card.command));
  cmdBox.append(code, cardCopyButton(doc, () => card.command, 'Copy command'));
  const where = h(doc, 'div', 'ask-cmd-ctx');
  const dir = h(doc, 'span', 'ask-cmd-dir', card.folder || '');
  dir.hidden = !card.folder;
  const show = h(doc, 'button', 'btn btn-sm btn-quiet ask-cmd-show');
  show.type = 'button';
  show.insertAdjacentHTML('beforeend', iconSvg('terminal', 14));
  const showLabel = h(doc, 'span', null, 'Show in terminal');
  show.append(showLabel);
  show.addEventListener('click', () => showOrSayClosed(show, () => onShow(card.sessionId), () => { showLabel.textContent = 'Shell closed'; }));
  where.append(dir, h(doc, 'span', 'ask-rc-spacer'), show);
  const out = h(doc, 'pre', 'ask-cmd-out');
  const outBox = h(doc, 'div', 'ask-cmd-outbox');
  outBox.hidden = true;
  const outHead = h(doc, 'div', 'ask-cmd-outhead');
  const outLabel = h(doc, 'span', 'ask-cmd-outlabel', '');
  outHead.append(outLabel, h(doc, 'span', 'ask-rc-spacer'), cardCopyButton(doc, () => out.textContent, 'Copy output'));
  outBox.append(outHead, out);
  detail.append(cmdBox, where, outBox);
  const warning = h(doc, 'div', 'ask-cmd-warning', card.warning || '');
  warning.hidden = !card.warning;
  el.append(row, detail, warning);

  let view = null;
  let rowIsOpen = rowOpen === true;
  let stick = true;
  const win = doc.defaultView;
  let ticker = null;
  const given = !!card.summary;
  let text = card.summary || card.command;
  function paintDot(v) {
    const m = dotOf(v);
    paintStatusDot(dot, m);
    dot.removeAttribute('role'); dot.removeAttribute('aria-label'); dot.setAttribute('aria-hidden', 'true');
    return m;
  }
  function paintMeta() {
    const m = dotOf(view);
    meta.textContent = metaOf(view, now());
    btn.setAttribute('aria-label', `${m.word}: ${text}, ${meta.textContent}`);
  }
  function setTicker(live) {
    if (live && !ticker && win) ticker = win.setInterval(() => { paintMeta(); onTick(); }, 1000);
    if (!live && ticker) { win.clearInterval(ticker); ticker = null; }
  }
  function paint() {
    detail.hidden = !rowIsOpen;
    btn.setAttribute('aria-expanded', String(rowIsOpen));
    el.classList.toggle('is-open', rowIsOpen);
    outBox.hidden = !out.textContent;
    if (rowIsOpen && stick) out.scrollTop = out.scrollHeight;
  }
  out.addEventListener('scroll', () => { stick = out.scrollHeight - out.scrollTop - out.clientHeight < 8; });
  row.addEventListener('click', (e) => {
    if (e.target.closest('.ask-cmd-stop')) return;
    keepInPlace(row, () => { rowIsOpen = !rowIsOpen; paint(); });
    onRowToggle(rowIsOpen);
  });
  paintDot(null);
  paintMeta();
  paint();
  return {
    el,
    update(v) {
      view = v;
      paintDot(v);
      paintMeta();
      const live = !v || v.status === 'running';
      setTicker(!!v && live);
      stop.hidden = !live;
      if (!live) stop.disabled = false;
      const top = out.scrollTop;
      out.textContent = v && v.tail ? v.tail : '';
      outLabel.textContent = out.textContent ? outputLabel(v) : '';
      if (!stick) out.scrollTop = top;
      el.classList.toggle('is-live', live);
      el.classList.toggle('is-failed', isFailed(v));
      paint();
    },
    setSummary(s) {
      const line = typeof s === 'string' ? s.trim() : '';
      if (!line || given) return;
      text = line;
      sum.textContent = line;
      sum.classList.remove('is-raw');
      paintMeta();
    },
    get view() { return view; },
    get text() { return text; },
    destroy() { setTicker(false); el.remove(); },
  };
}

let groupSeq = 0;

export function createCommandGroup({ doc, choice, onToggle = () => {}, onStop = () => {}, keepInPlace = (control, change) => change() }) {
  const el = h(doc, 'div', 'ask-cmd-group');
  const top = h(doc, 'div', 'ask-cmd-gtop');
  const head = h(doc, 'button', 'ask-cmd-ghead');
  head.type = 'button';
  const words = h(doc, 'span', 'ask-cmd-gwords');
  const chev = h(doc, 'span', 'ask-cmd-chev', '›');
  chev.setAttribute('aria-hidden', 'true');
  head.append(words, chev);
  const stop = stopButton(doc, 'Stop the running command', () => onStop());
  stop.hidden = true;
  top.append(head, stop);
  const body = h(doc, 'div', 'ask-cmd-gbody');
  groupSeq += 1;
  body.id = `ask-cmd-g${groupSeq}`;
  head.setAttribute('aria-controls', body.id);
  el.append(top, body);
  let chosen = choice === true || choice === false ? choice : undefined;
  let open = false;
  let running = false;
  function paint() {
    open = groupOpen(chosen);
    head.setAttribute('aria-expanded', String(open));
    body.hidden = !open;
    stop.hidden = !running || open;
  }
  head.addEventListener('click', () => {
    keepInPlace(head, () => { chosen = !open; paint(); });
    onToggle(chosen);
  });
  return {
    el,
    body,
    update(vs, { now = Date.now(), live = false, current = '' } = {}) {
      const p = groupHeadParts(vs, now, live, current);
      const parts = [doc.createTextNode(p.lead)];
      if (p.count) parts.push(doc.createTextNode(` · ${p.count}`));
      if (p.failed) parts.push(doc.createTextNode(' · '), h(doc, 'span', 'ask-cmd-gfail', `${p.failed} failed`));
      parts.push(doc.createTextNode(` · ${p.dur}`));
      words.replaceChildren(...parts);
      running = vs.some((v) => v && v.status === 'running');
      if (!running) stop.disabled = false;
      paint();
    },
    get open() { return open; },
  };
}
