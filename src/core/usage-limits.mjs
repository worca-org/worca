import fs from 'node:fs';
import path from 'node:path';
import { worcaHome } from './projects.mjs';
import { writeJsonAtomic } from './json-atomic.mjs';

export const KINDS = Object.freeze(['session', 'week', 'day']);
export const ENGINES = Object.freeze(['claude', 'codex', 'gemini']);
const PAUSE_KIND = Object.freeze({ claude: 'session', codex: 'session', gemini: 'session' });
function pauseKindOf(engine, windows) {
  const kind = PAUSE_KIND[engine];
  if (engine !== 'gemini' || !windows || Object.hasOwn(windows, kind)) return kind;
  return KINDS.find((k) => Object.hasOwn(windows, k)) || kind;
}
const CLAUDE_KIND = Object.freeze({ five_hour: 'session', seven_day: 'week' });
const SCALE = Object.freeze({ fraction: 100, percent: 1, 'fraction-left': 100 });

const listeners = new Set();
let cache = null;

const fileOf = () => path.join(worcaHome(), 'usage-limits.json');
const isPct = (v) => Number.isInteger(v) && v >= 0 && v <= 100;
const isTime = (v) => typeof v === 'number' && Number.isFinite(v);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const sigOf = (file) => { try { const st = fs.statSync(file); return `${st.mtimeMs}:${st.size}`; } catch { return null; } };

export function toUsagePct(value, unit) {
  if (typeof value !== 'number' || !Number.isFinite(value) || !(unit in SCALE)) return null;
  const x = unit === 'fraction-left' ? 1 - value : value;
  const pct = Math.round(Number((x * SCALE[unit]).toPrecision(12)));
  return Math.min(100, Math.max(0, pct)) || 0;
}

export function toResetMs(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? (value < 1e11 ? value * 1000 : value) : null;
  if (typeof value === 'string') { const ms = Date.parse(value); return Number.isFinite(ms) ? ms : null; }
  return null;
}

function validReading(r) {
  if (!isObj(r) || !isObj(r.windows)) return null;
  const windows = {};
  for (const k of KINDS) {
    const w = r.windows[k];
    if (isObj(w) && isPct(w.pct) && isTime(w.resetsAt)) windows[k] = { pct: w.pct, resetsAt: w.resetsAt };
  }
  if (!Object.keys(windows).length) return null;
  return { observedAt: isTime(r.observedAt) ? r.observedAt : null, windows };
}

export function loadUsageLimits() {
  let file = null;
  let sig = null;
  const harnesses = {};
  try {
    file = fileOf();
    sig = sigOf(file);
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const h = isObj(j) && isObj(j.harnesses) ? j.harnesses : {};
    for (const engine of ENGINES) { const v = validReading(h[engine]); if (v) harnesses[engine] = v; }
  } catch {}
  cache = { file, sig, harnesses };
  return harnesses;
}

const current = () => (cache && cache.file === fileOf() && cache.sig === sigOf(cache.file) ? cache.harnesses : loadUsageLimits());

const LOCK_STALE_MS = 2000;
const LOCK_TRIES = 5;
const LOCK_WAIT_MS = 10;

const sameFile = (a, b) => a.ino === b.ino && a.dev === b.dev && a.mtimeMs === b.mtimeMs;

export function breakStaleLock(lock, seen) {
  const aside = `${lock}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}`;
  try { fs.renameSync(lock, aside); } catch { return false; }
  let stale = false;
  try { stale = sameFile(fs.statSync(aside), seen); } catch {}
  // Why: link, not rename: a rename would replace a lock that another process has just taken.
  if (!stale) { try { fs.linkSync(aside, lock); } catch {} }
  try { fs.unlinkSync(aside); } catch {}
  return stale;
}

export function withStoreLock(file, fn) {
  const lock = `${file}.lock`;
  let fd = null;
  for (let i = 0; i < LOCK_TRIES && fd === null; i++) {
    try { fd = fs.openSync(lock, 'wx'); break; } catch (e) {
      if (e?.code === 'ENOENT') { fs.mkdirSync(path.dirname(lock), { recursive: true }); continue; }
      if (e?.code !== 'EEXIST') return false;
    }
    try {
      const seen = fs.statSync(lock);
      if (Date.now() - seen.mtimeMs > LOCK_STALE_MS) { breakStaleLock(lock, seen); continue; }
    } catch { continue; }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK_WAIT_MS);
  }
  if (fd === null) return false;
  try { fn(); return true; } finally {
    try {
      const mine = fs.fstatSync(fd);
      const now = fs.statSync(lock);
      if (mine.ino === now.ino && mine.dev === now.dev) fs.unlinkSync(lock);
    } catch {}
    fs.closeSync(fd);
  }
}

