import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { realpath, symlink } from 'node:fs/promises';

import { readText } from '../src/core/workspace-map/files.mjs';
import { createFileCache, verifyFact } from '../src/core/workspace-map/verify.mjs';
import { makeRepos } from './helpers/wsmap-p1-repos.mjs';

const ws = await makeRepos({
  web: {
    'src/api.ts': "import x from 'y';\n\nexport const a = 1;\n\nconst url = '/invoices/' + id;\nfetch(url);\n\n// end\n",
    'bin.dat': Buffer.from([1, 2, 0, 3]),
    'big.txt': 'x'.repeat(100),
  },
});
after(() => ws.cleanup());
const web = ws.members[0].dir;

test('readText: text only — missing, oversized, binary and symlinked files are null', async () => {
  assert.match(await readText(web, 'src/api.ts'), /fetch\(url\)/);
  assert.equal(await readText(web, 'nope.ts'), null);
  assert.equal(await readText(web, 'bin.dat'), null);
  assert.equal(await readText(web, 'big.txt', { maxBytes: 10 }), null);
  assert.equal(await readText(web, '../web/src/api.ts'), null);
  if (process.platform !== 'win32') {
    await symlink('/etc/hosts', join(web, 'link.txt'));
    assert.equal(await readText(web, 'link.txt'), null, 'a symlink is never followed out of the member');
    await symlink(join(web, 'src', 'api.ts'), join(web, 'inner-link.ts'));
    assert.equal(await readText(web, 'inner-link.ts'), null, 'nor at all (lstat): even one that points inside the member');
    await symlink('/etc', join(web, 'etc-link'));
    assert.equal(await readText(web, 'etc-link/hosts'), null, 'nor is a symlinked directory');
    assert.equal((await verifyFact(web, { file: 'etc-link/hosts', line: 1, match: 'localhost' }, { cache: createFileCache() })).reason, 'unreadable');
    const realRoot = await realpath(web);
    assert.equal(await readText(web, 'etc-link/hosts', { realRoot }), null, 'with a precomputed real root too');
    assert.match(await readText(web, 'src/api.ts', { realRoot }), /fetch\(url\)/);
  }
});

