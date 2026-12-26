import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkRows } from './helpers/rows.mjs';
import { costByNode } from '../ui/public/runs/step-model.mjs';

test('costByNode buckets per nodeId (none without one) and folds a nodeId-tagged clarify step onto its node', async () => {
  await checkRows([
    { name: 'costByNode buckets per nodeId; a row with no nodeId has nothing to bucket onto', run: () => {
      assert.equal(costByNode([{ nodeId: 's0_0', phase: 'planner', costUsd: 0.12 }])['s0_0'], 0.12);
      assert.deepEqual(costByNode([{ phase: 'plan', costUsd: 0.05 }]), {});
    } },
    { name: 'costByNode folds a nodeId-tagged clarify step onto the plan node', run: () => {
      const out = costByNode([
        { key: 'clarify#1', phase: 'clarify', nodeId: 's0_0', costUsd: 0.01 },
        { key: '0:s0_0', phase: 'planner', nodeId: 's0_0', costUsd: 0.02 },
      ]);
      assert.equal(out['s0_0'], 0.03);
    } },
  ]);
});
