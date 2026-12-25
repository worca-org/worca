// test/run-bulk.test.mjs — which runs Stop / Archive / Delete apply to (spec §3.2), and the server runner
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bulkVerdict, planBulk, bulkConfirm, heldConfirm, leftAloneText, leftBehindText } from '../src/shared/run-bulk.mjs';
import { runBulk } from '../src/core/run-bulk.mjs';

const T = (id, state, extra = {}) => ({ id, title: id, state, ...extra });

test('verdicts: stop live, cancel a group\'s waiting members, archive/delete only finished, skip and name the rest', () => {
  assert.equal(bulkVerdict('stop', T('a', 'working')), 'apply');
  assert.equal(bulkVerdict('stop', T('a', 'paused', { status: 'interrupted' })), 'skip');
  assert.equal(bulkVerdict('stop', T('a', 'waiting'), { inGroup: true }), 'cancel');
  assert.equal(bulkVerdict('stop', T('a', 'waiting')), 'skip');
  assert.equal(bulkVerdict('archive', T('a', 'merged')), 'apply');
  assert.equal(bulkVerdict('archive', T('a', 'needs-you')), 'skip');
  assert.equal(bulkVerdict('delete', T('a', 'waiting')), 'cancel');
  assert.equal(bulkVerdict('delete', T('a', 'working')), 'skip');
  assert.equal(bulkVerdict('restore', T('a', 'paused')), 'apply', 'an archived paused row restores');
  assert.equal(bulkVerdict('archive', T('t9', 'stopped', { ticketId: 't9' })), 'skip', 'a canceled ticket has no record');
  const plan = planBulk('stop', [T('g', 'working', { members: [T('m1', 'working'), T('m2', 'waiting'), T('m3', 'waiting')] }), T('x', 'merged')]);
  assert.deepEqual([plan.apply.map((t) => t.id), plan.cancel.map((t) => t.id), plan.skip.map((t) => [t.id, t.reason])],
    [['m1'], ['m2', 'm3'], [['x', 'already finished']]]);
  const c = bulkConfirm('stop', plan);
  assert.equal(c.title, 'Stop 3 runs?', 'the headline counts what the bar and the result count: stopped + cancelled');
  assert.match(c.message, /2 waiting runs are cancelled: m2, m3\./);
  assert.match(c.message, /Skipped 1 already finished: x\./);
  assert.match(c.message, /cannot be undone/);
});

test('Delete\'s confirm names what goes and what stays', () => {
  const c = bulkConfirm('delete', planBulk('delete', [T('a', 'merged'), T('b', 'working')]));
  assert.equal(c.title, 'Delete 1 run permanently?');
  assert.match(c.message, /Deletes the run records, their files and local branches\./);
  assert.match(c.message, /Keeps remote branches, pull requests and their cost in Statistics/);
  assert.match(c.message, /Skipped 1 still running; stop it first: b\./);
  assert.match(c.message, /no undo/);
});

test('a finished run raised to Needs you by its PR (D31) archives and deletes; Stop skips it as finished', () => {
  const pr = T('p', 'needs-you', { prNeeds: true, status: 'done', pipelineId: 'p' });
  assert.equal(bulkVerdict('archive', pr), 'apply');
  assert.equal(bulkVerdict('delete', pr), 'apply');
  assert.equal(bulkVerdict('stop', pr), 'skip');
  assert.equal(planBulk('stop', [pr]).skip[0].reason, 'already finished');
});

test('Archive and Delete take any interrupted run; Stop never does; a paused run stays unarchivable', () => {
  const dead = T('d', 'paused', { status: 'interrupted', resumable: false, pipelineId: 'd' });
  const parked = T('r', 'paused', { status: 'interrupted', resumable: true, pipelineId: 'r' });
  const unknown = T('u', 'paused', { status: 'interrupted', pipelineId: 'u' });
  for (const t of [dead, parked, unknown]) {
    assert.equal(bulkVerdict('archive', t), 'apply', t.id);
    assert.equal(bulkVerdict('delete', t), 'apply', t.id);
    assert.equal(bulkVerdict('stop', t), 'skip', `${t.id}: an interrupted run is never stopped`);
  }
  assert.deepEqual(planBulk('stop', [parked]).skip.map((t) => t.reason), ['interrupted; resume it first']);
  const paused = T('p', 'paused', { status: 'paused', pipelineId: 'p' });
  assert.equal(bulkVerdict('archive', paused), 'skip');
  assert.equal(bulkVerdict('delete', paused), 'skip');
  for (const s of ['working', 'starting']) assert.equal(bulkVerdict('archive', T('w', s, { status: 'running' })), 'skip');
});

