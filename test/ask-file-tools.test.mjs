import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, symlinkSync, rmSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { createAskFileReader, askFileRoots, AskFileError } from '../src/core/ask/file-deps.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const POSIX = process.platform === 'win32' ? { skip: 'symlinks need privileges on Windows' } : {};
const T = 'ask_00000001';
const root = realpathSync(tmpDir('worca-ask-files-'));
after(() => rmSync(root, { recursive: true, force: true }));
const home = join(root, '.worca-cc');
const wt = join(home, 'ask', T, 'wt', 'w1');
const put = (p, body = 'x\n') => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, body); return p; };
put(join(wt, 'src', 'a.mjs'), 'one\nexport const two = 2;\nthree\n');
put(join(wt, '.env'), 'TOKEN=abc\n');
put(join(wt, 'cfg', 'secrets.json'), '{"k":"v"}\n');
put(join(wt, '.worca-cc', 'store', 'x.log'), 'run log\n');
put(join(wt, '.ssh', 'id_test'), 'PRIVATE\n');
put(join(wt, 'bin.dat'), Buffer.from([0x50, 0x00, 0x51]));
const outside = put(join(root, 'outside.txt'), 'outside\n');
if (process.platform !== 'win32') {
  symlinkSync(outside, join(wt, 'link-out.txt'));
  symlinkSync(join(wt, '.env'), join(wt, 'link-env.txt'));
  symlinkSync(root, join(wt, 'link-dir'));
}
const reader = createAskFileReader({ roots: askFileRoots({ home, threadId: T }), home: wt, redact: (s) => s });

test('a chat reads its own files and refuses: relative, missing, outside the roots, a folder, a binary file, and every denied path', () => {
  const refuse = (path) => assert.throws(() => reader.readFile({ path }), AskFileError, path);
  assert.match(JSON.stringify(reader.readFile({ path: join(wt, 'src', 'a.mjs') })), /export const two/);
  refuse('src/a.mjs');
  refuse(join(wt, 'nope.txt'));
  refuse(outside);
  refuse(join(wt, 'src'));
  refuse(join(wt, 'bin.dat'));
  refuse(join(wt, '.env'));
  refuse(join(wt, 'cfg', 'secrets.json'));
  refuse(join(wt, '.worca-cc', 'store', 'x.log'));
  refuse(join(wt, '.ssh', 'id_test'));
});

test('a symlink out of the roots is refused; one onto a denied file is refused', POSIX, () => {
  assert.throws(() => reader.readFile({ path: join(wt, 'link-out.txt') }), AskFileError);
  assert.throws(() => reader.readFile({ path: join(wt, 'link-env.txt') }), AskFileError);
});
