import { levelAtLeast } from '../ui-level.mjs';
import { manifestPortsFn, manifestTemplate } from '../../../src/shared/graph/manifest.mjs';
import { DEFAULT_MAX_CYCLES, KEYED_KINDS } from '../../../src/shared/graph/constants.mjs';
import { fanLines } from '../../../src/shared/graph/geometry.mjs';
import { stepAux, fmtAuxCalls, floorText } from '../../../src/shared/cost/breakdown.mjs';
import { engineReportsCost, engineLabel, sessionSupport, SESSION_SUBAGENTS_VERIFIED } from '../../../src/shared/engine-switch.mjs';
import { sessionsOf, isMemberDispatch, SESSION_DEFAULT_LABEL } from '../../../src/shared/graph/sessions.mjs';
import { loopSpans } from '../../../src/shared/graph/steps.mjs';
import { ledgerRows, statusOf, TERMINAL_RUN, TERMINAL_ROW } from '../../../src/shared/run-steps.mjs';
import { fmtUsd as usdText, fmtDuration, dueTime } from '../../../src/shared/format.mjs';
import { plural } from '../../../src/shared/text.mjs';

export const QUIESCENCE_WARNING = 'finished at quiescence: End not reached';

const TITLE_MAX = 40;
const SUB_SQUARE_CAP = 24;
const STRIP_LED_CAP = 6;

export { manifestPortsFn, manifestTemplate };

export const fmtDur = (ms) => fmtDuration(ms, { empty: '0s' });

export const fmtUsd = (n) => usdText(n, { empty: '$0.00', round: 'fixed' });

export function isGraphManifest(stepper) {
  return !!(stepper && stepper.version === 2 && stepper.graph && Array.isArray(stepper.graph.nodes));
}
export function manifestNodes(stepper) {
  return isGraphManifest(stepper) ? stepper.graph.nodes.filter(Boolean) : [];
}
export function manifestWires(stepper) {
  return isGraphManifest(stepper) && Array.isArray(stepper.graph.wires) ? stepper.graph.wires.filter(Boolean) : [];
}
export function manifestAgents(stepper) {
  const out = {};
  for (const n of manifestNodes(stepper)) {
    if (KEYED_KINDS.includes(n.kind) && n.key && !out[n.key]) {
      out[n.key] = { displayName: n.label || n.key, color: n.color || '', icon: n.icon || '', ...(n.iconImage ? { iconImage: n.iconImage } : {}), ...(n.kind === 'script' ? { runtime: n.runtime || '' } : {}) };
    }
  }
  return out;
}
const nodeById = (stepper, id) => manifestNodes(stepper).find((n) => n.id === id) || null;

function rowsByNode(rows) {
  const map = new Map();
  for (const r of rows) {
    if (r.nodeId == null) continue;
    if (!map.has(r.nodeId)) map.set(r.nodeId, []);
    map.get(r.nodeId).push(r);
  }
  return map;
}

export function rowMs(row, now, live) {
  if (!row) return 0;
  const base = Number(row.activeMs) || 0;
  if (!live || !row.runningSince) return base;
  return base + Math.max(0, (now || Date.now()) - new Date(row.runningSince).getTime());
}

const LEGACY_SCOPE_RE = /^(\S+) read or wrote (\d+) paths? outside its checkout: (.*?)(?:, …)? \(see executions\.ndjson\)$/;

function legacyScopeNotice(text) {
  const m = LEGACY_SCOPE_RE.exec(String(text));
  if (!m) return null;
  const notable = m[3].split(', ').filter(Boolean).map((path) => ({ path, tool: null }));
  return { nodeId: m[1], executionId: null, count: Math.max(Number(m[2]) || 0, notable.length), cross: false, notable };
}

