// test/run-steps.test.mjs — the rules every reader of a run's steps shares: which rows are executions, a step's status,
// which history lines of a session are shown, and how a clock time is written. The rows below use the inputs the run
// page, the Runs list, the chat widgets, a run's card and the CLI hand in today.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ledgerRows, statusOf, sessionNeverHosted, sessionHistoryShown, clockAt, TERMINAL_RUN, TERMINAL_ROW } from '../src/shared/run-steps.mjs';
import { runProgress } from '../src/shared/run-progress.mjs';
import { runLine } from '../src/shared/run-line.mjs';
import { runModel } from '../src/shared/run-model.mjs';
import { runCardOf, workingAgentsOf } from '../src/shared/run-card.mjs';
import { executionCount } from '../src/cli/render.mjs';
import { outsideRows } from '../ui/public/run-sessions-view.mjs';
import { checkRows } from './helpers/rows.mjs';

const row = (nodeId, status, over = {}) => ({ executionId: `x:${nodeId}:1`, nodeId, status, ...over });

test('ledgerRows: the execution rows in arrival order, without the preflight and done bookends', () => {
  const plan = row('n_plan', 'done');
  const build = row('n_impl', 'start');
  const loose = { executionId: 'x:gone:1', status: 'done' };   // no nodeId: still an execution
  const steps = [
    { key: 'preflight', phase: 'preflight', cycle: 0, status: 'done' },   // a framework row: no executionId
    row('preflight', 'done'), plan, null, undefined, loose, build, row('done', 'done'),
  ];
  const got = ledgerRows({ steps });
  assert.deepEqual(got, [plan, loose, build]);
  assert.equal(got[0], plan, 'the rows themselves, not copies');
  const only = [plan];
  assert.notEqual(ledgerRows({ steps: only }), only, 'a list of its own, so a caller may reverse it');
  for (const st of [null, undefined, {}, { steps: null }, { steps: 'x' }, { steps: { 0: plan } }]) {
    assert.deepEqual(ledgerRows(st), [], JSON.stringify(st));
  }
});

const STEPPER = { version: 2, graph: { wires: [], nodes: ['n_plan', 'n_impl'].map((id) => (
  { id, kind: 'agent', key: id.slice(2), label: id === 'n_plan' ? 'Plan' : 'Build', x: 0, y: 0, ports: { inputs: [], outputs: [] } })) } };
const RUNNING = { status: 'running', stepper: STEPPER, endReached: false };

test('a reader that goes by step drops a row that names none itself; the CLI still counts it', () => {
  const active = [{ nodeId: 'n_impl', executionId: 'x:n_impl:1' }];
  const run = { ...RUNNING, active, steps: [row('n_plan', 'done')] };
  const loose = { ...run, steps: [...run.steps, { executionId: 'x:n_impl:1', status: 'done' }] };   // it cannot say which step is over
  assert.deepEqual(runProgress(loose), runProgress(run), 'the bar');
  assert.deepEqual(runLine({ run: loose }), runLine({ run }), 'the line');
  assert.equal(executionCount(loose), 2);
  assert.equal(executionCount({ ...loose, steps: [{ key: 'preflight', status: 'done' }, row('preflight', 'done'), ...loose.steps] }), 2, 'bookends are not counted');
  assert.equal(executionCount({ ...loose, stepper: { version: 1 } }), null, 'no count for an old run');
});

test('the bar: an active entry whose own row has ended is no longer in flight', () => {
  const run = { ...RUNNING, steps: [row('n_plan', 'done')] };
  const late = { ...run, active: [{ nodeId: 'n_plan', executionId: 'x:n_plan:1' }] };
  assert.deepEqual(runProgress(late), runProgress({ ...run, active: [] }));
  const again = { ...run, active: [{ nodeId: 'n_plan', executionId: 'x:n_plan:2' }] };
  assert.notDeepEqual(runProgress(again), runProgress({ ...run, active: [] }), 'a new execution of the step is in flight');
});

