import { fmtUsd, fmtDur, sessionReasonText, decorFromState, sessionRowLine } from './graph/run-decor.mjs';
import { engineLabel, engineReportsCost } from '../../src/shared/engine-switch.mjs';
import { manifestTemplate, manifestPortsFn } from '../../src/shared/graph/manifest.mjs';
import { sessionsOf } from '../../src/shared/graph/sessions.mjs';
import { copyButton } from './copy-button.mjs';
import { KEYED_KINDS } from '../../src/shared/graph/constants.mjs';
import { ledgerRows, sessionHistoryShown } from '../../src/shared/run-steps.mjs';
import { h as el } from './dom.mjs';
import { clockTime } from '../../src/shared/format.mjs';
import { plural } from '../../src/shared/text.mjs';

export { sessionRowLine };

const LIVE_TTL_MS = 2000;
const CACHE_MAX = 20;
const cache = new Map();

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const tok = (n) => (!finite(n) ? '0' : n < 1000 ? String(n) : `${(n / 1000).toFixed(1)}k`);
const turnNo = (turnId) => String(turnId ?? '').split(':').pop() || '?';
const MODE_TEXT = { subagents: 'Sub-agents', shared: 'One conversation', separate: 'Separate sessions' };
const STATE = { busy: ['Running', 'is-peach is-pulse'], idle: ['Between turns', 'is-grey'], cold: ['Not started', 'is-grey-ring'], paused: ['Paused', 'is-amber'],
  separate: ['Separate sessions', 'is-grey-ring'], done: ['Done', 'is-green'], stopped: ['Stopped', 'is-red'], error: ['Failed', 'is-red'] };
const OVER = { interrupted: ['Interrupted', 'is-red'], stopped: ['Stopped', 'is-red'], error: ['Failed', 'is-red'], paused: ['Paused', 'is-amber'],
  done: ['Done', 'is-green'] };
const HISTORY_WORDS = { rotate: 'rotated to a fresh host', restart: 'restarted fresh', resume: 'resumed', pause: 'paused', degrade: 'runs as separate sessions' };
function historyWords(h) {
  const reason = h.reason && h.reason !== h.kind ? sessionReasonText(h.reason) : '';
  const word = HISTORY_WORDS[h.kind] || h.kind;
  if (!reason) return word;
  return h.kind === 'resume' ? `${word} after ${reason}` : h.kind === 'degrade' ? `${word}: ${reason}` : `${word} (${reason})`;
}
const WORKING = new Set(['busy', 'idle', 'cold', 'paused']);

const usdOr = (v, known = true) => (known && finite(v) ? fmtUsd(v) : '—');
function usdPair(a, b) {
  const f = (x, d) => (finite(x) ? `$${x.toFixed(d)}` : 'unknown');
  return f(a, 2) === f(b, 2) && finite(a) && finite(b) && a !== b ? [f(a, 4), f(b, 4)] : [f(a, 2), f(b, 2)];
}
const shortId = (id) => (id.length > 16 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id);

export function sessionRowEl(doc, step, sessionHosts) {
  const line = sessionRowLine(step, sessionHosts);
  if (!line) return null;
  const p = el(doc, 'p', 'wf-log-sub', line);
  const id = step.session.memberAgentId;
  if (typeof id === 'string' && id) {
    p.append(doc.createTextNode(' · sub-agent '), el(doc, 'code', null, shortId(id)));
    const b = copyButton(doc, { name: 'Copy the sub-agent id' });
    b.dataset.copy = id;
    p.appendChild(b);
  }
  return p;
}

export function sessionsTabVisible(state) {
  return sessionCount(state) > 0;
}
export function sessionsBadge(state) {
  const n = sessionCount(state);
  return n ? String(n) : null;
}
function sessionCount(state) {
  if (!state || typeof state !== 'object') return 0;
  const sids = new Set(state.sessionHosts && typeof state.sessionHosts === 'object' ? Object.keys(state.sessionHosts) : []);
  for (const s of manifestSessions(state.stepper)) sids.add(s.sid);
  return sids.size;
}
const specsMemo = new WeakMap();
function manifestSessions(stepper) {
  const nodes = stepper && stepper.graph && Array.isArray(stepper.graph.nodes) ? stepper.graph.nodes : [];
  if (!nodes.some((n) => n && n.config && n.config.session != null)) return [];
  if (!specsMemo.has(stepper)) specsMemo.set(stepper, sessionsOf(manifestTemplate(stepper), manifestPortsFn(stepper)));
  return specsMemo.get(stepper);
}