function foldScope(notices, stepper) {
  const groups = new Map();
  const all = new Set();
  let hidden = 0;
  let cross = false;
  for (const n of notices) {
    if (!n || typeof n !== 'object' || typeof n.nodeId !== 'string') continue;
    const list = Array.isArray(n.notable) ? n.notable.filter((p) => p && typeof p.path === 'string') : [];
    let g = groups.get(n.nodeId);
    if (!g) {
      const node = nodeById(stepper, n.nodeId);
      g = { nodeId: n.nodeId, label: (node && (node.label || node.id)) || n.nodeId, seen: new Map(), hidden: 0 };
      groups.set(n.nodeId, g);
    }
    for (const p of list) {
      if (!g.seen.has(p.path)) g.seen.set(p.path, { path: p.path, tool: p.tool ?? null, ...(p.cross === true ? { cross: true } : {}) });
      all.add(p.path);
    }
    const more = Math.max(0, (Number(n.count) || 0) - list.length);
    g.hidden += more;
    hidden += more;
    if (n.cross === true || list.some((p) => p.cross === true)) cross = true;
  }
  if (!groups.size) return null;
  return {
    steps: groups.size, files: all.size + hidden, cross,
    groups: [...groups.values()].map((g) => ({ nodeId: g.nodeId, label: g.label, count: g.seen.size + g.hidden, paths: [...g.seen.values()] })),
  };
}

export function scopeSummaryText(scope) {
  return `${plural(scope.steps, 'step')} touched ${plural(scope.files, 'file')} outside the checkout`;
}

export function decorFromState(st, { live = true, now = Date.now(), subsOf = null, lastLines = null, modelLabel = null, sessionVerified = SESSION_SUBAGENTS_VERIFIED } = {}) {
  const state = st || {};
  const stepper = state.stepper || null;
  const nodes = manifestNodes(stepper);
  const wires = manifestWires(stepper);
  const runStatus = String(state.status || '').toLowerCase();
  const resolved = !live || TERMINAL_RUN.has(runStatus);
  const rows = ledgerRows(state);
  const grouped = rowsByNode(rows);
  const stepByExec = new Map(rows.map((r) => [r.executionId, r]));
  const rowFor = (a) => stepByExec.get(a.executionId)
    || (grouped.get(a.nodeId) || []).filter((r) => r.parentExecutionId === a.executionId).pop() || null;
  const activeList = (Array.isArray(state.active) ? state.active : []).filter((a) => {
    if (!a) return false;
    const own = stepByExec.get(a.executionId);
    return !own || !TERMINAL_ROW.has(own.status);
  });
  const activeSet = new Set(activeList.map((a) => a.nodeId));
  const ctx = { active: activeSet, resolved, runStatus };

  const status = {};
  const colors = {};
  for (const node of nodes) {
    status[node.id] = statusOf(node, grouped.get(node.id) || [], ctx);
    colors[node.id] = node.color || '';
  }

  const keyed = nodes.filter((n) => KEYED_KINDS.includes(n.kind));
  const progress = { done: keyed.filter((n) => status[n.id] === 'done').length, total: keyed.length };

  const startedAt = (a) => {
    const r = rowFor(a);
    const t = r && r.startedAt ? Date.parse(r.startedAt) : NaN;
    return Number.isFinite(t) ? t : 0;
  };
  const activeNodes = activeList
    .map((a) => {
      const node = nodeById(stepper, a.nodeId);
      return { nodeId: a.nodeId, executionId: a.executionId || null,
        label: (node && (node.label || node.id)) || a.nodeId, color: (node && node.color) || '', _t: startedAt(a) };
    })
    .sort((x, y) => y._t - x._t)
    .map(({ _t, ...a }) => a);

  const endReached = state.endReached === true;
  const endNode = nodes.find((n) => n.kind === 'end') || null;
  const endResult = endReached && state.result && endNode ? buildEndResult(endNode, state.result) : null;

  const legacyScope = [];
  const warnings = (Array.isArray(state.warnings) ? state.warnings : []).filter(Boolean).filter((w) => {
    if (!LEGACY_SCOPE_RE.test(String(w))) return true;
    if (!legacyScope.includes(w)) legacyScope.push(w);
    return false;
  });
  const scope = foldScope([...(Array.isArray(state.scopeNotices) ? state.scopeNotices : []), ...legacyScope.map(legacyScopeNotice)], stepper);
  const quiescent = runStatus === 'done' && state.endReached === false;
  if (quiescent && !warnings.includes(QUIESCENCE_WARNING)) warnings.push(QUIESCENCE_WARNING);

  const deliveries = state.wireDeliveries && typeof state.wireDeliveries === 'object' ? state.wireDeliveries : {};
  const loopDeliveries = wires.reduce((a, w) => a + (w.loop ? (Number(deliveries[w.id]) || 0) : 0), 0);

  const decor = {
    version: 2, live, resolved, runStatus, status, colors,
    footers: {}, totals: {}, liveWireIds: [], loopBadges: {}, gate: null,
    endResult, progress, activeNodes, warnings, quiescent, scope,
    executions: rows.length, loopDeliveries,
    nodeIds: nodes.map((n) => n.id), wireIds: wires.map((w) => w.id), expanded: null, sessions: {},
  };
  decorateExecutions(decor, { stepper, nodes, wires, grouped, rows, activeList, rowFor, stepByExec, state, now, live, subsOf, lastLines, status,
    modelLabel: typeof modelLabel === 'function' ? modelLabel : (id) => id });
  decorateSessions(decor, { stepper, nodes, grouped, rowFor, state, now, runStatus, sessionVerified });
  return decor;
}

