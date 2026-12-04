// test/run-sequence-verbs.test.mjs — plan 04 C8 (README S17), 04-3a: the one message and the three verbs, in the core
// and without the server. A stop is found, not caught, and told once (keyed on the member and its ticket, never on the
// notices, which are purged); Retry, Skip and Cancel the rest on the page's four plans, with a fake `resume` and a fake
// `tell`.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';
import { getDb } from '../src/core/db.mjs';
import { projectKey } from '../src/core/store.mjs';
import { getTicket, markTicketFired, runDueTickets } from '../src/core/scheduler.mjs';
import {
  createRunSequence, newSequenceId, readRunSequence, noteMemberPipeline, sequenceFilesDir, onSequenceEvent,
  stoppedSequences, noteSequenceStates, retryMember, skipMember, cancelRest, sweepCanceledSequenceFiles, SEQUENCE_REFUSALS,
} from '../src/core/run-sequences.mjs';
import {
  sequenceStopHead, sequenceStopLine, sequenceStopAlso, SEQUENCE_VERB_DONE,
} from '../src/shared/run-sequence-words.mjs';

useTempHome(after, 'worca-run-sequence-verbs-');

beforeEach(() => {
  getDb().exec('DELETE FROM run_sequence_members; DELETE FROM run_sequences; DELETE FROM scheduled_runs; DELETE FROM notifications;');
});

const T0 = Date.parse('2026-12-03T10:00:00Z');
const MIN = 60_000;
const DIR = '/tmp/worca-seq-verbs-proj';
const KEY = projectKey(DIR);
// The page's four plans (spec/shaper-rebuild.txt:105-112), as positions.
const FOUR = [
  { title: 'Roles and permissions', dependsOn: [] },
  { title: 'Invites', dependsOn: [1] },
  { title: 'Billing data', dependsOn: [1] },
  { title: 'Billing page', dependsOn: [3] },
];
const req = (title, k) => ({ projectDir: DIR, title, workflowId: 'wf_default', prompt: `Build ${title}`,
  internal: { startedBy: 'ana', extrasPaths: [`/staged/${k}/team-accounts.md`] } });
function make(list = FOUR, over = {}) {
  return createRunSequence({
    id: newSequenceId(), title: 'Team accounts', projectKey: KEY, projectDir: DIR, sourceBranch: 'main', pr: { open: 'draft', mode: 'one' },
    members: list.map((m, i) => ({ title: m.title, request: req(m.title, i + 1), dependsOn: m.dependsOn })), actor: 'ana', now: T0, ...over,
  });
}
let pidN = 0;
const nextPid = () => `a${(++pidN).toString(16).padStart(7, '0')}`;
/** Member `position`'s ticket fired and became a run with `status`. */
function ran(made, position, status) {
  const pid = nextPid();
  seedPipelineRow({ id: pid, projectKey: KEY, title: `run ${position}`, status, startedAt: new Date(T0).toISOString() });
  const ticketId = made.members[position - 1].ticketId;
  markTicketFired(ticketId, { pipelineId: pid, now: T0 });
  noteMemberPipeline(ticketId, pid);
  return pid;
}
const memberRow = (id, position) => getDb().prepare('SELECT * FROM run_sequence_members WHERE sequence_id = ? AND position = ?').get(id, position);
const seqRow = (id) => getDb().prepare('SELECT * FROM run_sequences WHERE id = ?').get(id);
const ticketOf = (id, position) => getTicket(memberRow(id, position).ticket_id, { withRequest: true });
function listen() {
  const events = [];
  const off = onSequenceEvent((e) => events.push(e));
  return { events, off };
}
const noResume = async () => { throw new Error('resume must not be called'); };

