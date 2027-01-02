import { icon } from '../icons.mjs';
import { copyFromButton } from '../copy-button.mjs';
import { cycleSeparatorBefore, isThinkingRec, logLineClass, logLineTime, newCycleState, serializeLog, thinkingExcerpt } from '../../../src/shared/log-line.mjs';
import { applyLogView, paintLogMsg, readLogView, syncLogViewSeg, writeLogView } from '../log-view.mjs';
import { helperLabelOf } from '../../../src/shared/run-card.mjs';
import { flagOn } from '../flags.mjs';
import { mergeLogBatch, mergeSavedLog } from '../log-batch.mjs';
import { logTailUrl, parseLogRecs } from '../run-page/saved-log.mjs';
import { isGraphRun } from './step-model.mjs';

export function copyLogToClipboard(btn, recs) {
  return copyFromButton(btn, serializeLog(recs));
}

export function flashLabel(btn, msg) {
  const prev = btn.dataset.label || btn.textContent;
  btn.dataset.label = prev;
  btn.textContent = msg;
  clearTimeout(btn._copyTimer);
  btn._copyTimer = setTimeout(() => { btn.textContent = btn.dataset.label; }, 1200);
}

function buildLogSeparator(label) {
  const el = document.createElement('div');
  el.className = 'log-sep';
  el.textContent = label;
  return el;
}

const LIVE_LINE_MS = 250;
const LIVE_LINE_MAX = 240;

const RUN_ACTIVITY_MAX = 64;
const RUN_SUB_ACTIVITY_MAX = 16;
function noteRunActivity(r, rec) {
  if (rec.level !== 'debug' || typeof rec.executionId !== 'string' || !rec.executionId) return;
  if (typeof rec.text !== 'string' || !rec.text.startsWith('→ ')) return;
  const map = r.activity && typeof r.activity === 'object' ? r.activity : (r.activity = {});
  const had = map[rec.executionId] || null;
  const said = { text: rec.text.slice(2), desc: rec.desc || '', at: rec.ts ?? null };
  if (rec.sub) {
    const label = helperLabelOf(rec.source);
    if (!label) return;
    const subs = had && had.subs && typeof had.subs === 'object' ? had.subs : {};
    delete subs[label];
    subs[label] = said;
    const names = Object.keys(subs);
    for (let i = 0; i < names.length - RUN_SUB_ACTIVITY_MAX; i += 1) delete subs[names[i]];
    delete map[rec.executionId];
    map[rec.executionId] = { ...(had || { text: '', desc: '', at: null }), subs };
  } else {
    delete map[rec.executionId];
    map[rec.executionId] = had && had.subs ? { ...said, subs: had.subs } : said;
  }
  const keys = Object.keys(map);
  for (let i = 0; i < keys.length - RUN_ACTIVITY_MAX; i += 1) delete map[keys[i]];
}

export function appendLog({ source, level, text }) {
  if (text === undefined || text === null) return;
  const tag = source ? `[${source}]` : '';
  if (level === 'error') console.error(`worca ${tag} ${text}`);
  else console.log(`worca ${tag} ${text}`);
}

