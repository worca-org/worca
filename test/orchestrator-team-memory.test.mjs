import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { useGitSandbox, makeOrigin, cloneAs, git, branchFiles } from './helpers/metrics-git.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedQuickFix } from './helpers/engines.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { runAgentExecution } from '../src/core/graph/executor.mjs';
import { addProject } from '../src/core/projects.mjs';
import { writeProjectSettings } from '../src/core/settings-cascade.mjs';
import { memoryRoot, projectScope, writeMemory, readMemory } from '../src/core/memory-store.mjs';
import { drainTeamMemoryFlushes, queueTeamChanges, flushTeamMemory, TEAM_MEMORY_BRANCH, TEAM_NOTES_REL, teamMemoryRoot } from '../src/core/memory-team.mjs';
import { listProposals } from '../src/core/memory-proposals.mjs';
import { createFakeE2b } from '../src/core/exec-env/e2b-fake.mjs';
import { _setE2bForTests } from '../src/core/exec-env/e2b-sdk.mjs';
import { _resetSlotsForTests } from '../src/core/exec-env/slots.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const skip = process.platform === 'win32' ? 'sh not portable to win32' : false;
const root = tmpDir('worca-orch-team-');
const HERMETIC_ROOT = tmpDir('worca-orch-team-proot-');
useGitSandbox(before, after);
useTempHome(after);
const prevEnv = {};
before(async () => {
  for (const k of ['WORCA_TEST_ALLOW_HOME_FALLBACK', 'WORCA_PROJECTS_ROOT', 'WORCA_RUN_ROOT']) prevEnv[k] = process.env[k];
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  process.env.WORCA_PROJECTS_ROOT = HERMETIC_ROOT;
  delete process.env.WORCA_RUN_ROOT;
  await seedQuickFix();
});
after(() => {
  for (const [k, v] of Object.entries(prevEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(root, { recursive: true, force: true });
  rmSync(HERMETIC_ROOT, { recursive: true, force: true });
});
const NOW = '2026-10-16T10:00:00.000Z';
const note = (description, body) => `---\nname: x\ndescription: ${description}\n---\n${body}\n`;
async function project(name, { team = true } = {}) {
  const bare = makeOrigin(root, name);
  const dir = cloneAs(root, 'machineA', bare, name);
  const p = (await addProject({ name, path: dir })).find((x) => x.name === name);
  if (team) writeProjectSettings({ projectDir: dir }, { 'memory.team': true });
  return { bare, dir, key: p.key };
}

test('a run in a sandbox queues nothing for the team: a new project note and the emptying of a shared one wait as proposals, the store and the team branch keep what they had', { skip, timeout: 180000 }, async () => {
  const { bare, dir, key } = await project('sandboxed');
  await writeMemory(memoryRoot(), projectScope(key), 'ci-trap', note('Read when CI is red', 'Pin TZ=UTC.').replace('name: x', 'name: ci-trap'), { source: 'user', now: NOW });
  await queueTeamChanges(key, ['ci-trap'], { flush: false });
  assert.equal((await flushTeamMemory(key, { projectDir: dir })).ok, true);
  const teamNotes = () => branchFiles(bare, TEAM_MEMORY_BRANCH).filter((f) => f.startsWith(`${TEAM_NOTES_REL}/`));
  assert.deepEqual(teamNotes(), [`${TEAM_NOTES_REL}/ci-trap.md`], 'precondition: on the team');
  const shared = (await readMemory(memoryRoot(), projectScope(key), 'ci-trap')).text;
  const tip = git(bare, 'rev-parse', TEAM_MEMORY_BRANCH);
  const fake = createFakeE2b({ root: mkdtempSync(join(root, 'e2b-fake-')) });
  _setE2bForTests(fake);
  _resetSlotsForTests();
  try {
    let done = false;
    const orch = createOrchestrator({ projectDir: dir, workflowId: 'wf_quick-fix', prompt: 'demo', claude: { mock: true }, auto: true, execEnv: 'e2b', runners: { producer: async (ctx) => {
      if (ctx.node.key === 'implementer' && !done) {
        done = true;
        await writeFile(join(ctx.memoryMount, 'project', 'new-trap.md'), note('Read before a release', 'Tag first.').replace('name: x', 'name: new-trap'));
        await writeFile(join(ctx.memoryMount, 'project', 'ci-trap.md'), '');
      }
      return runAgentExecution(ctx);
    } } });
    const r = await orch.run();
    assert.equal(r.status, 'done', r.error);
    assert.ok(done, 'the implementer ran with memory mounted');
    assert.equal(fake.events.filter((e) => e.type === 'create').length, 1, 'the run ran in a sandbox');
    await drainTeamMemoryFlushes();
    assert.deepEqual(teamNotes(), [`${TEAM_NOTES_REL}/ci-trap.md`], 'the team keeps the shared note and gets no new one');
    assert.equal(git(bare, 'rev-parse', TEAM_MEMORY_BRANCH), tip, 'nothing was pushed to the team branch');
    for (const sub of ['outbox', 'inflight']) {
      const d = join(teamMemoryRoot(), 'projects', key, sub);
      assert.deepEqual(existsSync(d) ? await readdir(d) : [], [], `the run queued nothing for the team (${sub})`);
    }
    assert.equal((await readMemory(memoryRoot(), projectScope(key), 'ci-trap'))?.text, shared, 'the store keeps the shared note, its team marker too');
    assert.equal(await readMemory(memoryRoot(), projectScope(key), 'new-trap'), null, 'and never takes the new one');
    assert.deepEqual((await listProposals(memoryRoot(), { runId: orch.pipeline.id })).map((p) => [p.name, p.kind]).sort(), [['ci-trap', 'delete'], ['new-trap', 'write']], 'both wait for a person');
  } finally { _setE2bForTests(null); }
});

function pushTeamNotes(bare, notes) {
  const w = mkdtempSync(join(root, 'mate-'));
  git(w, 'init', '-q', '-b', 'main'); git(w, 'config', 'user.name', 'mate'); git(w, 'config', 'user.email', 'mate@t');
  git(w, 'checkout', '-q', '--orphan', TEAM_MEMORY_BRANCH);
  const dir = join(w, ...TEAM_NOTES_REL.split('/'));
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(notes)) writeFileSync(join(dir, `${name}.md`), text.replace('name: x', `name: ${name}`));
  git(w, 'add', '-A'); git(w, 'commit', '-qm', 'memory: teammate notes');
  git(w, 'push', '-q', bare, TEAM_MEMORY_BRANCH);
  rmSync(w, { recursive: true, force: true });
}

test('a defragment run mounts no team folder, shares its merge and removes the note it merged away from the team; an opted-out project fetches and mounts nothing', { skip, timeout: 120000 }, async () => {
  const { bare, dir, key } = await project('billing');
  pushTeamNotes(bare, { 'billing-trap': note('Read before invoicing', 'Round half-even.') });
  await writeMemory(memoryRoot(), projectScope(key), 'a-keep', note('A', 'Rule A.'), { source: 'user', now: NOW });
  await writeMemory(memoryRoot(), projectScope(key), 'b-drop', note('B', 'Rule B.'), { source: 'user', now: NOW });
  await queueTeamChanges(key, ['b-drop'], { flush: false });
  assert.equal((await flushTeamMemory(key, { projectDir: dir })).ok, true);
  const teamNames = () => branchFiles(bare, TEAM_MEMORY_BRANCH).filter((f) => f.startsWith(`${TEAM_NOTES_REL}/`)).sort();
  assert.ok(teamNames().includes(`${TEAM_NOTES_REL}/b-drop.md`), 'precondition: b-drop is on the team');
  let rules = null;
  const defrag = createOrchestrator({ projectDir: dir, workflowId: 'wf_memory_defrag', memoryScope: 'project', prompt: 'Defragment.', claude: { mock: true }, auto: true,
    runners: { producer: async (ctx) => { if (ctx.node.key === 'memoryDefragmenter') rules = (await readdir(ctx.memoryRules)).sort(); return runAgentExecution(ctx); } } });
  assert.equal((await defrag.run()).status, 'done');
  assert.deepEqual(rules, ['.gitignore', 'project']);
  await drainTeamMemoryFlushes();
  assert.equal(await readMemory(memoryRoot(), projectScope(key), 'b-drop'), null, 'the mock defragmenter merged b-drop away');
  const names = teamNames();
  assert.ok(!names.includes(`${TEAM_NOTES_REL}/b-drop.md`), `the merged-away note left the team: ${names}`);
  assert.ok(names.includes(`${TEAM_NOTES_REL}/a-keep.md`), `the merge target is shared: ${names}`);
  const off = await project('edge', { team: false });
  pushTeamNotes(off.bare, { 'edge-trap': note('x', 'y') });
  let offTeam = null;
  const run = createOrchestrator({ projectDir: off.dir, workflowId: 'wf_quick-fix', prompt: 'demo', claude: { mock: true }, auto: true,
    runners: { producer: async (ctx) => { offTeam ??= existsSync(join(ctx.memoryRules, 'team')); return runAgentExecution(ctx); } } });
  assert.equal((await run.run()).status, 'done');
  assert.equal(offTeam, false);
  assert.equal(existsSync(join(teamMemoryRoot(), 'projects', off.key)), false, 'off: no team-memory state on this machine');
  assert.doesNotMatch(git(off.dir, 'worktree', 'list'), /team-memory/, 'off: no team worktree was added');
});
