import { monitorEventLoopDelay, PerformanceObserver } from 'node:perf_hooks';
import { loadavg } from 'node:os';
import { createRunLogWriter } from '../run-log.mjs';

export const TELEMETRY_FILE = 'telemetry.ndjson';
export const TELEMETRY_VERSION = 1;
const WINDOW_MS = 10_000;

const n = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.round(Number(v))) : 0);
const ms = (v) => Math.round(v);

export function usageFields(u) {
  const o = u && typeof u === 'object' ? u : {};
  const f = { in: n(o.input_tokens), cr: n(o.cache_read_input_tokens), cw: n(o.cache_creation_input_tokens), out: n(o.output_tokens) };
  f.ctx = f.in + f.cr + f.cw;
  return f;
}

const SHELL_TOOLS = new Set(['Bash', 'bash', 'shell', 'exec_command', 'run_shell_command', 'local_shell']);
// Why: Without the bound of 20, a long command of many `node --flag` parts blocks the server for seconds.
const KINDS = [
  ['test', /\b(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test(?::\S*)?|node\s+(?:--\S+\s+){0,20}--test|node\s+tools\/test\.mjs|jest|vitest|mocha|pytest|rspec|phpunit|tox|playwright\s+test|(?:cargo|go|dotnet|swift|mix)\s+test|make\s+(?:check|test))\b/],
  ['build', /\b(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?build|tsc|webpack|esbuild|vite\s+build|(?:cargo|go|dotnet|swift)\s+build|gradle|mvn|make)\b/],
  ['poll', /\bsleep\s+\d|\btail\s+-[fF]\b|\bwatch\s|\buntil\b|\bwhile\b/],
  ['git', /^\s*(?:cd\s+\S+\s*&&\s*)?git\b/],
];
export function shellKind(name, input) {
  if (!SHELL_TOOLS.has(name)) return null;
  const raw = input && typeof input === 'object' ? input.command ?? input.cmd : null;
  const cmd = Array.isArray(raw) ? raw.join(' ') : typeof raw === 'string' ? raw : '';
  for (const [kind, re] of KINDS) if (re.test(cmd)) return kind;
  return 'other';
}

function resultUsage(e) {
  const f = usageFields(e.usage);
  if (e.inputIncludesCache) { f.ctx = f.in; f.inc = true; }
  return f;
}