function buildEndResult(endNode, result) {
  const path = result && result.path ? String(result.path) : null;
  const rel = path ? path.split('/').filter(Boolean).pop() : null;
  return { nodeId: endNode.id, path, rel, text: path ? rel : 'completed', kind: path ? 'path' : 'void' };
}

export function rowLabel(node, row) {
  if (row.kind === 'task') {
    const t = String(row.title || '').trim();
    return truncate(t || `cycle ${row.ordinal}`);
  }
  const base = `cycle ${row.ordinal}`;
  const loopIns = new Set(((node && node.ports && node.ports.inputs) || []).filter((p) => p && p.loop).map((p) => p.id));
  const port = ((row.trigger && row.trigger.freshPorts) || []).find((p) => loopIns.has(p));
  return port ? `${base} · ${port}` : base;
}

function truncate(s) {
  return s.length > TITLE_MAX ? `${s.slice(0, TITLE_MAX - 1)}…` : s;
}

const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const sumUsd = (rows) => round2(rows.reduce((a, r) => a + (Number(r.costUsd) || 0), 0));

export function stripText(rows, { unpriced = false } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return '';
  const total = sumUsd(list);
  const runs = `${list.length} ${list.length === 1 ? 'run' : 'runs'}`;
  return total > 0 && !unpriced ? `${runs} · ${fmtUsd(total)}` : runs;
}

const ledOf = (status) => (status === 'start' ? 'active' : (status || 'pending'));

export function execBandLayout(label, right) {
  const l = String(label || '');
  const r = String(right || '');
  if (!r) return { units: 1, stack: false, l2: false };
  if (l.length * 5.8 + r.length * 6.1 <= 168) return { units: 1, stack: false, l2: false };
  const l2 = l.length * 5.8 > 180;
  return { units: l2 ? 3 : 2, stack: true, l2 };
}

function awayOf(row, reviewModels, modelLabel) {
  const ax = stepAux(row).away;
  if (!ax) return null;
  const model = reviewModels.get(row.executionId) || null;
  return { ...ax, model, modelText: model ? modelLabel(model) : null };
}

const awayTitle = (a, floorShown) => ['Away mode', a.calls ? fmtAuxCalls('away', a.calls) : '', a.stopped ? `${a.stopped} stopped` : '',
  floorShown ? 'not in total' : ''].filter(Boolean).join(' · ');

function handOffs(list) {
  let usd = 0;
  let calls = 0;
  for (const row of list) {
    const s = stepAux(row).session;
    if (s) { usd += s.usd; calls += s.calls; }
  }
  return calls > 0 ? { usd, calls } : null;
}

