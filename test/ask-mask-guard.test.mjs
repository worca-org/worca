import test from 'node:test';
import assert from 'node:assert/strict';
import { restoreMarks } from '../src/core/ask/mask-guard.mjs';
import { maskTagged, redactAskText } from '../src/core/ask/redact.mjs';
import { redactTagged } from '../src/core/ask/mark-tags.mjs';

const url = (pw) => `  postgres://app:${pw}@db/app`;
const refused = (r, why, what) => assert.deepEqual([what, r.ok, r.why], [what, false, why]);
const kept = (r, value, what) => assert.deepEqual(r, { ok: true, value }, what);
const GHP = `ghp_${'A1b2C3d4E5'.repeat(4)}`;

test('a mark that cannot be filled in is refused with the reason, never stored over a credential', () => {
  const db = `Login\n${url('n3w')}\ntoken ${GHP}\n`;
  const old = `Login\n${url('0ld')}\n`;
  refused(restoreMarks(redactAskText(db), db), 'untagged', 'a mark without its tag');
  refused(restoreMarks(redactAskText(db), null, { known: [db], all: [db] }), 'untagged', 'of another note, saved under a new name');
  refused(restoreMarks(redactTagged(old), db), 'unknown', 'a text read before the login changed');
  kept(restoreMarks(redactTagged(old), db, { known: [db, old] }), old, 'an older text of this chat gets its own login, never the new one');
  refused(restoreMarks(redactTagged(old), db, { all: [db, old] }), 'elsewhere', 'a value this write may not take');
  refused(restoreMarks(redactTagged(GHP).replace('ghp_', 'gho_'), db), 'broken', 'another prefix');
  refused(restoreMarks(redactTagged(GHP).replace('ghp_', ''), db), 'broken', 'no prefix');
  refused(restoreMarks(`${redactTagged(db)}${redactAskText(url('n3w'))}`, db), 'untagged', 'one of two without its tag');
  const oneTag = () => '00000000';
  refused(restoreMarks(maskTagged(db, oneTag).text, db, { tagOf: oneTag }), 'unknown', 'two values with one tag');
});

