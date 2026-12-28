import { BOOKEND_EXECUTION_IDS, KEYED_KINDS } from '../shared/graph/constants.mjs';
import { awayAnswersSummary } from '../shared/away-mode/labels.mjs';
import { usageLimitSwitches, engineLabel, runCostLabel, engineReportsCost } from '../shared/engine-switch.mjs';
import { readyEnginesCached } from '../core/engines/ready-cache.mjs';
import { shortHelp } from '../shared/forms/project.mjs';
import { fmtUsd } from '../shared/format.mjs';
import { pauseWord } from '../shared/pause-words.mjs';
import { ledgerRows, sessionHistoryShown, sessionNeverHosted } from '../shared/run-steps.mjs';
import { clip, plural } from '../shared/text.mjs';

const nodesOf = (m) => ((m && m.graph && m.graph.nodes) || []).filter(Boolean);
const wiresOf = (m) => ((m && m.graph && m.graph.wires) || []).filter(Boolean);
const nodeOf = (m, id) => nodesOf(m).find((n) => n.id === id) || null;
const labelOf = (m, id) => { const n = nodeOf(m, id); return (n && (n.label || n.id)) || id; };
const base = (p) => String(p || '').split('/').filter(Boolean).pop() || '';
const MARKED_FLOW = new Set(['and', 'or', 'combine']);

export function fmtDur(ms) {
  const s = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`;
}
const usd = (n) => fmtUsd(n, { empty: '$0.00', round: 'fixed' });

export const pauseReasonWords = (reason) => pauseWord(reason, 'lower') || String(reason).replace(/_/g, ' ');

function loopSource(ev, node, m) {
  const loopIns = new Set(((node && node.ports && node.ports.inputs) || []).filter((p) => p && p.loop).map((p) => p.id));
  const trig = ev.trigger || {};
  const port = (trig.freshPorts || []).find((p) => loopIns.has(p));
  if (!port) return '';
  const wire = wiresOf(m).find((w) => (trig.wireIds || []).includes(w.id) && w.to && w.to.port === port);
  return wire ? ` · ${port} ← ${labelOf(m, wire.from.node)}` : ` · ${port}`;
}

function flowMarker(node, m, color) {
  const kind = String(node.kind).toUpperCase();
  const out = wiresOf(m).find((w) => w.from && w.from.node === node.id);
  return color('dim', out ? ` · ${kind} → ${labelOf(m, out.to.node)}` : ` · ${kind}`);
}

export function formatExecLine(ev, manifest, { color = (n, s) => s, engine = null } = {}) {
  if (!ev || !ev.nodeId) return '';
  if (BOOKEND_EXECUTION_IDS.includes(ev.executionId)) return '';
  const m = manifest || {};
  const node = nodeOf(m, ev.nodeId);
  const label = labelOf(m, ev.nodeId);
  if (ev.kind === 'task') {
    if (ev.status !== 'start') return '';
    const n = ev.taskIndex, t = ev.taskTotal;
    const which = Number.isFinite(n) && Number.isFinite(t) ? ` ${n}/${t}` : '';
    return `  ${color('cyan', '▶')} task${which}${ev.title ? ` · ${ev.title}` : ''}`;
  }
  if (node && node.kind === 'end') {
    if (ev.status !== 'done') return '';
    const wire = wiresOf(m).find((w) => ((ev.trigger && ev.trigger.wireIds) || []).includes(w.id));
    const from = wire ? ` ← ${labelOf(m, wire.from.node)}.${wire.from.port}` : '';
    const r = ev.result || {};
    const tail = r.path ? ` → ${base(r.path)}` : (r.value != null ? ` → ${String(r.value)}` : '');
    return `${color('bold', '■')} ${label}${from}${tail}`;
  }
  if (node && !KEYED_KINDS.includes(node.kind)) {
    if (ev.status !== 'done') return '';
    return `${color('green', '✓')} ${label}${MARKED_FLOW.has(node.kind) ? flowMarker(node, m, color) : ''}`;
  }
  const ord = ` #${ev.ordinal ?? 1}`;
  if (ev.status === 'start') return `${color('cyan', '▶')} ${label}${ord}${loopSource(ev, node, m)}`;
  if (ev.status === 'paused') return `${color('yellow', '⏸')} ${label}${ord}  paused`;
  const dur = ev.durationMs != null ? `  ${fmtDur(ev.durationMs)}` : '';
  if (ev.status === 'error') return `${color('red', '✗')} ${label}${ord}${dur}: ${ev.error || 'failed'}`;
  if (ev.status !== 'done') return '';
  const cost = node && node.kind === 'script'
    ? (ev.exitCode != null ? ` · exit ${ev.exitCode}` : '')
    : (ev.costUsd != null && (engineReportsCost(node?.engine || engine) || ev.costUsd > 0) ? ` · ${usd(ev.costUsd)}` : '');
  const verdict = ev.verdict ? (ev.verdict.missing ? '; no verdict written (treated as clean)' : ev.verdict.hasBlocking ? '; blocking' : '; clean') : '';
  return `${color('green', '✓')} ${label}${ord}${dur}${cost}${verdict}`;
}

