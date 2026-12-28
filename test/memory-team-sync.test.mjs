import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { rmSync, existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { useGitSandbox, makeOrigin, cloneAs, git, branchFiles, rejectAllPushes } from './helpers/metrics-git.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { addProject } from '../src/core/projects.mjs';
import { writeProjectSettings } from '../src/core/settings-cascade.mjs';
import { memoryRoot, projectScope, GLOBAL_SCOPE, writeMemory, readMemory, listSnapshots } from '../src/core/memory-store.mjs';
import { _testing as teamGit } from '../src/core/team-branch.mjs';
import { queueTeamChanges, teamClientText, flushTeamMemory, refreshTeamLayer, teamMemoryStatus, teamMemorySettingChanged, teamMemoryRoot, TEAM_MEMORY_BRANCH, TEAM_NOTES_REL, TEAM_MARKER_KEY, _testing } from '../src/core/memory-team.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const skip = process.platform === 'win32' ? 'pre-receive hooks / sh not portable to win32' : false;
const CHILD = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures/team-memory/machine-child.mjs');
const root = tmpDir('worca-team-mem-');
const homeB = tmpDir('worca-home-b-');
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
const writeA = async (name, text) => { await writeMemory(memoryRoot(), projectScope(keyA), name, text, { source: 'user', now: NOW }); return queueTeamChanges(keyA, [name], { flush: false }); };
const localA = (name) => readMemory(memoryRoot(), projectScope(keyA), name);

before(async () => {
  bare = makeOrigin(root, 'shop');
  dirA = cloneAs(root, 'machineA', bare, 'shop');
  keyA = (await addProject({ name: 'shop', path: dirA })).find((p) => p.name === 'shop').key;
  writeProjectSettings({ projectDir: dirA }, { 'memory.team': true });
  dirB = cloneAs(root, 'machineB', bare, 'shop');
  await child({ op: 'join', name: 'shop', dir: dirB });
});

test('the first shared note starts the orphan worca-memory branch: README, config, one file per note, no local-only fields', { skip }, async () => {
  assert.equal(branchFiles(bare, TEAM_MEMORY_BRANCH), null, 'nothing exists before anything is shared');
  assert.deepEqual((await writeA('deploy-trap', note('Read before deploying', 'Run migrations before the deploy.'))).queued, ['deploy-trap']);
  const r = await flushTeamMemory(keyA, noSleep);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(branchFiles(bare, TEAM_MEMORY_BRANCH), ['.worca-memory/config.json', '.worca-memory/notes/deploy-trap.md', 'README.md']);
  assert.equal(git(bare, 'rev-list', '--max-parents=0', '--count', TEAM_MEMORY_BRANCH), '1', 'an orphan: one root');
  const shared = git(bare, 'show', `${TEAM_MEMORY_BRANCH}:${TEAM_NOTES_REL}/deploy-trap.md`);
  assert.match(shared, /^name: deploy-trap$/m);
  assert.match(shared, /^author: machineA dev$/m);
  assert.doesNotMatch(shared, /^(source|team):/m, 'no local run id, no tracking marker');
  assert.match((await localA('deploy-trap')).meta.extra[TEAM_MARKER_KEY], /^[0-9a-f]{40}$/, 'the shared note is now a tracked copy');
});

test('concurrent push: A\'s first push is rejected non-fast-forward, A refetches, re-applies, and both notes land', { skip }, async () => {
  await writeA('ci-cache', note('Read when CI is slow', 'Clear the cache key when the lockfile changes.'));
  let raced = 0;
  const r = await flushTeamMemory(keyA, { ...noSleep, hooks: { beforePush: async ({ attempt }) => {
    if (attempt !== 1) return;
    raced++;
    const b = await child({ op: 'write', dir: dirB, note: 'flaky-e2e', text: note('Read when e2e is red', 'The e2e suite needs TZ=UTC.') });
    assert.equal(b.ok, true, JSON.stringify(b));
  } } });
  assert.equal(raced, 1);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.attempts, 2, 'first push non-fast-forward; second after fetch + reset + re-apply');
  assert.deepEqual(onBranch(), ['ci-cache', 'deploy-trap', 'flaky-e2e']);
});

