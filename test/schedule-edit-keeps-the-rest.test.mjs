import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { checkRows } from './helpers/rows.mjs';
import { normalizeRule, MISSED_POLICIES, OVERLAP_POLICIES } from '../src/shared/schedule/recurrence.mjs';

const { window } = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
for (const k of ['window', 'document', 'Node', 'HTMLElement', 'Event', 'KeyboardEvent']) Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true });
// Why: Each dialog lists every zone of the system, which takes most of the time here and is not what is checked.
Intl.supportedValuesOf = () => [];
const { openScheduleDialog } = await import('../ui/public/scheduled-runs/schedule-dialog.mjs');

const NOW = Date.parse('2026-12-11T14:20:00Z');
const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const AWAY = ['Pacific/Auckland', 'America/Lima'].find((zone) => zone !== HERE);

const DAYS = {
  'every day': { freq: 'daily' },
  'every third day': { freq: 'daily', interval: 3 },
  weekdays: { freq: 'weekly', weekdays: ['mo', 'tu', 'we', 'th', 'fr'] },
  'picked days, every second week': { freq: 'weekly', interval: 2, weekdays: ['tu', 'su'] },
  'day 31': { freq: 'monthly', monthDay: 31 },
  'the last day': { freq: 'monthly', monthDay: 'last', interval: 2 },
};
const AT = { at: '#sx-ns-at', from: '#sx-ns-from', times: '#sx-ns-times' };
const TIMES = {
  'at one time': [{ time: '03:40' }, AT.at, '04:40', { time: '04:40' }],
  'at set times': [{ times: ['09:00', '13:30'] }, AT.times, '10:00, 13:30', { times: ['10:00', '13:30'] }],
  'every 15 minutes, all day': [{ step: { minutes: 15 } }],
  'every 15 minutes from midnight': [{ step: { minutes: 15, from: '00:00', to: '18:00' } }, AT.from, '01:00', { step: { minutes: 15, from: '01:00', to: '18:00' } }],
  'every 15 minutes to midnight': [{ step: { minutes: 15, from: '09:00', to: '23:59' } }, AT.from, '10:00', { step: { minutes: 15, from: '10:00', to: '23:59' } }],
  'every 90 minutes': [{ step: { minutes: 90, from: '08:00', to: '20:00' } }],
  'every 3 hours': [{ step: { minutes: 180 } }],
};
const ENDS = [{ type: 'never' }, { type: 'until', until: '2027-03-31' }, { type: 'count', count: 7 }];
const storedRule = (days, times, end) => {
  const made = normalizeRule({ ...days, ...times, tz: AWAY, anchor: '2026-12-01', end });
  assert.ok(made.ok, made.error);
  return made.rule;
};

async function save(stored, edit = () => {}) {
  const { rule, ...policies } = stored;
  const done = openScheduleDialog({ mode: 'edit', now: () => NOW, tz: HERE, task: 'Nightly', initial: { rule, ...policies, runsCount: 2 } });
  const dialog = document.getElementById('schedule-dialog');
  edit((sel, value) => { const node = dialog.querySelector(sel); node.value = value; node.dispatchEvent(new window.Event('input', { bubbles: true })); });
  dialog.querySelector('.sx-ns-ok').click();
  assert.equal(document.getElementById('schedule-dialog'), null, `not saved: ${dialog.querySelector('[role="alert"]').textContent}`);
  const { repeat, ...rest } = await done;
  await new Promise(setImmediate);
  return { ...repeat, ...rest };
}

test('Edit a schedule and press Save: nothing the person did not touch has changed', async () => {
  const policies = MISSED_POLICIES.flatMap((ifMissed) => OVERLAP_POLICIES.map((overlap, i) => ({ ifMissed, overlap, maxFailures: i * 4, graceMin: [30, 45, 1440][i] })));
  let n = 0;
  await checkRows(Object.entries(DAYS).flatMap(([day, days]) => Object.entries(TIMES).map(([when, [times, field, typed, changed]]) => ({ name: `${day}, ${when}`, run: async () => {
    const end = ENDS[n % ENDS.length];
    const stored = { rule: storedRule(days, times, end), ...policies[n++ % policies.length] };
    assert.deepEqual(await save(stored), stored);
    if (field) assert.deepEqual(await save(stored, (type) => type(field, typed)), { ...stored, rule: storedRule(days, changed, end) }, 'only the hour');
  } }))));
});
