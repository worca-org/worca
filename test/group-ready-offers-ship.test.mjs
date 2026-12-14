// test/group-ready-offers-ship.test.mjs — the invariant "a group in state ready offers ship", for every kind
// (chain, user group, run sequence), at the model, the card and the head.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupCard } from '../src/shared/run-group-words.mjs';
import { groupHead } from '../ui/public/run-head.mjs';
import { groupRow } from '../ui/public/runs-list.mjs';
import { NOW } from './fixtures/group-card-states.mjs';

const done = (n) => ({ position: n, title: `Run ${n}`, pipelineId: `p${n}`, kind: 'hist', run: { status: 'done' }, canPr: true });

for (const kind of ['chain', 'user', 'sequence']) {
  test(`${kind}: a ready group offers ship at the model, the card and the head`, () => {
    const row = groupRow({ id: 'g_1', groupKind: kind, title: 'T', members: [done(1), done(2)] }, { now: NOW });
    assert.equal(row.model.state, 'ready');
    assert.ok(row.model.actions.includes('ship'), 'model');
    assert.deepEqual(groupCard(row, { now: NOW }).action.verbs, ['ship'], 'card');
    assert.deepEqual(groupHead({ state: row.model.state, prs: [] }).cta, { state: 'create' }, 'head');
    const partly = groupHead({ state: row.model.state, prs: [{ key: 'p1', name: 'Run 1', number: 1, url: 'u1', open: true, merged: false }] });
    assert.deepEqual(partly.after.map((b) => b.id), ['ship'], 'head, partly shipped');
  });
}
