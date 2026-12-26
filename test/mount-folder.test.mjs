import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { basename, dirname, join, relative } from 'node:path';
import { execFileSync } from 'node:child_process';
import { injectedRecordsOf, mountFolder, openCheckout, readMountLinks } from '../src/core/mount-folder.mjs';
import { removeWorktree } from '../src/core/worktree.mjs';
import { openFolder, removeFolderTree, removeFolderTreeSync, removeTreeEntry } from '../src/core/real-folder.mjs';
import { removeInjectedPaths, removeRunScratch } from '../src/core/run-manifest.mjs';
import { mountMemory, writeFrozenCopies } from '../src/core/memory-sync.mjs';
import { assembleSkills } from '../src/core/run-context.mjs';
import { GLOBAL_SCOPE, memoryRoot, writeMemory } from '../src/core/memory-store.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const POSIX = { skip: process.platform === 'win32' };
const SKILL = '.claude/skills/demo';
const RULES = '.claude/rules/worca';
const SKILLS = '.claude/skills';

function tree(files, base = realpathSync(tmpDir('worca-mount-folder-'))) {
  for (const [rel, v] of Object.entries(files)) {
    const p = join(base, rel);
    mkdirSync(dirname(p), { recursive: true });
    if (typeof v === 'string') writeFileSync(p, v); else symlinkSync(v.to, p);
  }
  return base;
}
async function placeOf(base, root, rel, o) {
  try {
    const f = await mountFolder(root, rel, o);
    if (!f) return null;
    await f.close();
    return relative(base, f.path);
  } catch (err) { assert.equal(err.code, 'ENOTDIR'); return 'refused'; }
}
async function sharedClaude() {
  const base = tree({ 'shared/skills/own/SKILL.md': 'the project\'s own', 'victim/skills/demo/SKILL.md': 'keep', 'victim/rules/worca/x.md': 'keep', 'home/x': '' });
  for (const at of ['project', 'co']) { mkdirSync(join(base, at)); symlinkSync(join(base, 'shared'), join(base, at, '.claude')); }
  const links = await readMountLinks(join(base, 'co'), { home: join(base, 'home'), projectDir: join(base, 'project') });
  return { base, co: join(base, 'co'), links };
}

test('mountFolder: the checkout\'s own folders, a link inside it, and made where missing when asked', POSIX, async () => {
  const base = tree({ 'co/f': '', 'in/.agents/skills/x': '', 'in/.claude': { to: '.agents' }, 'gone/.claude': { to: 'nowhere' } });
  assert.equal(await placeOf(base, join(base, 'co'), SKILL), null, 'missing');
  assert.equal(await placeOf(base, join(base, 'co'), SKILL, { create: true }), 'co/.claude/skills');
  for (const rel of ['f/x', '../x/y', 'a/../../x', '/etc/x', '.', '..', 'a//b', 'a/.']) assert.equal(await placeOf(base, join(base, 'co'), rel), 'refused', rel);
  assert.equal(await placeOf(base, join(base, 'in'), SKILL), 'in/.agents/skills', 'a link inside the checkout is the project\'s business');
  assert.equal(await placeOf(base, join(base, 'gone'), SKILL, { create: true }), 'refused', 'nothing is made through a link that leads nowhere');
});

test('mountFolder: a link out of the checkout is followed only while it is the recorded one', POSIX, async () => {
  const { base, co, links } = await sharedClaude();
  assert.deepEqual(Object.keys(links), ['.claude']);
  assert.equal(await placeOf(base, co, SKILL), 'refused', 'no record: a run from before the record, or a planted link');
  assert.equal(await placeOf(base, co, SKILL, { links }), 'shared/skills');
  assert.equal(await placeOf(base, co, RULES, { links, create: true }), 'shared/rules');
  renameSync(join(base, 'shared', 'rules'), join(base, 'rules-moved'));
  symlinkSync(join(base, 'victim', 'rules'), join(base, 'shared', 'rules'));
  assert.equal(await placeOf(base, co, RULES, { links }), 'refused', 'a link planted below the recorded folder');
  rmSync(join(co, '.claude'));
  symlinkSync(join(base, 'victim'), join(co, '.claude'));
  assert.equal(await placeOf(base, co, SKILL, { links }), 'refused', 'the link leads elsewhere now');
  rmSync(join(co, '.claude'));
  symlinkSync(join(base, 'shared'), join(co, '.claude'));
  renameSync(join(base, 'shared'), join(base, 'shared-gone'));
  renameSync(join(base, 'victim'), join(base, 'shared'));
  assert.equal(await placeOf(base, co, SKILL, { links }), 'refused', 'another folder moved to the recorded path');
});

