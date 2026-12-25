// test/ui-runs-selection.test.mjs — Runs list selection (runs redesign §3.2, §5a.4): keys, the selection set, the bar, the bulk body
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRunsSelection, runsKeyAction, barModel, bulkBody, bulkParts, heldBody, planBody, rangeKeys, rowTarget, labelTargets } from '../ui/public/runs-selection.mjs';
import { planBulk } from '../src/shared/run-bulk.mjs';
import { buildRunsModel } from '../ui/public/runs-list.mjs';

const ev = (key, o = {}) => ({ key, metaKey: false, ctrlKey: false, targetIsRow: true, inField: false, ...o });

test('keys (§5a.4): Space on a row toggles, ⌘A / Ctrl+A selects all, Esc clears only a non-empty selection', () => {
  assert.equal(runsKeyAction(ev(' ')), 'toggle');
  assert.equal(runsKeyAction(ev(' ', { targetIsRow: false })), null);
  assert.equal(runsKeyAction(ev('a', { metaKey: true })), 'all');
  assert.equal(runsKeyAction(ev('a', { ctrlKey: true })), 'all');
  assert.equal(runsKeyAction(ev('a', { metaKey: true, inField: true })), null);
  assert.equal(runsKeyAction(ev('Escape'), { size: 2 }), 'clear');
  assert.equal(runsKeyAction(ev('Escape'), { size: 0 }), null);
});

test('selection: toggle, select all, prune rows that left the list', () => {
  const s = createRunsSelection();
  s.toggle('a'); s.toggle('b'); s.toggle('a');
  assert.deepEqual([...s.keys()], ['b']);
  s.selectAll(['a', 'b', 'c']);
  assert.equal(s.size, 3);
  s.prune(new Set(['a']));
  assert.deepEqual([...s.keys()], ['a']);
  s.clear();
  assert.equal(s.size, 0);
});

test('the bar: "2 selected", per-action counts, a group stop counts its waiting members, skips named in the title', () => {
  const targets = [
    { id: 'g', title: 'Group', state: 'working', groupId: 'g_1', groupKind: 'user', members: [
      { id: 'p1', title: 'S1', state: 'working' }, { id: 't2', title: 'S2', state: 'waiting' }] },
    { id: 'h', title: 'Old', state: 'merged', pipelineId: 'h' },
  ];
  const bar = barModel(targets);
  assert.equal(bar.label, '2 selected');
  assert.deepEqual([bar.stop.count, bar.archive.count, bar.delete.count], [2, 1, 2]);
  assert.equal(bar.archive.title, 'Skipped 1 still running: S1. Skipped 1 not started yet: S2.');
  assert.deepEqual(bulkBody('stop', targets), { action: 'stop', targets: [{ pipelineId: 'h', runId: null, ticketId: null }],
    groups: [{ id: 'g_1', kind: 'user', title: 'Group' }] });
});

test('Archive and Delete send just the runs the person was asked about, and which of them lose Folder changes', () => {
  const targets = [
    { id: 'g', title: 'Group', state: 'ready', groupId: 'g_1', groupKind: 'user', members: [
      { id: 'p1', title: 'Going', state: 'working', status: 'running', pipelineId: 'p1', runId: 'r1', unapplied: true },
      { id: 'p2', title: 'Kept', state: 'ready', status: 'done', pipelineId: 'p2', unapplied: true },
      { id: 't3', title: 'Waits', state: 'waiting', ticketId: 't3' }] },
    { id: 'p4', title: 'Plain', state: 'merged', pipelineId: 'p4' },
  ];
  const of = (pipelineId, ticketId = null) => ({ pipelineId, runId: null, ticketId });
  assert.deepEqual(planBody(planBulk('archive', targets)), { action: 'archive', targets: [of('p2'), of('p4')], groups: [], unapplied: ['p2'] },
    'the group is not sent: the server would find the run in it that has ended since');
  assert.deepEqual(planBody(planBulk('delete', targets)), { action: 'delete', targets: [of(null, 't3'), of('p2'), of('p4')], groups: [], unapplied: ['p2'] },
    'the waiting ones first: none starts off a run that went in a part before it');
});

test('the runs that were left alone are sent again with a yes to what was named, by either question, and to nothing else', () => {
  const held = [{ id: 'p1', lost: ['uncommitted'] }, { id: 'p2', lost: ['uncommitted'] }, { id: 'p3', lost: ['unapplied', 'uncommitted'] }, { id: 'p4', lost: ['unapplied'] }];
  assert.deepEqual(heldBody({ action: 'delete', targets: [], groups: [], unapplied: ['p0', 'p2'] }, held), { action: 'delete', groups: [],
    targets: ['p1', 'p2', 'p3', 'p4'].map((pipelineId) => ({ pipelineId })), unapplied: ['p2', 'p3', 'p4'], uncommitted: ['p1', 'p2', 'p3'] });
});

test('a long request goes in parts the server takes, each with the runs of it that were asked about', () => {
  const ref = (i) => ({ pipelineId: `p${i}`, runId: null, ticketId: null });
  const targets = Array.from({ length: 1001 }, (_, i) => ref(i));
  const parts = bulkParts({ action: 'archive', targets, groups: [], unapplied: ['p3', 'p500', 'p1000'], uncommitted: ['p4', 'p999'] });
  assert.deepEqual(parts.map((p) => [p.action, p.targets.length, p.unapplied, p.uncommitted]),
    [['archive', 500, ['p3'], ['p4']], ['archive', 500, ['p500'], ['p999']], ['archive', 1, ['p1000'], []]]);
  assert.deepEqual(parts.flatMap((p) => p.targets), targets);
  const groups = [{ id: 'g_1', kind: 'user' }, { id: 'g_2', kind: 'user' }];
  const stop = bulkParts({ action: 'stop', targets: targets.slice(0, 499), groups });
  assert.deepEqual(stop.map((p) => [p.groups.length, p.targets.length, 'unapplied' in p]), [[2, 498, false], [0, 1, false]]);
  assert.deepEqual(bulkParts({ action: 'stop', targets: [], groups: [] }), [{ action: 'stop', targets: [], groups: [] }], 'nothing to send is still one request');
});