test('the Sessions tab lists the executions outside a session, and no other row', () => {
  const steps = [null, { nodeId: 'n_plan', key: 'n_plan', status: 'done' }, row('done', 'done'), row('n_impl', 'done', { ordinal: 1 })];
  assert.deepEqual(outsideRows({ stepper: STEPPER, steps }, null).map((r) => [r.nodeId, r.executionId]), [['n_impl', 'x:n_impl:1']]);
  assert.deepEqual(outsideRows({ stepper: STEPPER, steps: 'x' }, null), []);
});

test('statusOf: each rule, in its order', async () => {
  const node = { id: 'n' };
  const at = (rows, ctx = {}) => statusOf(node, rows, { active: new Set(), runStatus: 'running', resolved: false, ...ctx });
  const r = (...statuses) => statuses.map((status, i) => ({ executionId: `x:n:${i + 1}`, nodeId: 'n', status }));
  const inFlight = { active: new Set(['n']) };
  const eq = (name, got, want) => ({ name, run: () => assert.equal(got(), want) });
  await checkRows([
    eq('in flight before its first row', () => at([], inFlight), 'active'),
    eq('in flight again after an error', () => at(r('error', 'start'), inFlight), 'active'),
    eq('another step in flight says nothing about this one', () => at([], { active: new Set(['m']) }), 'pending'),
    eq('never fired, run going', () => at([]), 'pending'),
    eq('never fired, no rows list', () => at(undefined), 'pending'),
    eq('never fired, run done', () => at([], { runStatus: 'done', resolved: true }), 'skipped'),
    eq('never fired, run stopped', () => at([], { runStatus: 'stopped', resolved: true }), 'pending'),
    eq('never fired, run failed', () => at([], { runStatus: 'error', resolved: true }), 'pending'),
    eq('paused last', () => at(r('done', 'paused')), 'paused'),
    eq('stopped last, over an older error', () => at(r('error', 'stopped')), 'stopped'),
    eq('failed last', () => at(r('done', 'error')), 'error'),
    eq('an older error stays, over a later done', () => at(r('error', 'done')), 'error'),
    eq('an older pause does not stay', () => at(r('paused', 'done')), 'done'),
    eq('done', () => at(r('done')), 'done'),
    eq('started and not in flight, run going', () => at(r('start')), 'active'),
    eq('started and not in flight, nothing runs any more', () => at(r('start'), { resolved: true }), 'stopped'),
  ]);
});

test('the statuses that end a run and a row', () => {
  assert.deepEqual([...TERMINAL_RUN].sort(), ['done', 'error', 'paused', 'stopped']);
  assert.deepEqual([...TERMINAL_ROW].sort(), ['done', 'error', 'paused', 'stopped']);
});

test('sessionHistoryShown: a session that never had a host hides what a restore wrote and the reason its card gives', async () => {
  const separate = { mode: 'separate', modeReason: 'the flag is off', hostSessionId: null, turns: 0 };
  const hosted = { mode: 'subagents', modeReason: 'ok', hostSessionId: 'H', turns: 3 };
  const left = { ...separate, hostSessionId: 'H', turns: 2 };   // had a host, then went on as separate sessions
  const h = (kind, reason = null) => ({ kind, reason });
  const shown = (name, s, entry, want) => ({ name, run: () => assert.equal(sessionHistoryShown(s, entry), want) });
  await checkRows([
    shown('the degrade its head already explains', separate, h('degrade', 'the flag is off'), false),
    shown('a degrade for another reason', separate, h('degrade', 'the engine changed'), true),
    shown('no reason on either side: null and undefined are the same', { ...separate, modeReason: undefined }, h('degrade'), false),
    shown('a resume with no host', separate, h('resume', 'pause'), false),
    shown('a restart with no host', separate, h('restart', 'engine-switch'), false),
    shown('a pause with no host', separate, h('pause', 'pause'), true),
    shown('a session whose host is known, before its first turn', { ...separate, hostSessionId: 'H' }, h('resume', 'pause'), true),
    shown('the same session, its own degrade', { ...separate, hostSessionId: 'H' }, h('degrade', 'the flag is off'), false),
    shown('turns were taken: a resume', left, h('resume', 'pause'), true),
    shown('turns were taken: the degrade is news', left, h('degrade', 'the flag is off'), true),
    shown('turns were taken, the id of the host was lost: a resume', { ...left, hostSessionId: null }, h('resume', 'pause'), true),
    shown('turns unknown', { ...separate, turns: undefined }, h('restart'), false),
    shown('a session in a host that has not started: a resume', { ...hosted, hostSessionId: null, turns: 0 }, h('resume', 'crash'), true),
    shown('a session in a host that has not started: a degrade', { ...hosted, hostSessionId: null, turns: 0 }, h('degrade', 'ok'), true),
    shown('a hosted session: resume', hosted, h('resume', 'crash'), true),
    shown('a hosted session: restart', hosted, h('restart'), true),
    shown('a hosted session: degrade', hosted, h('degrade', 'ok'), true),
  ]);
  assert.deepEqual([separate, { ...separate, hostSessionId: undefined }, { ...separate, turns: undefined }, left, { ...left, hostSessionId: null }, hosted,
    { ...hosted, hostSessionId: null, turns: 0 }, { ...separate, hostSessionId: 'H' }].map(sessionNeverHosted), [true, true, true, false, false, false, false, false]);
});

