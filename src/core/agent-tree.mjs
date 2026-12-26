import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile } from 'node:child_process';
import { basename } from 'node:path';
import { descendantPids } from './terminal/pty.mjs';

const als = new AsyncLocalStorage();

export function watchSpawns(onPid, fn) {
  return als.run({ onPid }, fn);
}

export function noteSpawned(pid) {
  if (typeof pid !== 'number') return;
  try { als.getStore()?.onPid?.(pid); } catch {}
}

export function cpuSeconds(s) {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(String(s).trim());
  if (!m) return NaN;
  return Number(m[1] || 0) * 86400 + Number(m[2] || 0) * 3600 + Number(m[3]) * 60 + Number(m[4]);
}

export function psRow(line) {
  const [p, pp, pg, t, ...name] = String(line).trim().split(/\s+/);
  const row = [Number(p), Number(pp), Number(pg), cpuSeconds(t)];
  return row.every(Number.isFinite) ? [...row, name.join(' ')] : null;
}

function psRows() {
  return new Promise((resolve) => {
    execFile('ps', ['-A', '-o', 'pid=,ppid=,pgid=,time=,comm='], { encoding: 'utf8', timeout: 10_000, windowsHide: true }, (err, out) => {
      if (err) { resolve([]); return; }
      resolve(String(out).split('\n').map(psRow).filter(Boolean));
    });
  });
}

export function descendantCpu(root, rows) {
  const byPid = new Map(rows.map((r) => [r[0], r]));
  const isSudo = (p) => basename(String(byPid.get(p)?.[4] || '')) === 'sudo';
  const children = (p) => rows.filter((r) => r[1] === p).map((r) => r[0]);
  const agents = new Set();
  const skip = new Set();
  const findAgents = (p) => {
    if (skip.has(p)) return;
    skip.add(p);
    if (!isSudo(p)) { agents.add(p); return; }
    for (const c of children(p)) findAgents(c);
  };
  if (byPid.has(root)) findAgents(root); else agents.add(root);
  const out = new Map();
  const add = (p) => { if (!skip.has(p) && !agents.has(p) && byPid.has(p)) out.set(p, byPid.get(p)[3]); };
  for (const a of agents) {
    for (const p of descendantPids(a, () => rows)) add(p);
    const group = byPid.get(a)?.[2];
    if (group === a || group === root) for (const r of rows) if (r[2] === group) add(r[0]);
  }
  return out;
}

export function cpuDelta(before, after) {
  let d = 0;
  for (const [p, t] of after) d += Math.max(0, t - (before.get(p) ?? 0));
  return d;
}

export const BUSY_PROBE_MS = 60_000;
export const BUSY_MIN_CPU_SHARE = 2 / 60;

export async function treeBusy(root, { probeMs = BUSY_PROBE_MS, minCpuSec = (probeMs / 1000) * BUSY_MIN_CPU_SHARE, signal, rows = psRows } = {}) {
  if (typeof root !== 'number' || process.platform === 'win32') return false;
  const before = descendantCpu(root, await rows());
  if (!before.size) return false;
  const waited = await new Promise((resolve) => {
    if (signal?.aborted) { resolve(false); return; }
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(true); }, probeMs);
    t.unref();
    const onAbort = () => { clearTimeout(t); resolve(false); };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
  if (!waited) return false;
  return cpuDelta(before, descendantCpu(root, await rows())) >= minCpuSec;
}
