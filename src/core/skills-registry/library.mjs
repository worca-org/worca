import { readFileSync, existsSync, rmSync, renameSync, readdirSync, chmodSync, mkdirSync, copyFileSync, lstatSync } from 'node:fs';
import { join, dirname, basename, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { worcaHome } from '../projects.mjs';
import { withLock } from '../metrics/lock.mjs';
import { writeJsonAtomic } from '../json-atomic.mjs';
import { inspectSkillDir, skillNameProblem } from './inspect.mjs';

export class SkillLibraryError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.name = 'SkillLibraryError';
    this.status = status;
    if (extra) Object.assign(this, extra);
  }
}
const fail = (status, message, extra) => { throw new SkillLibraryError(status, message, extra); };

export function skillsDir() { return join(worcaHome(), 'skills'); }
const libraryFile = () => join(skillsDir(), 'library.json');

export const STAGE_RE = /^[0-9a-f]{16}$/;
export function stagesDir() { return join(worcaHome(), 'tmp', 'skills'); }
export function stageDirOf(stage) {
  if (typeof stage !== 'string' || !STAGE_RE.test(stage)) fail(400, 'not an import stage');
  return join(stagesDir(), stage);
}

const map = () => Object.create(null);
const isMap = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

const NEWER = 'the skill library needs a newer Worca';
const DAMAGED = 'the skill library file skills/library.json is damaged; fix it or remove it';
const present = (p) => { try { return !!lstatSync(p, { throwIfNoEntry: false }); } catch { return false; } };

function load(strict) {
  const empty = (damaged) => ({ newer: false, damaged, skills: map() });
  const damaged = () => (strict ? fail(409, DAMAGED) : empty(true));
  let text;
  try { text = readFileSync(libraryFile(), 'utf8'); } catch (e) {
    if (e.code === 'ENOENT' && !present(libraryFile())) return empty(false);
    if (strict && e.code !== 'ENOENT') throw e;
    return damaged();
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let doc = null;
  try { doc = JSON.parse(text); } catch {}
  if (!isMap(doc)) return damaged();
  if (['number', 'string'].includes(typeof doc.schema) && Number(doc.schema) > 1) return { newer: true, damaged: false, skills: map() };
  if (doc.skills !== undefined && !isMap(doc.skills)) return damaged();
  const skills = map();
  for (const [name, entry] of Object.entries(doc.skills ?? {})) {
    if (skillNameProblem(name) === null && isMap(entry)) skills[name] = entry;
  }
  return { newer: false, damaged: false, skills };
}

export function readSkillLibrary() { return load(false); }

const TEMP_RE = /^(?:\.(?:incoming|outgoing)-[0-9a-f]{8}|library\.json\.[0-9a-f]{8}\.tmp)$/;
function sweep() {
  let names;
  try { names = readdirSync(skillsDir()); } catch { return; }
  for (const n of names) if (TEMP_RE.test(n)) rmSync(join(skillsDir(), n), { recursive: true, force: true });
}

let queue = Promise.resolve();
const holding = new AsyncLocalStorage();
const nested = () => holding.getStore()?.active === true;
const NESTED = 'withSkillsLock: skill library operations never nest';

export function withSkillsLock(fn, lockOpts) {
  if (nested()) return Promise.reject(new Error(NESTED));
  const run = queue.then(() => {
    mkdirSync(skillsDir(), { recursive: true, mode: 0o700 });
    return withLock(join(skillsDir(), '.lock'), () => {
      const hold = { active: true };
      return holding.run(hold, async () => {
        try {
          const library = load(true);
          if (library.newer) fail(409, NEWER);
          sweep();
          const tx = {
            library,
            write: () => {
              if (!hold.active) throw new Error('withSkillsLock: tx.write after the lock was released');
              writeJsonAtomic(libraryFile(), { schema: 1, skills: library.skills }, { mode: 0o600 });
            },
          };
          return await fn(tx);
        } finally { hold.active = false; }
      });
    }, lockOpts);
  });
  queue = run.catch(() => {});
  return run.catch((e) => { throw e?.code === 'LOCK_TIMEOUT' ? new SkillLibraryError(503, 'the skill library is busy') : e; });
}

function readStage(stageDir) {
  if (typeof stageDir !== 'string') fail(400, 'not an import stage');
  const dir = resolve(stageDir);
  if (dirname(dir) !== resolve(stagesDir()) || !STAGE_RE.test(basename(dir))) fail(400, 'not an import stage');
  const st = lstatSync(dir, { throwIfNoEntry: false });
  if (st && !st.isDirectory()) fail(400, 'not an import stage');
  let meta = null;
  try { meta = JSON.parse(readFileSync(`${dir}.json`, 'utf8')); } catch {}
  if (!st || !isMap(meta) || !(meta.origin === null || isMap(meta.origin))) fail(404, 'this import is no longer staged; start it again');
  return { dir, meta };
}

function dropStage(dir) {
  rmSync(dir, { recursive: true, force: true });
  rmSync(`${dir}.json`, { force: true });
}
// Why: The library holds the skill already: a stage that cannot be removed must not fail the import.
function dropStageAfter(dir) {
  try { dropStage(dir); } catch {}
}

function checked(dir, name) {
  const nameProblem = skillNameProblem(name);
  if (nameProblem) fail(400, nameProblem);
  const inspection = inspectSkillDir(dir, { name });
  if (inspection.problems.length) fail(400, inspection.problems.join('; '), { problems: inspection.problems });
  return inspection;
}

function lockDown(dir) {
  if (process.platform === 'win32') return;
  chmodSync(dir, 0o700);
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) lockDown(p);
    else chmodSync(p, lstatSync(p).mode & 0o111 ? 0o700 : 0o600);
  }
}

