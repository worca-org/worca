import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { runOpencodeProcess } from '../src/core/engines/opencode.mjs';
import { fakeOpencode } from './helpers/fake-opencode.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { withEnv } from './helpers/with-env.mjs';

const POSIX = process.platform === 'win32' ? { skip: 'POSIX shell fixtures' } : {};
useTempHome(after);
const dirs = [];
const tmp = () => { const d = tmpDir('worca-opencode-'); dirs.push(d); return d; };
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const OPT_IN = 'WORCA_OPENCODE_ALLOW_DEFAULT_MODEL';

test('OpenCode without a model does not start, unless the user opted in: its own pick could be a paid one', POSIX, async () => {
  const fake = fakeOpencode(tmp(), 'done');
  await withEnv({ [OPT_IN]: undefined }, async () => {
    await assert.rejects(runOpencodeProcess({ cwd: tmp(), bin: fake.bin, prompt: 'x' }));
    await assert.rejects(runOpencodeProcess({ cwd: tmp(), bin: fake.bin, prompt: 'x', model: '  ' }));
    assert.equal(fake.record(), null, 'never spawned');
  });
  await withEnv({ [OPT_IN]: '1' }, async () => assert.equal((await runOpencodeProcess({ cwd: tmp(), bin: fake.bin, prompt: 'x' })).text, 'done'));
});
