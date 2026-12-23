// ui/public/runs/log-pane.mjs — a run's log: its lines as Compact or Raw, the thinking lines, the filter bar over them, and the
// jump from an agent to its lines. The live page and the saved page draw the same lines.
import { icon } from '../icons.mjs';
import { copyFromButton } from '../copy-button.mjs';
import { cycleSeparatorBefore, isThinkingRec, logLineClass, logLineTime, newCycleState, serializeLog, thinkingExcerpt } from '../../../src/shared/log-line.mjs';
import { applyLogView, paintLogMsg, readLogView, syncLogViewSeg, writeLogView } from '../log-view.mjs';
import { helperLabelOf } from '../../../src/shared/run-card.mjs';
import { flagOn } from '../flags.mjs';
import { isGraphRun } from './step-model.mjs';

// Copy already-filtered log records through the copy button (copy-button.mjs).
//
// Serializes from the MODEL, never from the DOM: a log line spaces its
// ts/src/msg spans with a flex `gap` rather than whitespace, so a native
// selection-copy would run them together ("12:34:56[planner]text").
// A filtered-empty pane copies nothing and says so: silence looks like a dead
// button, and the STALE clipboard would pass for the filtered log on the next paste.
export function copyLogToClipboard(btn, recs) {
  return copyFromButton(btn, serializeLog(recs));
}

// Save/flash/restore a text button's label (the report dialog's footer actions).
// `dataset.label` survives repeated clicks so a flash can never become the label.
export function flashLabel(btn, msg) {
  const prev = btn.dataset.label || btn.textContent;
  btn.dataset.label = prev;
  btn.textContent = msg;
  clearTimeout(btn._copyTimer);
  btn._copyTimer = setTimeout(() => { btn.textContent = btn.dataset.label; }, 1200);
}

// A "── Cycle N ──" rule marking where a feedback loop rewound and re-ran the
// same steps. Without it a re-run is indistinguishable from its first pass,
// since a re-run keeps its stepIndex and only bumps its cycle.
function buildLogSeparator(label) {
  const el = document.createElement('div');
  el.className = 'log-sep';
  el.textContent = label;
  return el;
}

// The newest captured line of a RUNNING script card feeds its footer's live band. Only a
// script node's own lines count (agents stream at log speed and have no live band), the map is
// O(1) per line, and the graph repaint is coalesced — the `log` frame itself never repaints the
// detail (handleServerMessage's skipDetail), so this is the one narrow path that does.
const LIVE_LINE_MS = 250;
const LIVE_LINE_MAX = 240;      // the band is ONE ellipsised line; a log line can be 64 KiB (the runner's cap)

/** The most executions a run keeps a tool line for (src/core/run-activity.mjs ACTIVITY_MAX). */
const RUN_ACTIVITY_MAX = 64;
/** The most helpers one execution keeps a line for (src/core/run-activity.mjs SUB_ACTIVITY_MAX). */
const RUN_SUB_ACTIVITY_MAX = 16;
/** What each step does now, kept as the server keeps it (src/core/run-activity.mjs noteActivity): the
 *  newest tool line (`→ Read src/a.mjs`, a debug line) per execution, the arrow cut off; the newest 64 executions. A
 *  helper's line (`sub`) never replaces its agent's own, as noteLiveLine skips it: it is kept beside it, under the
 *  helper's name (`subs`, helperLabelOf of the line's source), 16 helpers at most. The run cards beside a chat
 *  and the chat's agents line read `r.activity`. */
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
    delete map[rec.executionId];                         // written again, an execution is the newest
    map[rec.executionId] = had && had.subs ? { ...said, subs: had.subs } : said;
  }
  const keys = Object.keys(map);
  for (let i = 0; i < keys.length - RUN_ACTIVITY_MAX; i += 1) delete map[keys[i]];
}

// Non-run-scoped UI notices (config/answer/install errors). There is no global
// log surface anymore, so route these to the console; keep the {source,level,
// text,ts} shape for call-site compatibility.
export function appendLog({ source, level, text }) {
  if (text === undefined || text === null) return;
  const tag = source ? `[${source}]` : '';
  if (level === 'error') console.error(`worca ${tag} ${text}`);
  else console.log(`worca ${tag} ${text}`);
}

