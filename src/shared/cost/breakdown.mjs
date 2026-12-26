export const AUX_KINDS = Object.freeze({
  away: Object.freeze({ label: 'Away mode' }),
  auto: Object.freeze({ label: 'Auto workflow' }),
  title: Object.freeze({ label: 'Run title' }),
  session: Object.freeze({ label: 'Session hand-offs' }),
});
export const AUX_ORDER = Object.freeze(['away', 'auto', 'title', 'session']);
const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
const floorOf = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const addFloor = (a, b) => (a == null ? b : b == null ? a : a + b);

export function stepAux(step) {
  const out = {};
  const a = step && step.auxCosts && typeof step.auxCosts === 'object' ? step.auxCosts : null;
  if (!a) return out;
  for (const k of AUX_ORDER) {
    const b = a[k];
    if (!b || typeof b !== 'object') continue;
    out[k] = { usd: num(b.usd), calls: Math.floor(num(b.calls)), floorUsd: floorOf(b.floorUsd), stopped: Math.floor(num(b.stopped)) };
  }
  return out;
}

function stepCut(step) {
  const c = step.stoppedTurns && typeof step.stoppedTurns === 'object' ? step.stoppedTurns : null;
  return c ? { turns: Math.floor(num(c.turns)), tokens: Math.floor(num(c.tokens)), floorUsd: floorOf(c.floorUsd) } : null;
}

export function runCostBreakdown(steps, totalCostUsd) {
  const list = Array.isArray(steps) ? steps : [];
  const sum = list.reduce((s, x) => s + num(x && x.costUsd), 0);
  const total = typeof totalCostUsd === 'number' && Number.isFinite(totalCostUsd) ? totalCostUsd : sum;
  const acc = {};
  const cut = { turns: 0, tokens: 0, floorUsd: null };
  for (const s of list) {
    if (!s || typeof s !== 'object') continue;
    for (const [k, b] of Object.entries(stepAux(s))) {
      const t = (acc[k] ||= { usd: 0, calls: 0, floorUsd: null, stopped: 0 });
      t.usd += b.usd; t.calls += b.calls; t.floorUsd = addFloor(t.floorUsd, b.floorUsd); t.stopped += b.stopped;
    }
    const c = stepCut(s);
    if (c) { cut.turns += c.turns; cut.tokens += c.tokens; cut.floorUsd = addFloor(cut.floorUsd, c.floorUsd); }
  }
  const lines = AUX_ORDER.filter((k) => acc[k]).map((k) => ({ kind: k, label: AUX_KINDS[k].label, ...acc[k] }));
  const auxUsd = lines.reduce((s, l) => s + l.usd, 0);
  return {
    total, agents: Math.max(0, total - auxUsd), lines,
    floorUsd: lines.reduce((f, l) => addFloor(f, l.floorUsd), null), stopped: lines.reduce((s, l) => s + l.stopped, 0), cut,
  };
}

export function floorText(floorUsd, fmtUsd) {
  if (typeof floorUsd !== 'number' || !Number.isFinite(floorUsd)) return '';
  const cents = Math.floor(floorUsd * 100 + 1e-9) / 100;
  return cents > 0 ? `≥${fmtUsd(cents)}` : '';
}

const SUB_LABELS = Object.freeze({ 'night-decider': 'Away mode review', 'auto-classify': 'Auto workflow', 'run-title': 'Run title' });
export function auxLabelForSubagent(subagentType, kind) {
  const base = Object.hasOwn(SUB_LABELS, String(subagentType)) ? SUB_LABELS[subagentType] : null;
  if (!base) return null;
  return subagentType === 'night-decider' && kind ? `${base} (${kind})` : base;
}

export function fmtAuxCalls(kind, calls) {
  const n = Math.max(0, Math.floor(Number(calls) || 0));
  const w = kind === 'away' ? 'review' : kind === 'session' ? 'hand-off' : 'call';
  return `${n} ${w}${n === 1 ? '' : 's'}`;
}