function decorateExecutions(decor, ctx) {
  const { nodes, wires, grouped, activeList, rowFor, state, now, live, subsOf, lastLines, status, modelLabel } = ctx;
  const unpricedOn = (node) => !engineReportsCost(node?.engine || state?.runEngine);
  const inSession = (row) => sessionRowLine(row, state && state.sessionHosts);

  for (const node of nodes) {
    const list = grouped.get(node.id) || [];
    const subs = typeof subsOf === 'function' ? (subsOf(node.id) || []).filter((s) => !isMemberDispatch(s)) : [];
    const reviewModels = new Map();
    for (const s of subs) if (s && s.subagentType === 'night-decider' && s.stepKey && s.runModel) reviewModels.set(s.stepKey, s.runModel);
    const flow = !KEYED_KINDS.includes(node.kind);
    const script = node.kind === 'script';
    const unpriced = unpricedOn(node);
    const rows = list.map((row) => {
      const durMs = flow ? 0 : rowMs(row, now, live);
      const costUsd = flow || script ? 0 : round2(row.costUsd);
      const away = flow || script ? null : awayOf(row, reviewModels, modelLabel);
      const where = inSession(row);
      return {
        executionId: row.executionId, nodeId: node.id,
        kind: row.kind === 'task' ? 'task' : 'cycle',
        ordinal: Number(row.ordinal ?? row.cycle) || 1,
        label: rowLabel(node, row), led: ledOf(row.status),
        dur: !flow && row.activeMs != null ? fmtDur(durMs) : '',
        cost: flow || script || unpriced ? '' : fmtUsd(costUsd),
        exit: script && row.exitCode != null ? `exit ${row.exitCode}` : '',
        durMs, costUsd, flow,
        ...(away ? { away } : {}),
        ...(where ? { title: where } : {}),
      };
    });

    const fan = subs.length
      ? { leds: subs.slice(0, SUB_SQUARE_CAP).map((s) => (s && s.status === 'running' ? 'run' : 'done')), count: subs.length }
      : null;

    if (rows.length || fan) {
      decor.footers[node.id] = { rows, summary: stripText(rows, { unpriced }), leds: rows.map((r) => r.led), fan };
    }
    const liveLine = script && live && status[node.id] === 'active' && lastLines && typeof lastLines.get === 'function' ? lastLines.get(node.id) : null;
    if (liveLine) {
      if (!decor.footers[node.id]) decor.footers[node.id] = { rows: [], summary: '', leds: [], fan: null };
      decor.footers[node.id].live = String(liveLine);
    }
    if (rows.length && !flow) {
      const durMs = rows.reduce((a, r) => a + r.durMs, 0);
      const costUsd = sumUsd(rows);
      decor.totals[node.id] = {
        durMs, dur: fmtDur(durMs), costUsd, cost: script || unpriced ? '' : fmtUsd(costUsd),
        hasStep: rows.some((r) => r.dur !== ''),
      };
      const hand = script || unpriced ? null : handOffs(list);
      if (hand) decor.totals[node.id].title = `incl. ${fmtUsd(hand.usd)} session ${hand.calls === 1 ? 'hand-off' : 'hand-offs'}`;
      const aw = rows.filter((r) => r.away).map((r) => r.away);
      if (aw.length) {
        const a = aw.reduce((t, x) => ({ usd: t.usd + x.usd, calls: t.calls + x.calls, stopped: t.stopped + x.stopped,
          floorUsd: x.floorUsd == null ? t.floorUsd : (t.floorUsd || 0) + x.floorUsd }), { usd: 0, calls: 0, stopped: 0, floorUsd: null });
        const floor = a.calls > 0 ? '' : floorText(a.floorUsd, fmtUsd);
        decor.totals[node.id].away = { ...a, text: a.calls > 0 ? fmtUsd(a.usd) : floor, title: awayTitle(a, !!floor) };
      }
    }
  }

  if (live && !decor.resolved) {
    const ants = new Set();
    for (const a of activeList) {
      const row = rowFor(a);
      for (const id of (row && row.trigger && row.trigger.wireIds) || []) ants.add(id);
    }
    decor.liveWireIds = [...ants];
  }

  const deliveries = state.wireDeliveries && typeof state.wireDeliveries === 'object' ? state.wireDeliveries : {};
  for (const w of wires) {
    if (!w.loop) continue;
    const n = Number(deliveries[w.id]) || 0;
    if (n < 1) continue;
    const max = Number(w.maxCycles) || DEFAULT_MAX_CYCLES;
    decor.loopBadges[w.id] = { n, max, text: `${n}×`, title: `${n} of ${max} cycles` };
  }

  const g = state.gate && typeof state.gate === 'object' ? state.gate : null;
  if (g && g.wireId) {
    const wire = wires.find((w) => w.id === g.wireId) || null;
    const nodeId = g.fromNode || (wire && wire.from && wire.from.node) || null;
    if (nodeId) decor.gate = { nodeId, wireId: g.wireId, askId: g.askId || null };
  }
}

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const times = (n) => (n === 1 ? 'once' : `${n} times`);
function noSummaryFallback(spec, engine, sessionVerified, ended, ran) {
  if (spec.members.length < 2) return 'one step';
  if (spec.settings.mode !== 'shared' && !sessionSupport(engine, { verified: sessionVerified }).subagents) return `sub-agents are not available on ${engineLabel(engine)} yet`;
  return ended || ran ? '' : undefined;
}

