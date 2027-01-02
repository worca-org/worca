import { button, h as textEl } from './dom.mjs';
import { icon } from './icons.mjs';
import { chatMark } from './chat-origin.mjs';
import { REVIEWER_STOP_WORDS, reviewReasonSentence, reviewReasonText } from '../../src/shared/reviewer-stop-words.mjs';
import { doneHeadline } from './run-glance.mjs';
import { splitShown, matchesLabels } from '../../src/shared/run-labels.mjs';
import { matchesTagFilter } from '../../src/shared/tag-groups.mjs';
import { labelChip } from './label-picker.mjs';
import { renderStatusDot } from './status-dot.mjs';
import { renderStatusRing, paintStatusRing } from './status-ring.mjs';
import { fmtUsd } from './graph/run-decor.mjs';
import { clockTime, dueTime } from '../../src/shared/format.mjs';
import { clockAt } from '../../src/shared/run-steps.mjs';
import { engineLabel } from '../../src/shared/engine-switch.mjs';
import { scheduleHref } from './scheduled-runs/schedule-links.mjs';
import { runModel, groupModel, finishedNeedsYou, watchWhy } from '../../src/shared/run-model.mjs';
import { runRing, groupRing, stepAt } from '../../src/shared/run-ring.mjs';
import { LIVE, TERMINAL_SET } from '../../src/shared/run-status.mjs';
import { pauseWord } from '../../src/shared/pause-words.mjs';
import { doneStatusWord } from '../../src/shared/ship-words.mjs';
import { kindChip } from './run-kind.mjs';
import { dedupeByPr, memberPrsOf, prUrlsOf } from './runs/run-prs.mjs';
import { groupReviewReason } from '../../src/shared/run-group-words.mjs';
import { groupRowLine } from '../../src/shared/run-group-row-words.mjs';
import { memberRunNumber } from '../../src/shared/run-sequence-words.mjs';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_MS = 86400000;

export function timeMs(v, now = Date.now()) {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : NaN;
  const s = String(v || '').trim();
  if (!s) return NaN;
  const bare = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (bare) {
    const d = new Date(now);
    d.setHours(Number(bare[1]), Number(bare[2]), Number(bare[3] || 0), 0);
    return d.getTime();
  }
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : NaN;
}

