import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, rename, rm, readFile, writeFile, mkdir, symlink, unlink, readdir } from 'node:fs/promises';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { existsSync, realpathSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createHash } from 'node:crypto';
import { useTempHome } from './helpers/temp-home.mjs';
import { mountMemory, readFrozenSet, frozenManifest, writeFrozenCopies, renderRoleNotes, syncHash } from '../src/core/memory-sync.mjs';
import { captureProposals, listProposals, approveProposal, rejectProposal, proposalsDir } from '../src/core/memory-proposals.mjs';
import { writeMemory, readMemory, listMemory, GLOBAL_SCOPE, projectScope } from '../src/core/memory-store.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { patchFs, withUnopenable } from './helpers/fs-gate.mjs';

useTempHome(after);
const cleanup = [];
after(async () => { for (const d of cleanup) await rm(d, { recursive: true, force: true }); });

const NOW = '2026-10-31T10:00:00.000Z';
const RUN = 'run-0001';
const PK = 'shop-0000abcd';
const DIRS = [
  { scope: GLOBAL_SCOPE, rel: 'global', label: 'Global' },
  { scope: projectScope(PK), rel: 'project', label: 'Project shop' },
];
const sha256 = (t) => createHash('sha256').update(t, 'utf8').digest('hex');
const refs = (list) => list.map((r) => `${r.scope}/${r.name}:${r.kind}`).sort();

async function tmp(prefix) {
  const d = tmpDir(prefix);
  cleanup.push(d);
  return d;
}

async function fixture() {
  const base = await tmp('worca-prop-');
  const root = join(base, 'store');
  const loaded = join(base, 'run', 'memory-loaded');
  const mount = join(base, 'run', 'memory');
  const rules = join(base, 'cwd', '.claude', 'rules', 'worca');
  await writeMemory(root, GLOBAL_SCOPE, 'testing', 'How the suite runs.\n', { source: 'user', now: NOW });
  await writeMemory(root, projectScope(PK), 'lesson', 'Run npm ci first.\n', { source: 'user', now: NOW });
  await mountMemory({ root, mount: loaded, dirs: DIRS });
  const entries = await readFrozenSet(loaded);
  const baseline = await writeFrozenCopies({ entries, mount, rules, dirs: DIRS });
  const frozenText = (path) => entries.find((e) => e.path === path).text;
  const capture = (o = {}) => captureProposals({ root, runId: RUN, mount, dirs: DIRS, baseline, entries, executionId: 'x:implementer:1', agentKey: 'implementer', now: NOW, ...o });
  return { root, loaded, mount, rules, entries, baseline, frozenText, capture };
}

test('captureProposals: a new note and an edit become write proposals; the store is untouched; the writable copy goes back to the frozen set', async () => {
  const { root, mount, frozenText, capture } = await fixture();
  await writeFile(join(mount, 'project', 'ci-trap.md'), 'Pin TZ=UTC in CI.\n');
  await writeFile(join(mount, 'global', 'testing.md'), 'How the suite runs — with npm ci.\n');
  const r = await capture();
  assert.deepEqual(refs(r.proposed), ['global/testing:write', 'project/ci-trap:write']);
  assert.deepEqual(r.rejected, []);
  assert.equal(await readMemory(root, projectScope(PK), 'ci-trap'), null);
  assert.equal((await readMemory(root, GLOBAL_SCOPE, 'testing')).text, frozenText('global/testing.md'));
  assert.equal(existsSync(join(mount, 'project', 'ci-trap.md')), false, 'a new file goes');
  assert.equal(await readFile(join(mount, 'global', 'testing.md'), 'utf8'), frozenText('global/testing.md'), 'an edit gets its frozen text back');
  assert.ok(existsSync(join(proposalsDir(root), `${RUN}.json`)));
  const items = await listProposals(root, { runId: RUN });
  assert.equal(items.length, 2);
  const ci = items.find((i) => i.name === 'ci-trap');
  assert.equal(ci.scope, `projects/${PK}`); assert.equal(ci.rel, 'project'); assert.equal(ci.kind, 'write');
  assert.equal(ci.text, 'Pin TZ=UTC in CI.\n'); assert.equal(ci.baseHash, null); assert.equal(ci.current, null);
  assert.equal(ci.runId, RUN); assert.equal(ci.executionId, 'x:implementer:1'); assert.equal(ci.agentKey, 'implementer'); assert.equal(ci.at, NOW);
  assert.equal(ci.stale, false, 'a new note whose name the store still does not hold is not stale');
  assert.match(ci.id, /^[0-9a-f]{16}$/);
  const t = items.find((i) => i.name === 'testing');
  assert.equal(t.scope, 'global');
  assert.equal(t.baseHash, syncHash(frozenText('global/testing.md')));
  assert.equal(t.stale, false);
  assert.equal(t.current, frozenText('global/testing.md'));
});