function copyIn(stageDir) {
  const tmp = join(skillsDir(), `.incoming-${randomBytes(4).toString('hex')}`);
  const copy = (from, to) => {
    mkdirSync(to, { recursive: true });
    for (const e of readdirSync(from, { withFileTypes: true })) {
      if (e.name === '.git') continue;
      if (e.isDirectory()) copy(join(from, e.name), join(to, e.name));
      else if (e.isFile() || e.isSymbolicLink()) copyFileSync(join(from, e.name), join(to, e.name));
    }
  };
  copy(stageDir, tmp);
  lockDown(tmp);
  return tmp;
}

export async function commitImport(stageDir, name) {
  const stage = readStage(stageDir);
  if (stage.meta.update) fail(400, 'this stage holds an update; apply it with Update');
  const inspection = checked(stage.dir, name);
  const entry = await withSkillsLock(async (tx) => {
    readStage(stage.dir);
    if (Object.hasOwn(tx.library.skills, name)) fail(409, `a skill named "${name}" is already in the library`);
    const tmp = copyIn(stage.dir);
    const dest = join(skillsDir(), name);
    rmSync(dest, { recursive: true, force: true });
    renameSync(tmp, dest);
    const now = new Date().toISOString();
    const e = {
      origin: stage.meta.origin, hash: inspection.hash, importedAt: now, updatedAt: now,
      files: inspection.files.length, bytes: inspection.bytes, scripts: inspection.scripts, shellBlocks: inspection.shellBlocks,
    };
    tx.library.skills[name] = e;
    tx.write();
    return e;
  });
  dropStageAfter(stage.dir);
  return entry;
}

export async function removeLibrarySkill(name, { beforeRemove } = {}) {
  if (nested()) throw new Error(NESTED);
  const nameProblem = skillNameProblem(name);
  if (nameProblem) fail(400, nameProblem);
  const missing = () => fail(404, `no skill named "${name}" in the library`);
  const lib = readSkillLibrary();
  if (lib.newer) fail(409, NEWER);
  if (lib.damaged) fail(409, DAMAGED);
  if (!Object.hasOwn(lib.skills, name)) missing();
  if (beforeRemove) await beforeRemove();
  return withSkillsLock(async (tx) => {
    if (!Object.hasOwn(tx.library.skills, name)) missing();
    const entry = tx.library.skills[name];
    rmSync(join(skillsDir(), name), { recursive: true, force: true });
    delete tx.library.skills[name];
    tx.write();
    return entry;
  });
}

export async function applyUpdate(name, stageDir) {
  const nameProblem = skillNameProblem(name);
  if (nameProblem) fail(400, nameProblem);
  const stage = readStage(stageDir);
  if (stage.meta.update !== name) fail(400, `this stage is not an update of "${name}"`);
  const inspection = checked(stage.dir, name);
  const entry = await withSkillsLock(async (tx) => {
    readStage(stage.dir);
    if (!Object.hasOwn(tx.library.skills, name)) fail(404, `no skill named "${name}" in the library`);
    const tmp = copyIn(stage.dir);
    const dest = join(skillsDir(), name);
    const old = join(skillsDir(), `.outgoing-${randomBytes(4).toString('hex')}`);
    if (existsSync(dest)) renameSync(dest, old);
    renameSync(tmp, dest);
    const e = {
      ...tx.library.skills[name], origin: stage.meta.origin, hash: inspection.hash, updatedAt: new Date().toISOString(),
      files: inspection.files.length, bytes: inspection.bytes, scripts: inspection.scripts, shellBlocks: inspection.shellBlocks,
    };
    tx.library.skills[name] = e;
    tx.write();
    // Why: The update is saved already: an old folder that cannot be removed now must not fail it.
    try { rmSync(old, { recursive: true, force: true }); } catch {}
    return e;
  });
  dropStageAfter(stage.dir);
  return entry;
}
