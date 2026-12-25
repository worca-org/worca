import { test, after, afterEach, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { checkRows } from './helpers/rows.mjs';
import { agentCtx } from './helpers/graph-run.mjs';
import { AGENTS_DIR, REGISTRY } from './helpers/prompt-ctx.mjs';
import { createAgent } from '../src/core/agent-store.mjs';
import { linkPlugin } from '../src/core/plugin-store.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { runClaude } from '../src/core/claude-runner.mjs';
import { runAgentExecution, _testing } from '../src/core/graph/executor.mjs';
import { memberDefinition, sharedTurnOpts } from '../src/core/engines/session-dispatch.mjs';
import { applyExport } from '../src/core/workflow-export.mjs';
import { createAgentGen } from '../src/core/agent-gen.mjs';
import { renderCommandsSection, renderScriptsSection } from '../src/core/ask/prompt.mjs';
import { builderSystemPrompt, leadSystemPrompt } from '../src/core/design/prompts.mjs';
import { ENGINE_NAMES } from '../src/shared/engine-switch.mjs';
import { COMMENT_RULE, PASS_COMMENT_RULE_ON, withCommentRule } from '../src/core/comment-rule.mjs';

useTempHome(after);
afterEach(() => { _testing.runClaude = null; });

const CODE = { sideEffect: 'code' };
const times = (text, part = COMMENT_RULE) => text.split(part).length - 1;
const agentText = (key) => readFileSync(join(AGENTS_DIR, REGISTRY[key].agentFile), 'utf8');
const repoText = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');

const coder = (key) => ({
  metaVersion: 2, key, agentFile: `${key}.md`, displayName: key, description: 'Writes code', runnerType: 'producer', sideEffect: 'code',
  inputs: [{ id: 'task', type: 'md' }], outputs: [{ id: 'notes', type: 'md', filename: `${key}.md` }],
});

before(async () => {
  await createAgent({ meta: coder('ownCoder'), markdown: 'You write code for one person.' });
  const plugin = tmpDir('comment-rule-plugin-');
  mkdirSync(join(plugin, 'agents'));
  writeFileSync(join(plugin, 'worca-cc-plugin.json'), JSON.stringify({ name: 'coder-plugin', version: '0.1.0', engines: { 'worca-cc-api': '>=3 <4' } }));
  writeFileSync(join(plugin, 'agents', 'pluginCoder.meta.json'), JSON.stringify(coder('pluginCoder')));
  writeFileSync(join(plugin, 'agents', 'pluginCoder.md'), 'You write code for a plugin.');
  await linkPlugin('coder-plugin', plugin);
  const agent = (key) => ({ id: `n_${key}`, kind: 'agent', key, x: 0, y: 0, config: {} });
  const wire = (from, to) => {
    const [a, b] = [from, to].map((end) => { const [node, port] = end.split('.'); return { node: `n_${node}`, port }; });
    return { id: `w_${from}_${to}`.replaceAll('.', '_'), from: a, to: b };
  };
  await writeGraphWorkflow({
    id: 'wf_coders', name: 'Coders', version: 2, domain: 'coding',
    nodes: [{ id: 'n_task', kind: 'task', x: 0, y: 0, config: {} }, ...['ownCoder', 'pluginCoder', 'implementer', 'reviewer'].map(agent),
      { id: 'n_end', kind: 'end', x: 0, y: 0, config: {} }],
    wires: [wire('task.task', 'ownCoder.task'), wire('ownCoder.notes', 'pluginCoder.task'), wire('pluginCoder.notes', 'implementer.plan'),
      wire('pluginCoder.notes', 'reviewer.plan'), wire('implementer.done', 'reviewer.done'), wire('reviewer.review', 'end.result')],
  });
});

test('withCommentRule adds the rule to an agent that edits code, once', async () => {
  const told = withCommentRule('You write code.\n', CODE);
  await checkRows([
    { name: 'after the agent\'s own text', run: () => assert.equal(told, `You write code.\n\n${COMMENT_RULE}`) },
    { name: 'a text that already has it stays as it is', run: () => assert.equal(withCommentRule(told, CODE), told) },
    { name: 'also with Windows line ends', run: () => { const crlf = told.replaceAll('\n', '\r\n'); assert.equal(withCommentRule(crlf, CODE), crlf); } },
    { name: 'an agent\'s own section on comments replaces it', run: () => {
      const own = 'You document code.\n\n## Code comments\n\nWrite a docstring for every function.';
      assert.equal(withCommentRule(own, CODE), own);
    } },
    { name: 'a mention of the section is not the section', run: () => assert.equal(times(withCommentRule('See ## Code comments below.', CODE)), 1) },
    { name: 'an agent that edits no code keeps its text', run: () => {
      for (const meta of [{}, { sideEffect: 'memory' }, null, undefined]) assert.equal(withCommentRule('You review.\n', meta), 'You review.\n');
    } },
    { name: 'an agent without a text stays without one', run: () => {
      for (const body of ['', ' \n', undefined]) assert.equal(withCommentRule(body, CODE), body);
    } },
  ]);
});

test('the rule keeps what the task or the project asks for, and is short enough to send with every code agent', () => {
  assert.match(COMMENT_RULE, /^## Code comments\n/);
  assert.match(COMMENT_RULE, /- what the task asks for, or the project's written rules, linter, doc tool or licence demand;/);
  assert.match(COMMENT_RULE, /The project's own comments are not yours: keep them/);
  assert.ok(Buffer.byteLength(COMMENT_RULE) <= 720, `${Buffer.byteLength(COMMENT_RULE)} bytes`);
});

test('a run tells its code agents the rule once, whoever made them, and tells a reviewer nothing', { timeout: 120000 }, async () => {
  const opening = { ownCoder: 'You write code for one person.', pluginCoder: 'You write code for a plugin.',
    implementer: 'name: worca-cc-implementer', reviewer: 'name: worca-cc-code-reviewer' };
  const told = {};
  _testing.runClaude = (opts) => {
    const who = Object.keys(opening).find((key) => opts.systemPrompt.includes(opening[key]));
    told[who] = `${opts.systemPrompt}\n${opts.prompt}`;
    return runClaude(opts);
  };
  const orch = createOrchestrator({ projectDir: gitDir('comment-rule'), workflowId: 'wf_coders', prompt: 'demo', auto: true, claude: { mock: true } });
  assert.equal((await orch.run()).status, 'done');
  assert.deepEqual(Object.fromEntries(Object.entries(told).map(([role, text]) => [role, times(text)])),
    { ownCoder: 1, pluginCoder: 1, implementer: 1, reviewer: 0 });
});

test('every way to start an implementer carries the rule once', async () => {
  const review = { seq: 1, type: 'md', path: '/abs/review.md' };
  const plan = { seq: 1, type: 'md', path: '/abs/plan.md' };
  const task = { seq: 1, type: 'json', path: '/abs/task.json' };
  const workspace = { description: 'Two services.', projects: [{ projectKey: 'api', projectName: 'API', worktreeDir: '/abs/api', checkpointRef: 'a1' }] };
  const node = agentCtx('implementer').node;
  const ways = {
    'the plan': { bindings: { plan } },
    'fix mode': { bindings: { plan, fix: review }, trigger: { wireIds: [], freshPorts: ['fix'] } },
    'one task of a split plan': { bindings: { plan, task }, slice: { id: 't1' } },
    'a resumed session': { bindings: { plan }, resumeSessionId: 'sess-1' },
    'a workspace': { bindings: { plan }, workspace },
    ...Object.fromEntries(ENGINE_NAMES.map((engine) => [engine, {
      bindings: { plan }, node: { ...node, engine, noSubagents: engine !== 'claude' }, claudeOpts: { mock: true, engine },
    }])),
  };
  const spawns = {};
  let way;
  _testing.runClaude = async (opts) => { spawns[way] = opts; return { text: 'done' }; };
  for (way of Object.keys(ways)) await runAgentExecution(agentCtx('implementer', ways[way]));
  const reviewer = agentCtx('reviewer');
  way = 'reviewer';
  await runAgentExecution(reviewer).catch((e) => assert.match(e.code, /MISSING|VERDICT/));

  await checkRows([
    ...Object.keys(ways).map((name) => ({ name, run: () => {
      assert.equal(times(spawns[name].systemPrompt), 1);
      assert.equal(times(spawns[name].prompt), 0);
    } })),
    { name: 'a member of a grouped session', run: () => {
      const { agentType, definitions } = memberDefinition(spawns['the plan'], { executionId: 'x:n_implementer:1', attempt: 1, label: 'Implementation' });
      assert.equal(times(definitions[agentType].prompt), 1);
    } },
    { name: 'a turn of a shared conversation', run: () => {
      const turn = sharedTurnOpts(spawns['the plan']);
      assert.equal(times(`${turn.systemPrompt}\n${turn.prompt}`), 1);
    } },
    { name: 'not a reviewer', run: () => assert.equal(times(`${spawns.reviewer.systemPrompt}\n${spawns.reviewer.prompt}`), 0) },
  ]);
});

test('an implementer that sends sub-agents to the projects of a workspace passes the rule on to them', async () => {
  const workspace = { description: 'Two services.', projects: [{ projectKey: 'api', projectName: 'API', worktreeDir: '/abs/api', checkpointRef: 'a1' }] };
  const prompts = [];
  _testing.runClaude = async (opts) => { prompts.push(opts.prompt); return { text: 'done' }; };
  const alone = agentCtx('implementer').node;
  await runAgentExecution(agentCtx('implementer', { workspace }));
  await runAgentExecution(agentCtx('implementer', { workspace, node: { ...alone, noSubagents: true } }));
  await runAgentExecution(agentCtx('implementer'));
  assert.deepEqual(prompts.map((p) => times(p, PASS_COMMENT_RULE_ON)), [1, 0, 0]);
  assert.match(PASS_COMMENT_RULE_ON, /`## Code comments`/);
});

test('an exported workflow gives the rule to its code agents, and an agent made from the export has it once', async () => {
  const dest = tmpDir('comment-rule-export-');
  await applyExport({ workflowId: 'wf_coders', destination: 'project', projectDir: dest, onConflict: 'overwrite' });
  const exported = (name) => readFileSync(join(dest, '.claude', 'agents', name), 'utf8');
  assert.equal(times(exported('worca-cc-implementer.md')), 1);
  assert.equal(times(exported('worca-cc-code-reviewer.md')), 0);
  assert.equal(times(withCommentRule(exported('worca-cc-implementer.md'), CODE)), 1);
});

test('this repository\'s copy of the implementer carries the rule word for word', () => {
  assert.equal(times(repoText('.claude/agents/worca-cc-implementer.md')), 1);
});

test('a plan asks for no code comments, and lets the documentation a task asks for through', () => {
  for (const key of ['planner', 'planWriter', 'refiner']) {
    assert.match(agentText(key), /no (code comments|request for a code comment), unless the task or the project's rules ask for documentation in the code/, key);
  }
  for (const key of ['planner', 'planWriter']) assert.match(agentText(key), /then the plan says which, and it goes into the code/, key);
});

test('a reviewer names all needless comments in one minor issue, once, and asks for none', () => {
  for (const text of [agentText('reviewer'), repoText('.claude/agents/worca-cc-code-reviewer.md'), agentText('workspaceReviewer')]) {
    assert.match(text, /ONE `minor`[^\n]*`trivial fix: delete needless comments`[^\n]*never higher, and not again in a later cycle/);
    assert.match(text, /What the task, the project's rules, linter, doc tool or licence demand is not needless/i);
    assert.match(text, /Never ask for a comment to be added, unless the task or the project's written rules demand it/i);
  }
});

test('the chat and the design crew write no comments unless they are asked to, and the page markers stay', () => {
  for (const composer of [false, true]) assert.match(renderScriptsSection({ composer }), /the source \(no comments, unless the user asks for them\)/);
  assert.match(renderCommandsSection(), /add no code comments unless the user asks for them/);
  for (const system of [leadSystemPrompt(), builderSystemPrompt()]) {
    assert.equal(times(system, '- No comments in HTML, CSS or JavaScript, except the `<!--worca:…-->` markers your task names, unless the brief asks for them.'), 1);
  }
});

test('an agent drafted to write docstrings is told to bring its own rule on comments', () => {
  assert.match(createAgentGen({ name: 'Docstring writer' })._fullPrompt(), /Only when comments or docstrings are its job, give the markdown a `## Code comments` section/);
});