function membersOf(session, rows) {
  const out = Array.isArray(session.members) ? [...session.members] : [];
  for (const r of rows) if (r.nodeId && !out.includes(r.nodeId)) out.push(r.nodeId);
  return out.filter((id) => rows.some((r) => r.nodeId === id && finite(r.memberUsd)));
}

export function renderSessionCard(session, { doc, labelOf = (id) => id, engineCost = true, runStatus = null, live = true, logLevel = 'advanced', runEngine = null, membersUsd = null, outsideUsd = null, tray = null } = {}) {
  const s = session || {};
  const rows = Array.isArray(s.turnRows) ? s.turnRows : [];
  const card = el(doc, 'article', 'rs-card');
  card.dataset.sessionId = s.sid || '';
  const name = (id) => labelOf(id) || id || '—';

  const head = el(doc, 'div', 'rs-head');
  const title = el(doc, 'div', 'rs-title');
  const settled = live && !!tray && tray.status === 'done' && (s.status === 'idle' || s.status === 'cold');
  const [word, dot] = (!live && WORKING.has(s.status) && runStatus ? OVER[runStatus] || ['Ended', 'is-grey-ring'] : null)
    || (settled ? STATE.done : null) || STATE[s.status] || [s.status ? String(s.status) : 'Not started', 'is-grey-ring'];
  const stillWorking = live && WORKING.has(s.status) && !settled;
  const state = el(doc, 'span', 'rs-state');
  const d = el(doc, 'i', `status-dot ${dot}`);
  d.setAttribute('aria-hidden', 'true');
  state.append(d, doc.createTextNode(word));
  title.append(state, el(doc, 'b', null, s.label || 'One session'));
  const meta = el(doc, 'div', 'rs-meta');
  const engineOf = s.engine || runEngine;
  const how = [MODE_TEXT[s.mode] || 'Mode unknown', s.mode !== 'separate' ? s.transport : null, engineOf ? engineLabel(engineOf) : null,
    s.mode === 'subagents' ? `main agent ${s.hostModel || 'default model'}` : null].filter(Boolean).join(' · ');
  meta.appendChild(el(doc, 'span', null, how));
  if (s.hostSessionId) {
    const host = el(doc, 'span', null, s.mode === 'shared' ? 'conversation ' : 'host session ');
    host.appendChild(el(doc, 'code', null, shortId(String(s.hostSessionId))));
    if (s.hostEpoch > 1) host.appendChild(doc.createTextNode(` (epoch ${s.hostEpoch})`));
    const copy = copyButton(doc, { name: s.mode === 'shared' ? 'Copy the conversation id' : 'Copy the host session id', cls: 'rs-copy' });
    copy.dataset.copy = String(s.hostSessionId);
    meta.append(host, copy);
  }
  const durMs = tray && finite(tray.durMs) ? tray.durMs : rows.reduce((a, r) => a + (finite(r.durationMs) ? r.durationMs : 0), 0);
  const totalUsd = finite(membersUsd) ? membersUsd : s.costUsd;
  const outside = engineCost && finite(outsideUsd) && outsideUsd >= 0.01 && (s.turns ?? 0) > 0
    ? ` · incl. ${fmtUsd(outsideUsd)} outside the ${s.mode === 'shared' ? 'conversation' : 'host'}` : '';
  const total = el(doc, 'div', 'rs-total');
  total.append(el(doc, 'span', 'rs-total-v', usdOr(totalUsd, engineCost)), el(doc, 'span', 'rs-total-s',
    `${plural(s.turns ?? rows.length, 'turn')} · ${fmtDur(durMs)}${outside}`));
  head.append(title, meta, total);
  card.appendChild(head);
  if (s.mode === 'separate' && s.modeReason) card.appendChild(el(doc, 'p', 'rs-why', `Its steps ran as separate sessions: ${sessionReasonText(s.modeReason)}.`));

  if (engineCost && finite(s.costUsd) && s.costUsd > 0) {
    const members = membersOf(s, rows);
    const parts = members.map((id) => ({ label: name(id), usd: rows.filter((r) => r.nodeId === id).reduce((a, r) => a + (finite(r.memberUsd) ? r.memberUsd : 0), 0) }));
    if (finite(s.hostOverheadUsd) && s.hostOverheadUsd > 0) parts.push({ label: 'Hand-offs', usd: s.hostOverheadUsd, hand: true });
    const bar = el(doc, 'div', 'rs-bar');
    bar.setAttribute('role', 'img');
    const legend = el(doc, 'div', 'rs-legend');
    const words = [];
    parts.forEach((p, i) => {
      const pct = Math.round((p.usd / s.costUsd) * 100);
      const seg = el(doc, 'span', p.hand ? 'rs-hand' : `rs-seg rs-seg-${i % 4}`);
      seg.style.width = `${Math.max(0, (p.usd / s.costUsd) * 100).toFixed(2)}%`;
      seg.title = `${p.label} ${fmtUsd(p.usd)} (${pct}%)`;
      bar.appendChild(seg);
      const key = el(doc, 'span');
      key.append(el(doc, 'i', p.hand ? 'rs-hand' : `rs-seg rs-seg-${i % 4}`), doc.createTextNode(`${p.label} ${fmtUsd(p.usd)}`));
      legend.appendChild(key);
      words.push(`${p.label} ${fmtUsd(p.usd)}`);
    });
    bar.setAttribute('aria-label', `Cost split: ${words.join(', ')}`);
    card.append(bar, legend);
  }

  if (rows.length) {
    const wrap = el(doc, 'div', 'table-wrap rs-turns-wrap');
    const table = el(doc, 'table', 'table rs-turns');
    const COLS = ['Turn', 'Step', 'Attempt', 'Started', 'Duration', 'Tokens in/out/cache', 'Cost', 'Source', 'Verdict', 'Open'];
    const NUM = new Set(['Attempt', 'Duration', 'Tokens in/out/cache', 'Cost']);
    const tr = el(doc, 'tr');
    for (const c of COLS) { const th = el(doc, 'th', NUM.has(c) ? 'num' : null, c === 'Open' ? '' : c); if (c === 'Open') th.appendChild(el(doc, 'span', 'sr-only', 'Open')); tr.appendChild(th); }
    const thead = el(doc, 'thead');
    thead.appendChild(tr);
    const tbody = el(doc, 'tbody');
    for (const r of rows) {
      const t = r.tokens;
      const known = engineCost && r.costSource !== 'none' && (finite(r.memberUsd) || finite(r.hostOverheadUsd));
      const cost = known ? (finite(r.memberUsd) ? r.memberUsd : 0) + (finite(r.hostOverheadUsd) ? r.hostOverheadUsd : 0) : null;
      const verdict = r.verdict ? (finite(r.issues) && r.issues > 0 ? `${r.verdict} · ${plural(r.issues, 'issue')}` : r.verdict) : '—';
      const cells = [turnNo(r.turnId), name(r.nodeId), r.attempt ?? '—', clockTime(r.startedAt) || '—', finite(r.durationMs) ? fmtDur(r.durationMs) : '—',
        t ? `${tok(t.in)} / ${tok(t.out)} / ${tok((t.cr || 0) + (t.cw || 0))}` : '—', usdOr(cost), r.costSource || '—', verdict];
      const row = el(doc, 'tr');
      cells.forEach((v, i) => {
        const td = el(doc, 'td', NUM.has(COLS[i]) ? 'num' : i === 1 ? 'table-main' : null, String(v));
        td.dataset.label = COLS[i];
        row.appendChild(td);
      });
      const costCell = row.children[6];
      if (known) {
        const step = `step ${finite(r.memberUsd) ? fmtUsd(r.memberUsd) : 'unknown'}`;
        const parts = [s.mode === 'shared' ? step : `${step} + hand-off ${finite(r.hostOverheadUsd) ? fmtUsd(r.hostOverheadUsd) : 'unknown'}`];
        if (finite(r.carriedUsd) && r.carriedUsd > 0) parts.push(`it also carried ${fmtUsd(r.carriedUsd)} of a cut turn, booked on that turn's row`);
        costCell.title = parts.join('; ');
      }
      if (r.watchdog && r.watchdog.code) row.children[8].title = `watchdog: ${r.watchdog.code}`;
      const links = el(doc, 'td', 'rs-links');
      links.dataset.label = 'Open';
      const which = `${name(r.nodeId)}, turn ${turnNo(r.turnId)}`;
      const link = (text, attr, value, tip, aria, level) => {
        const b = el(doc, 'button', 'btn btn-sm btn-quiet', text);
        b.type = 'button';
        b.dataset[attr] = String(value);
        b.title = tip;
        b.setAttribute('aria-label', aria);
        if (level) b.dataset.minLevel = level;
        links.appendChild(b);
        return b;
      };
      if (r.executionId && logLevel) link('Log', 'logExec', r.executionId, 'This step\'s lines in the run log', `Log of ${which}`, logLevel).dataset.nodeId = r.nodeId || '';
      if (r.memberAgentId) link('Sub-agent', 'subagent', r.memberAgentId, 'This step\'s sub-agent on the Agents tab', `Sub-agent of ${which}`, 'expert');
      if (r.memberTranscriptId) link('Copy transcript id', 'transcript', r.memberTranscriptId, 'The id of the sub-agent\'s own transcript in the host session', `Copy the transcript id of ${which}`);
      row.appendChild(links);
      tbody.appendChild(row);
    }
    table.append(thead, tbody);
    wrap.appendChild(table);
    card.appendChild(wrap);
  }

  const rec = el(doc, 'div', 'rs-reconcile');
  const mism = s.reconcile && Array.isArray(s.reconcile.mismatches) ? s.reconcile.mismatches : [];
  const okWord = s.reconcile ? s.reconcile.ok : null;
  const checked = !(s.reconcile && s.reconcile.ok === null) && ((s.turns ?? 0) > 0 || stillWorking);
  if (!mism.length && okWord === false) {
    const bad = el(doc, 'span', 'rs-bad', '⚠ not reconciled');
    bad.title = 'The host\'s close says the figures did not add up; the failed check was not recorded.';
    rec.appendChild(bad);
  } else if (!mism.length && checked) {
    if (!engineCost) rec.appendChild(el(doc, 'span', 'rs-na', s.mode === 'shared' ? 'no cost from this engine' : 'no cost from this engine · tokens only'));
    else if (stillWorking) rec.appendChild(el(doc, 'span', 'rs-na', 'reconciles after each turn'));
    else if (okWord === true) {
      const ok = el(doc, 'span', 'rs-ok', '✓ reconciled');
      ok.title = s.mode === 'shared' ? 'The steps add up to the harness total.' : 'The steps and the hand-offs add up to the harness total.';
      rec.appendChild(ok);
    }
  }
  for (const m of mism) {
    const [a, b] = usdPair(m.harnessUsd, m.otherUsd);
    rec.appendChild(el(doc, 'span', 'rs-bad', m.method === 'epoch' ? `⚠ host epoch: harness ${a} vs booked ${b}` : `⚠ ${m.turnId}: harness ${a} vs ${m.method} ${b}`));
  }
  if (mism.length) rec.title = 'The harness figure is the one booked; a mismatch never changes a booking.';
  card.appendChild(rec);
  const g = s.integrity || {};
  const skipped = (g.torn || 0) + (g.invalid || 0);
  if (g.unreadable) card.appendChild(el(doc, 'p', 'rs-integrity', 'This session\'s trace could not be read.'));
  else if (skipped || g.seqGaps) {
    const parts = [skipped ? `${plural(skipped, 'line')} could not be read and ${skipped === 1 ? 'is' : 'are'} not shown` : '', g.seqGaps ? `its numbering has ${plural(g.seqGaps, 'gap')}` : ''];
    card.appendChild(el(doc, 'p', 'rs-integrity', `In this session's trace, ${parts.filter(Boolean).join('; ')}.`));
  }

  const hist = (Array.isArray(s.history) ? s.history : []).filter((h) => sessionHistoryShown(s, h));
  if (hist.length) {
    const ul = el(doc, 'ul', 'rs-history');
    for (const h of hist) {
      const when = clockTime(h.ts);
      ul.appendChild(el(doc, 'li', null, `${when ? `${when} · ` : ''}${historyWords(h)}`));
    }
    card.appendChild(ul);
  }
  return card;
}

