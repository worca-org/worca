import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AGENT_LOCKDOWN, SECRET_READ_DENY, HOST_WRITE_DENY, lockdownFor, lockdownWriteFiles, lockdownReadRoots,
  lockdownSpawnDeny, lockdownRefusal, applyLockdown, LockdownError,
} from '../src/core/graph/agent-lockdown.mjs';

const P = '/h/.worca-cc/store/p/pipelines/run-1';
const HOME = '/h/.worca-cc';
const full = (key, extra = {}) => ({
  meta: { key },
  pipelineDir: P,
  runRoot: '/h/.worca-cc/runs/r1',
  outputs: { brand: { path: `${P}/promo-brand.md` }, review: { mdPath: `${P}/r.md`, jsonPath: `${P}/r.json` } },
  verdict: { path: `${P}/verdict.json` },
  questionsFile: `${P}/questions-2.json`,
  formRepair: { file: `${P}/form-repair.json` },
  ...extra,
});
const baseOpts = (extra = {}) => ({
  cwd: '/work/checkout', tools: ['Read', 'Write', 'Edit', 'Bash'], allowedTools: ['Read', 'Bash'], disallowedTools: ['Agent'],
  permissionRules: { deny: ['Read(.env*)'], allow: ['Bash(ls)'] }, mcpConfigPath: '/h/.worca-cc/runs/r1/mcp.json',
  mcpServerGrants: ['mcp__x'], pluginDirs: ['/p'], addDirs: ['/h/.worca-cc/runs/r1/memory', '/h/.worca-cc/runs/r1/.scratch'],
  writableDirs: [P], settingSources: ['project'], extraSettings: { autoMemoryEnabled: false }, ...extra,
});

test('the table: exactly prerequisites and promoBrand, each Read, Write and Glob', () => {
  assert.deepEqual(Object.keys(AGENT_LOCKDOWN).sort(), ['prerequisites', 'promoBrand']);
  for (const k of Object.keys(AGENT_LOCKDOWN)) assert.deepEqual([...lockdownFor(k).tools], ['Read', 'Write', 'Glob']);
  assert.deepEqual([...AGENT_LOCKDOWN.prerequisites.writes], []);
  assert.equal(AGENT_LOCKDOWN.prerequisites.reads, null);
  assert.deepEqual([...AGENT_LOCKDOWN.promoBrand.writes], ['promo/brand.md', 'promo/brand-offer.json']);
  assert.deepEqual([...AGENT_LOCKDOWN.promoBrand.reads], ['.']);
  for (const k of ['planner', 'constructor', 'toString', '', null, undefined]) assert.equal(lockdownFor(k), null, String(k));
});

test('the deny list: no shell, web, search or skill; secret files; never the plugins folder, never a bare Write or Edit', () => {
  const deny = AGENT_LOCKDOWN.promoBrand.deny;
  for (const r of ['Bash', 'WebFetch', 'WebSearch', 'Grep', 'Skill', 'mcp__claude_ai_*', 'Read(//**/.env*)', 'Read(.env*)', 'Read(~/.ssh/**)', 'Read(~/.codex/**)',
    'Read(//proc/**)', 'Read(~/Library/Application Support/**)', 'Read(~/.claude/projects/**)', 'Read(~/.vault-token)',
    'Edit(~/.zshrc)', 'Edit(//**/.git/**)', 'Edit(//**/.claude/**)', 'Edit(//**/.worca-cc/engines/**)', 'Edit(~/bin/**)']) {
    assert.ok(deny.includes(r), r);
  }
  for (const r of ['Write', 'Edit', 'NotebookEdit', 'Read', 'Glob']) assert.equal(deny.includes(r), false, r);
  for (const r of ['Read(//**/.worca-cc/plugins/**)', 'Read(//**/.worca-cc/store/**)', 'Read(//**/.worca-cc/runs/**)']) {
    assert.equal(deny.includes(r), false, `${r}: Prerequisites reads plugin agents, the pipeline dir and the run`);
  }
  assert.ok(SECRET_READ_DENY.every((r) => r.startsWith('Read(')), 'reads only');
  assert.ok(HOST_WRITE_DENY.every((r) => r.startsWith('Edit(')), 'edits only');
  assert.ok(SECRET_READ_DENY.includes('Read(//**/.worca-cc/settings.json)') && HOST_WRITE_DENY.includes('Edit(//**/.worca-cc/settings.json)'), 'the secure preset');
  assert.deepEqual(AGENT_LOCKDOWN.prerequisites.deny, deny);
});

