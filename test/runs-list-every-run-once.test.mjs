import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRunsModel, countNeedsYou, RECENT_PAGE, RUNS_GROUP_BY, RUNS_SHOW } from '../ui/public/runs-list.mjs';
import { checkRows } from './helpers/rows.mjs';

const NOW = new Date(2026, 8, 30, 15, 0).getTime();
const HOUR = 3_600_000;
const QUESTION = { id: 'q', kind: 'clarify' };
const STATES = {
  running: { status: 'running' },
  asking: { status: 'running', question: true, needs: true, onlyLive: true },
  'paused by hand': { status: 'paused', needs: true },
  'paused by cost': { status: 'paused', pauseReason: 'cost_pipeline', needs: true },
  'paused by an error': { status: 'paused', pauseReason: 'error', needs: true },
  interrupted: { status: 'interrupted' },
  finished: { status: 'done', ended: true },
  failed: { status: 'error', ended: true },
  stopped: { status: 'stopped', ended: true },
  'finished with an old question': { status: 'done', question: true, ended: true, needs: false, onlyLive: true },
};
const runOf = (s) => ({ status: s.status, pauseReason: s.pauseReason || null, pendingQuestion: s.question ? QUESTION : null, steps: [{ nodeId: 'n' }] });
const live = (id, s, more = {}) => ({ runId: `r-${id}`, pipelineId: id, title: id, status: s.status, ask: s.question ? { kind: 'clarify' } : null, startedAt: NOW - HOUR,
  groupKey: 'k', groupName: 'K', run: runOf(s), ...more });
const saved = (id, s, more = {}) => ({ id, projectKey: 'k', title: id, status: s.status, startedAt: NOW - 2 * HOUR, mtime: NOW - HOUR, groupName: 'K', run: runOf({ ...s, question: false }), ...more });
const member = (id, s, position) => ({ position, title: id, pipelineId: id, runId: `r-${id}`, kind: 'live', run: runOf(s) });
const DONE = STATES.finished;
const roundOf = { pipelineId: 'origin', round: 2 };
const grouped = (groupKind) => (s) => ({ live: [live('x', s)], history: [saved('first', DONE)], ids: ['first', 'x'],
  groups: [{ id: 'g', groupKind, title: 'G', members: [{ ...member('first', DONE, 1), kind: 'hist' }, member('x', s, 2)],
    ...(groupKind === 'sequence' && s.status === 'error' ? { stop: { position: 2, reason: 'failed' } } : {}) }] });
const PLACES = {
  'alone, live': (s) => ({ live: [live('x', s)], ids: ['x'] }),
  'alone, saved': (s) => (s.onlyLive ? null : { history: [saved('x', s)], ids: ['x'] }),
  'in the live and the saved list': (s) => ({ live: [live('x', s)], history: [saved('x', s)], ids: ['x'] }),
  'in a chain': grouped('chain'),
  'in a group': grouped('user'),
  'in a sequence': grouped('sequence'),
  'a later round': (s) => ({ live: [live('x', s, { roundOf })], history: [saved('origin', DONE)], ids: ['origin', 'x'] }),
  'a round of a member of a group': (s) => ({ live: [live('x', s, { roundOf })], history: [saved('origin', DONE)], ids: ['origin', 'x'],
    groups: [{ id: 'g', groupKind: 'user', title: 'G', members: [{ ...member('origin', DONE, 1), kind: 'hist' }] }] }),
  'a round of an archived run': (s) => (s.ended || s.status === 'interrupted' ? null : { live: [live('x', s, { roundOf })], archivedIds: new Set(['origin']), ids: ['x'] }),
};
const planned = (id, more = {}) => ({ scheduled: [{ id, status: 'scheduled', runAt: NOW + HOUR, createdAt: NOW, groupKey: 'k', ...more }], ids: [`sched:${id}`] });
const PLANNED = { 'planned for once': planned('t1'), 'the next one of a schedule': planned('t2', { scheduleId: 's' }), 'started from its plan': { ...planned('r-x', { status: 'firing' }), live: [live('x', STATES.running)], ids: ['x'] } };

const idsOf = (row) => [...(row.kind === 'chain' ? row.members.flatMap(idsOf) : [row.pipelineId || row.key]), ...(row.rounds || []).map((r) => r.pipelineId)];
const listed = (model, only = () => true) => model.sections.filter(only).flatMap((s) => s.rows).flatMap(idsOf).sort();

test('every run is in the Runs list exactly once, the one that waits for a person under Needs you, and what is left out is counted', async () => {
  const worlds = Object.entries(PLACES).flatMap(([place, build]) => Object.entries(STATES).map(([state, s]) => ({ name: `${state}, ${place}`, s, world: build(s) })))
    .filter((w) => w.world);
  for (const [name, world] of Object.entries(PLANNED)) worlds.push({ name, s: { needs: false }, world });
  await checkRows(worlds.map(({ name, s, world: { ids, ...world } }) => ({ name, run: () => {
    for (const groupBy of RUNS_GROUP_BY) {
      const model = buildRunsModel({ ...world, groupBy, now: NOW });
      assert.deepEqual(listed(model), [...ids].sort(), `grouped by ${groupBy}`);
      const needs = model.sections.find((x) => x.id === 'needs')?.count || 0;
      if (s.needs != null) assert.equal(needs, s.needs ? 1 : 0, 'Needs you');
      assert.equal(countNeedsYou(world), needs, 'the number in the sidebar');
    }
    const under = ['running', 'waiting', 'finished'].filter((show) => buildRunsModel({ ...world, show, now: NOW }).shown);
    assert.equal(under.length, 1, `under one of the filters, not ${under}`);
  } })));

  const history = Array.from({ length: RECENT_PAGE + 5 }, (_, i) => saved(`old${i}`, DONE, { startedAt: NOW - i * HOUR }));
  const world = { live: [live('a', STATES.running), live('b', STATES.asking)], history, scheduled: planned('t1').scheduled, now: NOW };
  const all = history.length + 3;
  for (const show of RUNS_SHOW.filter((x) => x !== 'archived')) {
    const model = buildRunsModel({ ...world, show });
    const drawn = model.sections.reduce((n, s) => n + s.rows.length + (s.more || 0), 0);
    assert.deepEqual([drawn, model.total], [model.shown, all], show);
    assert.equal(model.shown, model.counts[show], show);
  }
  assert.equal(buildRunsModel(world).sections.find((s) => s.id === 'recent').more, 5);
});
