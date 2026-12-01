// test/shape-story.test.mjs — the story record Refiner fills (src/shared/shape/story.mjs): what a read becomes
// (storyFromRead), what a stored record is allowed to hold (normalizeStory), and which message is read
// (storySourceOf, the server twin of the card's sentShapeRole).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GUIDE_CHECK_IDS, GUIDE_CHECK_LABELS } from '../src/shared/prompt-check/assessment.mjs';
import { INTENT_LEADS, shapeRoleLine } from '../src/shared/intent-leads.mjs';
import { sentShapeRole } from '../ui/public/shape/proposal.mjs';

// Loaded per test, so each test reports the missing module itself.
const story = () => import('../src/shared/shape/story.mjs');

const L = GUIDE_CHECK_LABELS.technical;
const checksFor = (open, register = 'technical') => GUIDE_CHECK_IDS.map((id) => (
  { id, label: GUIDE_CHECK_LABELS[register][id], covered: !open.includes(id) }));
const part = (id, text, by = 'refiner', register = 'technical') => ({ id, label: GUIDE_CHECK_LABELS[register][id], text, by });
const gone = (id, by = 'refiner', register = 'technical') => ({ id, label: GUIDE_CHECK_LABELS[register][id], by });

test('STORY_BY names the two authors and is frozen', async () => {
  const { STORY_BY } = await story();
  assert.deepEqual(STORY_BY, { refiner: 'refiner', person: 'person' });
  assert.ok(Object.isFrozen(STORY_BY));
});

test('R-arch-4: 2 of 5 open, both proposed, make a revision 1 story of 2 parts by refiner with nothing removed', async () => {
  const { storyFromRead } = await story();
  const got = storyFromRead({
    register: 'technical', size: 'medium', checks: checksFor(['what', 'limits']),
    proposals: { what: 'A weekly digest.', limits: 'Open reviews only.' },
  });
  assert.deepEqual(got, {
    revision: 1, size: 'medium', register: 'technical',
    parts: [part('what', 'A weekly digest.'), part('limits', 'Open reviews only.')], removed: [],
  });
});

test('storyFromRead files an open part without a proposal under removed, by refiner', async () => {
  const { storyFromRead } = await story();
  for (const proposals of [{ what: 'A weekly digest.' }, { what: 'A weekly digest.', limits: '' }]) {
    const got = storyFromRead({ register: 'technical', size: 'small', checks: checksFor(['what', 'limits']), proposals });
    assert.deepEqual(got.parts, [part('what', 'A weekly digest.')]);
    assert.deepEqual(got.removed, [gone('limits')]);
  }
  const none = storyFromRead({ register: 'technical', size: 'small', checks: checksFor(['who', 'done']), proposals: {} });
  assert.deepEqual(none.parts, [], 'open parts with no proposal still make a story');
  assert.deepEqual(none.removed, [gone('who'), gone('done')]);
});

test('R-arch-4: nothing open makes no story', async () => {
  const { storyFromRead } = await story();
  assert.equal(storyFromRead({ register: 'technical', size: 'large', checks: checksFor([]), proposals: {} }), null);
});

test('storyFromRead keeps the checks\' fixed order and the register\'s labels, and only a known size', async () => {
  const { storyFromRead } = await story();
  const got = storyFromRead({
    register: 'plain', size: 'huge', checks: [...checksFor(['done', 'who'], 'plain')].reverse(),
    proposals: { done: 'A list arrives.', who: 'Team leads.' },
  });
  assert.deepEqual(got.parts, [part('who', 'Team leads.', 'refiner', 'plain'), part('done', 'A list arrives.', 'refiner', 'plain')]);
  assert.equal(got.register, 'plain');
  assert.equal(Object.hasOwn(got, 'size'), false, 'no size key for an unknown size');
  const unsized = storyFromRead({ register: 'plain', checks: checksFor(['who'], 'plain'), proposals: { who: 'Team leads.' } });
  assert.equal(Object.hasOwn(unsized, 'size'), false, 'no size key without a size');
});