test('lockdownSpawnDeny: absolute rules anchored on the passed home, the run root, the cwd, memory and CLAUDE_CONFIG_DIR', () => {
  const rules = lockdownSpawnDeny({ cwd: '/work/checkout', writableDirs: [P], memoryDirs: ['/h/mem'], worcaHome: '/worca', runRoot: '/h/runs/r1' });
  for (const r of ['Edit(//work/checkout/**)', 'Edit(//h/mem/**)', 'Read(//worca/settings.json)', 'Edit(//worca/settings.json)',
    'Read(//worca/proxy-login.json)', 'Read(//worca/worca-cc.db*)', 'Read(//h/runs/r1/mcp.json)']) assert.ok(rules.includes(r), r);
  assert.ok(rules.every((r) => /^(Read|Edit)\(\/\//.test(r)), 'absolute only');
  assert.equal(rules.some((r) => r.includes('.claude-cfg')), false, 'no CLAUDE_CONFIG_DIR: no rule');
  assert.ok(lockdownSpawnDeny({ claudeConfigDir: '/home/a/.claude-cfg' }).includes('Read(//home/a/.claude-cfg/**)'));
  assert.equal(lockdownSpawnDeny({ cwd: '/work', writableDirs: ['/work/out'] }).some((r) => r.startsWith('Edit(//work/')), false,
    'a dir it must write inside the cwd keeps the cwd writable');
  assert.deepEqual(lockdownSpawnDeny({ cwd: '/w/*', memoryDirs: ['rel', '/m/[x]'], worcaHome: 'rel', claudeConfigDir: '/c/{a}' }), [], 'glob characters and relative paths are skipped');
});

test('lockdownWriteFiles and lockdownReadRoots: the step\'s own files; roots under the pipeline dir; never an empty roots list', () => {
  const f = full('promoBrand');
  assert.deepEqual(lockdownWriteFiles(f, AGENT_LOCKDOWN.promoBrand), [`${P}/promo-brand.md`, `${P}/r.md`, `${P}/r.json`, `${P}/verdict.json`,
    `${P}/questions-2.json`, `${P}/form-repair.json`, `${P}/promo/brand.md`, `${P}/promo/brand-offer.json`]);
  assert.deepEqual(lockdownReadRoots(f, AGENT_LOCKDOWN.promoBrand), [P]);
  assert.equal(lockdownReadRoots(f, AGENT_LOCKDOWN.prerequisites), null);
  assert.throws(() => lockdownReadRoots({ ...f, pipelineDir: 'rel/pipe' }, AGENT_LOCKDOWN.promoBrand), LockdownError);
  assert.throws(() => lockdownReadRoots({ ...f, pipelineDir: undefined }, AGENT_LOCKDOWN.promoBrand), (e) => e.code === 'LOCKDOWN');
});

test('applyLockdown: the exact tool set, the denies, the guards, no MCP, plugins or extra dirs, strict MCP, project settings', () => {
  const opts = baseOpts();
  const out = applyLockdown(opts, full('promoBrand'), { worcaHome: HOME, env: {} });
  assert.notEqual(out, opts, 'a new object');
  assert.deepEqual(opts.tools, ['Read', 'Write', 'Edit', 'Bash'], 'the input is left alone');
  assert.deepEqual(out.tools, ['Read', 'Write', 'Glob']);
  assert.deepEqual(out.disallowedTools, ['Agent', 'Bash', 'WebFetch', 'WebSearch', 'Grep', 'Skill', 'mcp__claude_ai_*'],
    'the claude.ai connector belt beside strict MCP (phases.mjs CLAUDE_AI_TOOLS)');
  assert.ok(out.permissionRules.deny.includes('mcp__claude_ai_*'), 'the connector belt as a permission deny too');
  assert.ok(out.permissionRules.deny.includes('Read(.env*)') && out.permissionRules.deny.includes('Bash'));
  assert.ok(out.permissionRules.deny.includes('Edit(//work/checkout/**)'), 'the cwd');
  assert.ok(out.permissionRules.deny.includes('Edit(//h/.worca-cc/runs/r1/memory/**)'), 'the memory dirs, read before addDirs is cleared');
  assert.ok(out.permissionRules.deny.includes('Read(//h/.worca-cc/settings.json)'), 'the home');
  assert.ok(out.permissionRules.deny.includes('Read(//h/.worca-cc/runs/r1/mcp.json)'), 'the run root');
  assert.deepEqual(out.permissionRules.allow, ['Bash(ls)']);
  assert.deepEqual(out.writeGuard.readRoots, [P]);
  assert.ok(out.writeGuard.allowedFiles.includes(`${P}/promo/brand.md`) && out.writeGuard.allowedFiles.includes(`${P}/questions-2.json`));
  for (const k of ['mcpConfigPath', 'mcpServerGrants', 'pluginDirs', 'addDirs']) assert.equal(out[k], undefined, k);
  assert.equal(out.strictMcpConfig, true);
  assert.deepEqual(out.settingSources, ['project']);
  assert.equal(out.disableSlashCommands, true);
  assert.deepEqual(out.extraSettings, { autoMemoryEnabled: false, disableSkillShellExecution: true });
  assert.equal('pluginsOff' in out, false, 'project-only run: no carry');
  const pre = applyLockdown(baseOpts(), full('prerequisites'), { worcaHome: HOME, env: {} });
  assert.equal('readRoots' in pre.writeGuard, false, 'prerequisites: the deny rules only on the read side');
  assert.equal(pre.writeGuard.allowedFiles.includes(`${P}/promo/brand.md`), false);
  const cfg = applyLockdown(baseOpts(), full('prerequisites'), { worcaHome: HOME, env: { CLAUDE_CONFIG_DIR: '/cfg/claude' } });
  assert.ok(cfg.permissionRules.deny.includes('Read(//cfg/claude/**)'));
});

test('applyLockdown: no lock is no change; a run that loads the person\'s own Claude setup keeps only the sign-in (D6a)', () => {
  const opts = baseOpts();
  assert.equal(applyLockdown(opts, full('planner'), { worcaHome: HOME }), opts);
  const { settingSources, ...noSources } = baseOpts();
  const carry = applyLockdown(noSources, full('promoBrand', { claudeSettingSources: null }), { worcaHome: HOME, env: {} });
  assert.deepEqual([carry.settingSources, carry.pluginsOff, carry.runLoadsUserSettings], [['project'], true, true]);
  const nul = applyLockdown(baseOpts({ settingSources: null }), full('promoBrand'), { worcaHome: HOME, env: {} });
  assert.deepEqual([nul.settingSources, nul.pluginsOff, nul.runLoadsUserSettings], [['project'], true, true]);
});

test('applyLockdown: a run without the checkout\'s settings loads no settings source; a kept user source only carries the sign-in', () => {
  const free = applyLockdown(baseOpts({ settingSources: ['user'], noCheckoutSettings: true }), full('promoBrand', { claudeSettingSources: null }), { worcaHome: HOME, env: {} });
  assert.deepEqual([free.settingSources, free.noSettingSources, free.pluginsOff, free.runLoadsUserSettings], [[], true, true, true]);
  const none = applyLockdown(baseOpts({ settingSources: undefined, noSettingSources: true, noCheckoutSettings: true }), full('promoBrand', { claudeSettingSources: ['project'] }), { worcaHome: HOME, env: {} });
  assert.deepEqual([none.settingSources, none.noSettingSources, 'pluginsOff' in none], [[], true, false]);
});

test('applyLockdown: refuses a non-Claude engine, a remote sandbox and a session host; no engine is Claude', () => {
  assert.doesNotThrow(() => applyLockdown(baseOpts({ engine: undefined }), full('promoBrand'), { worcaHome: HOME, env: {} }));
  assert.doesNotThrow(() => applyLockdown(baseOpts({ engine: 'claude', execEnv: undefined }), full('promoBrand'), { worcaHome: HOME, env: {} }));
  for (const [o, f] of [[baseOpts({ engine: 'codex' }), full('promoBrand')], [baseOpts({ execEnv: { remote: true, title: 'E2B' } }), full('promoBrand')],
    [baseOpts(), full('prerequisites', { sessionHost: { run() {} } })]]) {
    assert.throws(() => applyLockdown(o, f, { worcaHome: HOME, env: {} }), (e) => e instanceof LockdownError && e.code === 'LOCKDOWN');
  }
  assert.throws(() => applyLockdown(baseOpts(), full('promoBrand', { pipelineDir: 'rel' }), { worcaHome: HOME, env: {} }), LockdownError,
    'never readRoots: []');
});

test('lockdownRefusal: the text; a same-key script is not it; a role on another engine is refused; a resume node counts', () => {
  const own = (nc) => nc.engine || 'claude';
  const msg = 'node "promoBrand" runs locked down (it reads a brand guide fetched from outside: only Read, Write and Glob, with no shell, no web, no MCP server and no secret files), which only Claude Code can hold. Run this workflow on Claude Code, or remove that step from a copy of the workflow.';
  assert.equal(lockdownRefusal([{ kind: 'agent', key: 'promoBrand', engine: 'codex' }], 'codex', own), msg);
  assert.equal(lockdownRefusal([{ kind: 'agent', key: 'promoBrand', engine: 'codex' }], 'claude', own), null, 'claude never refuses');
  assert.equal(lockdownRefusal([{ kind: 'script', key: 'prerequisites', engine: 'codex' }], 'codex', own), null, 'a script with the key');
  assert.match(lockdownRefusal([{ key: 'prerequisites', engine: 'qwen' }], 'qwen', own), /^node "prerequisites" runs locked down \(it names the run's secrets:/, 'a resume node has no kind');
  assert.equal(lockdownRefusal([{ kind: 'agent', key: 'promoBrand' }], 'codex', own), null, 'a Claude step, no role');
  const roleOn = (nc, r) => (r && nc.roles?.[r]?.engine) || nc.engine || 'claude';
  const withRole = [{ kind: 'agent', key: 'promoBrand', roles: { security: { engine: 'codex', model: 'gpt-5.5' } } }];
  assert.equal(lockdownRefusal(withRole, 'codex', roleOn), msg, 'a role review on codex');
  assert.equal(lockdownRefusal(withRole, 'gemini', roleOn), null);
  assert.equal(lockdownRefusal(null, 'codex', own), null);
  assert.equal(msg.includes('\u2014'), false, 'no em dash');
});

test('outputsForeignTool: Monitor, Bash, PowerShell, WebFetch, NotebookEdit, TodoWrite, * and a bare Task are named; MultiEdit, Skill, mcp names and fan-out Task/Agent pass', async () => {
  const { outputsForeignTool, writesOutputsToolMessage } = await import('../src/core/graph/agent-lockdown.mjs');
  for (const t of ['Monitor', 'Bash', 'PowerShell', 'WebFetch', 'NotebookEdit', 'TodoWrite', '*', 'Task']) {
    assert.equal(outputsForeignTool({ tools: ['Read', t] }), t, t);
  }
  assert.equal(outputsForeignTool({ tools: ['Bash(git:*)'] }), 'Bash');
  assert.equal(outputsForeignTool({ tools: ['MultiEdit', 'Skill', 'mcp__x__y', 'Read(src/**)'] }), null);
  assert.equal(outputsForeignTool({ tools: ['Task', 'Agent'], fanOut: true }), null);
  assert.equal(outputsForeignTool({ fanOut: true }), null);
  assert.equal(outputsForeignTool({ tools: ['Monitor'], fanOut: true }), 'Monitor');
  assert.equal(writesOutputsToolMessage('k', 'Monitor'), 'node "k" may write only its own output files, so it may hold only Read, Write, Edit, MultiEdit, Grep, Glob and Skill, but it keeps the tool Monitor. Remove the tool from the agent.');
});

test('writesOutputsToolRefusal and lockdownRefusal for an outputs-only node', async () => {
  const { writesOutputsToolRefusal, lockdownRefusal: refuse, writesOutputsNodeKey } = await import('../src/core/graph/agent-lockdown.mjs');
  const node = (extra = {}) => ({ key: 'prReviewCore', meta: { writes: 'outputs' }, ...extra });
  assert.equal(writesOutputsToolRefusal([node()]), null);
  assert.equal(writesOutputsToolRefusal([node({ fanOut: true })]), null);
  assert.match(writesOutputsToolRefusal([node({ tools: ['Bash'] })]), /node "prReviewCore" may write only its own output files, so it may hold only .* but it keeps the tool Bash/);
  assert.match(writesOutputsToolRefusal([node({ tools: ['Monitor'] })]), /keeps the tool Monitor/);
  assert.equal(writesOutputsToolRefusal([{ key: 'x', tools: ['Bash'] }]), null);
  assert.equal(writesOutputsNodeKey([{ key: 'x' }, node()]), 'prReviewCore');
  assert.equal(refuse([node()], 'claude', () => 'claude'), null);
  assert.match(refuse([node()], 'codex', () => 'codex'), /may write only its own output files, a guard only Claude Code can hold/);
  assert.match(refuse([node({ roles: { r: {} } })], 'codex', (_n, r) => (r ? 'codex' : 'claude')), /prReviewCore/);
  assert.equal(refuse([{ key: 'x' }], 'codex', () => 'codex'), null);
});

test('applyOutputsGuard: exact files, skill shell off, nothing else touched; refusals', async () => {
  const { applyOutputsGuard, writesOutputsToolMessage } = await import('../src/core/graph/agent-lockdown.mjs');
  const f = full('prReviewCore', { meta: { key: 'prReviewCore', writes: 'outputs' } });
  const o = { cwd: '/w', allowedTools: ['Read', 'Write'], tools: ['Read', 'Write'], disallowedTools: ['Agent'], permissionRules: { deny: ['Read(.env*)'] }, mcpServerGrants: ['mcp__x'], mcpConfigPath: '/m.json', extraSettings: { a: 1 } };
  const out = applyOutputsGuard(o, f);
  assert.deepEqual([out.mcpConfigPath, out.mcpServerGrants, out.strictMcpConfig], [undefined, undefined, true]);
  assert.deepEqual(out.writeGuard.allowedFiles, lockdownWriteFiles(f, null));
  assert.deepEqual(out.extraSettings, { a: 1, disableSkillShellExecution: true });
  const gone = { writeGuard: undefined, extraSettings: undefined, mcpConfigPath: undefined, mcpServerGrants: undefined, strictMcpConfig: undefined };
  assert.deepEqual({ ...out, ...gone }, { ...o, ...gone });
  const same = baseOpts();
  assert.equal(applyOutputsGuard(same, full('planner')), same);
  assert.equal(applyOutputsGuard(same, full('promoBrand', { meta: { key: 'promoBrand', writes: 'outputs' } })), same);
  assert.throws(() => applyOutputsGuard({ ...o, engine: 'codex' }, f), /cannot run on codex/);
  assert.throws(() => applyOutputsGuard({ ...o, execEnv: { remote: true } }, f), /remote sandbox/);
  assert.throws(() => applyOutputsGuard(o, { ...f, sessionHost: {} }), /cannot join a session/);
  assert.throws(() => applyOutputsGuard(o, { ...f, node: { tools: ['Monitor'] } }), (e) => e.code === 'LOCKDOWN' && e.message === writesOutputsToolMessage('prReviewCore', 'Monitor'));
  assert.throws(() => applyOutputsGuard({ ...o, readGuard: {} }, { ...f, node: { tools: ['Bash'] } }), /keeps the tool Bash/);
  assert.throws(() => applyOutputsGuard(o, { ...f, outputs: {}, verdict: undefined, questionsFile: undefined, formRepair: undefined }), /no output file/);
});

test('the guard refuses every file but the step\'s own, through the real evaluateWrite', async () => {
  const { applyOutputsGuard } = await import('../src/core/graph/agent-lockdown.mjs');
  const { evaluateWrite } = await import('../src/core/design/write-guard.mjs');
  const { mkdtempSync, writeFileSync, symlinkSync, realpathSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = realpathSync(mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'outg-')));
  const mine = join(dir, 'pr-core-review-cycle1.md');
  const f = { meta: { key: 'prReviewCore', writes: 'outputs' }, pipelineDir: dir, outputs: { r: { path: mine } }, verdict: { path: join(dir, 'pr-core-review-cycle1.json') } };
  const { allowedFiles } = applyOutputsGuard({ allowedTools: ['Read'] }, f).writeGuard;
  const scan = join(dir, 'pr-scan.json');
  writeFileSync(scan, '{}');
  const ok = (p) => evaluateWrite(p, [], { allowedFiles }) === null;
  assert.equal(ok({ tool_name: 'Write', tool_input: { file_path: mine } }), true);
  for (const tool of ['Write', 'Edit', 'MultiEdit']) {
    for (const file_path of [scan, join(dir, 'pr-security-review-cycle1.md'), join(dir, 'pr-challenged-cycle2.md'), `${dir}/x/../pr-scan.json`, `${dir}/../out.md`]) {
      assert.equal(ok({ tool_name: tool, tool_input: { file_path } }), false, `${tool} ${file_path}`);
    }
  }
  assert.equal(ok({ tool_name: 'Write', tool_input: { file_path: join(dir, 'pr-core-review-cycle1.json') } }), true);
  symlinkSync(scan, join(dir, 'pr-core-review-cycle1.json'));
  assert.equal(ok({ tool_name: 'Write', tool_input: { file_path: join(dir, 'pr-core-review-cycle1.json') } }), false, 'its own path turned into a link');
  assert.equal(ok({ tool_name: 'NotebookEdit', tool_input: { notebook_path: join(dir, 'pr-design-review-cycle1.md') } }), false);
  assert.equal(ok({ tool_name: 'Write', agent_id: 'a', agent_type: 'investigator', tool_input: { file_path: join(dir, 'pr-design-review-cycle1.md') } }), false);
});

test('applyOutputsGuard: the pool is exactly the list; sub-agents lose the shell, and Skill under a read guard', async () => {
  const { applyOutputsGuard } = await import('../src/core/graph/agent-lockdown.mjs');
  const f = full('prReviewCore', { meta: { key: 'prReviewCore', writes: 'outputs' }, node: { key: 'prReviewCore', fanOut: true, tools: ['mcp__x__y'] } });
  const o = {
    tools: ['Read', 'Write', 'Task', 'Agent', 'WebFetch', 'ToolSearch'],
    allowedTools: ['Read', 'Write', 'Bash', 'WebFetch', 'mcp__x__y', 'Task', 'Agent'],
    agents: { 'worca-investigator': { description: 'd', tools: ['Read', 'Bash'] }, bare: {} },
  };
  const out = applyOutputsGuard(o, f);
  assert.deepEqual(out.tools, ['Read', 'Write', 'Task', 'Agent']);
  assert.deepEqual(out.allowedTools, ['Read', 'Write', 'Task', 'Agent']);
  assert.deepEqual(out.agents['worca-investigator'].tools, ['Read', 'Grep', 'Glob', 'Skill']);
  assert.deepEqual(out.agents.bare.tools, ['Read', 'Grep', 'Glob', 'Skill']);
  assert.equal(out.agents['worca-investigator'].description, 'd');
  assert.deepEqual(applyOutputsGuard({ ...o, readGuard: {} }, f).agents['worca-investigator'].tools, ['Read', 'Grep', 'Glob']);
  const plain = applyOutputsGuard({ tools: ['Read', 'Task'], allowedTools: ['Task'] }, full('prReviewCore', { meta: { key: 'prReviewCore', writes: 'outputs' } }));
  assert.deepEqual([plain.tools, plain.allowedTools, plain.agents], [['Read'], [], undefined]);
});

test('gate and spawn agree on every tool set and every rule set', async () => {
  const { applyOutputsGuard, writesOutputsToolRefusal } = await import('../src/core/graph/agent-lockdown.mjs');
  const toolSets = [[], ['Bash'], ['Monitor'], ['MultiEdit']];
  const rules = [{}, { deny: ['Bash'] }, { deny: ['Bash(*)'] }, { readGuard: {} }];
  for (const tools of toolSets) for (const fanOut of [false, true]) for (const r of rules) {
    const nc = { kind: 'agent', key: 'prReviewCore', meta: { writes: 'outputs' }, tools, fanOut };
    const f = full('prReviewCore', { meta: { key: 'prReviewCore', writes: 'outputs' }, node: nc });
    const opts = { allowedTools: ['Read'], tools: ['Read'], permissionRules: r.deny ? { deny: r.deny } : undefined, disallowedTools: r.deny, ...(r.readGuard ? { readGuard: {} } : {}) };
    const gate = writesOutputsToolRefusal([nc]);
    let spawn = null;
    try { applyOutputsGuard(opts, f); } catch (e) { spawn = e.message; }
    assert.equal(spawn, gate, JSON.stringify({ tools, fanOut, r }));
  }
});

test('a literal .. in the path is refused even when it names the step\'s own file', async () => {
  const { evaluateWrite } = await import('../src/core/design/write-guard.mjs');
  const { mkdtempSync, realpathSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = realpathSync(mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'outg-')));
  const mine = `${dir}/pr-core-review-cycle1.md`;
  const allowedFiles = [mine];
  assert.equal(evaluateWrite({ tool_name: 'Write', tool_input: { file_path: mine } }, [], { allowedFiles }), null);
  assert.notEqual(evaluateWrite({ tool_name: 'Write', tool_input: { file_path: `${dir}/sub/../pr-core-review-cycle1.md` } }, [], { allowedFiles }), null);
});
