// Why: openArtifactUnder must also refuse a file swapped after the open, or
// it serves another file; no test covers that swap.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, symlinkSync, rmSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { openArtifactUnder } from '../src/core/artifacts.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const POSIX = { skip: process.platform === 'win32' ? 'symlinks and FIFOs' : false };
const root = realpathSync(tmpDir('worca-open-under-'));
after(() => rmSync(root, { recursive: true, force: true }));
const base = join(root, 'run'); mkdirSync(join(base, 'work'), { recursive: true });
const secret = join(root, 'ui.json'); writeFileSync(secret, '{"token":"secret"}');
const read = async (rel) => { const fh = await openArtifactUnder(base, rel); if (!fh) return null; try { return await fh.readFile('utf8'); } finally { await fh.close(); } };

test('a regular file below the base opens', async () => {
  writeFileSync(join(base, 'work', 'report.md'), '# ok\n');
  assert.equal(await read('work/report.md'), '# ok\n');
});

test('a link as the file, or as a folder on the way, never opens', POSIX, async () => {
  symlinkSync(secret, join(base, 'work', 'leak.md'));
  assert.equal(await read('work/leak.md'), null);
  mkdirSync(join(root, 'elsewhere')); writeFileSync(join(root, 'elsewhere', 'plan.md'), 'outside');
  symlinkSync(join(root, 'elsewhere'), join(base, 'plans'));
  assert.equal(await read('plans/plan.md'), null);
});

test('a FIFO is refused at once, never a request held open', POSIX, async () => {
  execFileSync('mkfifo', [join(base, 'work', 'pipe.md')]);
  assert.equal(await read('work/pipe.md'), null);
});
