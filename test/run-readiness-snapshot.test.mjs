import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { execSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { readRunManifest } from '../src/core/run-manifest.mjs';
import { writeReadinessSnapshot, SNAPSHOT_TIMEOUT_MS } from '../src/core/repo-readiness/snapshot.mjs';
import { getCachedOrEvaluate, readinessSummary } from '../src/core/repo-readiness/cache.mjs';
import { writeProjectSettings } from '../src/core/settings-cascade.mjs';
import { projectKey } from '../src/core/store.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

function gitProject() {
  const dir = tmpDir('proj-');
  execSync('git init -q && git config user.email "t@t" && git config user.name "T" && git commit --allow-empty -m "init" -q', { cwd: dir, stdio: 'ignore' });
  return dir;
}

function runRootWith(manifest) {
  const runRoot = tmpDir('run-');
  writeFileSync(join(runRoot, 'run.json'), JSON.stringify(manifest));
  return runRoot;
}

describe('writeReadinessSnapshot', () => {
  it('merges readiness into the existing run.json', async () => {
    const runRoot = runRootWith({ pipelineId: 'p1' });
    const projectDir = gitProject();
    try {
      const recorded = await writeReadinessSnapshot({ runRoot, projectDir, projectKey: 'snap-a', engine: 'claude' });
      const manifest = await readRunManifest(runRoot);
      assert.equal(manifest.pipelineId, 'p1', 'merge keeps existing manifest data');
      assert.deepEqual(manifest.readiness, recorded);
      assert.equal(manifest.readiness.engine, 'claude');
      assert.equal(typeof manifest.readiness.level, 'string');
      assert.ok(Array.isArray(manifest.readiness.failing));
      assert.equal(manifest.readiness.catalogVersion, 2);
    } finally {
      rmSync(runRoot, { recursive: true, force: true });
      rmSync(projectDir, { recursive: true, force: true });
    }
  });

  it('records the level of the run engine, not the primary one', async () => {
    const runRoot = runRootWith({});
    const projectDir = gitProject();
    try {
      writeFileSync(join(projectDir, 'AGENTS.md'), '# a');
      execSync('git add -A && git commit -m x -q', { cwd: projectDir, stdio: 'ignore' });
      await writeReadinessSnapshot({ runRoot, projectDir, projectKey: 'snap-b', engine: 'codex' });
      assert.equal((await readRunManifest(runRoot)).readiness.engine, 'codex');
    } finally {
      rmSync(runRoot, { recursive: true, force: true });
      rmSync(projectDir, { recursive: true, force: true });
    }
  });

  it('judges the run engine even when the project marks it Not used, and folds in repository failures', async () => {
    const runRoot = runRootWith({});
    const projectDir = gitProject();
    try {
      writeFileSync(join(projectDir, 'CLAUDE.md'), '# c');
      writeFileSync(join(projectDir, 'package.json'), '{}');
      writeFileSync(join(projectDir, 'package-lock.json'), '{}');
      execSync('git add -A && git commit -m x -q', { cwd: projectDir, stdio: 'ignore' });
      writeProjectSettings({ projectDir, projectKey: 'snap-u' }, { 'readiness.tools': { codex: 'unused' } });
      const r = await writeReadinessSnapshot({ runRoot, projectDir, projectKey: 'snap-u', engine: 'codex' });
      assert.equal(r.engine, 'codex');
      assert.equal(r.level, 'not-ready');
      assert.ok(r.failing.includes('instructions.present'));
      assert.ok(r.failing.includes('commands.test'), 'repository failures are part of the run snapshot');
    } finally {
      rmSync(runRoot, { recursive: true, force: true });
      rmSync(projectDir, { recursive: true, force: true });
    }
  });

  it('a ready tool still records partial when the repository is partial', async () => {
    const runRoot = runRootWith({});
    const projectDir = gitProject();
    try {
      writeFileSync(join(projectDir, 'CLAUDE.md'), '# c');
      writeFileSync(join(projectDir, 'package.json'), '{}');
      writeFileSync(join(projectDir, 'package-lock.json'), '{}');
      execSync('git add -A && git commit -m x -q', { cwd: projectDir, stdio: 'ignore' });
      const r = await writeReadinessSnapshot({ runRoot, projectDir, projectKey: 'snap-p', engine: 'claude' });
      assert.equal(r.level, 'partial');
    } finally {
      rmSync(runRoot, { recursive: true, force: true });
      rmSync(projectDir, { recursive: true, force: true });
    }
  });

  it('applies the project readiness.ignore list from the project settings layer', async () => {
    const runRoot = runRootWith({});
    const projectDir = gitProject();
    try {
      await writeReadinessSnapshot({ runRoot, projectDir, projectKey: 'snap-c', engine: 'claude' });
      const before = (await readRunManifest(runRoot)).readiness.failing;
      assert.ok(before.includes('instructions.present'), 'a bare repo fails instructions.present');
      writeProjectSettings({ projectDir, projectKey: 'snap-c' }, { 'readiness.ignore': ['instructions.present'] });
      await writeReadinessSnapshot({ runRoot, projectDir, projectKey: 'snap-c', engine: 'claude' });
      assert.ok(!(await readRunManifest(runRoot)).readiness.failing.includes('instructions.present'));
    } finally {
      rmSync(runRoot, { recursive: true, force: true });
      rmSync(projectDir, { recursive: true, force: true });
    }
  });

  it('never touches the shared cache entry the Projects chip reads', async () => {
    const runRoot = runRootWith({});
    const projectDir = gitProject();
    try {
      await getCachedOrEvaluate({ dir: projectDir, projectKey: 'snap-d', ignore: ['instructions.present'] });
      const chip = readinessSummary('snap-d');
      await writeReadinessSnapshot({ runRoot, projectDir, projectKey: 'snap-d', engine: 'codex', ignore: [] });
      assert.deepEqual(readinessSummary('snap-d'), chip);
    } finally {
      rmSync(runRoot, { recursive: true, force: true });
      rmSync(projectDir, { recursive: true, force: true });
    }
  });

  it('does not write a snapshot when readiness is disabled', async () => {
    const runRoot = runRootWith({});
    const projectDir = gitProject();
    const orig = process.env.WORCA_READINESS;
    try {
      process.env.WORCA_READINESS = '0';
      assert.equal(await writeReadinessSnapshot({ runRoot, projectDir, projectKey: 'snap-e', engine: 'claude' }), null);
      assert.ok(!(await readRunManifest(runRoot)).readiness);
    } finally {
      if (orig === undefined) delete process.env.WORCA_READINESS; else process.env.WORCA_READINESS = orig;
      rmSync(runRoot, { recursive: true, force: true });
      rmSync(projectDir, { recursive: true, force: true });
    }
  });

  it('swallows evaluation failures and records nothing', async () => {
    const runRoot = runRootWith({});
    const projectDir = gitProject();
    try {
      // resolve() throws on a non-string dir; an undeclared engine yields no row to record.
      assert.equal(await writeReadinessSnapshot({ runRoot, projectDir: 42, projectKey: 'snap-f', engine: 'claude' }), null);
      assert.equal(await writeReadinessSnapshot({ runRoot, projectDir, projectKey: 'snap-f', engine: 'no-such-engine' }), null);
      assert.ok(!(await readRunManifest(runRoot)).readiness);
      assert.ok(readdirSync(runRoot).includes('run.json'));
      assert.equal(JSON.parse(readFileSync(join(runRoot, 'run.json'), 'utf8')).readiness, undefined);
    } finally {
      rmSync(runRoot, { recursive: true, force: true });
      rmSync(projectDir, { recursive: true, force: true });
    }
  });

  it('a run records its own engine in its run.json, never the shared cache, and a slow git holds it no longer than the cap', async () => {
    const projectDir = gitProject();
    writeFileSync(join(projectDir, 'CLAUDE.md'), '# c');
    execSync('git add -A && git commit -m x -q', { cwd: projectDir, stdio: 'ignore' });
    /** The run.json a run has when its first step would start. */
    const atFirstStep = async (engine) => {
      let manifest = null;
      const orch = createOrchestrator({ projectDir, prompt: 'demo', auto: true, guardrailsId: 'permissive', claude: { mock: true, engine } });
      orch._engineRun = async () => { manifest = await readRunManifest(orch.runRoot); return 'done'; };
      const end = await orch.run();
      assert.equal(end.status, 'done', end.error);
      return manifest;
    };
    const kept = { root: process.env.WORCA_RUN_ROOT, path: process.env.PATH };
    process.env.WORCA_RUN_ROOT = 'detached';
    try {
      for (const engine of ['claude', 'codex']) {
        const m = await atFirstStep(engine);
        assert.equal(m.readiness?.engine, engine);
        assert.equal(m.members[0].projectKey, projectKey(projectDir), `${engine}: the setup's own facts are still there`);
      }
      assert.equal(readinessSummary(projectKey(projectDir)), null, 'the Projects chip keeps what it had: nothing');

      if (process.platform === 'win32') return;   // the git shim is a POSIX shell script
      // Only the snapshot lists the tracked files this way: git answers everything else as usual.
      const shim = tmpDir('snap-slowgit-');
      const git = execSync('command -v git', { encoding: 'utf8' }).trim();
      writeFileSync(join(shim, 'git'), `#!/bin/sh\ncase "$*" in *"ls-files -z") echo asked >> "${shim}/asked"; exec sleep 15;; esac\nexec "${git}" "$@"\n`, { mode: 0o755 });
      process.env.PATH = `${shim}:${kept.path}`;
      const t0 = Date.now();
      const slow = await atFirstStep('claude');
      assert.ok(existsSync(join(shim, 'asked')), 'the slow git was asked');
      assert.ok(Date.now() - t0 < 10_000, `took ${Date.now() - t0} ms`);
      assert.ok(slow.members.length, 'the run went on');
    } finally {
      process.env.PATH = kept.path;
      if (kept.root === undefined) delete process.env.WORCA_RUN_ROOT; else process.env.WORCA_RUN_ROOT = kept.root;
      rmSync(projectDir, { recursive: true, force: true });
    }
  });

  it('SNAPSHOT_TIMEOUT_MS is at most 1500', () => {
    assert.ok(SNAPSHOT_TIMEOUT_MS <= 1500);
  });

  it('the snapshot never holds a run start past its cap', { skip: process.platform === 'win32' ? 'the git shim is a POSIX shell script' : false }, async () => {
    const shim = tmpDir('snap-gitshim-');
    writeFileSync(join(shim, 'git'), '#!/bin/sh\nexec sleep 10\n', { mode: 0o755 });
    const projectDir = tmpDir('proj-');
    const runRoot = runRootWith({ pipelineId: 'p-cap' });
    const prev = process.env.PATH;
    process.env.PATH = `${shim}:${prev}`;
    try {
      const t0 = Date.now();
      await writeReadinessSnapshot({ runRoot, projectDir, projectKey: 'snap-cap', engine: 'claude' });
      assert.ok(Date.now() - t0 < 5000, `took ${Date.now() - t0} ms`);
      const manifest = await readRunManifest(runRoot);
      assert.equal(manifest.pipelineId, 'p-cap');
      assert.notEqual(manifest.readiness?.level, 'not-ready', 'a git timeout is never recorded as not-ready');
    } finally {
      process.env.PATH = prev;
      for (const d of [shim, projectDir, runRoot]) rmSync(d, { recursive: true, force: true });
    }
  });
});
