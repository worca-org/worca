import { needsYouItems, needsYouStops, liveRow, histRow, cmpNeeds } from './runs-list.mjs';
import { growStopText, isGrowStop, sequenceStopHead } from '../../src/shared/run-sequence-words.mjs';
import { fmtUsd } from './graph/run-decor.mjs';
import { zonedParts, formatInstant } from '../../src/shared/schedule/recurrence.mjs';
import { relTime as ageOf } from '../../src/shared/format.mjs';
import { LIVE_BUILD_STATUSES } from '../../src/shared/design-names.mjs';

export const RECENT_MAX = 4;
export const SEEN_KEY = 'worca-cc.activity.seenAt';
export const SECTION_EMPTY = Object.freeze({ needs: 'Nothing needs you', recent: 'Nothing yet' });

const DAY_MS = 86400000;
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad2 = (n) => String(n).padStart(2, '0');

function splitRuns({ live = [], history = [], active = [], groups = [] } = {}) {
  const needs = needsYouItems({ live, history, groups });
  const asking = new Set(needs.live.map((it) => it.runId));
  return { needs, stops: needsYouStops({ groups }, needs), running: active.filter((it) => it && !asking.has(it.runId)) };
}

function designRows(designs = []) {
  const needs = [];
  const running = [];
  for (const d of designs) {
    const waiting = Number(d.waiting) > 0 ? Number(d.waiting) : 0;
    const row = (sub, tone) => ({
      kind: 'design', key: `design:${d.designId}`, href: `#design/${encodeURIComponent(d.designId)}`,
      title: String(d.title || 'Design'), time: '', sub: `Design · ${sub}`, tone,
    });
    if (waiting > 0) needs.push(row(`${waiting} question${waiting === 1 ? '' : 's'}`, 'need'));
    else if (d.status === 'paused') needs.push(row('Paused', 'need'));
    else if (LIVE_BUILD_STATUSES.includes(d.status)) running.push(row('Building', 'run'));
  }
  return { needs, running };
}

export function activityCounts(src = {}) {
  const { needs, stops, running } = splitRuns(src);
  const design = designRows(src.designs);
  return {
    needs: needs.live.length + needs.history.length + stops.length + design.needs.length,
    running: running.length + design.running.length,
  };
}

function civil(ms, tz) {
  const p = zonedParts(ms, tz);
  const day = Date.UTC(p.y, p.m - 1, p.d);
  return { day: day / DAY_MS, dow: new Date(day).getUTCDay(), clock: `${pad2(p.hh)}:${pad2(p.mm)}` };
}

export function schedTime(ms, now = Date.now(), tz = undefined) {
  if (!Number.isFinite(ms)) return '';
  const a = civil(ms, tz);
  return Math.abs(a.day - civil(now, tz).day) <= 6 ? `${WD[a.dow]} ${a.clock}` : formatInstant(ms, tz);
}

export function schedDayGroup(ms, now = Date.now(), tz = undefined) {
  const a = civil(ms, tz);
  const n = civil(now, tz);
  const diff = a.day - n.day;
  if (diff <= 0) return 'today';
  if (diff === 1) return 'tomorrow';
  return diff <= 6 - ((n.dow + 6) % 7) ? 'week' : 'later';
}

function stopRow(g, place) {
  return {
    kind: 'group', key: `group:${g.id}`, href: `#group/${encodeURIComponent(g.id)}`, title: String(g.title || 'Run sequence'),
    project: place, pill: { text: 'Stopped', tone: 'need' }, meta: isGrowStop(g.stop) ? growStopText(g) : sequenceStopHead(g.stop),
  };
}

export const relTime = (ms, now = Date.now()) => ageOf(ms, { now, style: 'compact' });

const FINISHED = Object.freeze({
  done: { verb: 'finished', icon: 'check' },
  failed: { verb: 'failed', icon: 'alert' },
  stopped: { verb: 'stopped', icon: 'stop' },
});

export function recentItems({ active = [], history = [], designs = [], needsKeys = new Set(), now = Date.now() } = {}) {
  const out = [];
  for (const it of active) {
    if (!it) continue;
    const r = liveRow(it, now);
    if (needsKeys.has(r.key)) continue;
    out.push({ key: r.key, href: r.href, icon: 'run', text: `${r.title} started`, ms: r.sortMs });
  }
  for (const p of history) {
    if (!p) continue;
    const r = histRow(p, now);
    const f = FINISHED[r.status];
    if (!f || r.archived || needsKeys.has(r.key)) continue;
    out.push({ key: r.key, href: r.href, icon: f.icon, text: `${r.title} ${f.verb}`, ms: r.activityMs });
  }
  for (const row of designRows(designs).running) {
    if (needsKeys.has(row.key)) continue;
    out.push({ key: row.key, href: row.href, icon: 'design', text: `${row.title} building`, ms: NaN });
  }
  const at = (x) => (Number.isFinite(x.ms) ? x.ms : -Infinity);
  return out.sort((a, b) => at(b) - at(a));
}

export function badgeState({ needs = 0, fresh = 0 } = {}) {
  const n = needs > 0 ? needs : fresh > 0 ? fresh : 0;
  const text = n > 99 ? '99+' : String(n);
  if (needs > 0) return { tone: 'need', n, text, title: `${needs} need${needs === 1 ? 's' : ''} you` };
  if (fresh > 0) return { tone: '', n, text, title: `${fresh} new` };
  return { tone: '', n: 0, text, title: '' };
}

const needRow = (r) => ({
  kind: 'run', key: r.key, href: r.href, title: r.title, project: r.groupName || '',
  pill: { text: r.word, tone: 'need' },
  meta: [r.time, r.cost == null ? '' : fmtUsd(r.cost)].filter(Boolean).join(' · '),
});

export function activityModel({
  live = [], history = [], active = [], designs = [], groups = [], now = Date.now(), seenAt = null, placeOf = (x) => x.projectKey || '',
} = {}) {
  const { needs, stops } = splitRuns({ live, history, active, groups });
  const design = designRows(designs);
  const liveNeeds = needs.live.map((it) => liveRow(it, now));
  const histNeeds = needs.history.map((p) => histRow(p, now));
  const needRows = [...liveNeeds, ...histNeeds].sort(cmpNeeds).map(needRow).concat(stops.map((g) => stopRow(g, placeOf(g))), design.needs.map((d) => ({
    kind: 'design', key: d.key, href: d.href, title: d.title, project: '', pill: { text: d.sub.replace(/^Design · /, ''), tone: 'need' }, meta: '',
  })));
  const needsKeys = new Set(needRows.map((r) => r.key));
  const all = recentItems({ active, history, designs, needsKeys, now });
  const fresh = Number.isFinite(seenAt) ? all.filter((x) => Number.isFinite(x.ms) && x.ms > seenAt).length : 0;
  return {
    needs: needRows,
    recent: all.slice(0, RECENT_MAX).map((x) => ({ key: x.key, href: x.href, icon: x.icon, text: x.text, time: relTime(x.ms, now) })),
    counts: { needs: needRows.length, fresh },
  };
}