export function outsideRows(state, report) {
  const st = state || {};
  const stepper = st.stepper || null;
  const nodes = new Map((stepper && stepper.graph && Array.isArray(stepper.graph.nodes) ? stepper.graph.nodes : []).map((n) => [n.id, n]));
  const sidOf = new Map();
  for (const spec of manifestSessions(stepper)) for (const id of spec.members) sidOf.set(id, spec);
  const bySid = new Map(((report && report.sessions) || []).map((x) => [x.sid, x]));
  const out = [];
  const parents = new Map();
  for (const r of ledgerRows(st)) {
    const node = nodes.get(r.nodeId);
    if (!node || !KEYED_KINDS.includes(node.kind) || node.kind === 'script') continue;
    if (r.session && r.session.sid) continue;
    const spec = sidOf.get(r.nodeId) || null;
    const live = spec && st.sessionHosts && typeof st.sessionHosts === 'object' ? st.sessionHosts[spec.sid] : null;
    const summary = live || (spec ? bySid.get(spec.sid) : null);
    if (spec && summary && summary.mode !== 'separate' && r.kind !== 'task') continue;
    const why = !spec ? null : r.kind === 'task' ? 'tasks run on their own in v1'
      : (summary && summary.mode === 'separate' && summary.modeReason && sessionReasonText(summary.modeReason)) || 'its session ran as separate sessions';
    const usd = finite(r.costUsd) ? r.costUsd : null;
    const ms = r.status === 'start' || r.status === 'running' ? null : (Number(r.activeMs) || 0);
    if (r.kind === 'task' && r.parentExecutionId) {
      const p = parents.get(r.parentExecutionId);
      if (p) { p.sessions += 1; p.ms = addKnown(p.ms, ms); p.usd = addKnown(p.usd, usd); continue; }
      const row = { nodeId: r.nodeId, executionId: r.parentExecutionId, run: `cycle ${r.ordinal ?? 1} · tasks`, sessions: 1, ms, usd, why, ...inSession(spec, summary) };
      parents.set(r.parentExecutionId, row);
      out.push(row);
      continue;
    }
    out.push({ nodeId: r.nodeId, executionId: r.executionId, run: `cycle ${r.ordinal ?? r.cycle ?? 1}`, sessions: 1, ms, usd, why, ...inSession(spec, summary) });
  }
  return out;
}