test('captureProposals: an EMPTIED note and a DELETED file are delete proposals, and both come back in the writable copy', async () => {
  const { root, mount, frozenText, capture } = await fixture();
  await writeFile(join(mount, 'global', 'testing.md'), '  \n');
  await unlink(join(mount, 'project', 'lesson.md'));
  const r = await capture();
  assert.deepEqual(refs(r.proposed), ['global/testing:delete', 'project/lesson:delete']);
  assert.equal(await readFile(join(mount, 'global', 'testing.md'), 'utf8'), frozenText('global/testing.md'));
  assert.equal(await readFile(join(mount, 'project', 'lesson.md'), 'utf8'), frozenText('project/lesson.md'));
  const items = await listProposals(root, { runId: RUN });
  assert.ok(items.every((i) => i.kind === 'delete' && i.text === null), JSON.stringify(items));
});

test('captureProposals: a note that is there but cannot be read is no deletion proposal and stays as the agent left it; the other notes are proposed', async () => {
  const noModes = process.platform === 'win32' || process.getuid?.() === 0;
  await checkRows([
    { name: 'no read permission', skip: noModes, hide: (note) => chmod(note, 0o000), back: (note) => chmod(note, 0o644) },
    { name: 'a folder at its name', hide: async (note, aside) => { await rename(note, aside); await mkdir(note); },
      back: async (note, aside) => { await rm(note, { recursive: true }); await rename(aside, note); } },
  ].filter((r) => !r.skip).map(({ name, hide, back }) => ({ name, run: async () => {
    const { mount, capture } = await fixture();
    const note = join(mount, 'global', 'testing.md'), aside = join(mount, '..', 'aside.md');
    await writeFile(note, 'How the suite runs, with npm ci.\n');
    await writeFile(join(mount, 'project', 'fresh.md'), 'New.\n');
    await hide(note, aside);
    const warned = [];
    let r;
    try { r = await capture({ onWarn: (w) => warned.push(w) }); } finally { await back(note, aside); }
    assert.deepEqual(refs(r.proposed), ['project/fresh:write']);
    assert.match(warned.join('\n'), /global\/testing\.md is there but could not be read/);
    assert.deepEqual(refs((await capture()).proposed), ['global/testing:write'], 'the next step proposes the edit');
  } })));
});

test('captureProposals: a new EMPTY file is ignored and removed; an unchanged copy proposes nothing and writes no file', async () => {
  const { root, mount, capture } = await fixture();
  await writeFile(join(mount, 'project', 'blank.md'), '\n   \n');
  const r = await capture();
  assert.deepEqual(r.proposed, []);
  assert.deepEqual(r.rejected, []);
  assert.equal(existsSync(join(mount, 'project', 'blank.md')), false);
  assert.equal(existsSync(join(proposalsDir(root), `${RUN}.json`)), false, 'nothing proposed, no proposals file');
  assert.deepEqual(await listProposals(root), []);
});