export function rowTime(v, now = Date.now(), clock = clockTime) {
  const t = timeMs(v, now);
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  const n = new Date(now);
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round(Math.abs(day(n) - day(d)) / DAY_MS);
  if (days === 0) return clock(t);
  if (days <= 6) return DAYS[d.getDay()];
  const md = `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  return d.getFullYear() === n.getFullYear() ? md : `${md}, ${d.getFullYear()}`;
}

function inZone(ms, tz) {
  if (!tz) return ms;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
  }).formatToParts(ms).map((p) => [p.type, p.value]));
  return new Date(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute).getTime();
}

export function whenLabel(v, now = Date.now(), tz = '') {
  const t = timeMs(v, now);
  if (!Number.isFinite(t)) return '';
  const when = inZone(t, tz);
  const ref = inZone(now, tz);
  const clock = tz ? (ms) => clockAt(ms, { now: ms }) : clockTime;
  const [day, time] = [rowTime(when, ref, clock), clock(when)];
  return day === time ? time : `${day}, ${time}`;
}

const DONE = new Set(['done', 'complete', 'completed']);
const FAILED = new Set(['error', 'failed']);
const STOPPED = new Set(['stopped', 'aborted']);
const PARKED = new Set(['paused', 'pausing', 'interrupted']);
const STATE_TERMS = Object.freeze({
  ask: 'waiting question review', paused: 'paused', fail: 'failed error', stop: 'stopped',
  run: 'running', start: 'starting running', done: 'done finished', scheduled: 'scheduled',
});

function parkedState(s, pauseReason, limitEngine = null, limitNote = '') {
  if (s === 'pausing') return { icon: 'paused', word: 'Pausing', detail: '' };
  if (s === 'interrupted') return { icon: 'paused', word: 'Interrupted', detail: '' };
  if (pauseReason === 'usage_limit' && limitEngine) return { icon: 'paused', word: `${engineLabel(limitEngine)} usage limit`, detail: limitNote || '' };
  return { icon: 'paused', word: pauseWord(pauseReason, 'short') || 'Paused', detail: pauseReason === 'usage_limit' ? limitNote || '' : '' };
}

function askWord(ask) {
  const step = ask && ask.step ? String(ask.step) : '';
  const kind = ask && ask.kind;
  if (kind === 'workflow' || kind === 'gate') {
    if (step) return `${step} review`;
    return kind === 'gate' ? 'Approval needed' : 'Workflow review';
  }
  if (kind === 'recovery') return step ? `${step} failed` : 'Step failed';
  if (kind === 'plan') return 'Approve the plan';
  if (kind === 'form') return step ? `${step} question` : 'Input needed';
  return step ? `${step} question` : 'Question';
}

function doneWord({ pr = null, checks = null, files = null, changes = null } = {}) {
  return doneHeadline({ pr, checks, files, changes });
}

export function liveRowState(it) {
  const s = String((it && it.status) || '').toLowerCase();
  if (PARKED.has(s)) return parkedState(s, it.pauseReason, it.limitEngine, it.limitNote);
  if (it.ask && !TERMINAL_SET.has(s)) return { icon: 'ask', word: askWord(it.ask), detail: '' };
  if (FAILED.has(s)) return { icon: 'fail', word: it.failedStep ? `${it.failedStep} failed` : 'Failed', detail: '' };
  if (STOPPED.has(s)) return { icon: 'stop', word: 'Stopped', detail: '' };
  if (DONE.has(s)) return { icon: 'done', word: doneWord(it), detail: '' };
  if (s === 'starting' || s === 'created' || !s) return { icon: 'start', word: 'Starting', detail: '' };
  return { icon: 'run', word: 'Running', detail: it.step ? String(it.step) : '' };
}

export function histRowState(p) {
  const s = String((p && p.status) || '').toLowerCase();
  let st;
  if (PARKED.has(s)) st = parkedState(s, p.pauseReason, p.limitEngine, p.limitNote);
  else if (FAILED.has(s)) st = { icon: 'fail', word: 'Failed', detail: '' };
  else if (STOPPED.has(s)) st = { icon: 'stop', word: 'Stopped', detail: '' };
  else if (DONE.has(s)) st = { icon: 'done', word: doneWord(p.target === 'workspace' && p.workMode !== 'folder' ? { ...p, changes: null } : p), detail: '' };
  else if (s === 'running' || s === 'starting' || s === 'created') st = { icon: 'run', word: 'Running', detail: '' };
  else st = { icon: 'stop', word: s ? `${s.charAt(0).toUpperCase()}${s.slice(1)}` : 'Unknown', detail: '' };
  if (p && p.archived) st = { ...st, word: 'Archived', detail: '' };
  return st;
}

export function schedRowState(t) {
  const s = String((t && t.status) || '');
  if (s === 'missed') return { icon: 'scheduled', word: 'Missed', detail: '' };
  if (s === 'firing') return { icon: 'start', word: 'Starting', detail: '' };
  const word = t && t.after ? 'Waiting' : t && t.queued ? 'Queued' : t && t.retryAt ? 'Retrying' : 'Scheduled';
  return { icon: 'scheduled', word, detail: '' };
}

export function prRepoOf(url, { owner = false } = {}) {
  let segs;
  try { segs = new URL(String(url || '')).pathname.split('/').filter(Boolean); } catch { return ''; }
  const i = segs.findIndex((s) => /^(pull|pulls|pullrequest|pull-requests|merge_requests)$/.test(s));
  const before = i > 0 ? segs.slice(0, i).filter((s) => s !== '-') : [];
  if (!before.length) return '';
  const repo = before[before.length - 1];
  const up = owner ? before.slice(0, -1).filter((s) => s !== '_git' && s !== 'repos') : [];
  return up.length ? `${up[up.length - 1]}/${repo}` : repo;
}

export function rowMenuPrs(row) {
  const own = memberPrsOf(row);
  const prs = (own.length || !row || !row.run ? own : memberPrsOf(row.run)).filter((p) => p && p.url);
  if (prs.length < 2) return [];
  const names = prs.map((p) => prRepoOf(p.url));
  const twice = (n) => !!n && names.indexOf(n) !== names.lastIndexOf(n);
  return prs.map((p, i) => ({ number: p.number ?? null, url: p.url, repo: twice(names[i]) ? prRepoOf(p.url, { owner: true }) : names[i] }));
}

const prNeedsOf = (x) => !!(x && typeof x === 'object')
  && finishedNeedsYou({ pr: x.pr && typeof x.pr === 'object' ? x.pr : null, watch: x.watch || null, memberPrs: memberPrsOf(x),
    prDeduped: !!x.prDeduped,
    sameAsSource: x.sameAsSource === true, sourceBranch: x.sourceBranch || null, mergeBack: x.mergeBack || null,
    round: x.round || x.roundOf || (x.branch && typeof x.branch === 'object' ? x.branch.roundOf : null) || null });

export function roundMarkerOf(x) {
  const m = x && x.roundOf;
  return m && typeof m === 'object' && m.pipelineId && Number.isInteger(m.round) && m.round >= 2 ? m : null;
}
const LIVE_ROUND = new Set([...LIVE, 'paused']);
const FIXING_ROUND = new Set(['created', 'starting', 'running']);

const stampMs = (v) => (typeof v === 'number' ? (Number.isFinite(v) && v > 0 ? v : NaN) : Date.parse(String(v || '')));

export function needsYou({ kind = 'live', status = '', ask = false, unread = false, prNeeds = false } = {}) {
  if (kind === 'sched') return false;
  const s = String(status || '').toLowerCase();
  if (s === 'paused') return true;
  if (prNeeds && s === 'done') return true;
  if (kind !== 'live') return false;
  if (ask && s !== 'pausing' && !TERMINAL_SET.has(s)) return true;
  return !!unread && FAILED.has(s);
}

const fixedNow = (items) => items.map((x) => {
  const m = roundMarkerOf(x);
  return m && FIXING_ROUND.has(String(x.status || '').toLowerCase()) ? String(m.pipelineId) : '';
}).filter(Boolean);

const historyNeeds = new WeakMap();
function historyNeedsOf(history) {
  let kept = historyNeeds.get(history);
  if (!kept) {
    const needs = (p, prNeeds) => needsYou({ kind: 'hist', status: p.status, prNeeds });
    kept = { fixing: fixedNow(history),
      rows: history.filter((p) => p && needs(p, prNeedsOf(p.run || p))).map((p) => ({ p, own: needs(p, false) })) };
    historyNeeds.set(history, kept);
  }
  return kept;
}

export function needsYouItems({ live = [], history = [] } = {}) {
  const pids = new Set(live.map((r) => r && r.pipelineId).filter(Boolean));
  const saved = historyNeedsOf(history);
  const fixing = new Set([...fixedNow(live), ...saved.fixing]);
  const hist = saved.rows.filter(({ p, own }) => !pids.has(p.id) && (own || !fixing.has(String(p.id)))).map(({ p }) => p);
  return {
    live: live.filter((r) => r && needsYou({ kind: 'live', status: r.status, ask: !!r.ask, unread: !!r.unread })),
    history: dedupeByPr(hist, { urls: (p) => prUrlsOf(p.run || p), prOnly: (p) => String(p.status || '').toLowerCase() === 'done',
      at: (p) => (Number.isFinite(stampMs(p.mtime)) ? stampMs(p.mtime) : stampMs(p.startedAt)) }).kept,
  };
}

function groupNeedsYou(g, counted) {
  return !!(g && g.stop) && sequenceStopNeedsYou(g, counted);
}

export function countNeedsYou(src = {}) {
  const { live, history } = needsYouItems(src);
  const counted = countedPipelines({ live, history });
  const groups = (Array.isArray(src.groups) ? src.groups : []).filter((g) => groupNeedsYou(g, counted)).length;
  return live.length + history.length + groups;
}

const countedPipelines = ({ live, history }) => new Set([...live.map((r) => r.pipelineId), ...history.map((p) => p.id)].filter(Boolean).map(String));

function sequenceStopNeedsYou(g, counted) {
  const mb = (Array.isArray(g.members) ? g.members : []).find((m) => m && Number(m.position) === Number(g.stop.position));
  return !(mb && mb.pipelineId && counted.has(String(mb.pipelineId)));
}

export function needsYouStops(src = {}, items = needsYouItems(src)) {
  const counted = countedPipelines(items);
  return (Array.isArray(src.groups) ? src.groups : []).filter((g) => g && g.stop && sequenceStopNeedsYou(g, counted));
}

function baseRow(kind, st, fields, when, now) {
  return {
    kind, ...fields, ...st,
    time: when.time === undefined ? rowTime(when.at, now) : when.time,
    sortMs: timeMs(when.at, now),
  };
}

export function liveRow(it, now = Date.now()) {
  const st = liveRowState(it);
  const status = String(it.status || '').toLowerCase();
  return baseRow('live', st, {
    key: `live:${it.runId}`, href: `#running/${it.runId}`,
    runId: String(it.runId), pipelineId: String(it.pipelineId || ''), projectKey: '',
    title: String(it.title || '(untitled)'), status,
    groupKey: String(it.groupKey || ''), groupName: String(it.groupName || ''), groupKind: String(it.groupKind || ''), by: String(it.by || ''),
    tags: Array.isArray(it.tags) ? it.tags.map(String) : [],
    labels: Array.isArray(it.labels) ? it.labels.map(String) : [],
    unread: !!it.unread, needs: needsYou({ kind: 'live', status, ask: !!it.ask, unread: !!it.unread }),
    progress: it.progress || null,
    cost: it.cost ?? null,
    roundOf: roundMarkerOf(it),
  }, { at: it.startedAt }, now);
}

const rowChainKeys = (r) => [
  r.pipelineId && `p:${r.pipelineId}`,
  r.kind === 'sched' && `t:${r.key.slice('sched:'.length)}`,
  r.kind === 'live' && r.runId && `r:${r.runId}`,
  r.kind === 'live' && r.runId && `t:${r.runId}`,
].filter(Boolean);

export function histRow(p, now = Date.now()) {
  const st = histRowState(p);
  const key = String(p.projectKey || '');
  const status = String(p.status || '').toLowerCase();
  return baseRow('hist', st, {
    key: `hist:${key}/${p.id}`, href: `#history/${key}/${p.id}`,
    runId: '', pipelineId: String(p.id), projectKey: key,
    title: String(p.title || p.id || '(untitled)'), status,
    groupKey: key, groupName: String(p.groupName || key || '(unknown project)'), groupKind: String(p.groupKind || ''), by: String(p.by || ''),
    tags: Array.isArray(p.tags) ? p.tags.map(String) : [],
    labels: Array.isArray(p.labels) ? p.labels.map(String) : [],
    archived: !!(p && p.archived),
    mock: p.mock === true,
    ...(p.resumable === false ? { resumable: false } : {}),
    base: String(p.base || ''),
    unread: false, needs: needsYou({ kind: 'hist', status, prNeeds: prNeedsOf(p.run || p) }),
    cost: p.cost ?? null,
    activityMs: Number.isFinite(timeMs(p.mtime, now)) ? timeMs(p.mtime, now) : timeMs(p.startedAt, now),
    roundOf: roundMarkerOf(p),
  }, { at: p.startedAt || p.mtime }, now);
}

