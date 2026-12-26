import { registerChatCard } from './extensions.mjs';
import { paintStatusDot } from '../status-dot.mjs';
import { PROGRESS_CARD_TYPE, TERMINAL_RUN_STATUS } from '../ask-run-card.mjs';
import { modelInput } from './run-model-input.mjs';
import { createRunSource, progressIdent, runRefOf, adoptLink, RUN_REREAD_MS } from './run-source.mjs';
import { runModel, isFinishedState, RUN_STATES } from '../../../src/shared/run-model.mjs';
import { h } from '../dom.mjs';
import { isObj } from '../../../src/shared/is.mjs';

const SEQ_DOT = Object.freeze({ working: 'working', 'needs-you': 'needs-you', waiting: 'working', stopped: 'stopped', canceled: 'stopped', done: 'ready' });
const SEQ_FINAL = new Set(['done', 'canceled']);
const AT_WORK = ['working', 'needs-you', 'paused'];
const LIVE_STOP = new Set(['starting', 'running', 'pausing', 'paused']);
const ASKED_WORD = Object.freeze({ started: 'Started run', tracking: 'Tracking run' });
const SEQ_WORD = 'Started runs';
const END = Object.freeze({
  'needs-you': Object.freeze({ word: 'Needs you', tone: 'ask' }),
  paused: Object.freeze({ word: 'Paused', tone: 'quiet' }),
  failed: Object.freeze({ word: 'Failed', tone: 'failed' }),
  stopped: Object.freeze({ word: 'Stopped', tone: 'quiet' }),
  ready: Object.freeze({ word: 'Finished', tone: 'done' }),
  'in-review': Object.freeze({ word: 'Finished', tone: 'done' }),
  merged: Object.freeze({ word: 'Finished', tone: 'done' }),
});
const NO_END = Object.freeze({ word: '', tone: '' });
const NOT_FOUND = Object.freeze({ word: 'Not found', tone: 'quiet' });
const UNKNOWN_END = Object.freeze({ word: 'Finished', tone: 'quiet' });
const DONE_DOT = Object.freeze({ dot: 'check', pulse: false, symbol: null, icon: 'check' });

const str = (v) => (typeof v === 'string' ? v : '');

export function stopShows(s, status = '') {
  const st = str((s && s.status) || status);
  if (!st || st === 'interrupted') return false;
  if (s && s.source === 'live') return LIVE_STOP.has(st) || (!TERMINAL_RUN_STATUS.has(st) && !!s.pendingQuestion);
  return st === 'paused';
}

