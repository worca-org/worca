import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderIssueBody } from '../src/core/run-report.mjs';

function payload(over = {}) {
  return {
    schemaVersion: 1, generatedAt: '2026-09-15T10:00:00.000Z',
    reason: 'too-expensive', expectation: 'I expected under a dollar',
    included: { paths: true, prompt: true },
    app: { worca: '1.2.0', node: 'v22.13.0', platform: 'darwin', arch: 'arm64' },
    run: { id: '62132be1', target: 'project', status: 'done', phase: 'done', cycle: 2,
           sourceType: 'prompt', engine: 2, startedAt: null, updatedAt: null,
           wallClockMs: 1800000, activeMs: 640000, costUsd: 4.21, costCapOverride: false,
           branch: { source: 'dev', feature: 'feat/acme-billing' },
           title: 'Secret Project rework', prompt: 'rewrite the billing module' },
    workflow: { manifestVersion: 2, template: { builtin: true, id: 'wf_default', name: 'Default' },
                auto: null, nodes: [], wires: [] },
    tools: { tool: 'graphify', kind: 'cli', graphify: true, codeReviewGraph: false },
    steps: [], subAgents: [],
    review: { reviewCount: 1, blockingIssues: 1,
              issueCounts: { critical: 0, major: 1, minor: 2, suggestion: 0 }, byReview: [],
              issues: [{ severity: 'major', title: 'unguarded write',
                         location: 'src/acme/billing.mjs:42', kind: 'code', cycle: 1 }] },
    files: { filesNew: 2, filesChanged: 19, linesAdded: 634, linesRemoved: 95,
             newFiles: [{ path: 'src/acme/billing.mjs', status: 'A', added: 46, removed: 0 }],
             changedFiles: [{ path: 'ui/public/app.js', status: 'M', added: 12, removed: 3 }] },
    evidence: { budget: { pipelineLimitUsd: 1 } },
    ...over,
  };
}

test('the body prints only its curated rows, never the payload fields it does not name', () => {
  const p = payload();
  const body = renderIssueBody(p);

  assert.equal(p.files.newFiles[0].path, 'src/acme/billing.mjs');
  assert.equal(p.review.issues[0].location, 'src/acme/billing.mjs:42');
  assert.equal(p.review.issues[0].title, 'unguarded write');
  assert.equal(p.run.branch.feature, 'feat/acme-billing');
  assert.equal(p.run.title, 'Secret Project rework');
  assert.equal(p.run.prompt, 'rewrite the billing module');

  assert.doesNotMatch(body, /\b(src|test|ui)\//, 'no file path reaches the prefilled body');
  assert.doesNotMatch(body, /worktree|\/Users\//, 'no absolute path either');
  assert.doesNotMatch(body, /unguarded write/, 'no review issue title either');
  assert.doesNotMatch(body, /feat\/acme-billing/, 'no branch name');
  assert.doesNotMatch(body, /Secret Project/, 'no run title');
  assert.doesNotMatch(body, /rewrite the billing/, 'no prompt');
  assert.doesNotMatch(body, /cached overview/,
    'and with no narrative on the payload, that whole section is omitted');
});