export function schedRow(t, now = Date.now()) {
  const st = schedRowState(t);
  return baseRow('sched', st, {
    key: `sched:${t.id}`, href: scheduleHref({ ticketId: t.id, scheduleId: t.scheduleId }),
    runId: '', pipelineId: '', projectKey: '',
    title: String(t.title || 'Scheduled run'), status: String(t.status || 'scheduled'),
    groupKey: String(t.groupKey || ''), groupName: String(t.groupName || ''), by: String(t.by || ''),
    unread: false, needs: false,
    scheduleId: String(t.scheduleId || ''),
    dispatchMs: t.scheduleId ? undefined : timeMs(t.createdAt, now),
  }, t.after ? { at: now, time: '' } : { at: t.runAt }, now);
}

const STEP_STATES = new Set(['working', 'needs-you', 'paused', 'stopped', 'failed']);
const reviewStopOf = (row, run) => (row.model.state === 'stopped' ? reviewReasonText(run && run.reviewStop && run.reviewStop.reason) : '');
const ringed = (row, run) => {
  const reviewStop = reviewStopOf(row, run);
  return { ...row, ring: runRing(row.model, run), stepAt: STEP_STATES.has(row.model.state) ? stepAt(row.model, run) : null, ...(reviewStop ? { reviewStop } : {}) };
};

export function runItemRow({ live = null, hist = null } = {}, now = Date.now()) {
  const of = (row, run, memo) => ringed({ ...row, model: runModel(run, { memo, now }) }, run);
  if (live) return of(liveRow(live, now), live.run || { status: live.status }, live.memo || null);
  if (hist) return of(histRow(hist, now), hist.run || { status: hist.status }, null);
  return null;
}

export const DAY_BUCKETS = Object.freeze([
  ['today', 'Today'], ['yesterday', 'Yesterday'], ['week', 'Previous 7 days'], ['month', 'Previous 30 days'], ['older', 'Older'],
]);
export const DATE_GROUP_TITLE = DAY_BUCKETS.map(([, name]) => name).join(' · ');
export function dayBucket(t, now = Date.now()) {
  if (!Number.isFinite(t)) return 'older';
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  if (t >= day.getTime()) return 'today';
  day.setDate(day.getDate() - 1);
  if (t >= day.getTime()) return 'yesterday';
  day.setDate(day.getDate() - 6);
  if (t >= day.getTime()) return 'week';
  day.setDate(day.getDate() - 23);
  return t >= day.getTime() ? 'month' : 'older';
}
const FOLDED_FIRST = new Set(['date:older']);
export const isFolded = (collapsed, id) => FOLDED_FIRST.has(id) !== collapsed.has(id);
export function setFolded(collapsed, id, fold) {
  if (fold !== FOLDED_FIRST.has(id)) collapsed.add(id); else collapsed.delete(id);
}

export const DATE_BUCKETS = Object.freeze([['upcoming', 'Upcoming'], ...DAY_BUCKETS]);
export function dateBucket(row, now = Date.now()) {
  if (row.kind === 'sched') return 'upcoming';
  const endedGroup = row.kind === 'chain' && row.model && ENDED_STATES.has(row.model.state) && Number.isFinite(row.activityMs);
  return dayBucket(row.kind === 'live' || (row.kind === 'chain' && !endedGroup) ? now : row.activityMs, now);
}
const NEEDS_RANK = Object.freeze({ ask: 0, paused: 1, fail: 2 });
export const dispatchOf = (r) => (Number.isFinite(r.dispatchMs) ? r.dispatchMs : r.sortMs || 0);
const byDispatch = (a, b) => dispatchOf(b) - dispatchOf(a);
export const cmpNeeds = (a, b) => ((NEEDS_RANK[a.needsIcon || a.icon] ?? 3) - (NEEDS_RANK[b.needsIcon || b.icon] ?? 3)) || byDispatch(a, b);

export const RUNS_SHOW = Object.freeze(['all', 'needs', 'running', 'waiting', 'finished', 'ready', 'archived']);
const isWaiting = (r) => r.model.state === 'waiting' && !(r.kind === 'sched' && (r.scheduleId || r.status === 'missed'));
export const RUNS_GROUP_BY = Object.freeze(['none', 'project', 'date']);
export const RECENT_PAGE = 20;
const ENDED_STATES = new Set(['failed', 'stopped', 'ready', 'in-review', 'merged']);
const isReadyToShip = (r) => r.model.state === 'ready' && r.model.word === 'Ready';
const RUNNING_STATES = new Set(['starting', 'working', 'paused', 'needs-you']);
const LIVE_MEMBER = new Set(['starting', 'working', 'needs-you', 'paused', 'failed']);
const STAGED = (m) => (m && m.progress && m.progress.mode === 'stages' ? m.progress.label : '');
const and = (...p) => p.filter(Boolean).join(' · ');
const DOT_SAYS = new Set(['working', 'starting']);
export function memberLine(m, line) {
  const s = String(line || '');
  return m && DOT_SAYS.has(m.state) ? s.replace(/^(?:Working|Starting|Running)(?: · |$)/, '') : s;
}
export function rowShow(row, show) {
  if (show === 'archived') return !!row.archived;
  if (row.archived) return false;
  if (show === 'needs') return !!row.needs;
  if (show === 'waiting') return isWaiting(row);
  if (show === 'running') return !ENDED_STATES.has(row.model.state) && !row.model.prNeeds && !isWaiting(row);
  if (show === 'finished') return ENDED_STATES.has(row.model.state) || !!row.model.prNeeds;
  if (show === 'ready') return isReadyToShip(row);
  return true;
}

const startClock = (now) => (iso) => clockTime(iso, { now });
const NEEDS_ICON = ['ask', 'paused', 'fail'];
const NEEDS_ICON_OF = { 'needs-you': 'ask', paused: 'paused', failed: 'fail' };

function pausedAt(m, at) {
  const parts = String(m.line || '').split(' · ');
  if (parts.length > 1 && parts[0] === STAGED(m)) parts.shift();
  const word = parts.shift() || m.word;
  return and(`${word.charAt(0).toUpperCase()}${word.slice(1)} at ${at.label}`, ...parts);
}

export function listLine(row, { section = '', time = '' } = {}) {
  const m = row.model;
  if (row.kind === 'chat' || row.kind === 'chat-group') return m.line;
  if (row.archived) return and('Archived', time);
  if (row.kind === 'chain') {
    const { lead, rest } = groupRowLine(row, { time, at: dueTime });
    return [lead, ...rest].join(' · ');
  }
  if (m.notMergedBack) return section === 'needs' ? m.line : and(m.line, time);
  if (m.prNeeds) return section === 'needs' ? 'In review' : and('In review', time);
  const at = row.stepAt || null;
  const w = at ? at.label : STAGED(m);
  switch (m.state) {
    case 'working': return at && !m.round ? and(at.label, at.detail) : m.line;
    case 'needs-you': {
      const what = (/needs you · (.+)$/i.exec(m.line) || [])[1] || '';
      if (section === 'needs') return what ? `${what.charAt(0).toUpperCase()}${what.slice(1)}` : w || m.word;
      return and('Needs you', what);
    }
    case 'failed': return and(w ? `Failed at ${w}` : 'Failed', time);
    case 'ready': return and(row.mock ? 'Mock run' : m.line, time);
    case 'stopped': {
      if (row.reviewStop) return and(at ? `${REVIEWER_STOP_WORDS} at ${at.label}` : REVIEWER_STOP_WORDS, time);
      return and(at ? `Stopped at ${at.label}` : m.line, time);
    }
    case 'in-review': case 'merged': return m.pr && !m.pr.pending ? time : and(m.word, time);
    case 'paused': return and(at && !m.round ? pausedAt(m, at) : m.line, row.detail);
    default: return m.line;
  }
}