export function sessionReasonText(reason) {
  return String(reason ?? '').replace('the Labs flag sessionGroups is off', 'the One session Labs flag is off');
}

export function sessionRowLine(step, sessionHosts) {
  const ref = step && step.session && typeof step.session === 'object' ? step.session : null;
  if (!ref || typeof ref.sid !== 'string' || !ref.sid) return '';
  const s = sessionHosts && typeof sessionHosts === 'object' && Object.hasOwn(sessionHosts, ref.sid) ? sessionHosts[ref.sid] : null;
  const label = (s && typeof s.label === 'string' && s.label) || SESSION_DEFAULT_LABEL;
  const n = ref.turnId == null ? '' : String(ref.turnId).split(':').pop();
  return [`Inside session ${label}`, n ? `turn ${n}` : '', ref.dispatchId ? `dispatch ${ref.dispatchId}` : ''].filter(Boolean).join(' · ');
}

function decorateSessions(decor, ctx) {
  const { stepper, nodes, grouped, rowFor, state, now, runStatus, sessionVerified } = ctx;
  if (!nodes.some((n) => n && n.config && n.config.session != null)) return;
  const specs = sessionsOf(manifestTemplate(stepper), manifestPortsFn(stepper));
  const hosts = state.sessionHosts && typeof state.sessionHosts === 'object' ? state.sessionHosts : {};
  const engine = state.runEngine || 'claude';
  const engineText = engineLabel(engine);
  const labelOf = (id) => { const n = nodeById(stepper, id); return (n && (n.label || n.id)) || id; };
  const flowCard = (id) => { const n = nodeById(stepper, id); return !!n && !KEYED_KINDS.includes(n.kind); };
  const loopsBack = loopSpans(stepper)
    .flatMap((s) => s.senders.flatMap((f) => s.targets.filter((t) => t !== f).map((t) => [f, t])));
  for (const spec of specs) {
    const sid = spec.sid;
    const members = spec.members;
    const mine = new Set(members);
    const summary = hosts[sid] && typeof hosts[sid] === 'object' ? hosts[sid] : null;
    const first = nodeById(stepper, members[0]);
    const sessionUnpriced = !engineReportsCost((first && first.engine) || engine);
    const label = (summary && summary.label) || spec.settings.label || SESSION_DEFAULT_LABEL;
    const mode = (summary && summary.mode) || spec.settings.mode || 'subagents';
    const ran = members.some((id) => (grouped.get(id) || []).length > 0);
    const why = summary ? (summary.mode === 'separate' ? sessionReasonText(summary.modeReason) : null)
      : noSummaryFallback(spec, engine, sessionVerified, decor.resolved && runStatus !== 'paused' && runStatus !== 'interrupted', ran);
    const fallback = why === undefined ? null : why !== null;
    const st = members.map((id) => decor.status[id] || 'pending');
    const lastRow = (id) => { const list = grouped.get(id) || []; return list[list.length - 1] || null; };
    const queued = (id) => { const r = lastRow(id); return !!(r && r.queued === true); };
    const activeMembers = decor.activeNodes.filter((a) => mine.has(a.nodeId));
    const curEntry = activeMembers.find((a) => !queued(a.nodeId)) || activeMembers[0] || null;
    const curRow = curEntry ? rowFor(curEntry) : null;
    const ordinal = curRow ? Number(curRow.ordinal ?? curRow.cycle) || 1 : 1;
    const current = curEntry ? { nodeId: curEntry.nodeId, label: labelOf(curEntry.nodeId), cycleText: ordinal > 1 ? `cycle ${ordinal}` : '' } : null;
    const turns = summary && finite(summary.turns) ? summary.turns : 0;
    const shared = mode === 'shared';
    const gateHere = !!(decor.gate && mine.has(decor.gate.nodeId));
    const ord = (id) => { const list = grouped.get(id) || []; const r = list[list.length - 1]; return r ? Number(r.ordinal ?? r.cycle) || 1 : 0; };
    const midCycle = loopsBack.some(([f, t]) => mine.has(f) && mine.has(t) && ord(t) > ord(f));
    const back = gateHere || midCycle;
    const allDone = st.every((x) => x === 'done' || x === 'skipped');
    const started = st.some((x) => x !== 'pending');
    const stepsWord = shared ? plural(members.length, 'step') : plural(members.length, 'sub-agent');
    let status;
    let tail;
    if (runStatus === 'interrupted' && started && (!allDone || back)) {
      status = 'interrupted'; tail = 'Interrupted · resume continues this session';
    } else if (current && curRow && curRow.kind === 'task') {
      status = 'waiting'; tail = `waiting · ${current.label}'s tasks run on their own`;
    } else if (current) {
      status = 'active'; tail = current.cycleText ? `${current.label} · ${current.cycleText}` : current.label;
    } else if (st.includes('paused') || (runStatus === 'paused' && started && (!allDone || back))) {
      status = 'paused';
      const t = now || Date.now();
      const reset = state.pauseReason === 'usage_limit' && new Date(state.limitResetAt || NaN).getTime() > t ? dueTime(state.limitResetAt, t) : '';
      tail = state.pauseReason === 'usage_limit' ? `Paused · usage limit${reset ? ` · resets ${reset}` : ''}` : 'Paused · resumes in this session';
    } else if (st.includes('error')) {
      status = 'error'; tail = `Failed in ${labelOf(members[st.indexOf('error')])}`;
    } else if (st.includes('stopped')) {
      status = 'stopped'; tail = 'Stopped';
    } else if (st.every((x) => x === 'skipped')) {
      status = 'skipped'; tail = 'Skipped';
    } else if (!decor.resolved && allDone && back) {
      status = 'waiting'; tail = gateHere ? 'waiting for an answer' : 'waiting';
    } else if (allDone) {
      status = 'done'; tail = `Done · ${shared ? plural(st.filter((x) => x === 'done').length, 'step') : plural(st.filter((x) => x === 'done').length, 'sub-agent')} · ${plural(turns, 'turn')}`;
    } else if (st.every((x) => x === 'pending')) {
      status = 'pending'; tail = stepsWord;
    } else if (!decor.resolved) {
      const outside = decor.activeNodes.find((a) => !mine.has(a.nodeId) && !flowCard(a.nodeId));
      status = 'waiting'; tail = gateHere ? 'waiting for an answer' : outside ? `waiting for ${outside.label}` : 'waiting';
    } else {
      status = 'stopped'; tail = 'Stopped';
    }
    const text = fallback ? `${label} · ${engineText} · Separate sessions${why ? ` · ${why}` : ''}` : `${label} · ${engineText} · ${tail}`;
    const durMs = members.reduce((a, id) => a + ((decor.totals[id] && decor.totals[id].durMs) || 0), 0);
    const priced = members.some((id) => (grouped.get(id) || []).some((r) => finite(r.costUsd)));
    const costUsd = priced ? round2(members.reduce((a, id) => a + ((decor.totals[id] && decor.totals[id].costUsd) || 0), 0))
      : (summary && finite(summary.costUsd) ? round2(summary.costUsd) : null);
    const overheadUsd = summary && finite(summary.hostOverheadUsd) ? round2(summary.hostOverheadUsd) : null;
    const cost = sessionUnpriced || costUsd == null ? '' : fmtUsd(costUsd);
    const dur = fmtDur(durMs);
    const restarts = summary && finite(summary.restarts) ? summary.restarts : 0;
    const rotations = summary && finite(summary.rotations) ? summary.rotations : 0;
    const runsOf = (id) => new Set((grouped.get(id) || []).map((r) => r.parentExecutionId || r.executionId)).size;
    const perMember = members.map((id) => `${labelOf(id)} ×${runsOf(id)}`).join(', ');
    const title = [
      text,
      fallback ? `Separate ${engineText} sessions${why ? ` · ${why}` : ''}`
        : shared ? `One ${engineText} conversation` : `One ${engineText} session · main agent ${(summary && summary.hostModel) || 'default model'}`,
      ran ? `${turns > 0 ? `${plural(turns, 'turn')} · ` : ''}runs: ${perMember}` : '',
      [dur, cost ? `${cost}${overheadUsd != null && !sessionUnpriced && !shared ? ` incl. ${fmtUsd(overheadUsd)} hand-offs` : ''}` : ''].filter(Boolean).join(' · '),
      restarts > 0 ? `restarted fresh ${times(restarts)}` : '',
      rotations > 0 ? `rotated ${times(rotations)}` : '',
    ].filter(Boolean).join('\n');
    const phrase = status === 'active' && !fallback
      ? `running ${current.label}${turns > 0 ? `, turn ${turns}` : ''}`
      : (fallback ? `Separate sessions${why ? ` · ${why}` : ''}` : tail).replace(/ · /g, ', ').replace(/^./, (ch) => ch.toLowerCase());
    decor.sessions[sid] = {
      sid, members: [...members], status, label, engine, fallback, mode, current, turns, restarts,
      durMs, dur, costUsd, cost, overheadUsd, text,
      right: [turns > 0 ? `turn ${turns}` : '', dur, cost].filter(Boolean).join(' · '),
      title, aria: `${label}: ${members.map(labelOf).join(', ')}. ${phrase}`,
    };
    for (const id of members) {
      if (!queued(id) || !decor.footers[id]) continue;
      const busy = current && current.nodeId !== id ? current.label : null;
      decor.footers[id].queued = true;
      decor.footers[id].live = busy ? `queued · waiting for ${busy}` : 'queued · waiting for its session';
    }
  }
}