export function formatGateHeader(payload, manifest) {
  const m = manifest || {};
  const wire = wiresOf(m).find((w) => w.id === (payload && payload.wireId)) || null;
  const where = wire ? ` · ${labelOf(m, wire.from.node)} → ${labelOf(m, wire.to.node)}` : '';
  const max = wire && wire.maxCycles ? Number(wire.maxCycles) : null;
  const n = Number(payload && payload.deliveryNo);
  const used = Number.isFinite(n) && n > 0 ? n : max;
  const budget = max ? `  ${used || max}/${max} cycles used` : '';
  return `? Loop gate${where}${budget}`;
}

export function formatResultLine(result) {
  const r = result || {};
  if (r.path) return `Result: ${r.path}`;
  if (r.value != null && r.value !== '') return `Result: ${String(r.value)}`;
  return 'Result: completed';
}

export function formatResumeHints(result, pipelineId, { color = (n, s) => s } = {}) {
  const lines = [`Resume with: ${color('bold', `worca resume ${pipelineId}`)}`];
  for (const e of usageLimitSwitches(result || {}, readyEnginesCached())) {
    lines.push(`Or continue now on ${engineLabel(e)}: ${color('bold', `worca resume ${pipelineId} --engine ${e}`)}`);
  }
  if (result?.reason === 'usage_limit') lines.push(`Or continue now with another model: ${color('bold', `worca resume ${pipelineId} --model <id>`)}`);
  return lines;
}

export function formatTotals({ executions = 0, activeMs = 0, costUsd = 0, engine = 'claude', engines = null } = {}) {
  return `${executions} execution${executions === 1 ? '' : 's'} · ${fmtDur(activeMs)} active · ${runCostLabel(engine, costUsd, usd, engines)}`;
}

export const manifestLabelOf = (manifest) => (id) => labelOf(manifest || {}, id);