test('the copy of C8', () => {
  assert.equal(sequenceStopHead({ title: 'Invites', reason: 'failed' }), '“Invites” failed');
  assert.equal(sequenceStopHead({ title: 'Invites', reason: 'stopped' }), '“Invites” was stopped');
  assert.equal(sequenceStopHead({ title: 'Invites', reason: 'not-started' }), '“Invites” could not start');
  assert.equal(sequenceStopLine(2), '2 runs after it are waiting.');
  assert.equal(sequenceStopLine(1), '1 run after it is waiting.');
  assert.equal(sequenceStopLine(0), 'It was the last run.');
  assert.equal(sequenceStopAlso(['Billing page', 'Exports']), 'Skip also leaves out: Billing page, Exports.');
  assert.equal(sequenceStopAlso([]), '');
  assert.deepEqual(SEQUENCE_VERB_DONE, { retry: 'Retried', skip: 'Skipped', cancel: 'Canceled the rest', none: 'No longer stopped' });
  assert.ok(Object.isFrozen(SEQUENCE_VERB_DONE));
});

test('noteSequenceStates tells a stop once: a second call, and a call after the notices were purged, tell nothing', async () => {
  const made = make();
  const run1 = ran(made, 1, 'done');
  const run2 = ran(made, 2, 'error');
  assert.deepEqual(stoppedSequences({ now: T0 }), [{ id: made.id, position: 2, reason: 'failed' }]);
  const told = [];
  const tell = async (view, stop) => { told.push({ view, stop }); return 'card_0000a001'; };
  assert.deepEqual(await noteSequenceStates({ now: T0, tell }), { stopped: 1, ended: 0 });
  assert.equal(told.length, 1);
  assert.equal(told[0].view.id, made.id);
  assert.equal(told[0].view.title, 'Team accounts');
  assert.deepEqual(told[0].stop, { position: 2, title: 'Invites', reason: 'failed', ticketId: made.members[1].ticketId, run: run2,
    projectDir: DIR, waiting: 2, alsoSkips: [] });
  assert.equal(seqRow(made.id).stop_key, `2:${made.members[1].ticketId}`, 'keyed on the member and its ticket');
  assert.deepEqual(await noteSequenceStates({ now: T0, tell }), { stopped: 0, ended: 0 });
  // The notices are purged after 90 days; the key is the sequence's own.
  getDb().exec('DELETE FROM notifications');
  assert.deepEqual(await noteSequenceStates({ now: T0, tell }), { stopped: 0, ended: 0 });
  assert.equal(told.length, 1);
  assert.ok(run1);
});

test('the stopped event carries the card id tell returned, or null with no chat', async () => {
  const withChat = make(FOUR.slice(0, 2), { askThreadId: 'ask_0000c001' });
  ran(withChat, 1, 'stopped');
  const noChat = make(FOUR.slice(0, 2));
  ran(noChat, 1, 'error');
  const { events, off } = listen();
  try {
    const tell = async (view) => (view.askThreadId ? 'card_0000c001' : null);
    assert.deepEqual(await noteSequenceStates({ now: T0, tell }), { stopped: 2, ended: 0 });
    const byId = Object.fromEntries(events.map((e) => [e.id, e]));
    assert.deepEqual(byId[withChat.id], { type: 'stopped', id: withChat.id, position: 1, reason: 'stopped', threadId: 'ask_0000c001', cardId: 'card_0000c001' });
    assert.deepEqual(byId[noChat.id], { type: 'stopped', id: noChat.id, position: 1, reason: 'failed', threadId: null, cardId: null });
    // No tell at all: the stop is still told once, with no card.
    const bare = make(FOUR.slice(0, 2));
    ran(bare, 1, 'error');
    await noteSequenceStates({ now: T0 });
    assert.equal(events.at(-1).cardId, null);
    // A tell that throws keeps the key (told once, D6) and still emits the event.
    const throws = make(FOUR.slice(0, 2));
    ran(throws, 1, 'error');
    assert.deepEqual(await noteSequenceStates({ now: T0, tell: async () => { throw new Error('boom'); } }), { stopped: 1, ended: 0 });
    assert.equal(events.at(-1).id, throws.id);
    assert.equal(events.at(-1).cardId, null);
  } finally { off(); }
});

