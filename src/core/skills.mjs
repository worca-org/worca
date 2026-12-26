import { existsSync } from 'node:fs';
import { cp } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { enabledPlugins, pluginCurrentDir } from './plugins-lock.mjs';

function pluginSubdirs(sub) {
  try {
    return enabledPlugins()
      .map((name) => ({ plugin: name, dir: join(pluginCurrentDir(name), sub) }))
      .filter(({ dir }) => existsSync(dir));
  } catch {
    return [];
  }
}

export function pluginSkillDirs() { return pluginSubdirs('skills'); }

export function pluginAssetDirs() { return pluginSubdirs('assets'); }

export function isValidSkillName(name) {
  return typeof name === 'string' && /^[A-Za-z0-9._-]+$/.test(name) && name !== '.' && name !== '..';
}

export function resolveSkill(name, { repoRoot, projectDir, homeDir = homedir(), pluginDirs = [], origin = null }) {
  const dirs = (Array.isArray(pluginDirs) ? pluginDirs : [])
    .map((p) => (typeof p === 'string' ? { plugin: null, dir: p } : p))
    .filter((p) => p && typeof p.dir === 'string' && p.dir);
  const ownerName = typeof origin === 'string' && origin.startsWith('plugin:')
    ? origin.slice('plugin:'.length)
    : null;
  const asHit = (p) => ({ source: p.plugin ? `plugin:${p.plugin}` : 'plugin', dir: join(p.dir, name) });
  const chain = [
    ...dirs.filter((p) => p.plugin !== null && p.plugin === ownerName).map(asHit),
    { source: 'bundle',  dir: join(repoRoot, 'skills', name) },
    { source: 'global',  dir: join(homeDir, '.claude', 'skills', name) },
    { source: 'project', dir: join(projectDir, '.claude', 'skills', name) },
    ...dirs.filter((p) => p.plugin === null || p.plugin !== ownerName).map(asHit),
  ];
  const searched = chain.map((c) => join(c.dir, 'SKILL.md'));
  for (let i = 0; i < chain.length; i++) {
    if (existsSync(searched[i])) return { source: chain[i].source, path: chain[i].dir, searched };
  }
  return { source: null, path: null, searched };
}

export function collectRequiredSkills(registry, planOrKeys) {
  const nodeKeys = new Set();
  if (planOrKeys && typeof planOrKeys !== 'string' && typeof planOrKeys[Symbol.iterator] === 'function') {
    for (const key of planOrKeys) nodeKeys.add(key);
  } else {
    for (const group of planOrKeys?.steps || []) for (const node of group) nodeKeys.add(node.key);
  }
  const bySkill = new Map();
  for (const key of nodeKeys) {
    for (const skill of registry?.[key]?.requiresSkills || []) {
      if (!bySkill.has(skill)) bySkill.set(skill, new Set());
      bySkill.get(skill).add(key);
    }
  }
  return [...bySkill.keys()].sort().map((skill) => {
    const requiredBy = [...bySkill.get(skill)].sort();
    const origin = requiredBy
      .map((k) => registry?.[k]?.origin)
      .find((o) => typeof o === 'string' && o.startsWith('plugin:'));
    return origin ? { skill, requiredBy, origin } : { skill, requiredBy };
  });
}

export function validateSkills(required, ctx) {
  const resolved = new Map();
  const missing = [];
  const invalid = [];
  for (const { skill, requiredBy, origin } of required) {
    if (!isValidSkillName(skill)) { invalid.push({ skill, requiredBy }); continue; }
    const r = resolveSkill(skill, { ...ctx, origin: origin ?? null });
    if (r.source === null) missing.push({ skill, requiredBy, searched: r.searched });
    else resolved.set(skill, { source: r.source, path: r.path, requiredBy });
  }
  if (invalid.length) {
    throw new Error(
      `Preflight failed: ${invalid.length} required skill(s) have an invalid skill name. ` +
        'A skill name becomes a directory name under `.claude/skills/`, so it may contain only ' +
        'letters, digits, `.`, `_` and `-`, and may not be `.` or `..`:\n' +
        invalid
          .map((m) => `  - ${JSON.stringify(m.skill)} (required by ${m.requiredBy.join(', ')})`)
          .join('\n'),
    );
  }
  if (missing.length) {
    const lines = missing.map(
      (m) =>
        `  - skill "${m.skill}" (required by ${m.requiredBy.join(', ')}) not found. Searched:\n` +
        m.searched.map((p) => `      ${p}`).join('\n'),
    );
    throw new Error(
      `Preflight failed: ${missing.length} required skill(s) unavailable. ` +
        `Bundle them in the worca-cc repo (skills/<name>/) or install under ~/.claude/skills/:\n` +
        lines.join('\n'),
    );
  }
  return resolved;
}

// Why: The project's own folder as a target would get skills written into the user's work tree.
export async function injectSkills(resolutions, { targets, rel = join('.claude', 'skills') }) {
  const injected = [];
  for (const [skill, r] of resolutions) {
    if (r.source !== 'bundle' && !String(r.source || '').startsWith('plugin:')) continue;
    for (const t of targets || []) {
      await cp(r.path, join(t, rel, skill), { recursive: true });
    }
    injected.push(skill);
  }
  return injected;
}