const addKnown = (a, b) => (a == null ? b : b == null ? a : a + b);
const inSession = (spec, summary) => (spec ? { sid: spec.sid, label: (summary && summary.label) || spec.settings.label || 'One session' } : {});

export function renderOutsideCard(rows, { doc, labelOf = (id) => id, engineCost = true } = {}) {
  const card = el(doc, 'article', 'rs-card rs-out');
  const head = el(doc, 'div', 'rs-head');
  const title = el(doc, 'div', 'rs-title');
  title.appendChild(el(doc, 'b', null, 'Outside sessions'));
  const meta = el(doc, 'div', 'rs-meta');
  const own = rows.filter((r) => !r.sid);
  const members = own.length < rows.length;
  meta.appendChild(el(doc, 'span', null, `Steps that started their own harness session${rows.some((r) => r.why) ? ', with the reason' : ''}.${members ? ' A session\'s steps count in its card\'s total.' : ''}`));
  const total = el(doc, 'div', 'rs-total');
  total.append(el(doc, 'span', 'rs-total-v', usdOr(own.length ? own.reduce((a, r) => addKnown(a, r.usd), null) : 0, engineCost)), el(doc, 'span', 'rs-total-s', plural(rows.reduce((a, r) => a + r.sessions, 0), 'session')));
  head.append(title, meta, total);
  card.appendChild(head);
  const wrap = el(doc, 'div', 'table-wrap');
  const table = el(doc, 'table', 'table rs-outside');
  const COLS = ['Step', 'Run', 'Sessions', 'Time', 'Cost', 'Why outside'];
  const NUM = new Set(['Sessions', 'Time', 'Cost']);
  const tr = el(doc, 'tr');
  for (const c of COLS) tr.appendChild(el(doc, 'th', NUM.has(c) ? 'num' : null, c));
  const thead = el(doc, 'thead');
  thead.appendChild(tr);
  const tbody = el(doc, 'tbody');
  for (const r of rows) {
    const row = el(doc, 'tr');
    [labelOf(r.nodeId) || r.nodeId, r.run, String(r.sessions), r.ms == null ? '—' : fmtDur(r.ms), usdOr(r.usd, engineCost), r.why || 'not in a session'].forEach((v, i) => {
      const td = el(doc, 'td', NUM.has(COLS[i]) ? 'num' : i === 0 ? 'table-main' : null, v);
      td.dataset.label = COLS[i];
      row.appendChild(td);
    });
    if (r.sid && engineCost && finite(r.usd)) row.children[4].title = `Counted in the total of ${r.label}`;
    tbody.appendChild(row);
  }
  table.append(thead, tbody);
  wrap.appendChild(table);
  card.appendChild(wrap);
  return card;
}

