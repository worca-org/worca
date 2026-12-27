import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { copyRegularFile, openFolderIn, readRegularText, readRegularTextSync } from '../src/core/regular-file.mjs';
import { swappedWhileOpened } from './helpers/folder-flipper.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const POSIX = { skip: process.platform === 'win32' };

test('with a root, what counts is where the opened file is: a folder swapped for a link only while it is opened leads nowhere', POSIX, async () => {
  const base = realpathSync(tmpDir('worca-regular-'));
  const [root, vault, out] = [join(base, 'project'), join(base, 'vault'), join(base, 'copy')];
  mkdirSync(join(root, 'docs'), { recursive: true });
  mkdirSync(vault);
  writeFileSync(join(root, 'docs', 'a.md'), 'IN');
  writeFileSync(join(vault, 'a.md'), 'SECRET');
  symlinkSync('docs/a.md', join(root, 'link.md'));
  symlinkSync(join(vault, 'a.md'), join(root, 'out.md'));
  const file = join(root, 'docs', 'a.md');
  const code = (fn) => Promise.resolve().then(fn).then(() => 'read', (err) => err.code);
  assert.equal(await readRegularText(file, { root }), 'IN');
  assert.equal(await readRegularText(join(root, 'link.md'), { root, follow: true }), 'IN', 'a link that stays in the folder');
  assert.equal(await code(() => readRegularText(join(root, 'out.md'), { root, follow: true })), 'EOUTSIDE');
  assert.equal(await code(() => readRegularTextSync(join(root, 'out.md'), { root, follow: true })), 'EOUTSIDE');
  assert.equal(await code(() => readRegularText(file, { root: '' })), 'EOUTSIDE', 'no folder holds nothing');
  assert.equal(await code(() => readRegularText(file, { root: join(root, 'doc') })), 'EOUTSIDE', 'a name that only starts the same');
  const { result, flips } = await swappedWhileOpened({ folder: join(root, 'docs'), target: vault }, async () => [
    await readRegularText(file), await code(() => readRegularText(file, { root })), await code(() => readRegularTextSync(file, { root })),
    await code(() => copyRegularFile(file, out, { root })), await code(() => openFolderIn(root, join(root, 'docs'))),
  ]);
  assert.deepEqual(result, ['SECRET', 'EOUTSIDE', 'EOUTSIDE', 'EOUTSIDE', 'EOUTSIDE'], 'without a root the swap is read, so the rows prove something');
  assert.equal(flips, 5);
  assert.equal(existsSync(out), false);
});
