import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile, rm, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { uncommittedPatch } from '../src/core/git-info.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const created = [];
after(() => Promise.all(created.map((d) => rm(d, { recursive: true, force: true }))));
const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
const repo = () => { const d = templateRepo('ucp', { branch: 'main', user: true, files: { 'a.txt': 'one\n', 'b.txt': 'bee\n' } }); created.push(d); return d; };
const outDir = async () => { const d = tmpDir('worca-cc-ucp-out-'); created.push(d); return d; };
const indexState = (dir) => [git(dir, ['diff', '--cached', '--name-status']).stdout, git(dir, ['status', '--porcelain']).stdout];

test('edits, deletions and untracked files land in the patch; the real index is untouched', async () => {
  const dir = repo();
  await writeFile(join(dir, 'a.txt'), 'one\ntwo\n');
  await unlink(join(dir, 'b.txt'));
  await writeFile(join(dir, 'new.txt'), 'brand new\n');
  await writeFile(join(dir, 'staged.txt'), 'staged by the person\n');
  git(dir, ['add', 'staged.txt']);
  const before = indexState(dir);
  const out = join(await outDir(), 'u.patch');
  const r = await uncommittedPatch(dir, { base: 'refs/heads/main', outFile: out });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.file, out);
  const patch = await readFile(out, 'utf8');
  assert.match(patch, /\+two/);
  assert.match(patch, /deleted file mode[\s\S]*b\.txt|b\.txt[\s\S]*deleted file mode/);
  assert.match(patch, /new\.txt[\s\S]*\+brand new/);
  assert.match(patch, /staged\.txt/);
  assert.deepEqual(indexState(dir), before, 'neither the index nor the status changed');
  assert.equal(existsSync(`${out}.part`), false);
});