function memberRows(state, session) {
  const steps = state && Array.isArray(state.steps) ? state.steps : [];
  const spec = manifestSessions(state && state.stepper).find((x) => x.sid === session.sid);
  const mine = new Set(spec ? spec.members : (Array.isArray(session.members) ? session.members : []));
  return steps.filter((r) => r && mine.has(r.nodeId) && finite(r.costUsd));
}
export function membersUsdOf(state, session) {
  const priced = memberRows(state, session);
  return priced.length ? round2(priced.reduce((a, r) => a + round2(r.costUsd), 0)) : null;
}
function outsideUsdOf(state, session, live) {
  const priced = memberRows(state, session);
  if (!priced.length) return null;
  const now = live && state && state.sessionHosts && typeof state.sessionHosts === 'object' ? state.sessionHosts[session.sid] : null;
  if (now && now.status === 'busy') return null;
  const traceUsd = now && finite(now.costUsd) ? now.costUsd : session.costUsd;
  return round2(priced.reduce((a, r) => a + r.costUsd, 0) - (finite(traceUsd) ? traceUsd : 0));
}

export function paintSessions(sec, report, { labelOf = (id) => id, engine = null, state = null, live = false, logLevel = 'advanced', trays = null } = {}) {
  const doc = sec.ownerDocument;
  const sessions = report && Array.isArray(report.sessions) ? report.sessions : [];
  const engineCost = engineReportsCost(engine || (sessions[0] && sessions[0].engine) || null);
  const runStatus = state && typeof state.status === 'string' ? state.status : null;
  const trayOf = trays || (state && manifestSessions(state.stepper).length ? decorFromState(state, { live, now: Date.now() }).sessions : {});
  const list = el(doc, 'div', 'rs-list');
  for (const s of sessions) {
    list.appendChild(renderSessionCard(s, { doc, labelOf, engineCost: s && s.engine ? engineReportsCost(s.engine) : engineCost, runStatus, live, logLevel, runEngine: engine, membersUsd: membersUsdOf(state, s),
      outsideUsd: outsideUsdOf(state, s, live), tray: trayOf[s.sid] || null }));
  }
  if (!sessions.length) list.appendChild(el(doc, 'p', 'empty-line', live ? 'No session has started in this run yet.' : 'No session of this run left a trace.'));
  const outside = state ? outsideRows(state, report) : [];
  if (outside.length) list.appendChild(renderOutsideCard(outside, { doc, labelOf, engineCost }));
  sec.replaceChildren(list);
}