test('R-arch-4: a stored story reads back the same after a JSON round trip, a person\'s change and a removal included', async () => {
  const { storyFromRead, normalizeStory } = await story();
  const fresh = storyFromRead({
    register: 'technical', size: 'large', checks: checksFor(['who', 'what', 'done']),
    proposals: { who: 'Team leads.', what: 'A digest.' },
  });
  assert.deepEqual(normalizeStory(JSON.parse(JSON.stringify(fresh))), fresh);
  const edited = {
    revision: 3, size: 'small', register: 'plain',
    parts: [part('who', 'Only me.', 'person', 'plain')], removed: [gone('what', 'person', 'plain'), gone('done', 'refiner', 'plain')],
  };
  assert.deepEqual(normalizeStory(JSON.parse(JSON.stringify(edited))), edited);
});

test('normalizeStory re-derives labels, drops unknown and repeated ids, bad authors, extra keys and a bad size', async () => {
  const { normalizeStory, STORY_BY } = await story();
  const got = normalizeStory({
    revision: 2, size: 'huge', register: 'technical', requirements: 9,
    parts: [
      { id: 'who', label: 'FORGED', text: 'Team leads.', by: 'refiner', extra: 1 },
      { id: 'who', label: L.who, text: 'Again.', by: 'refiner' },
      { id: 'budget', label: 'Budget', text: 'x', by: 'refiner' },
      { id: 'what', label: L.what, text: 'A digest.', by: 'admin' },
      { id: 'limits', label: L.limits, text: '  two\n  lines (suggested) ', by: 'person' },
      { id: 'done', label: L.done, text: 'y'.repeat(300), by: 'refiner' },
    ],
    removed: [{ id: 'who', label: L.who, by: 'person' }, { id: 'trigger', label: 'FORGED', by: 'person', text: 'kept out' }],
  });
  assert.deepEqual(Object.keys(got).sort(), ['parts', 'register', 'removed', 'revision']);
  assert.equal(got.revision, 2);
  const all = [...got.parts, ...got.removed];
  assert.equal(all.filter((p) => p.id === 'who').length, 1, 'each id at most once across parts and removed');
  assert.equal(all.some((p) => p.id === 'budget'), false);
  for (const p of all) {
    assert.ok(Object.values(STORY_BY).includes(p.by), `author ${p.by}`);
    assert.equal(p.label, L[p.id], `label of ${p.id}`);
  }
  for (const p of got.parts) assert.deepEqual(Object.keys(p).sort(), ['by', 'id', 'label', 'text']);
  assert.deepEqual(got.removed.find((p) => p.id === 'trigger'), gone('trigger', 'person'));
  assert.equal(got.parts.find((p) => p.id === 'limits').text, 'two lines');
  assert.equal(got.parts.find((p) => p.id === 'done').text.length, 200);
});

test('normalizeStory takes only a positive whole revision, answers null for an empty record and never throws', async () => {
  const { normalizeStory } = await story();
  for (const revision of [0, -1, 1.5, 'two']) {
    const got = normalizeStory({ revision, register: 'technical', parts: [part('who', 'Team leads.')], removed: [] });
    assert.ok(got === null || (Number.isInteger(got.revision) && got.revision > 0), `revision ${revision} → ${JSON.stringify(got)}`);
  }
  assert.equal(normalizeStory({ revision: 1, register: 'technical', parts: [], removed: [] }), null);
  assert.equal(normalizeStory({ revision: 1, register: 'technical', parts: [{ id: 'budget', text: 'x', by: 'refiner' }] }), null);
  for (const raw of [null, undefined, 5, 'story', [], {}, { parts: 'x', removed: 7 }, { parts: [null, 3], removed: [undefined] }]) {
    assert.equal(normalizeStory(raw), null, JSON.stringify(raw));
  }
});

const CARD = 'card_5a000001';
const user = (text, blocks = null) => ({ role: 'user', text, blocks });
const cardRow = (id = CARD) => ({ role: 'assistant', text: '', blocks: [{ kind: 'card', id, state: 'proposed' }] });
const synthetic = () => user('[worca event] run finished', [{ kind: 'notice', synthetic: true, text: 'Run finished' }]);
const shaperText = (role, body) => [INTENT_LEADS.shape, ...(role ? [shapeRoleLine(role)] : []), ...(body ? [body] : [])].join('\n\n');

test('storySourceOf reads the last real user message before the card, stripped of the Shaper lead and role line', async () => {
  const { storySourceOf } = await story();
  const body = 'Send each reviewer a digest\nof the open reviews\n\nevery Monday';
  const rows = [user('an older message'), user(shaperText('compliance', body)), synthetic(), cardRow(), user('a later message')];
  assert.deepEqual(storySourceOf(rows, CARD), { text: body, role: 'compliance' });
  assert.equal(sentShapeRole(rows, CARD), 'compliance', 'the same role the card reads');
});

