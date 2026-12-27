import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { link, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { createPipeline } from '../src/core/artifacts.mjs';
import { inheritFromRun, stageInheritedFiles } from '../src/core/run-inherit.mjs';
import { scheduleStageDir } from '../src/core/scheduler.mjs';
import { getDb } from '../src/core/db.mjs';
import { writeGraphWorkflow, GRAPH_DEFAULT_WORKFLOW } from '../src/core/workflows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after, 'worca-run-inherit-');

const savedWorkflow = (id, name) => writeGraphWorkflow({ id, name, nodes: GRAPH_DEFAULT_WORKFLOW.nodes, wires: GRAPH_DEFAULT_WORKFLOW.wires });
before(() => savedWorkflow('wf_custom', 'Custom'));

const dirs = [];
after(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true, maxRetries: 10 }); });

const runDirOf = (p) => p.dir;
async function plantLinks(runDir) {
  const scratch = tmpDir('worca-run-inherit-secret-');
  dirs.push(scratch);
  const secret = join(scratch, 'secret.txt');
  await writeFile(secret, 'not for the agent\n');
  await symlink(secret, join(runDir, 'extras', 'linked.txt'));
  await link(secret, join(runDir, 'extras', 'hard.txt'));
  return secret;
}

const SETUP = {
  workflowId: 'wf_custom', engine: 'codex', guardrailsId: 'normal', mcpOptOut: ['figma'], mock: true, nightMode: true,
  humanInLoop: false, sourceBranch: 'main', tags: ['t1'], pr: { open: 'draft' },
  overlay: { nodes: { implement: { model: 'gpt-5', effort: 'high' }, review: { model: 'opus', effort: '' }, gone: { model: 'old-model', effort: '' } } },
};

async function runWithFiles(setup = SETUP) {
  const projectDir = gitDir('run-inherit');
  const scratch = tmpDir('worca-run-inherit-files-');
  dirs.push(projectDir, scratch);
  const mockup = join(scratch, 'mockup.html');
  await writeFile(mockup, '<h1>mockup</h1>\n');
  return createPipeline(projectDir, { prompt: 'Build it like the mockup', title: 'Run 1', extras: [mockup], runSetup: JSON.stringify(setup) });
}

test("a run started from a run gets copies worca owns, never the origin's files; a link put there is left out, the rest still goes", async () => {
  const p = await runWithFiles();
  const runDir = runDirOf(p);
  await plantLinks(runDir);
  getDb().prepare('UPDATE pipelines SET extras_names = ? WHERE id = ?').run(JSON.stringify(['mockup.html', 'linked.txt', 'hard.txt']), p.id);
  const got = await inheritFromRun({ prompt: 'fix' }, p.id);
  assert.equal(got.extrasPaths.length, 1, 'only the regular file: a Watch PR fix run is never refused over the others');
  assert.ok(got.extrasPaths[0].startsWith(scheduleStageDir('')), got.extrasPaths[0]);
  assert.equal(await readFile(got.extrasPaths[0], 'utf8'), '<h1>mockup</h1>\n');
  await got.drop();
  assert.equal(existsSync(got.extrasPaths[0]), false, 'dropped once the new run has its own copy');
  assert.deepEqual((await stageInheritedFiles('ffffffff')).paths, []);
});