const stateSig = (st, trays) => (st ? [st.status, ...(Array.isArray(st.steps) ? st.steps : []).map((r) => (r ? `${r.executionId}|${r.status}|${r.session ? r.session.sid : ''}|${r.queued ? 1 : 0}|${r.activeMs || 0}|${r.costUsd || 0}` : '')),
  ...Object.entries(trays || {}).map(([sid, t]) => `${sid}:${t && t.status}`),
  ...Object.entries(st.sessionHosts && typeof st.sessionHosts === 'object' ? st.sessionHosts : {}).map(([sid, h]) => `${sid}=${h && h.status}|${h && h.costUsd}`)].join('\n') : '');

export function paintSessionsTab(sec, opts = {}) {
  const { runId, state = null, live = false, labelOf, engine = null, logLevel = 'advanced', seq, trays = null, fetchImpl = globalThis.fetch } = opts;
  if (!sec || !runId) return Promise.resolve(null);
  sec.__rsOpts = opts;
  const c = cache.get(runId) || { at: 0, data: null, inflight: null, live: false, failed: false };
  cache.delete(runId);
  cache.set(runId, c);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  const sig = `${live}|${stateSig(state, trays)}`;
  const paint = (data) => {
    if (!data) {
      if (c.failed && !c.data) sec.replaceChildren(el(sec.ownerDocument, 'p', 'empty-line', 'The sessions could not be loaded. Open the tab again to retry.'));
      return;
    }
    if (sec.__rsData === data && sec.__rsSig === sig) return;
    sec.__rsData = data;
    sec.__rsSig = sig;
    paintSessions(sec, data, { labelOf, engine, state, live, logLevel, trays });
  };
  if (c.data) paint(c.data);
  else if (!sec.firstChild) sec.appendChild(el(sec.ownerDocument, 'p', 'empty-line', 'Loading the sessions…'));
  const fetchOnce = () => {
    const asked = seq;
    return Promise.resolve()
      .then(() => fetchImpl(`/api/runs/${encodeURIComponent(runId)}/sessions`))
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        c.failed = !data;
        if (data) {
          // Why: Set it for a failed read and reopening the tab asks nothing until the run writes a trace record.
          c.seq = asked;
          const text = JSON.stringify(data);
          if (text !== c.text) { c.data = data; c.text = text; }
        }
        return c.data;
      })
      .catch(() => { c.failed = true; return c.data; })
      .finally(() => { c.at = Date.now(); c.live = live; });
  };
  const news = seq === undefined || seq !== c.seq;
  const stale = !c.at || (live ? news && Date.now() - c.at > LIVE_TTL_MS : (c.live || c.failed));
  const trailing = () => {
    if (sec.__rsTrailing) return;
    sec.__rsTrailing = setTimeout(() => {
      sec.__rsTrailing = null;
      if (sec.isConnected && !sec.hidden) paintSessionsTab(sec, sec.__rsOpts);
    }, Math.max(0, LIVE_TTL_MS - (Date.now() - c.at)) + 1);
    sec.__rsTrailing.unref?.();
  };
  if (!stale) {
    if (live && news) trailing();
    return Promise.resolve(c.data);
  }
  const settle = (p) => { c.inflight = p; p.finally(() => { if (c.inflight === p) c.inflight = null; }); };
  if (!c.inflight) {
    c.inflightLive = live;
    settle(fetchOnce());
  } else if (c.inflightLive && !live) {
    c.inflightLive = false;
    settle(c.inflight.then(() => fetchOnce()));
  } else if (live && seq !== undefined) {
    c.inflight.then(() => { if (seq !== c.seq) trailing(); });
  }
  return c.inflight.then((data) => { paint(data); return data; });
}

export function _resetSessionsCache() { cache.clear(); }