export function groupCostParts(g, liveCost = {}) {
  const by = (g.cost && g.cost.byPipeline) || {};
  const parts = {};
  for (const [id, stored] of Object.entries(by)) parts[id] = Math.max(Number(stored) || 0, Number(liveCost[id]) || 0);
  for (const [id, live] of Object.entries(liveCost)) if (!(id in by)) parts[id] = Number(live) || 0;
  return parts;
}

export function groupCostUsd(g, liveCost = {}, memo = null) {
  let usd = 0;
  if (g.cost) {
    for (const v of Object.values(groupCostParts(g, liveCost))) usd += v;
  } else {
    usd = (g.members || []).reduce((a, m) => a + (Number(m.cost) || 0), 0);
  }
  usd = Math.round(usd * 100) / 100;
  if (memo) { memo.max = Math.max(memo.max || 0, usd); usd = memo.max; }
  return usd;
}

export function memberCostUsd(...xs) {
  const ns = xs.filter((x) => typeof x === 'number' && Number.isFinite(x));
  return ns.length ? Math.round(Math.max(...ns) * 100) / 100 : null;
}

export function costTitle(r) {
  if (r.kind === 'chat' || r.kind === 'chat-group') return '';
  if (r.kind === 'chain' || r.kind === 'chat-group') return `Group total ${fmtUsd(r.costUsd || 0)}`;
  return r.cost == null ? 'Cost unknown' : `Cost ${fmtUsd(r.cost)}`;
}

const modelKind = (k) => (k === 'sequence' ? k : 'chain');

function groupModelOf(g, { now = Date.now() } = {}) {
  const runOf = (mb) => mb.run || (mb.status ? { status: mb.status } : {});
  const runs = (g.members || []).map((mb) => ({ ...runOf(mb), memo: mb.memo || null, ...(mb.plans ? { plans: true } : {}),
    ...(mb.skipped ? { skipped: true } : {}), ...(mb.canPr === false ? { canPr: false } : {}),
    ...(g.stop && g.stop.reason === 'no-changes' && !mb.plans && mb.position === g.stop.position ? { stopHere: true } : {}) }));
  const model = groupModel({ kind: modelKind(g.groupKind), title: g.title, members: runs, pr: g.pr || g.opens || null, memo: g.memo || null, grow: g.grow || null,
    source: g.source || null }, { now, at: startClock(now) });
  return { model, runs };
}

export function groupRow(g, { now = Date.now() } = {}) {
  const { model, runs } = groupModelOf(g, { now });
  const members = (g.members || []).map((mb, i) => ringed({ ...mb, key: `member:${g.id}/${mb.pipelineId || mb.ticketId || i}`, model: model.members[i],
    needs: needsYou({ kind: mb.kind || 'hist', status: mb.run && mb.run.status, ask: !!(mb.run && mb.run.pendingQuestion != null),
      prNeeds: prNeedsOf(mb.run) }) }, runs[i]));
  const cur = members.find((mb) => mb.model === model.current) || members[0] || null;
  const firstAt = (g.members || []).map((mb) => timeMs(mb.startedAt, now)).find(Number.isFinite);
  return {
    kind: 'chain', groupKind: g.groupKind || 'chain', key: `chain:${g.id}`, groupId: String(g.id),
    href: `#group/${encodeURIComponent(g.id)}`,
    runId: (cur && cur.runId) || '', pipelineId: (cur && cur.pipelineId) || '', projectKey: '',
    title: String(g.title || '(untitled)'), status: '', groupKey: String(g.groupKey || ''), groupName: String(g.groupName || ''),
    by: '', unread: false, needs: members.some((mb) => mb.needs) || !!g.stop, time: '', sortMs: now, dispatchMs: firstAt, open: false,
    needsIcon: NEEDS_ICON.find((ic) => members.some((mb) => mb.needs && NEEDS_ICON_OF[mb.model.state] === ic)) || (g.stop ? NEEDS_ICON_OF.failed : ''),
    model, count: model.count.text, members,
    ...(g.source ? { source: g.source } : {}),
    ring: groupRing(model, runs),
    costUsd: groupCostUsd(g, g.liveCost || {}, g.costMemo || null),
    memberKeys: new Set(members.flatMap((mb) => [mb.pipelineId && `p:${mb.pipelineId}`, mb.ticketId && `t:${mb.ticketId}`, mb.runId && `r:${mb.runId}`]).filter(Boolean)),
    ...(g.stop ? { stop: g.stop } : {}),
    ...(g.grow ? { grow: g.grow } : {}),
  };
}

const ROUND_STATUS_WORD = Object.freeze({ done: 'done', complete: 'done', completed: 'done', error: 'failed', failed: 'failed',
  stopped: 'stopped', aborted: 'stopped', interrupted: 'interrupted', paused: 'paused', pausing: 'paused' });
export function roundOutcomeWords(round) {
  const o = round && round.outcome && typeof round.outcome === 'object' ? round.outcome : null;
  if (o && o.kind === 'pushed') return o.sha ? `pushed ${o.sha}` : 'pushed';
  if (o && o.kind === 'failed') {
    const why = o.reason ? watchWhy(o.reason) || o.reason : '';
    return why ? `nothing pushed: ${why}` : 'nothing pushed';
  }
  if (o && o.kind === 'ended') return `PR ${o.reason || 'ended'}`;
  return ROUND_STATUS_WORD[String((round && round.status) || '').toLowerCase()] || 'running';
}
export const roundWords = (round) => (round && round.notMergedBack ? and('not merged back', String(round.request || ''))
  : and(String((round && round.request) || ''), roundOutcomeWords(round)));
export function roundLine(round, now) {
  const live = LIVE_ROUND.has(String((round && round.status) || '').toLowerCase()) && !(round && round.outcome);
  return and(`Round ${round.n}`, roundWords(round), live || !Number.isFinite(round.activityMs) ? '' : rowTime(round.activityMs, now));
}
export const ROUNDS_SHOWN = 5;
const roundKeysOf = (rounds) => rounds.flatMap((rd) => [rd.pipelineId && `p:${rd.pipelineId}`, rd.runId && `r:${rd.runId}`]).filter(Boolean);
const stackRun = (roundRun, originRun) => ({ ...(roundRun || {}), pr: (originRun && originRun.pr) || null,
  ...(originRun && Array.isArray(originRun.memberPrs) ? { memberPrs: originRun.memberPrs } : {}), watch: { status: 'fixing' } });

