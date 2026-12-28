import { test, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, chmodSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { execSync, execFileSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { readPipelineForResume } from '../src/core/artifacts.mjs';
import { ENGINES } from './helpers/engines.mjs';
import { writeProjectFiles, restoreProjectFiles } from '../src/core/engines/project-files.mjs';
import { removeInjectedPaths } from '../src/core/run-manifest.mjs';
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

test('claude refuses a run model that only another engine runs: left out, every step would run on the CLI\'s default', () => {
  assert.throws(() => withNodes(orch({ model: 'gpt-5.5' }), {})._engineGate(), /gpt-5\.5.* codex/);
});

test('codex refuses a run whose guardrail set has permission rules it cannot enforce', () => {
  const o = withNodes(orch({ engine: 'codex' }), {});
  o.guardrailPermissionRules = RULES;
  o.guardrailsId = 'strict';
  assert.throws(() => o._engineGate(), /\(Read\(\.env\*\)\)/);
});

test('codex refuses a run while the credential broker is on (it signs in with its own credentials)', () => {
  const prev = process.env.WORCA_BROKER_URL;
  process.env.WORCA_BROKER_URL = 'http://127.0.0.1:9';
  try {
    assert.throws(() => withNodes(orch({ engine: 'codex' }), {})._engineGate(),
      /credential broker/);
    assert.deepEqual(withNodes(orch(), {})._engineGate(), [], 'claude runs through the broker');
  } finally {
    if (prev === undefined) delete process.env.WORCA_BROKER_URL; else process.env.WORCA_BROKER_URL = prev;
  }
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
  assert.equal(models[0], 'gpt-5.6-sol', 'a Claude model never reaches the codex spawn: Worca\'s default for the role does');

  const saved = readPipelineForResume(id);
  assert.deepEqual(saved.resumePoint.claude, { model: 'claude-sonnet-5', engine: 'codex', allowUnguardedEngine: true });

  const bare = { ...saved, resumePoint: { ...saved.resumePoint, claude: { model: 'claude-sonnet-5', engine: 'codex' } } };
  ref = engine.create({ projectDir: dir, auto: true, claude: { mock: true }, runners: runners(), resume: bare });
  const gateNodes = await ref._engineGateNodes(bare.resumePoint);
  assert.ok(gateNodes.length > 0 && gateNodes.every((n) => n.key && Array.isArray(n.tools)), JSON.stringify(gateNodes));
  await assert.rejects(() => ref.resume(), /"normal"/);
  const kept = readPipelineForResume(id);
  assert.equal(kept.row.status, 'paused');
  assert.ok(kept.resumePoint, 'the resume point is kept');

  ref = engine.create({ projectDir: dir, auto: true, claude: { mock: true }, runners: runners(), resume: kept });
  assert.equal(ref.claude.engine, 'codex');
  assert.equal((await ref.resume()).status, 'done');
  assert.ok(models.slice(1).every((m) => m && !m.startsWith('claude-')), `no Claude id reaches a codex spawn: ${models}`);
});

test("the project's own .claude/settings.json deny rules refuse a codex run too, unless allowed", async () => {
  const dir = tmp();
  execSync('mkdir -p .claude', { cwd: dir });
  writeFileSync(join(dir, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: ['Bash(rm:*)', 'Read(.env)'], allow: ['Bash(ls:*)'] } }));
  const mk = (claude) => withNodes(createOrchestrator({ projectDir: dir, guardrailsId: 'permissive', claude: { mock: true, engine: 'codex', ...claude } }), {});
  const o = mk({});
  o._engineProjectRules = await o._engineChecks(() => true);
  assert.deepEqual(o._engineProjectRules, { deny: ['Bash(rm:*)', 'Read(.env)'] }, 'deny only: allow is never lifted');
  assert.throws(() => o._engineGate(), /Read\(\.env\)/);
  assert.equal(await o._engineChecks(() => false), null, 'a set that does not honor project settings reads none');
  const allowed = mk({ allowUnguardedEngine: true });
  allowed._engineProjectRules = await allowed._engineChecks(() => true);
  const lines = allowed._engineGate();
  for (const rule of ['Read(.env)', 'Bash(rm:*)']) assert.ok(lines.some((l) => l.endsWith(`: ${rule}`)), `${rule} is named: ${lines.join(' | ')}`);
});

test("a real (non-mock) codex run checks the engine's binary and sign-in before anything else", POSIX, async () => {
  const dir = tmp();
  const out = join(dir, 'codex-out');
  writeFileSync(out, '#!/bin/sh\necho "Not logged in"\nexit 1\n');
  chmodSync(out, 0o755);
  const real = (bin) => createOrchestrator({ projectDir: dir, claude: { engine: 'codex', bin } });
  await assert.rejects(() => real(out)._engineChecks(() => true), /not signed in/);
  await assert.rejects(() => real(join(dir, 'missing'))._engineChecks(() => true), /ENOENT/);
  assert.equal(await createOrchestrator({ projectDir: dir, claude: { mock: true, engine: 'codex', bin: out } })._engineChecks(() => true), null);
});

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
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
const tree = (cwd, ref) => git(cwd, ['ls-tree', '-r', '--name-only', ref]).split('\n').filter(Boolean);
async function teardownCommit(o, wt) {
  const ec = await o._engineConfigState(wt, { ignoreAbort: true });
  const commit = await o._commitWork({ worktreeDir: wt, branch: 'feat/cursor' }, null,
    { excludePathspecs: o._excludePathspecs('pk'), forcePaths: ec.forced, unsure: ec.unsure, unstagePaths: ec.owned });
  await removeInjectedPaths(wt, o._injectedFor('pk', wt));
  return commit;
}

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
