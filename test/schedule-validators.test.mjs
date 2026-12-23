// test/schedule-validators.test.mjs — the rules for a schedule's fields: the five checks (src/core/scheduler.mjs) with
// their words, and what each door of the server says to a bad value and to a null: a start, a change to a waiting run, a
// change to a repeating schedule, and the resume of a paused run at a time.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { useSandboxHome } from './helpers/source-branch-current.mjs';
import { appServer } from './helpers/app-server.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { graphResumePoint } from './helpers/graph-templates.mjs';
import { addProject } from '../src/core/projects.mjs';
import * as scheduler from '../src/core/scheduler.mjs';

useTempHome(after, 'worca-schedule-checks-');
useSandboxHome(after);
const prevMock = process.env.WORCA_MOCK;
process.env.WORCA_MOCK = '1';
let srv; let base; let dir;
before(async () => {
  const mod = await import('../ui/server.mjs');
  srv = appServer(mod.app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  dir = gitDir('schedule-checks');
  await addProject({ name: 'gateway', path: dir });
});
after(async () => {
  await new Promise((r) => srv.close(r));
  if (prevMock === undefined) delete process.env.WORCA_MOCK; else process.env.WORCA_MOCK = prevMock;
});

const GRACE = 'graceMin must be a whole number of minutes from 0 to 10080';
const FAILURES = 'maxFailures must be a whole number from 0 to 100 (0 = never pause)';
const MISSED = 'ifMissed must be one of run | skip';
const POLICY = 'afterPolicy must be one of done | any';
const NOT_TEXT = 'scheduledFor must be an ISO 8601 string';
const NO_ZONE = 'scheduledFor must be ISO 8601 with a UTC offset or Z, e.g. 2026-09-19T02:00:00+02:00';
const NO_DATE = 'scheduledFor is not a valid date';
const PAST = 'scheduledFor is in the past';
const inHours = (h) => new Date(Date.now() + h * 3600e3).toISOString();

test('each check takes the field by the name its door gives it, and answers with one sentence', () => {
  const { checkGraceMin, checkMaxFailures, checkIfMissed, checkAfterPolicy } = scheduler;
  const rows = [   // [the check, its label, values it takes, values it refuses, the sentence]
    [checkGraceMin, 'graceMin', [0, 360, 10080], [-1, 10081, 1.5, '5', NaN, null, undefined, [], true], GRACE],
    [checkMaxFailures, 'maxFailures', [0, 3, 100], [-1, 101, 0.5, '3', null, undefined, {}], FAILURES],
    [checkMaxFailures, 'repeat.maxFailures', [1], [101], `repeat.${FAILURES}`],
    [checkIfMissed, 'ifMissed', ['run', 'skip'], ['later', '', null, undefined, 0, 'RUN'], MISSED],
    [checkAfterPolicy, 'afterPolicy', ['done', 'any'], ['hold', 'sometimes', '', null, undefined], POLICY],   // `hold` is a run sequence's own word
    [checkAfterPolicy, 'when', [], ['x'], 'when must be one of done | any'],
  ];
  for (const [check, label, good, bad, error] of rows) {
    for (const v of good) assert.deepEqual(check(v, label), { ok: true }, `${label}: ${JSON.stringify(v)}`);
    for (const v of bad) assert.deepEqual(check(v, label), { ok: false, error }, `${label}: ${JSON.stringify(v)}`);
  }
});

test('a time: read once, five seconds of grace for the way here, and worded by the name it was given', () => {
  const { checkRunAt } = scheduler;
  const at = '2026-12-24T10:00:00Z'; const ms = Date.parse(at);
  assert.deepEqual(checkRunAt(at, 'scheduledFor', { now: ms - 1 }), { ok: true, ms });
  assert.deepEqual(checkRunAt(' 2026-12-24T12:00:00+02:00 ', 'scheduledFor', { now: ms }), { ok: true, ms }, 'the offset counts');
  assert.deepEqual(checkRunAt(at, 'scheduledFor', { now: ms + 5000 }), { ok: true, ms });
  assert.deepEqual(checkRunAt(at, 'scheduledFor', { now: ms + 5001 }), { ok: false, error: PAST });
  assert.deepEqual(checkRunAt('2020-01-01T00:00:00Z', 'scheduledFor'), { ok: false, error: PAST }, 'now, unless told');
  for (const [value, error] of [[null, NOT_TEXT], [undefined, NOT_TEXT], [5, NOT_TEXT], ['', NOT_TEXT], ['soon', NO_ZONE], ['2026-12-24T10:00:00', NO_ZONE], ['2026-02-30T10:00:00Z', NO_DATE]]) {
    assert.deepEqual(checkRunAt(value, 'scheduledFor', { now: 0 }), { ok: false, error }, JSON.stringify(value));
    assert.deepEqual(checkRunAt(value, 'the time', { now: 0 }), { ok: false, error: error.replace('scheduledFor', 'the time') });
  }
  assert.deepEqual(checkRunAt('2020-01-01T00:00:00Z', 'the time'), { ok: false, error: 'the time is in the past' });
});

const send = async (method, path, body) => {
  const r = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};
const start = (more) => send('POST', '/api/run', { projectDir: dir, prompt: 'do it', ...more });
const RULE = { freq: 'daily', time: '09:00', tz: 'UTC' };
/** Each door: how a waiting run or a schedule gets there, and what it then holds. */
const DOORS = {
  start: async (fields) => {
    const r = await start({ scheduledFor: inHours(3), ...fields });
    return { ...r, held: r.status === 202 ? scheduler.getTicket(r.body.runId ?? r.body.ticket?.id ?? r.body.item?.id) : null };
  },
  'start, repeating': async ({ maxFailures, ...fields }) => {
    const r = await start({ repeat: { rule: RULE, ...(maxFailures === undefined ? {} : { maxFailures }) }, ...fields });
    return { ...r, held: r.status === 202 ? scheduler.getSchedule(r.body.scheduleId) : null };
  },
  'a waiting run': async (fields) => {
    const made = await start({ scheduledFor: inHours(3), graceMin: 42, ifMissed: 'skip' });
    const id = made.body.runId;
    const r = await send('PATCH', `/api/schedules/${id}`, fields);
    return { ...r, held: scheduler.getTicket(id) };
  },
  'a repeating schedule': async (fields) => {
    const made = await start({ repeat: { rule: RULE, maxFailures: 7 }, graceMin: 42, ifMissed: 'skip' });
    const id = made.body.scheduleId;
    const r = await send('PATCH', `/api/schedules/${id}`, fields);
    return { ...r, held: scheduler.getSchedule(id) };
  },
  resume: async (fields) => {
    const { id } = await seedPipeline(dir, { title: 'Paused', status: 'paused', resumePoint: graphResumePoint({ pipelineDir: dir }) });
    const r = await send('POST', '/api/schedules/resume', { pipelineId: id, scheduledFor: inHours(3), ...fields });
    return { ...r, held: r.status === 202 ? scheduler.resumeTicketsFor(id)[0] : null };
  },
};

test('what each door says to a bad value, and to a null', async () => {
  const refuses = (error) => ({ status: 400, error });
  const holds = (status, held) => ({ status, held });
  const rows = [
    ['start', { graceMin: -1 }, refuses(GRACE)],
    ['start', { graceMin: null }, holds(202, { graceMin: 360 })],
    ['start', { graceMin: 0 }, holds(202, { graceMin: 0 })],
    ['start', { ifMissed: 'later' }, refuses(MISSED)],
    ['start', { ifMissed: null }, holds(202, { ifMissed: 'run' })],
    ['start', { scheduledFor: '2020-01-01T00:00:00Z' }, refuses(PAST)],
    ['start', { scheduledFor: 'soon' }, refuses(NO_ZONE)],
    ['start', { scheduledFor: undefined, after: { kind: 'ticket', id: 'x' }, afterPolicy: 'hold' }, refuses(POLICY)],
    ['start, repeating', { maxFailures: 101 }, refuses(`repeat.${FAILURES}`)],
    ['start, repeating', { maxFailures: null }, holds(202, { maxFailures: 3 })],
    ['start, repeating', { maxFailures: 0 }, holds(202, { maxFailures: 0 })],

    ['a waiting run', { graceMin: -1 }, holds(200, { graceMin: 42 })],       // a bad one is dropped here, not refused
    ['a waiting run', { graceMin: 10081 }, holds(200, { graceMin: 42 })],
    ['a waiting run', { graceMin: null }, holds(200, { graceMin: 42 })],
    ['a waiting run', { graceMin: 5 }, holds(200, { graceMin: 5 })],
    ['a waiting run', { ifMissed: 'later' }, refuses(MISSED)],
    ['a waiting run', { ifMissed: null }, holds(200, { ifMissed: 'skip' })],
    ['a waiting run', { scheduledFor: '2020-01-01T00:00:00Z' }, refuses(PAST)],
    ['a waiting run', { scheduledFor: 5 }, refuses(NOT_TEXT)],
    ['a waiting run', { after: { kind: 'ticket', id: 'x' }, afterPolicy: 'hold' }, refuses(POLICY)],
    ['a waiting run', { afterPolicy: 'hold' }, refuses(POLICY)],

    ['a repeating schedule', { graceMin: -1 }, refuses(GRACE)],
    ['a repeating schedule', { graceMin: null }, refuses(GRACE)],
    ['a repeating schedule', { graceMin: 5 }, holds(200, { graceMin: 5 })],
    ['a repeating schedule', { maxFailures: 101 }, refuses(FAILURES)],
    ['a repeating schedule', { maxFailures: null }, refuses(FAILURES)],
    ['a repeating schedule', { maxFailures: 0 }, holds(200, { maxFailures: 0 })],
    ['a repeating schedule', { ifMissed: 'later' }, refuses(MISSED)],
    ['a repeating schedule', { ifMissed: null }, refuses(MISSED)],
    ['a repeating schedule', { ifMissed: 'run' }, holds(200, { ifMissed: 'run' })],

    ['resume', { graceMin: 10081 }, refuses(GRACE)],
    ['resume', { graceMin: null }, holds(202, { graceMin: 360 })],
    ['resume', { graceMin: 5 }, holds(202, { graceMin: 5 })],
    ['resume', { ifMissed: 'later' }, refuses(MISSED)],
    ['resume', { ifMissed: null }, holds(202, { ifMissed: 'skip' })],
    ['resume', { scheduledFor: '2020-01-01T00:00:00Z' }, refuses(PAST)],
    ['resume', { scheduledFor: null }, refuses(NOT_TEXT)],
    ['resume', { scheduledFor: undefined, after: { kind: 'ticket', id: 'x' }, afterPolicy: 'hold' }, refuses(POLICY)],
  ];
  for (const [door, fields, want] of rows) {
    const got = await DOORS[door](fields);
    const at = `${door} ${JSON.stringify(fields)}: ${JSON.stringify(got.body).slice(0, 300)}`;
    assert.equal(got.status, want.status, at);
    if (want.error) assert.deepEqual(got.body, { error: want.error }, at);
    else for (const [k, v] of Object.entries(want.held)) assert.equal(got.held[k], v, `${at}: ${k}`);
  }
});
