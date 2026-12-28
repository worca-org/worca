import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { materializeSkillMount } from '../src/core/skills-registry/mount.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const POSIX = process.platform !== 'win32';
const dirs = [];
const tmp = () => { const d = tmpDir('worca-skills-mount-'); dirs.push(d); return d; };
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const put = (file, text, mode) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, text); if (mode) chmodSync(file, mode); };
const tree = (root) => {
  const out = [];
  const walk = (d) => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      const st = lstatSync(p);
      const rel = relative(root, p).split('\\').join('/');
      if (st.isSymbolicLink()) out.push(`${rel}@`);
      else if (st.isDirectory()) { out.push(`${rel}/`); walk(p); } else out.push(rel);
    }
  };
  walk(root);
  return out;
};
const skill = (root, name, files = {}) => {
  const dir = join(root, name);
  put(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name}\n---\nBody\n`);
  for (const [rel, [text, mode]] of Object.entries(files)) put(join(dir, rel), text, mode);
  return dir;
};
const mountRow = (setId, pluginName, name, dir) => ({ id: `skill:library:${name}`, name, qualifiedName: `${pluginName}:${name}`, pluginName,
  setId, setName: setId === 'general' ? 'General' : 'Billing', setSlug: setId === 'general' ? null : setId, dir, projects: [], description: '', plugin: null });
const resultOf = (rows) => {
  const plugins = [];
  for (const m of rows) {
    let p = plugins.find((x) => x.pluginName === m.pluginName);
    if (!p) plugins.push((p = { setId: m.setId, setName: m.setName, pluginName: m.pluginName, renamedPlugin: false, skills: [] }));
    p.skills.push(m.name);
  }
  return { mounted: rows, plugins, skipped: [], sets: [] };
};

test('materializeSkillMount: links are dereferenced, never copied; a link out of the skill, a loop or a broken link drops that skill only', { skip: POSIX ? false : 'symlinks need privileges on Windows' }, async () => {
  const src = tmp();
  const outside = join(src, 'outside.txt');
  put(outside, 'secret');
  const good = skill(src, 'good', { 'data/real.txt': ['real'], 'nested/deeper/target.md': ['deep'] });
  symlinkSync(join(good, 'data', 'real.txt'), join(good, 'alias.txt'));
  symlinkSync(join(good, 'data'), join(good, 'data-link'));
  symlinkSync(join('deeper', 'target.md'), join(good, 'nested', 'rel-link.md'));
  symlinkSync(join(good, 'alias.txt'), join(good, 'nested', 'deeper', 'chain.txt'));
  const escaping = skill(src, 'escaping');
  symlinkSync(outside, join(escaping, 'leak.txt'));
  const looping = skill(src, 'looping');
  symlinkSync(looping, join(looping, 'self'));
  const broken = skill(src, 'broken');
  symlinkSync(join(src, 'gone'), join(broken, 'dangling'));
  const base = join(tmp(), 'skills');
  const r = materializeSkillMount({ base, result: resultOf(['good', 'escaping', 'looping', 'broken']
    .map((n) => mountRow('billing', 'billing', n, join(src, n)))) });
  await checkRows([
    { name: 'only the good skill mounts', run: () => assert.deepEqual(r.plugins.map((p) => p.skills), [['good']]) },
    { name: 'no symlink anywhere in the mount; links became regular copies', run: () => {
      const t = tree(base);
      assert.ok(!t.some((p) => p.endsWith('@')), t.join('\n'));
      assert.ok(t.includes('billing/skills/good/alias.txt') && t.includes('billing/skills/good/data-link/real.txt'));
      assert.equal(readFileSync(join(base, 'billing', 'skills', 'good', 'alias.txt'), 'utf8'), 'real');
      assert.equal(readFileSync(join(base, 'billing', 'skills', 'good', 'nested', 'rel-link.md'), 'utf8'), 'deep');
      assert.equal(readFileSync(join(base, 'billing', 'skills', 'good', 'nested', 'deeper', 'chain.txt'), 'utf8'), 'real');
    } },
    { name: 'the refused skills are named and leave no folder', run: () => {
      assert.deepEqual(r.failed.map((f) => f.name), ['broken', 'escaping', 'looping']);
      for (const n of ['escaping', 'looping', 'broken']) assert.equal(existsSync(join(base, 'billing', 'skills', n)), false);
    } },
  ]);
});