test('the end is told once and removes the staged files', async () => {
  const made = make(FOUR.slice(0, 2), { askThreadId: 'ask_0000e001' });
  await mkdir(sequenceFilesDir(made.id, 1), { recursive: true });
  await writeFile(join(sequenceFilesDir(made.id, 1), 'team-accounts.md'), '# x\n');
  ran(made, 1, 'done');
  ran(made, 2, 'done');
  const { events, off } = listen();
  try {
    assert.deepEqual(await noteSequenceStates({ now: T0 + MIN }), { stopped: 0, ended: 1 });
    assert.equal(seqRow(made.id).ended_at, new Date(T0 + MIN).toISOString());
    assert.equal(existsSync(sequenceFilesDir(made.id)), false);
    assert.deepEqual(events, [{ type: 'ended', id: made.id, threadId: 'ask_0000e001' }]);
    assert.deepEqual(await noteSequenceStates({ now: T0 + 2 * MIN }), { stopped: 0, ended: 0 });
    assert.equal(events.length, 1);
    // A done member still committing its work keeps the sequence open.
    const busy = make(FOUR.slice(0, 2));
    ran(busy, 1, 'done');
    const last = ran(busy, 2, 'done');
    assert.deepEqual(await noteSequenceStates({ now: T0, isLive: (id) => id === last }), { stopped: 0, ended: 0 });
    assert.equal(seqRow(busy.id).ended_at, null);
  } finally { off(); }
});

test('two reads that overlap end a sequence once: the read held in a tell meets an end the other read already wrote', async () => {
  const stopped = make(FOUR.slice(0, 2));
  ran(stopped, 1, 'error');
  const finished = make(FOUR.slice(0, 2), { now: T0 + MIN });   // read after `stopped` (created_at order)
  ran(finished, 1, 'done');
  ran(finished, 2, 'done');
  const { events, off } = listen();
  try {
    let release;
    const held = new Promise((r) => { release = r; });
    const first = noteSequenceStates({ now: T0 + MIN, tell: async () => { await held; return null; } });
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(await noteSequenceStates({ now: T0 + MIN }), { stopped: 0, ended: 1 });
    release();
    assert.deepEqual(await first, { stopped: 1, ended: 0 });
    assert.equal(events.filter((e) => e.type === 'ended').length, 1);
  } finally { off(); }
});

test('Retry on a failed member: a new ticket after the run before, the old run in attempts, the next member re-pointed, the same staged paths', async () => {
  const made = make();
  const run1 = ran(made, 1, 'done');
  const run2 = ran(made, 2, 'error');
  const before = memberRow(made.id, 2);
  const r = await retryMember(made.id, { actor: 'bo', now: T0 + MIN, resume: noResume });
  assert.equal(r.ok, true, r.error);
  const row = memberRow(made.id, 2);
  assert.notEqual(row.ticket_id, before.ticket_id);
  assert.equal(row.pipeline_id, null);
  assert.deepEqual(JSON.parse(row.attempts), [run2]);
  const t = ticketOf(made.id, 2);
  assert.equal(t.status, 'scheduled');
  assert.deepEqual(t.after, { kind: 'pipeline', id: run1, policy: 'hold' });
  assert.equal(t.sourceFromPrevious, true);
  assert.equal(t.request.sourceBranch, undefined);
  assert.deepEqual(t.request, JSON.parse(before.request), 'the member\'s stored request, its staged paths included');
  assert.deepEqual(t.request.internal.extrasPaths, ['/staged/2/team-accounts.md']);
  assert.deepEqual(ticketOf(made.id, 3).after, { kind: 'ticket', id: row.ticket_id, policy: 'hold' }, 'the next member waits for the new one');
  assert.equal(getTicket(before.ticket_id).status, 'fired', 'the failed run\'s ticket stays as it was');
  assert.equal(r.view.stop, null);
  assert.equal(r.view.members[1].state, 'waiting');
  assert.equal(r.view.members[1].attempts, 1);
});

