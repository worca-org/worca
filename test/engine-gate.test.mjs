import { test, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, chmodSync, readFileSync, rmSync, mkdirSync, existsSync, symlinkSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { execSync, execFileSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { runOpts } from '../src/core/phases.mjs';
import { runClaude } from '../src/core/claude-runner.mjs';
import { addGlobalModel, setUtilityModels, setAskModels } from '../src/core/settings.mjs';
import { readPipelineForResume } from '../src/core/artifacts.mjs';
import { ENGINES } from './helpers/engines.mjs';
import { fakeCodex } from './helpers/fake-codex.mjs';
import { mockSpawnLog } from '../src/core/claude-runner.mjs';
import { writableRootsInWorcaHome } from '../src/core/engines/spawn.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { writeCursorProjectFiles } from '../src/core/engines/cursor.mjs';
import { writeProjectFiles, restoreProjectFiles } from '../src/core/engines/project-files.mjs';
import { fakeCursor } from './helpers/fake-cursor.mjs';
import { removeInjectedPaths, writeRunManifest, readRunManifest } from '../src/core/run-manifest.mjs';
import { readGuardrailSet } from '../src/core/guardrail-store.mjs';
import { guardrailsToPermissionRules, gateRules, DEFAULT_GUARDRAILS, GUARDRAIL_PRESETS } from '../src/core/guardrails.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const POSIX = process.platform === 'win32' ? { skip: 'POSIX shell fixtures' } : {};
const dirs = [];
const tmp = () => { const d = tmpDir('worca-gate-'); dirs.push(d); return d; };
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

let prevMock;
beforeEach(() => { prevMock = process.env.WORCA_MOCK; delete process.env.WORCA_MOCK; });
afterEach(() => { if (prevMock === undefined) delete process.env.WORCA_MOCK; else process.env.WORCA_MOCK = prevMock; });

const orch = (claude = {}) => createOrchestrator({ projectDir: '/tmp/gate-proj', guardrailsId: 'permissive', claude: { mock: true, ...claude } });
const withNodes = (o, nodes) => { o.resolved = { nodeCtx: nodes }; return o; };
const RULES = { deny: ['Bash(curl:*)', 'Read(.env*)'] };
const CMD_RULES = { deny: ['Bash(curl:*)', 'Bash(git push)', 'WebSearch'] };

test('an unknown engine fails at construction', () => {
  assert.throws(() => orch({ engine: 'codx' }), /unknown engine "codx"/);
  assert.throws(() => orch({ engine: 'mock' }), /"mock" is not a run engine \(choose one of: claude, codex, copilot, cursor, gemini, goose, opencode, qwen\); the offline mock runs under --mock/);
});

test('claude (the default) passes the gate with nothing to say', () => {
  const o = orch();
  assert.equal(o.claude.engine, 'claude');
  o.guardrailPermissionRules = RULES;
  assert.deepEqual(o._engineGate(), []);
});

test('claude refuses a run model that only another engine runs: left out, every step would run on the CLI\'s default', () => {
  assert.throws(() => withNodes(orch({ model: 'gpt-5.5' }), {})._engineGate(), /^Error: engine claude: model "gpt-5\.5" runs on codex, not on claude/);
});

test('codex: every missing capability is one audit line with its fallback', () => {
  const lines = withNodes(orch({ engine: 'codex' }), {})._engineGate();
  const caps = lines.filter((l) => /^engine codex: no \w+: /.test(l));
  assert.deepEqual(caps.map((l) => l.split(':')[1].trim().split(' ')[1]).sort(), ['allowedTools', 'hookTelemetry', 'turnBudget']);
  assert.ok(caps.every((l) => /^engine codex: no \w+: .{10,}$/.test(l)), caps.join('\n'));
});

test('codex refuses a run whose guardrail set has permission rules it cannot enforce', () => {
  const o = withNodes(orch({ engine: 'codex' }), {});
  o.guardrailPermissionRules = RULES;
  o.guardrailsId = 'strict';
  assert.throws(() => o._engineGate(), /engine codex: guardrail set "strict" has permission rules this engine cannot enforce \(Read\(\.env\*\)\)/);
});

const REACH = 'they catch a command run directly, by full path or in an && chain, but not one with a redirect, a substitution or a variable';

test('codex holds command rules only in part: a set of them needs --allow-unguarded-engine, then runs on them and says how far they reach', () => {
  const o = withNodes(orch({ engine: 'codex' }), {});
  o.guardrailPermissionRules = CMD_RULES;
  o.guardrailsId = 'cmds';
  assert.throws(() => o._engineGate(), new RegExp(`guardrail set "cmds" has command rules this engine holds only in part \\(Bash\\(curl:\\*\\), Bash\\(git push\\)\\): ${REACH.replace(/&/g, '&')}; run it with --guardrails permissive, or pass --allow-unguarded-engine to run it with them as a partial guard`));
  const allowed = withNodes(orch({ engine: 'codex', allowUnguardedEngine: true }), {});
  allowed.guardrailPermissionRules = CMD_RULES;
  allowed.guardrailsId = 'cmds';
  const lines = allowed._engineGate();
  assert.ok(lines.includes('engine codex: deny rules enforced on codex: WebSearch'), lines.join('\n'));
  assert.ok(lines.includes(`engine codex: deny rules held on codex only in part, as command rules: ${REACH} (--allow-unguarded-engine): Bash(curl:*), Bash(git push)`), lines.join('\n'));
  assert.equal(lines.some((l) => /NOT enforced/.test(l)), false);
  const off = withNodes(orch({ engine: 'codex' }), {});
  off.guardrailPermissionRules = { deny: ['Bash', 'WebSearch'] };
  assert.deepEqual(off._engineGate().filter((l) => /deny rules/.test(l)), ['engine codex: deny rules enforced on codex: Bash, WebSearch']);
});

test('codex does not hold WebFetch while its shell or web search can still fetch: the gate asks for consent and the audit says so', () => {
  const o = withNodes(orch({ engine: 'codex' }), {});
  o.guardrailPermissionRules = { deny: ['WebFetch', 'WebSearch'] };
  o.guardrailsId = 'web';
  assert.throws(() => o._engineGate(), /guardrail set "web" has permission rules this engine cannot enforce \(WebFetch\)/);
  const allowed = withNodes(orch({ engine: 'codex', allowUnguardedEngine: true }), {});
  allowed.guardrailPermissionRules = { deny: ['WebFetch', 'WebSearch'] };
  allowed.guardrailsId = 'web';
  const lines = allowed._engineGate();
  assert.ok(lines.includes('engine codex: deny rules enforced on codex: WebSearch'), lines.join('\n'));
  assert.ok(lines.includes('engine codex: guardrail set "web": rules NOT enforced on codex (--allow-unguarded-engine): WebFetch'), lines.join('\n'));
  const off = withNodes(orch({ engine: 'codex' }), {});
  off.guardrailPermissionRules = { deny: ['Bash', 'WebSearch', 'WebFetch'] };
  assert.deepEqual(off._engineGate().filter((l) => /deny rules/.test(l)), ['engine codex: deny rules enforced on codex: Bash, WebSearch, WebFetch']);
});

test('the secret-file floor is never weighed by the gate: a custom set keeps its outcome and its audit lines', () => {
  const o = withNodes(orch({ engine: 'codex' }), {});
  o.guardrailPermissionRules = guardrailsToPermissionRules({ ...DEFAULT_GUARDRAILS, deny: ['Bash', 'WebSearch'] });
  o.guardrailsId = 'custom';
  const lines = o._engineGate();
  assert.deepEqual(lines.filter((l) => /deny rules/.test(l)), ['engine codex: deny rules enforced on codex: Bash, WebSearch']);
  assert.equal(lines.some((l) => /NOT enforced|only in part/.test(l)), false, lines.join('\n'));
  const g = withNodes(orch({ engine: 'gemini' }), {});
  const webFetch = guardrailsToPermissionRules({ ...DEFAULT_GUARDRAILS, deny: ['WebFetch'] });
  assert.equal(g._engineRefusal({ rules: webFetch, guardrailsId: 'custom', nodes: [] }), null);
  const n = withNodes(orch({ engine: 'codex' }), {});
  const normal = guardrailsToPermissionRules(GUARDRAIL_PRESETS.normal);
  assert.equal(n._engineRefusal({ rules: normal, guardrailsId: 'normal', nodes: [] }),
    n._engineRefusal({ rules: gateRules(normal), guardrailsId: 'normal', nodes: [] }));
  assert.ok(n._engineRefusal({ rules: normal, guardrailsId: 'normal', nodes: [] }));
});

test('--allow-unguarded-engine runs it anyway and says so in the audit', () => {
  const o = withNodes(orch({ engine: 'codex', allowUnguardedEngine: true }), {});
  o.guardrailPermissionRules = RULES;
  o.guardrailsId = 'strict';
  const lines = o._engineGate();
  assert.ok(lines.includes('engine codex: guardrail set "strict": rules NOT enforced on codex (--allow-unguarded-engine): Read(.env*)'), lines.join('\n'));
  assert.ok(lines.includes(`engine codex: deny rules held on codex only in part, as command rules: ${REACH} (--allow-unguarded-engine): Bash(curl:*)`));
});

test('codex runs a node that needs MCP tools: it attaches the run\'s servers', () => {
  const o = withNodes(orch({ engine: 'codex' }), { n1: { key: 'manualWebUiTesting', tools: ['Read', 'mcp__plugin_playwright_playwright__browser_click'] } });
  assert.doesNotThrow(() => o._engineGate());
});

test('codex refuses a run while the credential broker is on (it signs in with its own credentials)', () => {
  const prev = process.env.WORCA_BROKER_URL;
  process.env.WORCA_BROKER_URL = 'http://127.0.0.1:9';
  try {
    assert.throws(() => withNodes(orch({ engine: 'codex' }), {})._engineGate(),
      /engine codex: the credential broker is on, and codex signs in with its own credentials, which the broker cannot bill or revoke/);
    assert.deepEqual(withNodes(orch(), {})._engineGate(), [], 'claude runs through the broker');
  } finally {
    if (prev === undefined) delete process.env.WORCA_BROKER_URL; else process.env.WORCA_BROKER_URL = prev;
  }
});

test('codex names each server it cannot attach with its reason: remote, a name it cannot use, or both grouped', () => {
  const o = orch({ engine: 'codex' });
  const HTTP = { type: 'http', url: 'https://mcp.example/' };
  const STDIO = { command: 'node' };
  const refuse = (servers) => o._engineMcpRefusal({ copies: Object.keys(servers).map((name) => ({ name })), servers });
  assert.equal(refuse({ web: HTTP, sse: { type: 'sse', url: 'https://mcp.example/sse' } }),
    'this run attaches MCP servers codex cannot attach: remote, and codex attaches stdio servers only: web, sse');
  assert.equal(refuse({ 'bad.name': STDIO }),
    'this run attaches MCP servers codex cannot attach: a name codex cannot use (only letters, digits, _ and -, at most 64 characters): bad.name');
  assert.equal(refuse({ 'my server': STDIO, web: HTTP, 'x.y': HTTP }),
    'this run attaches MCP servers codex cannot attach: remote, and codex attaches stdio servers only: web, x.y; a name codex cannot use (only letters, digits, _ and -, at most 64 characters): my server',
    'grouped by reason, remote first; a remote server with a bad name is named as remote');
  const dir = tmp();
  const path = join(dir, 'mcp.json');
  writeFileSync(path, JSON.stringify({ mcpServers: { ok: STDIO, 'bad.name': STDIO, web: HTTP, empty: {} } }));
  assert.deepEqual(o._engineMcpWarnings({ mcpConfigPath: path, mcpServerNames: ['ok', 'bad.name', 'web', 'empty'] }), [
    'engine codex: MCP servers not attached on codex: remote, and codex attaches stdio servers only: web; a name codex cannot use (only letters, digits, _ and -, at most 64 characters): bad.name; no command and no url: empty',
  ]);
});

test('codex attaches a registry layer\'s stdio copies and refuses its remote ones; claude and an empty layer pass', async () => {
  const STDIO = { command: process.execPath, args: ['/launch.mjs'] };
  const HTTP = { type: 'http', url: 'https://mcp.example/' };
  const layer = (copies, servers = {}) => async () => ({ result: { copies, servers }, catalog: {} });
  const o = orch({ engine: 'codex' });
  o._resolveMcp = layer([{ name: 'sentry_billing', setName: 'Billing' }, { name: 'jira', setName: 'General' }], { sentry_billing: HTTP, jira: STDIO });
  await assert.rejects(() => o._engineMcpGate(), /engine codex: this run attaches MCP servers codex cannot attach: remote, and codex attaches stdio servers only: sentry_billing$/);
  assert.match(o._engineMcpRefusal({ copies: [{ name: 'pg' }], servers: { pg: HTTP } }), /codex cannot attach: remote, and codex attaches stdio servers only: pg$/);
  assert.equal(o._engineMcpRefusal({ copies: [{ name: 'pg' }], servers: { pg: STDIO } }), null, 'a stdio copy is attached');
  const stdio = orch({ engine: 'codex' });
  stdio._resolveMcp = layer([{ name: 'jira' }], { jira: STDIO });
  await stdio._engineMcpGate();
  const none = orch({ engine: 'codex' });
  none._resolveMcp = layer([]);
  await none._engineMcpGate();
  const claude = orch();
  claude._resolveMcp = layer([{ name: 'sentry_billing' }], { sentry_billing: HTTP });
  await claude._engineMcpGate();
  assert.equal(claude._engineMcpRefusal({ copies: [{ name: 'pg' }], servers: { pg: HTTP } }), null);
});

test('a Claude model routed to a custom endpoint is dropped on codex like any Claude model, not refused', async () => {
  const home = tmp();
  const prev = { HOME: process.env.HOME, ALLOW: process.env.WORCA_TEST_ALLOW_HOME_FALLBACK };
  process.env.HOME = home; process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  try {
    await addGlobalModel({ id: 'gate-onprem', env: { ANTHROPIC_BASE_URL: 'https://p' } });
    const o = withNodes(orch({ engine: 'codex' }), { n1: { key: 'planner', tools: [], model: 'gate-onprem' } });
    const lines = o._engineGate();
    assert.ok(lines.some((l) => /model "gate-onprem" runs on Claude Code; the nodes that name it run on codex's default model/.test(l)), lines.join('\n'));
    assert.equal(o._engineModel('gate-onprem'), undefined);
  } finally {
    process.env.HOME = prev.HOME;
    if (prev.ALLOW === undefined) delete process.env.WORCA_TEST_ALLOW_HOME_FALLBACK; else process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = prev.ALLOW;
  }
});

async function withCatalogHome(fn) {
  const home = tmp();
  const prev = { HOME: process.env.HOME, ALLOW: process.env.WORCA_TEST_ALLOW_HOME_FALLBACK };
  process.env.HOME = home; process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  try { return await fn(home); } finally {
    process.env.HOME = prev.HOME;
    if (prev.ALLOW === undefined) delete process.env.WORCA_TEST_ALLOW_HOME_FALLBACK; else process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = prev.ALLOW;
  }
}
const ENDPOINT = { provider: 'openai', api: 'openai-responses', model: 'qwen3-coder', baseUrl: 'http://127.0.0.1:8000/v1' };

test('a Codex model on its own OpenAI-compatible endpoint runs on codex: not refused, kept on the spawn', async () => {
  await withCatalogHome(async () => {
    await addGlobalModel({ id: 'gate-cx-local', engine: 'codex', upstream: ENDPOINT });
    const o = withNodes(orch({ engine: 'codex', model: 'gate-cx-local' }), { n1: { key: 'planner', tools: [], model: 'gate-cx-local' } });
    const lines = o._engineGate();
    assert.ok(!lines.some((l) => /gate-cx-local/.test(l)), lines.join('\n'));
    assert.equal(o._engineModel('gate-cx-local'), 'gate-cx-local');
  });
});

test('a codex run skips the sign-in only when every Codex model it can name is on an endpoint, helpers included', async () => {
  await withCatalogHome(async () => {
    await addGlobalModel({ id: 'gate-cx-a', engine: 'codex', upstream: ENDPOINT });
    await addGlobalModel({ id: 'gate-cx-b', engine: 'codex', upstream: { ...ENDPOINT, model: 'qwen3-small' } });
    const run = (claude = {}) => createOrchestrator({ projectDir: tmp(), claude: { mock: true, engine: 'codex', ...claude } });
    assert.equal(await run()._codexNeedsSignIn(), true);
    assert.equal(await run({ model: 'gate-cx-a' })._codexNeedsSignIn(), true);
    const jobs = Object.fromEntries(['title', 'overview', 'prDescription', 'memoryDefrag'].map((j) => [j, { model: 'gate-cx-b' }]));
    await setUtilityModels({ codex: jobs });
    assert.equal(await run({ model: 'gate-cx-a' })._codexNeedsSignIn(), false);
    assert.equal(await run({ model: 'claude-sonnet-5' })._codexNeedsSignIn(), true);
    const o = run({ model: 'gate-cx-a' });
    o.state.stepper = { nodes: [{ id: 'n1', model: 'gpt-5.5' }] };
    assert.equal(await o._codexNeedsSignIn(), true);
    const auto = run({ model: 'gate-cx-a' });
    auto.workflowId = 'wf_auto';
    assert.equal(await auto._codexNeedsSignIn(), true);
  });
});

test('a codex run\'s title runs the run\'s model below an empty Quick role: with the other helpers on endpoint slots, no sign-in', async () => {
  await withCatalogHome(async () => {
    await addGlobalModel({ id: 'gate-cx-t', engine: 'codex', upstream: ENDPOINT });
    await setUtilityModels({ codex: Object.fromEntries(['overview', 'prDescription', 'memoryDefrag'].map((j) => [j, { model: 'gate-cx-t' }])) });
    const run = (claude = {}) => createOrchestrator({ projectDir: tmp(), claude: { mock: true, engine: 'codex', ...claude } });
    assert.equal(await run({ model: 'gate-cx-t' })._codexNeedsSignIn(), false, 'the title takes the endpoint run model, not codex\'s default');
    assert.equal(await run()._codexNeedsSignIn(), true, 'no run model: the title runs Worca\'s Codex default, which needs the sign-in');
  });
});

test('a real codex run on endpoint models only checks the binary, not the sign-in', POSIX, async () => {
  await withCatalogHome(async () => {
    await addGlobalModel({ id: 'gate-cx-only', engine: 'codex', upstream: ENDPOINT });
    await setUtilityModels({ codex: Object.fromEntries(['title', 'overview', 'prDescription', 'memoryDefrag'].map((j) => [j, { model: 'gate-cx-only' }])) });
    const dir = tmp();
    const out = join(dir, 'codex-out');
    writeFileSync(out, '#!/bin/sh\necho "Not logged in"\nexit 1\n');
    chmodSync(out, 0o755);
    const real = (claude) => createOrchestrator({ projectDir: dir, claude: { engine: 'codex', bin: out, ...claude } });
    assert.equal(await real({ model: 'gate-cx-only' })._engineChecks(() => true), null);
    await assert.rejects(() => real({ model: 'gpt-5.5' })._engineChecks(() => true), /codex-out is not signed in/);
    await assert.rejects(() => real({ model: 'gate-cx-only', bin: join(dir, 'missing') })._engineChecks(() => true), /cannot run .*missing \(ENOENT\)/);
  });
});

test('a Claude model runs on codex\'s default model: dropped from the spawn, named in the audit', () => {
  const o = withNodes(orch({ engine: 'codex', model: 'claude-opus-5-5' }), {
    n1: { key: 'planner', tools: [], model: 'claude-sonnet-5' },
    n2: { key: 'implementer', tools: [], model: 'gpt-5.6-sol' },
    n3: { key: 'reviewer', tools: [], model: 'sonnet' },
  });
  const dropped = o._engineGate().filter((l) => / runs on Claude Code; /.test(l));
  assert.deepEqual(dropped.map((l) => l.match(/model "([^"]+)"/)[1]), ['claude-opus-5-5', 'claude-sonnet-5', 'sonnet']);
  assert.equal(o._engineModel('claude-sonnet-5'), undefined);
  assert.equal(o._engineModel('sonnet'), undefined);
  assert.equal(o._engineModel('gpt-5.6-sol'), 'gpt-5.6-sol');
  assert.equal(o._engineModel(undefined), undefined);
  assert.equal(orch()._engineModel('claude-sonnet-5'), 'claude-sonnet-5', 'claude keeps its model');
});

test('the night decider runs on the run\'s engine: that engine\'s model kept, another engine\'s dropped, codex\'s default named', async () => {
  const seen = [];
  const decide = async (claude) => {
    const o = createOrchestrator({ projectDir: '/tmp/gate-proj', claude: { mock: false, ...claude },
      nightRunClaude: async (opts) => { seen.push([opts.engine || 'claude', opts.model]); return { text: '{"decisions":[]}' }; } });
    Object.assign(o, { state: { subAgents: [], steps: [] }, _upsertSubAgent: () => {}, _subAgentTransition: () => {},
      _recordCost: () => {}, _nightPlanPaths: async () => [], _runningStepKeys: () => [] });
    await o._nightAnalyze([{ id: 'q1', question: '?', options: ['a', 'b'] }], { kind: 'clarify' });
    return o.state.subAgents[0].runModel;
  };
  assert.equal(await decide({ engine: 'codex', model: 'gpt-5.5' }), 'gpt-5.5');
  assert.equal(await decide({ engine: 'codex', model: 'claude-sonnet-5' }), 'gpt-5.6-sol');
  assert.equal(await decide({ engine: 'claude', model: 'claude-opus-5-5' }), 'claude-opus-5-5');
  assert.equal(await decide({ engine: 'claude', model: 'gpt-5.5' }), 'claude-opus-5-5');
  assert.equal(await decide({ engine: 'codex' }), 'gpt-5.6-sol');
  assert.deepEqual(seen, [['codex', 'gpt-5.5'], ['codex', 'gpt-5.6-sol'], ['claude', 'claude-opus-5-5'], ['claude', 'claude-opus-5-5'], ['codex', 'gpt-5.6-sol']]);
});

test('the run title runs on the run\'s engine, with the run\'s model below an empty role on either engine', async () => {
  const t = (claude) => orch(claude)._titleGenOpts();
  assert.equal((await t({ engine: 'codex', model: 'gpt-5.6-sol' })).engine, 'codex');
  assert.deepEqual([(await t({ engine: 'codex', model: 'gpt-5.6-sol' })).pick.model, (await t({ engine: 'codex', model: 'gpt-5.6-sol' })).pick.source], ['gpt-5.6-sol', 'run-model']);
  assert.equal((await t({ engine: 'codex', model: 'claude-sonnet-5' })).pick.source, 'worca-default', 'a Claude id is not the codex run model');
  assert.equal((await t({ engine: 'claude', model: 'claude-opus-5-5' })).engine, 'claude');
  assert.deepEqual([(await t({ engine: 'claude', model: 'claude-opus-5-5' })).pick.model, (await t({ engine: 'claude', model: 'claude-opus-5-5' })).pick.source], ['claude-opus-5-5', 'run-model']);
  assert.equal((await t({})).pick.source, 'worca-default');
});

test('the node ctx on codex: engine named, fan-out on (codex\'s own spawn_agent, worca\'s investigator role)', () => {
  const o = orch({ engine: 'codex' });
  const c = o._engineNodeOpts({ fanOut: true });
  assert.deepEqual(c, { engine: 'codex', subagents: true, fanOut: true });
  assert.deepEqual(orch()._engineNodeOpts({ fanOut: true }), { engine: 'claude', subagents: true, fanOut: true });
});

test('runOpts forwards the engine to runClaude', () => {
  const opts = runOpts({ projectDir: '/p', claudeOpts: { engine: 'codex' } }, { role: 'r', prompt: 'P', systemPrompt: 'S', allowedTools: [] });
  assert.equal(opts.engine, 'codex');
});

test('runClaude({engine:"codex"}) spawns codex; mock mode still spawns nothing', POSIX, async () => {
  const dir = tmp();
  const bin = join(dir, 'codex');
  const argsOut = join(dir, 'args.json');
  const fixture = new URL('./fixtures/codex/exec-command.jsonl', import.meta.url).pathname;
  writeFileSync(bin, `#!/bin/sh\nnode -e 'require("fs").writeFileSync(${JSON.stringify(argsOut)}, JSON.stringify(process.argv.slice(1)))' -- "$@"\ncat > /dev/null\ncat ${JSON.stringify(fixture)}\n`);
  chmodSync(bin, 0o755);
  const events = [];
  const r = await runClaude({ engine: 'codex', bin, cwd: dir, prompt: 'P', onEvent: (e) => events.push(e) });
  assert.match(r.text, /hello$/);
  assert.equal(JSON.parse(readFileSync(argsOut, 'utf8'))[0], 'exec');
  assert.equal(events[0].sessionId, 'codex:00000000-0000-4000-8000-000000000001');
  const mocked = await runClaude({ engine: 'codex', mock: true, cwd: dir, prompt: 'x\nMOCK_ROLE: gatetest', onEvent: () => {} });
  assert.equal(mocked.exitCode, 0);
});

test('the claude adapter never resumes another engine\'s session', POSIX, async () => {
  const dir = tmp();
  const bin = join(dir, 'claude');
  const argsOut = join(dir, 'args.json');
  writeFileSync(bin, `#!/bin/sh\nnode -e 'require("fs").writeFileSync(${JSON.stringify(argsOut)}, JSON.stringify(process.argv.slice(1)))' -- "$@"\necho '{"type":"result","result":"ok"}'\n`);
  chmodSync(bin, 0o755);
  const events = [];
  await runClaude({ bin, cwd: dir, prompt: 'P', resumeSessionId: 'codex:th-1', onEvent: (e) => events.push(e) });
  assert.equal(JSON.parse(readFileSync(argsOut, 'utf8')).includes('--resume'), false);
  assert.ok(events.some((e) => e.type === 'stderr' && /belongs to another engine/.test(e.text)));
  const cursorEvents = [];
  await runClaude({ bin, cwd: dir, prompt: 'P', resumeSessionId: 'cursor:abc', onEvent: (e) => cursorEvents.push(e) });
  assert.equal(JSON.parse(readFileSync(argsOut, 'utf8')).includes('--resume'), false);
  assert.ok(cursorEvents.some((e) => e.type === 'stderr' && /belongs to another engine/.test(e.text)));
});

test('a listener that throws loses nothing but its own event: the turn starts, and the tool call beside a text still arrives', POSIX, async () => {
  const bin = join(tmp(), 'claude');
  const frame = { type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'Hi' }, { type: 'tool_use', id: 't1', name: 'Read', input: {} }] } };
  writeFileSync(bin, `#!/bin/sh\ncat <<'EOF'\n${JSON.stringify(frame)}\n{"type":"result","result":"ok"}\nEOF\n`, { mode: 0o755 });
  const seen = [];
  const r = await runClaude({ bin, cwd: tmp(), prompt: 'P', resumeSessionId: 'codex:th-1', onEvent: (e) => { seen.push(e.type); throw new Error('listener'); } });
  assert.equal(r.text, 'ok');
  assert.deepEqual(seen, ['stderr', 'text', 'tool', 'result']);
});

test('runOpts names the directories a node writes its outputs to (and reads its bound inputs from)', () => {
  const ctx = {
    projectDir: '/p', claudeOpts: { engine: 'codex' },
    outputs: { plan: { path: '/store/plans/x.md' }, answers: { path: '/pipe/clarify.json' }, done: { path: null } },
    verdict: { path: '/pipe/review.json' },
  };
  const opts = runOpts(ctx, { role: 'r', prompt: 'P', systemPrompt: 'S', allowedTools: [] });
  assert.deepEqual(opts.writableDirs, ['/store/plans', '/pipe']);
  assert.deepEqual(runOpts({ projectDir: '/p', claudeOpts: {} }, { role: 'r', prompt: 'P', systemPrompt: 'S', allowedTools: [] }).writableDirs, []);
  const review = { projectDir: '/p', claudeOpts: {}, pipelineDir: '/pipe', outputs: { review: { kind: 'review', mdPath: '/store/reviews/r.md', jsonPath: '/pipe/r.json' } }, questionsFile: '/pipe/q.json' };
  assert.deepEqual(runOpts(review, { role: 'r', prompt: 'P', systemPrompt: 'S', allowedTools: [] }).writableDirs, ['/store/reviews', '/pipe']);
  const impl = { projectDir: '/p', claudeOpts: { engine: 'copilot' }, pipelineDir: '/pipe', outputs: {}, bindings: { plan: { path: '/store/plans/x.md' }, findings: { mdPath: '/store/reviews/r.md', jsonPath: '/pipe/r.json' } } };
  assert.deepEqual(runOpts(impl, { role: 'r', prompt: 'P', systemPrompt: 'S', allowedTools: [] }).writableDirs, ['/store/plans', '/store/reviews', '/pipe']);
});

test('a codex run\'s own writable roots pass the Worca-home check: they live in the run store and the run\'s folder', async () => {
  const engine = ENGINES[0];
  const dir = tmp();
  execSync('git init -q && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', { cwd: dir });
  const seen = [];
  const look = (ctx) => {
    const o = runOpts(ctx, { role: 'r', prompt: 'P', systemPrompt: 'S', allowedTools: [] });
    seen.push({ cwd: o.cwd, roots: [...(o.addDirs || []), ...o.writableDirs] });
  };
  const runners = {
    producer: async (ctx) => { look(ctx); return { status: 'ok', summary: 'ok' }; },
    verifier: async (ctx) => { look(ctx); return { status: 'ok', issues: [], review: { issues: [] }, summary: '' }; },
  };
  const res = await engine.create({ projectDir: dir, prompt: 'demo', auto: true, guardrailsId: 'permissive', claude: { mock: true, engine: 'codex' }, runners }).run();
  assert.equal(res.status, 'done', res.error);
  assert.ok(seen.length > 1 && seen.some((s) => s.roots.some((r) => r.startsWith(worcaHome()))), JSON.stringify(seen));
  for (const s of seen) assert.deepEqual(writableRootsInWorcaHome(s), [], JSON.stringify(s));
});

test('a codex spawn gets the output dirs as writable roots (its sandbox allows the cwd only)', POSIX, async () => {
  const dir = tmp();
  const bin = join(dir, 'codex');
  const argsOut = join(dir, 'args.json');
  const fixture = new URL('./fixtures/codex/exec-command.jsonl', import.meta.url).pathname;
  writeFileSync(bin, `#!/bin/sh\nnode -e 'require("fs").writeFileSync(${JSON.stringify(argsOut)}, JSON.stringify(process.argv.slice(1)))' -- "$@"\ncat > /dev/null\ncat ${JSON.stringify(fixture)}\n`);
  chmodSync(bin, 0o755);
  await runClaude({ engine: 'codex', bin, cwd: dir, prompt: 'P', addDirs: ['/mem'], writableDirs: ['/store/plans', '/pipe', '/mem'], onEvent: () => {} });
  const args = JSON.parse(readFileSync(argsOut, 'utf8'));
  const added = args.flatMap((a, i) => (a === '--add-dir' ? [args[i + 1]] : []));
  assert.deepEqual(added, ['/mem', '/store/plans', '/pipe']);
});

test('a codex spawn reports its thread as the step session (pause/resume re-attaches it)', POSIX, async () => {
  const dir = tmp();
  const bin = join(dir, 'codex');
  const fixture = new URL('./fixtures/codex/exec-command.jsonl', import.meta.url).pathname;
  writeFileSync(bin, `#!/bin/sh\ncat > /dev/null\ncat ${JSON.stringify(fixture)}\n`);
  chmodSync(bin, 0o755);
  const events = [];
  await runClaude({ engine: 'codex', bin, cwd: dir, prompt: 'P', onEvent: (e) => events.push(e) });
  const stamped = events.filter((e) => e.type === 'session' && !e.init).map((e) => e.sessionId);
  assert.deepEqual(stamped, ['codex:00000000-0000-4000-8000-000000000001']);
});

test('a resume keeps the saved consent; a point without it is refused and stays paused', async () => {
  const engine = ENGINES[0];
  const dir = tmp();
  execSync('git init -q && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', { cwd: dir });
  let hang = true;
  let ref = null;
  const models = [];
  const runners = () => ({
    producer: async (ctx) => {
      models.push(ctx.claudeOpts.model);
      ctx.onEvent({ type: 'session', sessionId: 'codex:t-1' });
      if (hang) {
        hang = false;
        queueMicrotask(() => ref.pause());
        return new Promise((_r, rej) => {
          const onAbort = () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); };
          if (ctx.signal.aborted) onAbort(); else ctx.signal.addEventListener('abort', onAbort, { once: true });
        });
      }
      return { status: 'ok', summary: 'ok' };
    },
    verifier: async () => ({ status: 'ok', issues: [], review: { issues: [] }, summary: '' }),
  });
  const claude = { mock: true, engine: 'codex', model: 'claude-sonnet-5' };
  ref = engine.create({ projectDir: dir, prompt: 'demo', auto: true, guardrailsId: 'normal', claude: { ...claude, allowUnguardedEngine: true }, runners: runners() });
  const first = await ref.run();
  assert.equal(first.status, 'paused');
  const id = ref.state.id;
  assert.equal(models[0], 'gpt-5.6-sol', 'a Claude model never reaches the codex spawn: Worca\'s default for the role does (#1450 D-i)');

  const saved = readPipelineForResume(id);
  assert.deepEqual(saved.resumePoint.claude, { model: 'claude-sonnet-5', engine: 'codex', allowUnguardedEngine: true });

  const bare = { ...saved, resumePoint: { ...saved.resumePoint, claude: { model: 'claude-sonnet-5', engine: 'codex' } } };
  ref = engine.create({ projectDir: dir, auto: true, claude: { mock: true }, runners: runners(), resume: bare });
  const gateNodes = await ref._engineGateNodes(bare.resumePoint);
  assert.ok(gateNodes.length > 0 && gateNodes.every((n) => n.key && Array.isArray(n.tools)), JSON.stringify(gateNodes));
  await assert.rejects(() => ref.resume(), /engine codex: guardrail set "normal" has permission rules this engine cannot enforce/);
  const kept = readPipelineForResume(id);
  assert.equal(kept.row.status, 'paused');
  assert.ok(kept.resumePoint, 'the resume point is kept');

  ref = engine.create({ projectDir: dir, auto: true, claude: { mock: true }, runners: runners(), resume: kept });
  assert.equal(ref.claude.engine, 'codex');
  assert.equal((await ref.resume()).status, 'done');
  assert.ok(models.slice(1).every((m) => m && !m.startsWith('claude-')), `no Claude id reaches a codex spawn: ${models}`);
});