test('mountFolder: below the project\'s own link no other link is followed, not even one to a folder beside it', POSIX, async () => {
  const { base, co, links } = await sharedClaude();
  renameSync(join(base, 'shared', 'skills'), join(base, 'shared', 'agents'));
  symlinkSync('agents', join(base, 'shared', 'skills'));
  assert.equal(await placeOf(base, co, SKILL, { links }), 'refused');
});

test('mountFolder: the project\'s own folder that turns into a link right after it was checked is refused', POSIX, async () => {
  const { base, co, links } = await sharedClaude();
  let swapped = false;
  const place = await withFs('node:fs/promises', 'stat', async (real, p, ...a) => {
    const st = await real(p, ...a);
    if (!swapped && String(p).endsWith('/.claude')) { swapped = true; renameSync(join(base, 'shared'), join(base, 'moved')); symlinkSync(join(base, 'victim'), join(base, 'shared')); }
    return st;
  }, () => placeOf(base, co, SKILL, { links }));
  assert.deepEqual([swapped, place], [true, 'refused']);
});

test('mountFolder: the folder a link in the checkout names is refused when it turns into a link after the link was read', POSIX, async () => {
  const base = tree({ 'co/.agents/skills/x': '', 'co/.claude': { to: '.agents' }, 'victim/skills/x': 'keep' });
  let swapped = false;
  const swap = async (real, ...a) => {
    const to = await real(...a);
    if (!swapped) { swapped = true; renameSync(join(base, 'co', '.agents'), join(base, 'moved')); symlinkSync(join(base, 'victim'), join(base, 'co', '.agents')); }
    return to;
  };
  const place = await withFs('node:fs/promises', 'readlink', swap, () => withFs('node:fs/promises', 'realpath', swap, () => placeOf(base, join(base, 'co'), SKILL)));
  assert.deepEqual([swapped, place], [true, 'refused']);
});

test('readMountLinks: never a link only the checkout has, into the Worca home, or to a folder that holds it', POSIX, async () => {
  for (const [to, own, why] of [['shared', false, 'an earlier run\'s agent may have committed it'], ['data', true, 'the folder that holds the home'], ['data/worca/store', true, 'inside the home']]) {
    const base = tree({ 'data/worca/store/x': '', 'shared/x': '', 'co/f': '', 'project/f': '' });
    symlinkSync(join(base, to), join(base, 'co', '.claude'));
    if (own) symlinkSync(join(base, to), join(base, 'project', '.claude'));
    assert.deepEqual(await readMountLinks(join(base, 'co'), { home: join(base, 'data', 'worca'), projectDir: join(base, 'project') }), {}, why);
  }
});

test('readMountLinks: a branch that links `.claude` into the project\'s own folder has no link of the project\'s', POSIX, async () => {
  const base = tree({ 'home/x': '', 'co/f': '', 'project/.claude/rules/ours.md': '' });
  symlinkSync(join(base, 'project', '.claude'), join(base, 'co', '.claude'));
  assert.deepEqual(await readMountLinks(join(base, 'co'), { home: join(base, 'home'), projectDir: join(base, 'project') }), {});
});