export function createTelemetryRecorder({ writer = createRunLogWriter({ fileName: TELEMETRY_FILE }), now = Date.now, windowMs = WINDOW_MS, lag = true } = {}) {
  const sessions = new Map();
  const streams = new Map();
  const openTools = new Map();
  let win = freshWindow();
  let timer = null;
  let hist = null;
  let closed = false;

  let gcObs = null;
  function freshWindow() { return { start: now(), persists: 0, persistMs: 0, persistMaxMs: 0, rows: 0, emits: 0, emitBytes: 0, emitMaxBytes: 0, gcs: 0, gcMs: 0, gcMaxMs: 0 }; }
  const push = (rec) => { if (!closed) writer.push(rec); };

  function stream(step, sub) {
    const k = `${step}\0${sub ?? ''}`;
    let s = streams.get(k);
    if (!s) { s = { step, sub: sub ?? null, boundary: null, pending: null, done: new Set() }; streams.set(k, s); }
    return s;
  }

  function flushCall(s) {
    const p = s.pending;
    if (!p) return;
    s.pending = null;
    if (p.msg !== null) s.done.add(p.msg);
    push({ t: 'call', ts: p.ts, step: s.step, session: sessions.get(s.step) ?? null, sub: s.sub, msg: p.msg, model: p.model,
      ...usageFields(p.usage), gapMs: p.gapMs, tools: p.tools });
  }

  function flushStep(step) {
    for (const s of streams.values()) if (s.step === step) flushCall(s);
  }

  function onUsage(e, step, ts) {
    if (e.phase !== 'message' || !e.usage || e.total) return;
    const s = stream(step, e.parentId);
    const id = e.messageId ?? null;
    if (id !== null && s.done.has(id)) return;
    if (s.pending && id !== null && s.pending.msg === id) {
      s.pending.usage = e.usage;
      if (e.model) s.pending.model = e.model;
      return;
    }
    flushCall(s);
    s.pending = { ts, msg: id, usage: e.usage, model: e.model ?? null, gapMs: s.boundary == null ? null : ms(ts - s.boundary), tools: [] };
    s.boundary = ts;
  }

  function onTool(e, step, ts) {
    const s = stream(step, e.parentId);
    for (const c of Array.isArray(e.calls) ? e.calls : []) {
      if (!c || typeof c.name !== 'string') continue;
      if (s.pending && (e.messageId == null || s.pending.msg === e.messageId)) s.pending.tools.push(c.name);
      if (c.toolUseId) {
        const kind = shellKind(c.name, c.input);
        openTools.set(c.toolUseId, { ts, name: c.name, step, sub: e.parentId ?? null, ...(kind ? { kind } : {}),
          ...(c.input && c.input.run_in_background === true ? { bg: true } : {}) });
      }
    }
  }

  function onToolResult(e, step, ts) {
    const s = stream(step, e.parentId);
    s.boundary = ts;
    for (const r of Array.isArray(e.results) ? e.results : []) {
      const t = r && r.toolUseId ? openTools.get(r.toolUseId) : null;
      if (!t) continue;
      openTools.delete(r.toolUseId);
      push({ t: 'tool', ts: t.ts, step: t.step, sub: t.sub, name: t.name, ms: ms(ts - t.ts), err: !!r.isError,
        ...(t.kind ? { kind: t.kind } : {}), ...(t.bg ? { bg: true } : {}) });
    }
  }

  function observe(e, attr) {
    const step = attr?.stepKey ?? attr?.executionId ?? null;
    if (!step || !e || typeof e !== 'object') return;
    const ts = now();
    switch (e.type) {
      case 'session': {
        flushStep(step);
        if (!e.init && typeof e.sessionId === 'string') sessions.set(step, e.sessionId);
        push({ t: 'session', ts, step, ...(typeof e.sessionId === 'string' ? { session: e.sessionId } : {}),
          ...(e.model ? { model: e.model } : {}), ...(e.init ? { init: true } : {}) });
        stream(step, null).boundary = ts;
        return;
      }
      case 'usage': return onUsage(e, step, ts);
      case 'tool': return onTool(e, step, ts);
      case 'toolResult': return onToolResult(e, step, ts);
      case 'retry':
        push({ t: 'retry', ts, step, sub: e.parentId ?? null, attempt: e.attempt ?? null, status: e.httpStatus ?? null, reason: e.reason ?? null, delayMs: e.delayMs ?? null });
        return;
      case 'compact':
        push({ t: 'compact', ts, step, sub: e.parentId ?? null, trigger: e.trigger ?? null, preTokens: e.preTokens ?? null });
        return;
      case 'background':
        push({ t: 'job', ts, step, ev: e.event ?? null, id: e.toolUseId ?? null, ms: e.durationMs ?? null });
        return;
      case 'scope':
        push({ t: 'outside', ts, step, paths: Array.isArray(e.paths) ? e.paths.slice(0, 200) : [] });
        return;
      case 'subagent':
        if (e.event !== 'spawn' && e.event !== 'finish' && e.event !== 'error') return;
        push({ t: 'agent', ts, step, ev: e.event, id: e.toolUseId ?? null, type: e.subagentType ?? e.agentType ?? null,
          model: e.resolvedModel ?? e.model ?? null, tokens: e.tokens ?? null, ms: e.durationMs ?? null });
        return;
      case 'result':
        flushStep(step);
        push({ t: 'result', ts, step, session: sessions.get(step) ?? e.sessionId ?? null, ...resultUsage(e),
          costUsd: Number.isFinite(e.costUsd) ? e.costUsd : null, cumulative: !!e.cumulativeCost,
          turns: e.numTurns ?? null, durationMs: e.durationMs ?? null });
        return;
      default:
    }
  }

  function windowRecord() {
    const ts = now();
    const rec = { t: 'harness', ts, windowMs: ms(ts - win.start), persists: win.persists, persistMs: ms(win.persistMs), persistMaxMs: ms(win.persistMaxMs),
      rows: win.rows, emits: win.emits, emitBytes: win.emitBytes, emitMaxBytes: win.emitMaxBytes };
    if (hist && hist.count > 0) {
      rec.lagP50Ms = ms(hist.percentile(50) / 1e6);
      rec.lagP99Ms = ms(hist.percentile(99) / 1e6);
      rec.lagMaxMs = ms(hist.max / 1e6);
      hist.reset();
    }
    const load1 = loadavg()[0];
    if (load1 > 0) rec.load1 = Math.round(load1 * 100) / 100;
    if (win.gcs) Object.assign(rec, { gcs: win.gcs, gcMs: ms(win.gcMs), gcMaxMs: ms(win.gcMaxMs) });
    const busy = win.persists || win.emits || rec.lagMaxMs > 0;
    win = freshWindow();
    if (busy) push(rec);
  }

  const safe = (fn) => (...a) => { try { return fn(...a); } catch { return undefined; } };

  return {
    bind: safe((dir) => {
      if (timer || closed || !dir) return;
      writer.bind(dir);
      push({ t: 'run', v: TELEMETRY_VERSION, ts: now() });
      if (lag) {
        hist = monitorEventLoopDelay({ resolution: 20 }); hist.enable();
        gcObs = new PerformanceObserver((list) => {
          for (const e of list.getEntries()) { win.gcs += 1; win.gcMs += e.duration; if (e.duration > win.gcMaxMs) win.gcMaxMs = e.duration; }
        });
        gcObs.observe({ entryTypes: ['gc'] });
      }
      win = freshWindow();
      timer = setInterval(safe(windowRecord), windowMs);
      if (typeof timer.unref === 'function') timer.unref();
    }),
    observe: safe(observe),
    stepStatus: safe((step, node, status) => {
      if (!step) return;
      if (status !== 'start') flushStep(step);
      push({ t: 'step', ts: now(), step, node: node ?? null, status });
    }),
    host: safe(({ step, sid = null, turn = null, in: input, cr, cw, out, costUsd = null, memberUsd = null, durationMs = null, cut = false } = {}) => {
      if (!step) return;
      const f = { in: n(input), cr: n(cr), cw: n(cw), out: n(out) };
      const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
      push({ t: 'host', ts: now(), step, sid, turn, ...f, ctx: f.in + f.cr + f.cw, costUsd: num(costUsd), memberUsd: num(memberUsd), durationMs: num(durationMs),
        ...(cut ? { cut: true } : {}) });
    }),
    persisted: safe((took, rows) => {
      win.persists += 1;
      win.persistMs += took;
      if (took > win.persistMaxMs) win.persistMaxMs = took;
      win.rows += n(rows);
    }),
    stateEmitted: safe((payload) => {
      const bytes = Buffer.byteLength(JSON.stringify(payload) || '', 'utf8');
      win.emits += 1;
      win.emitBytes += bytes;
      if (bytes > win.emitMaxBytes) win.emitMaxBytes = bytes;
    }),
    close: safe((end = {}) => {
      if (closed) return Promise.resolve();
      for (const s of streams.values()) flushCall(s);
      if (timer) { clearInterval(timer); timer = null; windowRecord(); }
      if (hist) { hist.disable(); hist = null; }
      if (gcObs) { gcObs.disconnect(); gcObs = null; }
      push({ t: 'end', ts: now(), ...end });
      closed = true;
      return Promise.resolve(writer.close()).catch(() => {});
    }),
    isClosed: () => closed,
  };
}
