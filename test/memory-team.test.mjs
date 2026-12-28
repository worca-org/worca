import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { teamNoteText, noteFindings, _testing } from '../src/core/memory-team.mjs';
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

