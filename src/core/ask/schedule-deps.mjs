import { getThread } from './store.mjs';
import {
  listSchedules, listTickets, getSchedule, getTicket, pauseSchedule, resumeSchedule, skipNext, scheduleCounts, afterRefOf, scheduleHoldsGoneStep,
} from '../scheduler.mjs';
import { listNotifications, markRead, markAllRead, unreadCount } from '../notifications.mjs';
import { sequenceOfTicket } from '../run-sequences.mjs';
import { scheduleDefaults } from '../settings.mjs';
import { createScheduleChangeValidator, resolveScheduleSpec, effectiveTimeZone, whenText } from './schedule-spec.mjs';
import { previewOccurrences } from '../../shared/schedule/recurrence.mjs';
import { GONE_STEP_TEXT, capabilitiesOf } from '../../shared/workflow-capabilities.mjs';
import { SCAN_DEFAULT, isScanSize } from '../../shared/hindsight.mjs';
import { startedWorkflowId } from '../memory/gone-step.mjs';
import { getDb } from '../db.mjs';

export function getScheduleItem(id) {
  if (typeof id !== 'string' || !id) return null;
  if (id.startsWith('sch_')) { const s = getSchedule(id); return s ? { kind: 'recurring', item: s } : null; }
  const t = getTicket(id);
  return t ? { kind: 'once', item: t } : null;
}

function scanRunsOf(scheduleId) {
  const schedule = getSchedule(scheduleId, { withRequest: true });
  if (!schedule || !capabilitiesOf(startedWorkflowId(getDb(), schedule)).scansRuns) return null;
  return isScanSize(schedule.request?.scanRuns) ? schedule.request.scanRuns : SCAN_DEFAULT;
}

const validateChange = createScheduleChangeValidator({ getItem: getScheduleItem, afterRef: afterRefOf, sequenceOf: sequenceOfTicket, scanRunsOf });

export async function validateScheduleChange(input, opts) {
  const checked = await validateChange(input, opts);
  const card = checked.ok ? checked.card : null;
  if (card?.action === 'run_now' && card.scheduleId && scheduleHoldsGoneStep(card.scheduleId)) return { ok: false, errors: [GONE_STEP_TEXT] };
  return checked;
}

export function threadTimeZone(threadId) {
  let tz = null;
  try { tz = threadId ? getThread(threadId)?.context?.timeZone ?? null : null; } catch { tz = null; }
  return effectiveTimeZone(tz);
}

export function defaultScheduleDeps({ threadId = null, reader = null } = {}) {
  const who = typeof reader === 'string' && reader ? reader : null;
  const r = who ? { reader: who } : {};
  return {
    schedules: {
      timeZone: () => threadTimeZone(threadId),
      now: () => Date.now(),
      defaults: () => scheduleDefaults(),
      when: (iso) => { const ms = Date.parse(iso); return Number.isFinite(ms) ? whenText(ms, threadTimeZone(threadId), Date.now()) : null; },
      nextDates: (rule, firedCount = 0) => (rule ? previewOccurrences(rule, Date.now(), 3, { firedCount })
        .map((ms) => ({ at: new Date(ms).toISOString(), when: whenText(ms, rule.tz, Date.now()) })) : []),
      list: ({ includeEnded = false } = {}) => ({
        schedules: listSchedules({ includeEnded }),
        runs: listTickets({ all: includeEnded, oneShotOnly: false, limit: 500 }),
        counts: { ...scheduleCounts(), unread: unreadCount('schedule', r) },
      }),
      get: (id) => {
        const found = getScheduleItem(id);
        if (!found) return null;
        const history = found.kind === 'recurring' ? listTickets({ scheduleId: found.item.id, all: true, limit: 50, newestFirst: true }) : [];
        const notifications = listNotifications({ scheduleId: found.kind === 'recurring' ? found.item.id : null, limit: 50, ...r })
          .filter((n) => found.kind === 'recurring' || n.ticketId === found.item.id);
        return { ...found, history, notifications };
      },
      activity: ({ unread = false, problems = false, limit = 30 } = {}) => ({
        notifications: listNotifications({ scope: 'schedule', unread, problems, limit, ...r }),
        unread: unreadCount('schedule', r),
      }),
      preview: (input, { nowMs = Date.now() } = {}) => resolveScheduleSpec(input, {
        nowMs, timeZone: threadTimeZone(threadId), defaults: scheduleDefaults(), afterRef: afterRefOf,
      }),
      validateChange: (input) => validateScheduleChange(input, { timeZone: threadTimeZone(threadId) }),
      getItem: getScheduleItem,
      pause: (id) => pauseSchedule(id, who ? { by: who } : {}),
      resume: (id) => resumeSchedule(id, who ? { by: who } : {}),
      skipNext: (id) => skipNext(id, who ? { by: who } : {}),
      markRead: (ids) => ids.map((id) => markRead(id, r)).filter(Boolean).length,
      markAllRead: () => markAllRead('schedule', r),
      unread: () => unreadCount('schedule', r),
    },
  };
}
