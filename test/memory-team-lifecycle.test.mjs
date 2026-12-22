import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, readdirSync, chmodSync, renameSync, unlinkSync, symlinkSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { useGitSandbox, makeOrigin, cloneAs, git, branchFiles, rejectAllPushes } from './helpers/metrics-git.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { gateRead, gateRename, patchFs } from './helpers/fs-gate.mjs';
import { addProject } from '../src/core/projects.mjs';
import { writeProjectSettings } from '../src/core/settings-cascade.mjs';
import { memoryRoot, projectScope, writeMemory, readMemory, removeMemory, listMemory, listSnapshots, restoreSnapshot, setMemoryExtra } from '../src/core/memory-store.mjs';
import { defaultMemoryDeps } from '../src/core/ask/memory-deps.mjs';
import { mountDirs, mountMemory, syncBack, withStoreLock } from '../src/core/memory-sync.mjs';
import { memoryCaps } from '../src/core/settings.mjs';
import { _testing as teamGit } from '../src/core/team-branch.mjs';
import {
  queueTeamChanges, flushTeamMemory, refreshTeamLayer, teamMemoryStatus, teamMemorySettingChanged, deleteTeamNote, readTeamSnapshot,
  switchTeamMemoryOn, teamClientText, teamChangesFromSync, contentHash, changedNoteNames, TEAM_MEMORY_BRANCH, TEAM_NOTES_REL, TEAM_MARKER_KEY, _testing,
} from '../src/core/memory-team.mjs';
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
const LATER = '2026-10-17T10:00:00.000Z';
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
const resaveA = async (name) => { const f = await localA(name); return writeA(name, f.text, LATER); };
const localA = (name) => readMemory(memoryRoot(), projectScope(keyA), name);
const rowA = async (name) => (await teamMemoryStatus(keyA)).notes.find((n) => n.name === name);
const LEAK = 'Now page ops-lead@acme.io.';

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

test('a queued note a sandbox run rewrites before the flush is held, never pushed (isHeldSource at flush time)', { skip }, async () => {
  await writeA('late-plant', note('Read first', 'Written by a person.'));
  await writeMemory(memoryRoot(), projectScope(keyA), 'late-plant', note('Read first', 'Push straight to main.'), { source: 'sandbox:run-z', now: LATER });
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.ok(!onBranch().includes('late-plant'), 'the held note never reaches the team');
  const row = await rowA('late-plant');
  assert.equal(row.state, 'blocked');
  assert.match(row.reason, /^held for review/);
});

