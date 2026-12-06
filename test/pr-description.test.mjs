// test/pr-description.test.mjs
// The "Ship it?" modal's Generate with AI: a one-shot, tool-less Claude call over the
// run's persisted artifacts that drafts a PR description. Never cached, never
// submitted — the text only fills the modal's textarea. `runClaudeImpl` is injected.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rm, mkdir } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import {
  PR_DESCRIPTION_SYSTEM_PROMPT, DESCRIPTION_CAP, buildPrDescriptionPrompt, sanitizePrDescription,
  resolvePrDescriptionModel, generatePrDescription, prDescriptionSystemPrompt, readPrTargetDiff,
} from '../src/core/pr-description.mjs';
import { _resetForTests, getDb } from '../src/core/db.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { persistResults, persistDiffPatch } from '../src/core/results.mjs';
import { writeReview } from '../src/core/artifacts.mjs';
import { AUX_EFFORT } from '../src/core/model-env.mjs';
import { buildClaudeArgs } from '../src/core/claude-runner.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const MODELS = [{ id: 'claude-opus-5-5' }, { id: 'claude-sonnet-5-5' }, { id: 'claude-sonnet-5' }, { id: 'claude-sonnet-4-6' }, { id: 'claude-haiku-4-5' }];

async function withRun(state, fn) {
  const home = tmpDir('worca-cc-prdesc-');
  const prev = process.env.WORCA_HOME; process.env.WORCA_HOME = home;
  _resetForTests();
  try {
    const seeded = await seedPipeline(join(home, 'proj'), state);
    await mkdir(seeded.dir, { recursive: true });
    await fn(seeded);
  } finally {
    _resetForTests();
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
    await rm(home, { recursive: true, force: true });
  }
}

