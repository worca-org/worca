import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createPr, _testing as gitInfo } from '../src/core/git-info.mjs';
import { checkRows } from './helpers/rows.mjs';

afterEach(() => gitInfo.reset());

const okOut = (stdout) => Promise.resolve({ ok: true, stdout, stderr: '', code: 0 });
const fail = (stderr, code = 1) => Promise.resolve({ ok: false, stdout: '', stderr, code });

const EXISTS = 'a pull request for branch "me:feat/x" into branch "main" already exists:\nhttps://github.com/up/repo/pull/9';

test('createPr "already exists": recovered via gh pr view owner:branch --repo, else the URL from stderr; other failures pass through', async () => {
  await checkRows([
    { name: 'createPr recovers an existing cross-repo PR via gh pr view owner:branch --repo', run: async () => {
      const seen = [];
      gitInfo.setRunner((cmd, args) => {
        seen.push([cmd, ...args]);
        if (args[1] === 'create') return fail(EXISTS);
        return okOut('https://github.com/up/repo/pull/9\n');
      });
      const r = await createPr({ projectDir: '/repo', base: 'main', head: 'feat/x', title: 'T', repo: 'up/repo', headOwner: 'me' });
      assert.deepEqual(r, { ok: true, url: 'https://github.com/up/repo/pull/9', existed: true });
      assert.deepEqual(seen[1], ['gh', 'pr', 'view', 'me:feat/x', '--repo', 'up/repo', '--json', 'url', '-q', '.url']);
    } },
    { name: 'createPr falls back to the URL gh printed in stderr when the recovery view fails', run: async () => {
      gitInfo.setRunner((cmd, args) => (args[1] === 'create' ? fail(EXISTS) : fail('no pull requests found')));
      const r = await createPr({ projectDir: '/repo', base: 'main', head: 'feat/x', title: 'T', repo: 'up/repo', headOwner: 'me' });
      assert.deepEqual(r, { ok: true, url: 'https://github.com/up/repo/pull/9', existed: true });
      gitInfo.setRunner(() => fail('boom'));
      assert.deepEqual(await createPr({ projectDir: '/repo', base: 'main', head: 'feat/x', title: 'T' }), { ok: false, error: 'boom' });
    } },
    { name: 'createPr with draft: true on "already exists" still recovers the open PR (existed: true)', run: async () => {
      const seen = [];
      gitInfo.setRunner((cmd, args) => {
        seen.push([cmd, ...args]);
        if (args[1] === 'create') return fail('a pull request for branch "feat/x" into branch "main" already exists:\nhttps://github.com/up/repo/pull/3');
        return okOut('https://github.com/up/repo/pull/3\n');
      });
      const r = await createPr({ projectDir: '/repo', base: 'main', head: 'feat/x', title: 'T', repo: 'up/repo', draft: true });
      assert.deepEqual(r, { ok: true, url: 'https://github.com/up/repo/pull/3', existed: true });
      assert.ok(seen[0].includes('--draft'));
      assert.deepEqual(seen[1].slice(0, 3), ['gh', 'pr', 'view'], 'the recovery view never carries --draft');
      assert.ok(!seen[1].includes('--draft'));
    } },
  ]);
});

