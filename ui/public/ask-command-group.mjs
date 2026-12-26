import { fmtDur } from './graph/run-decor.mjs';

export function commandRuns(isCommand, pieces) {
  const runs = [];
  let start = -1;
  for (let i = 0; i < isCommand.length; i += 1) {
    const joins = start >= 0 && isCommand[i] && !String(pieces[i] || '').trim();
    if (joins) continue;
    if (start >= 0 && i - 1 > start) runs.push([start, i - 1]);
    start = isCommand[i] ? i : -1;
  }
  if (start >= 0 && isCommand.length - 1 > start) runs.push([start, isCommand.length - 1]);
  return runs;
}

export function fmtCmdDur(ms) {
  const n = Math.max(0, Number(ms) || 0);
  return n < 10_000 ? `${(n / 1000).toFixed(1)}s` : fmtDur(n);
}

export function elapsedMs(v, now = Date.now()) {
  if (v && Number.isFinite(v.durationMs)) return v.durationMs;
  const t0 = v ? (typeof v.startedAt === 'number' ? v.startedAt : Date.parse(v.startedAt)) : NaN;
  return Number.isFinite(t0) ? Math.max(0, now - t0) : 0;
}

export function isFailed(v) { return !!v && v.status === 'done' && v.exitCode != null && v.exitCode !== 0; }

const isRunning = (v, live) => (v ? v.status === 'running' : !!live);

export function groupHeadParts(views, now = Date.now(), live = false, current = '') {
  const total = views.reduce((s, v) => s + elapsedMs(v, now), 0);
  const running = views.some((v) => isRunning(v, live));
  const n = `${views.length} commands`;
  const lead = running && current ? current : `${running ? 'Running' : 'Ran'} ${n}`;
  return { lead, count: running && current ? n : '', failed: views.filter(isFailed).length, dur: fmtCmdDur(total), running };
}

export function groupHead(views, now = Date.now(), live = false, current = '') {
  const p = groupHeadParts(views, now, live, current);
  return [p.lead, p.count, p.failed ? `${p.failed} failed` : '', p.dur].filter(Boolean).join(' · ');
}

export function groupOpen(choice) {
  return choice === true;
}