function mergeReading(harnesses, engine, observedAt, windows, now) {
  const prev = harnesses[engine];
  if (isTime(observedAt) && isTime(prev?.observedAt) && observedAt < prev.observedAt && prev.observedAt <= now) return false;
  const next = { ...(prev?.windows || {}) };
  let changed = false;
  for (const w of windows) {
    if (!isObj(w) || !KINDS.includes(w.kind) || !isPct(w.pct) || !isTime(w.resetsAt)) continue;
    const old = next[w.kind];
    if (old && old.pct === w.pct && old.resetsAt === w.resetsAt) continue;
    next[w.kind] = { pct: w.pct, resetsAt: w.resetsAt };
    changed = true;
  }
  if (!prev && !changed) return false;
  const seen = isTime(observedAt) ? observedAt : now;
  harnesses[engine] = { observedAt: Math.max(prev?.observedAt ?? -Infinity, seen), windows: next };
  return changed;
}

export function recordUsageReading(engine, { observedAt, windows } = {}, { now = Date.now() } = {}) {
  if (!ENGINES.includes(engine) || !Array.isArray(windows)) return false;
  if (!mergeReading(current(), engine, observedAt, windows, now)) return false;
  try {
    if (cache.file) withStoreLock(cache.file, () => {
      const disk = loadUsageLimits();
      mergeReading(disk, engine, observedAt, windows, now);
      writeJsonAtomic(cache.file, { version: 1, harnesses: disk });
      cache.sig = null;
    });
  // Why: A full or read-only disk must not throw into the run that brought the reading.
  } catch {}
  const view = usageLimits({ now });
  for (const fn of listeners) { try { fn(view); } catch {} }
  return true;
}

export function recordClaudeLimit(limitEvent, opts) {
  if (limitEvent?.type !== 'limit' || !Array.isArray(limitEvent.windows)) return false;
  const windows = [];
  for (const w of limitEvent.windows) {
    const kind = CLAUDE_KIND[w?.window];
    if (kind) windows.push({ kind, pct: toUsagePct(w.utilization, 'fraction'), resetsAt: w.resetsAt ?? null });
  }
  return recordUsageReading('claude', { observedAt: opts?.now, windows }, opts);
}

function answerOf(map, now) {
  const harnesses = [];
  for (const engine of ENGINES) {
    const r = map[engine];
    if (!r) continue;
    const windows = KINDS.filter((k) => r.windows[k] && r.windows[k].resetsAt > now)
      .map((k) => ({ kind: k, pct: r.windows[k].pct, resetsAt: r.windows[k].resetsAt }));
    if (windows.length) harnesses.push({ engine, observedAt: r.observedAt, windows });
  }
  return { harnesses };
}

export function usageLimits({ now = Date.now() } = {}) {
  return answerOf(current(), now);
}

export function usageLimitsAnswer({ now = Date.now(), pauses = [] } = {}) {
  const stored = current();
  const map = {};
  for (const [engine, r] of Object.entries(stored)) map[engine] = { observedAt: r.observedAt, windows: { ...r.windows } };
  const overridden = new Set();
  for (const p of Array.isArray(pauses) ? pauses : []) {
    const kind = pauseKindOf(p?.engine, map[p?.engine]?.windows);
    if (!kind || !isTime(p.resetsAt) || p.resetsAt <= now) continue;
    const r = map[p.engine] ??= { observedAt: isTime(p.pausedAt) ? p.pausedAt : now, windows: {} };
    const w = r.windows[kind];
    const key = `${p.engine}:${kind}`;
    const live = w && w.resetsAt > now;
    if (live && w.pct === 100 && !(overridden.has(key) && p.resetsAt > w.resetsAt)) continue;
    r.windows[kind] = { pct: 100, resetsAt: p.resetsAt };
    overridden.add(key);
  }
  return answerOf(map, now);
}

export function createUsagePoller({ engine, label, run, record = recordUsageReading, log = () => {}, intervalMs = 60000,
  now = Date.now, timers = globalThis, quiet = ['no-sign-in'] } = {}) {
  let present = false;
  let timer = null;
  let inFlight = false;
  let lastCallAt = -Infinity;
  let lastWhy = null;
  const silent = new Set(Array.isArray(quiet) ? quiet : ['no-sign-in']);
  async function tick() {
    if (!present || inFlight) return;
    inFlight = true;
    lastCallAt = now();
    try {
      const r = await run();
      if (r?.ok) { lastWhy = null; record(engine, r.reading); }
      else if (r?.why && r.why !== lastWhy) {
        lastWhy = r.why;
        if (!silent.has(r.why)) log(`[usage] ${label}: no reading (${r.why})`);
      }
    // Why: Nobody awaits a tick: an error that leaves it is an unhandled rejection and ends the server.
    } catch {}
    finally { inFlight = false; }
  }
  return {
    setPagePresent(on) {
      if (on && !present) {
        present = true;
        if (now() - lastCallAt >= intervalMs) tick();
        timer = timers.setInterval(tick, intervalMs);
        timer?.unref?.();
      } else if (!on && present) {
        present = false;
        if (timer !== null) timers.clearInterval(timer);
        timer = null;
      }
    },
    stop() { this.setPagePresent(false); },
  };
}

export function onUsageLimitsChanged(fn) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function _resetUsageLimitsForTests() { cache = null; }
