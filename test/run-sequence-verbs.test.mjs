import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';
import { getDb } from '../src/core/db.mjs';
import { projectKey } from '../src/core/store.mjs';
import { claimTicket, getTicket, markTicketFired } from '../src/core/scheduler.mjs';
import { createRunSequence, newSequenceId, readRunSequence, noteMemberPipeline, sequenceFilesDir, noteSequenceStates, retryMember, skipMember, cancelRest, sweepCanceledSequenceFiles } from '../src/core/run-sequences.mjs';

useTempHome(after, 'worca-run-sequence-verbs-');

beforeEach(() => {
  getDb().exec('DELETE FROM run_sequence_members; DELETE FROM run_sequences; DELETE FROM scheduled_runs; DELETE FROM notifications;');
});

const T0 = Date.parse('2026-12-03T10:00:00Z');
const MIN = 60_000;
const DIR = '/tmp/worca-seq-verbs-proj';
const KEY = projectKey(DIR);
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
const archive = (pid) => getDb().prepare('UPDATE pipelines SET archived_at = ? WHERE id = ?').run(new Date(T0).toISOString(), pid);
const rowsOf = (id) => ({
  sequence: seqRow(id),
  members: getDb().prepare('SELECT * FROM run_sequence_members WHERE sequence_id = ? ORDER BY position').all(id),
  tickets: getDb().prepare('SELECT * FROM scheduled_runs ORDER BY created_at, id').all(),
});
const noResume = async () => { throw new Error('resume must not be called'); };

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

test('Retry and Skip change nothing when the run they would build on was archived, and its branch with it', async () => {
  const made = make();
  archive(ran(made, 1, 'done'));
  ran(made, 2, 'error');
  const before = rowsOf(made.id);
  for (const answer of [await retryMember(made.id, { now: T0 + MIN, resume: noResume }), skipMember(made.id, { now: T0 + MIN })]) {
    assert.equal(answer.ok, false);
    assert.match(answer.error, /Run 1 was archived/);
    assert.deepEqual(rowsOf(made.id), before);
  }
});

test('Skip on Billing data skips Billing page; the runs that are left build on the last finished run, or on the base; the sequence is done when nothing is left', async () => {
  const left = make();
  const base = ran(left, 1, 'done');
  ran(left, 2, 'error');
  assert.equal(skipMember(left.id, { now: T0 + MIN }).ok, true);
  const built = [3, 4].map((k) => ticketOf(left.id, k));
  assert.deepEqual(built.map((t) => [t.status, t.after, t.sourceFromPrevious, t.request.sourceBranch]), [
    ['scheduled', { kind: 'pipeline', id: base, policy: 'hold' }, true, undefined],
    ['scheduled', { kind: 'ticket', id: built[0].id, policy: 'hold' }, true, undefined],
  ]);
  const alone = make([{ title: 'Docs', dependsOn: [] }, { title: 'Billing data', dependsOn: [] }]);
  ran(alone, 1, 'error');
  assert.equal(skipMember(alone.id, { now: T0 + MIN }).ok, true);
  const first = ticketOf(alone.id, 2);
  assert.deepEqual([first.status, first.after, first.runAt, first.request.sourceBranch], ['scheduled', null, new Date(T0 + MIN).toISOString(), 'main']);
  getDb().exec('DELETE FROM run_sequence_members; DELETE FROM run_sequences;');

  const made = make();
  ran(made, 1, 'done');
  ran(made, 2, 'done');
  ran(made, 3, 'error');
  const stop = readRunSequence(made.id).stop;
  assert.deepEqual(stop.alsoSkips, ['Billing page']);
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
  assert.equal(cancelRest(made.id, { now: T0 + MIN }).ok, false);

  const starting = make();
  for (const k of [1, 2, 3, 4]) await mkdir(sequenceFilesDir(starting.id, k), { recursive: true });
  ran(starting, 1, 'done');
  const t2 = starting.members[1].ticketId;
  assert.equal(claimTicket(t2, { now: T0 }), true);
  assert.equal(cancelRest(starting.id, { now: T0 + MIN }).ok, true);
  const plans = () => [1, 2, 3, 4].map((k) => existsSync(sequenceFilesDir(starting.id, k)));
  sweepCanceledSequenceFiles();
  assert.deepEqual(plans(), [true, true, false, false], 'a run that is starting still reads its plan');
  markTicketFired(t2, { now: T0 + MIN });
  sweepCanceledSequenceFiles();
  assert.deepEqual(plans(), [true, true, false, false]);
  seedPipelineRow({ id: 'abcd0002', projectKey: KEY, title: 'run 2', status: 'running', startedAt: new Date(T0).toISOString() });
  noteMemberPipeline(t2, 'abcd0002');
  sweepCanceledSequenceFiles();
  assert.deepEqual(plans(), [false, false, false, false]);
});