test('captureProposals: over a proposal file that cannot be read it stops before the copy is touched; corrected, both are there', async () => {
  const { root, mount, capture } = await fixture();
  await writeFile(join(mount, 'global', 'testing.md'), 'First change.\n');
  await capture();
  const file = join(proposalsDir(root), `${RUN}.json`);
  const good = await readFile(file, 'utf8');
  await writeFile(file, good.slice(0, -4));
  await writeFile(join(mount, 'project', 'lesson.md'), 'Second change.\n');
  await assert.rejects(capture(), { code: 'JSON_UNREADABLE' });
  assert.equal(await readFile(file, 'utf8'), good.slice(0, -4));
  assert.equal(await readFile(join(mount, 'project', 'lesson.md'), 'utf8'), 'Second change.\n', 'the next sync finds it');
  assert.deepEqual(await listProposals(root), [], 'the list reads on');
  await writeFile(file, good);
  await capture();
  assert.deepEqual((await listProposals(root)).map((i) => i.name).sort(), ['lesson', 'testing']);
});

test('captureProposals: a scope folder or a note swapped for a link is neither read nor written through, and nothing in it counts as deleted', { skip: process.platform === 'win32' }, async () => {
  for (const [what, swap] of [
    ['the scope folder', async (mount, away) => { await rm(join(mount, 'global'), { recursive: true }); await symlink(away, join(mount, 'global')); }],
    ['the writable copy', async (mount, away) => { await rm(mount, { recursive: true }); await mkdir(join(away, 'global')); await symlink(away, mount); }],
    ['the note', async (mount, away) => { await unlink(join(mount, 'global', 'testing.md')); await symlink(join(away, 'testing.md'), join(mount, 'global', 'testing.md')); }],
  ]) {
    const { mount, capture, frozenText } = await fixture();
    const away = await tmp('worca-prop-away-');
    await writeFile(join(away, 'testing.md'), 'theirs');
    await swap(mount, away);
    const warned = [];
    const res = await capture({ onWarn: (w) => warned.push(w) });
    assert.equal(await readFile(join(away, 'testing.md'), 'utf8'), 'theirs', what);
    assert.equal(existsSync(join(away, 'global', 'testing.md')), false, `${what}: nothing made behind it`);
    if (what === 'the note') {
      assert.deepEqual(refs(res.proposed), ['global/testing:delete']);
      assert.equal(await readFile(join(mount, 'global', 'testing.md'), 'utf8'), frozenText('global/testing.md'));
    } else {
      assert.deepEqual(res.proposed, [], what);
      assert.match(warned.join('\n'), /mount dir global is missing/, what);
    }
  }
});

test('captureProposals: a scope folder swapped for a link while it is listed: no note behind the link is proposed or deleted', { skip: process.platform === 'win32' }, async () => {
  const { mount, capture } = await fixture();
  const away = await tmp('worca-prop-away-');
  await writeFile(join(away, 'theirs.md'), 'Not of this run.\n');
  const folder = join(mount, 'global');
  const real = realpathSync(folder);
  let swapped = false;
  const restore = patchFs('readdir', (orig) => async (p, ...a) => {
    if (!swapped && realpathSync(String(p)) === real) { swapped = true; await rename(folder, join(mount, '..', 'moved')); await symlink(away, folder); }
    return orig(p, ...a);
  });
  const warned = [];
  let res;
  try { res = await capture({ onWarn: (w) => warned.push(w) }); } finally { restore(); }
  assert.deepEqual(res.proposed, []);
  assert.deepEqual(await readdir(away), ['theirs.md']);
  assert.match(warned.join('\n'), /mount dir global changed while it was read/);
});

test('captureProposals: a folder that cannot be opened becomes no deletion, and the warning does not call it missing', async () => {
  const { capture } = await fixture();
  const warned = [];
  const res = await withUnopenable((n) => n === 'global', () => capture({ onWarn: (w) => warned.push(w) }));
  assert.deepEqual(res.proposed, []);
  assert.deepEqual(warned, ['memory: mount dir global could not be read (EMFILE); nothing in it became a proposal']);
});