test('Archive asks first only when it takes a run that could still resume; Delete says so too', () => {
  const dead = T('d', 'paused', { status: 'interrupted', resumable: false, pipelineId: 'd' });
  const parked = T('r', 'paused', { status: 'interrupted', resumable: true, pipelineId: 'Parked run' });
  assert.equal(bulkConfirm('archive', planBulk('archive', [T('a', 'merged'), dead])), null, 'nothing resumable: Undo, no confirm');
  const a = bulkConfirm('archive', planBulk('archive', [T('a', 'merged'), parked]));
  assert.equal(a.title, 'Archive 2 runs?');
  assert.equal(a.confirmLabel, 'Archive');
  assert.deepEqual([a.danger, a.focus], [true, 'cancel'], 'a stray Enter keeps the runs, as for Delete');
  assert.match(a.message, /1 interrupted run can't be resumed afterwards: r\./);
  const d = bulkConfirm('delete', planBulk('delete', [parked]));
  assert.match(d.message, /1 interrupted run can't be resumed afterwards: r\./);
  assert.doesNotMatch(bulkConfirm('delete', planBulk('delete', [dead])).message, /resumed/);
});

test('Archive and Delete name the Folder changes nobody applied, and files that are nowhere else; a run they skip is not counted', () => {
  const kept = T('f', 'ready', { status: 'done', unapplied: true });
  const group = T('g', 'ready', { members: [T('m', 'ready', { status: 'done', unapplied: true }), T('w', 'working', { status: 'running', unapplied: true })] });
  const one = bulkConfirm('archive', planBulk('archive', [T('a', 'merged'), kept]));
  assert.deepEqual([one.title, one.confirmLabel, one.danger, one.focus, one.message],
    ['Archive 2 runs?', 'Archive', true, 'cancel', '1 run holds changes that were not applied to your folder; they are deleted for good: f.']);
  const both = /2 runs hold changes that were not applied to your folder; they are deleted for good: f, m\. Skipped 1 still running/;
  for (const action of ['archive', 'delete']) assert.match(bulkConfirm(action, planBulk(action, [kept, group])).message, both, action);
  const files = T('n', 'ready', { status: 'done', unapplied: true, noProject: true });
  for (const action of ['archive', 'delete']) {
    assert.ok(bulkConfirm(action, planBulk(action, [kept, files])).message.includes('1 run holds changes that were not applied to your folder; they are deleted for good: f. 1 run holds files that are nowhere else; they are deleted for good: n.'), action);
  }
  assert.equal(bulkConfirm('archive', planBulk('archive', [files, { ...files, id: 'm', title: 'm' }])).message, '2 runs hold files that are nowhere else; they are deleted for good: n, m.');
  const parked = T('r', 'paused', { status: 'interrupted', unapplied: true });
  assert.match(bulkConfirm('archive', planBulk('archive', [parked])).message, /can't be resumed afterwards: r\. 1 run holds changes/);
  assert.doesNotMatch(bulkConfirm('stop', planBulk('stop', [T('s', 'working', { unapplied: true })])).message, /folder/, 'Stop keeps the copy');
  assert.equal(bulkConfirm('restore', planBulk('restore', [kept])), null);
});

test('Restore asks nothing; Delete\'s confirm opens on Cancel (issue #948)', () => {
  assert.equal(bulkConfirm('restore', planBulk('restore', [T('a', 'merged')])), null);
  assert.equal(bulkConfirm('delete', planBulk('delete', [T('a', 'merged')])).focus, 'cancel');
  assert.equal(bulkConfirm('stop', planBulk('stop', [T('a', 'working')])).focus, undefined);
});

test('a waiting group member that Archive skips reads "not started yet", not "never started"', () => {
  const plan = planBulk('archive', [T('g', 'waiting', { members: [T('t2', 'waiting', { ticketId: 't2' })] })]);
  assert.deepEqual(plan.skip.map((t) => t.reason), ['not started yet']);
});

const fakeDeps = (calls, members) => ({
  expandGroup: () => members,
  resolve: (t) => (t.pipelineId ? { ...t, id: t.pipelineId, title: 'Slice 1', state: 'working', status: 'running' } : { ...t, id: t.ticketId, title: t.ticketId, state: 'waiting' }),
  stop: async (t) => { calls.push(['stop', t.id]); },
  cancel: (t) => { calls.push(['cancel', t.id]); return true; },
});
const MEMBERS = [{ pipelineId: 'p1', ticketId: null }, { pipelineId: null, ticketId: 't2' }, { pipelineId: null, ticketId: 't3' }];

test('runBulk: a group stop cancels the waiting members first, then stops the live one', async () => {
  const calls = [];
  const r = await runBulk({ action: 'stop', groups: [{ id: 'grp_1', kind: 'user' }] }, fakeDeps(calls, MEMBERS));
  assert.deepEqual(calls, [['cancel', 't2'], ['cancel', 't3'], ['stop', 'p1']]);
  assert.deepEqual([r.done.map((d) => d.id), r.cancelled.map((d) => d.id), r.skipped], [['p1'], ['t2', 't3'], []]);
});

test('runBulk: what an archive could not take away is said with the run', async () => {
  const deps = { ...fakeDeps([], []), resolve: (t) => ({ ...t, id: t.pipelineId, title: t.pipelineId, state: 'ready', status: 'done' }),
    archive: async (t) => (t.id === 'p1' ? { ok: true, warnings: ['kept worca-cc/x: it has moved'] } : { ok: true, warnings: [] }) };
  const r = await runBulk({ action: 'archive', targets: [{ pipelineId: 'p1' }, { pipelineId: 'p2' }] }, deps);
  assert.deepEqual(r.done, [{ id: 'p1', title: 'p1', warnings: ['kept worca-cc/x: it has moved'] }, { id: 'p2', title: 'p2' }]);
});

test('runBulk: a run that was left alone comes with what it would lose, for the page to ask about', async () => {
  const deps = { ...fakeDeps([], []), resolve: (t) => ({ ...t, id: t.pipelineId, title: t.pipelineId, state: 'ready', status: 'done' }),
    archive: async (t) => { throw Object.assign(new Error(`${t.id} stays`), t.id === 'p1' ? { lost: ['uncommitted'] } : { code: 'RUNNING' }); } };
  const r = await runBulk({ action: 'archive', targets: [{ pipelineId: 'p1' }, { pipelineId: 'p2' }] }, deps);
  assert.deepEqual([r.done, r.skipped], [[], [{ id: 'p1', title: 'p1', reason: 'p1 stays', lost: ['uncommitted'] }, { id: 'p2', title: 'p2', reason: 'p2 stays' }]]);
});

test('the second question names each run that was left alone with what it has, and opens on Cancel', () => {
  const held = ['Fix login', 'Add page', 'Tidy', 'Docs'].map((title, i) => ({ id: `p${i}`, title, reason: `it has uncommitted changes in /r/${i}` }));
  assert.deepEqual(heldConfirm('archive', held.slice(0, 1), 2), { title: 'Archive 1 more run?', confirmLabel: 'Archive', danger: true, focus: 'cancel',
    message: '2 runs are archived. 1 run has or may have work that is nowhere else. It is deleted for good:\nFix login: it has uncommitted changes in /r/0' });
  const all = heldConfirm('delete', held);
  assert.equal(all.title, 'Delete 4 runs?');
  assert.equal(all.message, '4 runs have or may have work that is nowhere else. It is deleted for good:\nFix login: it has uncommitted changes in /r/0\nAdd page: it has uncommitted changes in /r/1\nTidy: it has uncommitted changes in /r/2\nDocs: it has uncommitted changes in /r/3');
});

test('a toast about many runs stays short: three names, no folder, and how many more', () => {
  const many = (n, more) => Array.from({ length: n }, (_, i) => ({ title: `R${i + 1}`, ...more(i) }));
  const held = many(20, (i) => ({ reason: `it has uncommitted changes in /r/${i}`, lost: ['uncommitted'] }));
  assert.equal(leftAloneText(held), 'Skipped 20: R1, R2, R3 and 17 more (work that may be nowhere else).');
  assert.equal(leftAloneText([...held.slice(0, 2), { title: 'Live', reason: 'it is running' }]), 'Skipped 3: R1, R2 (work that may be nowhere else), Live (it is running).');
  assert.equal(leftAloneText(many(5, (i) => ({ reason: `why ${i + 1}` }))), 'Skipped 5: R1 (why 1), R2 (why 2), R3 (why 3) and 2 more.');
  const left = many(5, () => ({ warnings: ['kept a: x', 'kept b: y'] }));
  const of = (n) => `R${n}: kept a: x. R${n}: kept b: y.`;
  assert.equal(leftBehindText([{ title: 'Clean' }, ...left]), `${of(1)} ${of(2)} ${of(3)} Something was left in place for R4, R5 too.`);
  assert.match(leftBehindText(many(20, () => ({ warnings: ['kept a: x'] }))), / Something was left in place for R4, R5, R6 and 14 more too\.$/);
  assert.equal(leftBehindText(left.slice(0, 3)), `${of(1)} ${of(2)} ${of(3)}`);
  assert.equal(leftBehindText([{ title: 'Clean' }]), '');
});

test('runBulk: a plain Run-after chain arrives with its members inline and its waiting members are cancelled too', async () => {
  const calls = [];
  const deps = { ...fakeDeps(calls, []), expandGroup: () => { throw new Error('a chain is never looked up by id'); } };
  const r = await runBulk({ action: 'stop', groups: [{ id: 'p:p1', kind: 'chain', title: 'Chain', members: MEMBERS }] }, deps);
  assert.deepEqual(calls, [['cancel', 't2'], ['cancel', 't3'], ['stop', 'p1']]);
  assert.equal(r.cancelled.length, 2);
});