test('Retry on a failed member 1: a new ticket due now with the source branch', async () => {
  const made = make();
  const run1 = ran(made, 1, 'error');
  const r = await retryMember(made.id, { now: T0 + MIN, resume: noResume });
  assert.equal(r.ok, true, r.error);
  const t = ticketOf(made.id, 1);
  assert.equal(t.after, null);
  assert.equal(t.runAt, new Date(T0 + MIN).toISOString());
  assert.equal(t.request.sourceBranch, 'main');
  assert.deepEqual(JSON.parse(memberRow(made.id, 1).attempts), [run1]);
  assert.deepEqual(ticketOf(made.id, 2).after, { kind: 'ticket', id: t.id, policy: 'hold' });
});

test('Retry on a member the person stopped: the same as a failure', async () => {
  const made = make();
  const run1 = ran(made, 1, 'done');
  const run2 = ran(made, 2, 'stopped');
  assert.equal(readRunSequence(made.id).stop.reason, 'stopped');
  const r = await retryMember(made.id, { now: T0 + MIN, resume: noResume });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(ticketOf(made.id, 2).after, { kind: 'pipeline', id: run1, policy: 'hold' });
  assert.deepEqual(JSON.parse(memberRow(made.id, 2).attempts), [run2]);
  // A member that never started: its still-open ticket is canceled, and no attempt is added.
  const never = make(FOUR.slice(0, 2));
  getDb().prepare("UPDATE scheduled_runs SET status = 'failed' WHERE id = ?").run(never.members[0].ticketId);
  assert.equal(readRunSequence(never.id).stop.reason, 'not-started');
  const n = await retryMember(never.id, { now: T0 + MIN, resume: noResume });
  assert.equal(n.ok, true, n.error);
  assert.deepEqual(JSON.parse(memberRow(never.id, 1).attempts), []);
  assert.equal(ticketOf(never.id, 1).status, 'scheduled');
});

test('Skip on Billing data skips Billing page; the sequence is done when nothing is left', async () => {
  const made = make();
  ran(made, 1, 'done');
  ran(made, 2, 'done');
  ran(made, 3, 'error');
  const stop = readRunSequence(made.id).stop;
  assert.deepEqual(stop.alsoSkips, ['Billing page'], 'the message names them first');
  const ticket4 = memberRow(made.id, 4).ticket_id;
  const r = skipMember(made.id, { actor: 'bo', now: T0 + MIN });
  assert.equal(r.ok, true, r.error);
  assert.ok(memberRow(made.id, 3).skipped_at);
  assert.ok(memberRow(made.id, 4).skipped_at);
  assert.equal(getTicket(ticket4).status, 'canceled');
  assert.deepEqual(r.view.members.map((m) => m.state), ['done', 'done', 'skipped', 'skipped']);
  assert.equal(r.view.state, 'done');
  assert.deepEqual(await noteSequenceStates({ now: T0 + MIN }), { stopped: 0, ended: 1 });
});

test('Skip on Invites: Billing data\'s ticket now waits after Roles\' run', () => {
  const made = make();
  const run1 = ran(made, 1, 'done');
  ran(made, 2, 'error');
  const ticket4 = ticketOf(made.id, 4);
  const r = skipMember(made.id, { now: T0 + MIN });
  assert.equal(r.ok, true, r.error);
  assert.ok(memberRow(made.id, 2).skipped_at);
  assert.equal(memberRow(made.id, 3).skipped_at, null, 'Billing data builds on Roles, not on Invites');
  assert.deepEqual(ticketOf(made.id, 3).after, { kind: 'pipeline', id: run1, policy: 'hold' });
  assert.equal(ticketOf(made.id, 3).sourceFromPrevious, true);
  assert.deepEqual(ticketOf(made.id, 4).after, ticket4.after, 'Billing page still waits for Billing data');
  assert.equal(r.view.state, 'waiting');
  assert.equal(r.view.stop, null);
});

