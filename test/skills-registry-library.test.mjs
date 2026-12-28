import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, lstatSync, mkdirSync, symlinkSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { useTempHome } from './helpers/temp-home.mjs';
import { copyFixture, writeSkill, skillMd, POSIX } from './helpers/skills-registry-fixtures.mjs';
import { SkillLibraryError, skillsDir, stagesDir, readSkillLibrary, commitImport, removeLibrarySkill } from '../src/core/skills-registry/library.mjs';

const root = useTempHome(after);
beforeEach(() => { process.env.WORCA_HOME = mkdtempSync(join(root, 'h-')); });

const plain = (v) => JSON.parse(JSON.stringify(v));
const libFile = () => join(skillsDir(), 'library.json');
function stage(fill, meta = { origin: null }) {
  const dir = join(stagesDir(), randomBytes(8).toString('hex'));
  mkdirSync(dir, { recursive: true });
  if (typeof fill === 'string') copyFixture(fill, dir, '.'); else writeSkill(dir, fill);
  writeFileSync(`${dir}.json`, JSON.stringify(meta));
  return dir;
}
const rejects = (p, status) => assert.rejects(p, (e) => e instanceof SkillLibraryError && e.status === status);

test('a damaged library.json is never replaced: reads are empty and damaged, every write is 409, the file is kept', async () => {
  await commitImport(stage('alpha'), 'alpha');
  const good = readFileSync(libFile(), 'utf8');
  for (const text of [`${good.trimEnd().slice(0, -1)}, }`, 'not json{', '[]', JSON.stringify({ schema: 1, skills: [] })]) {
    writeFileSync(libFile(), text);
    assert.deepEqual(plain(readSkillLibrary()), { newer: false, damaged: true, skills: {} }, text);
    await rejects(commitImport(stage({ 'SKILL.md': skillMd('b') }), 'b'), 409);
    await rejects(removeLibrarySkill('alpha'), 409);
    assert.equal(readFileSync(libFile(), 'utf8'), text, 'the damaged file is left for the user');
  }
  assert.equal(existsSync(join(skillsDir(), 'b')), false);
  assert.equal(existsSync(join(skillsDir(), 'alpha')), true);
  if (POSIX) {
    rmSync(libFile());
    symlinkSync(join(skillsDir(), 'gone.json'), libFile());
    assert.equal(readSkillLibrary().damaged, true, 'a dangling link is no missing file');
    await rejects(commitImport(stage({ 'SKILL.md': skillMd('c') }), 'c'), 409);
    assert.equal(lstatSync(libFile()).isSymbolicLink(), true);
  }
});
