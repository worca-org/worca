import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, existsSync, rmSync, realpathSync, symlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { fakeCodex } from './helpers/fake-codex.mjs';
import { runCodexProcess } from '../src/core/engines/codex.mjs';
import { writableRootsInWorcaHome } from '../src/core/engines/spawn.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { respelledTmpDir, tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const POSIX = { skip: process.platform === 'win32' };
const dirs = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = realpathSync(tmpDir('codex-g-')); dirs.push(d); return d; };

test('writableRootsInWorcaHome: only the run store and a run\'s own folder may be writable inside Worca\'s home', POSIX, () => {
  const home = join(tmp(), '.worca-cc'); const out = tmp();
  mkdirSync(join(home, 'store', 'proj-1', 'pipelines', 'p1'), { recursive: true });
  const ok = [join(home, 'store', 'proj-1', 'plans'), join(home, 'store', 'proj-1', 'pipelines', 'p1'), join(home, 'store', 'proj-1', 'pipelines', 'p1', 'memory-fix'),
    join(home, 'store', 'workspaces', 'ws-1', 'reviews'), join(home, 'runs', 'p1'), join(home, 'runs', 'p1', 'repos', 'a'), join(out, 'mem')];
  assert.deepEqual(writableRootsInWorcaHome({ cwd: join(home, 'runs', 'p1'), roots: ok, home }), []);
  const bad = [home, join(home, 'plugins', 'x'), join(home, 'mcp'), join(home, 'policy'), join(home, 'engines', 'codex'),
    join(home, 'store'), join(home, 'runs'), dirname(home), join(home, 'store', '..', 'scripts')];
  assert.deepEqual(writableRootsInWorcaHome({ roots: bad, home }), bad);
  assert.deepEqual(writableRootsInWorcaHome({ cwd: dirname(home), roots: [], home }), [dirname(home)], 'a cwd holding the home is writable too');
  assert.deepEqual(writableRootsInWorcaHome({ cwd: join(home, 'tmp', 'job'), roots: [], home }), [], 'a cwd inside the home is the job\'s own');
  const link = join(out, 'link'); symlinkSync(home, link);
  assert.deepEqual(writableRootsInWorcaHome({ roots: [join(link, 'plugins'), join(link, 'store', 'proj-1', 'plans')], home }), [join(link, 'plugins')]);
  const { disk, typed } = respelledTmpDir('worca-codex-typed-');
  mkdirSync(join(disk, '.worca-cc', 'plugins'), { recursive: true });
  for (const { how, path } of typed) for (const [at, own] of [[path, disk], [disk, path]]) {
    const its = (...p) => join(at, '.worca-cc', ...p);
    assert.deepEqual(writableRootsInWorcaHome({ cwd: at, roots: [its('plugins'), its('store'), its('store', 'proj-1', 'plans'), its('new')], home: join(own, '.worca-cc') }),
      [at, its('plugins'), its('store'), its('new')], how);
  }
});

test('runCodexProcess refuses a writable root inside Worca\'s home before it spawns or writes anything', POSIX, async () => {
  const dir = tmp();
  const fake = fakeCodex(dir, 'ok');
  const plugins = join(worcaHome(), 'plugins');
  await assert.rejects(() => runCodexProcess({ cwd: dir, bin: fake.bin, prompt: 'P', usageDir: dir, addDirs: [plugins], permissionRules: { deny: ['Bash(git push:*)'] } }),
    (err) => err.message.includes(plugins));
  await assert.rejects(() => runCodexProcess({ cwd: dir, bin: fake.bin, prompt: 'P', usageDir: dir, writableDirs: [worcaHome()] }), (err) => err.message.includes(worcaHome()));
  assert.equal(fake.args(), null, 'codex never ran');
  assert.equal(existsSync(join(worcaHome(), 'engines', 'codex', 'homes')), false, 'no guarded home was written');
  await runCodexProcess({ cwd: dir, bin: fake.bin, prompt: 'P', usageDir: dir, sandbox: 'read-only', addDirs: [plugins] });
  await runCodexProcess({ cwd: dir, bin: fake.bin, prompt: 'P', usageDir: dir, writableDirs: [join(worcaHome(), 'store', 'k', 'plans')] });
  assert.ok(fake.args().includes(join(worcaHome(), 'store', 'k', 'plans')));
});

test('runCodexProcess: deny rules put codex under the guarded home and turn web search off; no rules leave CODEX_HOME alone', POSIX, async () => {
  const dir = tmp();
  const fake = fakeCodex(dir, 'ok');
  await runCodexProcess({ cwd: dir, bin: fake.bin, prompt: 'P', usageDir: dir, permissionRules: { deny: ['Bash(git push:*)', 'WebSearch', 'Read(.env)'] } });
  const home = fake.env().CODEX_HOME;
  assert.match(readFileSync(join(home, 'rules', 'worca.rules'), 'utf8'), /pattern=\["git","push"\]/);
  assert.ok(fake.args().includes('web_search="disabled"'));
  const prev = process.env.CODEX_HOME; delete process.env.CODEX_HOME;
  try {
    await runCodexProcess({ cwd: dir, bin: fake.bin, prompt: 'P', usageDir: dir, permissionRules: { deny: ['Read(.env)'] } });
    assert.equal(fake.env().CODEX_HOME, undefined);
  } finally { if (prev !== undefined) process.env.CODEX_HOME = prev; }
});