test('gate: a note with an email is BLOCKED with its reason and never leaves; the edit that passes is shared', { skip }, async () => {
  const q = await writeA('oncall', note('Read when paging', 'Page bob.smith@acme.io for the database.'));
  assert.deepEqual(q.queued, []);
  assert.ok(q.blocked[0].reason);
  assert.equal((await flushTeamMemory(keyA, noSleep)).pushed, 0);
  assert.ok(!onBranch().includes('oncall'));
  const row = (await teamMemoryStatus(keyA)).notes.find((n) => n.name === 'oncall');
  assert.equal(row.state, 'blocked');
  assert.doesNotMatch(JSON.stringify(row), /bob\.smith/, 'rule and line only');
  assert.deepEqual((await writeA('oncall', note('Read when paging', 'Page the database on-call rotation.'))).queued, ['oncall']);
  await writeA('from-sandbox', note('Read first', 'Clean when it was queued.'));
  await writeMemory(memoryRoot(), projectScope(keyA), 'from-sandbox', note('Read first', 'Clean, but nobody approved it.'), { source: 'sandbox:r1', now: NOW });
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.ok(onBranch().includes('oncall'));
  const held = (await teamMemoryStatus(keyA)).notes.find((n) => n.name === 'from-sandbox');
  assert.deepEqual([onBranch().includes('from-sandbox'), held.state, held.reason?.split(':')[0]], [false, 'blocked', 'held for review'], 'what a sandboxed run wrote waits for a person');
});

test('same-note edit: last write wins, history keeps both, A\'s unedited copy follows the team; A\'s edited (blocked) copy stays', { skip }, async () => {
  await writeA('ci-cache', note('Read when CI is slow', 'Cache host is 10.0.3.17.'));
  const b1 = await child({ op: 'write', dir: dirB, note: 'deploy-trap', text: note('Read before deploying', 'Run migrations, THEN warm the cache.') });
  const b2 = await child({ op: 'write', dir: dirB, note: 'ci-cache', text: note('Read when CI is slow', 'B\'s take on the cache.') });
  assert.equal(b1.ok && b2.ok, true, JSON.stringify([b1, b2]));
  assert.equal(git(bare, 'rev-list', '--count', TEAM_MEMORY_BRANCH, '--', `${TEAM_NOTES_REL}/deploy-trap.md`), '2', 'git history keeps A\'s version');
  const r = await refreshTeamLayer(keyA, { maxAgeMs: 0 });
  assert.deepEqual(r.followed, ['deploy-trap']);
  const d = await localA('deploy-trap');
  assert.match(d.body, /THEN warm the cache/);
  assert.equal(d.meta.source, 'team');
  assert.match((await localA('ci-cache')).body, /10\.0\.3\.17/, 'an edited copy is never overwritten');
  assert.equal((await teamMemoryStatus(keyA)).notes.find((n) => n.name === 'ci-cache').state, 'blocked');
});

test('deletions: B forgets its tracked copy ⇒ the team loses it ⇒ A\'s unedited copy goes too (restorable)', { skip }, async () => {
  const f = await child({ op: 'forget', dir: dirB, note: 'deploy-trap' });
  assert.equal(f.ok, true, JSON.stringify(f));
  assert.ok(!onBranch().includes('deploy-trap'));
  const r = await refreshTeamLayer(keyA, { maxAgeMs: 0 });
  assert.deepEqual(r.removed, ['deploy-trap']);
  assert.equal(await localA('deploy-trap'), null);
  assert.ok((await listSnapshots(memoryRoot(), projectScope(keyA))).some((s) => s.id.includes('-team') && s.files.includes('deploy-trap.md')), 'the store history keeps it');
});