function foldRounds({ all, rows0, groups, pass, raw, view, archivedIds, now }) {
  const stacked = new Map();
  const rounds = all.filter((r) => r.roundOf);
  let orphans = 0;
  if (!rounds.length) return { groups, stacked, orphans };
  const present = new Map(all.filter((r) => r.pipelineId && !r.roundOf).map((r) => [r.pipelineId, r]));
  const rowAt = new Map(rows0.map((r, i) => [r.pipelineId, i]).filter(([pid]) => pid));
  const memberAt = new Map();
  groups.forEach((g, gi) => (g.members || []).forEach((mb, mi) => {
    const pid = mb && mb.pipelineId ? String(mb.pipelineId) : '';
    if (pid && !memberAt.has(pid)) memberAt.set(pid, { gi, mi });
  }));
  const rawKeys = (g) => new Set((g.members || [])
    .flatMap((mb) => [mb.pipelineId && `p:${mb.pipelineId}`, mb.ticketId && `t:${mb.ticketId}`, mb.runId && `r:${mb.runId}`]).filter(Boolean));
  const listedGroup = new Map();
  const isListed = (gi) => {
    if (!listedGroup.has(gi)) { const ks = rawKeys(groups[gi]); listedGroup.set(gi, rows0.some((r) => rowChainKeys(r).some((k) => ks.has(k)))); }
    return listedGroup.get(gi);
  };
  const rowOf = new Map();
  const byOrigin = new Map();
  const archivedOrigin = new Set();
  for (const r of rounds) {
    const o = String(r.roundOf.pipelineId);
    const origin = present.get(o);
    if (view.show !== 'archived' && ((origin && origin.archived) || (!origin && archivedIds.has(o)))) {
      if (!LIVE_ROUND.has(r.status) && !r.needs) continue;
      archivedOrigin.add(o);
    }
    const rd = { n: r.roundOf.round, pipelineId: r.pipelineId, runId: r.runId, href: r.href, status: r.status, state: r.model.state,
      request: String(r.roundOf.request || ''), outcome: r.roundOf.outcome || null, notMergedBack: r.model.notMergedBack || null,
      activityMs: Number.isFinite(r.activityMs) ? r.activityMs : r.sortMs, needs: !!r.needs, needsIcon: r.needsIcon || (r.needs ? r.icon : '') || '',
      live: LIVE_ROUND.has(r.status) };
    rd.line = roundLine(rd, now);
    rd.words = roundWords(rd);
    rd.time = rd.live && !rd.outcome ? '' : rowTime(rd.activityMs, now);
    rowOf.set(rd, r);
    if (!byOrigin.has(o)) byOrigin.set(o, []);
    byOrigin.get(o).push(rd);
  }
  const out = groups.slice();
  const editMember = (gi, mi, fn) => {
    if (out[gi] === groups[gi]) out[gi] = { ...groups[gi], members: groups[gi].members.slice() };
    out[gi].members[mi] = fn(out[gi].members[mi]);
  };
  const latest = (list, ms) => Math.max(...[ms, ...list.map((rd) => rd.activityMs)].filter(Number.isFinite));
  for (const [o, list] of byOrigin) {
    list.sort((a, b) => b.n - a.n);
    const live = list.find((rd) => rd.live) || null;
    const liveRaw = live ? raw.get(rowOf.get(live)) : null;
    const stack = { rounds: list, roundsId: o, roundKeys: new Set(roundKeysOf(list)), roundsLive: !!live };
    const at = archivedOrigin.has(o) ? undefined : memberAt.get(o);
    const i = archivedOrigin.has(o) ? undefined : rowAt.get(o);
    if (i !== undefined) {
      const row = rows0[i];
      stacked.set(o, Number.isFinite(row.activityMs) ? row.activityMs : row.sortMs);
      const next = { ...row, ...stack, activityMs: latest(list, row.activityMs) };
      raw.set(next, raw.get(row));
      if (live) {
        const run = stackRun(liveRaw.run, (raw.get(row) || {}).run);
        next.model = runModel(run, { memo: liveRaw.memo, now });
        Object.assign(next, ringed(next, run));
        next.needs = list.some((rd) => rd.needs);
        next.needsIcon = (list.find((rd) => rd.needs) || {}).needsIcon || '';
        next.roundsLine = next.model.line;
      } else {
        next.roundsLine = list[0].line;
        next.roundsOwnLine = !!row.needs && !row.model.prNeeds;
        const why = list.find((rd) => rd.needs);
        if (why) { next.needs = true; next.needsIcon ||= why.needsIcon; }
      }
      rows0[i] = next;
    }
    if (at && isListed(at.gi)) {
      editMember(at.gi, at.mi, (mb) => ({ ...mb, ...stack, roundsLine: list[0].line,
        ...(live ? { run: stackRun(liveRaw.run, mb.run), memo: liveRaw.memo || mb.memo, kind: rowOf.get(live).kind } : {}) }));
      continue;
    }
    if (i !== undefined) continue;
    const [first, ...older] = list;
    const headRow = rowOf.get(first);
    const named = at ? (groups[at.gi].members[at.mi] || {}).title : '';
    const head = { ...headRow, title: `${named || headRow.title} · Round ${first.n}`, orphan: true,
      ...(older.length ? { rounds: older, roundsId: o, roundKeys: new Set(roundKeysOf(older)), roundsLive: false,
        roundsLine: headRow.model.state === 'working' || headRow.model.state === 'starting' ? headRow.model.line : first.line,
        roundsOwnLine: !!headRow.needs && !headRow.model.prNeeds, activityMs: latest(older, headRow.activityMs) } : {}) };
    raw.set(head, raw.get(headRow));
    const why = older.find((rd) => rd.needs);
    if (why) { head.needs = true; head.needsIcon ||= why.needsIcon; }
    if (pass(head)) rows0.push(head);
    orphans += 1;
  }
  return { groups: out, stacked, orphans };
}

function dedupeRows(rows0, groupRows, raw, stacked) {
  const cands = new Map();
  const ownMs = (r) => (stacked.has(r.pipelineId) ? stacked.get(r.pipelineId) : Number.isFinite(r.activityMs) ? r.activityMs : r.sortMs);
  const roundNeeds = (x) => (x.rounds || []).some((rd) => rd.needs);
  for (const r of rows0) {
    if (!r.needs || !r.model.prNeeds || !r.pipelineId || roundNeeds(r)) continue;
    cands.set(r.pipelineId, { pid: r.pipelineId, urls: prUrlsOf((raw.get(r) || {}).run), at: ownMs(r) });
  }
  for (const g of groupRows) for (const mb of g.members) {
    if (!mb.needs || !mb.model || !mb.model.prNeeds || !mb.pipelineId || roundNeeds(mb) || cands.has(mb.pipelineId)) continue;
    cands.set(mb.pipelineId, { pid: mb.pipelineId, urls: prUrlsOf(mb.run), at: stampMs(mb.startedAt) });
  }
  if (cands.size < 2) return new Set();
  const { dropped } = dedupeByPr([...cands.values()], { urls: (c) => c.urls, at: (c) => c.at });
  return new Set([...dropped].map((c) => c.pid));
}