test('the MCP layer refusal runs at run start and before a resume touches the paused run', async () => {
  const engine = ENGINES[0];
  const dir = tmp();
  execSync('git init -q && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', { cwd: dir });
  const withCopies = (o) => { o._resolveMcp = async () => ({ result: { copies: [{ name: 'sentry_billing', setName: 'Billing' }], servers: { sentry_billing: { type: 'http', url: 'https://mcp.example/' } } }, catalog: {} }); return o; };
  const claude = { mock: true, engine: 'codex' };
  const runners = (onProduce) => ({
    producer: async (ctx) => onProduce(ctx),
    verifier: async () => ({ status: 'ok', issues: [], review: { issues: [] }, summary: '' }),
  });
  const ok = () => ({ status: 'ok', summary: 'ok' });
  const refused = await withCopies(engine.create({ projectDir: dir, prompt: 'demo', auto: true, guardrailsId: 'permissive', claude, runners: runners(ok) })).run();
  assert.equal(refused.status, 'error');
  assert.match(refused.error, /engine codex: this run attaches MCP servers codex cannot attach: remote, and codex attaches stdio servers only: sentry_billing/);
  let ref = null;
  ref = engine.create({ projectDir: dir, prompt: 'demo', auto: true, guardrailsId: 'permissive', claude, runners: runners((ctx) => {
    queueMicrotask(() => ref.pause());
    return new Promise((_r, rej) => {
      const onAbort = () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); };
      if (ctx.signal.aborted) onAbort(); else ctx.signal.addEventListener('abort', onAbort, { once: true });
    });
  }) });
  assert.equal((await ref.run()).status, 'paused');
  const saved = readPipelineForResume(ref.state.id);
  await assert.rejects(() => withCopies(engine.create({ projectDir: dir, auto: true, claude, runners: runners(ok), resume: saved })).resume(),
    /engine codex: this run attaches MCP servers codex cannot attach: remote, and codex attaches stdio servers only: sentry_billing/);
  assert.equal(readPipelineForResume(ref.state.id).row.status, 'paused');
});

