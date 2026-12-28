import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { execSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { getDb } from '../src/core/db.mjs';
import { readinessSummary } from '../src/core/repo-readiness/cache.mjs';
import { evaluateAddedProject, getReadiness, reevaluateAllReadiness, reevaluateReadiness } from '../src/core/repo-readiness/projects.mjs';
import { writeReadinessSnapshot } from '../src/core/repo-readiness/snapshot.mjs';
import { readRunManifest } from '../src/core/run-manifest.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const POSIX = { skip: process.platform === 'win32' ? 'the git shim is a POSIX shell script' : false };

async function withGitShim(fn) {
  const shim = tmpDir('readiness-gitshim-');
  const log = join(shim, 'calls.tsv');
  const real = execSync('command -v git', { encoding: 'utf8' }).trim();
  writeFileSync(join(shim, 'git'), `#!/bin/sh\nprintf '%s\\t%s\\n' "$PWD" "$*" >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const prev = process.env.PATH;
  process.env.PATH = `${shim}:${prev}`;
  try {
    return await fn(() => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []));
  } finally {
    process.env.PATH = prev;
    rmSync(shim, { recursive: true, force: true });
  }
}

function folderProject(name) {
  const dir = tmpDir(`readiness-${name}-`);
  writeFileSync(join(dir, 'CLAUDE.md'), '# c');
  after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('getReadiness on a Folder project runs no git, and its CLAUDE.md makes Claude Code ready', POSIX, async () => {
  const dir = folderProject('folder');
  await withGitShim(async (calls) => {
    const report = await getReadiness({ key: 'folder-00000001', name: 'folder', path: dir, exists: true, vcs: 'none' });
    assert.ok(report, 'a report');
    assert.equal(report.engines.claude.level, 'ready');
    assert.equal(report.checks.find((c) => c.id === 'git.repo').status, 'skip');
    assert.deepEqual(calls().filter((l) => l.startsWith(dir) || l.includes(dir)), [], 'no git in the folder');
  });
});

test('the run-start snapshot of a Folder project runs no git', POSIX, async () => {
  const dir = folderProject('snap');
  const runRoot = tmpDir('readiness-snap-run-');
  after(() => rmSync(runRoot, { recursive: true, force: true }));
  mkdirSync(join(runRoot, '.worca'), { recursive: true });
  await withGitShim(async (calls) => {
    await writeReadinessSnapshot({ runRoot, projectDir: dir, projectKey: 'snap-00000001', engine: 'claude', folder: true });
    assert.deepEqual(calls().filter((l) => l.includes(dir)), [], 'no git in the folder');
  });
  const manifest = await readRunManifest(runRoot).catch(() => null);
  if (manifest && manifest.readiness) assert.notEqual(manifest.readiness.level, 'unknown');
});

test('checking readiness again never rejects when the projects cannot be read', async () => {
  const dir = folderProject('unread');
  await getReadiness({ key: 'unread-00000001', name: 'unread', path: dir, exists: true, vcs: 'none' });
  assert.ok(readinessSummary('unread-00000001'));
  getDb().exec('ALTER TABLE projects RENAME TO projects_away');
  try {
    for (const again of [() => reevaluateReadiness('unread-00000001'), reevaluateAllReadiness, () => evaluateAddedProject(dir)]) assert.equal(await again(), undefined);
  } finally { getDb().exec('ALTER TABLE projects_away RENAME TO projects'); }
});