export function buildRunsModel({
  live = [], history = [], scheduled = [], groups = [], person = '', labels = [], tags = [], show = 'all', groupBy = 'none',
  collapsed = new Set(), toggled = new Map(), recentShown = RECENT_PAGE, archivedCount = null, archivedIds = new Set(),
  now = Date.now(),
} = {}) {
  const view = { show: RUNS_SHOW.includes(show) ? show : 'all', groupBy: RUNS_GROUP_BY.includes(groupBy) ? groupBy : 'none' };
  const raw = new WeakMap();
  const withModel = (r, run, memo) => {
    const prs = memberPrsOf(run);
    const row = ringed({ ...r, ...(prs.length ? { memberPrs: prs } : {}), model: runModel(run, { memo: memo || null, now, at: startClock(now) }) }, run);
    raw.set(row, { run, memo: memo || null });
    return row;
  };
  const liveRows = live.map((it) => withModel(liveRow(it, now), it.run || { status: it.status }, it.memo));
  const listed = new Set(liveRows.map((r) => r.pipelineId).filter(Boolean));
  const liveIds = new Set(liveRows.map((r) => r.runId));
  const all = [
    ...liveRows,
    ...scheduled.filter((t) => t && !liveIds.has(String(t.id)))
      .map((t) => withModel(schedRow(t, now), { ticket: { status: t.status, runAt: t.after ? null : t.runAt,
        after: t.after ? { index: t.after.index || null, group: t.after.group || '', title: t.after.title || '' } : null } })),
    ...history.filter((p) => p && p.id && !listed.has(String(p.id))).map((p) => withModel(histRow(p, now), p.run || { status: p.status })),
  ];
  const pass = (r) => (!person || r.by === person) && matchesLabels(r.labels, labels) && matchesTagFilter(r.tags, tags);
  const rows0 = all.filter((r) => !r.roundOf && pass(r));
  const { groups: groupsIn, stacked, orphans } = foldRounds({ all, rows0, groups, pass, raw, view, archivedIds, now });
  const buildGroup = (g, gi) => {
    const row = groupRow(g, { now });
    if (g !== groups[gi] && g.members.some((mb) => mb.roundsLive)) {
      row.count = groupModel({ kind: modelKind(g.groupKind), members: groups[gi].members.map((mb) => mb.run || {}) }, { now }).count.text;
    }
    for (const mb of row.members) {
      if (!mb.rounds || !mb.rounds.length) continue;
      mb.roundsOwnLine = !mb.roundsLive && !!mb.needs && !mb.model.prNeeds;
      if (mb.roundsLive) mb.roundsLine = mb.model.line;
      const why = mb.rounds.find((rd) => rd.needs);
      if (why) mb.needs = true;
      if (mb.needs) { row.needs = true; row.needsIcon ||= NEEDS_ICON_OF[mb.model.state] || (why && why.needsIcon) || ''; }
      for (const k of roundKeysOf(mb.rounds)) row.memberKeys.add(k);
    }
    return row;
  };
  const groupRows = groupsIn.map(buildGroup);
  const deduped = dedupeRows(rows0, groupRows, raw, stacked);
  if (deduped.size) {
    const quiet = (run) => ({ ...(run || {}), prDeduped: true });
    rows0.forEach((r, i) => {
      if (!deduped.has(r.pipelineId)) return;
      const src = raw.get(r) || { run: { status: r.status }, memo: null };
      const next = ringed({ ...r, model: runModel(quiet(src.run), { memo: src.memo, now }), needs: false, needsIcon: '' }, quiet(src.run));
      raw.set(next, { run: quiet(src.run), memo: src.memo });
      rows0[i] = next;
    });
    groupsIn.forEach((g, gi) => {
      if (!(g.members || []).some((mb) => mb && deduped.has(String(mb.pipelineId || '')))) return;
      groupRows[gi] = buildGroup({ ...g, members: g.members.map((mb) => (mb && deduped.has(String(mb.pipelineId || ''))
        ? { ...mb, run: quiet(mb.run) } : mb)) }, gi);
    });
  }
  const groupOf = (r) => groupRows.find((x) => rowChainKeys(r).some((k) => x.memberKeys.has(k))) || null;
  for (const r of rows0) { const g = r.needs ? groupOf(r) : null; if (g) { g.needs = true; g.needsIcon ||= r.needsIcon || r.icon || ''; } }
  const placed = new Set();
  const top = [];
  for (const r of rows0) {
    const g = groupOf(r);
    if (!g) { top.push(r); continue; }
    if (placed.has(g.key)) continue;
    placed.add(g.key);
    const ms = rows0.filter((x) => groupOf(x) === g).map((x) => x.activityMs).filter(Number.isFinite);
    top.push({ ...g, groupKey: g.groupKey || r.groupKey, groupName: g.groupName || r.groupName, sortMs: r.sortMs,
      dispatchMs: Number.isFinite(g.dispatchMs) ? g.dispatchMs : dispatchOf(r),
      activityMs: ms.length ? Math.max(...ms) : undefined, archived: !!r.archived });
  }
  const counts = {
    all: top.filter((r) => !r.archived).length, needs: top.filter((r) => rowShow(r, 'needs')).length,
    running: top.filter((r) => rowShow(r, 'running')).length, waiting: top.filter((r) => rowShow(r, 'waiting')).length, finished: top.filter((r) => rowShow(r, 'finished')).length,
    ready: top.filter((r) => rowShow(r, 'ready')).length,
    archived: archivedCount,
  };
  const shown = top.filter((r) => rowShow(r, view.show));
  const spansProjects = new Set(shown.map((r) => r.groupKey).filter(Boolean)).size > 1 && view.groupBy !== 'project';
  const sections = [];
  const push = (id, title, rows, extra = {}) => { if (rows.length) sections.push({ id, title, rows, count: rows.length, ...extra }); };
  if (view.show !== 'all') {
    const titles = { needs: 'Needs you', running: 'Running', waiting: 'Waiting', finished: 'Finished', ready: doneStatusWord('ready'), archived: 'Archived' };
    const id = ['needs', 'running', 'waiting'].includes(view.show) ? view.show : 'recent';
    push(id, titles[view.show], view.show === 'needs' ? shown.sort(cmpNeeds) : shown.sort(byDispatch));
  } else {
    const rest = shown.filter((r) => !r.needs);
    push('needs', 'Needs you', shown.filter((r) => r.needs).sort(cmpNeeds));
    if (view.groupBy === 'none') {
      const running = (r) => RUNNING_STATES.has(r.model.state) && !r.model.prNeeds;
      push('running', 'Running', rest.filter(running).sort(byDispatch));
      push('waiting', 'Waiting', rest.filter(isWaiting).sort(byDispatch));
      const recent = rest.filter((r) => !running(r) && !isWaiting(r)).sort(byDispatch);
      push('recent', 'Recent', recent.slice(0, recentShown), { more: Math.max(0, recent.length - recentShown) });
    } else if (view.groupBy === 'project') {
      const by = new Map();
      for (const r of rest) {
        const k = r.groupKey || '(unknown)';
        if (!by.has(k)) by.set(k, { name: r.groupName || '(unknown project)', kind: '', rows: [] });
        by.get(k).rows.push(r);
        if (!by.get(k).kind && r.kind !== 'chain' && r.groupKind) by.get(k).kind = r.groupKind;
      }
      const latest = (g) => Math.max(...g.rows.map(dispatchOf));
      for (const [k, g] of [...by].sort((a, b) => latest(b[1]) - latest(a[1]))) {
        const id = `project:${k}`;
        push(id, g.name, g.rows.sort(byDispatch), { collapsed: collapsed.has(id), ...(g.kind ? { kind: g.kind } : {}) });
      }
    } else {
      for (const [b, name] of DATE_BUCKETS) {
        const id = `date:${b}`;
        push(id, name, rest.filter((r) => dateBucket(r, now) === b).sort(byDispatch), { bucket: b, collapsed: isFolded(collapsed, id) });
      }
    }
  }
  for (const s of sections) for (const r of s.rows) {
    if (r.kind === 'chain') r.open = toggled.has(r.key) ? !!toggled.get(r.key) : !ENDED_STATES.has(r.model.state);
  }
  return { sections, counts, view, total: view.show === 'archived' ? shown.length : counts.all, shown: shown.length, spansProjects, now, orphans };
}