test('storySourceOf answers the role sentShapeRole answers on the same rows, null included', async () => {
  const { storySourceOf } = await story();
  for (const [text, want, role] of [
    ['Add a digest page.', 'Add a digest page.', null],
    [shaperText(null, 'Add a digest page.'), 'Add a digest page.', null],
    [shaperText('qa', 'Add a digest page.'), 'Add a digest page.', 'qa'],
    [`${INTENT_LEADS.run}\n\nAdd a digest page.`, 'Add a digest page.', null],
    [`${shapeRoleLine('qa')}\n\nAdd a digest page.`, `${shapeRoleLine('qa')}\n\nAdd a digest page.`, null],
  ]) {
    const rows = [user(text), cardRow()];
    assert.deepEqual(storySourceOf(rows, CARD), { text: want, role }, text);
    assert.equal(sentShapeRole(rows, CARD), role, `sentShapeRole: ${text}`);
  }
});

test('storySourceOf is null without the card, without a user message before it, or with nothing left after the lead', async () => {
  const { storySourceOf } = await story();
  assert.equal(storySourceOf([user('Add a page.'), cardRow()], 'card_5a000009'), null, 'an unknown card');
  assert.equal(storySourceOf([cardRow(), user('after the card')], CARD), null);
  assert.equal(storySourceOf([synthetic(), cardRow()], CARD), null);
  assert.equal(storySourceOf([user(INTENT_LEADS.shape), cardRow()], CARD), null, 'a lead alone');
  assert.equal(storySourceOf([user(shaperText('qa', '')), cardRow()], CARD), null, 'a lead and a role alone');
  assert.equal(storySourceOf([], CARD), null);
});

// ── The Refiner switch as it was at Send: the stamp on the user row, and reading only a message sent on ─────────────
/** A user row sent with the switch on: it carries the module's own stamp. */
const sentOn = async (text) => {
  const { STORY_SWITCH_BLOCK } = await story();
  return user(text, [STORY_SWITCH_BLOCK]);
};

test('R-sec-2: STORY_SWITCH_BLOCK is the frozen story-switch stamp, and sentWithStorySwitch finds it among a row\'s blocks', async () => {
  const { STORY_SWITCH_BLOCK, sentWithStorySwitch } = await story();
  assert.deepEqual(STORY_SWITCH_BLOCK, { kind: 'story-switch', on: true });
  assert.ok(Object.isFrozen(STORY_SWITCH_BLOCK));
  assert.equal(sentWithStorySwitch(user('x', [{ kind: 'where', label: 'Projects', icon: 'project' }, STORY_SWITCH_BLOCK])), true);
});

test('R-sec-2: sentWithStorySwitch returns false for {kind:\'story-switch\', on:false}, for no blocks and for null', async () => {
  const { sentWithStorySwitch } = await story();
  for (const row of [
    user('x', [{ kind: 'story-switch', on: false }]), user('x', [{ kind: 'story-switch' }]),
    user('x', [{ kind: 'story-switch', on: 'true' }]), user('x', [{ kind: 'where', on: true }]),
    user('x', [null]), user('x', []), user('x'), { role: 'user', text: 'x' }, null, undefined,
  ]) {
    assert.equal(sentWithStorySwitch(row), false, JSON.stringify(row));
  }
});

test('R-sec-2: storySourceOf with sentOn returns { text, role } for a stamped row and null for an unstamped one', async () => {
  const { storySourceOf } = await story();
  const text = shaperText('qa', 'Add a digest page.');
  const stamped = [await sentOn(text), synthetic(), cardRow()];
  assert.deepEqual(storySourceOf(stamped, CARD, { sentOn: true }), { text: 'Add a digest page.', role: 'qa' });
  assert.deepEqual(storySourceOf(stamped, CARD), { text: 'Add a digest page.', role: 'qa' }, 'the default call reads it too');
  for (const blocks of [null, [], [{ kind: 'story-switch', on: false }], [{ kind: 'where', label: 'Projects', icon: 'project' }]]) {
    const rows = [user(text, blocks), cardRow()];
    assert.equal(storySourceOf(rows, CARD, { sentOn: true }), null, JSON.stringify(blocks));
    assert.deepEqual(storySourceOf(rows, CARD), { text: 'Add a digest page.', role: 'qa' }, 'the default call is unchanged');
  }
});

