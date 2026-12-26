export const MAX_POINTS = 200;
const AGENT_TOOLS = new Set(['Agent', 'Task', 'task']);

const sum = (a, f) => a.reduce((x, r) => x + (Number(f(r)) || 0), 0);
const AGENT_WAIT_MIN_MS = 5000;

export function unionMs(intervals) {
  const xs = intervals.filter(([a, d]) => Number.isFinite(a) && d > 0).map(([a, d]) => [a, a + d]).sort((p, q) => p[0] - q[0]);
  let total = 0, from = null, to = null;
  for (const [a, b] of xs) {
    if (to == null || a > to) { if (to != null) total += to - from; from = a; to = b; } else if (b > to) to = b;
  }
  return to == null ? 0 : total + (to - from);
}

function stepCost(results) {
  const priced = results.filter((r) => Number.isFinite(r.costUsd));
  if (!priced.length) return null;
  const bySession = new Map();
  for (const r of priced) {
    const k = r.session ?? '';
    const a = bySession.get(k) || { last: 0, sum: 0, cumulative: false };
    a.last = r.costUsd; a.sum += r.costUsd; a.cumulative ||= !!r.cumulative;
    bySession.set(k, a);
  }
  return [...bySession.values()].reduce((x, a) => x + (a.cumulative ? a.last : a.sum), 0);
}

export function parseTelemetry(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    if (!line) continue;
    try { const r = JSON.parse(line); if (r && typeof r === 'object' && typeof r.t === 'string') out.push(r); } catch {}
  }
  return out;
}

export function downsampleMax(pts, max = MAX_POINTS) {
  if (pts.length <= max) return pts;
  const out = [];
  const size = pts.length / max;
  for (let b = 0; b < max; b++) {
    const from = Math.floor(b * size);
    const to = Math.min(pts.length, Math.floor((b + 1) * size));
    let best = pts[from];
    for (let i = from + 1; i < to; i++) if (pts[i][1] > best[1]) best = pts[i];
    out.push(best);
  }
  return out;
}

function stepSummary(key, recs, windowOf) {
  const steps = recs.filter((r) => r.t === 'step');
  const startTs = steps.find((r) => r.status === 'start')?.ts ?? recs[0]?.ts ?? null;
  let wallMs = null;
  for (let i = 0, from = null; i < steps.length; i++) {
    if (steps[i].status === 'start') { if (from == null) from = steps[i].ts; continue; }
    if (from != null) { wallMs = (wallMs ?? 0) + Math.max(0, steps[i].ts - from); from = null; }
  }
  const calls = recs.filter((r) => r.t === 'call' && r.sub == null);
  const subCalls = recs.filter((r) => r.t === 'call' && r.sub != null);
  const results = recs.filter((r) => r.t === 'result');
  const usedResults = results.filter((r) => r.ctx > 0 || r.out > 0);
  const sessions = [];
  for (const r of recs) if ((r.t === 'session' || r.t === 'call' || r.t === 'result') && r.session && !sessions.includes(r.session)) sessions.push(r.session);
  const models = [];
  for (const r of recs) {
    const m = r.t === 'call' && r.sub == null ? r.model : r.t === 'session' ? r.model : null;
    if (m && !models.includes(m)) models.push(m);
  }
  const model = [...calls].reverse().find((r) => r.model)?.model ?? models[models.length - 1] ?? null;
  const t0 = startTs ?? calls[0]?.ts ?? 0;
  const perCall = calls.length > 0;
  const points = perCall
    ? calls.map((r) => [r.ts - t0, r.ctx, null, sessions.indexOf(r.session)])
    : usedResults.map((r) => [r.ts - t0, r.ctx, r.out, sessions.indexOf(r.session)]);
  const ctxs = points.map((p) => p[1]);
  const tools = recs.filter((r) => r.t === 'tool' && r.sub == null && !AGENT_TOOLS.has(r.name));
  const agentWaits = recs.filter((r) => r.t === 'tool' && r.sub == null && AGENT_TOOLS.has(r.name) && r.ms >= AGENT_WAIT_MIN_MS);
  const tests = recs.filter((r) => r.t === 'tool' && r.kind === 'test');
  const firstSeen = recs.find((r) => r.t === 'session' || r.t === 'call')?.ts ?? null;
  const sub = new Map();
  for (const r of subCalls) {
    const a = sub.get(r.sub) || { calls: 0, peak: 0 };
    a.calls += 1;
    if (r.ctx > a.peak) a.peak = r.ctx;
    sub.set(r.sub, a);
  }
  const w = windowOf(model);
  const ctxSum = sum(calls, (r) => r.ctx);
  return {
    key,
    node: steps.find((r) => r.node)?.node ?? null,
    status: steps[steps.length - 1]?.status ?? null,
    model,
    models,
    window: w?.tokens ?? null,
    windowFrom: w?.from ?? null,
    perCall,
    calls: calls.length,
    sessions: sessions.length,
    peak: perCall && ctxs.length ? Math.max(...ctxs) : null,
    final: perCall && ctxs.length ? ctxs[ctxs.length - 1] : null,
    sessionInput: !perCall && usedResults.length ? sum(usedResults, (r) => r.ctx) : null,
    output: usedResults.some((r) => r.out > 0) ? sum(usedResults, (r) => r.out) : sum(calls, (r) => r.out),
    outputFrom: usedResults.some((r) => r.out > 0) ? 'result' : calls.length ? 'calls' : null,
    cacheShare: ctxSum > 0 ? sum(calls, (r) => r.cr) / ctxSum : null,
    wallMs,
    startupMs: startTs != null && firstSeen != null ? Math.max(0, firstSeen - startTs) : null,
    modelMs: sum(calls, (r) => r.gapMs),
    toolMs: sum(tools, (r) => r.ms),
    toolCalls: tools.length,
    toolErrors: tools.filter((r) => r.err).length,
    agentWaitMs: agentWaits.length ? unionMs(agentWaits.map((r) => [r.ts, r.ms])) : null,
    testMs: tests.length ? unionMs(tests.filter((r) => !r.bg).map((r) => [r.ts, r.ms])) : null,
    testRuns: tests.length,
    retries: recs.filter((r) => r.t === 'retry').length,
    compactions: recs.filter((r) => r.t === 'compact').map((r) => ({ at: r.ts - t0, trigger: r.trigger ?? null, preTokens: r.preTokens ?? null, sub: r.sub ?? null })),
    subAgents: recs.filter((r) => r.t === 'agent' && r.ev === 'spawn').length,
    subCalls: subCalls.length,
    subPeak: subCalls.length ? Math.max(...subCalls.map((r) => r.ctx)) : null,
    costUsd: stepCost(results),
    series: downsampleMax(points),
    seriesPoints: points.length,
    subSeries: downsampleMax(subCalls.map((r) => [r.ts - t0, r.ctx])),
  };
}

