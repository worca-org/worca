export const SKILL_NAME_RE  = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const SKILL_NAME_MAX = 64;
export const RESERVED_SKILL_NAMES = ['synced', 'anthropic-skills'];
export const SKILL_ID_SRC = '(?:skill:plugin:[a-z][a-z0-9]*(?:-[a-z0-9]+)*/[a-z0-9]+(?:-[a-z0-9]+)*|skill:library:[a-z0-9]+(?:-[a-z0-9]+)*)';
export const SKILL_ID_RE  = new RegExp('^(?=.{1,1024}$)' + SKILL_ID_SRC + '$');
export const PLUGIN_NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;

export function skillIdOf({ source, plugin, name } = {}) {
  if (source === 'plugin') return `skill:plugin:${plugin}/${name}`;
  if (source === 'library') return `skill:library:${name}`;
  return null;
}

export function parseSkillId(id) {
  if (typeof id !== 'string' || !SKILL_ID_RE.test(id)) return null;
  if (id.startsWith('skill:library:')) return { source: 'library', plugin: null, name: id.slice('skill:library:'.length) };
  const rest = id.slice('skill:plugin:'.length);
  const i = rest.indexOf('/');
  return { source: 'plugin', plugin: rest.slice(0, i), name: rest.slice(i + 1) };
}