export function createLogPane({ deps }) {
  const { localStorage, maxLogLines, rdOpenRun, paintRdGraph, rdAppendLogFrame, rdRefillLog, savedLogUrlOf, bindMarkdown, bindMarkdownReady } = deps;

  let logViewPref = readLogView(localStorage);
  const logView = () => (flagOn('commandSummaries') ? logViewPref : 'raw');
  function setLogView(view) {
    logViewPref = view === 'raw' ? 'raw' : 'summary';
    writeLogView(localStorage, logViewPref);
    applyLogView(document, logView());
  }
  const cloneLogViewSeg = () => {
    const seg = document.getElementById('log-bar-tpl').content.querySelector('.log-view-seg').cloneNode(true);
    syncLogViewSeg(seg, logView());
    return seg;
  };

  const expandedThinking = new WeakSet();

  function paintThinkingText(textEl, rec) {
    if (textEl.dataset.md === '1') return;
    if (bindMarkdown(textEl, rec.text)) { textEl.dataset.md = '1'; return; }
    void bindMarkdownReady().then((ok) => {
      if (ok && textEl.isConnected && expandedThinking.has(rec)) paintThinkingText(textEl, rec);
    });
  }

  function buildThinkingBody(rec) {
    const body = document.createElement('div');
    body.className = 'log-thinking-body';
    const note = document.createElement('div');
    note.className = 'log-thinking-note';
    note.textContent = "The model's own account of its reasoning, sometimes a summary.";
    const text = document.createElement('div');
    text.className = 'log-thinking-text';
    text.textContent = String(rec.text ?? '');
    body.append(note, text);
    body.hidden = !expandedThinking.has(rec);
    if (!body.hidden) paintThinkingText(text, rec);
    return body;
  }

  function buildThinkingMsg(rec) {
    const msg = document.createElement('div');
    msg.className = 'log-msg log-thinking-msg';
    const head = document.createElement('button');
    head.type = 'button';
    head.className = 'log-thinking-head';
    head.title = "How the model describes its reasoning. Some harnesses send a summary rather than the full text, and it isn't a verified record of how the answer was reached.";
    const label = document.createElement('span');
    label.className = 'log-thinking-label';
    label.textContent = 'Thinking';
    const excerpt = document.createElement('span');
    excerpt.className = 'log-thinking-excerpt';
    const ex = thinkingExcerpt(rec.text);
    excerpt.textContent = ex ? ` — ${ex}` : '';
    head.append(icon(document, 'chevron', 12, 'ic log-thinking-chev'), label, excerpt);
    const body = buildThinkingBody(rec);
    head.setAttribute('aria-expanded', String(!body.hidden));
    head.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = body.hidden;
      body.hidden = !open;
      head.setAttribute('aria-expanded', String(open));
      if (open) expandedThinking.add(rec); else expandedThinking.delete(rec);
      if (open) paintThinkingText(body.querySelector('.log-thinking-text'), rec);
    });
    msg.append(head, body);
    return msg;
  }

  function buildLogLine(rec) {
    const { source, level, text, ts, sub, path, kind, desc } = rec;
    const line = document.createElement('div');
    line.className = logLineClass(level, sub);

    const t = document.createElement('span');
    t.className = 'log-ts';
    t.textContent = logLineTime(ts);

    const s = document.createElement('span');
    s.className = 'log-src';
    s.textContent = source ? `[${source}]` : '';

    let m;
    if (isThinkingRec(rec)) {
      line.className += ' log-thinking';
      m = buildThinkingMsg(rec);
    } else if (level === 'artifact' && path) {
      m = document.createElement('a');
      m.className = 'log-msg log-artifact';
      m.href = '#';
      m.dataset.path = String(path);
      if (kind) m.dataset.kind = String(kind);
      m.textContent = String(text);
    } else {
      m = document.createElement('span');
      m.className = 'log-msg';
      paintLogMsg(m, { text, desc }, logView());
    }

    line.append(t, s, m);
    return line;
  }

  function trimLogDom(logEl) {
    const lines = logEl.getElementsByClassName('log-line');
    while (lines.length > maxLogLines) logEl.removeChild(logEl.firstElementChild);
    while (logEl.firstElementChild && logEl.firstElementChild.classList.contains('log-sep')) {
      logEl.removeChild(logEl.firstElementChild);
    }
  }

  function appendLogRec(logEl, rec, state) {
    const cursor = state instanceof Map ? state : newCycleState();
    const sep = cycleSeparatorBefore(cursor, rec);
    if (sep) logEl.appendChild(buildLogSeparator(sep));
    logEl.appendChild(buildLogLine(rec));
    return cursor;
  }

  const pendingScrollPins = new Map();
  let scrollPinScheduled = false;
  function schedulePinToBottom(logEl, r) {
    if (!logEl) return;
    pendingScrollPins.set(logEl, r);
    if (scrollPinScheduled) return;
    scrollPinScheduled = true;
    const flush = () => {
      scrollPinScheduled = false;
      const entries = [...pendingScrollPins];
      pendingScrollPins.clear();
      for (const [el, run] of entries) {
        if (el && (!run || run.autoscroll !== false)) el.scrollTop = el.scrollHeight;
      }
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(flush);
    else setTimeout(flush, 16);
  }
  function noteLiveLine(r, rec) {
    if (!rec || rec.nodeId == null || rec.sub || !isGraphRun(r)) return;
    const nodes = (r.stepper && r.stepper.graph && Array.isArray(r.stepper.graph.nodes)) ? r.stepper.graph.nodes : [];
    const node = nodes.find((n) => n && n.id === rec.nodeId);
    if (!node || node.kind !== 'script') return;
    const text = String(rec.text).trimEnd().slice(0, LIVE_LINE_MAX);
    if (!text) return;
    if (!r._lastLines) r._lastLines = new Map();
    const executionId = rec.executionId != null ? rec.executionId : null;
    const prev = r._lastLines.get(rec.nodeId);
    if (prev && prev.text === text && prev.executionId === executionId) return;
    r._lastLines.set(rec.nodeId, { text, executionId });
    if (r._liveLineTimer) return;
    r._liveLineTimer = setTimeout(() => {
      r._liveLineTimer = null;
      r._decorSeq = (r._decorSeq || 0) + 1;
      if (rdOpenRun() === r && deps.runDetailState.screen) paintRdGraph(deps.runDetailState.screen, r);
    }, LIVE_LINE_MS);
  }

  function logRecOf(msg) {
    const text = msg.text;
    if (text === undefined || text === null) return null;
    return {
      ts: msg.ts != null ? msg.ts : Date.now(), source: msg.source, level: msg.level, text, sub: !!msg.sub,
      ...(msg.nodeId != null ? { nodeId: msg.nodeId } : {}),
      ...(msg.executionId != null ? { executionId: msg.executionId } : {}),
      ...(msg.stepIndex != null ? { stepIndex: msg.stepIndex } : {}),
      ...(msg.cycle != null ? { cycle: msg.cycle } : {}),
      ...(msg.stream ? { stream: msg.stream } : {}),
      ...(msg.path != null ? { path: msg.path } : {}),
      ...(msg.kind != null ? { kind: msg.kind } : {}),
      ...(typeof msg.desc === 'string' && msg.desc ? { desc: msg.desc } : {}),
      ...(typeof msg.session === 'string' && msg.session ? { session: msg.session } : {}),
    };
  }

  function onLog(r, msg) {
    const rec = logRecOf(msg);
    if (!rec) return;
    if (r.logsLazy) rec.seq = r.lastSeq || 0;
    r.logLines.push(rec);
    if (r.logLines.length > maxLogLines) r.logLines.shift();
    noteLiveLine(r, rec);
    noteRunActivity(r, rec);

    if (rdOpenRun() === r) rdAppendLogFrame(r);
  }

  function onLogFrame(r, msg) {
    if (!r.logsLazy) { onLog(r, msg); return; }
    const rec = logRecOf(msg);
    if (rec) noteRunActivity(r, rec);
  }

  function onLogBatch(r, msg) {
    if (!r.logsLazy || !Array.isArray(msg.lines)) return;
    if (msg.unknown) { void loadSavedLines(r); return; }
    const batch = [];
    for (const line of msg.lines) {
      const rec = line && typeof line.seq === 'number' ? logRecOf(line) : null;
      if (rec) batch.push({ ...rec, seq: line.seq });
    }
    takeLines(r, batch, mergeLogBatch);
  }

  async function loadSavedLines(r) {
    const url = savedLogUrlOf(r);
    if (!url) { markLogsFailed(r); return; }
    let saved = [];
    try {
      const res = await fetch(logTailUrl(url, maxLogLines));
      if (res.ok) saved = parseLogRecs(await res.text());
      else if (res.status >= 500) { markLogsFailed(r); return; }
    } catch { markLogsFailed(r); return; }
    if (r.logsLazy) takeLines(r, saved, mergeSavedLog);
  }

  function markLogsFailed(r) {
    r.logsFailed = true;
    if (rdOpenRun() === r) rdRefillLog(r);
  }

  function takeLines(r, lines, merge) {
    r.logsLazy = false;
    r.logsAsked = false;
    r.logLines = merge(r.logLines, lines, maxLogLines);
    for (const rec of lines) noteLiveLine(r, rec);
    if (rdOpenRun() === r) rdRefillLog(r);
  }

  function buildLogFilterBar() {
    const bar = document.getElementById('log-bar-tpl').content.querySelector('.log-filters').cloneNode(true);
    const seg = bar.querySelector('.log-view-seg');
    if (seg) syncLogViewSeg(seg, logView());
    return bar;
  }
  function paintLogFilters(r, root) { return deps.liveLog.paintFilters(r, root); }
  function applyRunLogFilter(r, patch) { deps.liveLog.applyFilter(r, patch); }
  function focusLogExecution(ctx, executionId, nodeId) { deps.runPages.focusLogExecution(ctx, executionId, nodeId); }

  return {
    logView, setLogView, cloneLogViewSeg, trimLogDom, appendLogRec, schedulePinToBottom, onLog, onLogFrame, onLogBatch, buildLogFilterBar,
    paintLogFilters, applyRunLogFilter, focusLogExecution,
  };
}
