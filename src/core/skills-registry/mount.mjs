import { chmodSync, copyFileSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { PLUGIN_NAME_RE, RESERVED_SKILL_NAMES, SKILL_NAME_MAX, SKILL_NAME_RE } from './ids.mjs';
import { pathInside } from '../fs-scope.mjs';
import { SKILL_LIMITS } from './inspect.mjs';
import { skillsDir } from './library.mjs';
import { worcaHome } from '../projects.mjs';
import { removeFolderTreeSync } from '../real-folder.mjs';

export const PLUGIN_MANIFEST = (name, setName) => ({ name, version: '1.0.0', description: `Worca set ${setName}` });

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const validSkillName = (n) => typeof n === 'string' && n.length <= SKILL_NAME_MAX && SKILL_NAME_RE.test(n) && !RESERVED_SKILL_NAMES.includes(n);
// Why: On Linux a plain chmod drops the setgid bit, and agent users could no longer read the skills.
const mkdirShared = (p) => { mkdirSync(p, { recursive: true }); chmodSync(p, 0o750 | (statSync(p).mode & 0o2000)); };

// Why: An agent can swap any folder below this one for a link: a removal that
// starts lower would go through it and delete files elsewhere.
function folderAbove(base) {
  try { const home = worcaHome(); return join(home, relative(home, base).split(sep)[0]); } catch { return dirname(base); }
}

function protectedBase(base, env = process.env) {
  if (base.split(/[\\/]/).some((seg) => seg.toLowerCase() === '.claude')) return true;
  const roots = [];
  if (typeof env?.CLAUDE_CONFIG_DIR === 'string' && env.CLAUDE_CONFIG_DIR.trim()) {
    const cfg = resolve(env.CLAUDE_CONFIG_DIR);
    roots.push(join(cfg, 'skills'), join(cfg, 'plugins'));
  }
  try { roots.push(resolve(skillsDir())); } catch {}
  const fold = process.platform !== 'linux';
  return roots.some((root) => pathInside(root, base, { fold }) || pathInside(base, root, { fold }));
}

function copySkillTree(src, dst) {
  const root = realpathSync.native(src);
  if (!statSync(root).isDirectory()) throw new Error('not a folder');
  const totals = { files: 0, bytes: 0 };
  const open = new Set();
  const walk = (dir, out) => {
    if (open.has(dir)) throw new Error(`${relative(root, dir) || '.'}: a link loops back into the skill`);
    open.add(dir);
    mkdirShared(out);
    for (const name of readdirSync(dir).sort(cmp)) {
      if (name === '.git') continue;
      const from = join(dir, name);
      let real;
      try { real = realpathSync.native(from); } catch { throw new Error(`${relative(root, from)}: a broken link`); }
      const rel = relative(root, real);
      if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error(`${relative(root, from)}: a link out of the skill folder`);
      const st = statSync(real);
      if (st.isDirectory()) { walk(real, join(out, name)); continue; }
      // Why: Copying a FIFO would block the server for ever.
      if (!st.isFile()) continue;
      totals.files += 1;
      totals.bytes += st.size;
      if (totals.files > SKILL_LIMITS.files || st.size > SKILL_LIMITS.fileBytes || totals.bytes > SKILL_LIMITS.totalBytes) {
        throw new Error('over the skill size limits');
      }
      const to = join(out, name);
      copyFileSync(real, to);
      chmodSync(to, st.mode & 0o111 ? 0o750 : 0o640);
    }
    open.delete(dir);
  };
  walk(root, dst);
}

export function materializeSkillMount({ result, base }) {
  if (typeof base !== 'string' || !isAbsolute(base) || resolve(base) !== base
    || (basename(base) !== 'skills' && basename(dirname(base)) !== 'skills') || protectedBase(base)) {
    throw new Error('materializeSkillMount: base must be an absolute path that is or sits right under a "skills" folder '
      + `(normalized; never in a .claude folder, the Claude config dir's skills or plugins, or the Worca skill library), got ${JSON.stringify(base)}`);
  }
  removeFolderTreeSync(folderAbove(base), base);
  const out = { base, pluginDirs: [], plugins: [], failed: [] };
  const mounted = Array.isArray(result?.mounted) ? result.mounted : [];
  const plugins = (Array.isArray(result?.plugins) ? [...result.plugins] : []).sort((a, b) => cmp(a?.pluginName, b?.pluginName));
  const seen = new Set();
  let made = false;
  const skillsOf = (p) => mounted.filter((x) => x?.pluginName === p?.pluginName && x?.setId === p?.setId);
  for (const p of plugins) {
    if (typeof p?.pluginName !== 'string' || !PLUGIN_NAME_RE.test(p.pluginName) || seen.has(p.pluginName)) {
      const lost = [...new Set(skillsOf(p).map((m) => m.name ?? null))].sort(cmp);
      for (const name of lost.length ? lost : [null]) {
        out.failed.push({ setId: p?.setId ?? null, pluginName: p?.pluginName ?? null, name, error: 'not a usable plugin name' });
      }
      continue;
    }
    seen.add(p.pluginName);
    const dir = join(base, p.pluginName);
    if (!made) { mkdirSync(dirname(base), { recursive: true }); mkdirSync(base); made = true; }
    mkdirShared(base);
    mkdirShared(dir);
    mkdirShared(join(dir, 'skills'));
    const skills = [];
    for (const m of skillsOf(p).sort((a, b) => cmp(a.name, b.name))) {
      const fail = (error) => out.failed.push({ setId: p.setId, pluginName: p.pluginName, name: m.name ?? null, error });
      if (!validSkillName(m.name) || skills.includes(m.name)) { fail('not a usable skill name'); continue; }
      if (typeof m.dir !== 'string' || !isAbsolute(m.dir)) { fail('no skill folder'); continue; }
      const to = join(dir, 'skills', m.name);
      try { copySkillTree(m.dir, to); skills.push(m.name); }
      catch (err) { rmSync(to, { recursive: true, force: true }); fail(err?.message ?? String(err)); }
    }
    if (!skills.length) { rmSync(dir, { recursive: true, force: true }); continue; }
    mkdirShared(join(dir, '.claude-plugin'));
    const manifest = join(dir, '.claude-plugin', 'plugin.json');
    writeFileSync(manifest, `${JSON.stringify(PLUGIN_MANIFEST(p.pluginName, p.setName), null, 2)}\n`);
    chmodSync(manifest, 0o640);
    out.plugins.push({ setId: p.setId, pluginName: p.pluginName, dir, skills });
    out.pluginDirs.push(dir);
  }
  return out;
}
