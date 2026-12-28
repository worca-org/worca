import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { harvestWork } from '../src/core/no-project-work.mjs';
import { tmpDir } from './helpers/tmp.mjs';

async function fixture() {
  const base = tmpDir('worca-np-work-');
  const workDir = join(base, 'runs', 'abcd1234', 'work');
  const pipelineDir = join(base, 'store', 'p');
  await mkdir(join(workDir, 'charts'), { recursive: true });
  await mkdir(join(workDir, 'node_modules', 'x'), { recursive: true });
  await mkdir(join(workDir, '.claude', 'rules', 'worca'), { recursive: true });
  await mkdir(pipelineDir, { recursive: true });
  await writeFile(join(workDir, 'deck.html'), '<html></html>');
  await writeFile(join(workDir, 'charts', 'headcount.svg'), '<svg/>');
  await writeFile(join(workDir, 'node_modules', 'x', 'i.js'), 'x');
  await writeFile(join(workDir, '.claude', 'rules', 'worca', 'r.md'), 'r');
  return { base, workDir, pipelineDir };
}

test('the work folder MOVES; deps and worca mounts stay unindexed; rel paths are POSIX on every OS', async () => {
  const { base, workDir, pipelineDir } = await fixture();
  const h = await harvestWork({ workDir, pipelineDir });
  assert.deepEqual(h, { ok: true, moved: true, files: ['work/charts/headcount.svg', 'work/deck.html'], bytes: 19, unindexed: 0 });
  assert.equal(existsSync(workDir), false);
  assert.ok(existsSync(join(pipelineDir, 'work', 'node_modules', 'x', 'i.js')), 'kept on disk, just not indexed');
  await rm(base, { recursive: true, force: true });
});

test('a rename that fails across volumes (or on a held handle) falls back to a copy; a failed copy keeps the source', async () => {
  for (const code of ['EXDEV', 'EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY', 'EEXIST']) {
    const { base, workDir, pipelineDir } = await fixture();
    const h = await harvestWork({ workDir, pipelineDir }, { rename: async () => { throw Object.assign(new Error(code), { code }); } });
    assert.equal(h.ok, true, code); assert.equal(h.moved, false, code);
    assert.deepEqual(h.files, ['work/charts/headcount.svg', 'work/deck.html']);
    assert.ok(existsSync(join(pipelineDir, 'work', 'deck.html')));
    await rm(base, { recursive: true, force: true });
  }
  const { base, workDir, pipelineDir } = await fixture();
  const h = await harvestWork({ workDir, pipelineDir }, {
    rename: async () => { throw Object.assign(new Error('x'), { code: 'EXDEV' }); },
    cp: async () => { throw Object.assign(new Error('ENAMETOOLONG: name too long'), { code: 'ENAMETOOLONG' }); },
  });
  assert.deepEqual([h.ok, h.moved, h.error], [false, false, 'ENAMETOOLONG: name too long']);
  assert.ok(existsSync(join(workDir, 'deck.html')), 'the source is never removed on failure');
  await rm(base, { recursive: true, force: true });
});

