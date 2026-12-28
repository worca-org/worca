import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { createRunLogWriter, appendRunLog } from '../src/core/run-log.mjs';
import { persistResults, persistDiffPatch } from '../src/core/results.mjs';
import { appendDirection } from '../src/core/directions.mjs';
import { writeTryExcludes } from '../src/core/workflow-tests/try-excludes.mjs';

useTempHome(after);
const POSIX = { skip: process.platform === 'win32' };
const mkfifo = (p) => assert.equal(spawnSync('mkfifo', [p]).status, 0);
function privateFile() {
  const file = join(tmpDir('worca-private-'), 'settings.json');
  writeFileSync(file, 'mine');
  return { file, untouched: (what) => assert.equal(readFileSync(file, 'utf8'), 'mine', what) };
}

const RUN_WRITES = [
  ['live-log.ndjson', async (dir) => { const w = createRunLogWriter(); w.bind(dir); w.push({ text: 'x' }); await w.close(); }],
  ['live-log.ndjson', (dir) => appendRunLog(dir, { text: 'x' })],
  ['results.json', (dir) => persistResults(dir, { summary: {} })],
  ['diff-patch.patch', (dir) => persistDiffPatch(dir, 'patch')],
  ['directions.ndjson', (dir) => appendDirection(dir, { text: 'x' })],
  ['try-excludes.json', (dir) => writeTryExcludes(dir, { setup: ['x'] })],
];

test('a file Worca writes into a run folder goes past no link an agent planted at its name, and waits on no pipe', POSIX, async () => {
  for (const [name, write] of RUN_WRITES) {
    const mine = privateFile();
    const linked = tmpDir('worca-run-');
    symlinkSync(mine.file, join(linked, name));
    await Promise.resolve(write(linked)).catch(() => {});
    mine.untouched(name);
    const piped = tmpDir('worca-run-');
    mkfifo(join(piped, name));
    let timer;
    const settled = Promise.resolve(write(piped)).then(() => 'settled', () => 'settled');
    assert.equal(await Promise.race([settled, new Promise((r) => { timer = setTimeout(r, 3000, 'waited'); })]), 'settled', name);
    clearTimeout(timer);
  }
});


