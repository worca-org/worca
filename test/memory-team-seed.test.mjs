import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useGitSandbox, makeOrigin, cloneAs, git } from './helpers/metrics-git.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { addProject } from '../src/core/projects.mjs';
import { writeProjectSettings } from '../src/core/settings-cascade.mjs';
import { memoryRoot, projectScope, writeMemory, readMemory } from '../src/core/memory-store.mjs';
import { _testing as teamGit } from '../src/core/team-branch.mjs';
import { previewTeamSeed, seedTeamMemory, undoTeamSeed, queueTeamChanges, refreshTeamLayer, teamMemoryStatus, switchTeamMemoryOn, TEAM_MEMORY_BRANCH, TEAM_NOTES_REL, TEAM_MARKER_KEY, _testing } from '../src/core/memory-team.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const skip = process.platform === 'win32' ? 'sh not portable to win32' : false;
const root = tmpDir('worca-team-seed-');
useGitSandbox(before, after);
useTempHome(after);
after(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => { _testing.reset(); teamGit.reset(); });

const NOW = '2026-10-17T10:00:00.000Z';
const LATER = '2026-10-17T11:00:00.000Z';
const note = (description, body) => `---\nname: x\ndescription: ${description}\n---\n${body}\n`;
let mates = 0;

async function project(name, notes) {
  const bare = makeOrigin(root, name);
  const dir = cloneAs(root, 'me', bare, name);
  const key = (await addProject({ name, path: dir })).find((p) => p.name === name).key;
  for (const [n, [desc, body]] of Object.entries(notes)) await writeMemory(memoryRoot(), projectScope(key), n, note(desc, body), { source: 'user', now: NOW });
  await switchTeamMemoryOn(key, dir, () => writeProjectSettings({ projectDir: dir }, { 'memory.team': true }));
  return { bare, dir, key };
}
function teammate(p, notes) {
  const m = cloneAs(root, `mate-${++mates}`, p.bare, 'w');
  if (git(m, 'ls-remote', 'origin', TEAM_MEMORY_BRANCH).trim()) {
    git(m, 'fetch', '-q', 'origin', `${TEAM_MEMORY_BRANCH}:${TEAM_MEMORY_BRANCH}`);
    git(m, 'checkout', '-q', TEAM_MEMORY_BRANCH);
  } else {
    git(m, 'checkout', '-q', '--orphan', TEAM_MEMORY_BRANCH);
    git(m, 'rm', '-rqf', '.');
  }
  const dir = join(m, ...TEAM_NOTES_REL.split('/'));
  mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(notes)) writeFileSync(join(dir, `${name}.md`), `---\nname: ${name}\ndescription: About ${name}\nupdated: 2026-10-17T09:00:00.000Z\nauthor: Ana\n---\n${body}\n`);
  git(m, 'add', '-A'); git(m, 'commit', '-qm', 'memory: a teammate'); git(m, 'push', '-q', 'origin', TEAM_MEMORY_BRANCH);
}
const onTeam = (p, name) => { try { return git(p.bare, 'show', `${TEAM_MEMORY_BRANCH}:${TEAM_NOTES_REL}/${name}.md`); } catch { return null; } };
const local = (p, name) => readMemory(memoryRoot(), projectScope(p.key), name);
const decisionsOf = (pv) => (name, action) => { const n = pv.notes.find((x) => x.name === name); return { name, action, hash: n.hash, teamHash: n.team?.hash ?? null }; };
const states = async (p, names) => { const st = await teamMemoryStatus(p.key); return names.map((n) => st.notes.find((x) => x.name === n)?.state); };

test('Undo: my notes come back — also one a teammate updated since — nothing is pushed, what the seeding shared stays on the team, and a re-save of a note put back uploads nothing', { skip }, async () => {
  const p = await project('ud', { alpha: ['About alpha', 'Mine, alpha.'], beta: ['About beta', 'Mine, beta.'], build: ['How to build', 'Mine: make.'] });
  teammate(p, { build: 'Theirs: npm run build.' });
  const d = decisionsOf(await previewTeamSeed(p.key));
  await seedTeamMemory(p.key, [d('alpha', 'share'), d('beta', 'share'), d('build', 'take-team')]);
  teammate(p, { alpha: 'Ana rewrote alpha.' });
  await refreshTeamLayer(p.key, { maxAgeMs: 0 });
  assert.match((await local(p, 'alpha')).body, /Ana rewrote alpha\./, 'precondition: my tracked copy followed the team');
  const head = git(p.bare, 'rev-parse', TEAM_MEMORY_BRANCH).trim();
  const u = await undoTeamSeed(p.key);
  assert.deepEqual([[...u.restored].sort(), u.cancelled, u.failed], [['alpha', 'build'], [], []]);
  assert.match((await local(p, 'alpha')).body, /Mine, alpha\./);
  assert.match((await local(p, 'build')).body, /Mine: make\./);
  assert.ok((await local(p, 'beta')).meta.extra[TEAM_MARKER_KEY], 'a landed share as it was stays a tracked copy');
  assert.equal(git(p.bare, 'rev-parse', TEAM_MEMORY_BRANCH).trim(), head, 'the undo pushed nothing');
  assert.match(onTeam(p, 'alpha'), /Ana rewrote alpha\./); assert.match(onTeam(p, 'beta'), /Mine, beta\./);
  await writeMemory(memoryRoot(), projectScope(p.key), 'alpha', (await local(p, 'alpha')).text, { source: 'user', now: LATER });
  assert.deepEqual((await queueTeamChanges(p.key, ['alpha'], { flush: false })).queued, []);
  assert.deepEqual(await states(p, ['alpha', 'build', 'beta']), ['local', 'local', 'shared']);
  await assert.rejects(undoTeamSeed(p.key), (err) => err.code === 'ENOSEED');
});

