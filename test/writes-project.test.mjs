// test/writes-project.test.mjs — 07-3 C18.6: does a run write the project? Asked of the run's own manifest, so a
// resumed run answers as it started; and the audit sentence for files changed anyway.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AUTOMATION_TEMPLATES } from '../src/core/automation-templates.mjs';
import { buildGraphManifest } from '../src/shared/graph/manifest.mjs';
import { loadAgentRegistry, DEFAULT_AGENTS_DIR } from '../src/core/agent-registry.mjs';
import { writesProjectOf, nothingChangedOf, notWrittenText, NOT_WRITTEN_PATHS_MAX } from '../src/shared/graph/writes-project.mjs';

const agent = (id, extra = {}) => ({ id, kind: 'agent', key: id, ...extra });
const flow = (id, kind) => ({ id, kind, key: null });
const manifest = (nodes) => ({ version: 2, graph: { nodes, wires: [] } });
const NOT = { writesProject: false };

test('writesProjectOf: false only when every agent cell says false and there is no script cell; true for no manifest, an empty graph, a cell without the key', () => {
  assert.equal(writesProjectOf(manifest([flow('t', 'task'), agent('a', NOT), agent('b', NOT), flow('e', 'end')])), false);
  assert.equal(writesProjectOf(manifest([flow('t', 'task'), agent('a', NOT), agent('b'), flow('e', 'end')])), true, 'one agent without the key writes');
  assert.equal(writesProjectOf(manifest([agent('a', NOT), agent('b', { writesProject: true })])), true);
  assert.equal(writesProjectOf(manifest([agent('a', NOT), { id: 's', kind: 'script', key: 'deckPdf' }])), true, 'a script may write anything');
  assert.equal(writesProjectOf(manifest([flow('t', 'task'), flow('e', 'end')])), true, 'no agent at all');
  assert.equal(writesProjectOf(manifest([])), true, 'an empty graph');
  for (const m of [null, undefined, {}, { graph: null }, { graph: { nodes: 'x' } }, manifest(null)]) assert.equal(writesProjectOf(m), true);
});

test('notWrittenText: one file, three files, and 25 files (\'and 5 more\')', () => {
  assert.equal(NOT_WRITTEN_PATHS_MAX, 20);
  assert.equal(notWrittenText(['src/x.js']),
    'This run\'s steps do not change the project. 1 changed file was left uncommitted: src/x.js');
  assert.equal(notWrittenText(['a.js', 'b/c.md', 'd.txt']),
    'This run\'s steps do not change the project. 3 changed files were left uncommitted: a.js, b/c.md, d.txt');
  const many = Array.from({ length: 25 }, (_, i) => `f${i + 1}.js`);
  assert.equal(notWrittenText(many),
    `This run's steps do not change the project. 25 changed files were left uncommitted: ${many.slice(0, 20).join(', ')} and 5 more`);
  const twenty = many.slice(0, 20);
  assert.equal(notWrittenText(twenty).endsWith('f20.js'), true, 'exactly 20 names no rest');
});

test('nothingChangedOf: positive evidence only, per record kind', () => {
  const code = manifest([agent('a', { progressStage: 'build' })]);
  const base = { manifest: code, workMode: 'git' };
  const dropped = { branchDeleted: { reason: 'unchanged' } };
  assert.equal(nothingChangedOf({ ...base, records: [dropped] }), true, 'a dropped unchanged feature branch');
  assert.equal(nothingChangedOf({ ...base, records: [{ branchKept: true }] }), false, 'a kept branch');
  assert.equal(nothingChangedOf({ ...base, records: [{ baseSha: undefined }] }), false, 'a reused branch');
  const src = (mergeBack) => ({ sameAsSource: true, mergeBack });
  assert.equal(nothingChangedOf({ ...base, records: [src({ merged: true, commits: 0 })] }), true);
  assert.equal(nothingChangedOf({ ...base, records: [src({ merged: true, commits: 3 })] }), false);
  assert.equal(nothingChangedOf({ ...base, records: [src({ merged: false })] }), false, 'a refused merge back');
  const folder = (n) => ({ changes: { counts: { added: n, modified: 0, deleted: 0 } } });
  assert.equal(nothingChangedOf({ manifest: code, workMode: 'folder', records: [folder(0)] }), true);
  assert.equal(nothingChangedOf({ manifest: code, workMode: 'folder', records: [folder(2)] }), false);
  assert.equal(nothingChangedOf({ manifest: code, workMode: 'folder', records: [{}] }), false, 'no listing is not evidence');
  assert.equal(nothingChangedOf({ manifest: code, workMode: 'none', records: [dropped] }), false);
  assert.equal(nothingChangedOf({ ...base, scan: true, records: [dropped] }), false);
  assert.equal(nothingChangedOf({ ...base, records: [] }), false);
  assert.equal(nothingChangedOf({ ...base, records: [dropped, { branchKept: true }] }), false, 'a workspace with one kept branch');
  assert.equal(nothingChangedOf({ ...base, records: [dropped, dropped] }), true);
});

test('nothingChangedOf: a manifest whose agents all say writesProject:false is never unchanged', () => {
  const plan = manifest([agent('a', NOT)]);
  assert.equal(nothingChangedOf({ manifest: plan, workMode: 'git', records: [{ branchDeleted: { reason: 'unchanged' } }] }), false);
});

test('nothingChangedOf: every automation template, with the shipped sidecars, is flagged only when it has a build step', () => {
  const reg = loadAgentRegistry(DEFAULT_AGENTS_DIR, { userAgentsDir: null });
  const dropped = { branchDeleted: { reason: 'unchanged' } };
  const flagged = {};
  for (const [key, tpl] of Object.entries(AUTOMATION_TEMPLATES)) {
    const m = buildGraphManifest(tpl, reg);
    flagged[key] = nothingChangedOf({ manifest: m, workMode: 'git', records: [dropped] });
    const hasBuild = m.graph.nodes.some((n) => n.kind === 'agent' && n.progressStage === 'build');
    assert.equal(flagged[key], hasBuild, key);
  }
  assert.deepEqual(flagged, { rootCause: false, planOnly: false, triage: false, review: false, fix: true, approvedFix: true });
});

test('nothingChangedOf: only a manifest with a build step can be unchanged', () => {
  const rec = [{ branchDeleted: { reason: 'unchanged' } }];
  const run = (m) => nothingChangedOf({ manifest: m, workMode: 'git', records: rec });
  assert.equal(run(manifest([agent('a', { progressStage: 'plan' }), agent('b', { progressStage: 'review' }), agent('c')])), false);
  assert.equal(run(manifest([agent('a', { progressStage: 'plan' }), agent('b', { progressStage: 'build' })])), true);
  assert.equal(run(manifest([agent('a', { progressStage: 'build' }), { id: 's', kind: 'script', key: 'x' }])), true);
  assert.equal(run(manifest([agent('a', { progressStage: 'build', writesProject: false })])), false);
  assert.equal(run(null), false);
});
