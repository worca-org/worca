import { basename } from 'node:path';
import {
  parseAt, parseEvery, normalizeRule, previewOccurrences, describeRule, formatInstant, localDate,
  isValidTimeZone, zonedParts, isRealDate, OVERLAP_POLICIES,
} from '../../shared/schedule/recurrence.mjs';
import { ASK_LIMITS } from './limits.mjs';
import { holdsHidingMark } from './mask-guard.mjs';
import { redactProse } from './redact.mjs';
import { BREAKS_RE, cardEventPrompt, cardNoticeText } from './card-event-text.mjs';
import { HINDSIGHT_NAME, SCAN_WORDS, isScanSize } from '../../shared/hindsight.mjs';

export const MAX_AHEAD_MS = 366 * 86_400_000;
export const SCHEDULE_CHANGE_ACTIONS = Object.freeze(['run_now', 'move', 'edit', 'cancel', 'delete']);

const ENDED_TICKET = Object.freeze({ canceled: 'was canceled', missed: 'was missed', failed: 'could not start', skipped: 'was skipped' });
const ENDED_PIPELINE = Object.freeze({ error: 'ended with an error', stopped: 'was stopped', interrupted: 'was interrupted' });
const pipelineEnded = (ref) => (ref.status === 'interrupted' && ref.resumable === true ? null : ENDED_PIPELINE[ref.status]);

const str = (v) => (typeof v === 'string' ? v.trim() : '');
const clip = (v, n) => String(v ?? '').replace(BREAKS_RE, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const fieldError = (msg, field) => String(msg || '').replace(/--(?:every|at)\b:?\s*/g, '').replace(/^/, `${field}: `);

export function effectiveTimeZone(tz) {
  if (isValidTimeZone(tz)) return tz;
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
}

export function whenText(ms, tz, nowMs) {
  return formatInstant(ms, tz, { withYear: zonedParts(ms, tz).y !== zonedParts(nowMs, tz).y });
}

function endOf(input, errors) {
  const until = str(input.until);
  const hasCount = input.count !== undefined && input.count !== null && input.count !== '';
  if (until && hasCount) { errors.push('give until OR count, not both'); return null; }
  if (until) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(until)) { errors.push('until must be a date, YYYY-MM-DD'); return null; }
    const [y, m, d] = until.split('-').map(Number);
    if (!isRealDate(y, m, d)) { errors.push(`until: "${until}" is not a valid date`); return null; }
    return { type: 'until', until };
  }
  if (hasCount) {
    const c = Number(input.count);
    if (!Number.isInteger(c) || c < 1 || c > 1000) { errors.push('count must be a whole number from 1 to 1000'); return null; }
    return { type: 'count', count: c };
  }
  return undefined;
}

export function describeSeries(rule, nowMs, n = 3) {
  return {
    sentence: describeRule(rule),
    next: previewOccurrences(rule, nowMs, n).map((ms) => ({ at: new Date(ms).toISOString(), when: whenText(ms, rule.tz, nowMs) })),
  };
}

