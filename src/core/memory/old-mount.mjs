export { MEMORY_RULES_REL as OLD_RULES_REL } from '../mount-folder.mjs';

export const OLD_RULES_GITIGNORE = '*\n';
export const OLD_RULES_ENTRIES = Object.freeze(['global', 'project', 'projects', 'team']);

const LEFTOVER = /^(.+)\.(?:[0-9a-f]{8}\.tmp|tmp-\d+-\d+(?:-\d+)?|e2b-[0-9a-f]{8})$/;
export const leftoverOf = (name) => LEFTOVER.exec(name)?.[1] ?? null;
export const isOldLeftover = (name) => LEFTOVER.test(name);

export function isOldRulesFolder({ gitignore, names }) {
  return gitignore === OLD_RULES_GITIGNORE
    && names.every((name) => name === '.gitignore' || OLD_RULES_ENTRIES.includes(name) || isOldLeftover(name));
}
