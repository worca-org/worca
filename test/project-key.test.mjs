// test/project-key.test.mjs
// The shape of a project's store key (`<slug>-<8 hex>`) is written once, in src/shared/project-key.mjs. The two core
// modules other code imports it from hand out that same pattern, and no file in src/ or ui/ types a copy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const HOME = 'src/shared/project-key.mjs';

test('a store key is a lowercase slug, a dash and eight hex digits', async () => {
  const { PROJECT_KEY_RE } = await import('../src/shared/project-key.mjs');
  for (const key of ['demo-0123abcd', 'my-app-deadbeef', '9-00000000']) assert.ok(PROJECT_KEY_RE.test(key), key);
  for (const key of ['', 'demo', '-demo-0123abcd', 'Demo-0123abcd', 'demo-0123ABCD', 'demo-0123abc', 'demo-0123abcde',
    'workspaces/wks-a-0123abcd', '../demo-0123abcd', 'demo_x-0123abcd']) assert.ok(!PROJECT_KEY_RE.test(key), key);
});

test('the store and the team metrics hand out the shared pattern', async () => {
  const { PROJECT_KEY_RE } = await import('../src/shared/project-key.mjs');
  assert.equal((await import('../src/core/store.mjs')).PROJECT_KEY_RE, PROJECT_KEY_RE);
  assert.equal((await import('../src/core/metrics/read.mjs')).PROJECT_KEY_RE, PROJECT_KEY_RE);
});

test('no file under src/ or ui/ types its own copy of the whole pattern', () => {
  const files = ['src', 'ui'].flatMap((top) => readdirSync(join(ROOT, top), { recursive: true })
    .map((name) => `${top}/${String(name).replaceAll('\\', '/')}`))
    .filter((name) => /\.(mjs|cjs|js)$/.test(name) && !name.includes('/vendor/'));
  assert.ok(files.length > 500, 'the walk reaches the tree');
  const copy = '/^[a-z0-9][a-z0-9-]*-[0-9a-f]{8}$/';
  assert.deepEqual(files.filter((name) => readFileSync(join(ROOT, name), 'utf8').includes(copy)), [HOME]);
});