test('captureProposals: a file whose name is not a memory name is rejected, removed and never proposed', async () => {
  const { root, mount, capture } = await fixture();
  await writeFile(join(mount, 'global', 'my notes.md'), 'Spaces are not allowed.\n');
  const r = await capture();
  assert.deepEqual(r.proposed, []);
  assert.equal(r.rejected.length, 1);
  assert.equal(r.rejected[0].scope, 'global');
  assert.equal(r.rejected[0].name, 'my notes');
  assert.match(r.rejected[0].reason, /invalid name/);
  assert.equal(existsSync(join(mount, 'global', 'my notes.md')), false);
  assert.deepEqual(await listProposals(root, { runId: RUN }), []);
});

test('captureProposals: a later step\'s change to the same note REPLACES the earlier proposal (one item per note per run)', async () => {
  const { root, mount, capture } = await fixture();
  await writeFile(join(mount, 'project', 'ci-trap.md'), 'v1\n');
  await capture({ executionId: 'x:implementer:1' });
  const [first] = await listProposals(root, { runId: RUN });
  await writeFile(join(mount, 'project', 'ci-trap.md'), 'v2\n');
  await capture({ executionId: 'x:implementer:2', now: '2026-10-31T11:00:00.000Z' });
  const items = await listProposals(root, { runId: RUN });
  assert.equal(items.length, 1);
  assert.equal(items[0].id, first.id, 'the same id: run + scope + name');
  assert.equal(items[0].text, 'v2\n');
  assert.equal(items[0].executionId, 'x:implementer:2');
  await writeFile(join(mount, 'project', 'ci-trap.md'), '');
  const r = await capture({ executionId: 'x:implementer:3' });
  assert.deepEqual(r.proposed, [], 'a new note emptied again is a new empty file, not a deletion');
  assert.equal((await listProposals(root, { runId: RUN }))[0].text, 'v2\n', 'the earlier proposal stays');
});

test('listProposals: every run without runId, one run with it, oldest first', async () => {
  const { root, mount, capture } = await fixture();
  await writeFile(join(mount, 'project', 'a.md'), 'A.\n');
  await capture({ now: '2026-10-31T12:00:00.000Z' });
  await writeFile(join(mount, 'project', 'b.md'), 'B.\n');
  await capture({ runId: 'run-0002', now: '2026-10-31T09:00:00.000Z' });
  assert.deepEqual((await listProposals(root)).map((i) => `${i.runId}:${i.name}`), ['run-0002:b', `${RUN}:a`]);
  assert.deepEqual((await listProposals(root, { runId: 'run-0002' })).map((i) => i.name), ['b']);
  assert.deepEqual(await listProposals(root, { runId: 'run-none' }), []);
});

test('approveProposal: writes the store with source run:<runId>, drops the proposal (the file goes with the last one)', async () => {
  const { root, mount, capture } = await fixture();
  await writeFile(join(mount, 'project', 'ci-trap.md'), 'Pin TZ=UTC in CI.\n');
  await writeFile(join(mount, 'global', 'style.md'), 'Terse commit subjects.\n');
  await capture();
  const items = await listProposals(root, { runId: RUN });
  const ci = items.find((i) => i.name === 'ci-trap');
  const res = await approveProposal(root, ci.id, { now: NOW });
  assert.equal(res.applied, true);
  assert.equal(res.item.id, ci.id);
  assert.deepEqual(res.scope, projectScope(PK));
  const stored = await readMemory(root, projectScope(PK), 'ci-trap');
  assert.equal(stored.meta.source, `run:${RUN}`);
  assert.match(stored.body, /Pin TZ=UTC in CI\./);
  assert.deepEqual((await listProposals(root, { runId: RUN })).map((i) => i.name), ['style'], 'only the approved one is dropped');
  assert.equal(await approveProposal(root, ci.id), null, 'approving it twice finds nothing');
  const st = (await listProposals(root, { runId: RUN }))[0];
  await approveProposal(root, st.id, { now: NOW });
  assert.equal((await readMemory(root, GLOBAL_SCOPE, 'style')).meta.source, `run:${RUN}`);
  assert.equal(existsSync(join(proposalsDir(root), `${RUN}.json`)), false, 'the run\'s file is removed once empty');
  assert.equal(await approveProposal(root, 'not-an-id'), null);
  assert.equal(await approveProposal(root, '0123456789abcdef'), null);
});

