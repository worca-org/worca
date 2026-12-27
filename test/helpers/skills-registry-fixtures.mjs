import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SKILL_FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'skills');
export const POSIX = process.platform !== 'win32';

export function copyFixture(name, destRoot, as = name) {
  const dest = join(destRoot, as);
  cpSync(join(SKILL_FIXTURES, name), dest, { recursive: true });
  return dest;
}

export function writeSkill(dir, files) {
  mkdirSync(dir, { recursive: true });
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}

export const skillMd = (name, description = `The ${name} skill.`, body = 'Do the thing.\n') =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}`;
