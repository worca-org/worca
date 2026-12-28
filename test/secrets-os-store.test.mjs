import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { osItemName } from '../src/core/secrets/os-store.mjs';
import { writeFakeState } from './helpers/os-store-fake.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const ROOT = tmpDir('worca-os-store-');
after(() => rmSync(ROOT, { recursive: true, force: true, maxRetries: 5 }));
const STATE = join(ROOT, 'fake', 'state.json');
writeFakeState(STATE, { state: 'available' });

const HOME_A = join(ROOT, 'home-a');
mkdirSync(HOME_A, { recursive: true });

test('the key item of a home keeps the name it always had: under another one no existing vault opens', { skip: process.platform === 'win32' }, () => {
  assert.deepEqual(osItemName('/worca-no-such-folder/.worca-cc', { platform: 'linux' }), { service: 'worca-cc', account: 'vault-key-324549dea5e45ef3' });
});