function harnessSummary(recs) {
  const h = recs.filter((r) => r.t === 'harness');
  const persists = sum(h, (r) => r.persists);
  const emits = sum(h, (r) => r.emits);
  const lags = h.filter((r) => Number.isFinite(r.lagP99Ms));
  const loads = h.filter((r) => Number.isFinite(r.load1));
  return {
    loadAvg: loads.length ? sum(loads, (r) => r.load1) / loads.length : null,
    loadMax: loads.length ? Math.max(...loads.map((r) => r.load1)) : null,
    gcs: sum(h, (r) => r.gcs),
    gcMs: sum(h, (r) => r.gcMs),
    gcMaxMs: h.some((r) => r.gcs) ? Math.max(...h.map((r) => r.gcMaxMs || 0)) : null,
    windows: h.length,
    persists,
    persistMs: sum(h, (r) => r.persistMs),
    persistAvgMs: persists ? sum(h, (r) => r.persistMs) / persists : null,
    persistMaxMs: h.length ? Math.max(...h.map((r) => r.persistMaxMs || 0)) : null,
    rowsPerPersist: persists ? sum(h, (r) => r.rows) / persists : null,
    emits,
    emitBytes: sum(h, (r) => r.emitBytes),
    emitAvgBytes: emits ? sum(h, (r) => r.emitBytes) / emits : null,
    emitMaxBytes: h.length ? Math.max(...h.map((r) => r.emitMaxBytes || 0)) : null,
    lagP99MaxMs: lags.length ? Math.max(...lags.map((r) => r.lagP99Ms)) : null,
    lagMaxMs: lags.length ? Math.max(...lags.map((r) => r.lagMaxMs || 0)) : null,
  };
}

export function summarizeTelemetry(input, { windowOf = () => null } = {}) {
  const recs = Array.isArray(input) ? input : parseTelemetry(input);
  const byStep = new Map();
  for (const r of recs) {
    if (typeof r.step !== 'string' || !r.step) continue;
    let a = byStep.get(r.step);
    if (!a) { a = []; byStep.set(r.step, a); }
    a.push(r);
  }
  const steps = {};
  for (const [key, list] of byStep) steps[key] = stepSummary(key, list, windowOf);
  const run = recs.find((r) => r.t === 'run');
  const end = [...recs].reverse().find((r) => r.t === 'end') || null;
  return { version: run?.v ?? null, startedAt: run?.ts ?? null, steps, harness: harnessSummary(recs), end, records: recs.length };
}
