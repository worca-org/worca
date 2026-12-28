import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { writeProjectSettings } from '../src/core/settings-cascade.mjs';
import { memoryRoot, projectScope, writeMemory, readMemory, setMemoryExtra, canonicalRoles } from '../src/core/memory-store.mjs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { contentHash, contentIds, teamNoteText, noteFindings, queueTeamChanges, teamMemoryStatus, TEAM_MARKER_KEY, _testing } from '../src/core/memory-team.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const symlinks = process.platform === 'win32' ? 'symlinks need privileges on win32' : false;
useTempHome(after);
const tmp = tmpDir('worca-team-unit-');
after(() => rmSync(tmp, { recursive: true, force: true }));
const NOW = '2026-10-16T10:00:00.000Z';

test('noteFindings: the gate covers every field the branch file carries — `updated` too (a hand-edited store file)', () => {
  const meta = { name: 'trap', description: 'd', paths: ['a/**'], updated: NOW };
  assert.deepEqual(noteFindings(meta, 'Body.\n'), []);
  assert.deepEqual(noteFindings({ ...meta, updated: `ghp_${'a1'.repeat(18)}` }, 'Body.\n').map((f) => [f.field, f.rule]), [['updated', 'api-token']]);
  const hidden = { ...meta, description: 'DB_PASSWORD\x01=Xk9pLmQ2wErT77' };
  assert.match(teamNoteText(hidden, 'Body.\n'), /DB_PASSWORD =Xk9/);
  assert.deepEqual(noteFindings(hidden, 'Body.\n').map((f) => [f.field, f.rule, f.line]), [['description', 'env-credential', null]]);
  assert.deepEqual(noteFindings({ ...meta, description: 'DB_PASSWORD=Xk9pLmQ2wErT77' }, 'Body.\n').map((f) => f.field), ['description']);
  assert.deepEqual(noteFindings(meta, 'word '.repeat(210_000)).map((f) => [f.field, f.rule]), [['body', 'too-large']], 'a note too long to check is not shared unchecked');
});

test('the branch reader never follows a committed symlink, a junk name or a giant file', { skip: symlinks }, async () => {
  const wt = join(tmp, 'wt');
  const notes = join(wt, '.worca-memory', 'notes');
  mkdirSync(notes, { recursive: true });
  writeFileSync(join(notes, 'ok.md'), teamNoteText({ name: 'ok', description: 'fine', paths: [], updated: NOW }, 'Fine.'));
  writeFileSync(join(tmp, 'secret.txt'), 'key material');
  symlinkSync(join(tmp, 'secret.txt'), join(notes, 'link.md'));
  writeFileSync(join(notes, 'my notes.md'), 'junk name');
  writeFileSync(join(notes, 'huge.md'), 'x'.repeat(300 * 1024));
  assert.deepEqual(Object.keys(await _testing.readTeamNotes(wt)), ['ok']);
  const evil = join(tmp, 'wt2');
  mkdirSync(join(evil, '.worca-memory'), { recursive: true });
  symlinkSync(notes, join(evil, '.worca-memory', 'notes'));
  assert.deepEqual(Object.keys(await _testing.readTeamNotes(evil)), [], 'a symlinked notes dir is never walked');
});

const on = (projectKey) => writeProjectSettings({ projectKey }, { 'memory.team': true });
const put = (key, name, text) => writeMemory(memoryRoot(), projectScope(key), name, text, { source: 'user', now: NOW });
const roled = (description, body, roles) => `---\nname: x\ndescription: ${description}\nroles: ${roles}\n---\n${body}\n`;
const localIds = async (K, name) => { const f = await readMemory(memoryRoot(), projectScope(K), name); return contentIds({ ...f.meta, name }, f.body); };
const legacyTracked = async (K, name, text) => {
  await put(K, name, text);
  const { legacy } = await localIds(K, name);
  await setMemoryExtra(memoryRoot(), projectScope(K), name, TEAM_MARKER_KEY, legacy);
  _testing.markShared(K, name, legacy);
  return legacy;
};
const awareEntry = (name, desc, body, roles = '', paths = []) => _testing.noteEntry(name, teamNoteText({ name, description: desc, paths, updated: NOW, extra: { roles } }, body, { author: 'mate' }));
const teamSnap = (notes) => ({ schema: 1, branch: 'worca-memory', headSha: 'f'.repeat(40), fetchedAt: NOW, missing: false, deleted: [], notes });
const rowOf = async (K, name) => (await teamMemoryStatus(K)).notes.find((n) => n.name === name);
const textOf = async (K, name) => (await readMemory(memoryRoot(), projectScope(K), name))?.text ?? null;

test('roles count once canonical: order, case and duplicates do not change the hash; another set does', () => {
  const m = (roles) => ({ name: 'n', description: 'd', paths: [], extra: roles === null ? {} : { roles } });
  const h = contentHash(m('planner, reviewer'), 'B');
  for (const same of ['reviewer,planner', 'PLANNER, Reviewer, planner', ' reviewer ,, planner ']) assert.equal(contentHash(m(same), 'B'), h, same);
  for (const other of ['planner', 'planner, reviewer, ask', null]) assert.notEqual(contentHash(m(other), 'B'), h, String(other));
  assert.deepEqual(canonicalRoles(m('Reviewer, planner,reviewer')), ['planner', 'reviewer']);
  assert.deepEqual(canonicalRoles(m(null)), []);
  assert.deepEqual(canonicalRoles({}), []);
});

test('an older Worca\'s follow of a roles-aware copy, then a teammate\'s role-only change, then the upgrade: the follow takes the team\'s roles, never pushes the old ones back', async () => {
  const K = 'oldfollow-0000003e';
  on(K);
  await legacyTracked(K, 'n', `---\nname: n\ndescription: d\nroles: planner\nteamFormat: 2\nauthor: mate\n---\nBody.\n`);
  await legacyTracked(K, 'mine', roled('d', 'Body.', 'planner'));
  const snap = teamSnap({ n: awareEntry('n', 'd', 'Body.', 'reviewer'), mine: awareEntry('mine', 'd', 'Body.', 'reviewer') });
  _testing.writeSnapshot(K, snap);
  assert.deepEqual((await _testing.reconcileTracked(K, snap, { at: NOW })).followed, ['mine', 'n']);
  const f = await readMemory(memoryRoot(), projectScope(K), 'n');
  assert.equal(f.meta.extra.roles, 'reviewer', 'the team\'s roles');
  assert.equal(f.meta.extra.teamFormat, undefined, 'the transport key goes');
  assert.equal(f.meta.extra[TEAM_MARKER_KEY], snap.notes.n.hash, 'an exact follow');
  assert.deepEqual([(await rowOf(K, 'n')).state, (await rowOf(K, 'n')).behind], ['shared', false]);
  await put(K, 'n', (await textOf(K, 'n')).replace(/^source: .*\n/m, ''));
  assert.deepEqual(await queueTeamChanges(K, ['n'], { flush: false }), { queued: [], blocked: [] }, 'nothing to push back over the team');
  assert.equal((await readMemory(memoryRoot(), projectScope(K), 'mine')).meta.extra.roles, 'planner');
});