export function createRunLineRow({ doc, win = null, ctx = {}, controls = null, store = undefined, ident, link: firstLink = null,
  title = '', asked = 'started', poll = false, untilFinished = false, now = () => Date.now() }) {
  void win;
  const c = ctx || {};
  const runStore = store !== undefined ? store : (c.runStore || null);
  const id = { runId: null, pipelineId: null, sequenceId: null, projectKey: null, workspaceId: null, ...(ident || {}) };
  const seq = !!id.sequenceId;
  let name = String(title || id.title || '');
  let block = null;
  let link = isObj(firstLink) ? firstLink : null;
  let dead = false;
  let last = null;
  let lastModel = null;
  let view = null;
  let seqReading = false;
  let seqAgain = false;
  let seqDueAt = 0;
  let member = null;
  const said = seq ? SEQ_WORD : ASKED_WORD[asked] || ASKED_WORD.started;

  const make = (tag, cls, text) => h(doc, tag, cls, text);
  const el = make('p', 'rpc-line rpc-anchor');
  el.dataset.line = 'started';
  const mark = make('span', 'status-dot');
  mark.setAttribute('aria-hidden', 'true');
  const word = make('span', 'rpc-line-word', said);
  const titleEl = make('span', 'rpc-line-title');
  const end = make('span', 'rpc-line-end');
  end.hidden = true;
  const stop = make('button', 'link-btn rpc-line-stop', 'Stop');
  stop.type = 'button';
  stop.hidden = true;
  let act;
  if (seq) {
    act = make('a', 'link-btn rpc-line-act', 'View runs');
    act.href = `#group/${encodeURIComponent(id.sequenceId)}`;
  } else {
    act = make('button', 'link-btn rpc-line-act', 'View run');
    act.type = 'button';
    act.addEventListener('click', pressView);
  }
  stop.addEventListener('click', pressStop);
  el.replaceChildren(mark, word, titleEl, end, stop, act);

  if (!seq) adoptLink(id, link);
  const source = seq ? null : createRunSource({ store: runStore, fetch: c.fetch, reads: c.runReads, ident: id, now, onChange: () => paint() });

  function ownRun(runId) {
    if (!runId) return true;
    if (runId === id.runId) return true;
    const s = last;
    if ((s && s.runId === runId) || (link && link.runId === runId)) return true;
    const fresh = id.pipelineId && runStore && typeof runStore.get === 'function' ? runStore.get(runId) : null;
    return !!(fresh && fresh.pipelineId === id.pipelineId);
  }
  function modelOf(s) {
    return runModel(modelInput(s, String(s.status || ''), null, doc), { now: now() });
  }
  function linkEnded() {
    return !!(link && link.status && TERMINAL_RUN_STATUS.has(String(link.status)));
  }
  function endOf(model) {
    if (model.prUnknown) return UNKNOWN_END;
    return Object.hasOwn(END, model.state) ? END[model.state] : NO_END;
  }
  function paintRun() {
    const fresh = source.snap();
    const s = fresh || last;
    const failed = block && block.state === 'failed' && block.error ? `Run failed: ${block.error}` : '';
    if (!s && source.gone && linkEnded()) {
      paintDot(runModel({ status: 'stopped' }));
      el.dataset.state = 'stopped';
      delete el.dataset.prUnknown;
      setWords(NOT_FOUND, failed);
      stop.hidden = true;
      act.hidden = true;
      lastModel = null;
      return;
    }
    act.hidden = false;
    if (!s) {
      const shown = runModel({ status: str(link && link.status) || 'starting' });
      paintDot(shown);
      el.dataset.state = shown.state;
      delete el.dataset.prUnknown;
      setWords(endOf(shown), failed);
      stop.hidden = true;
      lastModel = null;
      return;
    }
    if (fresh) last = fresh;
    const model = modelOf(s);
    lastModel = model;
    paintDot(model);
    el.dataset.state = model.state;
    if (model.prUnknown) el.dataset.prUnknown = 'true'; else delete el.dataset.prUnknown;
    setWords(endOf(model), failed);
    stop.hidden = !(controls && typeof controls.stop === 'function') || !stopShows(s);
    if (s.terminal) source.settle();
  }

  function partsOf(v) {
    const members = (Array.isArray(v.members) ? v.members : []).filter(isObj)
      .sort((a, b) => (Number(a.position) || 0) - (Number(b.position) || 0));
    let cur = null;
    for (const w of AT_WORK) { cur = members.find((m) => m.state === w && str(m.run)) || null; if (cur) break; }
    return { members, cur };
  }
  function memberRun(runId) {
    const runs = view && Array.isArray(view.members) ? view.members.map((m) => m && m.run).filter(Boolean) : [];
    if (!runId || !runs.length) return false;
    if (runs.includes(runId)) return true;
    const s = runStore && typeof runStore.get === 'function' ? runStore.get(runId) : null;
    return !!(s && s.pipelineId && runs.includes(s.pipelineId));
  }
  async function readSequence() {
    const sid = id.sequenceId;
    if (dead || !sid || typeof c.readSequence !== 'function') return;
    if (seqReading) { seqAgain = true; return; }
    seqReading = true;
    let v = null;
    try { v = await c.readSequence(sid); } catch { v = null; }
    seqReading = false;
    seqDueAt = now() + RUN_REREAD_MS;
    if (dead) return;
    if (isObj(v) && (!v.id || v.id === sid)) view = v;
    paint();
    if (seqAgain) { seqAgain = false; readSequence(); }
  }
  function memberSource(m) {
    const run = m ? str(m.run) : '';
    if (member && member.run === run) return member.src;
    if (member) member.src.destroy();
    member = null;
    if (!run) return null;
    const src = createRunSource({ store: runStore, fetch: c.fetch, reads: c.runReads, ident: { runId: null, pipelineId: run }, now, onChange: () => paint() });
    member = { run, src };
    if (!src.snap()) src.read();
    return src;
  }
  function paintSequence() {
    const v = view;
    const state = v ? str(v.state) : '';
    const key = state ? (SEQ_DOT[state] || 'working') : 'starting';
    paintDot({ state: key, ...RUN_STATES[key] });
    el.dataset.state = state || 'starting';
    delete el.dataset.prUnknown;
    act.hidden = false;
    if (!v) {
      setWords(NO_END, '');
      stop.hidden = true;
      return;
    }
    const { cur } = partsOf(v);
    const src = SEQ_FINAL.has(state) ? memberSource(null) : memberSource(cur);
    const ms = src ? src.snap() : null;
    setWords(Object.hasOwn(END, key) ? END[key] : NO_END, '');
    const memberStatus = cur && cur.state === 'paused' ? 'paused' : '';
    stop.hidden = !(controls && typeof controls.stop === 'function') || !cur || !stopShows(ms, ms ? '' : memberStatus);
  }

  function paintDot(m) {
    const done = isFinishedState(m.state) && !m.prUnknown;
    paintStatusDot(mark, done ? { ...m, ...DONE_DOT } : { ...m, symbol: null });
  }
  function setWords(e, why) {
    const tail = why || e.word;
    const text = tail ? `${said} · ${tail}` : said;
    if (el.dataset.text !== text) el.dataset.text = text;
    if (word.textContent !== said) word.textContent = said;
    if (titleEl.textContent !== name) titleEl.textContent = name;
    if (end.textContent !== tail) end.textContent = tail;
    const tone = why ? 'failed' : e.tone;
    if (end.dataset.tone !== tone) end.dataset.tone = tone;
    end.hidden = !tail;
  }
  function stamp() {
    const d = el.dataset;
    if (seq) { if (d.sequence !== id.sequenceId) d.sequence = id.sequenceId; return; }
    const pid = id.pipelineId || '';
    const live = id.runId || '';
    if (pid) { if (d.run !== pid) d.run = pid; } else delete d.run;
    if (live) { if (d.liveRun !== live) d.liveRun = live; } else delete d.liveRun;
  }
  function paint() {
    if (dead) return;
    if (seq) paintSequence(); else paintRun();
    stamp();
  }
  function finished() {
    return seq ? !!(view && SEQ_FINAL.has(str(view.state))) : !!(lastModel && isFinishedState(lastModel.state));
  }
  function readDue() {
    if (finished()) return;
    if (seq) {
      if (seqReading || now() < seqDueAt) return;
      readSequence();
      if (member && !member.src.snap() && !member.src.reading) member.src.read('due');
      return;
    }
    const s = source.snap();
    if (source.due && !(s && s.source === 'live')) source.read('due');
  }

  function snapNow() { return seq ? (member ? member.src.snap() : null) : (source.snap() || last); }
  function ref() {
    if (seq) {
      const m = view ? partsOf(view).cur : null;
      const s = member ? member.src.snap() : null;
      const r = runRefOf({ pipelineId: m ? str(m.run) : null, runId: null, title: m ? str(m.title) : '' }, s);
      return !s && m && m.state === 'paused' ? { ...r, status: 'paused' } : r;
    }
    return runRefOf(id, snapNow());
  }
  function pressStop() {
    if (dead || stop.hidden || !controls || typeof controls.stop !== 'function') return;
    controls.stop(ref(), () => {
      if (dead) return;
      if (seq) readSequence();
      else source.refresh();
    });
  }
  function pressView() {
    if (dead || typeof c.openRun !== 'function') return;
    const s = snapNow() || {};
    c.openRun({ runId: s.runId || id.runId || null, pipelineId: id.pipelineId || s.pipelineId || null,
      projectKey: s.projectKey || id.projectKey || null, workspaceId: s.workspaceId || id.workspaceId || null }, {});
  }

  let unsub = null;
  if (runStore && typeof runStore.subscribe === 'function') {
    unsub = runStore.subscribe((runId, type) => {
      if (dead || type === 'log') return;
      if (seq) {
        if (memberRun(runId)) readSequence();
        return;
      }
      if (!ownRun(runId)) return;
      source.frame(runId, type);
      paint();
    });
  }

  if (seq) readSequence();
  else if (!source.snap()) source.read();
  paint();

  return {
    el,
    ident: id,
    update({ link: nextLink, block: nextBlock, title: nextTitle, reread = false, tick = false } = {}) {
      if (dead) return;
      if (nextLink !== undefined) { link = isObj(nextLink) ? nextLink : null; if (!seq) adoptLink(id, link); }
      if (nextBlock !== undefined) block = isObj(nextBlock) ? nextBlock : null;
      if (typeof nextTitle === 'string') name = nextTitle;
      if (tick && untilFinished) readDue();
      else if (seq) {
        if (reread) readSequence();
        if (reread && member && !member.src.snap()) member.src.read('fresh');
      } else if (reread) {
        const s = source.snap();
        if (!(s && s.source === 'live') && !source.reading) source.read('fresh');
      } else if (tick && poll) source.tick(true);
      paint();
    },
    focusables: () => [stop, act].filter((b) => !b.hidden),
    finished,
    ref,
    destroy() {
      if (dead) return;
      dead = true;
      if (unsub) { try { unsub(); } catch {} }
      unsub = null;
      if (source) source.destroy();
      if (member) member.src.destroy();
      member = null;
    },
  };
}

