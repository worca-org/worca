import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { useGitSandbox } from './helpers/metrics-git.mjs';
import { _testing as syncTesting } from '../src/core/metrics/sync.mjs';
import { _testing as teamGit } from '../src/core/team-branch.mjs';
import { readRecordsFromDir, _testing as readTesting } from '../src/core/metrics/read.mjs';
import { makeRecord } from './fixtures/team-metrics/records.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const root = tmpDir('worca-metrics-read-');
useTempHome(after);

useGitSandbox(before, after);
after(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => { readTesting.reset(); syncTesting.reset(); teamGit.reset(); });

test('malformed lines and unknown v are counted and skipped', async () => {
  const dir = join(root, 'wt');
  mkdirSync(join(dir, '.worca-metrics/runs/2026/09'), { recursive: true });
  writeFileSync(join(dir, '.worca-metrics/runs/2026/09/a.jsonl'), `${JSON.stringify(makeRecord({ id: 'ok' }))}\n{broken\n`);
  writeFileSync(join(dir, '.worca-metrics/runs/2026/09/b.jsonl'), '{"v":9,"id":"future","startedAt":"2026-09-01T00:00:00Z"}\n');
  const r = await readRecordsFromDir(dir);
  assert.deepEqual([r.records.length, r.malformed, r.unknownV, r.files], [1, 1, 1, 2]);
});

