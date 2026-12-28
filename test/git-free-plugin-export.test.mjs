import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, lstatSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { exportVersion } from '../src/core/plugin-repo.mjs';
import { _testing as ghTesting } from '../src/core/git-free/github.mjs';
import { fakeGithub } from './helpers/fake-github.mjs';
import { withNoGit } from './helpers/git-off.mjs';

useTempHome(after);
const POSIX = process.platform !== 'win32';

const gh = await fakeGithub();
ghTesting.setFetch(gh.fetch);
after(() => { ghTesting.reset(); gh.close(); });
const MANIFEST = (name) => JSON.stringify({ name, version: '0.1.0',
  taskSources: [{ id: 'src', module: './index.mjs', inputs: [{ key: 'task', type: 'task-browser' }] }] });
const INDEX = 'export default () => ({ async validateConfig(){return {ok:true};} });\n';

function treeOf(dir) {
  const out = {};
  for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const p = join(e.parentPath ?? e.path, e.name);
    const rel = p.slice(dir.length + 1).split('\\').join('/');
    const st = lstatSync(p);
    out[rel] = st.isSymbolicLink() ? { kind: 'link', target: readlinkSync(p) }
      : st.isDirectory() ? { kind: 'dir' } : { kind: 'file', mode: st.mode & 0o777, text: readFileSync(p, 'utf8') };
  }
  return out;
}

test('exportVersion over HTTPS writes the tree git archive writes: files, modes, CRLF, internal links; escaping links removed', async (t) => {
  const files = {
    'plugins/alpha/worca-cc-plugin.json': MANIFEST('alpha-plugin'), 'plugins/alpha/index.mjs': INDEX,
    'plugins/alpha/bin/run.sh': { exec: '#!/bin/sh\necho hi\n' }, 'plugins/alpha/docs/a.md': 'a\r\nb\r\n',
    ...(POSIX ? { 'plugins/alpha/docs/link.md': { link: 'a.md' }, 'plugins/alpha/out': { link: '../../../outside' }, 'plugins/alpha/lib': { link: '../beta' } } : {}),
    'plugins/beta/x.mjs': 'x\n',
  };
  const { bare, sha } = gh.repo('acme/exp', { files });
  gh.tag('acme/exp', 'v1', sha);
  const viaGit = await exportVersion('alpha-git', sha, { repoUrl: bare, subdir: 'plugins/alpha' });
  withNoGit(t);
  const viaHttps = await exportVersion('alpha-https', sha, { repoUrl: 'https://github.com/acme/exp', subdir: 'plugins/alpha' });
  assert.deepEqual(treeOf(viaHttps.versionDir), treeOf(viaGit.versionDir));
  assert.deepEqual([...viaHttps.warnings].sort(), [...viaGit.warnings].sort());
  assert.deepEqual(viaHttps.warnings, POSIX ? ['removed symlink escaping the export dir: lib', 'removed symlink escaping the export dir: out'] : []);
  const byTag = await exportVersion('alpha-tag', 'v1', { repoUrl: 'https://github.com/acme/exp', subdir: 'plugins/alpha' });
  assert.deepEqual([treeOf(byTag.versionDir), byTag.warnings], [treeOf(viaHttps.versionDir), viaHttps.warnings]);
  assert.equal(readFileSync(join(viaHttps.versionDir, 'docs', 'a.md'), 'utf8'), 'a\r\nb\r\n');
  assert.equal(existsSync(join(viaHttps.versionDir, '.git')), false);
  assert.equal(viaHttps.versionDir.endsWith(join('alpha-https', 'versions', sha.slice(0, 7))), true);
});