export function buildRunLineCard(block, ctx, { controls = null, runStore = null, now = () => Date.now() } = {}) {
  const doc = ctx.doc;
  const ident = progressIdent(block);
  const titleOf = (b) => {
    const card = (b && b.card) || {};
    return str(card.feature && card.feature.title) || str(card.title) || str(card.brief) || ident.title || 'Run';
  };
  const linkOf = () => (typeof ctx.runLinkFor === 'function'
    ? ctx.runLinkFor({ cardId: ident.cardId, pipelineId: ident.pipelineId, runId: ident.runId }) : null);
  const kind = (block && block.card) || {};
  const asked = kind.type === PROGRESS_CARD_TYPE && !isObj(kind.fix) && !isObj(kind.feature) && !isObj(kind.changes) ? 'tracking' : 'started';
  const root = doc.createElement('div');
  root.className = 'rpc-card rpc-run-line';
  root.dataset.state = String((block && block.state) || 'started');
  const row = createRunLineRow({ doc, win: ctx.win || null, ctx, controls, store: runStore || ctx.runStore || null, ident,
    link: linkOf(), title: titleOf(block), asked, poll: true, now });
  root.append(row.el);
  row.update({ block });
  let dead = false;
  const handle = {
    statesInPlace: true,
    blockChanged(next) {
      if (dead || !next) return;
      root.dataset.state = String(next.state || 'started');
      row.update({ link: linkOf(), block: next, title: titleOf(next) });
    },
    tick() { if (!dead) row.update({ link: linkOf(), tick: true }); },
    linkChanged(reread = false) { if (!dead) row.update({ link: linkOf(), reread: !!reread }); },
    refreshPipeline(pid) { if (!dead && pid && row.ident.pipelineId === pid) row.update({ reread: true }); },
    focusables: () => row.focusables(),
  };
  return {
    el: root,
    handle,
    dispose() {
      dead = true;
      row.destroy();
    },
  };
}

export function registerChatRunLine({ controls = null, runStore = null } = {}) {
  const cards = new Set();
  const build = (block, ctx) => {
    const made = buildRunLineCard(block, ctx, { controls, runStore });
    const entry = made.handle;
    cards.add(entry);
    const dispose = made.dispose;
    return { ...made, dispose() { cards.delete(entry); dispose(); } };
  };
  registerChatCard(PROGRESS_CARD_TYPE, build);
  return {
    build,
    refreshPipeline(pid) { for (const h of cards) h.refreshPipeline(pid); },
    size: () => cards.size,
  };
}