test('R-sec-2: storySourceOf with sentOn never falls back to an older stamped row', async () => {
  const { storySourceOf } = await story();
  const rows = [await sentOn('an older message, sent on'), user('the message the card answers, sent off'), cardRow()];
  assert.equal(storySourceOf(rows, CARD, { sentOn: true }), null);
  assert.deepEqual(storySourceOf(rows, CARD), { text: 'the message the card answers, sent off', role: null });
});

// ── The story on the card: the head's text, whether a care ask carries a story, and the once-only mark ──────────────
const OPEN_HEAD = 'your message left open';
const kept = (parts, removed = [], over = {}) => ({ revision: 1, register: 'technical', parts, removed, ...over });

test('R-ux-4 storyHead: "Story · Refiner filled in 1 part your message left open", and the plural for 3', async () => {
  const { storyHead } = await story();
  assert.equal(storyHead(kept([part('who', 'Team leads.')])), `Story · Refiner filled in 1 part ${OPEN_HEAD}`);
  assert.equal(storyHead(kept([part('who', 'Team leads.'), part('what', 'A digest.'), part('done', 'It arrives.')])),
    `Story · Refiner filled in 3 parts ${OPEN_HEAD}`);
});

test('R-ux-4 storyHead: with no part left it reads "Story · no parts filled in · 2 open"', async () => {
  const { storyHead } = await story();
  assert.equal(storyHead(kept([], [gone('who'), gone('done')])), 'Story · no parts filled in · 2 open');
  assert.equal(storyHead(kept([], [gone('who', 'person'), gone('done', 'person')])), 'Story · no parts filled in · 2 open',
    'a removal is counted as open only, never as changed');
});

test('R-ux-4 storyHead: "changed by you" and "open" only when they apply; the count of parts includes the changed ones', async () => {
  const { storyHead } = await story();
  const three = [part('who', 'Only me.', 'person'), part('what', 'A digest.'), part('trigger', 'Mondays.')];
  assert.equal(storyHead(kept(three, [gone('limits')])), `Story · Refiner filled in 3 parts ${OPEN_HEAD} · 1 changed by you · 1 open`);
  assert.equal(storyHead(kept([part('who', 'Only me.', 'person'), part('what', 'Mine.', 'person')])),
    `Story · Refiner filled in 2 parts ${OPEN_HEAD} · 2 changed by you`);
  assert.equal(storyHead(kept([part('who', 'Team leads.')], [gone('limits', 'person'), gone('done')])),
    `Story · Refiner filled in 1 part ${OPEN_HEAD} · 2 open`);
});

test('storyHead counts only what a stored story may hold, and is empty for a record that is no story', async () => {
  const { storyHead } = await story();
  assert.equal(storyHead(kept([part('who', 'Team leads.'), { id: 'budget', text: 'x', by: 'refiner' }, { id: 'what', text: 'x', by: 'admin' }])),
    `Story · Refiner filled in 1 part ${OPEN_HEAD}`);
  for (const raw of [null, undefined, 'story', {}, kept([], []), kept([part('who', 'x')], [], { revision: 0 })]) {
    assert.equal(storyHead(raw), '', JSON.stringify(raw));
  }
});

test('careStory: a care ask\'s story, normalized; a story with every part removed is still a story', async () => {
  const { careStory } = await story();
  const stored = kept([{ id: 'who', label: 'FORGED', text: 'Team leads.', by: 'refiner' }]);
  assert.deepEqual(careStory({ kind: 'care', care: { story: stored } }), kept([part('who', 'Team leads.')]));
  const allGone = kept([], [gone('who', 'person')]);
  assert.deepEqual(careStory({ kind: 'care', care: { story: allGone } }), allGone);
});

test('careStory: null for another ask, no story or an invalid one, and it never throws', async () => {
  const { careStory } = await story();
  const ok = kept([part('who', 'Team leads.')]);
  for (const pq of [null, undefined, 5, 'care', {}, { kind: 'plan', care: { story: ok } }, { care: { story: ok } }, { kind: 'care' },
    { kind: 'care', care: null }, { kind: 'care', care: 7 }, { kind: 'care', care: {} }, { kind: 'care', care: { story: 'x' } },
    { kind: 'care', care: { story: kept([], []) } }, { kind: 'care', care: { story: { ...ok, revision: 0 } } }]) {
    assert.equal(careStory(pq), null, JSON.stringify(pq));
  }
});