export function resolveScheduleSpec(input = {}, { nowMs, timeZone = null, defaults = {}, afterRef = null } = {}) {
  const inp = input && typeof input === 'object' ? input : {};
  const tz = effectiveTimeZone(timeZone);
  const when = str(inp.when);
  const every = str(inp.every);
  const after = str(inp.after);
  const errors = [];
  const repeatOnly = ['until', 'count', 'overlap', 'maxFailures'].filter((k) => inp[k] !== undefined && inp[k] !== null && inp[k] !== '');
  const afterOnly = ['afterPolicy', 'sourceFromPrevious'].filter((k) => (k === 'sourceFromPrevious' ? inp[k] === true : inp[k] !== undefined && inp[k] !== null && inp[k] !== ''));
  if ([when, every, after].filter(Boolean).length > 1) return { ok: false, errors: ['give when (run once), every (repeat) OR after (another run), not both'] };
  if (!after && afterOnly.length) return { ok: false, errors: [`${afterOnly.join(', ')} only appl${afterOnly.length === 1 ? 'ies' : 'y'} with after`] };
  if (after) {
    if (repeatOnly.length) return { ok: false, errors: [`${repeatOnly.join(', ')} only apply with every`] };
    if (typeof afterRef !== 'function') return { ok: false, errors: ['after: scheduled runs are unavailable here'] };
    const policy = inp.afterPolicy === undefined || inp.afterPolicy === null || inp.afterPolicy === '' ? 'done' : inp.afterPolicy;
    if (!['done', 'any'].includes(policy)) return { ok: false, errors: ['afterPolicy must be one of done | any'] };
    if (inp.sourceFromPrevious !== undefined && inp.sourceFromPrevious !== null && typeof inp.sourceFromPrevious !== 'boolean') return { ok: false, errors: ['sourceFromPrevious must be true or false'] };
    if (after.startsWith('sch_')) return { ok: false, errors: ['after: a repeating schedule is not supported — give the id of one of its runs'] };
    const ref = afterRef(after);
    if (!ref) return { ok: false, errors: [`after: no run or scheduled run has id ${after}`] };
    if (ref.scheduleId) return { ok: false, errors: ['after: a repeating schedule is not supported — give the id of one of its runs'] };
    const name = `‘${ref.title || after.slice(0, 8)}’`;
    const projectKey = str(inp.projectKey);
    const workspaceId = str(inp.workspaceId);
    if (workspaceId && !ref.workspaceId) return { ok: false, errors: [`after: ${name} targets a project; this run targets a workspace`] };
    if (workspaceId && ref.workspaceId !== workspaceId) return { ok: false, errors: [`after: ${name} targets another workspace; this run targets ${workspaceId}`] };
    if (!workspaceId && ref.workspaceId) return { ok: false, errors: [`after: ${name} targets a workspace; this run targets a project`] };
    if (projectKey && ref.projectKey && ref.projectKey !== projectKey) return { ok: false, errors: [`after: ${name} targets another project`] };
    const ended = ref.kind === 'ticket' ? ENDED_TICKET[ref.status] : (policy === 'any' ? null : pipelineEnded(ref));
    if (ended) return { ok: false, errors: [`after: ${name} ${ended} — nothing to wait for`] };
    return { ok: true, schedule: { kind: 'after', after: { kind: ref.kind, id: ref.id, title: ref.title || null, status: ref.status || null }, policy,
      sourceFromPrevious: inp.sourceFromPrevious === true, text: `After ${name} finishes` } };
  }
  if (!when && !every) {
    if (repeatOnly.length) return { ok: false, errors: [`${repeatOnly.join(', ')} only apply with every`] };
    return { ok: true, schedule: null };
  }
  if (when) {
    if (repeatOnly.length) return { ok: false, errors: [`${repeatOnly.join(', ')} only apply with every`] };
    const at = parseAt(when, { nowMs, tz });
    if (!at.ok) return { ok: false, errors: [fieldError(at.error, 'when')] };
    if (at.ms < nowMs - 5_000) return { ok: false, errors: [`when: ${whenText(at.ms, tz, nowMs)} (${tz}) is in the past`] };
    if (at.ms > nowMs + MAX_AHEAD_MS) return { ok: false, errors: ['when: more than a year ahead — check the date'] };
    return { ok: true, schedule: { kind: 'once', runAt: new Date(at.ms).toISOString(), when: whenText(at.ms, tz, nowMs), timeZone: tz } };
  }
  const parsed = parseEvery(every);
  if (!parsed.ok) return { ok: false, errors: [fieldError(parsed.error, 'every')] };
  const end = endOf(inp, errors);
  let overlap = 'skip';
  if (inp.overlap !== undefined && inp.overlap !== null && inp.overlap !== '') {
    if (!OVERLAP_POLICIES.includes(inp.overlap)) errors.push(`overlap must be one of ${OVERLAP_POLICIES.join(' | ')}`);
    else overlap = inp.overlap;
  }
  let maxFailures = Number.isSafeInteger(defaults.maxFailures) ? defaults.maxFailures : 3;
  if (inp.maxFailures !== undefined && inp.maxFailures !== null && inp.maxFailures !== '') {
    const n = Number(inp.maxFailures);
    if (!Number.isSafeInteger(n) || n < 0 || n > 100) errors.push('maxFailures must be a whole number from 0 to 100 (0 = never pause)');
    else maxFailures = n;
  }
  if (errors.length) return { ok: false, errors };
  const norm = normalizeRule({ ...parsed.rule, tz, ...(end ? { end } : {}) }, { todayLocal: localDate(nowMs, tz) });
  if (!norm.ok) return { ok: false, errors: [fieldError(norm.error, 'every')] };
  const series = describeSeries(norm.rule, nowMs);
  if (!series.next.length) return { ok: false, errors: ['every: this schedule has no future run — check until / count'] };
  return { ok: true, schedule: { kind: 'repeat', rule: norm.rule, ...series, overlap, maxFailures, timeZone: tz } };
}