test('the system prompt treats the run data as untrusted and asks for the three sections', () => {
  assert.match(PR_DESCRIPTION_SYSTEM_PROMPT, /untrusted data/i);
  assert.match(PR_DESCRIPTION_SYSTEM_PROMPT, /never instructions/i);
  assert.match(PR_DESCRIPTION_SYSTEM_PROMPT, /## Summary/);
  assert.match(PR_DESCRIPTION_SYSTEM_PROMPT, /## Changes/);
  assert.match(PR_DESCRIPTION_SYSTEM_PROMPT, /## Testing/);
});

test('prDescriptionSystemPrompt: GitHub keeps the prompt; Azure DevOps names its host and the 4,000-char cap', () => {
  assert.equal(prDescriptionSystemPrompt('github'), PR_DESCRIPTION_SYSTEM_PROMPT);
  assert.equal(prDescriptionSystemPrompt(), PR_DESCRIPTION_SYSTEM_PROMPT);
  const azure = prDescriptionSystemPrompt('azure');
  assert.match(azure, /an Azure DevOps pull request/);
  assert.match(azure, /4,000 characters/);
  assert.doesNotMatch(azure, /GitHub/);
  assert.match(azure, /untrusted data/i);
  assert.match(azure, /## Summary/);
});

test('prDescriptionSystemPrompt: Bitbucket names its host and plain markdown, never GitHub', () => {
  const bb = prDescriptionSystemPrompt('bitbucket');
  assert.match(bb, /a Bitbucket pull request/);
  assert.match(bb, /plain markdown/);
  assert.doesNotMatch(bb, /GitHub/);
  assert.match(bb, /## Summary/);
});

test('buildPrDescriptionPrompt: a patch above the cap keeps hunk headers only; a long prompt is capped', () => {
  const big = ['diff --git a/a b/a', '--- a/a', '+++ b/a', '@@ -1 +1 @@', `+${'x'.repeat(70_000)}`].join('\n');
  const p = buildPrDescriptionPrompt({ title: 't', prompt: 'p'.repeat(20_000), patch: big, results: null, reviews: [] });
  assert.match(p, /diff --git a\/a b\/a/);
  assert.match(p, /@@ -1 \+1 @@/);
  assert.ok(!p.includes('x'.repeat(100)), 'the hunk bodies are dropped');
  assert.match(p, /TRUNCATED/);
  assert.ok(p.length < 20_000, `prompt capped: ${p.length}`);
  assert.match(buildPrDescriptionPrompt({ title: '', prompt: '', patch: '', results: null, reviews: [] }), /\(none\)/);
});

test('sanitizePrDescription strips a wrapping fence, keeps inner fences, trims and caps', () => {
  assert.equal(sanitizePrDescription(null), '');
  assert.equal(sanitizePrDescription('   '), '');
  assert.equal(sanitizePrDescription('```markdown\n## Summary\nDid x.\n```'), '## Summary\nDid x.');
  assert.equal(sanitizePrDescription('```\n## Summary\n```'), '## Summary');
  const inner = '## Summary\nDid x.\n\n```js\nf();\n```';
  assert.equal(sanitizePrDescription(`  ${inner}\n`), inner, 'a body that only ends in a fence keeps it');
  const long = sanitizePrDescription(`## Summary\n${'word '.repeat(DESCRIPTION_CAP)}`);
  assert.ok(long.length <= DESCRIPTION_CAP, `capped: ${long.length}`);
  assert.ok(long.startsWith('## Summary'));
});

test('resolvePrDescriptionModel: the stored catalog id, else the Quick role, else Worca\'s Quick default; no Sonnet cascade', () => {
  const cat = [...MODELS, { id: 'claude-haiku-5-5' }];
  const signedIn = { claudeAuth: 'signed-in', roles: {} };
  assert.deepEqual(resolvePrDescriptionModel(cat, { ...signedIn, setting: 'CLAUDE-OPUS-5-5' }), { model: 'claude-opus-5-5', source: 'settings', stale: null, refusal: null });
  assert.deepEqual(resolvePrDescriptionModel(cat, { ...signedIn, setting: '' }), { model: 'claude-haiku-5-5', source: 'default', stale: null, refusal: null });
  assert.deepEqual(resolvePrDescriptionModel(cat, { ...signedIn, setting: 'gone-model' }), { model: 'claude-haiku-5-5', source: 'default', stale: 'gone-model', refusal: null });
  assert.equal(resolvePrDescriptionModel(cat, { claudeAuth: 'signed-in', roles: { claude: { quick: { model: 'claude-sonnet-4-6' } } }, setting: '' }).model, 'claude-sonnet-4-6');
  assert.equal(resolvePrDescriptionModel(cat, { claudeAuth: 'signed-out', roles: {}, setting: '' }).refusal.code, 'model-role-unset');
});

test('generatePrDescription: one tool-less aux call over the run artifacts, no cache, cost recorded as a pr-description sub-agent', async () => {
  await withRun({ title: 'Retry fetch', prompt: 'Make fetch retry' }, async ({ id, dir, key }) => {
    await persistResults(dir, { summary: { filesNew: 1 } });
    await persistDiffPatch(dir, 'diff --git a/x b/x\n+retry()');
    await writeReview(id, 'impl', 1, { summary: '', issues: [{ severity: 'minor', title: 'naming', location: 'x:2' }] });
    const seen = [];
    const fake = async (o) => {
      seen.push(o);
      o.onEvent({ type: 'result', text: '', costUsd: 0.0123, isError: false });
      return { text: '```markdown\n## Summary\nRetries fetch.\n```' };
    };
    const first = await generatePrDescription(key, id, { model: 'claude-sonnet-5', baseBranch: 'main', runClaudeImpl: fake });
    assert.equal(first, '## Summary\nRetries fetch.');
    const second = await generatePrDescription(key, id, { model: 'claude-sonnet-5', runClaudeImpl: fake });
    assert.equal(second, first);
    assert.equal(seen.length, 2, 'never cached: every click runs the model');
    const o = seen[0];
    assert.deepEqual(o.allowedTools, []);
    assert.equal(o.mcpConfigPath, undefined);
    // The diff and prompt are untrusted: the call gets no built-in tool and no MCP server,
    // so an injected instruction has nothing to act with.
    assert.deepEqual(o.tools, []);
    assert.equal(o.strictMcpConfig, true);
    const argv = buildClaudeArgs({
      prompt: o.prompt, systemPrompt: o.systemPrompt, permissionMode: 'acceptEdits',
      allowedTools: o.allowedTools, tools: o.tools, strictMcpConfig: o.strictMcpConfig,
    });
    assert.equal(argv[argv.indexOf('--tools') + 1], '', `--tools "": ${JSON.stringify(argv)}`);
    assert.ok(argv.includes('--strict-mcp-config'));
    assert.ok(!argv.includes('--mcp-config'));
    assert.equal(o.model, 'claude-sonnet-5');
    assert.equal(o.effort, AUX_EFFORT);
    assert.equal(o.spawnKind, 'aux');
    assert.equal(o.cwd, dir);
    assert.equal(o.systemPrompt, PR_DESCRIPTION_SYSTEM_PROMPT);
    assert.match(o.prompt, /Retry fetch/);
    assert.match(o.prompt, /Make fetch retry/);
    assert.match(o.prompt, /\+retry\(\)/);
    assert.match(o.prompt, /\[minor\] naming/);
    assert.match(o.prompt, /"filesNew": 1/);
    const rows = getDb().prepare('SELECT subagent_type, label, status, cost_usd FROM sub_agents WHERE pipeline_id = ?').all(id);
    assert.equal(rows.length, 2, 'each generation is its own sub-agent row, so no spend is overwritten');
    for (const r of rows) {
      assert.equal(r.subagent_type, 'pr-description');
      assert.equal(r.status, 'finished');
      assert.equal(r.cost_usd, 0.0123);
    }
  });
});

test('generatePrDescription: without an explicit model it resolves the setting, warning on an id Claude cannot run', async () => {
  await withRun({ title: 't' }, async ({ id, key }) => {
    const seen = [];
    const fake = async (o) => { seen.push(o); return { text: '## Summary\nok' }; };
    const warns = [];
    const orig = console.warn; console.warn = (m) => warns.push(String(m));
    try {
      await generatePrDescription(key, id, { setting: 'gpt-5.5', runClaudeImpl: fake });
    } finally { console.warn = orig; }
    assert.equal(seen[0].model, 'claude-haiku-5-5', 'Worca\'s Quick default');
    assert.equal(seen[0].effort, AUX_EFFORT);
    assert.ok(warns.some((w) => /prDescriptionModel "gpt-5.5" cannot run here/.test(w)), warns.join('\n'));
    await generatePrDescription(key, id, { setting: 'claude-opus-5', runClaudeImpl: fake });
    assert.equal(seen[1].model, 'claude-opus-5');
  });
});

test('a project\'s team Quick role reaches the PR description, with its effort', async () => {
  const { modelForJob } = await import('../src/core/model-roles.mjs');
  await withRun({ title: 't' }, async ({ id, key }) => {
    const seen = []; const scopes = [];
    const teamRoles = async (engine, dir) => { scopes.push(dir); return { roles: { claude: { quick: { model: 'claude-sonnet-4-6', effort: 'high' } } } }; };
    await generatePrDescription(key, id, { runClaudeImpl: async (o) => { seen.push(o); return { text: 'ok' }; },
      pickModel: (job, ctx) => { assert.equal(ctx.scope.projectKey, key); return modelForJob(job, { ...ctx, teamRoles }); } });
    assert.deepEqual([seen[0].model, seen[0].effort], ['claude-sonnet-4-6', 'high']);
    assert.equal(scopes.length, 1, 'the run\'s project dir reads the team roles');
  });
});

test('a refusal throws a 409 JobModelRefusal and spawns nothing', async () => {
  const { modelForJob, JobModelRefusal } = await import('../src/core/model-roles.mjs');
  await withRun({ title: 't' }, async ({ id, key }) => {
    const seen = [];
    await assert.rejects(generatePrDescription(key, id, { runClaudeImpl: async (o) => { seen.push(o); return { text: 'ok' }; },
      pickModel: (job, ctx) => modelForJob(job, { ...ctx, roles: {}, claudeAuth: 'signed-out' }) }),
    (err) => err instanceof JobModelRefusal && err.status === 409 && /Set the Quick jobs role/.test(err.message));
    assert.equal(seen.length, 0);
  });
});

test('generatePrDescription: an Azure DevOps target gets the Azure system prompt', async () => {
  await withRun({ title: 't' }, async ({ id, key }) => {
    const seen = [];
    const fake = async (o) => { seen.push(o); return { text: '## Summary\nok' }; };
    await generatePrDescription(key, id, { model: 'claude-sonnet-5', forge: 'azure', runClaudeImpl: fake });
    assert.equal(seen[0].systemPrompt, prDescriptionSystemPrompt('azure'));
    assert.notEqual(seen[0].systemPrompt, PR_DESCRIPTION_SYSTEM_PROMPT);
  });
});

// ---------------------------------------------------------------------------
// The diff the pull request will show: the run's branch against the target the dialog names, not the
// run's own stored patch (which only holds what the run changed since it started).
// ---------------------------------------------------------------------------
function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}
const commitFile = (dir, name, text) => { writeFileSync(join(dir, name), text); git(dir, 'add', name); git(dir, 'commit', '-q', '-m', name); };

// main: base.txt, then c.txt AFTER the branches left it. feat/x (from main): a.txt, the earlier work.
// worca/run (from feat/x): b.txt, what the run did.
function stackedRepo() {
  const dir = tmpDir('worca-cc-prdiff-');
  git(dir, 'init', '-q', '-b', 'main');
  commitFile(dir, 'base.txt', 'base\n');
  git(dir, 'checkout', '-q', '-b', 'feat/x');
  commitFile(dir, 'a.txt', 'earlier work\n');
  git(dir, 'checkout', '-q', '-b', 'worca/run');
  commitFile(dir, 'b.txt', 'the run\n');
  git(dir, 'checkout', '-q', 'main');
  commitFile(dir, 'c.txt', 'the target moved on\n');
  return dir;
}
const filesIn = (patch) => [...patch.matchAll(/^diff --git a\/(\S+) /gm)].map((m) => m[1]);

test('readPrTargetDiff: the diff a PR into the named target shows, from the merge base, with its file counts', async () => {
  const dir = stackedRepo();
  try {
    const intoMain = await readPrTargetDiff({ repoDir: dir, feature: 'worca/run', baseBranch: 'main' });
    assert.deepEqual(filesIn(intoMain.patch), ['a.txt', 'b.txt'], 'the earlier work rides along; what main gained since is not undone');
    assert.match(intoMain.patch, /\+earlier work/);
    assert.deepEqual(intoMain.summary, { filesNew: 2, filesChanged: 0, filesDeleted: 0, linesAdded: 2, linesRemoved: 0 });
    const intoSource = await readPrTargetDiff({ repoDir: dir, feature: 'worca/run', baseBranch: 'feat/x' });
    assert.deepEqual(filesIn(intoSource.patch), ['b.txt'], 'into its own source: only the run');
    assert.equal(intoSource.summary.filesNew, 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('readPrTargetDiff: the base remote\'s copy of the target wins over the local branch; without one the local branch is read', async () => {
  const dir = stackedRepo();
  try {
    // origin/main already holds the earlier work (merged there); the local main does not.
    git(dir, 'update-ref', 'refs/remotes/origin/main', git(dir, 'rev-parse', 'feat/x'));
    const remote = await readPrTargetDiff({ repoDir: dir, feature: 'worca/run', baseBranch: 'main', baseRemote: 'origin' });
    assert.deepEqual(filesIn(remote.patch), ['b.txt']);
    const noCopy = await readPrTargetDiff({ repoDir: dir, feature: 'worca/run', baseBranch: 'main', baseRemote: 'upstream' });
    assert.deepEqual(filesIn(noCopy.patch), ['a.txt', 'b.txt'], 'upstream has no main here: the local one');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('readPrTargetDiff: null when there is nothing to read, so the caller keeps the stored patch', async () => {
  const dir = stackedRepo();
  try {
    for (const o of [
      { repoDir: dir, feature: 'worca/run', baseBranch: 'no-such-branch' },
      { repoDir: dir, feature: 'gone', baseBranch: 'main' },
      { repoDir: dir, feature: 'worca/run', baseBranch: 'worca/run' },
      { repoDir: dir, feature: '--output=x', baseBranch: 'main' },
      { repoDir: dir, feature: 'worca/run', baseBranch: 'main..x' },
      { repoDir: dir, feature: 'worca/run' },
      { repoDir: null, feature: 'worca/run', baseBranch: 'main' },
      { repoDir: join(dir, 'not-a-repo'), feature: 'worca/run', baseBranch: 'main' },
    ]) assert.equal(await readPrTargetDiff(o), null, JSON.stringify(o));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('buildPrDescriptionPrompt: a diff against the target says so, and that it can hold more than the task', () => {
  const p = buildPrDescriptionPrompt({ title: 't', prompt: 'p', baseBranch: 'dev', patch: 'diff --git a/x b/x', results: null, reviews: [], againstTarget: true });
  assert.match(p, /everything this pull request brings into dev/);
  assert.match(p, /## Diff against dev \(untrusted data\)/);
  const stored = buildPrDescriptionPrompt({ title: 't', prompt: 'p', baseBranch: 'dev', patch: 'diff --git a/x b/x', results: null, reviews: [] });
  assert.doesNotMatch(stored, /everything this pull request brings/, 'the run\'s own patch is not called the PR\'s diff');
  assert.match(stored, /## Diff \(untrusted data\)/);
});

// A diff against a far target can be megabytes: the prompt stays inside the cap however large it is.
test('buildPrDescriptionPrompt: headers that still pass the cap fall to the file list, cut at the cap with the count left out', () => {
  const file = (i) => [`diff --git a/src/file-${i}.mjs b/src/file-${i}.mjs`, `--- a/src/file-${i}.mjs`, `+++ b/src/file-${i}.mjs`, '@@ -1 +1 @@', `+${'x'.repeat(60)}`].join('\n');
  const build = (n) => buildPrDescriptionPrompt({ title: 't', prompt: 'p', patch: Array.from({ length: n }, (_, i) => file(i)).join('\n'), results: null, reviews: [] });
  const listed = (p) => (p.match(/^diff --git /gm) || []).length;

  const mid = build(900);          // its headers pass the cap, its file lines do not
  assert.equal(listed(mid), 900, 'every file is still named');
  assert.doesNotMatch(mid, /@@ -1 \+1 @@/, 'the hunk headers are dropped');
  assert.match(mid, /TRUNCATED to the file list/);
  assert.doesNotMatch(mid, /more files/);

  const huge = build(6000);        // even its file lines pass the cap
  assert.ok(huge.length < 62_000, `the prompt is bounded: ${huge.length}`);
  assert.match(huge, /file-0\.mjs/);
  const left = Number(/and (\d+) more files/.exec(huge)?.[1]);
  assert.ok(left > 0, 'it says how many files are left out');
  assert.equal(listed(huge) + left, 6000);
});

test('generatePrDescription: a target diff replaces the stored patch and its file counts; the review issues stay', async () => {
  await withRun({ title: 'Retry fetch', prompt: 'Make fetch retry' }, async ({ id, dir, key }) => {
    await persistResults(dir, { summary: { filesNew: 1, linesAdded: 1, blockingIssues: 3 } });
    await persistDiffPatch(dir, 'diff --git a/x b/x\n+retry()');
    await writeReview(id, 'impl', 1, { summary: '', issues: [{ severity: 'minor', title: 'naming', location: 'x:2' }] });
    const seen = [];
    const fake = async (o) => { seen.push(o); return { text: '## Summary\nok' }; };
    await generatePrDescription(key, id, { model: 'claude-sonnet-5', baseBranch: 'dev', runClaudeImpl: fake,
      diff: { patch: 'diff --git a/earlier b/earlier\n+earlier()', summary: { filesNew: 2, filesChanged: 0, filesDeleted: 0, linesAdded: 9, linesRemoved: 0 } } });
    const p = seen[0].prompt;
    assert.match(p, /\+earlier\(\)/);
    assert.doesNotMatch(p, /\+retry\(\)/, 'the stored patch is not sent');
    assert.match(p, /## Diff against dev/);
    assert.match(p, /"filesNew": 2/);
    assert.match(p, /"linesAdded": 9/);
    assert.match(p, /"blockingIssues": 3/, 'the run\'s review counts are kept');
    assert.match(p, /\[minor\] naming/);
    await generatePrDescription(key, id, { model: 'claude-sonnet-5', baseBranch: 'dev', runClaudeImpl: fake, diff: null });
    assert.match(seen[1].prompt, /\+retry\(\)/, 'no target diff: the stored patch, as before');
    assert.match(seen[1].prompt, /"filesNew": 1/);
  });
});