export function isRowSelected(row, sel) {
  if (!sel || row.kind === 'sched') return false;
  if (row.kind === 'chain') return !!sel.groupId && row.groupId === sel.groupId;
  if (sel.groupId) return false;
  if (sel.runId && row.runId === sel.runId) return true;
  if (sel.histKey && row.kind === 'hist' && `${row.projectKey}/${row.pipelineId}` === sel.histKey) return true;
  if (row.roundKeys && ((sel.pipelineId && row.roundKeys.has(`p:${sel.pipelineId}`)) || (sel.runId && row.roundKeys.has(`r:${sel.runId}`)))) return true;
  return !!sel.pipelineId && row.pipelineId === sel.pipelineId;
}
export function isMemberOpen(row, sel) {
  if (!sel || row.kind !== 'chain' || !row.memberKeys) return false;
  return !!((sel.pipelineId && row.memberKeys.has(`p:${sel.pipelineId}`)) || (sel.runId && row.memberKeys.has(`r:${sel.runId}`)));
}

export function prChip(doc, pr, { link = false, number = false, word = true, glyph = true } = {}) {
  const asLink = link && !!pr.url;
  const s = doc.createElement(asLink ? 'a' : 'span');
  s.className = `runs-pr is-${pr.id}${glyph ? '' : ' is-word'}`;
  s.title = pr.title;
  if (asLink) { s.setAttribute('href', pr.url); s.setAttribute('target', '_blank'); s.setAttribute('rel', 'noopener'); }
  if (glyph) s.append(icon(doc, pr.icon, 14));
  if (number && pr.number != null) s.append(textEl(doc, 'span', 'runs-pr-num', `PR #${pr.number}`));
  if (word) s.append(textEl(doc, 'span', 'runs-pr-word', pr.word));
  else s.setAttribute('aria-label', pr.word);
  return s;
}

const iconButton = (doc, cls, name, label) => button(doc, null, { size: 'sm', variant: 'quiet', cls: `btn-icon ${cls}`, icon: icon(doc, name, 14), label });

export function rowLabels(doc, labels) {
  if (!labels || !labels.length) return null;
  const { shown, more } = splitShown(labels, 2);
  const box = doc.createElement('span');
  box.className = 'runs-row-labels';
  box.append(...shown.map((l) => labelChip(doc, l)));
  if (more) {
    const m = textEl(doc, 'span', 'label-more', `+${more}`);
    m.title = labels.slice(2).join(', ');
    box.append(m);
  }
  return box;
}

function renderRounds(doc, r, { roundsOpen = new Set(), roundsAll = new Set(), now }) {
  const key = `rounds:${r.roundsId}`;
  const open = roundsOpen.has(key);
  const n = r.rounds.length;
  const bar = doc.createElement('div');
  bar.className = 'runs-rounds-line';
  const t = textEl(doc, 'button', 'runs-rounds-toggle', `${n} ${n === 1 ? 'round' : 'rounds'}`);
  t.prepend(icon(doc, open ? 'chevron-down' : 'chevron', 12));
  t.type = 'button';
  t.dataset.roundsKey = key;
  t.setAttribute('aria-expanded', open ? 'true' : 'false');
  t.setAttribute('aria-label', `${open ? 'Hide' : 'Show'} the ${n} ${n === 1 ? 'round' : 'rounds'} of ${r.title}`);
  bar.append(textEl(doc, 'span', 'runs-rounds-text', r.roundsLine || ''), t);
  if (!open) return [bar];
  const list = doc.createElement('div');
  list.className = 'runs-rounds';
  list.setAttribute('role', 'list');
  const all = roundsAll.has(key) || n <= ROUNDS_SHOWN;
  for (const rd of all ? r.rounds : r.rounds.slice(0, ROUNDS_SHOWN)) {
    const a = doc.createElement('a');
    a.className = `runs-round${rd.live && !rd.outcome ? ' is-live' : ''}`;
    a.setAttribute('role', 'listitem');
    a.setAttribute('href', rd.href);
    a.dataset.pipelineId = rd.pipelineId || '';
    a.append(textEl(doc, 'span', 'runs-round-n', `R${rd.n}`), textEl(doc, 'span', 'runs-round-words', rd.words),
      textEl(doc, 'span', 'runs-round-time', rd.time || ''));
    list.append(a);
  }
  if (!all) {
    const more = textEl(doc, 'button', 'runs-rounds-more', `+${n - ROUNDS_SHOWN} earlier`);
    more.type = 'button';
    more.dataset.roundsKey = key;
    list.append(more);
  }
  return [bar, list];
}

const isRunsParent = (r, parent) => r.kind === 'chain' || parent;
const PR_FORMS = new Set(['in-review', 'merged']);