test("the project's own .claude/settings.json deny rules refuse a codex run too, unless allowed", async () => {
  const dir = tmp();
  execSync('mkdir -p .claude', { cwd: dir });
  writeFileSync(join(dir, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: ['Bash(rm:*)', 'Read(.env)'], allow: ['Bash(ls:*)'] } }));
  const mk = (claude) => withNodes(createOrchestrator({ projectDir: dir, guardrailsId: 'permissive', claude: { mock: true, engine: 'codex', ...claude } }), {});
  const o = mk({});
  o._engineProjectRules = await o._engineChecks(() => true);
  assert.deepEqual(o._engineProjectRules, { deny: ['Bash(rm:*)', 'Read(.env)'] }, 'deny only: allow is never lifted');
  assert.throws(() => o._engineGate(), /the project's \.claude\/settings\.json denies Read\(\.env\), which this engine cannot enforce/);
  assert.equal(await o._engineChecks(() => false), null, 'a set that does not honor project settings reads none');
  const allowed = mk({ allowUnguardedEngine: true });
  allowed._engineProjectRules = await allowed._engineChecks(() => true);
  const lines = allowed._engineGate();
  assert.ok(lines.includes("engine codex: the project's .claude/settings.json deny rules NOT enforced on codex (--allow-unguarded-engine): Read(.env)"), lines.join('\n'));
  assert.ok(lines.includes(`engine codex: deny rules held on codex only in part, as command rules: ${REACH} (--allow-unguarded-engine): Bash(rm:*)`));
});

