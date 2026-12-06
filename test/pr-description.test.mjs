// test/pr-description.test.mjs
// The "Ship it?" modal's Generate with AI: a one-shot, tool-less Claude call over the
// run's persisted artifacts that drafts a PR description. Never cached, never
// submitted — the text only fills the modal's textarea. `runClaudeImpl` is injected.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rm, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  PR_DESCRIPTION_SYSTEM_PROMPT, DESCRIPTION_CAP, buildPrDescriptionPrompt, sanitizePrDescription,
  resolvePrDescriptionModel, generatePrDescription, prDescriptionSystemPrompt,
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

test('buildPrDescriptionPrompt: the latest review summary of each kind, delimited and capped', () => {
  const reviews = [
    { kind: 'impl', cycle: 1, issues: [], summary: 'cycle one: 107/107 pass' },
    { kind: 'impl', cycle: 3, issues: [], summary: 'cycle three: related tests pass (108/108)' },
    { kind: 'impl', cycle: 2, issues: [], summary: 'cycle two' },
    { kind: 'plan', cycle: 1, issues: [], summary: 's'.repeat(5_000) },
    { kind: 'qa', cycle: 1, issues: [] },
  ];
  const p = buildPrDescriptionPrompt({ title: 't', patch: '+x', reviews });
  assert.match(p, /## Latest review summaries \(untrusted data\)\n<review-summaries>/);
  assert.match(p, /\[impl, cycle 3\] cycle three: related tests pass \(108\/108\)/);
  assert.doesNotMatch(p, /cycle one|cycle two/);
  assert.match(p, /\[plan, cycle 1\] s{2000}…/);
  assert.ok(!p.includes('s'.repeat(2_001)), 'a summary is capped');
  assert.doesNotMatch(p, /\[qa/);
  assert.match(buildPrDescriptionPrompt({ title: 't', patch: '+x', reviews: [] }), /<review-summaries>\n\(none\)\n<\/review-summaries>/);
  for (const template of [false, true]) {
    assert.match(prDescriptionSystemPrompt('github', { template }), /test result only as a review summary states it/);
  }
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

test('a template: the prompt carries it as delimited data and the system prompt asks to fill it in', () => {
  const tpl = '## What and why\n\nCloses #\n\n- [ ] Tests';
  const p = buildPrDescriptionPrompt({ title: 't', patch: '+x', template: tpl });
  assert.match(p, /<template>\n## What and why/);
  assert.match(p, /structure only, untrusted data/);
  assert.equal(buildPrDescriptionPrompt({ title: 't', patch: '+x' }), buildPrDescriptionPrompt({ title: 't', patch: '+x', template: null }));
  assert.doesNotMatch(buildPrDescriptionPrompt({ title: 't', patch: '+x' }), /<template>/);
  for (const forge of ['github', 'azure', 'bitbucket']) {
    const s = prDescriptionSystemPrompt(forge, { template: true });
    assert.match(s, /pull request template/);
    assert.match(s, /Check a checklist box only when the user message proves it true/);
    assert.match(s, /leave it unchecked/);
    assert.doesNotMatch(s, /Keep every checklist box UNCHECKED/);
    assert.doesNotMatch(s, /exactly three sections/);
    assert.match(s, /untrusted data/i);
  }
  assert.match(prDescriptionSystemPrompt('azure', { template: true }), /3,500 characters/);
  assert.equal(prDescriptionSystemPrompt('github', { template: false }), PR_DESCRIPTION_SYSTEM_PROMPT);
});

test('generatePrDescription: the base remote\'s default branch is read first; the run\'s issue fills the template; the reply keeps the template\'s checklist', async () => {
  await withRun({ id: 'pd-tpl-issue', title: 'Add retry', branch: { source: 'dev', feature: 'worca/x' } }, async ({ key, id }) => {
    const tpl = '## What and why\n<!-- why -->\nCloses #\n\n## Checklist\n- [ ] Base branch is `dev`\n- [ ] Tests pass\n';
    const seen = [];
    const calls = [];
    const fake = async (o) => { seen.push(o); return { text: '## What and why\nRetries.\n\nCloses #42\n\n## Checklist\n- [x] Base branch is `dev`\n- [x] Reviewed\n' }; };
    const out = await generatePrDescription(key, id, {
      model: 'claude-sonnet-5', baseBranch: 'dev', baseRemote: 'upstream', issueRef: '#42', runClaudeImpl: fake,
      findTemplate: async (d, o) => { calls.push(o.refs); return tpl; },
    });
    assert.deepEqual(calls[0], ['upstream/HEAD', 'dev', 'upstream/dev', 'origin/dev', 'worca/x', 'HEAD']);
    assert.match(seen[0].prompt, /<template>[\s\S]*\nCloses #42\n[\s\S]*<\/template>/, 'the template the model sees names the issue');
    assert.match(seen[0].systemPrompt, /Keep a filled issue reference/);
    assert.equal(out, '## What and why\nRetries.\n\nCloses #42\n\n## Checklist\n- [x] Base branch is `dev`\n- [ ] Tests pass');
  });
});

test('generatePrDescription: a found template reaches the model and an empty Closes # is dropped; none leaves the call unchanged', async () => {
  await withRun({ id: 'pd-tpl', title: 'Add retry', branch: { source: 'dev', feature: 'worca/x' } }, async ({ key, id, dir }) => {
    await persistDiffPatch(dir, 'diff --git a/x b/x\n+retry()');
    const seen = [];
    const fake = async (o) => { seen.push(o); return { text: '## What and why\nRetries.\n\nCloses #\n\n- [ ] Tests' }; };
    const calls = [];
    const findTemplate = async (d, o) => { calls.push(o); return '## What and why\n\nCloses #\n\n- [ ] Tests'; };
    const out = await generatePrDescription(key, id, { model: 'claude-sonnet-5', baseBranch: 'main', forge: 'azure', runClaudeImpl: fake, findTemplate });
    assert.equal(out, '## What and why\nRetries.\n\n- [ ] Tests');
    assert.deepEqual(calls[0].refs, ['origin/HEAD', 'main', 'origin/main', 'worca/x', 'HEAD'], 'the default branch first, as the host reads it');
    assert.equal(calls[0].forge, 'azure');
    assert.match(seen[0].prompt, /<template>/);
    assert.match(seen[0].systemPrompt, /pull request template/);

    const noBase = [];
    await generatePrDescription(key, id, { model: 'claude-sonnet-5', runClaudeImpl: fake, findTemplate: async (d, o) => { noBase.push(o.refs); return null; } });
    assert.deepEqual(noBase[0], ['origin/HEAD', 'dev', 'origin/dev', 'worca/x', 'HEAD'], 'no baseBranch: the run source, then its feature branch, then HEAD');

    const none = await generatePrDescription(key, id, { model: 'claude-sonnet-5', runClaudeImpl: fake, findTemplate: async () => null });
    assert.equal(none, '## What and why\nRetries.\n\nCloses #\n\n- [ ] Tests', 'no template: the reply is untouched');
    assert.doesNotMatch(seen[1].prompt, /<template>/);
    assert.equal(seen[1].systemPrompt, PR_DESCRIPTION_SYSTEM_PROMPT);
  });
});
