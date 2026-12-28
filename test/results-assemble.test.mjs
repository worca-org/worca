import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bucketFiles, selectKeyChecks, splitNitpicks, linkIssues, assembleResults, joinMemberPatches, savedMemberParts, splitMemberPatches }
  from '../src/core/results.mjs';
import { tmpDir } from './helpers/tmp.mjs';

test('bucketFiles splits new vs changed and sums lines', () => {
  const ns = [
    { status: 'A', path: 'src/new.ts' },
    { status: 'M', path: 'src/mod.ts' },
    { status: 'D', path: 'src/del.ts' },
    { status: 'R', from: 'src/old.ts', path: 'src/ren.ts' },
  ];
  const num = new Map([
    ['src/new.ts', { added: 10, removed: 0, binary: false }],
    ['src/mod.ts', { added: 3, removed: 2, binary: false }],
    ['src/ren.ts', { added: 1, removed: 1, binary: false }],
  ]);
  const b = bucketFiles(ns, num);
  assert.deepEqual(b.newFiles.map((f) => f.path), ['src/new.ts']);
  assert.equal(b.counts.filesNew, 1);
  assert.equal(b.counts.filesChanged, 3);
  assert.equal(b.counts.filesDeleted, 1);
  assert.equal(b.counts.linesAdded, 14);
  assert.equal(b.counts.linesRemoved, 3);
  const ren = b.changedFiles.find((f) => f.status === 'R');
  assert.equal(ren.from, 'src/old.ts');
});

test('selectKeyChecks keeps latest cycle, critical+major, sorted, deduped', () => {
  const reviews = [
    { kind: 'impl', cycle: 1, issues: [{ severity: 'major', title: 'old', detail: '', location: '' }], summary: '' },
    { kind: 'impl', cycle: 2, issues: [
        { severity: 'major', title: 'B', detail: 'd', location: 'src/x.ts:1' },
        { severity: 'critical', title: 'A', detail: 'd', location: '' },
        { severity: 'minor', title: 'nit', detail: '', location: '' },
      ], summary: '' },
    { kind: 'plan', cycle: 1, issues: [{ severity: 'major', title: 'B', detail: 'd', location: '' }], summary: '' },
  ];
  const checks = selectKeyChecks(reviews);
  assert.deepEqual(checks.map((c) => c.title), ['A', 'B']);
  assert.equal(checks.find((c) => c.title === 'B').kind, 'impl,plan');
  assert.ok(checks.every((c) => c.id));
  assert.ok(!checks.some((c) => c.title === 'old'));
});

test('splitNitpicks returns only minor+suggestion of latest cycle', () => {
  const reviews = [{ kind: 'impl', cycle: 2, issues: [
    { severity: 'minor', title: 'nit', detail: '', location: '' },
    { severity: 'critical', title: 'A', detail: '', location: '' },
  ], summary: '' }];
  const nits = splitNitpicks(reviews);
  assert.deepEqual(nits.map((n) => n.title), ['nit']);
});

test('linkIssues attaches file to check and issue id to changedFile', () => {
  const checks = [{ id: 'i1', severity: 'major', title: 'B', detail: '', location: 'src/x.ts:1', kind: 'impl' }];
  const files = { changedFiles: [{ path: 'src/x.ts', status: 'M', issues: [] }], newFiles: [] };
  linkIssues(checks, files);
  assert.equal(checks[0].file, 'src/x.ts');
  assert.deepEqual(files.changedFiles[0].issues, ['i1']);
});

test('assembleResults is deterministic (byte-identical)', () => {
  const input = {
    nameStatus: [{ status: 'A', path: 'a.ts' }, { status: 'M', path: 'b.ts' }],
    numstat: new Map([['a.ts', { added: 2, removed: 0, binary: false }], ['b.ts', { added: 1, removed: 1, binary: false }]]),
    reviews: [{ kind: 'impl', cycle: 1, issues: [{ severity: 'critical', title: 'X', detail: 'd', location: 'b.ts:1' }], summary: '' }],
  };
  const r1 = JSON.stringify(assembleResults(input));
  const r2 = JSON.stringify(assembleResults(input));
  assert.equal(r1, r2);
  const r = assembleResults(input);
  assert.equal(r.summary.blockingIssues, 1);
  assert.equal(r.summary.filesNew, 1);
  assert.equal(r.keyThingsToCheck[0].file, 'b.ts');
});

test('assembleResults adds the latest checklist tally only when a review carries one (spec D7)', () => {
  const base = { nameStatus: [], numstat: new Map() };
  const plain = assembleResults({ ...base, reviews: [{ kind: 'impl', cycle: 1, issues: [], summary: '' }] });
  assert.deepEqual(Object.keys(plain), ['summary', 'newFiles', 'changedFiles', 'keyThingsToCheck', 'nitpicks']);
  const cl1 = [{ id: 'R-qa-1', status: 'unmet' }];
  const cl2 = [{ id: 'R-qa-1', status: 'met' }, { id: 'R-ux-1', status: 'na' }];
  const out = assembleResults({ ...base, reviews: [
    { kind: 'impl', cycle: 1, issues: [], summary: '', checklist: cl1 },
    { kind: 'impl', cycle: 2, issues: [], summary: '', checklist: cl2 }] });
  assert.deepEqual(out.checklist, { met: 1, unmet: 0, na: 1, missing: 0, total: 2, cycle: 2 });
});

test('the diff text of several projects comes apart into the same bytes it was joined from', () => {
  const diff = (body) => `diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1 +1 @@\n${body}\n`;
  const parts = [
    { key: 'web-1234', patch: diff('+# other-5678') },
    { key: 'empty-0000', patch: '' },
    { key: 'api-5678', patch: diff(' # web-1234\n-# web-1234\n+x\u2028# web-1234\n+y\r# web-1234\n+z\r') },
    { key: 'docs-9abc', patch: diff('+last').trimEnd() },
  ];
  const text = joinMemberPatches(parts);
  assert.deepEqual([...splitMemberPatches(text)], parts.map((p) => [p.key, p.patch]));
  assert.equal(joinMemberPatches([...splitMemberPatches(text)].map(([key, patch]) => ({ key, patch }))), text);
  assert.deepEqual([...splitMemberPatches(diff('+one project'))], [], 'the diff of a single project has no such line');
  assert.deepEqual([...splitMemberPatches('')], []);
});

test('a run folder whose results.json is missing or broken has no saved parts, and asking for them never throws', async () => {
  const dir = tmpDir('worca-cc-saved-parts-');
  const parts = () => savedMemberParts(dir, ['api-5678']);
  assert.deepEqual(await parts(), [], 'missing');
  writeFileSync(join(dir, 'results.json'), '{"perProject": {');
  assert.deepEqual(await parts(), [], 'broken');
  const results = { summary: { filesNew: 1 } };
  writeFileSync(join(dir, 'results.json'), JSON.stringify({ perProject: { 'api-5678': results } }));
  assert.deepEqual(await parts(), [{ projectKey: 'api-5678', results: { ...results, carriedOver: true }, patch: null }]);
});
