import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRunsModel, countNeedsYou, groupRow, listLine } from '../ui/public/runs-list.mjs';
import { activityCounts } from '../ui/public/activity-model.mjs';

const NOW = new Date(2026, 8, 30, 15, 0).getTime();

function heldGroup({ three = 'done', four = { heldResume: { after: 3 } } } = {}) {
  const member = (position, status, slice = {}) => ({ position, title: `Slice ${position}`, pipelineId: `p${position}`, kind: 'hist',
    run: { status }, slice: { index: position, pipelineId: `p${position}`, state: status, ...slice } });
  return { id: 'grp_four', groupKind: 'chain', title: 'Five runs', members: [
    member(1, 'done'), member(2, 'done'), member(3, three), member(4, 'paused', four),
    { position: 5, title: 'Slice 5', ticketId: 't5', kind: 'sched', run: { ticket: { status: 'scheduled', after: { index: 4 } } },
      slice: { index: 5, state: 'planned' } }] };
}
const historyOf = (three, four = 'paused') => [1, 2, 3, 4].map((n) => ({ id: `p${n}`, projectKey: 'k-00000001', title: `Slice ${n}`,
  status: n === 4 ? four : n === 3 ? three : 'done', pauseReason: null, startedAt: new Date(NOW - 3600000).toISOString(), mtime: 0,
  groupName: 'k', by: '', pr: null, checks: null, files: null, run: { status: n === 4 ? four : n === 3 ? three : 'done' } }));

test('a paused run of a group still needs you, with or without the group, and its group line says it is paused', () => {
  const g = heldGroup();
  const flagOff = { ...g, members: g.members.map(({ slice, ...m }) => m) };
  assert.equal(countNeedsYou({ history: historyOf('done') }), 1, 'no groups passed');
  assert.equal(countNeedsYou({ history: historyOf('done'), groups: [flagOff] }), 1);
  assert.equal(activityCounts({ history: historyOf('done') }).needs, 1);
  const model = buildRunsModel({ history: historyOf('done'), groups: [flagOff], now: NOW });
  assert.ok(model.sections.find((s) => s.id === 'needs')?.rows.some((r) => r.key === 'chain:grp_four'), 'stays in Needs you');
  assert.equal(listLine(groupRow(flagOff, { now: NOW }), { section: 'needs' }), 'Paused at run 4');
});