test('injectedRecordsOf keeps the records of what Worca puts in a checkout, whatever else a run.json names', () => {
  const ok = [{ path: '.claude/skills/demo', kind: 'skill' }, { path: '.agents/skills/demo', kind: 'skill' }, { path: '.claude/rules/worca', kind: 'memory' },
    { path: '.cursor/mcp.json', kind: 'engineConfig' }, { path: 'CLAUDE.md', kind: 'claudeMdSection' }];
  const bad = [{ path: 'src', kind: 'skill' }, { path: 'report', kind: 'memory' }, { path: '.claude/skills/..', kind: 'skill' }, { path: '../x/skills', kind: 'skill' },
    { path: 'CLAUDE.md', kind: 'memory' }, { path: '.claude/skills', kind: 'skill' }, { path: '.claude/rules/worca', kind: 'skill' }, { path: 7, kind: 'skill' }, null];
  assert.deepEqual(injectedRecordsOf({ injectedPaths: { a: [...ok, ...bad], '../b': ok, '': ok, '..': ok, c: 'x' } }), { a: ok });
  const windows = (list) => list.map((r) => ({ ...r, path: r.path.split('/').join('\\') }));
  assert.deepEqual(injectedRecordsOf({ injectedPaths: { a: windows(ok) } }), { a: ok }, 'what an older Worca wrote on Windows reads in the `/` form');
  assert.deepEqual(injectedRecordsOf({ injectedPaths: { a: windows(bad.filter((r) => typeof r?.path === 'string')) } }), { a: [] });
  for (const none of [null, {}, { injectedPaths: null }, { injectedPaths: 'x' }]) assert.deepEqual(injectedRecordsOf(none), {});
});

test('readMountLinks: a project in the projects folder of the Worca home may link to a folder beside it, never to Worca\'s own', POSIX, async () => {
  for (const [project, to, recorded] of [['worca/projects/app', 'worca/projects/shared', true], ['worca/projects/app', 'worca/store/x', false], ['worca/projects/app', 'worca/projects', false],
    ['worca/app', 'worca/skills', false], ['worca/store/copies/app', 'worca/store/copies/other', false]]) {
    const base = tree({ 'worca/projects/shared/x': '', 'worca/store/x/y': '', 'worca/store/copies/other/x': '', 'worca/skills/x': '', 'co/f': '', [`${project}/f`]: '' });
    for (const at of ['co', project]) symlinkSync(join(base, to), join(base, at, '.claude'));
    assert.deepEqual(Object.keys(await readMountLinks(join(base, 'co'), { home: join(base, 'worca'), projectDir: join(base, project) })), recorded ? ['.claude'] : [], `${project} -> ${to}`);
  }
});

test('teardown and resume: a `.claude/rules` swapped for a link keeps everything behind it', POSIX, async () => {
  const base = tree({ 'co/.claude/f': '', 'victim/worca/db': 'keep', 'victim/worca/sub/x': 'keep' });
  symlinkSync(join(base, 'victim'), join(base, 'co', '.claude', 'rules'));
  const kept = () => assert.deepEqual([readdirSync(join(base, 'victim')), readdirSync(join(base, 'victim', 'worca')).sort()], [['worca'], ['db', 'sub']]);
  assert.deepEqual(await removeInjectedPaths(join(base, 'co'), [{ path: RULES, kind: 'memory' }]), [RULES]);
  kept();
  await assert.rejects(mountFolder(join(base, 'co'), RULES, { create: true }), { code: 'ENOTDIR' });
  kept();
});

test('a mount folder swapped for a link while it is removed: the removal does not go behind it', POSIX, async () => {
  const base = tree({ 'co/worca/a/note.md': 'x', 'victim/note.md': 'keep', 'victim/a/note.md': 'keep' });
  const fsp = createRequire(import.meta.url)('node:fs/promises');
  const real = fsp.readdir;
  fsp.readdir = async (p, ...a) => {
    const list = await real(p, ...a);
    const at = realpathSync(p);
    if (at === join(base, 'co', 'worca', 'a')) { renameSync(at, join(base, 'moved')); symlinkSync(join(base, 'victim'), at); }
    return list;
  };
  syncBuiltinESMExports();
  const folder = await openFolder(join(base, 'co'), []);
  try { await removeTreeEntry(folder, 'worca').catch((err) => assert.equal(err.code, 'ENOTDIR')); }
  finally { await folder.close(); fsp.readdir = real; syncBuiltinESMExports(); }
  assert.equal(readFileSync(join(base, 'victim', 'note.md'), 'utf8'), 'keep');
  assert.equal(readFileSync(join(base, 'victim', 'a', 'note.md'), 'utf8'), 'keep');
});