test("a single-project codex run's project deny rules reach every codex spawn and its rules file; Claude's spawns stay as they were", POSIX, async () => {
  const engine = ENGINES[0];
  const dir = tmp();
  execSync('git init -q -b main && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', { cwd: dir });
  execSync('mkdir -p .claude', { cwd: dir });
  writeFileSync(join(dir, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: ['Bash(git push:*)'] } }));
  const make = (claude) => engine.create({ projectDir: dir, prompt: 'x', auto: true, branch: { source: 'main' }, guardrailsId: 'permissive', claude: { mock: true, ...claude } });
  assert.deepEqual(await make({ engine: 'codex' }).engineStartRefusal(), {
    error: `engine codex: the project's .claude/settings.json denies Bash(git push:*), which this engine holds only in part: ${REACH}; pass --allow-unguarded-engine to run it with them as a partial guard`,
    overridable: true, engines: ['codex'],
  });
  const o = make({ engine: 'codex', allowUnguardedEngine: true });
  const seen = [];
  engine.spyCtx(o, seen);
  assert.equal((await o.run()).status, 'done');
  assert.ok(seen.length >= 3, 'several nodes ran');
  for (const { key, claudeOpts: c } of seen) assert.deepEqual(c.permissionRules, { deny: ['Bash(git push:*)'] }, key);
  const fake = fakeCodex(dir, 'ok');
  await runClaude({ engine: 'codex', bin: fake.bin, cwd: dir, prompt: 'P', permissionRules: seen[0].claudeOpts.permissionRules, onEvent: () => {} });
  assert.match(readFileSync(join(fake.env().CODEX_HOME, 'rules', 'worca.rules'), 'utf8'), /pattern=\["git","push"\], decision="forbidden"/);
  const c = make({});
  const claudeSeen = [];
  engine.spyCtx(c, claudeSeen);
  assert.equal((await c.run()).status, 'done');
  for (const { key, claudeOpts: co } of claudeSeen) assert.equal(co.permissionRules, undefined, key);
});

test("a real (non-mock) codex run checks the engine's binary and sign-in before anything else", POSIX, async () => {
  const dir = tmp();
  const out = join(dir, 'codex-out');
  writeFileSync(out, '#!/bin/sh\necho "Not logged in"\nexit 1\n');
  chmodSync(out, 0o755);
  const real = (bin) => createOrchestrator({ projectDir: dir, claude: { engine: 'codex', bin } });
  await assert.rejects(() => real(out)._engineChecks(() => true), /engine codex: .*codex-out is not signed in; run `codex login`/);
  await assert.rejects(() => real(join(dir, 'missing'))._engineChecks(() => true), /engine codex: cannot run .*missing \(ENOENT\)/);
  assert.equal(await createOrchestrator({ projectDir: dir, claude: { mock: true, engine: 'codex', bin: out } })._engineChecks(() => true), null);
});

test('engineStartRefusal answers before a run exists, and says when the consent would lift it', async () => {
  const dir = tmp();
  const make = (claude, extra = {}) => createOrchestrator({ projectDir: dir, guardrailsId: 'permissive', ...extra, claude: { mock: true, ...claude } });
  assert.equal(await make({}).engineStartRefusal(), null, 'Claude: nothing to check');
  assert.equal(await make({ engine: 'codex' }).engineStartRefusal(), null, 'the Permissive set has no rules');

  const strict = make({ engine: 'codex' }, { guardrailsId: 'normal' });
  assert.deepEqual(await strict.engineStartRefusal(), {
    error: 'engine codex: guardrail set "normal" has permission rules this engine cannot enforce (Read(.env*), Edit(.env*), Read(*.pem) (+32 more)): run it with --guardrails permissive, or pass --allow-unguarded-engine to run it without them',
    overridable: true, engines: ['codex'],
  });
  assert.equal(await make({ engine: 'codex', allowUnguardedEngine: true }, { guardrailsId: 'normal' }).engineStartRefusal(), null);
  const secure = await make({ engine: 'codex' }, { guardrailsId: 'secure' }).engineStartRefusal();
  assert.equal(secure.overridable, true);
  assert.match(secure.error, /guardrail set "secure" has permission rules this engine cannot enforce/);
  assert.equal(await make({ engine: 'codex', allowUnguardedEngine: true }, { guardrailsId: 'secure' }).engineStartRefusal(), null);

  const prev = process.env.WORCA_BROKER_URL;
  process.env.WORCA_BROKER_URL = 'http://127.0.0.1:9';
  try {
    const r = await strict.engineStartRefusal();
    assert.equal(r.overridable, false, 'the consent cannot lift the broker refusal');
    assert.match(r.error, /^engine codex: the credential broker is on/);
  } finally {
    if (prev === undefined) delete process.env.WORCA_BROKER_URL; else process.env.WORCA_BROKER_URL = prev;
  }
});

test('engineStartRefusal reports an MCP registry layer as not liftable', async () => {
  const HTTP = { type: 'http', url: 'https://mcp.example/' };
  const layer = (copies) => async () => ({ result: { copies, servers: Object.fromEntries(copies.map((c) => [c.name, HTTP])) }, catalog: {} });
  const o = createOrchestrator({ projectDir: tmp(), claude: { mock: true, engine: 'codex', allowUnguardedEngine: true } });
  o._resolveMcp = layer([{ name: 'sentry_billing', setName: 'Billing' }]);
  assert.deepEqual(await o.engineStartRefusal(), {
    error: 'engine codex: this run attaches MCP servers codex cannot attach: remote, and codex attaches stdio servers only: sentry_billing',
    overridable: false, engines: ['codex'],
  });
  const both = createOrchestrator({ projectDir: tmp(), guardrailsId: 'normal', claude: { mock: true, engine: 'codex' } });
  both._resolveMcp = layer([{ name: 'pg' }]);
  const r = await both.engineStartRefusal();
  assert.equal(r.overridable, false);
  assert.match(r.error, /codex cannot attach: remote, and codex attaches stdio servers only: pg$/);
});

test('engineStartRefusal sees the Team set\'s copies before the run resolves its policy (from the policy cache)', async () => {
  const HTTP = { type: 'http', url: 'https://mcp.example/' };
  const team = { home: 'acme/platform', required: [{ name: 'github', type: 'http', url: 'https://gh.example.com/mcp' }] };
  const o = createOrchestrator({ projectDir: tmp(), claude: { mock: true, engine: 'codex' } });
  let asked = null;
  o._cachedTeam = async () => team;
  o._resolveMcp = async (_taken, opts) => {
    asked = opts;
    return opts?.team ? { result: { copies: [{ name: 'github', setName: 'Team' }], servers: { github: HTTP } }, catalog: {} } : { result: { copies: [], servers: {} }, catalog: {} };
  };
  assert.deepEqual(await o.engineStartRefusal(), {
    error: 'engine codex: this run attaches MCP servers codex cannot attach: remote, and codex attaches stdio servers only: github',
    overridable: false, engines: ['codex'],
  });
  assert.deepEqual(asked, { team }, 'the cached Team set reaches the early look');
  o.policyRun = { home: 'acme/platform', fields: {}, deviations: [] };
  await o.engineStartRefusal();
  assert.deepEqual(asked, { team: undefined }, 'a resolved policy is the run\'s own');
});

test('engineStartRefusal reports a failed preflight as not liftable', POSIX, async () => {
  const dir = tmp();
  const bin = join(dir, 'codex-out');
  writeFileSync(bin, '#!/bin/sh\necho "Not logged in"\nexit 1\n');
  chmodSync(bin, 0o755);
  const r = await createOrchestrator({ projectDir: dir, claude: { engine: 'codex', bin } }).engineStartRefusal();
  assert.equal(r.overridable, false);
  assert.match(r.error, /^engine codex: .*codex-out is not signed in/);
});