function awayBands(r) {
  const a = r.away;
  if (!a) return [];
  const out = [];
  if (a.calls > 0) {
    const label = [fmtAuxCalls('away', a.calls), a.modelText].filter(Boolean).join(' · ');
    out.push({ kind: 'away', executionId: r.executionId, variant: 'booked', label, title: `Away mode · ${label}`, right: fmtUsd(a.usd) });
  }
  if (a.stopped > 0) {
    const label = a.stopped === 1 ? 'review stopped' : `${a.stopped} reviews stopped`;
    const right = floorText(a.floorUsd, fmtUsd);
    out.push({ kind: 'away', executionId: r.executionId, variant: 'stopped', label, title: `Away mode · ${label}${right ? ' · not in total' : ''}`, right });
  }
  return out;
}

export function applyDecor(view, decor) {
  if (!view || !decor) return;
  const full = decor.detail !== undefined ? !!decor.detail : levelAtLeast('expert');
  const expanded = full ? (decor.expanded || null) : null;
  for (const nodeId of decor.nodeIds || []) {
    view.setStatus(nodeId, decor.status[nodeId] || 'pending');
    view.setNodeChrome(nodeId, {
      color: decor.colors[nodeId] || '',
      gate: decor.gate && decor.gate.nodeId === nodeId
        ? { wireId: decor.gate.wireId, title: 'waiting on a loop gate. Open the question panel' } : null,
      totals: full ? (decor.totals[nodeId] || null) : null,
    });
    const foot = full ? (decor.footers[nodeId] || null) : null;
    const bands = [];
    if (foot && foot.fan) {
      bands.push({ kind: 'fan', leds: foot.fan.leds, count: foot.fan.count, lines: fanLines(foot.fan.leds.length) });
    }
    if (foot && foot.rows.length) {
      bands.push({ kind: 'strip', leds: foot.leds.slice(0, STRIP_LED_CAP), summary: foot.summary, expanded: expanded === nodeId });
      if (expanded === nodeId) {
        for (const r of foot.rows) {
          const right = [r.dur, r.cost || r.exit].filter(Boolean).join(' · ');
          bands.push({ kind: 'exec', executionId: r.executionId, led: r.led, label: r.label,
            right, ...execBandLayout(r.label, right), ...(r.title ? { title: r.title } : {}) });
          bands.push(...awayBands(r));
        }
      }
    }
    if (foot && foot.live) bands.push({ kind: 'live', text: foot.live });
    if (decor.endResult && decor.endResult.nodeId === nodeId) {
      bands.push({ kind: 'result', text: decor.endResult.text, path: decor.endResult.path });
    }
    view.setFooter(nodeId, bands);
  }
  for (const wireId of decor.wireIds || []) view.setWireBadge(wireId, full ? (decor.loopBadges[wireId] || null) : null);
  view.setWireLive(decor.liveWireIds || []);
  if (typeof view.setSessionChrome !== 'function') return;
  for (const [sid, s] of Object.entries(decor.sessions || {})) {
    const right = full ? s.right : null;
    if (s.fallback === null) view.setSessionChrome(sid, { status: s.status, right, text: null, title: null, aria: null });
    else view.setSessionChrome(sid, { status: s.status, text: s.text, right, title: s.title, aria: s.aria, fallback: s.fallback });
  }
}
