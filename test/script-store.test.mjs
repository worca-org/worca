import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { createScript, deleteScript, duplicateScript, readScript, updateScript, userScriptsDir } from '../src/core/script-store.mjs';

useTempHome(after);

const NODE_META = { metaVersion: 2, key: 'lint', displayName: 'Lint', description: 'lints', runtime: 'node',
  inputs: [{ id: 'done', type: 'void', required: false }],
  outputs: [{ id: 'log', type: 'md', when: 'always', filename: 'lint-cycle{cycle}.md' }] };
const SRC = 'export default async function () {\n  return { summary: "ok" };\n}\n';
test('a script whose sidecar is damaged keeps its name: neither a new script nor a copy is written over its program', async () => {
  await createScript({ meta: NODE_META, source: SRC, by: 'ui' });
  const at = (name) => join(userScriptsDir(), name);
  const good = readFileSync(at('lint.meta.json'), 'utf8');
  for (const damaged of [good.slice(0, -4), JSON.stringify({ ...JSON.parse(good), runtime: 'nod' })]) {
    writeFileSync(at('lint.meta.json'), damaged);
    await assert.rejects(() => createScript({ meta: NODE_META, source: '// another\n', by: 'ui' }), { code: 'JSON_UNREADABLE' });
    await assert.rejects(() => duplicateScript('shell', 'lint', 'ui'), { code: 'JSON_UNREADABLE' });
    assert.equal(readFileSync(at('lint.meta.json'), 'utf8'), damaged);
  }
  assert.equal(readFileSync(at('lint.mjs'), 'utf8'), SRC);
  writeFileSync(at('lint.meta.json'), good);
  await deleteScript('lint');

  await createScript({ meta: { ...NODE_META, runtime: 'shell' }, source: 'echo one\n', sourceWin32: 'echo win\n' });
  await updateScript('lint', { source: 'echo two\n' });
  const { source, sourceWin32 } = await readScript('lint');
  assert.deepEqual({ source, sourceWin32 }, { source: 'echo two\n', sourceWin32: 'echo win\r\n' }, 'an edit of the program for macOS and Linux leaves the one for Windows');
});