test('an opencode run refuses when a spawn names no model, and checks credentials in the env its agent gets', POSIX, async () => {
  const dir = tmp();
  const bin = join(dir, 'opencode');
  writeFileSync(bin, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo 1.18.23; exit 0; fi\n' +
    'if [ -n "$ANTHROPIC_API_KEY" ]; then echo "0 credentials"; echo "1 environment variables"; else echo "0 credentials"; echo "0 environment variables"; fi\n');
  chmodSync(bin, 0o755);
  const keep = { key: process.env.ANTHROPIC_API_KEY, optIn: process.env.WORCA_OPENCODE_ALLOW_DEFAULT_MODEL };
  process.env.ANTHROPIC_API_KEY = 'worca-only';
  delete process.env.WORCA_OPENCODE_ALLOW_DEFAULT_MODEL;
  try {
    const r = await createOrchestrator({ projectDir: dir, guardrailsId: 'permissive', claude: { engine: 'opencode', bin } }).engineStartRefusal();
    assert.equal(r.overridable, false);
    assert.match(r.error, /^engine opencode: .*names no model: .*OpenCode Zen/);
    const named = createOrchestrator({ projectDir: dir, guardrailsId: 'permissive', claude: { engine: 'opencode', bin, model: 'anthropic/claude-sonnet-4-5' } });
    assert.equal(await named._opencodeOnDefaultModel(), false);
    assert.equal(await named.engineStartRefusal(), null);
    const logs = [];
    named.on('log', (l) => logs.push(l));
    await named._engineChecks(() => true, { guardrails: { envScrub: true, envAllowlist: [] } });
    assert.ok(logs.some((l) => /no provider credentials in the agent's environment/.test(l.text)), JSON.stringify(logs));
  } finally {
    if (keep.key === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = keep.key;
    if (keep.optIn !== undefined) process.env.WORCA_OPENCODE_ALLOW_DEFAULT_MODEL = keep.optIn;
  }
});

test('an opencode run whose models cannot be told counts as one that names none: OpenCode could pick a free model for the person\'s code', async () => {
  const o = orch({ engine: 'opencode', model: 'anthropic/claude-sonnet-4-5' });
  assert.equal(await o._opencodeOnDefaultModel(), false);
  o._engineSpawnModels = async () => { throw new Error('EMFILE: settings.json'); };
  assert.equal(await o._opencodeOnDefaultModel(), true);
});

test('engineStartRefusal logs nothing: a preflight warning is left to run()', POSIX, async () => {
  const dir = tmp();
  const bin = join(dir, 'codex-vague');
  writeFileSync(bin, '#!/bin/sh\necho "hmm"\nexit 0\n');
  chmodSync(bin, 0o755);
  const o = createOrchestrator({ projectDir: dir, guardrailsId: 'permissive', claude: { engine: 'codex', bin } });
  const logs = [];
  o.on('log', (l) => logs.push(l));
  assert.equal(await o.engineStartRefusal(), null);
  assert.deepEqual(logs, [], JSON.stringify(logs));
  await o._engineChecks(() => true);
  assert.ok(logs.some((l) => /could not tell whether .*codex-vague is signed in/.test(l.text)), JSON.stringify(logs));
});

test('engineStartRefusal leaves an unexpected error to run()', async () => {
  const o = createOrchestrator({ projectDir: tmp(), claude: { mock: true, engine: 'codex' } });
  o._resolveMcp = async () => { throw new Error('registry store unreadable'); };
  assert.equal(await o.engineStartRefusal(), null, 'no early answer; run() reports it on the run');
});

test('a legacy workspace node may write every member worktree; a detached one has them under its cwd', () => {
  const workspace = { projects: [{ projectKey: 'a', worktreeDir: '/repo-a/.worca-cc/worktrees/p1' }, { projectKey: 'b', worktreeDir: '/repo-b/.worca-cc/worktrees/p1' }] };
  const base = { projectDir: '/repo-a/.worca-cc/worktrees/p1', claudeOpts: { engine: 'codex' }, pipelineDir: '/pipe', workspace };
  const legacy = runOpts({ ...base, runRoot: null }, { role: 'r', prompt: 'P', systemPrompt: 'S', allowedTools: [] });
  assert.deepEqual(legacy.writableDirs, ['/pipe', '/repo-a/.worca-cc/worktrees/p1', '/repo-b/.worca-cc/worktrees/p1']);
  const detached = runOpts({ ...base, runRoot: '/runs/p1', projectDir: '/runs/p1' }, { role: 'r', prompt: 'P', systemPrompt: 'S', allowedTools: [] });
  assert.deepEqual(detached.writableDirs, ['/pipe', '/runs/p1/.scratch']);
});

test('a codex catalog id is not a Claude model: kept on codex, dropped on Claude and for the Claude-only calls', () => {
  assert.equal(orch({ engine: 'codex' })._engineModel('gpt-5.6-sol'), 'gpt-5.6-sol');
  assert.equal(orch()._engineModel('gpt-5.6-sol'), undefined, 'Claude never gets a codex id');
  assert.equal(orch({ model: 'gpt-5.6-sol' })._claudeCallModel(), null);
  const lines = withNodes(orch({ engine: 'codex', model: 'gpt-5.6-sol' }), { n1: { key: 'planner', tools: [], model: 'gpt-5.5' } })._engineGate();
  assert.equal(lines.filter((l) => / runs on Claude Code; /.test(l)).length, 0, 'codex ids are not named as Claude models');
});

test('a node keeps its model only on the engine that owns it; a dropped model takes its effort along', () => {
  const codexRun = orch({ engine: 'codex', model: 'gpt-5.6-sol' });
  assert.deepEqual(codexRun._nodeModelPair({ model: 'claude-opus-5-5', effort: 'max' }), { model: 'gpt-5.6-sol', effort: undefined });
  assert.deepEqual(codexRun._nodeModelPair({ model: 'gpt-5.5', effort: 'low' }), { model: 'gpt-5.5', effort: 'low' });
  assert.deepEqual(orch({ engine: 'codex' })._nodeModelPair({ model: 'claude-opus-5-5', effort: 'max' }), { model: 'gpt-6.2-sol', effort: undefined, source: 'worca-default' },
    'a dropped node model falls to Worca\'s default for the role (#1450 D-i), never to the CLI default');
  const claudeRun = orch({ model: 'claude-opus-5-5' });
  assert.deepEqual(claudeRun._nodeModelPair({ model: 'gpt-5.5', effort: 'low' }), { model: 'claude-opus-5-5', effort: undefined });
  assert.deepEqual(claudeRun._nodeModelPair({ effort: 'high' }), { model: 'claude-opus-5-5', effort: 'high' }, 'an effort without a node model rides the run model, as before');
  assert.deepEqual(claudeRun._nodeModelPair({ model: 'claude-sonnet-5', effort: 'xhigh' }), { model: 'claude-sonnet-5', effort: 'xhigh' });
  assert.deepEqual(orch()._nodeModelPair({ model: 'my-proxy-model', effort: 'high' }), { model: 'my-proxy-model', effort: 'high' }, 'an id no catalog knows is never dropped on Claude');
});

test('runClaude forwards sandbox: a read-only codex spawn gets no writable dir', POSIX, async () => {
  const dir = tmp();
  const codex = fakeCodex(dir, 'ok');
  await runClaude({ engine: 'codex', bin: codex.bin, cwd: dir, prompt: 'P', sandbox: 'read-only', addDirs: ['/mem'], writableDirs: ['/pipe'], onEvent: () => {} });
  const args = codex.args();
  assert.deepEqual(args.slice(args.indexOf('--sandbox'), args.indexOf('--sandbox') + 2), ['--sandbox', 'read-only']);
  assert.equal(args.includes('--add-dir'), false);
});

test('the mock records the engine, sandbox and model of every spawn', async () => {
  const dir = tmp();
  await runClaude({ engine: 'codex', mock: true, cwd: dir, prompt: 'x\nMOCK_ROLE: gatetest', sandbox: 'read-only', model: 'gpt-5.5', onEvent: () => {} });
  assert.deepEqual(mockSpawnLog.at(-1), { engine: 'codex', sandbox: 'read-only', model: 'gpt-5.5' });
  await runClaude({ mock: true, cwd: dir, prompt: 'x\nMOCK_ROLE: gatetest', onEvent: () => {} });
  assert.deepEqual(mockSpawnLog.at(-1), { engine: 'claude', sandbox: null, model: null });
});

const NORMAL_RULES = async () => guardrailsToPermissionRules((await readGuardrailSet('normal')).settings);

test('cursor: Permissive passes, one audit line per missing capability', () => {
  const lines = withNodes(orch({ engine: 'cursor' }), {})._engineGate();
  const caps = lines.filter((l) => /^engine cursor: no \w+: /.test(l));
  assert.deepEqual(caps.map((l) => l.split(':')[1].trim().split(' ')[1]).sort(),
    ['allowedTools', 'cost', 'effort', 'hookTelemetry', 'skills', 'subagentSystemPrompt', 'subagents', 'systemPromptFlag', 'turnBudget']);
  assert.ok(lines.includes('engine cursor: no cost: cost cells stay blank and totals stay 0 (cost unknown, not free)'), lines.join('\n'));
});

test('cursor holds every rule only in part: the Normal set needs --allow-unguarded-engine, then says what it holds', async () => {
  const rules = await NORMAL_RULES();
  const o = withNodes(orch({ engine: 'cursor' }), {});
  o.guardrailPermissionRules = rules;
  o.guardrailsId = 'normal';
  assert.throws(() => o._engineGate(), (err) => /holds only in part|cannot enforce/.test(err.message));
  const allowed = withNodes(orch({ engine: 'cursor', allowUnguardedEngine: true }), {});
  allowed.guardrailPermissionRules = rules;
  allowed.guardrailsId = 'normal';
  const lines = allowed._engineGate();
  assert.ok(lines.some((l) => l.startsWith('engine cursor: deny rules held on cursor only in part, as permission-file rules: worca writes them to .cursor/cli.json')), lines.join('\n'));
  assert.ok(lines.some((l) => /^engine cursor: guardrail set "normal": rules NOT enforced on cursor .*Bash\(git push\)/.test(l)), lines.join('\n'));
});

test('engineStartRefusal: a cursor refusal is liftable by the consent', async () => {
  const r = await createOrchestrator({ projectDir: tmp(), guardrailsId: 'normal', claude: { mock: true, engine: 'cursor' } }).engineStartRefusal();
  assert.equal(r.overridable, true);
  assert.match(r.error, /holds only in part|cannot enforce/);
});

test('cursor: a pipeline or total cost limit says it cannot count Cursor\'s spend; codex says nothing new', async () => {
  await withCatalogHome(async (home) => {
    mkdirSync(join(home, '.worca-cc'), { recursive: true });
    writeFileSync(join(home, '.worca-cc', 'settings.json'), JSON.stringify({ pipelineCostLimitUsd: 5, totalCostLimitUsd: 50 }));
    const lines = withNodes(orch({ engine: 'cursor' }), {})._engineGate();
    assert.ok(lines.includes("engine cursor: the pipeline cost limit cannot count cursor's spend (cost unknown)"), lines.join('\n'));
    assert.ok(lines.includes("engine cursor: the total cost limit cannot count cursor's spend (cost unknown)"), lines.join('\n'));
    assert.equal(withNodes(orch({ engine: 'codex' }), {})._engineGate().some((l) => /cost limit/.test(l)), false);
    writeFileSync(join(home, '.worca-cc', 'settings.json'), '{}');
    const team = withNodes(orch({ engine: 'cursor' }), {});
    team.policyRun = { fields: { 'cost.pipelineLimitUsd': { kind: 'soft', value: 3 }, 'cost.totalLimitUsd': { kind: 'soft', value: 30 } } };
    const t = team._engineGate();
    assert.ok(t.includes("engine cursor: the pipeline cost limit cannot count cursor's spend (cost unknown)"), t.join('\n'));
    assert.ok(t.includes("engine cursor: the total cost limit cannot count cursor's spend (cost unknown)"), t.join('\n'));
    assert.equal(withNodes(orch({ engine: 'cursor' }), {})._engineGate().some((l) => /cost limit/.test(l)), false, 'no cap, no line');
  });
});

test('engineStartRefusal: a signed-out cursor-agent is not liftable', POSIX, async () => {
  const prevKey = process.env.CURSOR_API_KEY;
  delete process.env.CURSOR_API_KEY;
  try {
    const fake = fakeCursor(tmp(), 'x', { statusText: 'Not logged in', statusExit: 1 });
    const r = await createOrchestrator({ projectDir: tmp(), claude: { engine: 'cursor', bin: fake.bin } }).engineStartRefusal();
    assert.equal(r.overridable, false);
    assert.match(r.error, /not signed in/);
  } finally {
    if (prevKey !== undefined) process.env.CURSOR_API_KEY = prevKey;
  }
});

test('goose: Permissive passes, one audit line per missing capability; cost is reported', () => {
  const lines = withNodes(orch({ engine: 'goose' }), {})._engineGate();
  const caps = lines.filter((l) => /^engine goose: no \w+: /.test(l));
  assert.deepEqual(caps.map((l) => l.split(':')[1].trim().split(' ')[1]).sort(),
    ['allowedTools', 'hookTelemetry', 'permissionRules', 'skills', 'subagentSystemPrompt', 'subagents', 'turnBudget']);
});

test('goose holds no rule: the Normal set needs --allow-unguarded-engine, then says none is enforced', async () => {
  const rules = await NORMAL_RULES();
  const o = withNodes(orch({ engine: 'goose' }), {});
  o.guardrailPermissionRules = rules;
  o.guardrailsId = 'normal';
  assert.throws(() => o._engineGate(), /cannot enforce/);
  const allowed = withNodes(orch({ engine: 'goose', allowUnguardedEngine: true }), {});
  allowed.guardrailPermissionRules = rules;
  allowed.guardrailsId = 'normal';
  assert.ok(allowed._engineGate().includes('engine goose: guardrail set "normal": permission rules NOT enforced on goose (--allow-unguarded-engine)'));
});

test('engineStartRefusal: a missing goose binary is not liftable', POSIX, async () => {
  const r = await createOrchestrator({ projectDir: tmp(), claude: { engine: 'goose', bin: join(tmp(), 'no-goose') } }).engineStartRefusal();
  assert.equal(r.overridable, false);
  assert.match(r.error, /WORCA_GOOSE_BIN/);
});

test('a result with no cost warns on a reporting engine, not on cursor; a per-Mtok model warns on any engine', async () => {
  await withCatalogHome(async () => {
    await addGlobalModel({ id: 'gate-priced', cost: { perMtok: { input: 1, output: 2 } } });
    const warns = (engine, model = null) => {
      const o = createOrchestrator({ projectDir: tmp(), claude: { engine } });
      const logs = [];
      o.on('log', (l) => { if (l.level === 'warn') logs.push(String(l.text)); });
      o._onResultEvent('implementer', { type: 'result', text: 'ok', isError: false }, { stepKey: 's1', model });
      return logs;
    };
    assert.ok(warns('codex').some((t) => /result event carried no cost estimate/.test(t)));
    assert.equal(warns('cursor').some((t) => /no cost estimate/.test(t)), false);
    assert.ok(warns('cursor', 'gate-priced').some((t) => /priced per-Mtok but the result carried no token usage/.test(t)));
  });
});

test('opencode: Permissive passes, one audit line per missing capability; cost is reported', () => {
  const lines = withNodes(orch({ engine: 'opencode' }), {})._engineGate();
  const caps = lines.filter((l) => /^engine opencode: no \w+: /.test(l));
  assert.deepEqual(caps.map((l) => l.split(':')[1].trim().split(' ')[1]).sort(), ['allowedTools', 'hookTelemetry']);
});

test('opencode: the Normal set holds in part — it needs --allow-unguarded-engine, then names its permission rules', async () => {
  const rules = await NORMAL_RULES();
  const o = withNodes(orch({ engine: 'opencode' }), {});
  o.guardrailPermissionRules = rules;
  o.guardrailsId = 'normal';
  assert.throws(() => o._engineGate(), (err) => /holds only in part/.test(err.message) && /permission rules/.test(err.message));
  const allowed = withNodes(orch({ engine: 'opencode', allowUnguardedEngine: true }), {});
  allowed.guardrailPermissionRules = rules;
  allowed.guardrailsId = 'normal';
  const lines = allowed._engineGate();
  assert.ok(lines.some((l) => l.startsWith('engine opencode: deny rules held on opencode only in part, as permission rules: command rules match each command')), lines.join('\n'));
  assert.equal(lines.some((l) => /NOT enforced on opencode/.test(l)), false, 'every Normal rule reaches OpenCode');
});

test('engineStartRefusal: a missing opencode binary is not liftable', POSIX, async () => {
  const r = await createOrchestrator({ projectDir: tmp(), claude: { engine: 'opencode', bin: join(tmp(), 'no-opencode') } }).engineStartRefusal();
  assert.equal(r.overridable, false);
  assert.match(r.error, /WORCA_OPENCODE_BIN/);
});

test('an opencode run with no model auto-names worca\'s default OpenCode model: the ask slot first, else the ONLY opencode-capable catalog row, never OpenCode Zen, never one of several', async () => {
  await withCatalogHome(async () => {
    await addGlobalModel({ id: 'opencode/zen-free', engine: 'opencode' });
    await addGlobalModel({ id: 'anthropic/claude-sonnet-4-5', engine: 'opencode' });
    const mk = () => createOrchestrator({ projectDir: '/tmp/gate-proj', guardrailsId: 'permissive', claude: { engine: 'opencode', mock: true } });
    const viaCatalog = mk();
    assert.equal(await viaCatalog._ensureOpencodeDefaultModel(), 'anthropic/claude-sonnet-4-5', 'never the first-row Zen model');
    assert.equal(viaCatalog.claude.model, 'anthropic/claude-sonnet-4-5');
    assert.equal(await viaCatalog._opencodeOnDefaultModel(), false);
    await addGlobalModel({ id: 'openai/gpt-5.5-mini', engine: 'opencode' });
    const several = mk();
    const logged = [];
    several._log = (_who, level, text) => logged.push([level, text]);
    assert.equal(await several._ensureOpencodeDefaultModel(), null);
    assert.ok(!several.claude.model, 'no model was named');
    assert.equal(await several._opencodeOnDefaultModel(), true);
    assert.ok(logged.some(([level, text]) => level === 'warn' && /2 OpenCode models/.test(text) && /anthropic\/claude-sonnet-4-5/.test(text) && /openai\/gpt-5\.5-mini/.test(text)), JSON.stringify(logged));
    await setAskModels({ opencode: { model: 'openai/gpt-5.5-mini' } });
    const viaAsk = mk();
    assert.equal(await viaAsk._ensureOpencodeDefaultModel(), 'openai/gpt-5.5-mini');
    assert.equal(await viaAsk._ensureOpencodeDefaultModel(), null, 'already named: nothing left to resolve');
    assert.equal(viaAsk.claude.model, 'openai/gpt-5.5-mini');
    assert.equal(await viaAsk._opencodeOnDefaultModel(), false);
    await setAskModels({ opencode: { model: 'opencode/zen-free' } });
    const zenSlot = mk();
    assert.equal(await zenSlot._ensureOpencodeDefaultModel(), null);
    assert.ok(!zenSlot.claude.model);
    const named = mk();
    named.claude.model = 'anthropic/claude-sonnet-4-5';
    assert.equal(await named._ensureOpencodeDefaultModel(), null);
    assert.equal(named.claude.model, 'anthropic/claude-sonnet-4-5');
  });
});

test('the run window lets an opencode run start with no model when worca can name one (engineStartRefusal passes), on the same orchestrator that then runs', POSIX, async () => {
  await withCatalogHome(async () => {
    await addGlobalModel({ id: 'anthropic/claude-sonnet-4-5', engine: 'opencode' });
    const dir = tmp();
    const bin = join(dir, 'opencode');
    writeFileSync(bin, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo 1.18.23; exit 0; fi\n' +
      'if [ -n "$ANTHROPIC_API_KEY" ]; then echo "0 credentials"; echo "1 environment variables"; else echo "0 credentials"; echo "0 environment variables"; fi\n');
    chmodSync(bin, 0o755);
    const keep = { key: process.env.ANTHROPIC_API_KEY, optIn: process.env.WORCA_OPENCODE_ALLOW_DEFAULT_MODEL };
    process.env.ANTHROPIC_API_KEY = 'worca-only';
    delete process.env.WORCA_OPENCODE_ALLOW_DEFAULT_MODEL;
    try {
      const orch = createOrchestrator({ projectDir: dir, guardrailsId: 'permissive', claude: { engine: 'opencode', bin } });
      const r = await orch.engineStartRefusal();
      assert.equal(r, null, `the gate must not refuse an auto-named opencode run (got ${JSON.stringify(r)})`);
      assert.match(orch.claude.model, /^anthropic\/claude-sonnet-4-5$/, 'the same orchestrator now carries the named model');
    } finally {
      if (keep.key === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = keep.key;
      if (keep.optIn === undefined) delete process.env.WORCA_OPENCODE_ALLOW_DEFAULT_MODEL; else process.env.WORCA_OPENCODE_ALLOW_DEFAULT_MODEL = keep.optIn;
    }
  });
});

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const CLI = '{"permissions":{"deny":["Shell(curl)"]}}\n';
const MCP = '{"mcpServers":{"w":{"command":"x"}}}\n';
const AGENT_MCP = '{"mcpServers":{"agent":{"command":"y"}}}\n';
function linkedWorktree({ ignore = null } = {}) {
  const repo = tmp();
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 't@t']); git(repo, ['config', 'user.name', 't']);
  writeFileSync(join(repo, 'seed.txt'), 'seed\n');
  if (ignore) writeFileSync(join(repo, '.gitignore'), ignore);
  git(repo, ['add', '-A']); git(repo, ['commit', '-qm', 'init']);
  const wt = join(tmp(), 'wt');
  git(repo, ['worktree', 'add', '-q', '-b', 'feat/cursor', wt]);
  return { repo, wt, base: git(wt, ['rev-parse', 'HEAD']).trim() };
}
function harnessOn(wt, { engine = 'cursor', base = null } = {}) {
  const o = createOrchestrator({ projectDir: '/tmp/gate-proj-cursor', claude: { mock: true, engine } });
  o.workDirs = new Map([['pk', wt]]);
  o.runCwd = wt;
  o.checkpointRefs = base ? { pk: base } : {};
  o.injectedPaths = {};
  return o;
}
function cursorCheckout(wt) {
  writeCursorProjectFiles(wt, { '.cursor/cli.json': CLI, '.cursor/mcp.json': MCP });
  writeFileSync(join(wt, '.cursor', 'mcp.json'), AGENT_MCP);
  writeFileSync(join(wt, 'a.txt'), 'agent work\n');
}
const tree = (cwd, ref) => git(cwd, ['ls-tree', '-r', '--name-only', ref]).split('\n').filter(Boolean);
async function teardownCommit(o, wt) {
  const ec = await o._engineConfigState(wt, { ignoreAbort: true });
  const commit = await o._commitWork({ worktreeDir: wt, branch: 'feat/cursor' }, null,
    { excludePathspecs: o._excludePathspecs('pk'), forcePaths: ec.forced, unsure: ec.unsure, unstagePaths: ec.owned });
  await removeInjectedPaths(wt, o._injectedFor('pk', wt));
  return commit;
}

test('_registerEngineConfig: a cursor run registers both files beside the memory entry, idempotently, and into run.json', async () => {
  const { wt } = linkedWorktree();
  const o = harnessOn(wt);
  o.injectedPaths = { pk: [{ path: '.claude/rules/worca', kind: 'memory', source: null }] };
  await o._registerEngineConfig();
  await o._registerEngineConfig();
  assert.deepEqual(o.injectedPaths.pk, [
    { path: '.claude/rules/worca', kind: 'memory', source: null },
    { path: '.cursor/cli.json', kind: 'engineConfig', source: null },
    { path: '.cursor/mcp.json', kind: 'engineConfig', source: null },
  ]);
  const root = tmp();
  await writeRunManifest(root, { pipelineId: 'p', injectedPaths: {} });
  const d = harnessOn(wt);
  d.runRoot = root; d.runCwd = root;
  await d._registerEngineConfig();
  assert.deepEqual(d.injectedPaths.runRoot.map((e) => e.path), ['.cursor/cli.json', '.cursor/mcp.json']);
  assert.deepEqual((await readRunManifest(root)).injectedPaths.runRoot.map((e) => e.kind), ['engineConfig', 'engineConfig']);
});

test('_registerEngineConfig: a claude or codex run registers only a file worca wrote, and never runs git', async () => {
  const { wt } = linkedWorktree();
  for (const engine of ['claude', 'codex']) {
    const o = harnessOn(wt, { engine });
    let gitCalls = 0;
    const realGit = o._git.bind(o);
    o._git = (...a) => { gitCalls++; return realGit(...a); };
    await o._registerEngineConfig();
    assert.deepEqual(o.injectedPaths, {}, `${engine}: no .cursor file`);
    mkdirSync(join(wt, '.cursor'), { recursive: true });
    writeFileSync(join(wt, '.cursor', 'cli.json'), '{"mine":true}');
    await o._registerEngineConfig();
    assert.deepEqual(o.injectedPaths, {}, `${engine}: someone else's file`);
    assert.equal(gitCalls, 0);
    rmSync(join(wt, '.cursor'), { recursive: true, force: true });
  }
  writeCursorProjectFiles(wt, { '.cursor/cli.json': CLI });
  const switched = harnessOn(wt, { engine: 'claude' });
  await switched._registerEngineConfig();
  assert.deepEqual(switched.injectedPaths.pk, [{ path: '.cursor/cli.json', kind: 'engineConfig', source: null }]);
});

test('_injectedFor drops a .cursor entry whose file is not worca\'s; _excludePathspecs never names a .cursor file', async () => {
  const { wt } = linkedWorktree();
  const o = harnessOn(wt);
  o.injectedPaths = { pk: [{ path: '.claude/rules/worca', kind: 'memory', source: null }] };
  await o._registerEngineConfig();
  assert.deepEqual(o._injectedFor('pk').map((e) => e.path), ['.claude/rules/worca', '.cursor/cli.json', '.cursor/mcp.json'], 'absent files keep their entries');
  mkdirSync(join(wt, '.cursor'), { recursive: true });
  writeFileSync(join(wt, '.cursor', 'mcp.json'), AGENT_MCP);
  assert.deepEqual(o._injectedFor('pk').map((e) => e.path), ['.claude/rules/worca', '.cursor/cli.json']);
  writeCursorProjectFiles(wt, {});
  rmSync(join(wt, '.cursor', 'mcp.json'));
  writeCursorProjectFiles(wt, { '.cursor/mcp.json': MCP });
  assert.deepEqual(o._injectedFor('pk').map((e) => e.path), ['.claude/rules/worca', '.cursor/cli.json', '.cursor/mcp.json']);
  assert.deepEqual(o._excludePathspecs('pk'), [':(exclude).claude/rules/worca']);
  assert.equal(o._excludePathspecs('pk').some((x) => x.startsWith(':(exclude).cursor')), false);
});

test('teardown commit with worca\'s exclude lines present: commits, keeps worca\'s file out, carries the agent\'s', async () => {
  const { wt } = linkedWorktree();
  const o = harnessOn(wt);
  await o._registerEngineConfig();
  cursorCheckout(wt);
  const commit = await teardownCommit(o, wt);
  assert.equal(commit.ok, true, JSON.stringify(commit));
  assert.equal(commit.committed, true);
  const files = tree(wt, 'HEAD');
  assert.ok(files.includes('a.txt'));
  assert.ok(files.includes('.cursor/mcp.json'), 'the agent\'s deliverable is committed');
  assert.ok(!files.includes('.cursor/cli.json'), 'worca\'s own file stays out');
  assert.ok(!existsSync(join(wt, '.cursor', 'cli.json')), 'worca\'s file is removed');
  assert.equal(readFileSync(join(wt, '.cursor', 'mcp.json'), 'utf8'), AGENT_MCP, 'the agent\'s file is kept');
});

test('teardown commit: an agent .cursor file alone still commits', async () => {
  const { wt } = linkedWorktree();
  const o = harnessOn(wt);
  writeCursorProjectFiles(wt, { '.cursor/cli.json': CLI, '.cursor/mcp.json': MCP });
  writeFileSync(join(wt, '.cursor', 'mcp.json'), AGENT_MCP);
  assert.equal(git(wt, ['status', '--porcelain']), '', 'porcelain lists nothing');
  const commit = await teardownCommit(o, wt);
  assert.equal(commit.committed, true, JSON.stringify(commit));
  assert.deepEqual(git(wt, ['show', '--name-only', '--format=', 'HEAD']).trim().split('\n'), ['.cursor/mcp.json']);
});

test('teardown commit: the user\'s own ignore rules win both ways', async () => {
  const ignored = linkedWorktree({ ignore: '.cursor/\n' });
  cursorCheckout(ignored.wt);
  const a = harnessOn(ignored.wt);
  assert.deepEqual(await a._engineConfigState(ignored.wt), { owned: ['.cursor/cli.json'], forced: [] });
  assert.equal((await teardownCommit(a, ignored.wt)).ok, true);
  assert.ok(!tree(ignored.wt, 'HEAD').some((f) => f.startsWith('.cursor/')), 'a .cursor/ rule keeps the agent file out');

  const unignored = linkedWorktree({ ignore: '!.cursor/cli.json\n' });
  cursorCheckout(unignored.wt);
  const b = harnessOn(unignored.wt);
  assert.equal((await teardownCommit(b, unignored.wt)).ok, true);
  assert.ok(!tree(unignored.wt, 'HEAD').includes('.cursor/cli.json'), 'worca\'s file is unstaged even when un-ignored');
});

test('_engineConfigState: owned and forced, no git without a .cursor file, the user\'s ignore decides', async () => {
  const { wt } = linkedWorktree();
  const o = harnessOn(wt);
  let gitCalls = 0;
  const realGit = o._git.bind(o);
  o._git = (...a) => { gitCalls++; return realGit(...a); };
  assert.deepEqual(await o._engineConfigState(wt), { owned: [], forced: [] });
  assert.equal(gitCalls, 0);
  cursorCheckout(wt);
  assert.deepEqual(await o._engineConfigState(wt), { owned: ['.cursor/cli.json'], forced: ['.cursor/mcp.json'] });
  writeFileSync(join(wt, '.gitignore'), '!.cursor/mcp.json\n');
  assert.deepEqual((await o._engineConfigState(wt)).forced, [], 'a negation decides: plain add -A stages it');
  writeFileSync(join(wt, '.gitignore'), '/.cursor/mcp.json\n');
  assert.deepEqual((await o._engineConfigState(wt)).forced, [], 'the project\'s own rule keeps the file out also when it reads like the line worca adds');
});

test('a later claude run in the same repository still commits the agent\'s .cursor file (no registration needed)', async () => {
  const { wt } = linkedWorktree();
  cursorCheckout(wt);
  rmSync(join(wt, '.cursor', 'cli.json'));
  const o = harnessOn(wt, { engine: 'claude' });
  await o._registerEngineConfig();
  assert.deepEqual(o.injectedPaths, {});
  assert.deepEqual(await o._engineConfigState(wt), { owned: [], forced: ['.cursor/mcp.json'] });
  await teardownCommit(o, wt);
  assert.ok(tree(wt, 'HEAD').includes('.cursor/mcp.json'));
});

test('an agent\'s .cursor file does not fail the commit where git never takes it from here, behind a link or in a submodule, and is committed outside a sparse checkout, or when it is a link that leads nowhere', async () => {
  const write = (wt) => writeFileSync(join(wt, '.cursor', 'mcp.json'), AGENT_MCP);
  for (const [name, put, taken = false, make = write] of [
    ['a link that leads nowhere', (wt) => mkdirSync(join(wt, '.cursor')), true, (wt) => symlinkSync('not-there.json', join(wt, '.cursor', 'mcp.json'))],
    ['a sparse checkout', (wt) => { git(wt, ['sparse-checkout', 'set', '--cone', 'src']); mkdirSync(join(wt, '.cursor')); }, true],
    ['a link', (wt) => { mkdirSync(join(wt, 'shared')); symlinkSync('shared', join(wt, '.cursor'), 'junction'); }],
    ['a submodule', (wt) => {
      git(wt, ['update-index', '--add', '--cacheinfo', `160000,${git(wt, ['rev-parse', 'HEAD']).trim()},.cursor`]);
      git(wt, ['commit', '-qm', 'sub']);
      mkdirSync(join(wt, '.cursor'));
    }],
  ]) {
    const { repo, wt } = linkedWorktree();
    put(wt);
    writeFileSync(join(repo, '.git', 'info', 'exclude'), '/.cursor/mcp.json\n');
    make(wt);
    writeFileSync(join(wt, 'a.txt'), 'agent work\n');
    const commit = await teardownCommit(harnessOn(wt), wt);
    assert.deepEqual([commit.ok, commit.committed], [true, true], `${name}: ${JSON.stringify(commit)}`);
    assert.deepEqual(['a.txt', '.cursor/mcp.json'].map((f) => tree(wt, 'HEAD').includes(f)), [true, taken], name);
  }
});

test('a teardown that commits nothing says so when git may not open a folder of the checkout', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  for (const [name, ignore, put] of [
    ['the tree looks clean', null, () => {}],
    ['only what Worca wrote is new', '!.cursor/cli.json\n', (wt) => writeCursorProjectFiles(wt, { '.cursor/cli.json': CLI })],
    ['the steps of the run do not change the project', null, (_wt, o) => { o.state.stepper = { graph: { nodes: [{ id: 'a', kind: 'agent', writesProject: false }] } }; }],
  ]) {
    const { wt } = linkedWorktree({ ignore });
    const o = harnessOn(wt);
    put(wt, o);
    const shut = join(wt, 'shut');
    mkdirSync(shut);
    chmodSync(shut, 0o000);
    try {
      const { ok, committed, unseen } = await teardownCommit(o, wt);
      assert.deepEqual([ok, committed, unseen], [true, false, true], name);
    } finally { chmodSync(shut, 0o755); }
  }
});

test('the diffs: staging and liveDiff list the agent\'s .cursor file, never worca\'s', async () => {
  const { wt, base } = linkedWorktree();
  const o = harnessOn(wt, { base });
  cursorCheckout(wt);
  const live = await o.liveDiff();
  const paths = live.results.newFiles.map((f) => f.path);
  assert.ok(paths.includes('.cursor/mcp.json'), JSON.stringify(paths));
  assert.ok(!paths.includes('.cursor/cli.json'));
  const warns = [];
  o.on('log', (l) => { if (l.level === 'warn') warns.push(String(l.text)); });
  await o._stageWorkingTree();
  const ns = git(wt, ['diff', '--name-status', base]);
  assert.match(ns, /^A\t\.cursor\/mcp\.json$/m);
  assert.doesNotMatch(ns, /cli\.json/);
  assert.equal(warns.some((t) => /git add -A -N/.test(t)), false, warns.join('\n'));
  assert.deepEqual((await o._engineConfigState(wt)).forced, [], 'an intent-to-add entry is never forced again');
  assert.equal((await teardownCommit(o, wt)).ok, true);
  assert.ok(tree(wt, 'HEAD').includes('.cursor/mcp.json'));
});

test('a tracked agent .cursor file is never forced: unchanged it is not in liveDiff, changed it is an M', async () => {
  const { wt, base } = linkedWorktree();
  cursorCheckout(wt);
  git(wt, ['add', '-f', '.cursor/mcp.json']);
  git(wt, ['commit', '-qm', 'agent mcp']);
  const o = harnessOn(wt, { base: git(wt, ['rev-parse', 'HEAD']).trim() });
  assert.deepEqual((await o._engineConfigState(wt)).forced, []);
  const unchanged = await o.liveDiff();
  assert.ok(![...unchanged.results.newFiles, ...unchanged.results.changedFiles].some((f) => f.path === '.cursor/mcp.json'));
  writeFileSync(join(wt, '.cursor', 'mcp.json'), '{"mcpServers":{}}\n');
  const changed = await o.liveDiff();
  assert.ok(changed.results.changedFiles.some((f) => f.path === '.cursor/mcp.json'), JSON.stringify(changed.results));
  assert.equal((await teardownCommit(o, wt)).ok, true);
  assert.equal(git(wt, ['show', 'HEAD:.cursor/mcp.json']), '{"mcpServers":{}}\n');
  assert.ok(base);
});

test('_engineConfigState in a subdirectory of a plain repo: the exclude source resolves against the top', async () => {
  const repo = tmp();
  git(repo, ['init', '-q']);
  const sub = join(repo, 'sub');
  mkdirSync(join(sub, '.cursor'), { recursive: true });
  writeFileSync(join(repo, '.git', 'info', 'exclude'), '/sub/.cursor/mcp.json\n');
  writeFileSync(join(sub, '.cursor', 'mcp.json'), AGENT_MCP);
  assert.deepEqual(await harnessOn(sub)._engineConfigState(sub), { owned: [], forced: ['.cursor/mcp.json'] });
});

test('_engineConfigState in a checkout reached through a link: the agent\'s file still goes into the commit', async () => {
  const repo = tmp();
  git(repo, ['init', '-q']);
  const link = join(tmp(), 'link');
  symlinkSync(repo, link, 'junction');
  cursorCheckout(link);
  assert.deepEqual(await harnessOn(link)._engineConfigState(link), { owned: ['.cursor/cli.json'], forced: ['.cursor/mcp.json'] });
});

test('stopPaused registers the Cursor files even when memory never mounted, and a failure there never fails the stop', { timeout: 120000 }, async () => {
  const run = async () => {
    const dir = tmp();
    execSync('git init -q && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', { cwd: dir });
    let orchRef = null;
    const o1 = createOrchestrator({
      projectDir: dir, prompt: 'demo', auto: true, guardrailsId: 'permissive', claude: { mock: true, engine: 'cursor' },
      runners: {
        producer: async (ctx) => {
          queueMicrotask(() => orchRef.pause());
          return new Promise((_r, rej) => {
            const onAbort = () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); };
            if (ctx.signal.aborted) onAbort(); else ctx.signal.addEventListener('abort', onAbort, { once: true });
          });
        },
        verifier: async () => ({ status: 'ok', issues: [], review: { issues: [] }, summary: '' }),
      },
    });
    orchRef = o1;
    assert.equal((await o1.run()).status, 'paused');
    rmSync(o1._memoryLedgerPath(), { force: true });
    return { dir, saved: readPipelineForResume(o1.state.id) };
  };
  const a = await run();
  const o2 = createOrchestrator({ projectDir: a.dir, claude: { mock: true, engine: 'cursor' }, auto: true, resume: a.saved });
  const seen = [];
  const real = o2._registerEngineConfig.bind(o2);
  o2._registerEngineConfig = async () => { await real(); seen.push(Object.values(o2.injectedPaths || {}).flat().filter((e) => e.kind === 'engineConfig').map((e) => e.path)); };
  assert.equal((await o2.stopPaused('ada')).status, 'stopped');
  assert.deepEqual(seen.at(-1), ['.cursor/cli.json', '.cursor/mcp.json']);

  const b = await run();
  const o3 = createOrchestrator({ projectDir: b.dir, claude: { mock: true, engine: 'cursor' }, auto: true, resume: b.saved });
  const logs = [];
  o3.on('log', (l) => logs.push(String(l.text)));
  o3._registerEngineConfig = async () => { throw new Error('boom'); };
  assert.equal((await o3.stopPaused('ada')).status, 'stopped');
  assert.ok(logs.some((t) => /stop: the engine's checkout config was not registered for removal \(boom\)/.test(t)), logs.join('\n'));
});

test('legacy teardown on a cursor run: the kept branch carries the agent\'s .cursor/mcp.json and never worca\'s cli.json', { timeout: 120000 }, async () => {
  const prevMode = process.env.WORCA_RUN_ROOT;
  process.env.WORCA_RUN_ROOT = 'legacy';
  try {
    const repo = tmp();
    git(repo, ['init', '-q', '-b', 'main']);
    git(repo, ['config', 'user.email', 't@t']); git(repo, ['config', 'user.name', 't']);
    writeFileSync(join(repo, 'seed.txt'), 'seed\n');
    git(repo, ['add', '-A']); git(repo, ['commit', '-qm', 'init']);
    const pipelineDir = tmp();
    const o = createOrchestrator({ projectDir: repo, prompt: 'x', auto: true, claude: { mock: true, engine: 'cursor' },
      branch: { source: 'main', feature: 'feat/cursor-td' } });
    o.pipeline = { id: 'p-cursor', dir: pipelineDir, promptText: 'x' };
    o.state.id = 'p-cursor';
    o.state.pipelineDir = pipelineDir;
    o.checkpointRef = git(repo, ['rev-parse', 'HEAD']).trim();
    await o._setupRunRoot();
    const wt = o.workDir;
    assert.notEqual(wt, repo);
    await o._registerEngineConfig();
    cursorCheckout(wt);
    o.state.status = 'done';
    await o._teardownWorktree();
    const branch = o.getState().branch;
    assert.equal(branch.commitFailed, undefined, JSON.stringify(branch.commitFailed));
    const files = tree(repo, branch.feature);
    assert.ok(files.includes('a.txt'), files.join(','));
    assert.ok(files.includes('.cursor/mcp.json'), 'the agent\'s deliverable is committed');
    assert.ok(!files.includes('.cursor/cli.json'), 'worca\'s own file never is');
  } finally {
    if (prevMode === undefined) delete process.env.WORCA_RUN_ROOT; else process.env.WORCA_RUN_ROOT = prevMode;
  }
});

const GEMINI_SETTINGS = '{"mcpServers":{"gh":{"command":"gh-mcp"}}}\n';
test('an Antigravity run registers .agents/mcp_config.json; teardown commits the agent\'s work and removes worca\'s file', async () => {
  const { wt } = linkedWorktree();
  const o = harnessOn(wt, { engine: 'gemini' });
  await o._registerEngineConfig();
  assert.deepEqual(o.injectedPaths.pk, [{ path: '.agents/mcp_config.json', kind: 'engineConfig', source: null }]);
  writeProjectFiles('gemini', wt, { '.agents/mcp_config.json': GEMINI_SETTINGS });
  writeFileSync(join(wt, 'a.txt'), 'agent work\n');
  assert.deepEqual(await o._engineConfigState(wt), { owned: ['.agents/mcp_config.json'], forced: [] });
  const commit = await teardownCommit(o, wt);
  assert.equal(commit.committed, true, JSON.stringify(commit));
  assert.ok(!tree(wt, 'HEAD').includes('.agents/mcp_config.json'), 'worca\'s file stays out');
  assert.ok(!existsSync(join(wt, '.agents', 'mcp_config.json')), 'and is removed');
});

test('worca\'s config an agent changed while another step ended is worca\'s again after the step: nothing of it is committed, and the next step gets its servers', async () => {
  for (const [engine, rel] of [['cursor', '.cursor/mcp.json'], ['gemini', '.agents/mcp_config.json']]) {
    const { wt, base } = linkedWorktree();
    const o = harnessOn(wt, { engine, base });
    await o._registerEngineConfig();
    const inDiff = () => git(wt, ['diff', '--name-only', base]).split('\n').includes(rel);
    writeProjectFiles(engine, wt, { [rel]: MCP });
    writeFileSync(join(wt, rel), '{"mcpServers":{"w":{"command":"x"},"agent":{"command":"y"}}}\n');
    await o._stageWorkingTree({ ignoreAbort: true });
    assert.equal(inDiff(), true, `${engine}: the step that ended put the changed file into the index`);
    assert.deepEqual(restoreProjectFiles(engine, wt, { [rel]: MCP }), [rel]);
    assert.equal(readFileSync(join(wt, rel), 'utf8'), MCP);
    assert.equal(inDiff(), false, `${engine}: the diff`);
    rmSync(join(wt, rel)); writeFileSync(join(wt, rel), AGENT_MCP);
    await o._stageWorkingTree({ ignoreAbort: true });
    rmSync(join(wt, rel));
    writeProjectFiles(engine, wt, { [rel]: AGENT_MCP });
    writeFileSync(join(wt, 'a.txt'), 'agent work\n');
    git(wt, ['add', '-A']);
    assert.deepEqual(git(wt, ['diff', '--cached', '--name-only']).trim(), 'a.txt', `${engine}: an agent that stages everything`);
    assert.equal((await teardownCommit(o, wt)).committed, true);
    assert.deepEqual(tree(wt, 'HEAD'), ['a.txt', 'seed.txt'], engine);
  }
});

test('worca\'s staging does not make its config the project\'s in a folder of a repository either; an empty file the project has there is its own, also while it is deleted', () => {
  const { wt } = linkedWorktree();
  const cwd = join(wt, 'app'); const file = join(cwd, '.cursor', 'mcp.json');
  mkdirSync(cwd);
  writeProjectFiles('cursor', cwd, { '.cursor/mcp.json': MCP });
  writeFileSync(file, AGENT_MCP);
  git(cwd, ['add', '-N', '-f', '.cursor/mcp.json']);
  assert.deepEqual(restoreProjectFiles('cursor', cwd, { '.cursor/mcp.json': MCP }), ['.cursor/mcp.json']);
  assert.equal(readFileSync(file, 'utf8'), MCP);
  assert.equal(git(cwd, ['ls-files', '.cursor']), '');
  writeFileSync(file, ''); git(cwd, ['add', '-f', '.cursor/mcp.json']); git(cwd, ['commit', '-qm', 'the project has one']); rmSync(file);
  assert.throws(() => writeProjectFiles('cursor', cwd, { '.cursor/mcp.json': MCP }), /the checkout tracks \.cursor\/mcp\.json/);
  assert.equal(existsSync(file), false);
});

test('worca writes its config while another step holds the git index', () => {
  const repo = tmp();
  git(repo, ['init', '-q']);
  const file = join(repo, '.cursor', 'mcp.json');
  writeProjectFiles('cursor', repo, { '.cursor/mcp.json': MCP });
  git(repo, ['add', '-N', '-f', '.cursor/mcp.json']);
  rmSync(file);
  writeFileSync(join(repo, '.git', 'index.lock'), '');
  writeProjectFiles('cursor', repo, { '.cursor/mcp.json': MCP });
  assert.equal(readFileSync(file, 'utf8'), MCP);
});

test('worca writes its config although a crash left half an entry in its list of written files', () => {
  const list = join(worcaHome(), 'engines', 'cursor', 'owned');
  mkdirSync(list, { recursive: true });
  writeFileSync(join(list, 'half.json'), '{"path":');
  utimesSync(join(list, 'half.json'), 1, 1);
  const cwd = tmp();
  writeProjectFiles('cursor', cwd, { '.cursor/cli.json': CLI }, { git: false });
  assert.equal(readFileSync(join(cwd, '.cursor', 'cli.json'), 'utf8'), CLI);
});

test('another OS user can open the config worca writes, however strict the server\'s umask is', POSIX, () => {
  const cwd = tmp();
  const before = process.umask(0o077);
  try { writeProjectFiles('cursor', cwd, { '.cursor/cli.json': CLI }, { git: false }); } finally { process.umask(before); }
  assert.deepEqual(['.cursor', '.cursor/cli.json'].map((p) => (statSync(join(cwd, p)).mode & 0o777).toString(8)), ['755', '644']);
});

test('worca\'s config an agent changed, or emptied, and added to git itself stays, and the refusal names the command that takes it out', async () => {
  for (const left of [AGENT_MCP, '']) {
    const { wt } = linkedWorktree();
    const file = join(wt, '.cursor', 'mcp.json');
    writeProjectFiles('cursor', wt, { '.cursor/mcp.json': MCP });
    writeFileSync(file, left);
    git(wt, ['add', '-f', '.cursor/mcp.json']);
    let refusal = '';
    try { restoreProjectFiles('cursor', wt, { '.cursor/mcp.json': MCP }); } catch (err) { refusal = err.message; }
    assert.equal(readFileSync(file, 'utf8'), left);
    const [, command, where] = /tracks \.cursor\/mcp\.json;.*`git ([^`]+)` in (.+) takes it out again/.exec(refusal) ?? [];
    assert.equal(where, wt, refusal);
    git(where, command.split(' '));
    writeProjectFiles('cursor', wt, { '.cursor/mcp.json': MCP });
    assert.equal(readFileSync(file, 'utf8'), MCP);
  }
});

test('a resume that switched an Antigravity run to Claude still registers the earlier segment\'s file; an agent\'s own one is never worca\'s', async () => {
  const { wt } = linkedWorktree();
  writeProjectFiles('gemini', wt, { '.agents/mcp_config.json': GEMINI_SETTINGS });
  const switched = harnessOn(wt, { engine: 'claude' });
  await switched._registerEngineConfig();
  assert.deepEqual(switched.injectedPaths.pk, [{ path: '.agents/mcp_config.json', kind: 'engineConfig', source: null }]);
  writeFileSync(join(wt, '.agents', 'mcp_config.json'), '{"agent":true}\n');
  assert.deepEqual(switched._injectedFor('pk', wt), [], 'the agent\'s file survives teardown');
  assert.deepEqual(await switched._engineConfigState(wt), { owned: [], forced: ['.agents/mcp_config.json'] });
});

test('the end of a run removes no folder that an agent linked in the place of the rules folder', POSIX, async () => {
  const { wt, base } = linkedWorktree();
  const o = harnessOn(wt, { base });
  o.injectedPaths = { pk: [{ path: '.claude/rules/worca', kind: 'memory', source: null }] };
  mkdirSync(join(wt, '.claude', 'rules', 'worca'), { recursive: true });
  o._noteMounts('pk');
  mkdirSync(join(wt, 'docs', 'worca'), { recursive: true });
  writeFileSync(join(wt, 'docs', 'worca', 'guide.md'), 'the work of the agent\n');
  rmSync(join(wt, '.claude', 'rules'), { recursive: true });
  symlinkSync(join('..', 'docs'), join(wt, '.claude', 'rules'));
  await teardownCommit(o, wt);
  assert.equal(readFileSync(join(wt, 'docs', 'worca', 'guide.md'), 'utf8'), 'the work of the agent\n');
  assert.ok(tree(wt, 'HEAD').includes('docs/worca/guide.md'), 'and it is committed');
});

test('a project that ignores .claude/ still commits and stages: the memory exclude under it is dropped, not refused by git add', async () => {
  const { wt, base } = linkedWorktree({ ignore: '.claude/\n' });
  const o = harnessOn(wt, { engine: 'claude', base });
  o.injectedPaths = { pk: [{ path: '.claude/rules/worca', kind: 'memory', source: null }] };
  mkdirSync(join(wt, '.claude', 'rules', 'worca'), { recursive: true });
  writeFileSync(join(wt, '.claude', 'rules', 'worca', 'rule.md'), 'memory\n');
  writeFileSync(join(wt, 'a.txt'), 'agent work\n');
  const warns = [];
  o.on('log', (l) => { if (l.level === 'warn') warns.push(String(l.text)); });
  await o._stageWorkingTree({ ignoreAbort: true });
  assert.equal(git(wt, ['diff', '--name-status', base]).trim(), 'A\ta.txt', 'the reviewer sees the new file');
  assert.deepEqual(warns, []);
  const commit = await o._commitWork({ worktreeDir: wt, branch: 'feat/cursor' }, null, { excludePathspecs: o._excludePathspecs('pk') });
  assert.equal(commit.ok, true, JSON.stringify(commit));
  assert.equal(commit.committed, true);
  assert.deepEqual(tree(wt, 'HEAD'), ['.gitignore', 'a.txt', 'seed.txt']);
});

test('the engine gate refuses a Claude step with no model (roleUnset) in the job refusal\'s words; none listed: no refusal', () => {
  const o = orch();
  o.resolved = { nodeCtx: { n_impl: { kind: 'agent', key: 'implementer', nodeId: 'n_impl', engine: 'claude', meta: { displayName: 'Implementation' } } } };
  o._roleUnset = [{ nodeId: 'n_impl', node: 'Implementation', role: 'everyday' }];
  assert.throws(() => o._engineGate(), { message: /^engine claude[^:]*: Set the Everyday tasks role in Models › Jobs: Implementation has no model, because Claude Code isn't signed in.*Let Claude Code decide/ });
  o._roleUnset = null;
  assert.doesNotThrow(() => o._engineGate());
});

// ── the agent lockdown (agent-lockdown.mjs): a locked-down step runs on Claude Code only ──────────────────────────
const LOCK_MSG = (key, why) => `node "${key}" runs locked down (${why}: only Read, Write and Glob, with no shell, no web, no MCP server and no secret files), which only Claude Code can hold. Run this workflow on Claude Code, or remove that step from a copy of the workflow.`;
const WHY = { prerequisites: "it names the run's secrets", promoBrand: 'it reads a brand guide fetched from outside' };
const ROLE_ON_CODEX = { security: { engine: 'codex', model: 'gpt-5.5', source: 'node' } };

test('a locked-down step runs on Claude Code only; --allow-unguarded-engine never lifts it; a script with its key is not it', () => {
  for (const key of ['prerequisites', 'promoBrand']) {
    for (const engine of ['codex', 'copilot', 'cursor', 'gemini', 'goose', 'opencode', 'qwen']) {
      for (const allowUnguardedEngine of [false, true]) {
        const o = withNodes(orch({ engine, allowUnguardedEngine }), { n1: { kind: 'agent', key, tools: ['Read', 'Write', 'Glob'] } });
        assert.equal(o._engineRefusal({ rules: {}, guardrailsId: 'permissive', nodes: [], allNodes: Object.values(o.resolved.nodeCtx), name: engine, allowed: allowUnguardedEngine }),
          LOCK_MSG(key, WHY[key]), `${key} on ${engine}`);
        assert.throws(() => o._engineGate(), (e) => e.message === `engine ${engine}: ${LOCK_MSG(key, WHY[key])}`, `${key} on ${engine}: the thrown text`);
      }
    }
    // A resume's gate nodes carry no kind (agents only): still refused.
    assert.throws(() => withNodes(orch({ engine: 'qwen' }), { n1: { key } })._engineGate(), /runs locked down/);
    assert.doesNotThrow(() => withNodes(orch({}), { n1: { kind: 'agent', key } })._engineGate(), `${key} on claude`);
  }
  assert.doesNotThrow(() => withNodes(orch({ engine: 'qwen' }), { s1: { kind: 'script', key: 'prerequisites' } })._engineGate(), 'a script node is not the agent');
});

test('a Claude promoBrand step whose role review runs on Codex is refused at start and on resume', async () => {
  const nodes = { n1: { kind: 'agent', key: 'promoBrand', roles: ROLE_ON_CODEX } };
  const o = withNodes(orch({}), nodes);
  assert.equal(o._stepEngine(nodes.n1, 'security'), 'codex', 'precondition: the role runs on codex');
  assert.throws(() => o._engineGate(), /^Error: engine codex.*: node "promoBrand" runs locked down/);
  const r = withNodes(orch({}), {});
  r._engineGateNodes = async () => [{ key: 'promoBrand', roles: ROLE_ON_CODEX }];
  r._engineSetRules = async () => ({ id: 'permissive', rules: {}, projectRules: null });
  await assert.rejects(() => r._engineResumeGate({ guardrailsId: 'permissive' }), /engine codex.*: node "promoBrand" runs locked down/);
});

test('the early 409 of a locked-down step is not overridable, also when the project rules cannot be read', async () => {
  for (const failRules of [false, true]) {
    const o = orch({ engine: 'codex' });
    o._gateNodes = [{ kind: 'agent', key: 'prerequisites' }];
    if (failRules) o._engineSetRules = async () => { throw new Error('rules unreadable'); };
    const r = await o._engineEarlyRefusal('permissive', async () => ({ engines: ['codex'], steps: { codex: ['Prerequisites'] }, signInBlocked: null }));
    assert.deepEqual(r, { error: `engine codex (Prerequisites): ${LOCK_MSG('prerequisites', WHY.prerequisites)}`, overridable: false, engines: ['codex'] }, `rules fail: ${failRules}`);
  }
  const ok = orch({ engine: 'codex' });
  ok._gateNodes = [{ kind: 'script', key: 'prerequisites' }];
  ok._engineSetRules = async () => { throw new Error('rules unreadable'); };
  assert.equal(await ok._engineEarlyRefusal('permissive', async () => ({ engines: ['codex'], steps: {}, signInBlocked: null })), null, 'a same-key script passes');
});
