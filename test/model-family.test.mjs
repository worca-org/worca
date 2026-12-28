import { test } from 'node:test';
import assert from 'node:assert/strict';

import { familyKey, splitModels } from '../ui/public/models/model-family.mjs';
import { splitForPicker } from '../ui/public/models/model-picker.mjs';
import { splitModels as pillSplit } from '../ui/public/design/model-pills.mjs';

const ids = (list) => list.map((m) => m.id);
const both = ({ primary, rest }) => [ids(primary), ids(rest)];

test('familyKey: one key per family, and one shared key for the rest', () => {
  const rows = [
    [{ id: 'claude-opus-5-5' }, 'claude:opus'],
    [{ id: 'claude-fable-5-1' }, 'claude:fable'],
    [{ id: 'claude-mythos-5-2', engine: 'claude' }, 'claude:mythos'],
    [{ id: 'claude-sonnet-4-6' }, 'claude:sonnet'],
    [{ id: 'claude-haiku-5-5' }, 'claude:haiku'],
    [{ id: 'gpt-6.1-sol', engine: 'codex' }, 'codex:sol'],
    [{ id: 'gpt-5.3-codex-spark', engine: 'codex' }, 'codex:codex-spark'],
    [{ id: 'gpt-6.1', engine: 'codex' }, 'other'],
    [{ id: 'gpt-6.1-sol' }, 'other'],
    [{ id: 'copilot/claude-opus-5.5', engine: 'copilot' }, 'copilot:claude-opus'],
    [{ id: 'copilot/gpt-6.1', engine: 'copilot' }, 'copilot:gpt'],
    [{ id: 'copilot/9', engine: 'copilot' }, 'copilot:other'],
    [{ id: 'copilot/gpt-6.1' }, 'other'],
    [{ id: 'acme-large', custom: 'plugin', plugin: 'acme' }, 'plugin:acme'],
    [{ id: 'acme-large', custom: 'plugin' }, 'other'],
    [{ id: 'my-opus-gateway' }, 'other'],
  ];
  for (const [row, key] of rows) assert.equal(familyKey(row), key, JSON.stringify(row));
});

const CAT = [
  { id: 'claude-opus-5-5' },
  { id: 'claude-opus-5' },
  { id: 'claude-mythos-5-2' },
  { id: 'claude-mythos-5-1' },
  { id: 'claude-sonnet-4-6', hidden: true },
  { id: 'claude-sonnet-4-5' },
  { id: 'mine', custom: 'global' },
  { id: 'mine-2', custom: 'global' },
  { id: 'locked', needsSignIn: true, signInReason: 'no_key' },
  { id: 'odd-one' },
  { id: 'odd-two' },
  { id: 'gpt-6.1-sol', engine: 'codex' },
];

test("splitModels, blocked 'drop': the first of each family up front, hidden and signed-out rows gone, your own never demoted", () => {
  assert.deepEqual(both(splitModels(CAT)), [
    ['claude-opus-5-5', 'claude-mythos-5-2', 'claude-sonnet-4-5', 'mine', 'mine-2', 'odd-one', 'gpt-6.1-sol'],
    ['claude-opus-5', 'claude-mythos-5-1', 'odd-two'],
  ], 'Mythos has a slot of its own, so one other model moves to the main list');
  assert.equal(splitModels(CAT).primary[0], CAT[0], 'the rows themselves, no copies');
  assert.deepEqual(splitModels(null), { primary: [], rest: [] });
  assert.deepEqual(both(splitModels([null, {}, { id: 'claude-opus-5' }])), [['claude-opus-5'], []]);
});

test("splitModels, blocked 'drop': the current pick is up front in its place, whatever it is", () => {
  const primary = (current) => ids(splitModels(CAT, { current }).primary);
  assert.deepEqual(primary('claude-opus-5').slice(0, 3), ['claude-opus-5-5', 'claude-opus-5', 'claude-mythos-5-2']);
  assert.ok(primary('claude-sonnet-4-6').includes('claude-sonnet-4-6'), 'a hidden one');
  assert.ok(!primary('claude-sonnet-4-6').includes('claude-sonnet-4-5'), 'and it takes its family slot');
  assert.ok(primary('locked').includes('locked'), 'a signed-out one');
  assert.deepEqual(both(splitModels([{ id: 'claude-opus-9', custom: 'global' }, { id: 'claude-opus-5' }], { current: 'claude-opus-9' })),
    [['claude-opus-9', 'claude-opus-5'], []], 'your own model takes no family slot');
});

test("splitModels, blocked 'row': signed-out rows stay with a reason, and the pick takes its family's slot", () => {
  const s = splitModels(CAT, { engine: 'claude', blocked: 'row' });
  assert.deepEqual(both(s), [
    ['claude-opus-5-5', 'claude-mythos-5-2', 'claude-sonnet-4-5', 'mine', 'mine-2', 'odd-one'],
    ['claude-opus-5', 'claude-mythos-5-1', 'locked', 'odd-two'],
  ], "another harness's rows are left out");
  assert.deepEqual(s.rest[2], { id: 'locked', needsSignIn: true, signInReason: 'no_key', blocked: true, hint: 'Needs key' });
  assert.equal(CAT.find((m) => m.id === 'locked').blocked, undefined, 'the catalogue row is never marked');
  assert.notEqual(s.primary[0], CAT[0], 'copies');
  const other = splitModels([{ id: 'x', needsSignIn: true, signInReason: 'signed_out' }], { engine: 'claude', blocked: 'row' });
  assert.equal(other.rest[0].hint, 'Needs sign-in');
  const picked = splitModels(CAT, { current: 'locked', engine: 'claude', blocked: 'row' });
  assert.equal(picked.primary.find((m) => m.id === 'locked').blocked, undefined, 'the pick itself is never blocked');
  assert.ok(ids(splitModels(CAT, { current: 'gpt-6.1-sol', engine: 'claude', blocked: 'row' }).primary).includes('gpt-6.1-sol'),
    "a stored pick of another harness shows in its picker");
  assert.deepEqual(both(splitModels([{ id: 'claude-opus-9', custom: 'global' }, { id: 'claude-opus-5' }], { current: 'claude-opus-9', engine: 'claude', blocked: 'row' })),
    [['claude-opus-9'], ['claude-opus-5']]);
});

test('each picker keeps its own rule over the one split', () => {
  assert.deepEqual(both(splitForPicker(CAT, 'claude')), both(splitModels(CAT, { engine: 'claude', blocked: 'row' })));
  assert.deepEqual(both(splitForPicker(CAT, '')), both(splitForPicker(CAT, 'claude')), 'no harness reads as Claude Code');
  assert.deepEqual(splitForPicker('nothing', 'claude'), { primary: [], rest: [] });
  assert.deepEqual(both(pillSplit(CAT, 'claude-opus-5')), both(splitModels(CAT, { current: 'claude-opus-5' })));
  assert.deepEqual(pillSplit(undefined, null), { primary: [], rest: [] });
});