test('a plain Run-after chain is sent as a group with its member refs, so the server cancels its waiting members', () => {
  const chain = { id: 'chain:p:p1', title: 'Chain', state: 'working', groupId: 'p:p1', groupKind: 'chain', members: [
    { id: 'p1', title: 'One', state: 'working', pipelineId: 'p1', runId: 'r1', ticketId: null },
    { id: 't2', title: 'Two', state: 'waiting', pipelineId: null, runId: null, ticketId: 't2' }] };
  assert.equal(barModel([chain]).stop.count, 2);
  assert.deepEqual(bulkBody('stop', [chain]), { action: 'stop', targets: [], groups: [{ id: 'p:p1', kind: 'chain', title: 'Chain',
    members: [{ pipelineId: 'p1', runId: 'r1', ticketId: null }, { pipelineId: null, runId: null, ticketId: 't2' }] }] });
});

test('a run sequence\'s waiting member is never counted for Stop or Delete: the bar skips it, as the server does (integration reach)', () => {
  const waiting = { state: 'waiting' };
  const seq = rowTarget({ kind: 'chain', key: 'chain:seq_1', title: 'Team accounts', model: { state: 'working' }, groupId: 'seq_1', groupKind: 'sequence', members: [
    { key: 'member:seq_1/p1', kind: 'live', title: 'Roles', pipelineId: 'p1', runId: 'r1', model: { state: 'working' }, run: { status: 'running' } },
    { key: 'member:seq_1/t2', kind: 'sched', ticketId: 't2', title: 'Invites', model: waiting, run: { ticket: { status: 'scheduled', sequence: true } } }] });
  const bar = barModel([seq]);
  assert.equal(bar.stop.count, 1, 'the running member is stopped; the waiting one is left to the sequence');
  assert.equal(bar.delete.count, 0);
  assert.equal(bar.delete.title, 'Skipped 1 still running; stop it first: Roles. Skipped 1 part of a run sequence: Invites.');
  // The same member alone (its row's ⋯ menu) is skipped too.
  assert.equal(barModel([rowTarget({ kind: 'sched', key: 'sched:t2', ticketId: 't2', title: 'Invites', model: waiting, run: { ticket: { sequence: true } } })]).delete.count, 0);
  // A plain chain's waiting member is still cancelled.
  assert.equal(barModel([{ ...seq, groupKind: 'chain', members: seq.members.map(({ sequence, ...m }) => m) }]).delete.count, 1);
});

test('rangeKeys (A11, spec §3.2): Shift-click selects the visible keys from the anchor through the key, either way', () => {
  assert.deepEqual(rangeKeys(['a', 'b', 'c', 'd'], 'b', 'd'), ['b', 'c', 'd']);
  assert.deepEqual(rangeKeys(['a', 'b', 'c', 'd'], 'd', 'b'), ['b', 'c', 'd']);
  assert.deepEqual(rangeKeys(['a', 'b', 'c', 'd'], 'x', 'c'), ['c'], 'a missing anchor selects just the key');
  assert.deepEqual(rangeKeys(['a', 'b', 'c', 'd'], 'a', 'z'), [], 'a key outside the list selects nothing');
});

test('labelTargets: a chain expands to its members\' pipeline ids, deduped; a scheduled ticket is skipped', () => {
  const m = { state: 'done' };
  const chain = rowTarget({ kind: 'chain', key: 'chain:c1', title: 'C', model: m, groupId: 'c1', groupKind: 'chain', members: [
    { key: 'member:c1/p1', pipelineId: 'p1', model: m, labels: ['hotfix'] },
    { key: 'member:c1/t1', kind: 'sched', ticketId: 't1', model: m }] });
  const solo = rowTarget({ kind: 'hist', key: 'hist:k/p1', pipelineId: 'p1', model: m, labels: ['hotfix'] });
  const other = rowTarget({ kind: 'hist', key: 'hist:k/p2', pipelineId: 'p2', model: m });
  const ticket = rowTarget({ kind: 'sched', key: 'sched:t2', model: m });
  assert.deepEqual(labelTargets([chain, solo, other, ticket]), [{ pipelineId: 'p1', labels: ['hotfix'] }, { pipelineId: 'p2', labels: [] }]);
});

test('an interrupted History row offers Archive and Delete, resume point or not, and never Stop', () => {
  const history = [
    { id: 'p1', projectKey: 'k', title: 'Dead', status: 'interrupted', resumable: false, startedAt: '2026-08-01T00:00:00Z' },
    { id: 'p2', projectKey: 'k', title: 'Parked', status: 'interrupted', resumable: true, startedAt: '2026-08-02T00:00:00Z' },
  ];
  const rows = buildRunsModel({ history }).sections.flatMap((s) => s.rows);
  const by = Object.fromEntries(rows.map((r) => [r.pipelineId, barModel([rowTarget(r)])]));
  assert.deepEqual([by.p1.archive.count, by.p1.delete.count, by.p1.stop.count], [1, 1, 0]);
  assert.deepEqual([by.p2.archive.count, by.p2.delete.count, by.p2.stop.count], [1, 1, 0]);
  assert.equal(by.p2.stop.title, 'Skipped 1 interrupted; resume it first: Parked.');
});
