import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkRows } from './helpers/rows.mjs';
import { buildPerProject, rollupSummary } from '../src/core/results.mjs';

test('workspace results: buildPerProject keys by projectKey; rollupSummary sums member counts', async () => {
  await checkRows([
    { name: 'rollupSummary sums member counts', run: () => {
      const perProject = {
        a: { summary: { filesNew: 1, filesChanged: 2, filesDeleted: 0, linesAdded: 10, linesRemoved: 1, blockingIssues: 1, nitpicks: 0 } },
        b: { summary: { filesNew: 0, filesChanged: 1, filesDeleted: 1, linesAdded: 4, linesRemoved: 3, blockingIssues: 0, nitpicks: 2 } },
      };
      const s = rollupSummary(perProject);
      assert.equal(s.filesNew, 1);
      assert.equal(s.filesChanged, 3);
      assert.equal(s.filesDeleted, 1);
      assert.equal(s.linesAdded, 14);
      assert.equal(s.blockingIssues, 1);
      assert.equal(s.nitpicks, 2);
    } },
    { name: 'buildPerProject keys results by projectKey', run: () => {
      const out = buildPerProject([
        { projectKey: 'a', results: { summary: { filesNew: 1 } } },
        { projectKey: 'b', results: { summary: { filesNew: 0 } } },
      ]);
      assert.deepEqual(Object.keys(out), ['a', 'b']);
      assert.equal(out.a.summary.filesNew, 1);
    } },
  ]);
});