const SESSION_MODE_WORDS = { subagents: 'sub-agents', shared: 'one conversation', separate: 'separate sessions' };
const finite = (x) => Number.isFinite(x);
const turnNo = (turnId) => String(turnId ?? '').split(':').pop() || '?';
const sessionUsd = (engine, x) => (finite(x) && engineReportsCost(engine) ? runCostLabel(engine, x, usd) : 'cost unknown');
const tok = (n) => (!finite(n) ? '0' : n >= 999950 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
const SESSION_COLS = [['turn', 6], ['step', 24], ['attempt', 9], ['duration', 10], ['tokens in/out/cache', 21], ['cost', 8], ['source', 9], ['verdict', 0]];
const cols = (cells) => `  ${cells.map((x, i) => (SESSION_COLS[i][1] ? String(x).padEnd(SESSION_COLS[i][1]) : String(x))).join('')}`;
const usdPair = (a, b) => {
  const f = (x, d) => (finite(x) ? `$${x.toFixed(d)}` : 'unknown');
  return f(a, 2) === f(b, 2) && finite(a) && finite(b) && a !== b ? [f(a, 4), f(b, 4)] : [f(a, 2), f(b, 2)];
};
const HISTORY_WORDS = { rotate: 'rotated to a fresh host', restart: 'restarted fresh', resume: 'resumed', pause: 'paused', degrade: 'runs as separate sessions' };
const reasonText = (r) => String(r ?? '').replace('the Labs flag sessionGroups is off', 'the One session Labs flag is off');
function historyText(h) {
  const reason = h.reason && h.reason !== h.kind ? reasonText(h.reason) : null;
  const word = HISTORY_WORDS[h.kind] ?? h.kind;
  if (!reason) return word;
  return h.kind === 'resume' ? `${word} after ${reason}` : h.kind === 'degrade' ? `${word}: ${reason}` : `${word} (${reason})`;
}

const neverHosted = (ev) => ev.mode === 'separate' && ev.hostSessionId == null;

export function formatSessionHostLine(ev, { labelOf: nameOf = (id) => id, color = (n, s) => s } = {}) {
  if (!ev || typeof ev !== 'object') return null;
  const head = `${color('magenta', '◇')} session ${ev.sid} · `;
  switch (ev.transition) {
    case 'open': return ev.mode === 'separate' ? null : `${head}opened (${SESSION_MODE_WORDS[ev.mode] ?? ev.mode} on ${engineLabel(ev.engine)})`;
    case 'degrade': return `${head}runs as separate sessions${ev.reason ? `: ${reasonText(ev.reason)}` : ''}`;
    case 'dispatch': return `${head}dispatch ${nameOf(ev.nodeId) ?? ev.nodeId} (attempt ${ev.attempt}, turn ${turnNo(ev.turnId)})`;
    case 'rotate': return `${head}rotated to a fresh host (${ev.reason})`;
    case 'restart': return neverHosted(ev) ? null : `${head}restarted fresh (${ev.reason})`;
    case 'resume': return neverHosted(ev) ? null : `${head}resumed${ev.reason ? ` after ${ev.reason}` : ''}`;
    case 'watchdog': return ev.level && ev.level !== 'error' ? null : `${head}${color('yellow', `dispatch ${ev.dispatchId} failed: ${ev.reason}`)}`;
    case 'close': {
      const turns = finite(ev.turns) ? ev.turns : 0;
      if (turns === 0 && ev.mode === 'separate') return null;
      return `${head}closed · ${plural(turns, 'turn')}${finite(ev.costUsd) || turns > 0 ? ` · ${sessionUsd(ev.engine, ev.costUsd)}` : ''}`;
    }
    default: return null;
  }
}

export function formatSessionsReport(report, { color = (n, s) => s, labelOf: nameOf = (id) => id } = {}) {
  const blocks = [];
  for (const s of (report && Array.isArray(report.sessions) ? report.sessions : [])) {
    const e = s.engine;
    const lines = [];
    const how = s.mode === 'separate' ? `separate sessions${s.modeReason ? `: ${reasonText(s.modeReason)}` : ''}` : (SESSION_MODE_WORDS[s.mode] ?? s.mode ?? 'mode unknown');
    const host2 = s.mode === 'separate' || s.mode == null || s.mode === 'shared' ? '' : ` · main agent ${s.hostModel || 'default model'}`;
    lines.push(color('bold', `Session ${s.sid} · ${s.label || 'One session'} · ${how}${e ? ` · ${engineLabel(e)}` : ''}${host2}`));
    const conv = s.mode === 'shared';
    const host = s.hostSessionId ? `${conv ? 'conversation' : 'host'} ${s.hostSessionId} (epoch ${s.hostEpoch})` : conv ? 'no conversation' : 'no host session';
    const never = sessionNeverHosted(s);
    const steps = finite(s.costUsd) ? Math.max(0, s.costUsd - (finite(s.hostOverheadUsd) ? s.hostOverheadUsd : 0)) : null;
    const split = s.mode === 'shared' ? '' : ` (steps ${sessionUsd(e, steps)}, hand-offs ${finite(s.hostOverheadUsd) ? sessionUsd(e, s.hostOverheadUsd) : 'unknown'})`;
    const cost = finite(s.costUsd) && engineReportsCost(e) ? `${sessionUsd(e, s.costUsd)}${split}`
      : (s.turns ?? 0) > 0 ? 'cost unknown' : conv ? 'no turn' : 'no host turn';
    const ok = s.reconcile ? s.reconcile.ok : s.reconciled;
    const rec = ok === false ? color('yellow', 'not reconciled') : ok == null || !((s.turns ?? 0) > 0) ? 'not checked'
      : !engineReportsCost(e) ? (conv ? 'not checked' : 'tokens only') : 'reconciled';
    const counts = conv ? '' : ` · ${plural(s.dispatches ?? 0, 'dispatch', 'dispatches')} · ${plural(s.rotations ?? 0, 'rotation')}`;
    lines.push(`  ${host} · ${plural(s.turns ?? 0, 'turn')}${counts} · ${plural(never ? 0 : s.restarts ?? 0, 'restart')} · ${cost} · ${rec}`);
    const rows = Array.isArray(s.turnRows) ? s.turnRows : [];
    if (rows.length) {
      lines.push(color('gray', cols(SESSION_COLS.map(([h]) => h)).replace(/\s+$/, '')));
      for (const r of rows) {
        const t = r.tokens;
        const usdRow = !engineReportsCost(e) || r.costSource === 'none' || (!finite(r.memberUsd) && !finite(r.hostOverheadUsd)) ? '—'
          : usd((finite(r.memberUsd) ? r.memberUsd : 0) + (finite(r.hostOverheadUsd) ? r.hostOverheadUsd : 0));
        const verdict = r.verdict === 'blocking' && finite(r.issues) ? `blocking · ${plural(r.issues, 'issue')}` : (r.verdict ?? '—');
        lines.push(cols([turnNo(r.turnId), clip(String(nameOf(r.nodeId) ?? r.nodeId ?? '—'), 22), r.attempt ?? '—', finite(r.durationMs) ? fmtDur(r.durationMs) : '—',
          t ? `${tok(t.in)}/${tok(t.out)}/${tok((t.cr || 0) + (t.cw || 0))}` : '—', usdRow, r.costSource ?? '—', verdict]));
      }
    }
    for (const m of (s.reconcile && Array.isArray(s.reconcile.mismatches) ? s.reconcile.mismatches : [])) {
      const [a, b] = usdPair(m.harnessUsd, m.otherUsd);
      lines.push(color('yellow', m.method === 'epoch' ? `  ⚠ host epoch${m.epoch != null ? ` ${m.epoch}` : ''}: harness ${a} vs booked ${b}` : `  ⚠ ${m.turnId}: harness ${a} vs ${m.method} ${b}`));
    }
    const g = s.integrity || {};
    if (g.unreadable) lines.push(color('yellow', '  ⚠ trace: the file could not be read'));
    else if (g.torn || g.invalid || g.seqGaps) {
      lines.push(color('yellow', `  ⚠ trace: ${plural(g.torn || 0, 'torn line')}, ${plural(g.invalid || 0, 'invalid line')}, ${plural(g.seqGaps || 0, 'seq gap')} (skipped lines are not shown)`));
    }
    const hist = (Array.isArray(s.history) ? s.history : []).filter((h) => sessionHistoryShown(s, h)).map((h) => historyText(h));
    if (hist.length) lines.push(`  history: ${hist.join(' · ')}`);
    blocks.push(lines.join('\n'));
  }
  return blocks.join('\n\n');
}

export function executionCount(state) {
  const st = state || {};
  if (!(st.stepper && st.stepper.version === 2)) return null;
  return ledgerRows(st).length;
}

export function loopDeliveries(state) {
  const st = state || {};
  if (!(st.stepper && st.stepper.version === 2)) return null;
  const wires = (st.stepper.graph && st.stepper.graph.wires) || [];
  const deliveries = st.wireDeliveries && typeof st.wireDeliveries === 'object' ? st.wireDeliveries : {};
  return wires.reduce((a, w) => a + (w.loop ? (Number(deliveries[w.id]) || 0) : 0), 0);
}

export function formatRunSummary(state) {
  const st = state || {};
  if (!(st.stepper && st.stepper.version === 2)) return [];
  const rows = ledgerRows(st);
  const lines = [];
  if (st.endReached === false && String(st.status || '').toLowerCase() === 'done') lines.push('Finished at quiescence; End not reached');
  else lines.push(formatResultLine(st.result));
  lines.push(formatTotals({
    executions: rows.length,
    activeMs: rows.reduce((a, s) => a + (Number(s.activeMs) || 0), 0),
    costUsd: st.totalCostUsd,
    engine: st.runEngine,
    engines: st.runEngines,
  }));
  if (Array.isArray(st.directions?.pending) && st.directions.pending.length) {
    lines.push(`${st.directions.pending.length} direction(s) never applied: ${st.directions.pending.map((d) => `${d.id} "${d.text}"`).join('; ')}`);
  }
  const away = awayAnswersSummary(st.night);
  if (away) lines.push(`Away mode: ${away}`);
  return lines;
}

export function formatWorkflowProposal(w) {
  const p = w && typeof w === 'object' ? w : {};
  const where = p.match
    ? `(same shape as your saved workflow "${p.match.name}"; Accept reuses it)`
    : `(no saved workflow has this shape; Accept saves it as "${p.name ?? ''}")`;
  const lines = [`? Auto proposes a workflow · round ${p.round || 1}  ${where}`];
  if (p.reasoning) lines.push(`  ${p.reasoning}`);
  const cues = [p.size, ...(Array.isArray(p.signals) ? p.signals : [])].filter(Boolean);
  if (cues.length) lines.push(`  ${cues.join(' · ')}`);
  const nodes = p.manifest?.graph?.nodes || [];
  const wires = p.manifest?.graph?.wires || [];
  const agents = nodes.filter((n) => KEYED_KINDS.includes(n.kind));
  const ordered = Array.isArray(p.order) && p.order.length
    ? p.order.map((id) => agents.find((n) => n.id === id)).filter(Boolean)
    : agents;
  const labelOf = (id) => nodes.find((n) => n.id === id)?.label || id;
  const tune = (n) => [n.model, n.effort].filter(Boolean).join(' · ');
  lines.push(`  stages: ${ordered.map((n) => `${n.label || n.key}${tune(n) ? ` (${tune(n)})` : ''}${n.fanOut ? ' ⤴' : ''}`).join(' → ')}`);
  for (const l of wires.filter((x) => x.loop)) lines.push(`  loop: ${labelOf(l.from.node)} → ${labelOf(l.to.node)} (max ${l.maxCycles} cycles)`);
  if (p.ignoredProjectOverrides) lines.push('  note: this project\'s saved settings for that workflow are not applied to Auto runs');
  for (const msg of p.warnings || []) lines.push(`  ! ${msg}`);
  if (Number(p.costUsd) > 0) lines.push(`  classifier cost so far: ${usd(p.costUsd)}`);
  return lines;
}

export const FORM_REPROMPT_MAX = 3;

const isNum = (type) => type === 'number' || type === 'integer';

function defaultHint(field, { bare = false } = {}) {
  const d = field.default;
  if (d === undefined || d === null || d === '') return '';
  const options = Array.isArray(field.options) ? field.options : [];
  const shown = (v) => { const o = options.find((x) => x.value === v); return o ? String(o.label) : String(v); };
  const text = Array.isArray(d) ? d.map(shown).join(', ') : shown(d);
  return bare ? ` [Enter = ${text}]` : `, Enter = ${text}`;
}

export function formatFormField(field) {
  const f = field || {};
  const label = f.label || f.field;
  const lines = [`${label}${f.required ? ' *' : ''}`];
  if (shortHelp(f)) lines.push(`  ${shortHelp(f)}`);
  const choices = Array.isArray(f.options) ? f.options : [];
  if (choices.length) choices.forEach((o, i) => lines.push(`  ${i + 1}) ${String(o.label)}`));

  if (f.widget === 'review-list') return { lines, prompt: null };
  const hint = defaultHint(f);
  if (f.widget === 'toggle' || f.type === 'boolean') return { lines, prompt: `Choose [y/n${hint}]: ` };
  if (f.widget === 'rank') return { lines, prompt: `Order [comma-separated numbers or ids${hint}]: ` };
  if (f.type === 'array') return { lines, prompt: `Choose [numbers or values, comma-separated${hint}]: ` };
  if (choices.length && f.free) return { lines, prompt: `Choose [number, value or your own text${hint}]: ` };
  if (choices.length) return { lines, prompt: `Choose [number or value${hint}]: ` };
  if (isNum(f.type)) return { lines, prompt: `Enter a number${defaultHint(f, { bare: true })}: ` };
  if (f.widget === 'date') return { lines, prompt: `Enter a date (YYYY-MM-DD)${defaultHint(f, { bare: true })}: ` };
  return { lines, prompt: `Your answer${defaultHint(f, { bare: true })}: ` };
}

export function formatCoerceError(field, res) {
  const f = field || {};
  const label = f.label || f.field || '';
  const message = res && res.message ? String(res.message) : 'invalid value';
  return label ? `  ${label}: ${message}` : `  ${message}`;
}

export function formatFormErrors(errors) {
  return (Array.isArray(errors) ? errors : []).map((e) => {
    const path = e && e.path ? String(e.path) : '';
    const message = e && e.message ? String(e.message) : 'invalid value';
    return path ? `  ${path}: ${message}` : `  ${message}`;
  });
}