test('R-ux-5 normalizeStory keeps intro: true through a JSON round trip, and drops any other value of it', async () => {
  const { normalizeStory } = await story();
  const first = kept([part('who', 'Team leads.')], [gone('done')], { intro: true });
  assert.deepEqual(normalizeStory(JSON.parse(JSON.stringify(first))), first);
  for (const intro of ['yes', 'true', 1, false, null, {}]) {
    const got = normalizeStory(kept([part('who', 'Team leads.')], [], { intro }));
    assert.equal(Object.hasOwn(got, 'intro'), false, `intro ${JSON.stringify(intro)} is dropped`);
  }
});

// ── While Refiner reads: how a read ends, the stored outcome, the first step's line and the late-result guard ────────
const REASONS = ['timeout', 'model call failed', 'no model', 'cost limit', 'rate limited', 'too long', 'busy', 'unreadable reply', 'aborted'];
/** One export of the module, so a missing one fails with its name. */
async function exported(name, type = 'function') {
  const got = (await story())[name];
  assert.equal(typeof got, type, `story.mjs exports ${name}`);
  return got;
}
const READ_STORY = () => kept([part('who', 'Team leads.')]);

test('R-po-4: STORY_NOT_READY is the first step\'s exact line', async () => {
  assert.equal(await exported('STORY_NOT_READY', 'string'), 'Story not ready · continue from your message.');
});

test('R-po-4: STORY_READ_REASONS is the frozen list of the codes a failed read may store', async () => {
  const reasons = await exported('STORY_READ_REASONS', 'object');
  assert.deepEqual([...reasons], REASONS);
  assert.ok(Object.isFrozen(reasons));
});

test('R-po-4: storyReadOutcome: every failed read is not-ready with its reason; a read that answered is story, or none', async () => {
  const outcome = await exported('storyReadOutcome');
  for (const reason of REASONS) {
    assert.deepEqual(outcome({ ok: false, reason }), { state: 'not-ready', reason }, reason);
    assert.deepEqual(outcome({ ok: false, reason }, { skipped: null, interrupted: false }), { state: 'not-ready', reason }, reason);
  }
  assert.equal(outcome({ ok: true, story: READ_STORY() }).state, 'story');
  assert.equal(outcome({ ok: true, story: null }).state, 'none', 'nothing left open is not a failure');
});

test('R-po-4: storyReadOutcome clamps an unknown reason to "model call failed" and never throws', async () => {
  const outcome = await exported('storyReadOutcome');
  for (const result of [{ ok: false, reason: 'Vexilloerr: the whole error text' }, { ok: false }, { ok: false, reason: 5 }, {}, null, undefined]) {
    assert.deepEqual(outcome(result), { state: 'not-ready', reason: 'model call failed' }, JSON.stringify(result));
  }
});

test('R-po-3 / R-arch-5: storyReadOutcome: a Skip or a switch-off beats every result, a story too', async () => {
  const outcome = await exported('storyReadOutcome');
  for (const skipped of ['skip', 'switch']) {
    for (const result of [{ ok: true, story: READ_STORY() }, { ok: true, story: null }, { ok: false, reason: 'timeout' }, undefined]) {
      assert.deepEqual(outcome(result, { skipped }), { state: 'skipped', reason: skipped }, `${skipped} ${JSON.stringify(result)}`);
    }
  }
});

test('R-arch-5: storyReadOutcome: a Pause or Stop (interrupted) wins over a skip and over every result', async () => {
  const outcome = await exported('storyReadOutcome');
  for (const skipped of [null, 'skip', 'switch']) {
    for (const result of [{ ok: true, story: READ_STORY() }, { ok: false, reason: 'aborted' }, undefined]) {
      assert.deepEqual(outcome(result, { skipped, interrupted: true }), { state: 'interrupted' }, `${skipped} ${JSON.stringify(result)}`);
    }
  }
});

