import { mkdirSync, writeFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { gitDir } from './git-dir.mjs';
import { projectKey } from '../../src/core/store.mjs';
import { createSet, setProjectAssignment, putSkillMember } from '../../src/core/mcp/store.mjs';
import { stageImport } from '../../src/core/skills-registry/import.mjs';
import { commitImport } from '../../src/core/skills-registry/library.mjs';
import { loadSkillCatalog } from '../../src/core/skills-registry/catalog.mjs';
import { tmpDir } from './tmp.mjs';

const rand = () => Math.random().toString(36).slice(2, 7);

const made = [];
process.on('exit', () => {
  for (const d of made) { try { rmSync(d, { recursive: true, force: true }); } catch {} }
});
export function scratchDir(prefix) {
  const dir = tmpDir(prefix);
  made.push(dir);
  return dir;
}

export function scratchGitDir(tag) {
  const dir = gitDir(tag);
  made.push(dir);
  return dir;
}

// Why: Unset, this machine's own managed Claude settings are read and can block every layer built here.
if (process.env.WORCA_CLAUDE_MANAGED_SETTINGS === undefined) process.env.WORCA_CLAUDE_MANAGED_SETTINGS = '/nonexistent/managed.json';

export function skillFolder(name) {
  const dir = join(scratchDir('worca-skill-src-'), name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} steps\n---\n# ${name}\n`);
  return dir;
}

const imported = new Map();
export function librarySkill(name) {
  const key = `${process.env.WORCA_HOME}|${name}`;
  if (!imported.has(key)) {
    imported.set(key, (async () => {
      const st = await stageImport({ kind: 'dir', path: skillFolder(name) }, {});
      await commitImport(st.dir, st.name);
      return (await loadSkillCatalog()).find((e) => e.id === `skill:library:${name}`);
    })());
  }
  return imported.get(key);
}

export async function addSkills(setId, names, { enabled = true } = {}) {
  const added = [];
  for (const n of names) {
    const entry = await librarySkill(n);
    await putSkillMember(setId, entry.id, { enabled }, { entry, siblingNames: [...added] });
    added.push(entry.name);
  }
}

export async function skillSetFixture(names = ['deploy-checklist', 'release-notes'], { dir = scratchGitDir('skills-run') } = {}) {
  const set = await createSet(`Billing ${rand()}`);
  await addSkills(set.id, names);
  await setProjectAssignment(projectKey(dir), { sets: [set.id], includeGeneral: false });
  return { dir, set };
}

export function spawnRecord(ctx) {
  const dirs = ctx.skillPluginDirs;
  return {
    ctx, dirs,
    present: (dirs || []).every((d) => existsSync(join(d, '.claude-plugin', 'plugin.json'))),
    skills: (dirs || []).map((d) => (existsSync(join(d, 'skills')) ? readdirSync(join(d, 'skills')).sort() : [])),
  };
}