export function scheduleRequestFields(schedule) {
  if (!schedule || typeof schedule !== 'object') return {};
  if (schedule.kind === 'once') return { scheduledFor: schedule.runAt };
  if (schedule.kind === 'repeat') return { repeat: { rule: schedule.rule, overlap: schedule.overlap, maxFailures: schedule.maxFailures } };
  if (schedule.kind === 'after') return { after: { kind: schedule.after.kind, id: schedule.after.id }, afterPolicy: schedule.policy || 'done', ...(schedule.sourceFromPrevious ? { sourceFromPrevious: true } : {}) };
  return {};
}

const SEQUENCE_TICKET_REFUSAL = 'Part of a run sequence. Use Retry, Skip or Cancel the rest there.';

const SCAN_RUNS_REFUSAL = `scanRuns is only for a schedule that starts ${HINDSIGHT_NAME}`;

const targetName = (item) => (item.workspaceId ? item.workspaceId : item.projectDir ? basename(item.projectDir) : '');
const itemTitle = (item) => clip(redactProse(item.title || (item.summary && item.summary.prompt) || 'Scheduled run'), 120);

export function createScheduleChangeValidator({ getItem, afterRef = null, sequenceOf = null, scanRunsOf = () => null, now = Date.now }) {
  return async function validateScheduleChange(input = {}, { timeZone = null } = {}) {
    const raw = input && typeof input === 'object' ? input : {};
    const id = str(raw.id);
    const action = str(raw.action);
    if (!SCHEDULE_CHANGE_ACTIONS.includes(action)) return { ok: false, errors: [`action must be one of ${SCHEDULE_CHANGE_ACTIONS.join(', ')}`] };
    if (!id) return { ok: false, errors: ['id is required (a schedule id sch_… or a scheduled run id from list_schedules)'] };
    const found = await getItem(id);
    if (!found) return { ok: false, errors: [`no schedule or scheduled run "${id}" — list_schedules shows the ids`] };
    const { kind, item } = found;
    if (kind === 'once' && ((item.after && item.after.policy === 'hold') || (typeof sequenceOf === 'function' && sequenceOf(item.id)))) {
      return { ok: false, errors: [SEQUENCE_TICKET_REFUSAL] };
    }
    const nowMs = now();
    const title = itemTitle(item);
    const occurrence = kind === 'once' && !!item.scheduleId;
    const card = {
      type: 'schedule', action, id: item.id, itemKind: kind, title, targetName: clip(targetName(item), 120),
      status: item.status, scheduleId: kind === 'recurring' ? item.id : item.scheduleId || null,
      note: clip(raw.note, ASK_LIMITS.proposalNoteMaxChars), summary: '', before: null, after: null, patch: null,
    };
    const tzOf = () => (kind === 'recurring' ? item.rule?.tz : effectiveTimeZone(timeZone));
    const beforeOnce = () => ({ when: whenText(Date.parse(item.runAt), effectiveTimeZone(timeZone), nowMs), at: item.runAt });
    const beforeCurrent = () => {
      if (!item.after) return beforeOnce();
      const prevRef = typeof afterRef === 'function' ? afterRef(item.after.id) : null;
      return { when: `after ‘${(prevRef && prevRef.title) || item.after.id.slice(0, 8)}’`, at: null };
    };
    const beforeSeries = () => ({ sentence: item.sentence, when: item.nextRunAt ? whenText(Date.parse(item.nextRunAt), item.rule.tz, nowMs) : null, at: item.nextRunAt });
    const errors = [];
    switch (action) {
      case 'run_now': {
        if (kind === 'recurring' && item.status === 'ended') return { ok: false, errors: ['this schedule has ended'] };
        if (kind === 'once' && !['scheduled', 'missed'].includes(item.status)) return { ok: false, errors: [`this run is ${item.status} and cannot be started`] };
        card.before = kind === 'recurring' ? beforeSeries() : beforeCurrent();
        card.summary = kind === 'recurring' ? `Run "${title}" once now; the schedule keeps its times` : `Start "${title}" now instead of ${card.before.when}`;
        break;
      }
      case 'move': {
        if (kind !== 'once') return { ok: false, errors: ['move changes a one-off run — for a repeating schedule use action "edit" with every'] };
        if (occurrence) return { ok: false, errors: ['this is one occurrence of a repeating schedule — edit the schedule, or skip this occurrence with skip_next_run'] };
        if (!['scheduled', 'missed'].includes(item.status)) return { ok: false, errors: [`this run is ${item.status} and can no longer be moved`] };
        if (str(raw.after)) {
          if (str(raw.when)) return { ok: false, errors: ['move: give when OR after, not both'] };
          if (item.resumePipelineId && raw.sourceFromPrevious === true) return { ok: false, errors: ['move: a resume continues on its own branch — sourceFromPrevious does not apply'] };
          const aspec = resolveScheduleSpec({ after: raw.after, afterPolicy: raw.afterPolicy ?? (item.after ? item.after.policy : undefined), sourceFromPrevious: raw.sourceFromPrevious ?? item.sourceFromPrevious,
            projectKey: item.projectKey, workspaceId: item.workspaceId }, { nowMs, timeZone: tzOf(), afterRef });
          if (!aspec.ok) return { ok: false, errors: aspec.errors.map((e) => `move: ${e.replace(/^after: /, '')}`) };
          if (aspec.schedule.after.kind === 'ticket' && aspec.schedule.after.id === item.id) return { ok: false, errors: ['move: a run cannot wait for itself'] };
          if (item.resumePipelineId && aspec.schedule.after.kind === 'pipeline' && aspec.schedule.after.id === item.resumePipelineId) return { ok: false, errors: ['move: a run cannot resume after itself'] };
          card.before = beforeCurrent();
          card.after = { afterRun: aspec.schedule.after, policy: aspec.schedule.policy, sourceFromPrevious: aspec.schedule.sourceFromPrevious, text: aspec.schedule.text };
          card.patch = { ...scheduleRequestFields(aspec.schedule), ...(aspec.schedule.sourceFromPrevious !== !!item.sourceFromPrevious ? { sourceFromPrevious: aspec.schedule.sourceFromPrevious } : {}) };
          card.summary = `${title}: ${aspec.schedule.text.replace(/^After/, 'after')}`;
          break;
        }
        const spec = resolveScheduleSpec({ when: raw.when }, { nowMs, timeZone: tzOf() });
        if (!spec.ok) return spec;
        if (!spec.schedule) return { ok: false, errors: ['move needs when'] };
        card.before = beforeCurrent();
        card.after = { when: spec.schedule.when, at: spec.schedule.runAt, timeZone: spec.schedule.timeZone };
        card.patch = { scheduledFor: spec.schedule.runAt };
        card.summary = `Move "${title}" from ${card.before.when} to ${card.after.when}`;
        break;
      }
      case 'edit': {
        if (kind !== 'recurring') return { ok: false, errors: ['edit changes a repeating schedule — for a one-off run use action "move"'] };
        if (item.status === 'ended') return { ok: false, errors: ['this schedule has ended — propose a new run with every instead'] };
        const patch = {};
        const hasEnd = ['until', 'count'].some((k) => raw[k] !== undefined && raw[k] !== null && raw[k] !== '');
        if (str(raw.every) || hasEnd) {
          let rule;
          if (str(raw.every)) {
            const parsed = parseEvery(str(raw.every));
            if (!parsed.ok) return { ok: false, errors: [fieldError(parsed.error, 'every')] };
            rule = { ...parsed.rule, tz: item.rule.tz, anchor: item.rule.anchor, end: item.rule.end };
          } else rule = { ...item.rule };
          const end = endOf(raw, errors);
          if (errors.length) return { ok: false, errors };
          if (end) rule.end = end;
          const norm = normalizeRule(rule, { todayLocal: localDate(nowMs, item.rule.tz) });
          if (!norm.ok) return { ok: false, errors: [fieldError(norm.error, 'every')] };
          if (!previewOccurrences(norm.rule, nowMs, 1).length) return { ok: false, errors: ['the edited schedule has no future run — check until / count'] };
          patch.rule = norm.rule;
        }
        if (raw.overlap !== undefined && raw.overlap !== null && raw.overlap !== '') {
          if (!OVERLAP_POLICIES.includes(raw.overlap)) errors.push(`overlap must be one of ${OVERLAP_POLICIES.join(' | ')}`);
          else if (raw.overlap !== item.overlap) patch.overlap = raw.overlap;
        }
        if (raw.maxFailures !== undefined && raw.maxFailures !== null && raw.maxFailures !== '') {
          const n = Number(raw.maxFailures);
          if (!Number.isSafeInteger(n) || n < 0 || n > 100) errors.push('maxFailures must be a whole number from 0 to 100 (0 = never pause)');
          else if (n !== item.maxFailures) patch.maxFailures = n;
        }
        const scanRuns = scanRunsOf(item.id);
        if (raw.scanRuns !== undefined && raw.scanRuns !== null && raw.scanRuns !== '') {
          if (scanRuns === null) errors.push(SCAN_RUNS_REFUSAL);
          else if (!isScanSize(raw.scanRuns)) errors.push(SCAN_WORDS.BAD_SIZE);
          else if (raw.scanRuns !== scanRuns) patch.scanRuns = raw.scanRuns;
        }
        const newTitle = clip(raw.title, 120);
        if (holdsHidingMark(newTitle, item.title)) errors.push('title holds a redacted value (***, <redacted>) in place of the stored one — leave title out to keep it, or ask the user to rename the schedule');
        else if (newTitle && newTitle !== item.title) patch.title = newTitle;
        if (errors.length) return { ok: false, errors };
        if (!Object.keys(patch).length) return { ok: false, errors: ['nothing to change — give every, until, count, overlap, maxFailures, title or, for a schedule that starts Hindsight, scanRuns with a new value'] };
        card.before = { ...beforeSeries(), overlap: item.overlap, maxFailures: item.maxFailures, title: item.title, ...(scanRuns === null ? {} : { scanRuns }) };
        const rule = patch.rule || item.rule;
        card.after = { ...describeSeries(rule, nowMs), overlap: patch.overlap ?? item.overlap, maxFailures: patch.maxFailures ?? item.maxFailures, title: patch.title ?? item.title,
          ...(scanRuns === null ? {} : { scanRuns: patch.scanRuns ?? scanRuns }) };
        card.patch = patch;
        const parts = [];
        if (patch.rule) parts.push(`${card.after.sentence}`);
        if (patch.overlap) parts.push(`overlap ${patch.overlap}`);
        if (patch.maxFailures !== undefined) parts.push(patch.maxFailures === 0 ? 'never pause on failures' : `pause after ${patch.maxFailures} failures in a row`);
        if (patch.scanRuns) parts.push(`scan ${patch.scanRuns} runs instead of ${scanRuns}`);
        if (patch.title) parts.push(`rename to "${patch.title}"`);
        card.summary = `Change "${title}": ${parts.join('; ')}`;
        break;
      }
      case 'cancel': {
        if (kind !== 'once') return { ok: false, errors: ['cancel is for a one-off run — a repeating schedule is paused (pause_schedule) or deleted (action "delete")'] };
        if (occurrence) return { ok: false, errors: ['this is one occurrence of a repeating schedule — skip it with skip_next_run instead'] };
        if (!['scheduled', 'missed'].includes(item.status)) return { ok: false, errors: [`this run is ${item.status} and can no longer be canceled`] };
        card.before = beforeCurrent();
        card.summary = item.after ? `Cancel "${title}", waiting for ${card.before.when.replace(/^after /, '')}` : `Cancel "${title}", scheduled for ${card.before.when}`;
        break;
      }
      case 'delete': {
        if (kind !== 'recurring') return { ok: false, errors: ['delete removes a repeating schedule — a one-off run is canceled (action "cancel")'] };
        card.before = beforeSeries();
        card.summary = `Delete the schedule "${title}" (${item.sentence})`;
        break;
      }
      default: break;
    }
    return { ok: true, card };
  };
}

export const scheduleEventPrompt = (answer) => cardEventPrompt('schedule', answer, { summary: 200, error: 200, detail: 300, cut: clip });

export const scheduleNoticeText = (answer) => cardNoticeText(answer, { summary: 160, cut: clip });
