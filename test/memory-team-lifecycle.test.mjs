import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { useGitSandbox, makeOrigin, cloneAs, git, branchFiles } from './helpers/metrics-git.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { patchFs } from './helpers/fs-gate.mjs';
import { addProject } from '../src/core/projects.mjs';
import { writeProjectSettings } from '../src/core/settings-cascade.mjs';
import { memoryRoot, projectScope, writeMemory, readMemory } from '../src/core/memory-store.mjs';
import { _testing as teamGit } from '../src/core/team-branch.mjs';
import { queueTeamChanges, flushTeamMemory, refreshTeamLayer, deleteTeamNote, TEAM_MEMORY_BRANCH, TEAM_NOTES_REL, TEAM_MARKER_KEY, _testing } from '../src/core/memory-team.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const skip = process.platform === 'win32' ? 'sh not portable to win32' : false;
const CHILD = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures/team-memory/machine-child.mjs');
const root = tmpDir('worca-team-life-');
const homeB = tmpDir('worca-home-life-b-');
useGitSandbox(before, after);
useTempHome(after);
after(() => { rmSync(root, { recursive: true, force: true }); rmSync(homeB, { recursive: true, force: true }); });
afterEach(() => { _testing.reset(); teamGit.reset(); });

const NOW = '2026-10-16T10:00:00.000Z';
const noSleep = { sleep: async () => {} };
const note = (description, body) => `---\nname: x\ndescription: ${description}\n---\n${body}\n`;
function child(args) {
  return new Promise((res, rej) => {
    const c = spawn(process.execPath, [CHILD], { env: { ...process.env, WORCA_HOME: homeB }, stdio: ['pipe', 'pipe', 'inherit'] });
    c.stdin.end(JSON.stringify(args));
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.on('error', rej);
    c.on('exit', (code) => {
      if (code !== 0) return rej(new Error(`child exited ${code}: ${out}`));
      try { res(JSON.parse(out)); } catch { rej(new Error(`child printed non-JSON: ${out}`)); }
    });
  });
}

let bare, dirA, dirB, keyA;
const onBranch = () => (branchFiles(bare, TEAM_MEMORY_BRANCH) || []).filter((p) => p.startsWith(`${TEAM_NOTES_REL}/`)).map((p) => p.slice(TEAM_NOTES_REL.length + 1, -3)).sort();
const showOnBranch = (name) => git(bare, 'show', `${TEAM_MEMORY_BRANCH}:${TEAM_NOTES_REL}/${name}.md`);
const writeA = async (name, text, now = NOW) => { await writeMemory(memoryRoot(), projectScope(keyA), name, text, { source: 'user', now }); return queueTeamChanges(keyA, [name], { flush: false }); };
const localA = (name) => readMemory(memoryRoot(), projectScope(keyA), name);

before(async () => {
  bare = makeOrigin(root, 'shop');
  dirA = cloneAs(root, 'machineA', bare, 'shop');
  keyA = (await addProject({ name: 'shop', path: dirA })).find((p) => p.name === 'shop').key;
  writeProjectSettings({ projectDir: dirA }, { 'memory.team': true });
  await writeA('seed', note('Seed', 'Starts the branch.'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  dirB = cloneAs(root, 'machineB', bare, 'shop');
  await child({ op: 'join', name: 'shop', dir: dirB });
});

test('the branch rewritten (force-pushed back to an older commit): a tracked copy absent from it is untracked and kept, even when an OLD commit once deleted that name', { skip }, async () => {
  await writeA('phoenix', note('Read first', 'First life.'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.equal((await child({ op: 'teamdelete', dir: dirB, note: 'phoenix' })).ok, true);
  const afterDelete = git(bare, 'rev-parse', TEAM_MEMORY_BRANCH);
  await refreshTeamLayer(keyA, { maxAgeMs: 0 });
  assert.equal(await localA('phoenix'), null);
  await writeA('phoenix', note('Read first', 'Second life, written after the deletion.'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.ok((await localA('phoenix')).meta.extra[TEAM_MARKER_KEY]);
  git(bare, 'update-ref', `refs/heads/${TEAM_MEMORY_BRANCH}`, afterDelete);
  const r = await refreshTeamLayer(keyA, { maxAgeMs: 0 });
  assert.deepEqual(r.removed, [], 'nobody deleted the second life');
  const kept = await localA('phoenix');
  assert.ok(kept, 'kept');
  assert.match(kept.body, /Second life/);
});

test('a note or a claim that cannot be READ once (EMFILE, EBUSY) is retried, never taken as a deletion or as a share', { skip }, async () => {
  await writeA('busy', note('Read first', 'v1'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  await writeA('busy', note('Read first', 'v2'));
  const failOnce = (suffix) => { let armed = true; return patchFs('readFile', (orig) => async (p, ...a) => {
    if (armed && typeof p === 'string' && p.endsWith(suffix)) { armed = false; throw Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' }); }
    return orig(p, ...a);
  }); };
  let restore = failOnce(join('projects', keyA, 'busy.md'));
  try { await flushTeamMemory(keyA, noSleep); } finally { restore(); }
  assert.ok(onBranch().includes('busy'), 'not removed from the team by a transient read error');
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.match(showOnBranch('busy'), /v2/, 'the next flush pushes the edit');
  await writeA('retire', note('Read first', 'To be removed from the team.'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  await deleteTeamNote(keyA, 'retire', { flush: false });
  restore = failOnce(join('inflight', 'retire.json'));
  try { await flushTeamMemory(keyA, noSleep); } finally { restore(); }
  await flushTeamMemory(keyA, noSleep);
  assert.ok(!onBranch().includes('retire'), 'the team delete still goes, never turned into a share');
  assert.equal((await localA('retire')).meta.extra[TEAM_MARKER_KEY], undefined, 'and the local copy stays a plain local note');
});

