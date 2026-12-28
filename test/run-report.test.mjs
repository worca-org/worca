import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getDb } from '../src/core/db.mjs';
import { upsertSubAgent, writeReview } from '../src/core/artifacts.mjs';
import { persistResults, OVERVIEW_FILE } from '../src/core/results.mjs';
import { seedPipeline, seedWorkspacePipeline } from './helpers/db-seed.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { buildRunReport } from '../src/core/run-report.mjs';

const home = useTempHome(after);

const STARTED = '2026-06-01T00:00:00.000Z';
const ENDED   = '2026-06-01T00:30:00.000Z';

const TOOLS_INSTRUCTION =
  'A code knowledge-graph CLI named "graphify" is available, and a fresh graph for ' +
  'THIS worktree has been built at graphify-out/ (relative to your working directory).';

let id, dir, wsId, wsDir;

const STEPPER_V2 = {
  version: 2,
  template: { id: 'wf_default', name: 'Default' },
  graph: {
    nodes: [
      { id: 'n_plan', kind: 'agent', key: 'planner', label: 'Planner', x: 0, y: 0,
        uiPhase: 'plan', color: 'red', icon: '<circle/>',
        config: { secretNote: 'ping me at ana@example.com', apiBase: 'https://internal.acme' },
        model: 'claude-opus-5-5', effort: 'high', fanOut: true, askQuestions: false,
        awaitAll: false, subagentModel: '' },
    ],
    wires: [{ id: 'w1', from: { node: 'n_plan', port: 'plan' },
              to: { node: 'n_plan', port: 'revise' }, loop: true, maxCycles: 3 }],
  },
  steps: [], feedbacks: [],
};

function stampClock(pipelineId, startedAt, updatedAt) {
  getDb().prepare('UPDATE pipelines SET started_at = ?, updated_at = ? WHERE id = ?')
    .run(startedAt, updatedAt, pipelineId);
}