test('Skip on member 1 with nothing finished: member 2 gets a new ticket due now from the source branch', () => {
  const made = make([{ title: 'Roles', dependsOn: [] }, { title: 'Invites', dependsOn: [] }, { title: 'Exports', dependsOn: [] }]);
  ran(made, 1, 'error');
  const old2 = memberRow(made.id, 2).ticket_id;
  const r = skipMember(made.id, { now: T0 + MIN });
  assert.equal(r.ok, true, r.error);
  const t = ticketOf(made.id, 2);
  assert.notEqual(t.id, old2);
  assert.equal(getTicket(old2).status, 'canceled');
  assert.equal(t.after, null);
  assert.equal(t.runAt, new Date(T0 + MIN).toISOString());
  assert.equal(t.request.sourceBranch, 'main');
  assert.deepEqual(ticketOf(made.id, 3).after, { kind: 'ticket', id: t.id, policy: 'hold' }, 'the member after it is re-pointed');
  // Skip 1 of a line where a later member builds on a skipped one: the member after the skipped one waits for the
  // nearest one left before it.
  const five = make([{ title: 'A', dependsOn: [] }, { title: 'B', dependsOn: [] }, { title: 'C', dependsOn: [2] }, { title: 'D', dependsOn: [] }]);
  const a = ran(five, 1, 'done');
  ran(five, 2, 'error');
  const s = skipMember(five.id, { now: T0 + MIN });
  assert.equal(s.ok, true, s.error);
  assert.deepEqual(s.view.members.map((m) => m.state), ['done', 'skipped', 'skipped', 'waiting']);
  assert.deepEqual(ticketOf(five.id, 4).after, { kind: 'pipeline', id: a, policy: 'hold' });
});

test('Cancel the rest: every waiting ticket canceled, canceled_at set, a working member untouched, the canceled members\' folders removed', async () => {
  const made = make();
  for (const k of [1, 2, 3, 4]) await mkdir(sequenceFilesDir(made.id, k), { recursive: true });
  ran(made, 1, 'done');
  ran(made, 2, 'running');
  const [t3, t4] = [memberRow(made.id, 3).ticket_id, memberRow(made.id, 4).ticket_id];
  const r = cancelRest(made.id, { actor: 'bo', now: T0 + MIN });
  assert.equal(r.ok, true, r.error);
  assert.equal(getTicket(t3).status, 'canceled');
  assert.equal(getTicket(t4).status, 'canceled');
  assert.equal(seqRow(made.id).canceled_at, new Date(T0 + MIN).toISOString());
  assert.equal(getTicket(made.members[1].ticketId).status, 'fired');
  assert.deepEqual(r.view.members.map((m) => m.state), ['done', 'working', 'canceled', 'canceled']);
  assert.equal(r.view.state, 'canceled');
  assert.ok(existsSync(sequenceFilesDir(made.id, 1)));
  assert.ok(existsSync(sequenceFilesDir(made.id, 2)));
  assert.equal(existsSync(sequenceFilesDir(made.id, 3)), false);
  assert.equal(existsSync(sequenceFilesDir(made.id, 4)), false);
  assert.deepEqual(cancelRest(made.id, { now: T0 + MIN }), { ok: false, error: 'This run sequence was canceled.' });
});

test('Cancel the rest while member 2\'s ticket is firing: member 2 starts with its plan and its files, and its folder goes once its run is known', async () => {
  const made = make();
  ran(made, 1, 'done');
  const staged = join(sequenceFilesDir(made.id, 2), 'team-accounts.fig');
  await mkdir(sequenceFilesDir(made.id, 2), { recursive: true });
  await writeFile(staged, 'fig');
  await mkdir(sequenceFilesDir(made.id, 3), { recursive: true });
  const t2 = made.members[1].ticketId;
  getDb().prepare("UPDATE scheduled_runs SET status = 'firing' WHERE id = ?").run(t2);
  const r = cancelRest(made.id, { now: T0 + MIN });
  assert.equal(r.ok, true, r.error);
  assert.equal(getTicket(t2).status, 'firing', 'a starting member is left alone');
  assert.ok(existsSync(staged), 'its run still copies its files');
  assert.equal(existsSync(sequenceFilesDir(made.id, 3)), false);
  // The boot sweep keeps a canceled sequence's folder while a member is starting…
  sweepCanceledSequenceFiles();
  assert.ok(existsSync(staged));
  // …and the folder goes once its run is known (its run has its own copy).
  const pid = nextPid();
  seedPipelineRow({ id: pid, projectKey: KEY, title: 'Invites', status: 'running', startedAt: new Date(T0).toISOString() });
  markTicketFired(t2, { pipelineId: pid, now: T0 + MIN });
  noteMemberPipeline(t2, pid);
  assert.equal(existsSync(sequenceFilesDir(made.id, 2)), false);
  await mkdir(sequenceFilesDir(made.id, 1), { recursive: true });
  sweepCanceledSequenceFiles();
  assert.equal(existsSync(sequenceFilesDir(made.id)), false, 'the sweep removes a canceled sequence with no starting member');
});

