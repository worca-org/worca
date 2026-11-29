// test/shape-story-edit.test.mjs — the edits a person makes on a Story (src/shared/shape/story-edit.mjs): change a
// part, remove it, fill the open ones, and which ids are open. Pure rules over a normalized story: each applied edit
// bumps the revision by 1, each refusal answers a code and changes nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GUIDE_CHECK_LABELS } from '../src/shared/prompt-check/assessment.mjs';
import { storyHead } from '../src/shared/shape/story.mjs';

// Loaded per test, so each test reports the missing module itself.
const mod = () => import('../src/shared/shape/story-edit.mjs');

const L = GUIDE_CHECK_LABELS.plain;
const part = (id, text, by = 'refiner') => ({ id, label: L[id], text, by });
const gone = (id, by = 'refiner') => ({ id, label: L[id], by });
/** Three kept parts, nothing open. */
const STORY = (over = {}) => ({ revision: 1, size: 'large', register: 'plain',
  parts: [part('who', 'Team leads.'), part('trigger', 'Every Monday'), part('limits', 'Only their own runs')], removed: [], ...over });
/** One kept part, two open. */
const OPEN = (over = {}) => STORY({ parts: [part('who', 'Team leads.')], removed: [gone('limits', 'person'), gone('done')], ...over });
const HEAD = 'Story · Refiner filled in ';
const frozen = (story) => structuredClone(story);

test('R-qa-4: removing 1 of 3 parts leaves a head ending "· 1 open" at revision 2, the part open and its text gone', async () => {
  const { removeStoryPart } = await mod();
  const input = STORY({ intro: true });
  const was = frozen(input);
  const out = removeStoryPart(input, { id: 'trigger' });
  assert.equal(out.ok, true);
  assert.equal(storyHead(out.story), `${HEAD}2 parts your message left open · 1 open`);
  assert.equal(out.story.revision, 2);
  assert.deepEqual(out.story.parts.map((p) => p.id), ['who', 'limits']);
  assert.deepEqual(out.story.removed, [gone('trigger', 'person')], 'open, by the person, with no text');
  assert.deepEqual([out.story.size, out.story.intro, out.story.register], ['large', true, 'plain'], 'carried over');
  assert.deepEqual(input, was, 'the input story is not changed');
});

test('a removal is appended after the parts already open; removing the only part reads "no parts filled in · 1 open"', async () => {
  const { removeStoryPart } = await mod();
  assert.deepEqual(removeStoryPart(OPEN(), { id: 'who' }).story.removed.map((p) => p.id), ['limits', 'done', 'who']);
  const only = removeStoryPart(STORY({ parts: [part('who', 'Team leads.')] }), { id: 'who' });
  assert.equal(only.ok, true);
  assert.equal(storyHead(only.story), 'Story · no parts filled in · 1 open');
});

test('a change keeps the part\'s place, takes the cleaned text, is by the person and counts "· 1 changed by you"', async () => {
  const { changeStoryPart } = await mod();
  const input = STORY({ intro: true });
  const was = frozen(input);
  const out = changeStoryPart(input, { id: 'trigger', text: '  Each\n  Friday (suggested) ' });
  assert.equal(out.ok, true);
  assert.equal(out.story.revision, 2);
  assert.deepEqual(out.story.parts, [part('who', 'Team leads.'), part('trigger', 'Each Friday', 'person'), part('limits', 'Only their own runs')]);
  assert.equal(storyHead(out.story), `${HEAD}3 parts your message left open · 1 changed by you`);
  assert.deepEqual([out.story.size, out.story.intro], ['large', true]);
  assert.deepEqual(input, was, 'the input story is not changed');
});

test('a part changed and then removed counts only as open', async () => {
  const { changeStoryPart, removeStoryPart } = await mod();
  const changed = changeStoryPart(STORY(), { id: 'who', text: 'Only the finance lead' }).story;
  const out = removeStoryPart(changed, { id: 'who' });
  assert.equal(out.story.revision, 3);
  assert.equal(storyHead(out.story), `${HEAD}2 parts your message left open · 1 open`);
  assert.doesNotMatch(JSON.stringify(out.story), /finance/, 'the text the person wrote is dropped');
  assert.ok(storyHead(out.story).endsWith('· 1 open'), storyHead(out.story));
  assert.doesNotMatch(storyHead(out.story), /changed by you/, 'R-po-5: it counts only as open');
  assert.deepEqual(out.story.removed, [gone('who', 'person')]);
});

// ── a size for the story: Refiner sizes the feature again after an edit ───────────────────────────────────────────
test('setStorySize sets the size at the same revision and leaves its input as it was', async () => {
  const { setStorySize } = await mod();
  assert.equal(typeof setStorySize, 'function', 'story-edit.mjs exports setStorySize');
  const input = OPEN({ intro: true });
  const was = frozen(input);
  const out = setStorySize(input, 'medium');
  assert.equal(out.ok, true);
  assert.deepEqual(out.story, { ...was, size: 'medium' }, 'only the size differs');
  assert.equal(out.story.revision, 1, 'a size never bumps the revision');
  assert.deepEqual(input, was, 'the input story is not changed');
  for (const size of ['small', 'large']) assert.equal(setStorySize(input, size).story.size, size);
  const { size: _none, ...unsized } = OPEN();
  assert.equal(setStorySize(unsized, 'small').story.size, 'small', 'a story read with no size takes one');
});