test('approveProposal of a deletion removes the note from the store', async () => {
  const { root, mount, capture } = await fixture();
  await writeFile(join(mount, 'project', 'lesson.md'), '');
  await capture();
  const [p] = await listProposals(root, { runId: RUN });
  assert.equal(p.kind, 'delete');
  const res = await approveProposal(root, p.id, { now: NOW });
  assert.equal(res.applied, true);
  assert.equal(await readMemory(root, projectScope(PK), 'lesson'), null);
  assert.deepEqual((await listMemory(root, GLOBAL_SCOPE)).map((e) => e.name), ['testing'], 'the other scope is untouched');
});

test('rejectProposal drops the proposal and leaves the store as it was', async () => {
  const { root, mount, frozenText, capture } = await fixture();
  await writeFile(join(mount, 'global', 'testing.md'), 'Rewritten.\n');
  await capture();
  const [p] = await listProposals(root, { runId: RUN });
  const dropped = await rejectProposal(root, p.id);
  assert.equal(dropped.id, p.id);
  assert.deepEqual(await listProposals(root, { runId: RUN }), []);
  assert.equal(existsSync(join(proposalsDir(root), `${RUN}.json`)), false);
  assert.equal((await readMemory(root, GLOBAL_SCOPE, 'testing')).text, frozenText('global/testing.md'));
  assert.equal(await rejectProposal(root, p.id), null, 'gone');
});