test('Retry and Skip on a sequence that is not stopped answer This run sequence is not stopped.', async () => {
  const made = make();
  ran(made, 1, 'running');
  const notStopped = { ok: false, error: 'This run sequence is not stopped.' };
  assert.deepEqual(await retryMember(made.id, { resume: noResume }), notStopped);
  assert.deepEqual(skipMember(made.id), notStopped);
  assert.deepEqual(await retryMember('seq_000000000000', { resume: noResume }), { ok: false, error: 'No run sequence seq_000000000000.' });
  assert.deepEqual(skipMember('nope'), { ok: false, error: 'No run sequence nope.' });
  assert.deepEqual(cancelRest('seq_000000000000'), { ok: false, error: 'No run sequence seq_000000000000.' });
  const done = make(FOUR.slice(0, 2));
  ran(done, 1, 'done');
  ran(done, 2, 'done');
  const isDone = { ok: false, error: 'This run sequence is done.' };
  assert.deepEqual(await retryMember(done.id, { resume: noResume }), isDone);
  assert.deepEqual(skipMember(done.id), isDone);
  assert.deepEqual(cancelRest(done.id), isDone);
  cancelRest(made.id);
  assert.deepEqual(skipMember(made.id), { ok: false, error: 'This run sequence was canceled.' });
});

test('a paused member holds the line without a stop, and once it is done the next ticket fires', async () => {
  const made = make(FOUR.slice(0, 2));
  const run1 = ran(made, 1, 'paused');
  assert.equal(readRunSequence(made.id).state, 'needs-you');
  assert.deepEqual(stoppedSequences(), []);
  assert.deepEqual(await noteSequenceStates({ now: T0, tell: async () => { throw new Error('no stop to tell'); } }), { stopped: 0, ended: 0 });
  const fired = [];
  const start = async (t) => { fired.push(t.id); return { ok: true }; };
  await runDueTickets({ now: T0 + MIN, start });
  assert.deepEqual(fired, [], 'the next member waits');
  // Retry through the API resumes the paused member: the same run goes on.
  const resumed = [];
  const r = await retryMember(made.id, { resume: async (pid) => { resumed.push(pid); return { ok: true }; } });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(resumed, [run1]);
  assert.equal(memberRow(made.id, 1).ticket_id, made.members[0].ticketId, 'no new ticket');
  getDb().prepare("UPDATE pipelines SET status = 'done' WHERE id = ?").run(run1);
  await runDueTickets({ now: T0 + 2 * MIN, start });
  assert.deepEqual(fired, [made.members[1].ticketId]);
});