test('normalizeStoryRead keeps only a skipped or not-ready record with a reason of its state', async () => {
  const normalize = await exported('normalizeStoryRead');
  for (const reason of ['skip', 'switch']) assert.deepEqual(normalize({ state: 'skipped', reason }), { state: 'skipped', reason });
  for (const reason of REASONS) assert.deepEqual(normalize({ state: 'not-ready', reason }), { state: 'not-ready', reason });
  assert.deepEqual(normalize({ state: 'not-ready', reason: 'timeout', text: 'Vexilloerr' }), { state: 'not-ready', reason: 'timeout' },
    'no other key is kept');
  for (const raw of [null, undefined, 'skipped', 5, [], {}, { state: 'skipped' }, { state: 'not-ready' },
    { state: 'story', reason: 'timeout' }, { state: 'none', reason: 'skip' }, { state: 'interrupted', reason: 'aborted' },
    { state: 'skipped', reason: 'timeout' }, { state: 'not-ready', reason: 'skip' }, { state: 'not-ready', reason: 'Vexilloerr' }]) {
    assert.equal(normalize(raw), null, JSON.stringify(raw));
  }
});

test('R-po-4: careNotReady is true only for a care ask marked storyNotReady that carries no story; it never throws', async () => {
  const notReady = await exported('careNotReady');
  assert.equal(notReady({ kind: 'care', care: { storyNotReady: true } }), true);
  assert.equal(notReady({ kind: 'care', care: { storyNotReady: true, story: READ_STORY() } }), false, 'a story wins');
  for (const pq of [null, undefined, 5, 'care', {}, { kind: 'care' }, { kind: 'care', care: null }, { kind: 'care', care: {} },
    { kind: 'care', care: { storyNotReady: 'true' } }, { kind: 'care', care: { storyNotReady: 1 } },
    { kind: 'plan', care: { storyNotReady: true } }, { care: { storyNotReady: true } }]) {
    assert.equal(notReady(pq), false, JSON.stringify(pq));
  }
});

test('R-arch-5: storyRevisionCurrent holds only while the stored story is at the revision the read started from', async () => {
  const current = await exported('storyRevisionCurrent');
  assert.equal(current(0, undefined), true, 'no story then, none now');
  assert.equal(current(0, null), true);
  assert.equal(current(0, { revision: 1 }), false, 'a story landed meanwhile');
  assert.equal(current(1, { revision: 1 }), true);
  assert.equal(current(1, { revision: 2 }), false);
  assert.equal(current(2, undefined), false);
});

// ── The size the first step reads: Refiner's, kept inside the variant that started, else the run's own ──────────────
test('careSizeOf: a requirements run reads the stored story\'s medium or large', async () => {
  const careSizeOf = await exported('careSizeOf');
  const sized = (size) => kept([part('who', 'Team leads.')], [], { size });
  assert.equal(careSizeOf({ runSize: 'medium', requirementsRun: true, story: sized('large') }), 'large');
  assert.equal(careSizeOf({ runSize: 'large', requirementsRun: true, story: sized('medium') }), 'medium');
  assert.equal(careSizeOf({ runSize: 'medium', requirementsRun: true, story: sized('medium') }), 'medium');
});

test('careSizeOf: a requirements run keeps its own size when the story says small', async () => {
  const careSizeOf = await exported('careSizeOf');
  for (const runSize of ['medium', 'large']) {
    assert.equal(careSizeOf({ runSize, requirementsRun: true, story: kept([part('who', 'x')], [], { size: 'small' }) }), runSize, runSize);
  }
});

test('careSizeOf: a small run reads small for a small story, and stays small for a medium or large one', async () => {
  const careSizeOf = await exported('careSizeOf');
  for (const size of ['small', 'medium', 'large']) {
    assert.equal(careSizeOf({ runSize: 'small', requirementsRun: false, story: kept([part('who', 'x')], [], { size }) }), 'small', size);
  }
});

test('careSizeOf: a story with every part removed still carries its size', async () => {
  const careSizeOf = await exported('careSizeOf');
  assert.equal(careSizeOf({ runSize: 'medium', requirementsRun: true, story: kept([], [gone('who')], { size: 'large' }) }), 'large');
});

test('careSizeOf: no story, no size, an invalid size or an invalid record reads the run\'s size', async () => {
  const careSizeOf = await exported('careSizeOf');
  const parts = [part('who', 'x')];
  for (const story of [undefined, null, 'large', 7, {}, kept(parts), kept(parts, [], { size: 'huge' }),
    kept(parts, [], { size: 'large', revision: 0 }), kept([], [], { size: 'large' })]) {
    assert.equal(careSizeOf({ runSize: 'medium', requirementsRun: true, story }), 'medium', JSON.stringify(story));
  }
});