before(async () => {
  ({ id, dir } = await seedPipeline(join(home, 'proj'), {
    title: 'Secret Project rework', status: 'done', phase: 'done', cycle: 2,
    prompt: 'rewrite the billing module for ACME Corp',
    totalCostUsd: 4.21, totalActiveMs: 640000,
    branch: { source: 'dev', feature: 'feat/acme-billing', worktreeDir: '/Users/someone/secret/wt' },
    stepper: STEPPER_V2,
    tools: { graphify: true, codeReviewGraph: false, tool: 'graphify', kind: 'cli',
             instruction: TOOLS_INSTRUCTION },
    steps: [
      { key: 'x:n_plan:1', nodeId: 'n_plan', phase: 'planner', agentKey: 'planner',
        cycle: 1, status: 'done', costUsd: 3.00, activeMs: 500000,
        startedAt: STARTED, endedAt: '2026-06-01T00:08:20.000Z' },
      { key: 'x:n_plan:2', nodeId: 'n_plan', phase: 'planner', agentKey: 'planner',
        cycle: 2, status: 'done', costUsd: 1.21, activeMs: 140000,
        startedAt: '2026-06-01T00:08:20.000Z', endedAt: '2026-06-01T00:10:40.000Z' },
    ],
  }));
  stampClock(id, STARTED, ENDED);

  await mkdir(dir, { recursive: true });
  await persistResults(dir, {
    summary: { filesNew: 2, filesChanged: 19, filesDeleted: 0,
               linesAdded: 634, linesRemoved: 95, blockingIssues: 1, nitpicks: 1 },
    newFiles: [{ path: 'src/acme/billing.mjs', status: 'A', added: 46, removed: 0 }],
    changedFiles: [{ path: 'src/core/db.mjs', status: 'M', added: 11, removed: 1, issues: [] }],
    keyThingsToCheck: [{ id: 'check-0', severity: 'major', title: 'unguarded write',
                         detail: '…', location: 'src/acme/billing.mjs:42', kind: 'refine', cycle: 1 }],
    nitpicks: [{ severity: 'minor', title: 'rename x', kind: 'refine' }],
  });

  await writeFile(join(dir, OVERVIEW_FILE), JSON.stringify({
    narrative: 'Rewrote src/acme/billing.mjs end to end.',
    diffFindings: [{ severity: 'major', file: 'src/acme/billing.mjs', line: 42,
                     title: 'unchecked write to billing', detail: '…', newVsReview: true }],
    diffCheckTruncated: false,
  }, null, 2));

  await writeReview(id, 'refine', 1, {
    summary: 'one blocker',
    issues: [
      { severity: 'major', title: 'unguarded write', detail: 'd', location: 'src/acme/billing.mjs:42' },
      { severity: 'minor', title: 'rename x', detail: 'd', location: 'src/acme/billing.mjs:9' },
    ],
  });

  upsertSubAgent(id, {
    id: 'toolu_a', label: 'investigate ACME billing', nodeId: 'n_plan', stepIndex: 0,
    cycle: 1, stepKey: 'x:n_plan:1', status: 'finished',
    startedAt: STARTED, finishedAt: '2026-06-01T00:05:01.000Z',
    durationMs: 300000, tokens: 171728, costUsd: 0.94, subagentType: 'general-purpose',
    runModel: 'claude-opus-5-5', skills: ['acme-internal-skill'],
  });

  ({ id: wsId, dir: wsDir } = await seedWorkspacePipeline(
    join(home, 'alpha'), 'wks-demo',
    { status: 'done', phase: 'done', title: 'WS rework',
      workspaceId: 'wks-demo', workspaceName: 'Acme Platform',
      projectKeys: ['alpha-11111111', 'beta-22222222'],
      totalCostUsd: 1.5, totalActiveMs: 60000 },
    [{ projectKey: 'alpha-11111111', projectDir: join(home, 'alpha'), projectName: 'alpha' },
     { projectKey: 'beta-22222222', projectDir: join(home, 'beta'), projectName: 'beta' }],
  ));
  await mkdir(wsDir, { recursive: true });
  await persistResults(wsDir, {
    summary: { filesNew: 1, filesChanged: 4, filesDeleted: 0,
               linesAdded: 40, linesRemoved: 5, blockingIssues: 0, nitpicks: 0 },
    perProject: {
      'alpha-11111111': { summary: { filesChanged: 3 }, changedFiles: [{ path: 'a/x.mjs' }] },
      'beta-22222222':  { summary: { filesChanged: 1 }, changedFiles: [{ path: 'b/y.mjs' }] },
    },
  });
});

test('the DEFAULT payload is metadata + names only: no prompt, no paths, no diff', async () => {
  const p = await buildRunReport(id, { reason: 'poor-quality' });
  const blob = JSON.stringify(p);

  assert.equal(p.schemaVersion, 1, 'the payload is versioned');
  assert.deepEqual(p.included, { paths: false, prompt: false },
    'the receipt says nothing was opted in');

  assert.doesNotMatch(blob, /rewrite the billing module/, 'the prompt text is absent');
  assert.doesNotMatch(blob, /src\/acme\/billing\.mjs/, 'no file path leaks (incl. an issue location)');
  assert.equal(p.run.branch.feature, 'feat/acme-billing', 'the branch name always ships');
  assert.equal(p.run.title, 'Secret Project rework', 'so does the run title');
  assert.doesNotMatch(blob, /secret\/wt/, 'the worktree path never leaks, under any option');
  assert.doesNotMatch(blob, /ana@example\.com/, 'the authored node config is never embedded');
  assert.doesNotMatch(blob, /internal\.acme/, 'no unknown config key rides along either');
  assert.doesNotMatch(blob, /investigate ACME billing/, 'a sub-agent label is free text and is dropped');
  assert.doesNotMatch(blob, /acme-internal-skill/, 'a sub-agent skill name is dropped too');
  assert.doesNotMatch(blob, /fresh graph for THIS worktree/,
    'the tools instruction blob is dropped (D12)');
  assert.equal('prompt' in p.run, false, 'run.prompt is ABSENT, not null');
  assert.equal('narrative' in p, false, 'the narrative is absent without the paths opt-in');
  assert.doesNotMatch(blob, /unchecked write to billing/,
    'and the overview\'s diffFindings ship under NO option — only its narrative, behind paths');
  assert.equal('issues' in p.review, false, 'review issues are counts-only by default');
});