function renderItem(doc, r, { section = '', level = 'top', checked, selecting, spansProjects = false, position = '', now = Date.now(),
  roundsOpen = new Set(), roundsAll = new Set(), bareChats = false } = {}) {
  const item = doc.createElement('div');
  const groupRowTop = r.kind === 'chain' && level === 'top';
  const bare = bareChats && r.kind === 'chat';
  item.className = `runs-item${bare ? ' is-bare' : ''}${groupRowTop ? ' is-group' : ''}${checked.has(r.key) ? ' is-checked' : ''}${r.needs && level === 'top' ? ' is-needs' : ''}`;
  item.dataset.rowKey = r.key;
  item.dataset.level = level;
  item.dataset.stateWord = r.model.word;
  const pick = doc.createElement('span');
  pick.className = 'runs-pick';
  const box = doc.createElement('input');
  box.type = 'checkbox';
  box.className = 'runs-check';
  box.checked = checked.has(r.key);
  box.setAttribute('aria-label', `Select ${r.title}`);
  const a = doc.createElement('a');
  a.className = `runs-row runs-row-${r.kind}`;
  a.setAttribute('href', r.href);
  const costText = costTitle(r);
  if (costText) a.title = costText;
  for (const [k, v] of Object.entries({ rowKey: r.key, kind: r.kind, state: r.model.state, pipelineId: r.pipelineId, projectKey: r.projectKey,
    groupId: r.kind === 'chain' ? r.groupId : '' })) if (v) a.dataset[k] = v;
  if (r.runId) a.dataset.runId = r.runId;
  a.dataset.line = r.model.line;
  if (r.memberKeys) a.dataset.memberKeys = [...r.memberKeys].join(' ');
  if (r.roundKeys && r.roundKeys.size) a.dataset.roundKeys = [...r.roundKeys].join(' ');
  const parent = r.kind === 'chat' && Array.isArray(r.members) && r.members.length > 0;
  const grouped = r.kind === 'chain' || r.kind === 'chat-group' || parent;
  const isRun = r.kind !== 'chat' && r.kind !== 'chat-group';
  const nested = level === 'member' && isRun;
  const right = doc.createElement('span');
  right.className = 'runs-row-right';
  if (grouped && !parent && !groupRowTop) right.append(textEl(doc, 'span', 'runs-count', r.count));
  const prGlyph = isRun && !!r.ring && PR_FORMS.has(r.ring.form);
  if (r.model.pr && !r.model.pr.pending && !groupRowTop && (nested ? !!r.chatId && !prGlyph : true)) {
    right.append(prChip(doc, r.model.pr, nested ? { word: false } : { glyph: !prGlyph }));
  }
  const time = Number.isFinite(r.activityMs) ? rowTime(r.activityMs, now) : (r.time || '');
  let line = level === 'member' && LIVE_MEMBER.has(r.model.state) && !r.model.prNeeds ? r.model.line : listLine(r, { section, time });
  if (spansProjects && level === 'top' && r.groupName) line = and(line, r.groupName);
  if (level === 'member') line = memberLine(r.model, line);
  const mark0 = isRun && r.ring ? renderStatusRing(doc, r.ring) : renderStatusDot(doc, r.model);
  pick.append(...(bare ? [box] : r.chatId ? [mark0] : [mark0, box]));
  const stack = !!(r.rounds && r.rounds.length);
  const title = textEl(doc, 'span', 'runs-row-title', position ? `${position} · ${r.title}` : r.title);
  const mark = r.kind === 'chat' && !bare ? chatMark(doc, r) : null;
  if (mark) title.prepend(mark);
  if (groupRowTop) {
    const chain = icon(doc, 'link', 13, 'runs-chain-mark');
    chain.title = r.groupKind === 'user' ? 'Group of runs' : 'Chained runs';
    title.prepend(chain);
  }
  const lab = level === 'top' ? rowLabels(doc, r.labels) : null;
  const subClass = r.model.prUnknown ? 'runs-row-sub tone-muted' : 'runs-row-sub';
  const runsShow = grouped && isRunsParent(r, parent) && r.open;
  const quietParent = runsShow && (parent ? r.model.state === 'following' : !r.needs && (r.model.state === 'working' || r.model.state === 'starting'));
  let sub = nested || quietParent || (stack && !r.roundsOwnLine) ? null : textEl(doc, 'span', subClass, line);
  if (sub && r.reviewStop) sub.title = `${sub.textContent}\n${reviewReasonSentence(r.reviewStop, { max: Infinity })}`;
  if (groupRowTop && !quietParent) {
    const words = groupRowLine(r, { time, at: dueTime });
    const rest = [...words.rest, ...(spansProjects && r.groupName ? [r.groupName] : [])];
    sub = doc.createElement('span');
    sub.className = subClass;
    sub.append(textEl(doc, 'span', 'runs-row-lead', words.lead), textEl(doc, 'span', 'runs-row-rest', rest.length ? ` · ${rest.join(' · ')}` : ''));
    const why = groupReviewReason(r);
    sub.title = why ? `${sub.textContent}\n${reviewReasonSentence(why, { max: Infinity })}` : sub.textContent;
  }
  a.append(...[title, lab, groupRowTop ? null : right, sub].filter(Boolean));
  const tail = doc.createElement('span');
  tail.className = 'runs-row-tail';
  if (grouped) {
    const n = r.memberCount ?? r.members.length;
    const t = iconButton(doc, 'runs-expand', 'chevron-down', r.kind === 'chain' ? `${r.open ? 'Hide' : 'Show'} its runs` : `${r.open ? 'Hide' : 'Show'} the ${n} ${r.memberNoun || 'runs'} in ${r.title}`);
    t.dataset.chainKey = r.key;
    t.setAttribute('aria-expanded', r.open ? 'true' : 'false');
    tail.append(t);
  }
  const more = iconButton(doc, 'runs-more', 'more', `More for ${r.title}`);
  more.dataset.rowKey = r.key;
  more.setAttribute('aria-haspopup', 'menu');
  tail.append(more);
  item.append(pick, a, tail);
  if (stack) item.append(...renderRounds(doc, r, { roundsOpen, roundsAll, now }));
  if (grouped && r.open) {
    const list = doc.createElement('div');
    list.className = `runs-members${isRunsParent(r, parent) ? ' runs-members-tree' : ''}${parent ? ' runs-members-chat' : ''}`;
    list.setAttribute('role', 'list');
    for (const mb of r.members) {
      list.append(renderItem(doc, { ...mb, href: mb.href || '#runs', title: mb.title || '(untitled)' },
        { level: 'member', checked, selecting, now, bareChats, roundsOpen, roundsAll,
          position: r.kind !== 'chain' || r.groupKind === 'user' || mb.adhoc || mb.plans ? '' : String(memberRunNumber(r, mb) ?? mb.position) }));
    }
    item.append(list);
  }
  return item;
}

const SHOW_EMPTY = Object.freeze({ needs: 'Nothing needs you.', running: 'No running runs.', waiting: 'Nothing is waiting.', finished: 'No finished runs yet.', ready: 'Nothing is ready to ship.', archived: 'No archived runs.' });

export const RUNS_LOADING = 'Loading runs…';
export const RUNS_OFFLINE = "The runs show here once Worca's server is reachable again.";

export function paintRings(host, model) {
  const byKey = new Map();
  const add = (r) => { byKey.set(r.key, r); for (const m of r.members || []) add(m); };
  for (const s of model.sections) if (!s.collapsed) s.rows.forEach(add);
  for (const el of host.querySelectorAll('.runs-item > .runs-pick > .status-ring')) {
    const r = byKey.get(el.closest('.runs-item').dataset.rowKey);
    if (r && r.ring) paintStatusRing(el, r.ring);
  }
}

export function renderRunsList(doc, model, { checked = new Set(), selecting = false, emptyText = 'No runs yet.', note = '',
  loading = false, offline = false, retry = false, emptyByShow = SHOW_EMPTY, loadingText = RUNS_LOADING,
  offlineText = RUNS_OFFLINE, roundsOpen = new Set(), roundsAll = new Set(), bareChats = false } = {}) {
  const out = [];
  for (const s of model.sections) {
    const sec = doc.createElement('section');
    sec.className = `runs-sec runs-sec-${s.id.split(':')[0]}`;
    sec.dataset.section = s.id;
    sec.setAttribute('aria-label', s.title);
    const collapsible = s.collapsed !== undefined;
    const head = s.bare ? null : doc.createElement(collapsible ? 'button' : 'div');
    if (head) {
      head.className = 'runs-sec-head';
      if (collapsible) { head.type = 'button'; head.dataset.sectionKey = s.id; head.setAttribute('aria-expanded', s.collapsed ? 'false' : 'true'); }
      head.append(textEl(doc, 'span', 'runs-sec-title', s.title), ...(s.kind ? [kindChip(doc, s.kind)].filter(Boolean) : []), textEl(doc, 'span', 'runs-count', String(s.count)));
      if (s.icon) head.prepend(icon(doc, s.icon, 14, 'runs-sec-ic'));
      if (s.chev && collapsible) {
        const chev = doc.createElement('span');
        chev.className = 'runs-sec-chev';
        chev.setAttribute('aria-hidden', 'true');
        chev.append(icon(doc, 'chevron-down', 12));
        head.append(chev);
      }
    }
    const rows = doc.createElement('div');
    rows.className = 'runs-sec-rows';
    rows.hidden = !!s.collapsed;
    const sectionWord = s.id === 'needs' || s.id === 'running' ? s.id : '';
    if (!s.collapsed) for (const r of s.rows) rows.append(renderItem(doc, r, { section: sectionWord, checked, selecting, spansProjects: model.spansProjects, now: model.now, roundsOpen, roundsAll, bareChats }));
    sec.append(...(head ? [head] : []), rows);
    if (s.more) {
      sec.append(button(doc, s.moreLabel || 'Show older', { size: 'sm', variant: 'quiet', cls: 'runs-older' }));
    }
    out.push(sec);
  }
  const retryBtn = () => button(doc, 'Try again', { size: 'sm', cls: 'btn-secondary runs-retry', data: { runsRetry: '1' } });
  if (!model.shown) {
    if (loading && !model.total) out.push(textEl(doc, 'p', 'runs-note runs-loading', loadingText));
    else if (offline && !model.total) {
      const p = textEl(doc, 'p', 'runs-note runs-offline', offlineText);
      if (retry && !note) p.append(' ', retryBtn());
      out.push(p);
    } else out.push(textEl(doc, 'p', 'runs-note', emptyByShow[model.view.show] || emptyText));
  }
  if (note) {
    const p = textEl(doc, 'p', 'runs-note runs-note-err', note);
    if (retry) p.append(' ', retryBtn());
    out.push(p);
  }
  return out;
}