test('stale: true once the store copy changed since the run started (an edit, a deletion, a new note of the same name)', async () => {
  const { root, mount, capture } = await fixture();
  await writeFile(join(mount, 'global', 'testing.md'), 'The run\'s version.\n');
  await writeFile(join(mount, 'project', 'lesson.md'), '');
  await writeFile(join(mount, 'project', 'ci-trap.md'), 'New.\n');
  await capture();
  assert.ok((await listProposals(root, { runId: RUN })).every((i) => i.stale === false));
  await writeMemory(root, GLOBAL_SCOPE, 'testing', 'Changed in Chat mid-run.\n', { source: 'ask', now: NOW });
  await writeMemory(root, projectScope(PK), 'ci-trap', 'Someone else wrote it first.\n', { source: 'user', now: NOW });
  await rm(join(root, 'projects', PK, 'lesson.md'));
  const by = Object.fromEntries((await listProposals(root, { runId: RUN })).map((i) => [i.name, i]));
  assert.equal(by.testing.stale, true); assert.match(by.testing.current, /Changed in Chat mid-run\./);
  assert.equal(by['ci-trap'].stale, true);
  assert.equal(by.lesson.stale, true); assert.equal(by.lesson.current, null);
  await approveProposal(root, by.testing.id, { now: NOW });
  assert.match((await readMemory(root, GLOBAL_SCOPE, 'testing')).body, /The run's version\./);
});

async function frozenDir() {
  const dir = join(await tmp('worca-frozen-'), 'memory-loaded');
  const put = async (rel, text) => { await mkdir(join(dir, ...rel.split('/').slice(0, -1)), { recursive: true }); await writeFile(join(dir, ...rel.split('/')), text); };
  await put('global/a.md', '---\nname: a\ndescription: Always on\n---\nRule A.\n');
  await put('global/r.md', '---\nname: r\ndescription: For reviewers\nroles: Reviewer, planner\n---\nCheck the migration order.\n');
  await put('project/p.md', '---\nname: p\ndescription: Scoped\npaths: src/**\n---\nRule P.\n');
  await put('team/t.md', '---\nname: t\ndescription: Team\n---\nTeam rule.\n');
  await put('global/notes.txt', 'not a note');
  await writeFile(join(dir, 'top.md'), 'a note outside every scope folder');
  return dir;
}

test('readFrozenSet: every note under a scope folder, sorted by path, with sha256, bytes, roles and alwaysOn; a missing set is []', async () => {
  const dir = await frozenDir();
  const set = await readFrozenSet(dir);
  assert.deepEqual(set.map((e) => e.path), ['global/a.md', 'global/r.md', 'project/p.md', 'team/t.md'], 'no .txt, no top-level file');
  const by = Object.fromEntries(set.map((e) => [e.name, e]));
  assert.equal(by.a.rel, 'global');
  assert.equal(by.a.sha256, sha256(by.a.text));
  assert.equal(by.a.bytes, Buffer.byteLength(by.a.text));
  assert.deepEqual(by.r.roles, ['reviewer', 'planner'], 'lower-cased');
  assert.deepEqual(by.a.roles, []);
  assert.equal(by.a.alwaysOn, true);
  assert.equal(by.r.alwaysOn, false, 'a role note is not always on');
  assert.equal(by.p.alwaysOn, false, 'a paths note is not always on');
  assert.equal(by.t.rel, 'team');
  assert.deepEqual(await readFrozenSet(join(dir, 'missing')), []);
});

test('readFrozenSet: a link an agent put in place of the set, or of a folder in it, brings no other note into the run', { skip: process.platform === 'win32' }, async () => {
  const theirs = await frozenDir();
  const run = tmpDir('worca-frozen-link-');
  const seen = [];
  const read = () => readFrozenSet(join(run, 'memory-loaded'), { onError: (p, err) => seen.push([p, err.code]) });
  await symlink(theirs, join(run, 'memory-loaded'));
  assert.deepEqual(await read(), []);
  assert.deepEqual(seen, [[join(run, 'memory-loaded'), 'ENOTDIR']], 'and the run says so');
  await unlink(join(run, 'memory-loaded'));
  await mkdir(join(run, 'memory-loaded'));
  await symlink(join(theirs, 'global'), join(run, 'memory-loaded', 'global'));
  assert.deepEqual(await read(), []);
});

test('readFrozenSet: a folder that cannot be opened is reported, and the rest of the set is read', async () => {
  const dir = await frozenDir();
  const seen = [];
  const read = (name) => withUnopenable((n) => n === name, () => readFrozenSet(dir, { onError: (p, err) => seen.push([p, err.code]) }));
  const all = (await readFrozenSet(dir)).map((e) => e.path);
  assert.deepEqual((await read('global')).map((e) => e.path), all.filter((p) => !p.startsWith('global/')));
  assert.deepEqual(await read(basename(dir)), []);
  assert.deepEqual(seen, [[join(dir, 'global'), 'EMFILE'], [dir, 'EMFILE']]);
});

test('readFrozenSet: a workspace run\'s notes, two folders down, are in the set; nothing deeper is', async () => {
  const dir = join(await tmp('worca-frozen-ws-'), 'memory-loaded');
  for (const rel of ['projects/shop-0000000a/p.md', 'team/shop-0000000a/t.md', 'team/shop-0000000a/deep/x.md', 'global/deep/er/x.md']) {
    await mkdir(join(dir, ...rel.split('/').slice(0, -1)), { recursive: true });
    await writeFile(join(dir, ...rel.split('/')), `Rule ${rel}.\n`);
  }
  const set = await readFrozenSet(dir);
  assert.deepEqual(set.map((e) => [e.path, e.rel]), [['projects/shop-0000000a/p.md', 'projects/shop-0000000a'], ['team/shop-0000000a/t.md', 'team/shop-0000000a']]);
});

test('readFrozenSet: a note swapped for a link after the folder was listed is not read', { skip: process.platform === 'win32' }, async () => {
  const dir = await frozenDir();
  const secret = join(await tmp('worca-frozen-secret-'), 'credentials.json');
  await writeFile(secret, 'canary');
  const note = join(dir, 'global', 'a.md');
  const fsp = createRequire(import.meta.url)('node:fs/promises');
  const real = fsp.readdir;
  fsp.readdir = async (...a) => {
    const out = await real(...a);
    if (out.some((e) => e.name === 'a.md')) { await unlink(note); await symlink(secret, note); }
    return out;
  };
  syncBuiltinESMExports();
  const seen = [];
  let set;
  try { set = await readFrozenSet(dir, { onError: (p) => seen.push(p) }); } finally { fsp.readdir = real; syncBuiltinESMExports(); }
  assert.deepEqual([set.map((e) => e.path), seen], [['global/r.md', 'project/p.md', 'team/t.md'], [note]]);
});

test('frozenManifest: the set hash is stable for identical input and changes with any file; roles ride only the role notes', async () => {
  const dir = await frozenDir();
  const m1 = frozenManifest(await readFrozenSet(dir));
  const m2 = frozenManifest(await readFrozenSet(dir));
  assert.match(m1.set, /^[0-9a-f]{64}$/);
  assert.equal(m1.set, m2.set);
  assert.deepEqual(m1, m2);
  assert.equal(m1.files.length, 4);
  assert.deepEqual(m1.files.find((f) => f.path === 'global/r.md').roles, ['reviewer', 'planner']);
  assert.equal('roles' in m1.files.find((f) => f.path === 'global/a.md'), false);
  assert.deepEqual(Object.keys(m1.files[0]).sort(), ['bytes', 'path', 'sha256']);
  await writeFile(join(dir, 'global', 'a.md'), '---\nname: a\n---\nRule A, changed.\n');
  assert.notEqual(frozenManifest(await readFrozenSet(dir)).set, m1.set);
  assert.equal(frozenManifest([]).set, sha256(''), 'an empty set has a hash too');
});

test('writeFrozenCopies: the writable copy holds the local notes (role notes included, no team); the rules copy every non-role note (team included) behind the sentinel', async () => {
  const dir = await frozenDir();
  const entries = await readFrozenSet(dir);
  const base = await tmp('worca-copies-');
  const mount = join(base, 'memory');
  const rules = join(base, 'cwd', '.claude', 'rules', 'worca');
  await mkdir(join(mount, 'global'), { recursive: true });
  await writeFile(join(mount, 'global', 'leftover.md'), 'from an earlier segment');
  const baseline = await writeFrozenCopies({ entries, mount, rules, dirs: DIRS });
  assert.deepEqual(Object.keys(baseline).sort(), ['global/a.md', 'global/r.md', 'project/p.md']);
  assert.equal(baseline['global/a.md'], syncHash(entries.find((e) => e.name === 'a').text));
  assert.deepEqual((await readdir(join(mount, 'global'))).sort(), ['a.md', 'r.md'], 'removed first: no leftover');
  assert.deepEqual(await readdir(join(mount, 'project')), ['p.md']);
  assert.equal(existsSync(join(mount, 'team')), false, 'team notes never enter the writable copy');
  assert.equal(existsSync(join(mount, '.gitignore')), false);
  assert.equal(await readFile(join(rules, '.gitignore'), 'utf8'), '*\n');
  assert.deepEqual(await readdir(join(rules, 'global')), ['a.md'], 'the role note stays out of the rules copy');
  assert.deepEqual(await readdir(join(rules, 'project')), ['p.md']);
  assert.deepEqual(await readdir(join(rules, 'team')), ['t.md']);
  const only = await writeFrozenCopies({ entries: entries.filter((e) => e.rel !== 'project'), mount, rules, dirs: DIRS });
  assert.deepEqual(await readdir(join(mount, 'project')), []);
  assert.deepEqual(await readdir(join(rules, 'project')), []);
  assert.equal(only['project/p.md'], undefined);
});

test('writeFrozenCopies with mount: null (a resume that keeps its writable copy) writes the rules copy only and returns {}', async () => {
  const dir = await frozenDir();
  const entries = await readFrozenSet(dir);
  const base = await tmp('worca-copies-');
  const mount = join(base, 'memory');
  const rules = join(base, 'cwd', '.claude', 'rules', 'worca');
  await mkdir(join(mount, 'global'), { recursive: true });
  await writeFile(join(mount, 'global', 'sentinel.md'), 'the run\'s own edit, kept across the resume');
  await mkdir(join(rules, 'global'), { recursive: true });
  await writeFile(join(rules, 'global', 'stale.md'), 'from an earlier segment');
  assert.deepEqual(await writeFrozenCopies({ entries, mount: null, rules, dirs: DIRS }), {});
  assert.deepEqual(await readdir(join(mount, 'global')), ['sentinel.md'], 'the writable copy is never touched');
  assert.equal(await readFile(join(mount, 'global', 'sentinel.md'), 'utf8'), 'the run\'s own edit, kept across the resume');
  assert.equal(existsSync(join(mount, 'project')), false);
  assert.equal(await readFile(join(rules, '.gitignore'), 'utf8'), '*\n');
  assert.deepEqual(await readdir(join(rules, 'global')), ['a.md'], 'removed first, the role note stays out');
  assert.deepEqual(await readdir(join(rules, 'project')), ['p.md']);
  assert.deepEqual(await readdir(join(rules, 'team')), ['t.md']);
  assert.equal(await readFile(join(rules, 'global', 'a.md'), 'utf8'), entries.find((e) => e.name === 'a').text);
  assert.deepEqual(await writeFrozenCopies({ entries: entries.filter((e) => e.rel !== 'project'), mount: null, rules, dirs: DIRS }), {});
  assert.deepEqual(await readdir(join(rules, 'project')), []);
});

test('renderRoleNotes: the bodies of the notes kept for one role, for that role only', async () => {
  const entries = await readFrozenSet(await frozenDir());
  const block = renderRoleNotes(entries, 'reviewer');
  assert.ok(block.startsWith('## Worca memory for the reviewer role\n'), block);
  assert.match(block, /### global\/r\.md\n\nCheck the migration order\./);
  assert.ok(!block.includes('roles:'), 'the body only, never the frontmatter');
  assert.ok(!block.includes('Rule A.'), 'an always-on note is not repeated');
  assert.equal(renderRoleNotes(entries, 'REVIEWER'), block, 'the role is case-insensitive');
  assert.match(renderRoleNotes(entries, 'planner'), /^## Worca memory for the planner role/);
  assert.equal(renderRoleNotes(entries, 'implementer'), '');
  assert.equal(renderRoleNotes(entries, null), '');
  assert.equal(renderRoleNotes([], 'reviewer'), '');
  // no team note among them: the wording before team notes could carry roles, byte for byte
  assert.ok(block.includes('\n\nNotes kept for this role only (they are in the writable copy too, to edit).\n\n'), block);
});

test('renderRoleNotes: a teammate\'s role note (team/) changes the intro — it is no note in the writable copy', () => {
  const entry = (path, roles, body) => ({ path, rel: path.split('/').slice(0, -1).join('/'), name: path.split('/').pop().slice(0, -3), text: `---\nname: n\nroles: ${roles}\n---\n${body}\n`, roles: roles.split(', ') });
  const block = renderRoleNotes([entry('project/mine.md', 'reviewer', 'Mine.'), entry('team/theirs.md', 'reviewer', 'Theirs.')], 'reviewer');
  assert.match(block, /^## Worca memory for the reviewer role\n\nNotes kept for this role only\. A project or global one is in the writable copy too, to edit; a `team\/` one is a teammate's: write a note of the same name into the project folder to change it\.\n\n### project\/mine\.md\n\nMine\.\n\n### team\/theirs\.md\n\nTheirs\.\n$/);
  assert.match(renderRoleNotes([entry('team/acme/theirs.md', 'reviewer', 'Theirs.')], 'reviewer'), /a `team\/` one is a teammate's/, 'a workspace member\'s team folder too');
  assert.doesNotMatch(renderRoleNotes([entry('project/mine.md', 'reviewer', 'Mine.'), entry('team/other.md', 'planner', 'Not mine.')], 'reviewer'), /teammate/, 'only a team note that is rendered counts');
});
