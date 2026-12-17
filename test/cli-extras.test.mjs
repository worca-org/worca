// test/cli-extras.test.mjs — `worca --extras a,b` started now (#1484): same-name files each reach the run's extras/
// folder under their own names, and a file that cannot be copied is named on the terminal while the run still starts.
// The --at side is in test/cli-schedule.test.mjs.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { useTempHome } from './helpers/temp-home.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { getDb } from '../src/core/db.mjs';
import { runDirForRow } from '../src/core/artifacts.mjs';

const CLI = resolve(fileURLToPath(import.meta.url), '..', '..', 'src', 'cli', 'worca-cc.mjs');
useTempHome(after, 'worca-cc-cliextras-home-');
const repo = templateRepo('cliextras-repo', { branch: 'main', user: true, files: { 'seed.txt': 'seed\n' } });
after(() => rm(repo, { recursive: true, force: true }));

const runCli = (args) => spawnSync(process.execPath, [CLI, ...args], {
  env: { ...process.env, WORCA_MOCK: '1' }, encoding: 'utf8', cwd: repo,
});
const latest = () => getDb().prepare('SELECT * FROM pipelines ORDER BY rowid DESC LIMIT 1').get();

test('worca --extras a/notes.md,b/notes.md started now copies both into the run\'s extras folder', async () => {
  mkdirSync(join(repo, 'a')); mkdirSync(join(repo, 'b'));
  writeFileSync(join(repo, 'a', 'notes.md'), 'AAA');
  writeFileSync(join(repo, 'b', 'notes.md'), 'BBB');
  const r = runCli(['--project', repo, '--prompt', 'Same-name extras', '--extras', 'a/notes.md,b/notes.md', '--workflow', 'auto', '--mock', '--yes']);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const row = latest();
  assert.deepEqual(JSON.parse(row.extras_names), ['notes.md', 'notes-2.md']);
  const dir = await runDirForRow(row);
  assert.equal(readFileSync(join(dir, 'extras', 'notes.md'), 'utf8'), 'AAA');
  assert.equal(readFileSync(join(dir, 'extras', 'notes-2.md'), 'utf8'), 'BBB');
});

test('a missing --extras file: the run still starts and the terminal names it', async () => {
  const r = runCli(['--project', repo, '--prompt', 'Missing extra', '--extras', 'a/notes.md,nope/gone.md', '--workflow', 'auto', '--mock', '--yes']);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout + r.stderr, /Could not copy the attached file ".*gone\.md" \(ENOENT\); the run starts without it\./);
  const row = latest();
  assert.equal(row.prompt, 'Missing extra');
  assert.deepEqual(JSON.parse(row.extras_names), ['notes.md']);
  assert.ok(existsSync(join(await runDirForRow(row), 'extras', 'notes.md')));
});