test('M5: a member whose ticket fired but never got a run is working for three minutes, then stops not-started, and Retry re-tickets it', async () => {
  const made = make(FOUR.slice(0, 2));
  const t1 = made.members[0].ticketId;
  markTicketFired(t1, { now: T0 });   // the harness threw before createPipeline: no pipeline id, no row
  const told = [];
  const tell = async (view, stop) => { told.push(stop); return null; };
  assert.equal(readRunSequence(made.id, { now: T0 + 2 * MIN }).state, 'working');
  assert.deepEqual(await noteSequenceStates({ now: T0 + 2 * MIN, tell }), { stopped: 0, ended: 0 });
  assert.equal(readRunSequence(made.id, { now: T0 + 2 * MIN, isLive: (id) => id === t1 }).state, 'working');
  // Still live in this process: still working, whatever the clock says.
  assert.deepEqual(await noteSequenceStates({ now: T0 + 10 * MIN, isLive: (id) => id === t1, tell }), { stopped: 0, ended: 0 });
  // Retry and Skip read the same clock and the same live probe: not stopped yet.
  assert.deepEqual(await retryMember(made.id, { now: T0 + 2 * MIN, resume: noResume }), { ok: false, error: SEQUENCE_REFUSALS.notStopped });
  assert.deepEqual(skipMember(made.id, { now: T0 + 10 * MIN, isLive: (id) => id === t1 }), { ok: false, error: SEQUENCE_REFUSALS.notStopped });
  assert.deepEqual(await noteSequenceStates({ now: T0 + 10 * MIN, tell }), { stopped: 1, ended: 0 });
  assert.equal(told[0].position, 1);
  assert.equal(told[0].reason, 'not-started');
  const r = await retryMember(made.id, { now: T0 + 10 * MIN, resume: noResume });
  assert.equal(r.ok, true, r.error);
  const t = ticketOf(made.id, 1);
  assert.notEqual(t.id, t1, 'a new ticket');
  assert.equal(t.status, 'scheduled');
  assert.equal(t.request.sourceBranch, 'main');
  assert.deepEqual(ticketOf(made.id, 2).after, { kind: 'ticket', id: t.id, policy: 'hold' });
});

test('an archived run before a waiting member stops the line at that member with could not start', async () => {
  const made = make(FOUR.slice(0, 2));
  const run1 = ran(made, 1, 'done');
  getDb().prepare('UPDATE pipelines SET archived_at = ? WHERE id = ?').run(new Date(T0).toISOString(), run1);
  const told = [];
  await noteSequenceStates({ now: T0, tell: async (view, stop) => { told.push(stop); return null; } });
  assert.equal(told.length, 1);
  assert.equal(told[0].position, 2);
  assert.equal(told[0].reason, 'not-started');
  assert.equal(told[0].run, null);
  assert.equal(sequenceStopHead({ title: told[0].title, reason: told[0].reason }), '“Invites” could not start');
});

test('M7: with the run before the stop archived, Retry and Skip refuse and say what to do; the stop is told once', async () => {
  const made = make();
  const run1 = ran(made, 1, 'done');
  getDb().prepare('UPDATE pipelines SET archived_at = ? WHERE id = ?').run(new Date(T0).toISOString(), run1);
  const told = [];
  const tell = async (view, stop) => { told.push(stop); return null; };
  await noteSequenceStates({ now: T0, tell });
  assert.equal(told.length, 1);
  const ticket2 = memberRow(made.id, 2).ticket_id;
  for (let press = 0; press < 2; press++) {
    const r = await retryMember(made.id, { now: T0 + MIN, resume: noResume });
    assert.deepEqual(r, { ok: false, error: SEQUENCE_REFUSALS.archivedBefore(1) });
    assert.equal(r.error, 'Run 1 was archived, and its branch with it. Retry and Skip build on that branch, so cancel the rest instead.');
    await noteSequenceStates({ now: T0 + MIN, tell });
  }
  assert.equal(memberRow(made.id, 2).ticket_id, ticket2, 'no new ticket');
  assert.equal(told.length, 1, 'the stop is not told again');
  const sk = skipMember(made.id, { now: T0 + MIN });
  assert.deepEqual(sk, { ok: false, error: SEQUENCE_REFUSALS.archivedBefore(1) });
  for (const k of [2, 3, 4]) assert.equal(memberRow(made.id, k).skipped_at, null, `member ${k} is not skipped`);
  // Cancel the rest still answers.
  assert.equal(cancelRest(made.id, { now: T0 + MIN }).ok, true);
});
