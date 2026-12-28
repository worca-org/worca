import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRule, nextOccurrence, previewOccurrences, formatInstant, localDate } from '../src/shared/schedule/recurrence.mjs';
import { checkRows } from './helpers/rows.mjs';

const BERLIN = 'Europe/Berlin';
const NY = 'America/New_York';
const Z = (s) => Date.parse(s);
const rule = (r, today = '2026-09-18') => {
  const n = normalizeRule({ tz: BERLIN, ...r }, { todayLocal: today });
  assert.equal(n.ok, true, n.error);
  return n.rule;
};

test('a nightly rule keeps its wall-clock time across a DST change', () => {
  const r = rule({ freq: 'daily', time: '02:00' }, '2026-10-23');
  const got = previewOccurrences(r, Z('2026-10-23T12:00:00Z'), 4).map((t) => new Date(t).toISOString());
  assert.deepEqual(got, [
    '2026-10-24T00:00:00.000Z',
    '2026-10-25T00:00:00.000Z',
    '2026-10-26T01:00:00.000Z',
    '2026-10-27T01:00:00.000Z',
  ]);
});

test('rule kinds: weekday, interval, monthly clamp/last and end conditions produce the right dates', async () => {
  await checkRows([
    { name: 'weekday rule: the next three dates', run: () => {
      const r = rule({ freq: 'weekly', weekdays: ['fr', 'mo', 'tu', 'we', 'th'], time: '2:00' });
      assert.equal(r.time, '02:00');
      assert.deepEqual(r.weekdays, ['mo', 'tu', 'we', 'th', 'fr']);
      const now = Z('2026-09-18T16:48:00Z');
      assert.deepEqual(previewOccurrences(r, now, 3).map((t) => formatInstant(t, BERLIN)),
        ['Mon Sep 21, 02:00', 'Tue Sep 22, 02:00', 'Wed Sep 23, 02:00']);
    } },
    { name: 'interval rules count from the anchor', run: () => {
      const every3 = rule({ freq: 'daily', interval: 3, time: '06:00' }, '2026-09-18');
      assert.deepEqual(previewOccurrences(every3, Z('2026-09-18T12:00:00Z'), 3).map((t) => localDate(t, BERLIN)),
        ['2026-09-21', '2026-09-24', '2026-09-27']);
      const biweekly = rule({ freq: 'weekly', interval: 2, weekdays: ['mo'], time: '02:00' }, '2026-09-18');
      assert.deepEqual(previewOccurrences(biweekly, Z('2026-09-18T12:00:00Z'), 3).map((t) => localDate(t, BERLIN)),
        ['2026-09-28', '2026-10-12', '2026-10-26']);
    } },
    { name: 'monthly rules clamp to the last day and support "last"', run: () => {
      const r31 = rule({ freq: 'monthly', monthDay: 31, time: '03:00', tz: NY });
      assert.deepEqual(previewOccurrences(r31, Z('2026-09-18T16:00:00Z'), 3).map((t) => formatInstant(t, NY)),
        ['Wed Sep 30, 03:00', 'Sat Oct 31, 03:00', 'Mon Nov 30, 03:00']);
      const last = rule({ freq: 'monthly', monthDay: 'last', time: '03:00' });
      assert.deepEqual(previewOccurrences(last, Z('2026-09-18T16:00:00Z'), 3).map((t) => localDate(t, BERLIN)), ['2026-09-30', '2026-10-31', '2026-11-30']);
    } },
    { name: 'end conditions stop the series', run: () => {
      const until = rule({ freq: 'daily', time: '02:00', end: { type: 'until', until: '2026-09-20' } });
      assert.equal(previewOccurrences(until, Z('2026-09-18T12:00:00Z'), 10).length, 2);
      const count = rule({ freq: 'daily', time: '02:00', end: { type: 'count', count: 3 } });
      assert.equal(nextOccurrence(count, Z('2026-09-18T12:00:00Z'), { firedCount: 3 }), null);
      assert.equal(previewOccurrences(count, Z('2026-09-18T12:00:00Z'), 10, { firedCount: 1 }).length, 2);
    } },
  ]);
});

const iso = (t) => new Date(t).toISOString();

test('sub-daily slots are wall-clock across DST: the spring gap has no run, the autumn hour runs once', () => {
  const spring = rule({ freq: 'daily', step: { minutes: 30, from: '01:00', to: '04:00' } }, '2027-03-27');
  assert.deepEqual(previewOccurrences(spring, Z('2027-03-27T23:00:00Z'), 5).map((t) => formatInstant(t, BERLIN)),
    ['Sun Mar 28, 01:00', 'Sun Mar 28, 01:30', 'Sun Mar 28, 03:00', 'Sun Mar 28, 03:30', 'Sun Mar 28, 04:00']);
  const autumn = rule({ freq: 'daily', step: { minutes: 30, from: '01:30', to: '03:30' } }, '2026-10-24');
  assert.deepEqual(previewOccurrences(autumn, Z('2026-10-24T22:00:00Z'), 5).map(iso), [
    '2026-10-24T23:30:00.000Z',
    '2026-10-25T00:00:00.000Z',
    '2026-10-25T00:30:00.000Z',
    '2026-10-25T02:00:00.000Z',
    '2026-10-25T02:30:00.000Z',
  ]);
  assert.equal(iso(nextOccurrence(rule({ freq: 'daily', time: '02:30' }, '2027-03-27'), Z('2027-03-27T12:00:00Z'))), '2027-03-28T01:30:00.000Z');
});

