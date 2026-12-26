import { readdirSync, realpathSync, existsSync, lstatSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readPluginsLock, pluginCurrentDir } from '../plugins-lock.mjs';
import { skillIdOf, SKILL_ID_RE } from './ids.mjs';
import { SKILL_LIMITS, SKILL_LINKS_AND_FOLDERS_MAX, inspectSkillDir, isValidSkillFolderName } from './inspect.mjs';
import { readSkillLibrary, skillsDir } from './library.mjs';

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

function fingerprint(dir) {
  const parts = [];
  let files = 0;
  let others = 0;
  const visit = (d, rel) => {
    let entries;
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { parts.push(`!${rel}`); return; }
    for (const e of entries.sort(byName)) {
      if (files > SKILL_LIMITS.files || others > SKILL_LINKS_AND_FOLDERS_MAX) return;
      if (e.name === '.git') continue;
      const p = join(d, e.name);
      const r = `${rel}/${e.name}`;
      let st;
      try { st = lstatSync(p); } catch { parts.push(`?${r}`); continue; }
      parts.push(`${r}\0${st.mode}\0${st.size}\0${st.mtimeMs}\0${st.ctimeMs}`);
      if (e.isSymbolicLink()) {
        others++;
        try { const t = statSync(p); parts.push(`>${realpathSync(p)}\0${t.mode}\0${t.size}\0${t.mtimeMs}\0${t.ctimeMs}`); } catch { parts.push('>?'); }
      } else if (e.isDirectory()) {
        others++;
        if (e.name !== '.claude-plugin') visit(p, r);
      } else if (e.isFile()) {
        files++;
      }
    }
  };
  try { const st = statSync(dir); parts.push(`${realpathSync(dir)}\0${st.mtimeMs}\0${st.ctimeMs}`); } catch { return '!'; }
  visit(dir, '');
  return parts.join('\n');
}

let cache = new Map();

function entry({ source, plugin, name, dir, code, pluginEnabled }, next) {
  const id = skillIdOf({ source, plugin, name });
  const key = `${name}\0${dir}`;
  const fp = fingerprint(dir);
  const hit = cache.get(key);
  const r = hit && hit.fp === fp ? hit.result : inspectSkillDir(dir, { name });
  next.set(key, { fp, result: r });
  const problems = [...r.problems];
  if (!problems.length && !SKILL_ID_RE.test(id)) problems.push(`${id} is not a valid skill id`);
  return {
    id, source, plugin, name, dir, description: r.description, whenToUse: r.whenToUse, frontmatter: { ...r.frontmatter },
    files: r.files.length, bytes: r.bytes, scripts: [...r.scripts], shellBlocks: r.shellBlocks, hash: r.hash, code, pluginEnabled,
    valid: problems.length === 0, problems,
  };
}

function pluginSkills(next) {
  const lock = readPluginsLock();
  const out = [];
  for (const plugin of Object.keys(lock)) {
    const e = lock[plugin] && typeof lock[plugin] === 'object' ? lock[plugin] : {};
    let root;
    try { root = realpathSync(pluginCurrentDir(plugin)); } catch { continue; }
    let dirs;
    try { dirs = readdirSync(join(root, 'skills'), { withFileTypes: true }); } catch { continue; }
    const code = e.linked === true ? 'linked' : typeof e.pinnedSha === 'string' ? e.pinnedSha.slice(0, 7) : null;
    for (const d of dirs) {
      const dir = join(root, 'skills', d.name);
      if (!d.isDirectory() || !existsSync(join(dir, 'SKILL.md'))) continue;
      out.push(entry({ source: 'plugin', plugin, name: d.name, dir, code, pluginEnabled: e.enabled !== false }, next));
    }
  }
  return out;
}

export function loadSkillCatalog(librarySnapshot) {
  const lib = librarySnapshot ?? readSkillLibrary();
  const next = new Map();
  const out = pluginSkills(next);
  if (!lib.newer) {
    for (const name of Object.keys(lib.skills)) {
      if (!isValidSkillFolderName(name)) continue;
      out.push(entry({ source: 'library', plugin: null, name, dir: join(skillsDir(), name), code: null, pluginEnabled: true }, next));
    }
  }
  cache = next;
  return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
