import { realpathSync, readdirSync, lstatSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { redactAskText } from './ask/redact.mjs';
import { writeFileAtomicSync } from './fs-atomic.mjs';
import { readRegularTextSync } from './regular-file.mjs';
import { stageImport, discardStage } from './skills-registry/import.mjs';
import { commitImport, applyUpdate, removeLibrarySkill, readSkillLibrary } from './skills-registry/library.mjs';
import { skillIdOf, SKILL_NAME_MAX } from './skills-registry/ids.mjs';
import { loadSkillCatalog } from './skills-registry/catalog.mjs';
import { readMcpStore, createSet, deleteSet, putSkillMember, setProjectAssignment } from './mcp/store.mjs';

const PREFIX = 'AI readiness: ';
const clip = (v, n = 80) => String(v ?? '').slice(0, n);

const SCAN_MAX_FILES = 200;
const SCAN_MAX_BYTES = 1024 * 1024;
function secretFileIn(dir) {
  const stack = [dir];
  let seen = 0;
  while (stack.length) {
    const d = stack.pop();
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const abs = join(d, e.name);
      if (e.isDirectory()) { stack.push(abs); continue; }
      if (!e.isFile() || ++seen > SCAN_MAX_FILES) continue;
      if (lstatSync(abs).size > SCAN_MAX_BYTES) continue;
      const text = readRegularTextSync(abs, { root: dir, maxBytes: SCAN_MAX_BYTES });
      if (text.includes('\u0000')) continue;
      if (redactAskText(text) !== text) return relative(dir, abs).split(sep).join('/');
    }
  }
  return null;
}
const setName = (projectName) => `${PREFIX}${clip(projectName, 40 - PREFIX.length)}`.trim();
const altSetName = (projectName, projectKey) => `${PREFIX}${clip(projectName, 17)} ${String(projectKey).slice(-8)}`;
const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

async function ensureSet(projectKey, projectName) {
  const store = await readMcpStore();
  const mine = (store.projects?.[projectKey]?.sets || []).filter((id) => store.sets?.[id]);
  const names = [setName(projectName), altSetName(projectName, projectKey)];
  for (const id of mine) {
    if (names.some((n) => same(store.sets[id].name, n))) return { id, name: store.sets[id].name };
  }
  try {
    return { ...(await createSet(names[0])), created: true };
  } catch (err) {
    if (err.status !== 409) throw err;
    return { ...(await createSet(names[1])), created: true };
  }
}

function suffixedName(name, projectKey) {
  const suffix = `-${String(projectKey).slice(-8).toLowerCase().replace(/[^a-z0-9]/g, '')}`;
  return `${String(name).slice(0, SKILL_NAME_MAX - suffix.length).replace(/-+$/, '')}${suffix}`;
}

function renameStaged(stageDir, name) {
  const file = join(stageDir, 'SKILL.md');
  const text = readRegularTextSync(file);
  const m = /^(\uFEFF?---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))/.exec(text);
  if (!m || !/^name\s*:/m.test(m[2])) return;
  const fm = m[2].replace(/^name\s*:.*$/m, `name: ${name}`);
  writeFileAtomicSync(file, m[1] + fm + m[3] + text.slice(m[0].length));
}

export async function landSkills({ projectKey, projectName, pipelineDir, skills }) {
  const landed = [];
  const skipped = [];
  if (!skills.length) return { landed, skipped };
  let root;
  let set;
  try {
    root = realpathSync(resolve(pipelineDir)) + sep;
    set = await ensureSet(projectKey, projectName);
  } catch (err) {
    skipped.push(`skills: ${clip(err.message)}`);
    return { landed, skipped };
  }
  const members = new Set(((await readMcpStore()).sets?.[set.id]?.skills || []).map((k) => k.skill));
  const idOf = (n) => skillIdOf({ source: 'library', name: n });
  const taken = 'name taken by a library skill outside this project\'s set';
  for (const s of skills) {
    const name = clip(s?.name);
    let dir;
    try { dir = realpathSync(resolve(pipelineDir, String(s?.dir || ''))); } catch (err) { skipped.push(`skill ${name}: ${clip(err.message)}`); continue; }
    if (!dir.startsWith(root)) { skipped.push(`skill ${name}: its folder is outside the run directory`); continue; }
    let leak = null;
    try { leak = secretFileIn(dir); } catch (err) { skipped.push(`skill ${name}: ${clip(err.message)}`); continue; }
    if (leak) { skipped.push(`skill ${name}: holds a secret-looking value (${clip(leak)}), so it was not added to the library`); continue; }
    const alt = suffixedName(name, projectKey);
    const library = readSkillLibrary().skills;
    let target;
    let replace = false;
    if (members.has(idOf(name))) { target = name; replace = true; }
    else if (members.has(idOf(alt))) { target = alt; replace = true; }
    else if (!Object.hasOwn(library, name)) target = name;
    else if (!Object.hasOwn(library, alt)) target = alt;
    else { skipped.push(`skill ${name}: ${taken}`); continue; }
    const id = idOf(target);
    let staged = null;
    let fresh = false;
    try {
      staged = await stageImport({ kind: 'dir', path: dir }, replace ? { update: target } : {});
      if (target !== name) renameStaged(staged.dir, target);
      if (replace) {
        await applyUpdate(target, staged.dir);
      } else {
        try {
          await commitImport(staged.dir, target);
        } catch (err) {
          if (err.status === 409) { skipped.push(`skill ${name}: ${taken}`); continue; }
          throw err;
        }
        fresh = true;
      }
      try {
        const entry = (await loadSkillCatalog()).find((e) => e.id === id);
        if (!entry) throw new Error('the skill is not in the catalog');
        await putSkillMember(set.id, id, { enabled: true }, { entry });
      } catch (err) {
        if (fresh) await removeLibrarySkill(target).catch(() => {});
        throw err;
      }
      members.add(id);
      landed.push(`skill ${target} (set "${set.name}")`);
    } catch (err) {
      skipped.push(`skill ${name}: ${clip(err.message)}`);
    } finally {
      if (staged?.stage) { try { discardStage(staged.stage); } catch {} }
    }
  }
  if (landed.length) {
    try {
      const cur = (await readMcpStore()).projects?.[projectKey] || {};
      const sets = [...new Set([...(cur.sets || []), set.id])];
      await setProjectAssignment(projectKey, { sets, includeGeneral: cur.includeGeneral !== false });
    } catch (err) {
      skipped.push(`skills: the set could not be assigned: ${clip(err.message)}`);
    }
  }
  if (!landed.length && set.created) await deleteSet(set.id).catch(() => {});
  return { landed, skipped };
}
