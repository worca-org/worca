// test/secret-env.test.mjs — the one reader of a secret given as NAME_FILE or NAME (src/core/secret-env.mjs). The broker,
// the egress sidecar and Worca's clients of both read their secrets through it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readSecretVar } from '../src/core/secret-env.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const fileOf = (text) => () => text;
const failing = (err) => () => { throw err; };

test('the value comes from the variable, trimmed; unset, blank and non-text are no value and no error', () => {
  assert.deepEqual(readSecretVar({ KEY: '  s3cret \n' }, 'KEY'), { value: 's3cret', error: null });
  for (const env of [{}, { KEY: '' }, { KEY: '   ' }, { KEY: 42 }, { KEY_FILE: '  ' }]) {
    assert.deepEqual(readSecretVar(env, 'KEY', failing(new Error('nothing names a file'))), { value: null, error: null }, JSON.stringify(env));
  }
});

test('the file wins over the variable, and its last newline is dropped', () => {
  const asked = [];
  const readFile = (path, enc) => { asked.push([path, enc]); return 'from-file\n'; };
  assert.deepEqual(readSecretVar({ KEY_FILE: ' /run/secrets/key ', KEY: 'from-variable' }, 'KEY', readFile), { value: 'from-file', error: null });
  assert.deepEqual(asked, [['/run/secrets/key', 'utf8']]);
});

test('an empty or unreadable file is an error that names the variable and the path, never the variable\'s value instead', () => {
  const env = { KEY_FILE: '/run/secrets/key', KEY: 'from-variable' };
  assert.deepEqual(readSecretVar(env, 'KEY', fileOf(' \n')), { value: null, error: 'KEY_FILE (/run/secrets/key) is empty' });
  assert.deepEqual(readSecretVar(env, 'KEY', failing(Object.assign(new Error('no such file, open …'), { code: 'ENOENT' }))),
    { value: null, error: 'KEY_FILE (/run/secrets/key) cannot be read: ENOENT' });
  assert.deepEqual(readSecretVar(env, 'KEY', failing(new Error('disk gone'))), { value: null, error: 'KEY_FILE (/run/secrets/key) cannot be read: disk gone' });
});

test('by default it reads the real file', { skip: process.platform === 'win32' ? 'POSIX modes' : false }, () => {
  const file = join(tmpDir('worca-secret-env-'), 'key');
  writeFileSync(file, 'on-disk\n');
  assert.deepEqual(readSecretVar({ KEY_FILE: file }, 'KEY'), { value: 'on-disk', error: null });
  assert.deepEqual(readSecretVar({ KEY_FILE: `${file}-gone` }, 'KEY'), { value: null, error: `KEY_FILE (${file}-gone) cannot be read: ENOENT` });
  if (process.getuid() !== 0) {   // root reads a file of any mode
    chmodSync(file, 0);
    assert.deepEqual(readSecretVar({ KEY_FILE: file }, 'KEY'), { value: null, error: `KEY_FILE (${file}) cannot be read: EACCES` });
  }
});
