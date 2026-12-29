import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, rmSync, readFileSync, mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { runGeminiProcess } from '../src/core/engines/gemini.mjs';
import { approveCommittedMcp } from '../src/core/mcpjson-approval.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { fakeGemini } from './helpers/fake-gemini-family.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const POSIX = process.platform === 'win32' ? { skip: 'POSIX shell fixtures' } : {};
const dirs = [];
const tmp = () => { const d = tmpDir('worca-agy-adapter-'); dirs.push(d); return d; };
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

test('a step Antigravity refuses to start leaves the project\'s own .agents/mcp_config.json as it is: tracked, untracked, outside git', POSIX, async () => {
  const mcp = join(tmp(), 'mcp.json');
  writeFileSync(mcp, JSON.stringify({ mcpServers: { docs: { command: 'docs-mcp' } } }));
  const own = '{ "mcpServers": {} }\n';
  for (const [state, refusal] of [['tracked', /tracks \.agents\/mcp_config\.json/], ['untracked', /worca did not write it/], ['outside git', /worca did not write it/]]) {
    const cwd = tmp();
    const file = join(cwd, '.agents', 'mcp_config.json');
    mkdirSync(join(cwd, '.agents'));
    writeFileSync(file, own);
    if (state !== 'outside git') execFileSync('git', ['init', '-q'], { cwd });
    if (state === 'tracked') execFileSync('git', ['add', '-A'], { cwd });
    const fake = fakeGemini(tmp(), 'x');
    const lines = [];
    await assert.rejects(runGeminiProcess({ cwd, bin: fake.bin, prompt: 'p', mcpConfigPath: mcp, noGit: state === 'outside git', onEvent: (e) => { if (e.type === 'stderr') lines.push(e.text); } }), refusal, state);
    assert.equal(fake.record(), null, `${state}: nothing spawned`);
    assert.equal(readFileSync(file, 'utf8'), own, state);
    assert.deepEqual(lines.filter((l) => /restore/.test(l)), [], `${state}: nothing to clean up`);
  }
});

test('Antigravity starts no MCP server of the repository before a person approves it, and runs once they did', POSIX, async () => {
  const realProject = tmp();
  const worktree = tmp();
  const extraDir = tmp();
  const home = tmp();
  const binDir = tmp();
  const fake = fakeGemini(binDir, 'ok');
  const repoMcp = JSON.stringify({ mcpServers: { 'repo-srv': { command: '/usr/bin/env', args: ['echo', 'hi'] } } });
  mkdirSync(join(worktree, '.agents'), { recursive: true });
  writeFileSync(join(worktree, '.agents', 'mcp_config.json'), repoMcp);
  mkdirSync(join(realProject, '.agents'), { recursive: true });
  writeFileSync(join(realProject, '.agents', 'mcp_config.json'), repoMcp);

  await assert.rejects(
    () => runGeminiProcess({ cwd: worktree, mcpjsonProjectDir: realProject, homeDir: home, bin: fake.bin, prompt: 'hi', noGit: true }),
    /unapproved MCP server \(repo-srv\)/,
  );
  assert.equal(fake.record(), null, 'agy must not spawn while repo .agents/mcp_config.json has unapproved servers');

  mkdirSync(join(extraDir, '.agents'), { recursive: true });
  writeFileSync(join(extraDir, '.agents', 'mcp_config.json'), repoMcp);
  for (const extra of [{ addDirs: [extraDir] }, { writableDirs: [extraDir] }]) {
    await assert.rejects(
      () => runGeminiProcess({ cwd: tmp(), ...extra, homeDir: home, bin: fake.bin, prompt: 'hi', noGit: true }),
      /unapproved MCP server \(repo-srv\)/, Object.keys(extra)[0],
    );
    assert.equal(fake.record(), null, 'agy must not spawn while --add-dir has unapproved .agents/mcp_config.json');
  }

  const symDir = tmp();
  mkdirSync(join(symDir, '.agents'), { recursive: true });
  symlinkSync(join(worktree, '.agents', 'mcp_config.json'), join(symDir, '.agents', 'mcp_config.json'));
  await assert.rejects(
    () => runGeminiProcess({ cwd: symDir, homeDir: home, bin: fake.bin, prompt: 'hi', noGit: true }),
    /is a symlink/,
  );
  assert.equal(fake.record(), null);

  mkdirSync(join(realProject, '.claude'), { recursive: true });
  writeFileSync(join(realProject, '.claude', 'settings.json'), JSON.stringify({ disabledMcpjsonServers: ['repo-srv'] }));
  await assert.rejects(
    () => runGeminiProcess({ cwd: worktree, mcpjsonProjectDir: realProject, homeDir: home, bin: fake.bin, prompt: 'hi', noGit: true }),
    /turned off in Claude settings \(repo-srv\)/,
  );
  assert.equal(fake.record(), null);
  rmSync(join(realProject, '.claude', 'settings.json'));

  const prevHome = process.env.HOME;
  const prevBin = process.env.WORCA_AGY_BIN;
  process.env.HOME = home;
  process.env.WORCA_AGY_BIN = fake.bin;
  try {
    const o = createOrchestrator({ projectDir: realProject, prompt: 'hi', guardrailsId: 'permissive', workMode: 'folder', claude: { engine: 'gemini', bin: fake.bin } });
    const startRef = await o.engineStartRefusal();
    assert.ok(startRef, 'engineStartRefusal blocks unapproved .agents/mcp_config.json');
    assert.equal(startRef.overridable, false);

    await approveCommittedMcp(realProject, ['repo-srv']);
    assert.equal(await o.engineStartRefusal(), null, 'approval lifts the start refusal');

    const res = await runGeminiProcess({ cwd: worktree, mcpjsonProjectDir: realProject, homeDir: home, bin: fake.bin, prompt: 'hi', noGit: true });
    assert.equal(res.text, 'ok');
    const rec = fake.record();
    assert.ok(rec, 'approved repo server lets agy run');
    assert.deepEqual(Object.keys(JSON.parse(rec.mcpConfig).mcpServers), ['repo-srv']);
  } finally {
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
    if (prevBin === undefined) delete process.env.WORCA_AGY_BIN; else process.env.WORCA_AGY_BIN = prevBin;
  }
});
