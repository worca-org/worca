// test/cli-title-locked.test.mjs — `worca run --title`: Smart run naming's title rule on the CLI, as on the New run form
// (docs/feature-flags.md › Smart run naming). Flag on: a given title is kept, so the run never asks for a generated one.
// Flag off: today's behaviour, the generated title is asked for (in mock mode it fails and the run says so in its log).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { useTempHome } from './helpers/temp-home.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { getDb } from '../src/core/db.mjs';

const CLI = resolve(fileURLToPath(import.meta.url), '..', '..', 'src', 'cli', 'worca-cc.mjs');

useTempHome(after, 'worca-cc-clititle-home-');

const scratch = [];
after(() => Promise.all(scratch.map((d) => rm(d, { recursive: true, force: true }))));

const TITLE_CALL = /title generation failed/;

function runWithTitle(flags) {
  const repo = templateRepo('clititle-repo', { branch: 'main', user: true, files: { 'seed.txt': 'seed\n' } });
  const tmp = mkdtempSync(join(tmpdir(), 'worca-cc-clititle-tmp-'));
  scratch.push(repo, tmp);
  const r = spawnSync(process.execPath, [CLI, '--project', repo, '--prompt', 'Add a hello endpoint', '--title', 'My typed title', '--workflow', 'auto', '--mock', '--yes'], {
    env: { ...process.env, WORCA_MOCK: '1', WORCA_FLAGS: flags, TMPDIR: tmp },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const row = getDb().prepare('SELECT title FROM pipelines ORDER BY rowid DESC LIMIT 1').get();
  return { out: `${r.stdout}\n${r.stderr}`, title: row.title };
}

test('flag on: --title is kept and no title is generated', () => {
  const { out, title } = runWithTitle('smartRunNaming');
  assert.equal(title, 'My typed title');
  assert.doesNotMatch(out, TITLE_CALL, 'a locked title never asks the model');
});

test('flag off: --title is still provisional, the generated title is asked for (today\'s behaviour)', () => {
  const { out } = runWithTitle('-smartRunNaming');
  assert.match(out, TITLE_CALL);
});