export function createLogPane({ deps }) {
  const { localStorage, maxLogLines, rdOpenRun, paintRdGraph, rdAppendLogFrame, bindMarkdown, bindMarkdownReady } = deps;

  // Run logs: Summaries / Raw. The stored choice applies only while commandSummaries is on;
  // off, every line reads raw (as before the flag). Read once; the guarded module-level `localStorage` never throws.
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

  // Build one .log-line node from a normalized log record. (Same DOM shape the
  // old global appendLog produced: ts/src/msg spans + lvl class.)
  // Open "Thinking" rows, keyed by the record object: the filter/search repaints reuse the same records, so a row
  // the person opened stays open. Per row; a History refetch re-projects its records and collapses them again.
  const expandedThinking = new WeakSet();

  // Paint an OPENED row's text as markdown through the page's sanitised pipeline. Until the bundle is ready (or if it
  // fails) the plain text stays; once ready the row upgrades in place, if it is still attached and still open.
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
    // The head's tooltip caution, repeated here: touch screens never show a title.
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

  // The model's reasoning: one collapsed row (head button + hidden full text). Not an artifact link, not a Summaries row.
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

    // An artifact line with a path becomes a link: the delegated handler on the log
    // pane opens it in the viewer (resolving the run from the pane's _artifactCtx).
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
      paintLogMsg(m, { text, desc }, logView());   // a Bash description reads in place of the command (Summaries)
    }

    line.append(t, s, m);
    return line;
  }

  // ONE DOM cap for the streaming append and the filter repaint. Counts RECORD
  // lines only (the model cap counts records too — counting separators made the
  // two caps diverge and over-evict), evicts oldest-first, and drops a separator
  // left leading the pane: a rule above the first line labels nothing.
  function trimLogDom(logEl) {
    const lines = logEl.getElementsByClassName('log-line'); // live collection
    while (lines.length > maxLogLines) logEl.removeChild(logEl.firstElementChild);
    while (logEl.firstElementChild && logEl.firstElementChild.classList.contains('log-sep')) {
      logEl.removeChild(logEl.firstElementChild);
    }
  }

  // Append `rec` to a log pane, preceded by a cycle separator when its NODE opens
  // a higher ordinal (see cycleSeparatorBefore). `state` is the per-node cursor
  // from newCycleState(); anything else (a first call passing null) starts a fresh
  // one. Returns the state the NEXT append must pass.
  function appendLogRec(logEl, rec, state) {
    const cursor = state instanceof Map ? state : newCycleState();
    const sep = cycleSeparatorBefore(cursor, rec);
    if (sep) logEl.appendChild(buildLogSeparator(sep));
    logEl.appendChild(buildLogLine(rec));
    return cursor;
  }

  // One scroll pin per pane per FRAME — at most ONE forced layout per frame
  // total, not one per line. The pin's scrollHeight read forces a synchronous
  // layout of the pane's document (~2ms at the 4k-line cap, ~90% of the measured
  // per-line cost, and it fired TWICE per line: card pane + detail pane; the
  // FIRST read in a flush pays the layout, later reads in the same flush are
  // clean). Claude's stdout arrives in bursts, so per-line pins made a burst
  // cost per-LINE what it should cost per-FRAME. Appends stay synchronous —
  // only the geometry read/write coalesces. Panes dedupe through the Map key;
  // the run rides along as the value so the flush can RE-CHECK r.autoscroll:
  // the switch can flip OFF in the ≤1 frame between a line arriving and the
  // flush, and a stale pin must not yank a just-frozen viewport to the bottom.
  // A pane rebuilt before the flush re-schedules through its own repaint's
  // autoscroll call, and pinning a detached node is a harmless no-op. Where rAF
  // is absent (jsdom under node:test, which is not pretendToBeVisual), the 16ms
  // timer stands in.
  const pendingScrollPins = new Map();   // logEl -> its run (flush re-checks r.autoscroll)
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
    // trimEnd, not /\s+$/: that regex is quadratic on a long blank run that is not at the end (1 s per 64 KiB line).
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

  // Per-run log: push to the model; the open run page mirrors the line into its own pane.
  // Filtering is render-time only: the model keeps every line, so changing a
  // filter never loses history.
  function onLog(r, msg) {
    const text = msg.text;
    if (text === undefined || text === null) return;
    const rec = {
      ts: msg.ts != null ? msg.ts : Date.now(), source: msg.source, level: msg.level, text, sub: !!msg.sub,
      ...(msg.nodeId != null ? { nodeId: msg.nodeId } : {}),
      ...(msg.executionId != null ? { executionId: msg.executionId } : {}),
      ...(msg.stepIndex != null ? { stepIndex: msg.stepIndex } : {}),
      ...(msg.cycle != null ? { cycle: msg.cycle } : {}),
      ...(msg.stream ? { stream: msg.stream } : {}),
      ...(msg.path != null ? { path: msg.path } : {}),
      ...(msg.kind != null ? { kind: msg.kind } : {}),
      ...(typeof msg.desc === 'string' && msg.desc ? { desc: msg.desc } : {}),
      ...(typeof msg.session === 'string' && msg.session ? { session: msg.session } : {}),   // a session's main-agent line
    };
    r.logLines.push(rec);
    if (r.logLines.length > maxLogLines) r.logLines.shift();
    noteLiveLine(r, rec);
    noteRunActivity(r, rec);

    // Mirror the same record into the OPEN detail's pane. Hooked on the
    // writer, not on the `log` frame type, so the six producers that call onLog
    // directly (onExec, onArtifact, the answer/stop/pause/resume failure paths)
    // reach the detail too. rdAppendLogFrame re-reads r.logLines' tail, which the
    // push above just wrote, and no-ops unless this run's detail is open.
    if (rdOpenRun() === r) rdAppendLogFrame(r);
  }

  // The ONE source of the filter bar's markup is #log-bar-tpl; the run page's Logs tab and History
  // clone it so the two bars can never drift (control order, classes, a11y).
  function buildLogFilterBar() {
    const bar = document.getElementById('log-bar-tpl').content.querySelector('.log-filters').cloneNode(true);
    const seg = bar.querySelector('.log-view-seg');
    if (seg) syncLogViewSeg(seg, logView());   // every cloned bar shows the current choice
    return bar;
  }
  function paintLogFilters(r, root) { return deps.liveLog.paintFilters(r, root); }
  /** Narrow a run's log from outside its own bar (a graph click). */
  function applyRunLogFilter(r, patch) { deps.liveLog.applyFilter(r, patch); }
  function focusLogExecution(ctx, executionId, nodeId) { deps.runPages.focusLogExecution(ctx, executionId, nodeId); }

  return {
    logView, setLogView, cloneLogViewSeg, trimLogDom, appendLogRec, schedulePinToBottom, onLog, buildLogFilterBar,
    paintLogFilters, applyRunLogFilter, focusLogExecution,
  };
}