test('a mount that cannot go is named with its reason, and the others still go', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const co = tree({ '.claude/skills/a/deep/f': 'x', '.claude/skills/b/f': 'x' });
  chmodSync(join(co, SKILLS, 'a', 'deep'), 0o500);
  const failed = [];
  try { assert.deepEqual(await removeInjectedPaths(co, ['a', 'b'].map((n) => ({ path: `${SKILLS}/${n}`, kind: 'skill' })), { failed }), []); }
  finally { chmodSync(join(co, SKILLS, 'a', 'deep'), 0o700); }
  assert.deepEqual([failed, readdirSync(join(co, SKILLS))], [[{ path: `${SKILLS}/a`, reason: 'EACCES' }], ['a']]);
});

test('the project\'s own `.claude` link stays when the last mount behind it is removed', POSIX, async () => {
  const co = tree({ '.agents/skills/demo/SKILL.md': 'x', '.claude': { to: '.agents' } });
  assert.deepEqual(await removeInjectedPaths(co, [{ path: SKILL, kind: 'skill' }]), []);
  assert.deepEqual([readdirSync(join(co, '.agents')), readlinkSync(join(co, '.claude'))], [[], '.agents']);
});

test('a CLAUDE.md that holds a section of Worca is the project\'s own file: removing the mounts leaves it', async () => {
  const co = tree({ 'CLAUDE.md': 'the project\'s own', [`${SKILL}/SKILL.md`]: 'x' });
  assert.deepEqual(await removeInjectedPaths(co, [{ path: 'CLAUDE.md', kind: 'claudeMdSection' }, { path: SKILL, kind: 'skill' }]), []);
  assert.deepEqual([readdirSync(co), readFileSync(join(co, 'CLAUDE.md'), 'utf8')], [['CLAUDE.md'], 'the project\'s own']);
});

test('a checkout, or a folder above it, swapped for a link between two removed mounts: nothing behind it goes', POSIX, async () => {
  const ENTRIES = ['a', 'b', 'c'].map((n) => ({ path: `.claude/skills/${n}`, kind: 'skill' }));
  for (const swap of ['repos/key', 'repos']) {
    for (const held of [false, true]) {
      const base = tree({ 'runs/r1/repos/key/.claude/skills/a/SKILL.md': 'x', 'runs/r1/repos/key/.claude/skills/b/SKILL.md': 'x', 'runs/r1/repos/key/.claude/skills/c/SKILL.md': 'x' });
      const victim = join(base, 'victim', swap === 'repos' ? 'key' : '');
      for (const n of ['a', 'b', 'c']) tree({ [`.claude/skills/${n}/SKILL.md`]: 'keep' }, victim);
      const at = join(base, 'runs', 'r1', swap);
      const fsp = createRequire(import.meta.url)('node:fs/promises');
      const real = fsp.rmdir;
      fsp.rmdir = async (p, ...a) => {
        await real(p, ...a);
        if (!existsSync(join(base, 'moved'))) { renameSync(at, join(base, 'moved')); symlinkSync(join(base, 'victim'), at); }
      };
      syncBuiltinESMExports();
      const co = join(base, 'runs', 'r1', 'repos', 'key');
      const folder = held ? await openCheckout(co) : null;
      try { await removeInjectedPaths(folder ?? co, ENTRIES); } finally { fsp.rmdir = real; syncBuiltinESMExports(); await folder?.close(); }
      assert.ok(existsSync(join(base, 'moved')), 'the swap happened');
      assert.deepEqual(readdirSync(join(victim, '.claude', 'skills')).sort(), ['a', 'b', 'c'], `${swap}, ${held ? 'an open folder' : 'a path'}`);
    }
  }
});