test('clockAt: the time today, the weekday before it on another day, the date further off, in the zone asked for', () => {
  const now = Date.parse('2026-10-19T10:00:00Z');   // a Monday
  const at = (iso, opts) => clockAt(Date.parse(iso), { now, timeZone: 'UTC', ...opts });
  assert.equal(at('2026-10-19T21:00:00Z'), '21:00');
  assert.equal(at('2026-10-20T03:00:00Z'), 'Tue 03:00');
  assert.equal(at('2026-10-19T00:05:00Z'), '00:05', 'midnight reads 00, not 24');
  assert.equal(at('2026-10-19T21:00:00Z', { timeZone: 'Asia/Tokyo' }), 'Tue 06:00', 'the day is the zone\'s own');
  assert.equal(at('2026-10-26T10:00:00Z'), 'Oct 26 10:00', 'a week later: a bare Monday would read as this one');
  // One moment in the two zones furthest apart: the weekday is the zone's own, whatever zone this machine is in.
  assert.equal(at('2026-10-22T10:30:00Z', { timeZone: 'Pacific/Kiritimati' }), 'Fri 00:30');
  assert.equal(at('2026-10-22T10:30:00Z', { timeZone: 'Etc/GMT+12' }), 'Wed 22:30');
  assert.equal(clockAt(NaN, { now }), '');
  assert.equal(clockAt(undefined), '');
  assert.match(clockAt(Date.now()), /^\d\d:\d\d$/, 'now is today, in the caller\'s own zone');
});

test('the waiting line parses its ISO time; a start time that is none is left out', () => {
  const opts = { now: Date.parse('2026-10-19T10:00:00Z'), timeZone: 'UTC' };
  const line = (runAt) => runModel({ ticket: { status: 'scheduled', runAt } }, opts).line;
  assert.equal(line('2026-10-20T03:00:00Z'), 'Waiting · starts Tue 03:00');
  assert.equal(line('soon'), 'Waiting');
  assert.equal(line(Date.parse('2026-10-20T03:00:00Z')), 'Waiting', 'epoch ms is not what a ticket holds');
});

test('a paused run\'s card names no weekday when it is not told the time', () => {
  const resets = new Date(2026, 11, 8, 14, 30);
  const run = { status: 'paused', pauseReason: 'usage_limit', limitResetAt: resets.toISOString(), autoResume: true, steps: [], active: [], stepper: null };
  const text = (now) => {
    const model = runModel(run);
    const card = runCardOf({ run, model, line: runLine({ run, model }), ...(now === undefined ? {} : { now }) });
    return card.wait && card.wait.text;
  };
  assert.equal(text(undefined), 'It resets at 14:30');
  assert.match(String(text(new Date(2026, 11, 5, 12, 0).getTime())), /^It resets at Tue 14:30$/);
  assert.deepEqual(workingAgentsOf({ run }), [], 'a paused run has nobody at work');
});