test('setStorySize refuses a size that is none, or a record that is no story, with a code and no story', async () => {
  const { setStorySize } = await mod();
  assert.equal(typeof setStorySize, 'function', 'story-edit.mjs exports setStorySize');
  for (const size of ['huge', null, 3, undefined]) {
    assert.deepEqual(setStorySize(STORY(), size), { ok: false, code: 'bad-size' }, String(size));
  }
  for (const bad of [{}, null, undefined, 7]) {
    assert.deepEqual(setStorySize(bad, 'medium'), { ok: false, code: 'not-a-story' }, String(bad));
  }
});

test('storyOpenIds lists the open ids in stored order, none for a full story or a record that is no story', async () => {
  const { storyOpenIds } = await mod();
  assert.deepEqual(storyOpenIds(OPEN({ removed: [gone('done'), gone('limits', 'person')] })), ['done', 'limits']);
  assert.deepEqual(storyOpenIds(STORY()), []);
  for (const bad of [null, undefined, 7, {}, { revision: 0 }]) assert.deepEqual(storyOpenIds(bad), []);
});

test('R-qa-4: filling 1 of 2 open parts leaves "· 1 open"; the filled one is a part by Refiner, the other stays open', async () => {
  const { fillStoryParts } = await mod();
  const input = OPEN();
  const was = frozen(input);
  const out = fillStoryParts(input, { limits: '  Only runs\n the lead can see ' });
  assert.equal(out.ok, true);
  assert.equal(out.filled, 1);
  assert.equal(out.story.revision, 2);
  assert.deepEqual(out.story.parts, [part('who', 'Team leads.'), part('limits', 'Only runs the lead can see')]);
  assert.deepEqual(out.story.removed, [gone('done')]);
  assert.equal(storyHead(out.story), `${HEAD}2 parts your message left open · 1 open`);
  assert.equal(out.story.size, 'large');
  assert.deepEqual(input, was, 'the input story is not changed');
});

test('filling every open part leaves no "open" clause, the new parts after the kept ones in the five parts\' order', async () => {
  const { fillStoryParts } = await mod();
  const input = STORY({ parts: [part('trigger', 'Every Monday', 'person')], removed: [gone('done'), gone('who')] });
  const out = fillStoryParts(input, { done: 'One digest each', who: 'Team leads.' });
  assert.equal(out.filled, 2);
  assert.deepEqual(out.story.parts.map((p) => [p.id, p.by]), [['trigger', 'person'], ['who', 'refiner'], ['done', 'refiner']]);
  assert.deepEqual(out.story.removed, []);
  assert.doesNotMatch(storyHead(out.story), /· \d+ open/);
});

test('a fill with no usable proposal, or only proposals for ids that are not open, keeps the story and its revision', async () => {
  const { fillStoryParts } = await mod();
  const nothing = [{}, { limits: '   ', done: 7 }, { who: 'Everyone', trigger: 'Every day', nope: 'x' }, null];
  for (const proposals of nothing) {
    const out = fillStoryParts(OPEN(), proposals);
    assert.deepEqual([out.ok, out.filled], [true, 0], JSON.stringify(proposals));
    assert.deepEqual(out.story, OPEN(), JSON.stringify(proposals));
  }
});

test('a proposal for an id that is not open is ignored beside one that is', async () => {
  const { fillStoryParts } = await mod();
  const out = fillStoryParts(OPEN(), { who: 'OVERWRITE', done: 'It arrives' });
  assert.equal(out.filled, 1);
  assert.deepEqual(out.story.parts.map((p) => [p.id, p.text]), [['who', 'Team leads.'], ['done', 'It arrives']]);
});

test('each refusal answers its code and no story', async () => {
  const { changeStoryPart, removeStoryPart, fillStoryParts } = await mod();
  const refused = (out, code) => {
    assert.deepEqual([out.ok, out.code], [false, code]);
    assert.equal(out.story, undefined, `${code}: no story`);
  };
  for (const bad of [null, {}, { revision: 0, parts: [part('who', 'x')] }]) {
    refused(changeStoryPart(bad, { id: 'who', text: 'x' }), 'not-a-story');
    refused(removeStoryPart(bad, { id: 'who' }), 'not-a-story');
  }
  for (const id of ['done', 'nope', undefined]) {
    refused(changeStoryPart(STORY(), { id, text: 'x' }), 'unknown-part');
    refused(removeStoryPart(STORY(), { id }), 'unknown-part');
  }
  refused(changeStoryPart(OPEN(), { id: 'limits', text: 'x' }), 'unknown-part');   // open, so not a part
  for (const text of ['', '   \n ', '(suggested)', undefined, 7]) refused(changeStoryPart(STORY(), { id: 'who', text }), 'empty');
  refused(changeStoryPart(STORY(), { id: 'who', text: ' Team  leads. ' }), 'unchanged');
  refused(fillStoryParts(STORY(), { who: 'x' }), 'nothing-open');
});

test('a typed image tag is kept as text, and a long change is cut at 200 characters', async () => {
  const { changeStoryPart } = await mod();
  const xss = '<img src=x onerror=alert(1)>';
  assert.equal(changeStoryPart(STORY(), { id: 'who', text: xss }).story.parts[0].text, xss);
  assert.equal(changeStoryPart(STORY(), { id: 'who', text: 'y'.repeat(300) }).story.parts[0].text.length, 200);
});