test('a rejected push (branch protection) keeps the queue and the reason; the next push after the fix lands', { skip }, async () => {
  rejectAllPushes(bare, 'protected branch hook declined');
  await writeA('release-steps', note('Read before a release', 'Tag from main only.'));
  await writeA('late-leak', note('Read first', 'Clean when it was queued.'));
  await writeMemory(memoryRoot(), projectScope(keyA), 'late-leak', note('Read first', 'Then: page ops-lead@acme.io.'), { source: 'user', now: NOW });
  const r = await flushTeamMemory(keyA, noSleep);
  assert.equal(r.code, 'PUSH_REJECTED');
  const st = await teamMemoryStatus(keyA);
  assert.equal(st.notes.find((n) => n.name === 'release-steps').state, 'pending');
  assert.equal(st.notes.find((n) => n.name === 'late-leak').state, 'blocked', 'settled before the push: the failed push does not put it back as pending');
  assert.match(st.remote.lastError, /protected branch hook declined/);
  unlinkSync(join(bare, 'hooks', 'pre-receive'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.ok(onBranch().includes('release-steps'));
});

test('an opted-out project never runs git; switching on uploads nothing that existed; a global note never leaves', { skip }, async () => {
  const bareC = makeOrigin(root, 'billing');
  const dirC = cloneAs(root, 'machineA', bareC, 'billing');
  const keyC = (await addProject({ name: 'billing', path: dirC })).find((p) => p.name === 'billing').key;
  const calls = [];
  teamGit.setGit(async (cwd, args, opts) => { calls.push(cwd); return teamGit.defaultGit(cwd, args, opts); });
  await writeMemory(memoryRoot(), projectScope(keyC), 'old-note', note('Existed before', 'Written while off.'), { source: 'user', now: NOW });
  assert.deepEqual(await queueTeamChanges(keyC, ['old-note']), { queued: [], blocked: [], skipped: 'disabled' });
  assert.equal((await flushTeamMemory(keyC, noSleep)).skipped, 'disabled');
  assert.equal(await refreshTeamLayer(keyC, { maxAgeMs: 0 }), null);
  assert.deepEqual(calls.filter((c) => c.startsWith(dirC) || c.includes(keyC)), [], 'not one git call for an opted-out project');
  writeProjectSettings({ projectDir: dirC }, { 'memory.team': true });
  await teamMemorySettingChanged(keyC, dirC);
  assert.equal((await flushTeamMemory(keyC, noSleep)).pushed, 0);
  assert.equal(branchFiles(bareC, TEAM_MEMORY_BRANCH), null, 'switching on shared nothing');
  await writeMemory(memoryRoot(), GLOBAL_SCOPE, 'style', note('Commit style', 'Terse subjects.'), { source: 'user', now: NOW });
  await writeMemory(memoryRoot(), projectScope(keyC), 'old-note', note('Existed before', 'Changed after the switch.'), { source: 'user', now: NOW });
  await queueTeamChanges(keyC, ['old-note'], { flush: false });
  assert.equal((await flushTeamMemory(keyC, noSleep)).ok, true);
  assert.deepEqual(branchFiles(bareC, TEAM_MEMORY_BRANCH).filter((p) => p.startsWith(`${TEAM_NOTES_REL}/`)), [`${TEAM_NOTES_REL}/old-note.md`], 'the changed note only — never the global one');
});

test('switching off drops the queue: nothing queued is pushed later, and no fetch happens', { skip }, async () => {
  await writeA('draft', note('Draft', 'Not ready.'));
  writeProjectSettings({ projectDir: dirA }, { 'memory.team': null });
  await teamMemorySettingChanged(keyA, dirA);
  assert.equal((await flushTeamMemory(keyA, noSleep)).skipped, 'disabled');
  assert.equal(existsSync(join(teamMemoryRoot(), 'projects', keyA)), false);
  assert.equal(await refreshTeamLayer(keyA, { maxAgeMs: 0 }), null);
  writeProjectSettings({ projectDir: dirA }, { 'memory.team': true });
  assert.equal((await flushTeamMemory(keyA, noSleep)).pushed, 0, 'the dropped intent stays dropped');
  assert.ok(!onBranch().includes('draft'));
});

const roled = (description, body, roles) => `---\nname: x\ndescription: ${description}\n${roles ? `roles: ${roles}\n` : ''}---\n${body}\n`;
const editA = async (name, text) => {
  await writeMemory(memoryRoot(), projectScope(keyA), name, await teamClientText(projectScope(keyA), name, text), { source: 'user', now: NOW });
  return queueTeamChanges(keyA, [name], { flush: false });
};
const branchText = (name) => git(bare, 'show', `${TEAM_MEMORY_BRANCH}:${TEAM_NOTES_REL}/${name}.md`);

test('roles travel: a role-only edit on A reaches B; B removes them and A follows; a legacy push keeps A\'s roles; body and roles change together', { skip }, async () => {
  await writeA('roled', roled('Read before reviewing', 'Check the migration order.', 'planner'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.match(branchText('roled'), /^roles: planner\nteamFormat: 2$/m);
  assert.equal((await child({ op: 'write', dir: dirB, note: 'roled', text: roled('Read before reviewing', 'Check the migration order.', 'planner') })).ok, true, 'B holds a tracked copy');
  assert.deepEqual((await editA('roled', roled('Read before reviewing', 'Check the migration order.', 'Reviewer, planner'))).queued, ['roled']);
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.match(branchText('roled'), /^roles: planner, reviewer$/m);
  await child({ op: 'refresh', dir: dirB });
  assert.deepEqual((await child({ op: 'local', dir: dirB })).roled.roles, 'planner, reviewer', 'B\'s local copy gets the roles');
  assert.equal((await child({ op: 'write', dir: dirB, note: 'roled', text: roled('Read before reviewing', 'Check the migration order.', '') })).ok, true);
  assert.doesNotMatch(branchText('roled'), /^roles:/m);
  assert.match(branchText('roled'), /^teamFormat: 2$/m);
  await refreshTeamLayer(keyA, { maxAgeMs: 0 });
  assert.equal((await localA('roled')).meta.extra.roles, undefined, 'a roles-aware copy without roles: for every agent');
  assert.deepEqual((await editA('roled', roled('Read before reviewing', 'Check the migration order.', 'ask'))).queued, ['roled']);
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  const hand = cloneAs(root, 'machineOld', bare, 'shop');
  git(hand, 'fetch', '-q', 'origin', `${TEAM_MEMORY_BRANCH}:${TEAM_MEMORY_BRANCH}`);
  git(hand, 'checkout', '-q', TEAM_MEMORY_BRANCH);
  writeFileSync(join(hand, ...TEAM_NOTES_REL.split('/'), 'roled.md'), `---\nname: roled\ndescription: Read before reviewing\nupdated: ${NOW}\nauthor: old\n---\nCheck the migration order, then the seeds.\n`);
  git(hand, 'commit', '-qam', 'memory: update roled'); git(hand, 'push', '-q', 'origin', TEAM_MEMORY_BRANCH);
  assert.deepEqual((await refreshTeamLayer(keyA, { maxAgeMs: 0 })).followed, ['roled']);
  const a = await localA('roled');
  assert.deepEqual([a.body.trim(), a.meta.extra.roles], ['Check the migration order, then the seeds.', 'ask']);
  assert.equal((await teamMemoryStatus(keyA)).notes.find((n) => n.name === 'roled').state, 'shared', 'still following');
  assert.deepEqual((await editA('roled', roled('Read before reviewing', 'Seeds first.', 'planner'))).queued, ['roled']);
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  await child({ op: 'refresh', dir: dirB });
  const b = (await child({ op: 'local', dir: dirB })).roled;
  assert.deepEqual([b.body, b.roles], ['Seeds first.', 'planner']);
});