test('careSizeOf never throws, and makes up no size for a run that has none', async () => {
  const careSizeOf = await exported('careSizeOf');
  for (const input of [undefined, null, {}, { story: READ_STORY() }, { runSize: null, requirementsRun: false, story: null }]) {
    assert.equal(careSizeOf(input) ?? null, null, JSON.stringify(input));
  }
});

// ── The hand-over: the receipt's words and the Decisions tab's story rows ───────────────────────────────────────────
/** Four open parts at Start: "who" changed by the person, "done" removed: 3 kept, 1 changed, 1 open. */
const HANDED = () => kept([part('who', 'Only me.', 'person'), part('what', 'A digest.'), part('trigger', 'Mondays.')],
  [gone('done', 'person')], { revision: 3 });
const FOUR = () => kept([part('who', 'Team leads.'), part('what', 'A digest.'), part('trigger', 'Mondays.'), part('done', 'It arrives.')]);
const NO_STORY = [null, undefined, 5, 'story', [], {}, { revision: 1, parts: [], removed: [] },
  { revision: 0, register: 'technical', parts: [{ id: 'who', text: 'x', by: 'refiner' }] },
  { revision: 1, register: 'technical', parts: [{ id: 'budget', text: 'x', by: 'refiner' }] }];

test('R-po-6 storyReceiptLine: 4 parts, 1 changed, 1 removed returns "Story: 3 parts, 1 changed by you, 1 open"', async () => {
  const line = await exported('storyReceiptLine');
  assert.equal(line(HANDED()), 'Story: 3 parts, 1 changed by you, 1 open');
});

test('R-po-6 storyReceiptLine: a clause with count 0 is left out: "Story: 4 parts", "Story: 1 part", "Story: 2 open"', async () => {
  const line = await exported('storyReceiptLine');
  assert.equal(line(FOUR()), 'Story: 4 parts');
  assert.equal(line(kept([part('who', 'Team leads.')])), 'Story: 1 part');
  assert.equal(line(kept([], [gone('who'), gone('done', 'person')])), 'Story: 2 open', 'a removal is open only, never changed');
  assert.equal(line(kept([part('who', 'Only me.', 'person'), part('what', 'Mine.', 'person')])), 'Story: 2 parts, 2 changed by you');
  assert.equal(line(kept([part('who', 'Team leads.')], [gone('limits')])), 'Story: 1 part, 1 open');
});

test('storyReceiptLine is empty for a record that is no story, and counts only what a story may hold', async () => {
  const line = await exported('storyReceiptLine');
  for (const raw of NO_STORY) assert.equal(line(raw), '', JSON.stringify(raw));
  assert.equal(line(kept([part('who', 'Team leads.'), { id: 'budget', text: 'x', by: 'refiner' }, { id: 'what', text: 'x', by: 'admin' }])),
    'Story: 1 part');
});

test('R-po-6 storyRecordDetail lists each kept part with by Refiner or by you, in stored order, then each open point', async () => {
  const detail = await exported('storyRecordDetail');
  const story = kept([part('trigger', 'Mondays.'), part('who', 'Only me.', 'person')],
    [gone('done', 'person'), gone('limits')], { revision: 3 });
  const got = detail(story);
  assert.equal(got.length, 4, JSON.stringify(got));
  assert.deepEqual(got.slice(0, 2), [`${L.trigger}: Mondays. · by Refiner`, `${L.who}: Only me. · by you`]);
  // The open points keep their stored order too, each named by its label with who left it open in words.
  assert.ok(got[2].startsWith(L.done) && got[2].endsWith('open · removed by you'), got[2]);
  assert.ok(got[3].startsWith(L.limits) && got[3].endsWith('open · Refiner left it open'), got[3]);
});

test('storyRecordDetail keeps a part\'s text as it is, reads the plain labels, and is [] for no story', async () => {
  const detail = await exported('storyRecordDetail');
  const markup = '<img src=x onerror=alert(1)>';
  assert.deepEqual(detail(kept([part('who', markup, 'refiner', 'plain')], [], { register: 'plain' })),
    [`${GUIDE_CHECK_LABELS.plain.who}: ${markup} · by Refiner`]);
  for (const raw of NO_STORY) assert.deepEqual(detail(raw), [], JSON.stringify(raw));
});