test('removeWorktree: a checkout that is a link, or stands behind one, is refused; the link goes, what it leads to stays', POSIX, async () => {
  for (const swap of ['repos/key', 'repos']) {
    const base = tree({ 'project/f': 'x', 'victim/key/precious': 'keep', 'victim/precious': 'keep', 'runs/r1/f': '' });
    for (const a of [['init', '-q'], ['add', '-A'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x']]) execFileSync('git', a, { cwd: join(base, 'project') });
    mkdirSync(join(base, 'runs', 'r1', dirname(swap)), { recursive: true });
    symlinkSync(join(base, 'victim'), join(base, 'runs', 'r1', swap));
    const r = await removeWorktree({ projectDir: join(base, 'project'), worktreeDir: join(base, 'runs', 'r1', 'repos', 'key'), force: true });
    assert.equal(r.ok, false, swap);
    assert.match(r.steps[0].stderr, /is reached through a link; what it leads to was left alone/);
    assert.deepEqual([readdirSync(join(base, 'victim')).sort(), readdirSync(join(base, 'victim', 'key'))], [['key', 'precious'], ['precious']], swap);
    if (swap === 'repos/key') assert.equal(existsSync(join(base, 'runs', 'r1', 'repos', 'key')), false, 'the link itself is gone');
  }
});

test('a chat\'s checkout, a run\'s, a run\'s work/ and one in the project are never opened or removed past a link in a folder above them', POSIX, async () => {
  const base = tree({ 'project/f': 'x', 'out/demo/keep.txt': 'keep', 'out/work/keep.txt': 'keep', 'out/repos/key/f': '', 'out/worktrees/id/f': '', 'home/ask/t1/f': '', 'home/runs/f': '', 'home/app/f': '' });
  execFileSync('git', ['init', '-q'], { cwd: join(base, 'project') });
  symlinkSync(join(base, 'out'), join(base, 'home', 'ask', 't1', 'wt'));
  symlinkSync(join(base, 'out'), join(base, 'home', 'runs', 'id1'));
  symlinkSync(join(base, 'out'), join(base, 'home', 'app', '.worca-cc'));
  assert.equal((await removeWorktree({ projectDir: join(base, 'project'), worktreeDir: join(base, 'home', 'ask', 't1', 'wt', 'demo'), branch: null, force: true })).ok, false);
  for (const at of [['ask', 't1', 'wt', 'demo'], ['runs', 'id1', 'repos', 'key'], ['runs', 'id1', 'work'], ['runs', 'id1'], ['app', '.worca-cc', 'worktrees', 'id']]) assert.equal(await openCheckout(join(base, 'home', ...at)), null, at.join('/'));
  assert.deepEqual(['demo', 'work'].map((d) => readdirSync(join(base, 'out', d))), [['keep.txt'], ['keep.txt']]);
});

async function withFs(mod, name, hook, act) {
  const fs = createRequire(import.meta.url)(mod);
  const real = fs[name];
  fs[name] = (...a) => hook(real, ...a);
  syncBuiltinESMExports();
  try { return await act(); } finally { fs[name] = real; syncBuiltinESMExports(); }
}
function projectWithCheckout(files = {}) {
  const base = tree({ 'project/f': 'x', 'runs/r1/f': '', ...files });
  const git = (...a) => execFileSync('git', a, { cwd: join(base, 'project') });
  for (const a of [['init', '-q'], ['add', '-A'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x']]) git(...a);
  const co = join(base, 'runs', 'r1', 'repos', 'key');
  git('worktree', 'add', '-q', '-b', 'run', co);
  return { base, git, co, project: join(base, 'project') };
}

test('removeWorktree: a folder above the checkout that turns into a link after the first look costs nothing behind it', POSIX, async () => {
  const { base, co, project } = projectWithCheckout({ 'victim/key/precious': 'keep' });
  renameSync(join(base, 'runs', 'r1', 'repos'), join(base, 'moved'));
  symlinkSync(join(base, 'late'), join(base, 'runs', 'r1', 'repos'));
  let looked = 0;
  await withFs('node:fs', 'existsSync', (real, p) => {
    const there = real(p);
    if (p === co && !looked++) renameSync(join(base, 'victim'), join(base, 'late'));
    return there;
  }, () => removeWorktree({ projectDir: project, worktreeDir: co, force: true }));
  assert.ok(looked, 'the link was turned');
  assert.deepEqual(readdirSync(join(base, 'late', 'key')), ['precious']);

  for (const [branch, look] of [['run', 1], [null, 1], ['run', 2], ['run', 3]]) {
    const { base: b, co: at, project: from } = projectWithCheckout({ 'victim/key/precious': 'keep' });
    writeFileSync(join(b, 'victim', 'key', '.git'), readFileSync(join(at, '.git')));
    let looks = 0;
    await withFs('node:fs/promises', 'lstat', async (real, p, ...a) => {
      const st = await real(p, ...a);
      if (String(p).endsWith('/key') && ++looks === look) { renameSync(join(b, 'runs', 'r1', 'repos'), join(b, 'moved')); symlinkSync(join(b, 'victim'), join(b, 'runs', 'r1', 'repos')); }
      return st;
    }, () => removeWorktree({ projectDir: from, worktreeDir: at, branch, force: true }));
    assert.ok(looks >= look);
    assert.deepEqual(readdirSync(join(b, 'victim', 'key')).sort(), ['.git', 'precious'], `branch ${branch}, look ${look}`);
  }
});

test('removeWorktree: the folder, its registration, a lock an agent put on it and the branch go; a checkout already gone is fine', async () => {
  for (const [what, before] of [['as it was', () => {}], ['locked', ({ git, co }) => git('worktree', 'lock', co)], ['already gone', ({ co }) => rmSync(co, { recursive: true })],
    ['with a tree of its own in it', ({ co }) => tree({ 'node_modules/a/b/c.js': 'x', 'node_modules/a/d.js': 'x' }, co)]]) {
    const made = projectWithCheckout();
    before(made);
    const r = await removeWorktree({ projectDir: made.project, worktreeDir: made.co, branch: 'run', force: true });
    assert.deepEqual([r.ok, r.steps.map((s) => s.step)], [true, ['worktree-remove', 'branch-delete']], `${what}: ${JSON.stringify(r.steps)}`);
    assert.equal(existsSync(made.co), false, what);
    assert.equal(String(made.git('worktree', 'list', '--porcelain')).match(/^worktree /gm).length, 1, what);
  }
});

test('a folder an agent can write in is removed without following a link put there meanwhile, awaited or not', POSIX, async () => {
  const below = { 'runs/r1/.scratch/clone/a.js': 'x', 'runs/r1/.scratch/clone/b.js': 'x' };
  for (const [what, remove, mod] of [
    ['the scratch folder', (base) => removeRunScratch(join(base, 'runs', 'r1')), 'node:fs/promises'],
    ['a run\'s folder', (base) => removeFolderTree(join(base, 'runs'), join(base, 'runs', 'r1')).catch(() => {}), 'node:fs/promises'],
    ['a chat\'s folder', (base) => { try { removeFolderTreeSync(join(base, 'runs'), join(base, 'runs', 'r1')); } catch {} }, 'node:fs'],
  ]) {
    const plain = tree(below);
    await remove(plain);
    assert.equal(existsSync(join(plain, 'runs', 'r1', '.scratch')), false, what);
    await remove(plain);

    const base = tree({ ...below, 'victim/a.js': 'keep', 'victim/b.js': 'keep', 'victim/deep/c.js': 'keep' });
    const at = join(base, 'runs', 'r1', '.scratch', 'clone');
    const swap = () => { if (!existsSync(join(base, 'moved'))) { renameSync(at, join(base, 'moved')); symlinkSync(join(base, 'victim'), at); } };
    const [name, hook] = mod === 'node:fs' ? ['readdirSync', (real, p, ...a) => { const l = real(p, ...a); if (l.length === 2) swap(); return l; }]
      : ['readdir', async (real, p, ...a) => { const l = await real(p, ...a); if (l.length === 2) swap(); return l; }];
    await withFs(mod, name, hook, () => remove(base));
    assert.ok(existsSync(join(base, 'moved')), `${what}: swapped`);
    assert.deepEqual(readdirSync(join(base, 'victim')).sort(), ['a.js', 'b.js', 'deep'], what);

    if (mod === 'node:fs/promises') {
      const hollow = tree({ 'runs/r1/x': '', 'victim/x': '' });
      for (const p of ['runs/r1/.scratch/clone/empty', 'victim/empty']) mkdirSync(join(hollow, p), { recursive: true });
      const clone = join(hollow, 'runs', 'r1', '.scratch', 'clone');
      await withFs(mod, 'readdir', async (real, p, ...a) => { const l = await real(p, ...a); if (!l.length && !existsSync(join(hollow, 'moved'))) { renameSync(clone, join(hollow, 'moved')); symlinkSync(join(hollow, 'victim'), clone); } return l; }, () => remove(hollow));
      assert.ok(existsSync(join(hollow, 'moved')) && existsSync(join(hollow, 'victim', 'empty')), what);
    }

    const behind = tree({ 'victim/r1/.scratch/f': 'keep', 'home/x': '' });
    symlinkSync(join(behind, 'victim'), join(behind, 'home', 'runs'));
    if (mod === 'node:fs') assert.throws(() => removeFolderTreeSync(join(behind, 'home'), join(behind, 'home', 'runs', 'r1')), { code: 'ENOTDIR' });
    else await assert.rejects(removeFolderTree(join(behind, 'home'), join(behind, 'home', 'runs', 'r1')), { code: 'ENOTDIR' });
    assert.deepEqual(readdirSync(join(behind, 'victim', 'r1', '.scratch')), ['f']);
  }
});

test('one entry that cannot go keeps no other one, and a tree many folders deep goes whole', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const deep = `runs/r1/${'d/'.repeat(100)}f`;
  const base = tree({ [deep]: 'x', 'runs/r2/a/f': 'x', 'runs/r2/m/f': 'x', 'runs/r2/z/f': 'x' });
  const runs = join(base, 'runs');
  await removeFolderTree(runs, join(runs, 'r1'));
  assert.equal(existsSync(join(runs, 'r1')), false);
  const first = readdirSync(join(runs, 'r2'))[0];
  chmodSync(join(runs, 'r2', first), 0o500);
  await assert.rejects(removeFolderTree(runs, join(runs, 'r2')), { code: 'EACCES' });
  chmodSync(join(runs, 'r2', first), 0o700);
  assert.deepEqual(readdirSync(join(runs, 'r2')), [first]);
});

test('a folder with many files goes without several looks at each one, and what became a folder meanwhile goes too', POSIX, async () => {
  const base = tree({ ...Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`runs/r1/a/${i}`, 'x'])), 'victim/keep': 'keep' });
  symlinkSync(join(base, 'victim'), join(base, 'runs', 'r1', 'a', 'link'));
  let looks = 0;
  const count = async (real, ...a) => { looks++; return real(...a); };
  const turn = async (real, p, ...a) => {
    const list = await real(p, ...a);
    if (list.length > 100) { rmSync(join(base, 'runs', 'r1', 'a', '7')); tree({ 'runs/r1/a/7/b': 'x' }, base); }
    return list;
  };
  await withFs('node:fs/promises', 'readdir', turn, () => withFs('node:fs/promises', 'stat', count, () => withFs('node:fs/promises', 'lstat', count,
    () => removeFolderTree(join(base, 'runs'), join(base, 'runs', 'r1')))));
  assert.deepEqual([existsSync(join(base, 'runs', 'r1')), readdirSync(join(base, 'victim'))], [false, ['keep']]);
  assert.ok(looks < 50, `${looks} looks for 101 files`);
});

test('a folder that a last write of an ending process fills again while it is removed goes too', POSIX, async () => {
  const base = tree({ 'runs/r1/a/f': 'x' });
  let late = 0;
  await withFs('node:fs/promises', 'rmdir', async (real, p) => { if (!late++) writeFileSync(join(base, 'runs', 'r1', 'a', 'late.log'), 'x'); return real(p); },
    () => removeFolderTree(join(base, 'runs'), join(base, 'runs', 'r1')));
  assert.equal(existsSync(join(base, 'runs', 'r1')), false);
});

test('a process that keeps writing for a second after Stop, and a name that is busy for a moment, do not leave the folder behind', POSIX, async () => {
  for (const [form, remove] of [['awaited', removeFolderTree], ['not awaited', removeFolderTreeSync]]) {
    const base = tree({ 'runs/r1/a/f': 'x' });
    const until = Date.now() + (form === 'awaited' ? 1000 : 60);
    const held = new Set();
    const writes = (real, p) => {
      if (basename(String(p)) === 'r1' && !held.has(p)) { held.add(p); throw Object.assign(new Error('busy'), { code: 'EBUSY' }); }
      if (Date.now() < until && basename(String(p)) === 'a') writeFileSync(join(base, 'runs', 'r1', 'a', 'late.log'), 'x');
      return real(p);
    };
    await withFs(form === 'awaited' ? 'node:fs/promises' : 'node:fs', form === 'awaited' ? 'rmdir' : 'rmdirSync', form === 'awaited' ? async (...a) => writes(...a) : writes,
      () => remove(join(base, 'runs'), join(base, 'runs', 'r1')));
    assert.deepEqual([existsSync(join(base, 'runs', 'r1')), held.size], [false, 1], form);
  }
});

async function eachMemoryCopy(check) {
  await writeMemory(memoryRoot(), GLOBAL_SCOPE, 'tabs', 'Use tabs.');
  const dirs = [{ scope: GLOBAL_SCOPE, rel: 'global' }];
  const entries = [{ path: 'global/tabs.md', rel: 'global', name: 'tabs', text: 'Use tabs.', roles: [] }];
  await check((rules, within) => mountMemory({ root: memoryRoot(), mount: rules, dirs, gitIgnore: true, within }));
  await check((rules, within) => writeFrozenCopies({ entries, mount: null, rules, dirs, rulesIn: within }));
}

test('a link standing in a memory copy\'s place is replaced, and nothing is written or removed behind it', POSIX, async () => {
  await eachMemoryCopy(async (write) => {
    const base = tree({ 'victim/global/x.md': 'keep', 'co/.claude/rules/f': '' });
    const co = join(base, 'co');
    symlinkSync(join(base, 'victim'), join(co, ...RULES.split('/')));
    const folder = await mountFolder(co, RULES, { create: true });
    try { await write(join(co, ...RULES.split('/')), folder); } finally { await folder.close(); }
    assert.deepEqual(readdirSync(join(base, 'victim', 'global')), ['x.md'], 'nothing written or removed behind the link');
    assert.deepEqual([readFileSync(join(co, RULES, '.gitignore'), 'utf8'), readdirSync(join(co, RULES, 'global'))], ['*\n', ['tabs.md']]);
  });
});

test('the memory copies go into the folder that was opened: once a link stands in its place, nothing behind it changes', POSIX, async () => {
  await eachMemoryCopy(async (write) => {
    const base = tree({ 'victim/worca/global/x.md': 'keep', 'co/.claude/rules/f': '' });
    const rules = join(base, 'co', '.claude', 'rules');
    const folder = await mountFolder(join(base, 'co'), RULES);
    renameSync(rules, join(base, 'opened'));
    symlinkSync(join(base, 'victim'), rules);
    let done;
    try { done = await write(join(rules, 'worca'), folder).then(() => 'written', (err) => err.code); } finally { await folder.close(); }
    assert.deepEqual(readdirSync(join(base, 'victim'), { recursive: true }).sort(), ['worca', join('worca', 'global'), join('worca', 'global', 'x.md')]);
    const inOpened = readdirSync(join(base, 'opened'), { recursive: true }).filter((f) => f.endsWith('.md'));
    assert.deepEqual([done, inOpened], process.platform === 'linux' ? ['written', [join('worca', 'global', 'tabs.md')]] : ['ENOTDIR', []]);
  });
});

test('assembleSkills: a project that links its `.claude` keeps its own skill, a planted link gets no mount, a recorded one does', POSIX, async () => {
  const { base, co, links } = await sharedClaude();
  const root = tree({ '.claude/skills/extra/SKILL.md': '---\nname: extra\n---\nE\n' });
  const mount = (o) => assembleSkills({ target: join(co, '.claude', 'skills'), base: co, homeDir: join(base, 'home'), projectsRoot: root,
    members: [{ projectKey: 'k1', projectName: 'P', projectDir: join(base, 'project') }], ...o });
  const refused = await mount({});
  assert.deepEqual([refused.names, refused.records], [[], []]);
  assert.match(refused.warnings.join('\n'), /^no skill mount: `\.claude\/skills` in the checkout is not a real folder/);
  assert.deepEqual(readdirSync(join(base, 'shared', 'skills')), ['own'], 'nothing written behind it');
  let previous = [];
  for (let i = 0; i < 2; i++) {
    const out = await mount({ links, previous });
    previous = out.records;
    assert.deepEqual([out.names, out.warnings], [['own', 'extra'], []]);
    assert.deepEqual(out.records.map((r) => r.path), [join('.claude', 'skills', 'extra')], 'the project\'s own skill is no mount: teardown must not remove it');
    assert.equal(readFileSync(join(base, 'shared', 'skills', 'own', 'SKILL.md'), 'utf8'), 'the project\'s own');
    assert.ok(existsSync(join(base, 'shared', 'skills', 'extra', 'SKILL.md')));
  }
});
