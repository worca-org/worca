import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { existsSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

import { ENGINES } from './helpers/engines.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { templateRepo } from './helpers/git-dir.mjs';

useTempHome(after);

const created = [];
after(() => Promise.all(created.map((d) => rm(d, { recursive: true, force: true }))));

async function freshRepo() {
  const dir = templateRepo('partial-diff', { branch: 'main', user: true, files: { 'seed.txt': 'seed\n' } });
  created.push(dir);
  return dir;
}

function editOnWorktree(orch, text, name = 'seed.txt') {
  const box = { done: false, dir: null };
  orch.on('state', (s) => {
    const wt = s.branch && s.branch.worktreeDir;
    if (box.done || !wt || !existsSync(wt)) return;
    box.done = true;
    box.dir = wt;
    writeFileSync(join(wt, name), text);
  });
  return box;
}

const results = (dir) => join(dir, 'results.json');
const patch = (dir) => join(dir, 'diff-patch.patch');

test('a stopped run keeps the files the agent CREATED (untracked) in the patch', async () => {
  for (const engine of ENGINES) {
  const repo = await freshRepo();
  const orch = engine.create({
    projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' },
  });
  const made = editOnWorktree(orch, 'agent created this\n', 'brand-new.txt');
  orch.on('state', (s) => { if (s.branch && s.branch.feature) orch.stop(); });

  const res = await orch.run();
  assert.equal(res.status, 'stopped', JSON.stringify(res));
  assert.ok(made.done, 'precondition: an untracked file was created inside the worktree');

  const text = readFileSync(patch(res.pipelineDir), 'utf8');
  assert.match(text, /^diff --git a\/brand-new\.txt b\/brand-new\.txt$/m);
  assert.match(text, /\+agent created this/);

  const view = JSON.parse(readFileSync(results(res.pipelineDir), 'utf8'));
  assert.deepEqual(view.newFiles.map((f) => f.path), ['brand-new.txt']);

  const feature = orch.getState().branch.feature;
  const fromBranch = spawnSync('git', ['-C', repo, 'diff', 'main', feature]).stdout.toString();
  assert.match(fromBranch, /\+agent created this/, 'precondition: the kept branch carries the file');
}
});