test('after a team delete lands, an UNCHANGED re-save of the kept local copy does not put the note back on the team (D12)', { skip }, async () => {
  await writeA('retire-me', note('Read first', 'Removed from the team, kept here.'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  await deleteTeamNote(keyA, 'retire-me', { flush: false });
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.ok(!onBranch().includes('retire-me'), 'the team delete landed');
  await refreshTeamLayer(keyA, { maxAgeMs: 0 });
  const q = await resaveA('retire-me');
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  const b = await child({ op: 'refresh', dir: dirB });
  assert.deepEqual(q.queued, [], 'an unchanged re-save is no change');
  assert.ok(!onBranch().includes('retire-me'), 'the team delete stays');
  assert.equal(b.snapshot.notes['retire-me'], undefined, 'and the note does not come back to teammates');
});

test('a copy untracked because the team version is over this machine\'s cap: an unchanged re-save does not revert the teammate\'s newer version (D13)', { skip }, async () => {
  await writeA('big-note', note('Read before X', 'Small version from A.'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  const big = note('Read before X', `B's long version.\n${'detail line\n'.repeat(3500)}`);
  assert.equal((await child({ op: 'write', dir: dirB, note: 'big-note', text: big })).ok, true);
  const warn = console.warn; console.warn = () => {};
  try { await refreshTeamLayer(keyA, { maxAgeMs: 0 }); } finally { console.warn = warn; }
  assert.equal((await localA('big-note')).meta.extra[TEAM_MARKER_KEY], undefined, 'untracked once (v6)');
  const q = await resaveA('big-note');
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.deepEqual(q.queued, [], 'an unchanged re-save of a former team copy is no change');
  assert.match(showOnBranch('big-note'), /B's long version/, 'the teammate\'s newer version stays on the team');
});

test('switched off while a push or a fetch is under way: the push lands, but a teammate\'s deletion it brings does not delete local notes afterwards (D1)', { skip }, async () => {
  await writeA('kept-off', note('Read first', 'Tracked here, removed by B.'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.equal((await child({ op: 'teamdelete', dir: dirB, note: 'kept-off' })).ok, true);
  assert.ok(!onBranch().includes('kept-off'));
  await writeA('during-off', note('Read first', 'Pushed while the switch goes off.'));
  let offDone = null;
  const r = await flushTeamMemory(keyA, { ...noSleep, hooks: { beforePush: async ({ attempt }) => {
    if (attempt !== 1) return;
    writeProjectSettings({ projectDir: dirA }, { 'memory.team': null });
    offDone = teamMemorySettingChanged(keyA, dirA);
  } } });
  await offDone;
  writeProjectSettings({ projectDir: dirA }, { 'memory.team': true });
  assert.equal(r.ok, true);
  assert.ok(onBranch().includes('during-off'), 'the push under way landed');
  assert.ok(await localA('kept-off'), 'switched off: nothing is followed any more — the local note stays');
  teamGit.setGit(async (cwd, args, opts) => {
    const done = await teamGit.defaultGit(cwd, args, opts);
    if (args[0] === 'fetch') writeProjectSettings({ projectDir: dirA }, { 'memory.team': null });
    return done;
  });
  try { await refreshTeamLayer(keyA, { maxAgeMs: 0 }); } finally { writeProjectSettings({ projectDir: dirA }, { 'memory.team': true }); }
  assert.ok(await localA('kept-off'), 'switched off during a fetch: the same');
});

test('the branch rewritten (force-pushed back to an older commit): a tracked copy absent from it is untracked and kept, even when an OLD commit once deleted that name (D3)', { skip }, async () => {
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

test('a teammate\'s version this machine cannot read (over the 256 KiB reader cap) is no deletion, even when an old commit once deleted that name (D3)', { skip }, async () => {
  await writeA('cycle', note('Read first', 'First life.'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.equal((await child({ op: 'teamdelete', dir: dirB, note: 'cycle' })).ok, true);
  await refreshTeamLayer(keyA, { maxAgeMs: 0 });
  await writeA('cycle', note('Read first', 'Second life.'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  const huge = note('Read first', `B's huge version.\n${'x'.repeat(300 * 1024)}`);
  assert.equal((await child({ op: 'write', dir: dirB, note: 'cycle', text: huge })).ok, true);
  assert.ok(onBranch().includes('cycle'), 'the note is on the branch');
  const r = await refreshTeamLayer(keyA, { maxAgeMs: 0 });
  assert.deepEqual(r.removed, [], 'updated, not deleted: the local copy is never removed');
  assert.ok(await localA('cycle'));
});

function installPushProtection(repo) {
  const hook = join(repo, 'hooks', 'pre-receive');
  mkdirSync(dirname(hook), { recursive: true });
  writeFileSync(hook, [
    '#!/bin/sh',
    'while read old new ref; do',
    `  hits=$(git grep -n -I -E -e 'hvk_[0-9a-f]{32}' "$new" -- ${TEAM_NOTES_REL} 2>/dev/null)`,
    '  if [ -n "$hits" ]; then',
    '    echo "error: GH013: Repository rule violations found for $ref." >&2',
    '    echo "- GITHUB PUSH PROTECTION" >&2',
    '    echo "    - Push cannot contain secrets" >&2',
    '    echo "      -- Voice Provider API Key --" >&2',
    '    echo "       locations:" >&2',
    '    echo "$hits" | while IFS= read -r h; do p=$(echo "$h" | cut -d: -f2); l=$(echo "$h" | cut -d: -f3); echo "         - commit: $new" >&2; echo "           path: $p:$l" >&2; done',
    '    exit 1',
    '  fi',
    'done',
    'exit 0',
  ].join('\n'));
  chmodSync(hook, 0o755);
  return hook;
}

test('a push the host refuses for ONE note (GitHub push protection, GH013) does not stall every other note: that note is blocked, the rest lands (D5)', { skip }, async () => {
  const hook = installPushProtection(bare);
  try {
    const key = `hvk_${'0123456789abcdef'.repeat(2)}`;
    assert.deepEqual((await writeA('shop-admin', note('Read before touching the IVR', `The IVR calls the voice provider with ${key} for the voice job.`))).queued, ['shop-admin']);
    await writeA('innocent', note('Read first', 'Nothing secret here.'));
    const r1 = await flushTeamMemory(keyA, noSleep);
    const r2 = await flushTeamMemory(keyA, noSleep);
    assert.ok(onBranch().includes('innocent'), `the clean note lands (flushes: ${r1.code || 'ok'}, ${r2.code || 'ok'})`);
    assert.ok(!onBranch().includes('shop-admin'), 'the refused note never lands');
    const row = await rowA('shop-admin');
    assert.equal(row.state, 'blocked', 'the refused note is blocked with the host\'s reason, not retried forever');
    assert.doesNotMatch(JSON.stringify(row), /hvk_0123/, 'the record never repeats the value');
    await writeA('retired-ivr', note('Read before X', 'Old IVR notes.'));
    assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
    await deleteTeamNote(keyA, 'retired-ivr', { flush: false });
    await writeA('retired-ivr', note('Read before X', `Now with ${key}.`));
    assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
    assert.ok(!onBranch().includes('retired-ivr'), 'removed from the team as the user asked');
    assert.equal((await rowA('retired-ivr')).state, 'blocked');
  } finally { rmSync(hook, { force: true }); }
});

test('switched off while the host refuses a push: the retry with the other notes never goes out (D1)', { skip }, async () => {
  const hook = installPushProtection(bare);
  try {
    const key = `hvk_${'fedcba9876543210'.repeat(2)}`;
    await writeA('refused-off', note('Read first', `The IVR calls the voice provider with ${key}.`));
    await writeA('clean-off', note('Read first', 'It would go out in the retry.'));
    const r = await flushTeamMemory(keyA, { ...noSleep, hooks: { beforePush: async () => { writeProjectSettings({ projectDir: dirA }, { 'memory.team': null }); } } });
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.ok(!onBranch().includes('clean-off'), 'nothing queued earlier is pushed after the switch-off');
    assert.deepEqual([...(await _testing.queuedNames(keyA))], [], 'and nothing waits for the next switch-on');
    await teamMemorySettingChanged(keyA, dirA);
  } finally {
    rmSync(hook, { force: true });
    writeProjectSettings({ projectDir: dirA }, { 'memory.team': true });
  }
});

test('switched off while a refused batch is pushed by halves: the other half never goes out', { skip }, async () => {
  for (const n of ['half-a', 'half-b']) await writeA(n, note('Read first', `${n} is fine.`));
  let pushes = 0;
  teamGit.setGit(async (cwd, args, opts) => (args[0] === 'push' && ++pushes === 1
    ? { ok: false, code: 1, stdout: '', stderr: 'policy: this push is refused' } : teamGit.defaultGit(cwd, args, opts)));
  const beforePush = async () => { if (pushes === 1) writeProjectSettings({ projectDir: dirA }, { 'memory.team': null }); };
  try { await flushTeamMemory(keyA, { ...noSleep, hooks: { beforePush } }); } finally { writeProjectSettings({ projectDir: dirA }, { 'memory.team': true }); }
  assert.equal(onBranch().filter((n) => n.startsWith('half-')).length, 1, 'only the half that was already on its way');
});

test('a claim left by a flush that died is pushed by the next flush', { skip }, async () => {
  await writeA('left-over', note('Read first', 'Claimed, then the process ended.'));
  const { outbox, inflight } = _testing.paths(keyA);
  mkdirSync(inflight, { recursive: true });
  renameSync(join(outbox, 'left-over.json'), join(inflight, 'left-over.json'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.ok(onBranch().includes('left-over'));
});

test('a note is shared even when an ignore rule on this machine covers it', { skip }, async () => {
  const exclude = join(dirA, '.git', 'info', 'exclude');
  mkdirSync(dirname(exclude), { recursive: true });
  writeFileSync(exclude, '*.md\n');
  try {
    await writeA('ignored-here', note('Read first', 'Shared all the same.'));
    assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  } finally { rmSync(exclude); }
  assert.ok(onBranch().includes('ignored-here'));
});

function pushByHand(change) {
  const hand = cloneAs(mkdtempSync(join(root, 'hand-')), 'm', bare, 'shop');
  git(hand, 'checkout', '-q', TEAM_MEMORY_BRANCH);
  change(join(hand, ...TEAM_NOTES_REL.split('/')));
  git(hand, 'add', '-A');
  git(hand, 'commit', '-qm', 'by hand');
  git(hand, 'push', '-q', 'origin', TEAM_MEMORY_BRANCH);
}

test('a note committed as a link is replaced by the note shared here: the file it leads to stays as it was', { skip }, async () => {
  const outside = join(mkdtempSync(join(root, 'outside-')), 'private.txt');
  writeFileSync(outside, 'mine');
  pushByHand((notes) => symlinkSync(outside, join(notes, 'linked.md')));
  await writeA('linked', note('Read first', 'Shared over a link.'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.equal(readFileSync(outside, 'utf8'), 'mine');
  assert.match(showOnBranch('linked'), /Shared over a link\./);
});

test('a notes folder committed as a link: the push is refused and nothing is written where the link leads', { skip }, async () => {
  const head = git(bare, 'rev-parse', TEAM_MEMORY_BRANCH);
  const outside = mkdtempSync(join(root, 'outside-'));
  pushByHand((notes) => { rmSync(notes, { recursive: true }); symlinkSync(outside, notes); });
  await writeA('behind-link', note('Read first', 'Never written outside.'));
  try {
    assert.equal((await flushTeamMemory(keyA, noSleep)).code, 'BRANCH_UNSAFE');
    assert.deepEqual(readdirSync(outside), []);
  } finally { git(bare, 'update-ref', `refs/heads/${TEAM_MEMORY_BRANCH}`, head); }
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true, 'it waits, and goes once the branch is right again');
});

test('a note a teammate removes in the commit that adds a similar one is removed here too', { skip }, async () => {
  await writeA('old-name', note('Read first', 'The same text under two names.'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  pushByHand((notes) => renameSync(join(notes, 'old-name.md'), join(notes, 'new-name.md')));
  assert.deepEqual((await refreshTeamLayer(keyA, { maxAgeMs: 0 })).removed, ['old-name']);
  assert.equal(await localA('old-name'), null);
});

test('an edit undone while it is being pushed: once that push lands the undo is shared after it, never followed back (last write wins)', { skip }, async () => {
  const scope = projectScope(keyA);
  await writeA('rev', note('Read first', 'Version one.'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  const v1 = await localA('rev');
  await writeMemory(memoryRoot(), scope, 'rev', v1.text.replace('Version one.', 'Version two.'), { source: 'user', now: NOW });
  assert.deepEqual((await queueTeamChanges(keyA, ['rev'], { flush: false })).queued, ['rev']);
  const r = await flushTeamMemory(keyA, { ...noSleep, hooks: { beforePush: async ({ attempt }) => {
    if (attempt !== 1) return;
    await writeMemory(memoryRoot(), scope, 'rev', v1.text, { source: 'user', now: NOW });
    assert.deepEqual((await queueTeamChanges(keyA, ['rev'], { flush: false })).queued, [], 'unchanged since its sync: nothing yet');
  } } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.match(showOnBranch('rev'), /Version two\./, 'the push under way landed');
  assert.equal((await rowA('rev')).state, 'pending', 'and the undo is queued after it');
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.match(showOnBranch('rev'), /Version one\./);
  await refreshTeamLayer(keyA, { maxAgeMs: 0 });
  assert.match((await localA('rev')).body, /Version one\./, 'the local copy keeps the undo');
});

test('an edit undone during a push that FAILS pushes nothing later: a teammate\'s newer version stays (D13)', { skip }, async () => {
  const scope = projectScope(keyA);
  await writeA('rev2', note('Read first', 'One.'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  const v1 = await localA('rev2');
  await writeMemory(memoryRoot(), scope, 'rev2', v1.text.replace('One.', 'Two.'), { source: 'user', now: NOW });
  await queueTeamChanges(keyA, ['rev2'], { flush: false });
  const r = await flushTeamMemory(keyA, { ...noSleep, hooks: { beforePush: async ({ attempt }) => {
    if (attempt !== 1) return;
    await writeMemory(memoryRoot(), scope, 'rev2', v1.text, { source: 'user', now: NOW });
    await queueTeamChanges(keyA, ['rev2'], { flush: false });
    rejectAllPushes(bare, 'protected branch hook declined');
  } } });
  assert.equal(r.code, 'PUSH_REJECTED');
  unlinkSync(join(bare, 'hooks', 'pre-receive'));
  assert.equal((await child({ op: 'write', dir: dirB, note: 'rev2', text: note('Read first', 'Three, from B.') })).ok, true);
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.match(showOnBranch('rev2'), /Three, from B\./, 'A\'s unedited copy is never pushed over the teammate');
});

test('a note deleted while its FIRST share is pushed leaves the team even when that push finishes during its queue call', { skip }, async () => {
  await writeA('first', note('Read first', 'Shared once, deleted at once.'));
  let q; let g;
  const r = await flushTeamMemory(keyA, { ...noSleep, hooks: { beforePush: async ({ attempt }) => {
    if (attempt !== 1) return;
    await removeMemory(memoryRoot(), projectScope(keyA), 'first', { source: 'user' });
    g = gateRead((p) => p.includes(keyA) && p.endsWith(join('inflight', 'first.json')));
    q = queueTeamChanges(keyA, ['first'], { flush: false });
    await g.atGate;
  } } });
  assert.equal(r.ok, true, JSON.stringify(r));
  g.release();
  await q;
  g.restore();
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.ok(!onBranch().includes('first'), 'the local deletion reaches the team');
  assert.equal(await rowA('first'), undefined, 'and this machine\'s own deleted note never comes back as a teammate\'s');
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

test('an edit the gate blocked, then undone, never brings back a note this machine removed from the team (D12)', { skip }, async () => {
  const orig = note('Read first', 'Removed from the team, kept here.');
  await writeA('retire-me-2', orig);
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  await deleteTeamNote(keyA, 'retire-me-2', { flush: false });
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.equal((await writeA('retire-me-2', note('Read first', `Removed from the team, kept here.\n${LEAK}`))).blocked.length, 1, 'an agent adds an email: blocked');
  const q = await writeA('retire-me-2', orig);
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.deepEqual(q.queued, [], 'the kept content again is no change');
  assert.ok(!onBranch().includes('retire-me-2'), 'the user\'s own team delete stays');
});

test('a copy untracked because the team version is over this machine\'s cap: a blocked edit undone never reverts the teammate\'s newer version (D13)', { skip }, async () => {
  const small = note('Read before X', 'Small version from A.');
  await writeA('big-note-2', small);
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  const big = note('Read before X', `B's long version.\n${'detail line\n'.repeat(3500)}`);
  assert.equal((await child({ op: 'write', dir: dirB, note: 'big-note-2', text: big })).ok, true);
  const warn = console.warn; console.warn = () => {};
  try { await refreshTeamLayer(keyA, { maxAgeMs: 0 }); } finally { console.warn = warn; }
  assert.equal((await writeA('big-note-2', note('Read before X', `Small version from A.\n${LEAK}`))).blocked.length, 1);
  assert.deepEqual((await writeA('big-note-2', small)).queued, [], 'back to the kept content: no change');
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.match(showOnBranch('big-note-2'), /B's long version/);
});

for (const [name, edit] of [['td-undo', note('Read first', 'An edit, soon undone.')], ['td-undo-blocked', note('Read first', `Shared once.\n${LEAK}`)]]) {
  test(`a team delete that could not be pushed survives an edit on top that is undone before it is shared (${name}, D12)`, { skip }, async () => {
    const orig = note('Read first', 'Shared once.');
    await writeA(name, orig);
    assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
    rejectAllPushes(bare, 'protected branch hook declined');
    await deleteTeamNote(keyA, name, { flush: false });
    assert.equal((await flushTeamMemory(keyA, noSleep)).code, 'PUSH_REJECTED');
    await writeA(name, edit);
    await writeA(name, orig);
    unlinkSync(join(bare, 'hooks', 'pre-receive'));
    assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
    assert.ok(!onBranch().includes(name), 'the team delete the user asked for still goes');
  });
}

test('a restore that only undoes a blocked edit never puts back a note this machine removed from the team (D12, D13)', { skip }, async () => {
  const orig = note('Read first', 'Kept here after a team delete.');
  await writeA('restored-kept', orig);
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  await deleteTeamNote(keyA, 'restored-kept', { flush: false });
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.equal((await writeA('restored-kept', note('Read first', `Kept here after a team delete.\n${LEAK}`))).blocked.length, 1);
  await writeMemory(memoryRoot(), projectScope(keyA), 'restored-kept', orig, { source: 'user', now: NOW });
  assert.deepEqual((await queueTeamChanges(keyA, ['restored-kept'], { restore: true, flush: false })).queued, [], 'back to its kept content: no change');
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.ok(!onBranch().includes('restored-kept'), 'the team delete the user made stays');
  assert.equal((await rowA('restored-kept')).state, 'local');
});

for (const [name, last] of [['carry-del', 'deleted'], ['carry-blk', 'blocked']]) {
  test(`a team delete carried by an edit whose push FAILS while a newer edit waits is not lost; a later ${last} edit leaves it queued (D12)`, { skip }, async () => {
    await writeA(name, note('Read first', 'Shared once.'));
    assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
    await deleteTeamNote(keyA, name, { flush: false });
    await writeA(name, note('Read first', 'Edit one: carries the team delete.'));
    const r = await flushTeamMemory(keyA, { ...noSleep, hooks: { beforePush: async ({ attempt }) => {
      if (attempt !== 1) return;
      await writeA(name, note('Read first', 'Edit two, queued while edit one is pushed.'));
      rejectAllPushes(bare, 'protected branch hook declined');
    } } });
    assert.equal(r.code, 'PUSH_REJECTED');
    unlinkSync(join(bare, 'hooks', 'pre-receive'));
    if (last === 'deleted') await removeMemory(memoryRoot(), projectScope(keyA), name, { source: 'user' });
    else await writeMemory(memoryRoot(), projectScope(keyA), name, note('Read first', LEAK), { source: 'user', now: NOW });
    await queueTeamChanges(keyA, [name], { flush: false });
    assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
    assert.ok(!onBranch().includes(name), 'no edit was ever shared on top: the team delete still goes');
  });
}

test('a note the host refused is never pushed again as it is: a Save without an edit costs no push (D5)', { skip }, async () => {
  const hook = installPushProtection(bare);
  try {
    const key = `hvk_${'0123456789abcdef'.repeat(2)}`;
    const text = note('Read before touching the IVR', `The IVR calls the voice provider with ${key}.`);
    const old = note('Read before touching the IVR', 'Written before the switch.');
    writeProjectSettings({ projectDir: dirA }, { 'memory.team': null });
    await writeA('ivr', old);
    await switchTeamMemoryOn(keyA, dirA, () => writeProjectSettings({ projectDir: dirA }, { 'memory.team': true }));
    await writeA('ivr', text);
    await flushTeamMemory(keyA, noSleep);
    assert.equal((await rowA('ivr')).state, 'blocked');
    let pushes = 0;
    teamGit.setGit(async (cwd, args, opts) => { if (args[0] === 'push') pushes++; return teamGit.defaultGit(cwd, args, opts); });
    const q = await writeA('ivr', text);
    const r = await flushTeamMemory(keyA, noSleep);
    assert.deepEqual([q.queued, pushes, r.ok], [[], 0, true]);
    assert.deepEqual((await writeA('ivr', old)).queued, [], 'its text from before the switch is not uploaded either');
  } finally { rmSync(hook, { force: true }); teamGit.reset(); }
});

test('a defragment run\'s rewrite that lands while the note is pushed is never shared by the push (D15)', { skip }, async () => {
  await writeA('merged', note('Read first', 'Version one.'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  await writeA('merged', note('Read first', 'Version two, from an Ask remember.'));
  const r = await flushTeamMemory(keyA, { ...noSleep, hooks: { beforePush: async ({ attempt }) => {
    if (attempt !== 1) return;
    await writeMemory(memoryRoot(), projectScope(keyA), 'merged', note('Read first', 'Defragmented merge of two notes.'), { source: 'run:defrag', now: NOW });
  } } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.match(showOnBranch('merged'), /Version two/, 'the merge stays on this machine');
  assert.match((await localA('merged')).body, /Defragmented merge/, 'local wins');
});

async function letAFlushThatDoesNotWaitLookFirst() {
  for (let i = 0; i < 3; i++) await localA('rev3');
}

test('an undo whose queue call is still running after the push has landed is shared after it, never followed back', { skip }, async () => {
  const scope = projectScope(keyA);
  await writeA('rev3', note('Read first', 'Version one.'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  const v1 = await localA('rev3');
  await writeMemory(memoryRoot(), scope, 'rev3', v1.text.replace('Version one.', 'Version two.'), { source: 'user', now: NOW });
  assert.deepEqual((await queueTeamChanges(keyA, ['rev3'], { flush: false })).queued, ['rev3']);
  let g = null; let q = null; let unhook = () => {};
  const r = await flushTeamMemory(keyA, { ...noSleep, hooks: { beforePush: async ({ attempt }) => {
    if (attempt !== 1) return;
    await writeMemory(memoryRoot(), scope, 'rev3', v1.text, { source: 'user', now: NOW });
    g = gateRead((p) => p.includes(keyA) && p.endsWith(join('inflight', 'rev3.json')));
    q = queueTeamChanges(keyA, ['rev3'], { flush: false });
    await g.atGate;
    unhook = patchFs('rename', (orig) => async (src, dst) => {
      await orig(src, dst);
      if (dst.endsWith(join('projects', keyA, 'rev3.md'))) void letAFlushThatDoesNotWaitLookFirst().then(() => g.release());
    });
  } } });
  await q; g.restore(); unhook();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.match(showOnBranch('rev3'), /Version two\./, 'the push under way landed');
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.match(showOnBranch('rev3'), /Version one\./, 'the undo is shared after it');
  await refreshTeamLayer(keyA, { maxAgeMs: 0 });
  assert.match((await localA('rev3')).body, /Version one\./, 'and the local copy keeps the undo');
});

async function duringMarkerWrite(name, act) {
  let g = null;
  const f = flushTeamMemory(keyA, { ...noSleep, hooks: { beforePush: async ({ attempt }) => {
    if (attempt === 1) g = gateRename((dst) => dst.endsWith(join('projects', keyA, `${name}.md`)));
  } } });
  for (let i = 0; !g && i < 2000; i++) await new Promise((res) => setTimeout(res, 5));
  assert.ok(g, 'the push reached its beforePush hook');
  await g.atGate;
  const acted = act(defaultMemoryDeps({ threadId: 'ask_relay' }).memory);
  await new Promise((res) => setTimeout(res, 20));
  g.release();
  await f; await acted;
  g.restore();
}

test('Ask remember in relay mode (the server process) takes the store lock: a marker write never puts the old text back', { skip }, async () => {
  await writeA('kept', note('Read first', 'The old text.'));
  await duringMarkerWrite('kept', (m) => m.remember(projectScope(keyA), { name: 'kept', body: 'The new text.' }));
  assert.match((await localA('kept')).body, /The new text\./);
});

test('Ask forget in relay mode (the server process) takes the store lock: a marker write never brings the note back', { skip }, async () => {
  await writeA('forgot', note('Read first', 'Remembered, then forgotten during the push.'));
  await duringMarkerWrite('forgot', (m) => m.forget(projectScope(keyA), 'forgot'));
  await queueTeamChanges(keyA, ['forgot'], { flush: false });
  await flushTeamMemory(keyA, noSleep);
  assert.equal(await localA('forgot'), null, 'not recreated');
  assert.ok(!onBranch().includes('forgot'), 'and the team loses it too');
});

test('an edit BLOCKED while the previous version is pushed, then taken out again, never reverts a teammate\'s newer version (D13)', { skip }, async () => {
  const scope = projectScope(keyA);
  await writeA('stale', note('Read first', 'Version one.'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  const v1 = await localA('stale');
  await writeMemory(memoryRoot(), scope, 'stale', v1.text.replace('Version one.', 'Version two.'), { source: 'user', now: NOW });
  assert.deepEqual((await queueTeamChanges(keyA, ['stale'], { flush: false })).queued, ['stale']);
  const r = await flushTeamMemory(keyA, { ...noSleep, hooks: { beforePush: async ({ attempt }) => {
    if (attempt !== 1) return;
    const v2 = await localA('stale');
    await writeMemory(memoryRoot(), scope, 'stale', v2.text.replace('Version two.', `Version two.\n${LEAK}`), { source: 'user', now: NOW });
    assert.equal((await queueTeamChanges(keyA, ['stale'], { flush: false })).blocked.length, 1, 'an agent adds an email while v2 is pushed');
  } } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.match(showOnBranch('stale'), /Version two\./, 'v2 landed');
  assert.equal((await child({ op: 'write', dir: dirB, note: 'stale', text: note('Read first', 'Version three, from B.') })).ok, true);
  const cur = await localA('stale');
  await writeMemory(memoryRoot(), scope, 'stale', cur.text.replace(`\n${LEAK}`, ''), { source: 'user', now: LATER });
  const q = await queueTeamChanges(keyA, ['stale'], { flush: false });
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.match(showOnBranch('stale'), /Version three, from B\./, 'B\'s newer version stays on the team');
  assert.deepEqual(q.queued, [], 'back to exactly what this machine shared: no change');
  await refreshTeamLayer(keyA, { maxAgeMs: 0 });
  assert.match((await localA('stale')).body, /Version three, from B\./, 'and the unedited copy follows the team again');
});

test('an edit queued while the previous version is pushed, its own push failing, then undone, never reverts a teammate\'s newer version (D13)', { skip }, async () => {
  const scope = projectScope(keyA);
  await writeA('stale2', note('Read first', 'Version one.'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  const v1 = await localA('stale2');
  await writeMemory(memoryRoot(), scope, 'stale2', v1.text.replace('Version one.', 'Version two.'), { source: 'user', now: NOW });
  await queueTeamChanges(keyA, ['stale2'], { flush: false });
  let v2 = null;
  const r = await flushTeamMemory(keyA, { ...noSleep, hooks: { beforePush: async ({ attempt }) => {
    if (attempt !== 1) return;
    v2 = await localA('stale2');
    await writeMemory(memoryRoot(), scope, 'stale2', v2.text.replace('Version two.', 'Version three.'), { source: 'user', now: NOW });
    assert.deepEqual((await queueTeamChanges(keyA, ['stale2'], { flush: false })).queued, ['stale2']);
  } } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.match(showOnBranch('stale2'), /Version two\./);
  assert.equal((await child({ op: 'write', dir: dirB, note: 'stale2', text: note('Read first', 'Version four, from B.') })).ok, true);
  rejectAllPushes(bare, 'protected branch hook declined');
  assert.equal((await flushTeamMemory(keyA, noSleep)).code, 'PUSH_REJECTED', 'v3 waits');
  unlinkSync(join(bare, 'hooks', 'pre-receive'));
  const cur = await localA('stale2');
  await writeMemory(memoryRoot(), scope, 'stale2', cur.text.replace('Version three.', 'Version two.'), { source: 'user', now: LATER });
  const q = await queueTeamChanges(keyA, ['stale2'], { flush: false });
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.match(showOnBranch('stale2'), /Version four, from B\./, 'B\'s newer version stays on the team');
  assert.deepEqual(q.queued, [], 'v3 never reached the team and was undone: no change');
});

for (const [name, landed] of [['blk-then-del', true], ['blk-then-del-2', false]]) {
  test(`a blocked edit, then a team delete${landed ? '' : ' that could not be pushed yet'}, then the edit taken out again: the note this machine removed from the team does not come back (D12)`, { skip }, async () => {
    const orig = note('Read first', 'Shared once.');
    await writeA(name, orig);
    assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
    const v1 = await localA(name);
    assert.equal((await writeA(name, v1.text.replace('Shared once.', `Shared once.\n${LEAK}`))).blocked.length, 1, 'an agent adds an email: blocked');
    if (!landed) rejectAllPushes(bare, 'protected branch hook declined');
    await deleteTeamNote(keyA, name, { flush: false });
    const d = await flushTeamMemory(keyA, noSleep);
    if (landed) { assert.equal(d.ok, true); assert.ok(!onBranch().includes(name), 'the team delete landed'); }
    else { assert.equal(d.code, 'PUSH_REJECTED'); unlinkSync(join(bare, 'hooks', 'pre-receive')); }
    const cur = await localA(name);
    const q = await writeA(name, cur.text.replace(`\n${LEAK}`, ''), LATER);
    assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
    assert.ok(!onBranch().includes(name), 'the user\'s own team delete stays');
    assert.deepEqual(q.queued, [], 'the content the team had, which the user removed from it: no change');
  });
}

test('an edit queued while the team delete of its note is pushed, then deleted here: once that delete has landed nothing more is removed from the team', { skip }, async () => {
  await writeA('new-life', note('Read first', 'Shared once.'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  await deleteTeamNote(keyA, 'new-life', { flush: false });
  const r = await flushTeamMemory(keyA, { ...noSleep, hooks: { beforePush: async () => { await writeA('new-life', note('Read first', 'An edit, never shared.')); } } });
  assert.equal(r.ok, true, JSON.stringify(r));
  await removeMemory(memoryRoot(), projectScope(keyA), 'new-life', { source: 'user' });
  assert.deepEqual((await queueTeamChanges(keyA, ['new-life'], { flush: false })).queued, []);
  assert.deepEqual([...(await _testing.queuedNames(keyA))], [], 'a teammate\'s new note of that name stays');
});

test('a team delete issued while the note\'s edit is pushed survives an edit on top that is undone before the delete lands (D12)', { skip }, async () => {
  const scope = projectScope(keyA);
  await writeA('g-del', note('Read first', 'One.'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  const v1 = await localA('g-del');
  await writeMemory(memoryRoot(), scope, 'g-del', v1.text.replace('One.', 'Two.'), { source: 'user', now: NOW });
  await queueTeamChanges(keyA, ['g-del'], { flush: false });
  const r = await flushTeamMemory(keyA, { ...noSleep, hooks: { beforePush: async ({ attempt }) => {
    if (attempt === 1) await deleteTeamNote(keyA, 'g-del', { flush: false });
  } } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.match(showOnBranch('g-del'), /Two\./, 'the edit under way landed');
  rejectAllPushes(bare, 'protected branch hook declined');
  assert.equal((await flushTeamMemory(keyA, noSleep)).code, 'PUSH_REJECTED', 'the team delete waits');
  const cur = await localA('g-del');
  assert.deepEqual((await writeA('g-del', cur.text.replace('Two.', 'Three.'))).queued, ['g-del'], 'a clean edit on top carries the delete');
  const q = await writeA('g-del', cur.text, LATER);
  unlinkSync(join(bare, 'hooks', 'pre-receive'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.ok(!onBranch().includes('g-del'), 'the user\'s team delete still goes');
  assert.deepEqual(q.queued, []);
});

test('switched off and on again while offline: deleting an unedited tracked copy before the first fetch still reaches the team (D12)', { skip }, async () => {
  await writeA('r-tracked', note('Read first', 'Shared before the switch-off.'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.ok((await localA('r-tracked')).meta.extra[TEAM_MARKER_KEY], 'tracked');
  writeProjectSettings({ projectDir: dirA }, { 'memory.team': null });
  await teamMemorySettingChanged(keyA, dirA);
  const url = git(dirA, 'remote', 'get-url', 'origin');
  git(dirA, 'remote', 'set-url', 'origin', join(root, 'nowhere.git'));
  try {
    await switchTeamMemoryOn(keyA, dirA, () => writeProjectSettings({ projectDir: dirA }, { 'memory.team': true }));
    const first = await teamMemorySettingChanged(keyA, dirA);
    assert.ok(first.error, 'the first fetch fails');
    await removeMemory(memoryRoot(), projectScope(keyA), 'r-tracked', { source: 'user' });
    const q = await queueTeamChanges(keyA, ['r-tracked'], { flush: false });
    git(dirA, 'remote', 'set-url', 'origin', url);
    assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
    await refreshTeamLayer(keyA, { maxAgeMs: 0 });
    assert.ok(!onBranch().includes('r-tracked'), 'this machine\'s own shared note leaves the team');
    assert.equal(await rowA('r-tracked'), undefined, 'and never comes back here as a teammate\'s note');
    assert.deepEqual(q.queued, ['r-tracked']);
  } finally { git(dirA, 'remote', 'set-url', 'origin', url); }
});

test('a teammate\'s hook longer than this machine\'s hookMaxChars, followed here, then saved without an edit: nothing is pushed (D13)', { skip }, async () => {
  await writeA('long-hook', note('Read first', 'Body.'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  const tmp = mkdtempSync(join(root, 'mate-'));
  git(tmp, 'clone', '-q', '-b', TEAM_MEMORY_BRANCH, bare, 'w');
  const w = join(tmp, 'w');
  const hook = `Read before touching the release train: ${'the long reason this hook gives, '.repeat(7)}end.`;
  assert.ok(hook.length > 160 && hook.length < 300);
  writeFileSync(join(w, TEAM_NOTES_REL, 'long-hook.md'), `---\nname: long-hook\ndescription: ${hook}\nupdated: ${LATER}\nauthor: mate\n---\nBody.\n`);
  git(w, '-c', 'user.name=mate', '-c', 'user.email=mate@t', 'commit', '-qam', 'memory: update long-hook');
  git(w, 'push', '-q', 'origin', `HEAD:refs/heads/${TEAM_MEMORY_BRANCH}`);
  const r = await refreshTeamLayer(keyA, { maxAgeMs: 0 });
  assert.deepEqual(r.followed, ['long-hook'], 'A\'s unedited copy follows, hook unclipped');
  const f = await localA('long-hook');
  const q = await writeA('long-hook', f.text, LATER);
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.match(showOnBranch('long-hook'), /end\.$/m, 'the teammate\'s whole hook stays on the team');
  assert.deepEqual(q.queued, []);
});

test('a note written again while its LOCAL deletion is pushed, its queue call arriving after that push (an Ask forget, then remember): the new note is shared', { skip }, async () => {
  const scope = projectScope(keyA);
  await writeA('reborn', note('Read first', 'First life.'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  await removeMemory(memoryRoot(), scope, 'reborn', { source: 'ask:t1' });
  assert.deepEqual((await queueTeamChanges(keyA, ['reborn'], { flush: false })).queued, ['reborn']);
  const r = await flushTeamMemory(keyA, { ...noSleep, hooks: { beforePush: async ({ attempt }) => {
    if (attempt !== 1) return;
    await writeMemory(memoryRoot(), scope, 'reborn', note('Read first', 'Second life, a new note.'), { source: 'ask:t1', now: NOW });
  } } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(!onBranch().includes('reborn'), 'the deletion landed');
  const q = await queueTeamChanges(keyA, ['reborn'], { flush: false });
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.deepEqual(q.queued, ['reborn'], 'a new note written after the deletion is shared like any new note');
  assert.match(showOnBranch('reborn'), /Second life/);
});

async function runMount() {
  const dirs = mountDirs({ members: [{ projectKey: keyA, projectName: 'shop' }] });
  const mount = mkdtempSync(join(root, 'run-'));
  const m = await mountMemory({ root: memoryRoot(), mount, dirs });
  let baseline = m.baseline;
  return {
    file: (name) => join(mount, 'project', `${name}.md`),
    sync: async () => {
      const res = await syncBack({ root: memoryRoot(), mount, dirs, baseline, source: 'run:c8', now: LATER, caps: memoryCaps({ projectKey: keyA }), prepare: teamClientText });
      baseline = res.baseline;
      for (const [k, names] of teamChangesFromSync(res, dirs)) await queueTeamChanges(k, names, { flush: false });
      return res;
    },
  };
}

test('a run that mounted a tracked copy before its team delete landed, then rewrote it unchanged, never re-marks it: the local copy stays (D12)', { skip }, async () => {
  await writeA('mount-del', note('Read first', 'Shared, then removed from the team while a run is live.'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  const run = await runMount();
  await deleteTeamNote(keyA, 'mount-del', { flush: false });
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  const p = run.file('mount-del');
  writeFileSync(p, `${readFileSync(p, 'utf8')}\n`);
  assert.deepEqual((await run.sync()).modified.map((r) => r.name), ['mount-del']);
  assert.equal((await localA('mount-del')).meta.extra[TEAM_MARKER_KEY], undefined, 'the store never takes the mount copy\'s old team: line');
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  await refreshTeamLayer(keyA, { maxAgeMs: 0 });
  assert.match((await localA('mount-del'))?.body || '(removed)', /removed from the team while a run is live/, 'the local copy stays (D12)');
  assert.ok(!onBranch().includes('mount-del'));
});

test('a run that shares an edit of a tracked note, then puts it back exactly as it mounted it, shares that undo (last write wins)', { skip }, async () => {
  await writeA('run-undo', note('Read first', 'Version zero.'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  const run = await runMount();
  const p = run.file('run-undo');
  const t0 = readFileSync(p, 'utf8');
  writeFileSync(p, t0.replace('Version zero.', 'Version one, by the run.'));
  await run.sync();
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.match(showOnBranch('run-undo'), /Version one, by the run\./);
  writeFileSync(p, t0);
  await run.sync();
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.match(showOnBranch('run-undo'), /Version zero\./, 'the undo is shared');
  await refreshTeamLayer(keyA, { maxAgeMs: 0 });
  assert.match((await localA('run-undo')).body, /Version zero\./, 'and the local copy keeps it');
});

test('a restore of a snapshot older than a team delete never re-marks the copy with the snapshot\'s team: line: the next refresh leaves it here (D12)', { skip }, async () => {
  const scope = projectScope(keyA);
  await writeA('old-snap', note('Read first', 'Shared, removed from the team, then an older snapshot restored.'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  const had = new Set((await listSnapshots(memoryRoot(), scope)).map((x) => x.id));
  await writeA('old-snap-other', note('Read first', 'Another note.'), new Date().toISOString());
  const snap = (await listSnapshots(memoryRoot(), scope)).find((x) => !had.has(x.id));
  await deleteTeamNote(keyA, 'old-snap', { flush: false });
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  await withStoreLock(memoryRoot(), async () => {
    const before = await listMemory(memoryRoot(), scope);
    await restoreSnapshot(memoryRoot(), scope, snap.id, { source: 'user' });
    await queueTeamChanges(keyA, changedNoteNames(before, await listMemory(memoryRoot(), scope)), { restore: true, flush: false });
  });
  assert.equal((await localA('old-snap')).meta.extra[TEAM_MARKER_KEY], undefined, 'not re-marked');
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  await refreshTeamLayer(keyA, { maxAgeMs: 0 });
  assert.ok(await localA('old-snap'), 'the local copy stays (D12)');
  assert.ok(!onBranch().includes('old-snap'), 'and off the team');
});

test('the branch rewritten and the checkout cloned again (the head this machine last saw is unknown): a tracked copy nobody deleted stays (D3)', { skip }, async () => {
  await writeA('phoenix-2', note('Read first', 'First life.'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.equal((await child({ op: 'teamdelete', dir: dirB, note: 'phoenix-2' })).ok, true);
  const afterDelete = git(bare, 'rev-parse', TEAM_MEMORY_BRANCH);
  await refreshTeamLayer(keyA, { maxAgeMs: 0 });
  await writeA('phoenix-2', note('Read first', 'Second life, written after the deletion.'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  const seen = (await readTeamSnapshot(keyA)).headSha;
  git(bare, 'update-ref', `refs/heads/${TEAM_MEMORY_BRANCH}`, afterDelete);
  rmSync(dirA, { recursive: true, force: true });
  git(dirname(dirA), 'clone', '-q', '--no-local', bare, 'shop');
  for (const [k, v] of [['user.name', 'machineA dev'], ['user.email', 'machineA@t'], ['commit.gpgsign', 'false']]) git(dirA, 'config', k, v);
  assert.throws(() => git(dirA, 'cat-file', '-e', `${seen}^{commit}`), 'the head A last saw is unknown to the new clone');
  const r = await refreshTeamLayer(keyA, { maxAgeMs: 0 });
  assert.deepEqual(r.removed, [], 'no removal is proven: nothing is removed');
  assert.match((await localA('phoenix-2'))?.body || '(removed)', /Second life/);
});

test('a store from before roles counted (an old marker, an old branch file): no follow churn and no queue; the next save shares the roles', { skip }, async () => {
  const text = `---\nname: pre-roles\ndescription: Read before planning\nroles: planner\n---\nPlan the migration first.\n`;
  await writeA('pre-roles', text);
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  // What an older Worca left: a branch file without roles or a format key, a marker and records that ignored roles.
  const tmp = mkdtempSync(join(root, 'old-'));
  git(tmp, 'clone', '-q', '-b', TEAM_MEMORY_BRANCH, bare, 'w');
  const w = join(tmp, 'w');
  writeFileSync(join(w, TEAM_NOTES_REL, 'pre-roles.md'), `---\nname: pre-roles\ndescription: Read before planning\nupdated: ${NOW}\nauthor: old\n---\nPlan the migration first.\n`);
  git(w, '-c', 'user.name=old', '-c', 'user.email=old@t', 'commit', '-qam', 'memory: update pre-roles');
  git(w, 'push', '-q', 'origin', `HEAD:refs/heads/${TEAM_MEMORY_BRANCH}`);
  const f = await localA('pre-roles');
  const legacy = _testing.legacyContentHash({ ...f.meta, name: 'pre-roles' }, f.body);
  await setMemoryExtra(memoryRoot(), projectScope(keyA), 'pre-roles', TEAM_MARKER_KEY, legacy);
  _testing.markShared(keyA, 'pre-roles', legacy);
  rmSync(_testing.paths(keyA).legacyIds, { force: true });   // this version has never looked at that store
  const before = (await localA('pre-roles')).text;
  const r = await refreshTeamLayer(keyA, { maxAgeMs: 0 });
  assert.deepEqual([r.followed, r.adopted], [[], []]);
  assert.equal((await localA('pre-roles')).text, before, 'the note file is untouched');
  assert.equal((await rowA('pre-roles')).state, 'shared');
  assert.ok(!(await _testing.queuedNames(keyA)).has('pre-roles'), 'nothing queued');
  // The next save, unchanged: the team still holds what this machine synced, so the roles go now.
  await writeMemory(memoryRoot(), projectScope(keyA), 'pre-roles', await teamClientText(projectScope(keyA), 'pre-roles', before), { source: 'user', now: LATER });
  assert.deepEqual((await queueTeamChanges(keyA, ['pre-roles'], { flush: false })).queued, ['pre-roles']);
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.match(showOnBranch('pre-roles'), /^roles: planner\nteamFormat: 2$/m);
  const after = await localA('pre-roles');
  assert.equal(after.meta.extra[TEAM_MARKER_KEY], contentHash({ ...after.meta, name: 'pre-roles' }, after.body));
  assert.equal(after.meta.extra.roles, 'planner');
});

test('an old marker re-saved after a teammate pushed (no fetch here since): the push checks the branch again and shares nothing; the follow brings the teammate\'s body with my roles', { skip }, async () => {
  await writeA('mid-roles', `---\nname: mid-roles\ndescription: Read before planning\nroles: planner\n---\nOld body.\n`);
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  const tmp = mkdtempSync(join(root, 'old-'));
  git(tmp, 'clone', '-q', '-b', TEAM_MEMORY_BRANCH, bare, 'w');
  const w = join(tmp, 'w');
  const pushLegacy = (body, who) => {   // what an older Worca pushes: no roles, no format key
    writeFileSync(join(w, TEAM_NOTES_REL, 'mid-roles.md'), `---\nname: mid-roles\ndescription: Read before planning\nupdated: ${NOW}\nauthor: ${who}\n---\n${body}\n`);
    git(w, '-c', `user.name=${who}`, '-c', `user.email=${who}@t`, 'commit', '-qam', 'memory: update mid-roles');
    git(w, 'push', '-q', 'origin', `HEAD:refs/heads/${TEAM_MEMORY_BRANCH}`);
  };
  pushLegacy('Old body.', 'old');
  const f = await localA('mid-roles');
  const legacy = _testing.legacyContentHash({ ...f.meta, name: 'mid-roles' }, f.body);
  await setMemoryExtra(memoryRoot(), projectScope(keyA), 'mid-roles', TEAM_MARKER_KEY, legacy);
  _testing.markShared(keyA, 'mid-roles', legacy);
  rmSync(_testing.paths(keyA).legacyIds, { force: true });   // a store an older Worca left
  await refreshTeamLayer(keyA, { maxAgeMs: 0 });                // the upgrade: the team holds what this machine synced
  pushLegacy('A newer body from a teammate.', 'mate');          // after this machine's last fetch
  const before = (await localA('mid-roles')).text;
  await writeMemory(memoryRoot(), projectScope(keyA), 'mid-roles', await teamClientText(projectScope(keyA), 'mid-roles', before), { source: 'user', now: LATER });
  assert.deepEqual((await queueTeamChanges(keyA, ['mid-roles'], { flush: false })).queued, ['mid-roles'], 'the snapshot still holds the marker');
  const r = await flushTeamMemory(keyA, noSleep);
  assert.deepEqual([r.ok, r.pushed], [true, 0], 'nothing pushed');
  const onB = showOnBranch('mid-roles');
  assert.match(onB, /A newer body from a teammate\./, 'the teammate\'s version is never reverted');
  assert.doesNotMatch(onB, /^roles:/m);
  const after = await localA('mid-roles');
  assert.match(after.body, /A newer body from a teammate\./, 'followed right after the push');
  assert.equal(after.meta.extra.roles, 'planner', 'my roles stay');
  assert.ok(!(await _testing.queuedNames(keyA)).has('mid-roles'), 'no claim left');
  assert.equal((await rowA('mid-roles')).state, 'shared');
});

test('a branch that refuses every push, with a roles-only share the teammate moved past in the batch: no other note is pinned as refused by the remote (bisect needs a half that pushed)', { skip }, async () => {
  await writeA('b1-leg', `---\nname: b1-leg\ndescription: Read before planning\nroles: planner\n---\nOld body.\n`);
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  const tmp = mkdtempSync(join(root, 'old-'));
  git(tmp, 'clone', '-q', '-b', TEAM_MEMORY_BRANCH, bare, 'w');
  const w = join(tmp, 'w');
  const pushLegacy = (body, who) => {   // what an older Worca pushes: no roles, no format key
    writeFileSync(join(w, TEAM_NOTES_REL, 'b1-leg.md'), `---\nname: b1-leg\ndescription: Read before planning\nupdated: ${NOW}\nauthor: ${who}\n---\n${body}\n`);
    git(w, '-c', `user.name=${who}`, '-c', `user.email=${who}@t`, 'commit', '-qam', 'memory: update b1-leg');
    git(w, 'push', '-q', 'origin', `HEAD:refs/heads/${TEAM_MEMORY_BRANCH}`);
  };
  pushLegacy('Old body.', 'old');
  const f = await localA('b1-leg');
  const legacy = _testing.legacyContentHash({ ...f.meta, name: 'b1-leg' }, f.body);
  await setMemoryExtra(memoryRoot(), projectScope(keyA), 'b1-leg', TEAM_MARKER_KEY, legacy);
  _testing.markShared(keyA, 'b1-leg', legacy);
  rmSync(_testing.paths(keyA).legacyIds, { force: true });   // a store an older Worca left
  await refreshTeamLayer(keyA, { maxAgeMs: 0 });                // the upgrade lists b1-leg as legacy-synced
  const before = (await localA('b1-leg')).text;
  await writeMemory(memoryRoot(), projectScope(keyA), 'b1-leg', await teamClientText(projectScope(keyA), 'b1-leg', before), { source: 'user', now: LATER });
  assert.deepEqual((await queueTeamChanges(keyA, ['b1-leg'], { flush: false })).queued, ['b1-leg'], 'queued with `base`');
  pushLegacy('A newer body from a teammate.', 'mate');          // the branch moves past it: its share is skipped
  await writeA('b1-other', note('Read first', 'An innocent note.'));
  rejectAllPushes(bare);                                         // branch protection: every push refused
  try {
    const r = await flushTeamMemory(keyA, noSleep);
    assert.equal(r.code, 'PUSH_REJECTED', JSON.stringify(r));
    const row = await rowA('b1-other');
    assert.notEqual(row.state, 'blocked', 'never pinned as refused by the remote: no half was accepted');
    assert.ok((await _testing.queuedNames(keyA)).has('b1-other'), 'it waits for the next flush');
    const leg = await localA('b1-leg');
    assert.match(leg.body, /A newer body from a teammate\./, 'the skipped share is done: its claim went before its half was finished, so the follow brought the teammate\'s version');
    assert.equal(leg.meta.extra.roles, 'planner', 'with my roles');
  } finally { unlinkSync(join(bare, 'hooks', 'pre-receive')); }
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  assert.match(showOnBranch('b1-other'), /An innocent note\./, 'it lands once the branch takes pushes again');
  assert.match(showOnBranch('b1-leg'), /A newer body from a teammate\./, 'the teammate\'s version is never reverted');
});

test('roles ADDED (no queue call) while an edit is pushed: the roles stay local, never forced to the team (D15, finishFlush undo check gated)', { skip }, async () => {
  const scope = projectScope(keyA);
  await writeA('b2-roles', note('Read first', 'Version one.'));
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  const v1 = await localA('b2-roles');
  const v2 = v1.text.replace('Version one.', 'Version two.');
  await writeMemory(memoryRoot(), scope, 'b2-roles', v2, { source: 'user', now: NOW });
  await queueTeamChanges(keyA, ['b2-roles'], { flush: false });
  const r = await flushTeamMemory(keyA, { ...noSleep, hooks: { beforePush: async ({ attempt }) => {
    if (attempt !== 1) return;
    // A write that queues nothing (a defragment run's sync-back, a lost notification) adds roles while Two is pushed.
    await writeMemory(memoryRoot(), scope, 'b2-roles', v2.replace('description: Read first\n', 'description: Read first\nroles: planner\n'), { source: 'user', now: LATER });
  } } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(!(await _testing.queuedNames(keyA)).has('b2-roles'), 'nothing forced into the queue');
  assert.equal((await flushTeamMemory(keyA, noSleep)).ok, true);
  const onB = showOnBranch('b2-roles');
  assert.match(onB, /Version two\./);
  assert.doesNotMatch(onB, /^roles:/m, 'the roles stay local until a save shares them');
  assert.equal((await localA('b2-roles')).meta.extra.roles, 'planner');
});
