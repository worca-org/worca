// test/shape-step-stops.test.mjs — the four step stops (Start, Requirements, Prototype, Split) in the one shared
// description (src/shared/shape/step-stops.mjs, read through describeStop): every row of brief D7 in the technical and
// the plain wording, the counts and their plurals, which row a state gives, and that a button only names an option.
// The modules are imported inside each test, so each behaviour fails on its own until it exists.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const steps = () => import('../src/shared/shape/step-stops.mjs');
const shared = () => import('../src/shared/shape/stop-description.mjs');

const LOADING = 'Loading your role…';
const NO_EXAMPLE = '1 requirement has no example yet: ask for changes';

/** The inputs of each builder; `over` names only what a case changes. */
const care = (requirements) => ({ id: 'care-1', kind: 'care', care: { facts: { requirements }, pick: { position: 'thorough' } } });
const reqs = (over = {}) => ({ agreed: 16, failing: 0, revisable: true, prototypeNext: true, agreeOff: '', waiting: false, ...over });
const split = (over = {}) => ({ n: 4, refused: false, objections: 0, revisable: true, ...over });
const SCREENS = (n) => Array.from({ length: n }, (_, i) => ({ section: `s${i}`, name: `Screen ${i}`, ids: ['R-ux-1'], pieces: [] }));
const offered = (primary) => ({ moment: 'offered', offer: { primary, menu: primary === 'skip' ? 'build' : 'skip', review: false },
  requirements: [{ id: 'R-ux-1', text: 'The editor shows a preview' }] });
const failed = { moment: 'failed', findings: [{ role: 'design', text: 'the build timed out', objection: false }] };
const built = (n) => ({ moment: 'built', offer: { primary: 'build', menu: 'skip', review: false }, screens: SCREENS(n), findings: [] });
const remark = (id) => ({ moment: 'remark', remark: { ...(id ? { id } : {}), text: 'x',
  proposed: { text: 'The preview shows dark mode', example: 'Dark theme: dark preview', was: 'The preview shows light mode' } } });

/** The stop for `input`, as `builder` makes it. */
async function stopOf(builder, input) {
  const mod = await steps();
  assert.equal(typeof mod[builder], 'function', `${builder} is exported`);
  return mod[builder](input);
}
/** The four parts (and the off reason) of the described stop; `other.offReason` normalised to null when absent. */
async function parts(builder, input, plain) {
  const { describeStop } = await shared();
  const stop = await stopOf(builder, input);
  const d = describeStop(stop, { plain });
  assert.ok(d, `${builder}: described`);
  return {
    key: d.key, title: d.title,
    main: d.main ? { label: d.main.label, value: d.main.value } : null,
    then: d.then || null,
    other: d.other ? { label: d.other.label, value: d.other.value, offReason: d.other.offReason || null } : null,
    offReason: d.offReason || null,
  };
}
const act = (label, value, offReason) => ({ label, value, ...(offReason === undefined ? {} : { offReason }) });
const other = (label, value, offReason = null) => act(label, value, offReason);
const ASK = other('Ask for changes', 'revise');

/** Brief D7, one entry per row: how to make it, and the parts it reads. `plain` only where the wording differs. */
const ROWS = [
  { name: 'Start', build: ['careStepStop', care(16)], want: { key: 'start', title: 'Your turn: pick the effort',
    main: act('Start requirements', 'start'), then: 'the roles write the requirements.', other: null, offReason: null } },
  { name: 'Requirements', build: ['requirementsStepStop', reqs()], want: { key: 'requirements', title: 'Your turn: agree 16 requirements',
    main: act('Agree 16 requirements', 'approve'), then: 'the prototype is offered. A requirement can still change later.', other: ASK, offReason: null } },
  { name: 'Requirements, no prototype next', build: ['requirementsStepStop', reqs({ prototypeNext: false })], want: { key: 'requirements',
    title: 'Your turn: agree 16 requirements', main: act('Agree 16 requirements', 'approve'),
    then: 'the runs are proposed. A requirement can still change later.', other: ASK, offReason: null } },
  { name: 'Requirements, a check fails', build: ['requirementsStepStop', reqs({ failing: 1, agreeOff: NO_EXAMPLE })], want: { key: 'requirements-fix',
    title: 'Your turn: fix 1 requirement', main: act('Ask for changes to 1 requirement', 'revise'), then: 'the roles write another round.',
    other: other('Agree 16 requirements', 'approve', NO_EXAMPLE), offReason: null } },
  { name: 'Prototype offered, Balanced or Thorough', build: ['prototypeStepStop', offered('build')], want: { key: 'prototype-offered',
    title: 'Your turn: prototype the screens first?', main: act('Build the prototype', 'build'),
    then: 'Design\'s agents build the screens; you confirm before the split.', other: other('Skip the prototype', 'skip'), offReason: null } },
  { name: 'Prototype offered, Lean', build: ['prototypeStepStop', offered('skip')], want: { key: 'prototype-offered-lean',
    title: 'Your turn: skip the prototype?', main: act('Skip the prototype', 'skip'), then: 'the split follows now. Cannot be undone.',
    other: other('Build the prototype', 'build'), offReason: null } },
  { name: 'Prototype did not build', build: ['prototypeStepStop', failed], want: { key: 'prototype-failed',
    title: 'Your turn: the prototype did not build', main: act('Build the prototype again', 'build'), then: 'Design starts a fresh build.',
    other: other('Skip the prototype', 'skip'), offReason: null } },
  { name: 'Prototype built', build: ['prototypeStepStop', built(3)], want: { key: 'prototype-built', title: 'Your turn: confirm the prototype',
    main: act('Confirm the prototype of 3 screens', 'confirm'), then: 'this version becomes the reference; the split follows. No undo.',
    other: null, offReason: null } },
  { name: 'A remark changes a requirement', build: ['prototypeStepStop', remark('R-ux-2')], want: { key: 'prototype-remark',
    title: 'Your turn: change R-ux-2?', main: act('Change R-ux-2 and rebuild its screens', 'change'),
    then: 'the requirement is rewritten and Design rebuilds its screens.', other: other('Keep R-ux-2 as it is', 'keep'), offReason: null },
  plain: { title: 'Your turn: change the requirement?', main: act('Change it and rebuild its screens', 'change'), other: other('Keep it as it is', 'keep') } },
  { name: 'Split', build: ['splitStepStop', split()], want: { key: 'split', title: 'Your turn: approve 4 runs',
    main: act('Start 4 runs, one after another', 'approve'), then: 'run 1 starts now, the rest follow. Pause and Stop stay.', other: ASK, offReason: null } },
  { name: 'Split, objections open', build: ['splitStepStop', split({ objections: 2 })], want: { key: 'split-objections',
    title: 'Your turn: 2 objections are open', main: act('Start 4 runs and keep the split', 'approve'),
    then: 'run 1 starts now. Recorded as 2 objections kept.', other: ASK, offReason: null } },
  { name: 'Split, a rule nobody can waive fails', build: ['splitStepStop', split({ refused: true })], want: { key: 'split-refused',
    title: 'Your turn: fix the split', main: null, then: null, other: ASK, offReason: null } },
  { name: 'Split, one run left', build: ['splitStepStop', split({ n: 1 })], want: { key: 'split-one', title: 'Your turn: plan it as one?',
    main: act('Plan it as one', 'approve'), then: 'the whole task is planned as one run.', other: ASK, offReason: null } },
];

for (const row of ROWS) {
  for (const wording of ['technical', 'plain']) {
    test(`R-po-4 (${wording}): ${row.name}: title, main, Then, other and off reason`, async () => {
      const want = wording === 'plain' && row.plain ? { ...row.want, ...row.plain } : row.want;
      assert.deepEqual(await parts(...row.build, wording === 'plain'), want);
    });
  }
}

test('R-po-4: a button only names an option of the stop: every main and other value is in the stop\'s options', async () => {
  const { describeStop } = await shared();
  for (const row of ROWS) {
    const stop = await stopOf(...row.build);
    assert.equal(stop.reason, 'step', row.name);
    assert.ok(Array.isArray(stop.options), row.name);
    const values = stop.options.map((o) => o.value);
    for (const plain of [false, true]) {
      const d = describeStop(stop, { plain });
      for (const b of [d.main, d.other]) if (b) assert.ok(values.includes(b.value), `${row.name}: ${b.value} not in ${values.join(', ')}`);
    }
  }
});

test('counts: one requirement, one screen and one objection read in the singular; two read in the plural', async () => {
  const one = await parts('requirementsStepStop', reqs({ agreed: 1 }), false);
  assert.equal(one.title, 'Your turn: agree 1 requirement');
  assert.equal(one.main.label, 'Agree 1 requirement');
  const fix = await parts('requirementsStepStop', reqs({ agreed: 1, failing: 2, agreeOff: '2 to fix: ask for changes' }), false);
  assert.equal(fix.title, 'Your turn: fix 2 requirements');
  assert.equal(fix.main.label, 'Ask for changes to 2 requirements');
  assert.equal(fix.other.label, 'Agree 1 requirement');
  assert.equal(fix.other.offReason, '2 to fix: ask for changes', 'the app\'s own reason, passed in');
  assert.equal((await parts('prototypeStepStop', built(1), false)).main.label, 'Confirm the prototype of 1 screen');
  assert.equal((await parts('prototypeStepStop', built(2), false)).main.label, 'Confirm the prototype of 2 screens');
  const objection = await parts('splitStepStop', split({ n: 2, objections: 1 }), false);
  assert.equal(objection.title, 'Your turn: 1 objection is open');
  assert.equal(objection.main.label, 'Start 2 runs and keep the split');
  assert.equal(objection.then, 'run 1 starts now. Recorded as 1 objection kept.');
  assert.equal((await parts('splitStepStop', split({ n: 2 }), false)).title, 'Your turn: approve 2 runs');
});

test('R-ux-3: Start\'s Then is "the roles write the requirements." for every count and none, in both wordings; the count stays on the stop', async () => {
  for (const n of [16, 1, undefined, null, 0, -3, 2.5]) {
    for (const plain of [false, true]) {
      assert.equal((await parts('careStepStop', care(n), plain)).then, 'the roles write the requirements.', `${n}, plain ${plain}`);
    }
  }
  assert.equal((await stopOf('careStepStop', care(16))).requirements, 16);
});

test('START_FIXED is the words beside the Effort indicator: "fixed after Start"', async () => {
  assert.equal((await steps()).START_FIXED, 'fixed after Start');
});

test('Prototype built with no screen listed names no count: "Confirm the prototype"', async () => {
  assert.equal((await parts('prototypeStepStop', built(0), false)).main.label, 'Confirm the prototype');
});

test('A remark with no requirement id reads the plain form in both wordings', async () => {
  for (const plain of [false, true]) {
    const d = await parts('prototypeStepStop', remark(null), plain);
    assert.equal(d.title, 'Your turn: change the requirement?', String(plain));
    assert.equal(d.main.label, 'Change it and rebuild its screens');
    assert.equal(d.other.label, 'Keep it as it is');
  }
});

test('Requirements still loading the lead: Agree is off with "Loading your role…"', async () => {
  const d = await parts('requirementsStepStop', reqs({ agreeOff: LOADING, waiting: true }), false);
  assert.equal(d.key, 'requirements');
  assert.deepEqual(d.main, { label: 'Agree 16 requirements', value: 'approve' });
  assert.equal(d.offReason, LOADING);
});

test('Requirements that cannot be revised: no Ask for changes; a failing one reads an off Agree as its main and no other', async () => {
  const passing = await parts('requirementsStepStop', reqs({ revisable: false }), false);
  assert.equal(passing.other, null);
  assert.deepEqual((await stopOf('requirementsStepStop', reqs({ revisable: false }))).options.map((o) => o.value), ['approve']);
  const fix = await parts('requirementsStepStop', reqs({ revisable: false, agreed: 5, failing: 1, agreeOff: '1 requirement has no example yet' }), false);
  assert.equal(fix.key, 'requirements-fix');
  assert.equal(fix.title, 'Your turn: fix 1 requirement');
  assert.deepEqual(fix.main, { label: 'Agree 5 requirements', value: 'approve' });
  assert.equal(fix.offReason, '1 requirement has no example yet');
  assert.equal(fix.other, null);
});

test('a Split that cannot be revised offers no Ask for changes in any of its four rows', async () => {
  for (const over of [{}, { objections: 1 }, { refused: true }, { n: 1 }]) {
    const d = await parts('splitStepStop', split({ revisable: false, ...over }), false);
    assert.equal(d.other, null, JSON.stringify(over));
  }
});

test('Split precedence: refused, then one run left, then objections open, then approve', async () => {
  const key = async (over) => (await parts('splitStepStop', split(over), false)).key;
  assert.equal(await key({ refused: true, n: 1, objections: 2 }), 'split-refused');
  assert.equal(await key({ refused: false, n: 1, objections: 2 }), 'split-one');
  assert.equal(await key({ refused: false, n: 3, objections: 2 }), 'split-objections');
  assert.equal(await key({ refused: false, n: 3, objections: 0 }), 'split');
});

test('a step with nothing to answer is not described: the working Prototype moments and requirements with no row', async () => {
  for (const moment of ['building', 'reviewing', 'matching']) {
    assert.equal(await stopOf('prototypeStepStop', { moment, screens: [] }), null, moment);
  }
  assert.equal(await stopOf('requirementsStepStop', reqs({ agreed: 0, failing: 0 })), null);
});

// ── A marked Split ask as its card opens it (splitAskStop, splitOpenedEdits) ─────────────────────────────────────────
const slice = (id, requirements, dependsOn = []) => ({ id, title: `Slice ${id}`, goal: `Make ${id} possible for people`, inScope: ['a'], outOfScope: ['b'],
  acceptance: ['GET /api/x returns 200'], dependsOn, requirements, estimate: 'medium' });
const AGREED = ['R-po-1', 'R-po-2', 'R-qa-1', 'R-sec-1'].map((id) => ({ id, text: `text of ${id}` }));
const outline = (slices, confirmed = []) => ({ why: 'w', slices, agreed: AGREED, leftOut: [], confirmed });
const FOUR = outline([slice('s1', ['R-po-1']), slice('s2', ['R-po-2'], ['s1']), slice('s3', ['R-qa-1'], ['s2']), slice('s4', ['R-sec-1'], ['s3'])]);
/** A confirm by a role that cannot confirm: a rule nobody can waive. */
const ROLE_BROKEN = outline([slice('s1', ['R-po-1', 'R-po-2']), slice('s2', ['R-qa-1'], ['s1'])], [{ id: 'R-sec-1', role: 'Legal' }]);
const askPlan = (o, over = {}) => ({ smallRuns: true, care: 'balanced', revisable: true, outline: o, challenge: { open: 0 }, ...over });

/** splitAskStop(plan) is the Split stop over exactly these facts. */
async function opensAs(plan, facts) {
  assert.deepEqual(await stopOf('splitAskStop', plan), await stopOf('splitStepStop', split(facts)));
}

test('splitAskStop: 4 runs with nothing open reads "approve 4 runs", with its main, Then and Ask for changes', async () => {
  await opensAs(askPlan(FOUR), {});
  assert.deepEqual(await parts('splitAskStop', askPlan(FOUR), false), { key: 'split', title: 'Your turn: approve 4 runs',
    main: act('Start 4 runs, one after another', 'approve'), then: 'run 1 starts now, the rest follow. Pause and Stop stay.', other: ASK, offReason: null });
});

test('splitAskStop: 2 open objections read "2 objections are open" in both wordings', async () => {
  const plan = askPlan(FOUR, { challenge: { open: 2 } });
  await opensAs(plan, { objections: 2 });
  for (const plain of [false, true]) {
    const d = await parts('splitAskStop', plan, plain);
    assert.equal(d.title, 'Your turn: 2 objections are open', String(plain));
    assert.equal(d.main.label, 'Start 4 runs and keep the split', String(plain));
  }
});

test('splitAskStop: a confirm by a role that cannot confirm reads "fix the split", with no main button', async () => {
  const plan = askPlan(ROLE_BROKEN);
  await opensAs(plan, { n: 2, refused: true });
  for (const plain of [false, true]) {
    const d = await parts('splitAskStop', plan, plain);
    assert.equal(d.title, 'Your turn: fix the split', String(plain));
    assert.equal(d.main, null, String(plain));
  }
});

test('splitAskStop: a carried merge of s1 counts the runs the card opens with: "approve 3 runs"', async () => {
  const plan = askPlan(FOUR, { edits: [{ op: 'merge', id: 's1' }] });
  await opensAs(plan, { n: 3 });
  assert.equal((await parts('splitAskStop', plan, false)).title, 'Your turn: approve 3 runs');
  assert.equal(plan.outline.slices.length, 4, 'the ask is left as it was');
});

test('splitAskStop: refused is read from the opened outline: a carried confirm that repairs the role is not refused', async () => {
  await opensAs(askPlan(ROLE_BROKEN, { edits: [{ op: 'confirm', id: 'R-sec-1', role: 'Security' }] }), { n: 2 });
});

test('splitAskStop: an edit with an unknown id is dropped: "approve 4 runs"', async () => {
  const plan = askPlan(FOUR, { edits: [{ op: 'merge', id: 's9' }] });
  await opensAs(plan, {});
  assert.equal((await parts('splitAskStop', plan, false)).title, 'Your turn: approve 4 runs');
});

test('splitAskStop: no challenge record counts no objections', async () => {
  const plan = askPlan(FOUR);
  delete plan.challenge;
  assert.equal((await stopOf('splitAskStop', plan))?.objections, 0);
});

test('splitAskStop: a Split that cannot be revised has no other button', async () => {
  const plan = askPlan(FOUR, { revisable: false });
  await opensAs(plan, { revisable: false });
  assert.equal((await parts('splitAskStop', plan, false)).other, null);
});

test('splitAskStop: null for no plan and for an outline whose slices are not an array', async () => {
  for (const [name, plan] of [['null', null], ['undefined', undefined], ['a string', 'plan'], ['no outline', { smallRuns: true }],
    ['slices null', askPlan({ ...FOUR, slices: null })]]) {
    assert.equal(await stopOf('splitAskStop', plan), null, name);
  }
});

test('splitAskStop: reads no smallRuns marker (its callers gate), and does not catch a malformed outline\'s error', async () => {
  const { smallRuns, ...unmarked } = askPlan(FOUR, { challenge: { open: 2 } });
  await opensAs(unmarked, { objections: 2 });
  const { splitAskStop } = await steps();
  assert.throws(() => splitAskStop(askPlan({ why: 'w', slices: [{ id: 's1' }, { id: 's2' }] })), TypeError);
});

test('splitOpenedEdits: exported here, the carried edits that apply, else none; step-card.mjs re-exports the same function', async () => {
  const { splitOpenedEdits } = await steps();
  assert.equal(typeof splitOpenedEdits, 'function', 'splitOpenedEdits is exported');
  const merge = { op: 'merge', id: 's1' };
  assert.deepEqual(splitOpenedEdits(askPlan(FOUR, { edits: [merge, { op: 'rename', id: 's2' }] })), [merge]);
  assert.deepEqual(splitOpenedEdits(askPlan(FOUR, { edits: [{ op: 'merge', id: 's9' }] })), []);
  assert.deepEqual(splitOpenedEdits(askPlan(FOUR)), []);
  assert.deepEqual(splitOpenedEdits(null), []);
  const card = await import('../ui/public/shape/step-card.mjs');
  assert.equal(card.splitOpenedEdits, splitOpenedEdits, 'one function, not a copy');
});

test('STEP_DESCRIBERS holds the four steps, each matching its own step stop only, and is registered in STOP_DESCRIBERS', async () => {
  const { STEP_DESCRIBERS } = await steps();
  const { STOP_DESCRIBERS } = await shared();
  assert.deepEqual(STEP_DESCRIBERS.map(([key]) => key), ['start', 'requirements', 'prototype', 'split']);
  for (const [key, entry] of STEP_DESCRIBERS) {
    assert.equal(STOP_DESCRIBERS.get(key), entry, key);
    assert.equal(entry.match({ reason: 'step', step: key, options: [] }), true, key);
    assert.equal(entry.match({ reason: 'check', step: key, options: [] }), false, `${key}: only a step stop`);
    for (const [name] of STEP_DESCRIBERS) if (name !== key) assert.equal(entry.match({ reason: 'step', step: name, options: [] }), false, `${key} vs ${name}`);
  }
});

// ── The Story on the first step: with one, the Start stop's title names it ─────────────────────────────────────────
const STORY = { revision: 1, register: 'technical', parts: [{ id: 'who', text: 'Team leads.', by: 'refiner' }], removed: [] };
const storied = (pq, story) => ({ ...pq, care: { ...pq.care, story } });

test('Story: with a story the Start stop reads "Your turn: check the story and start", its button and Then line unchanged', async () => {
  for (const plain of [false, true]) {
    const without = await parts('careStepStop', care(16), plain);
    for (const story of [STORY, { revision: 2, parts: [], removed: [{ id: 'who', by: 'person' }] }]) {
      const d = await parts('careStepStop', storied(care(16), story), plain);
      assert.deepEqual(d, { ...without, title: 'Your turn: check the story and start' });
    }
    assert.equal(without.title, 'Your turn: pick the effort', 'without one: as before');
  }
});

test('Story: a record that is no story leaves the Start stop\'s title as it is without one', async () => {
  for (const story of [null, 'story', {}, { ...STORY, revision: 0 }, { revision: 1, parts: [], removed: [] }]) {
    const d = await parts('careStepStop', storied(care(16), story), false);
    assert.equal(d.title, 'Your turn: pick the effort', JSON.stringify(story));
  }
});

// ── Slice 12 (D3, D5, H3, H9): the step stops in the criteria words, through describeStop(stop, { criteria: true }) ────
/** The four parts (and the off reason) of the described stop, with describeStop's options passed as they are. */
async function partsWith(builder, input, opts) {
  const { describeStop } = await shared();
  const d = describeStop(await stopOf(builder, input), opts);
  assert.ok(d, `${builder}: described`);
  return {
    key: d.key, title: d.title,
    main: d.main ? { label: d.main.label, value: d.main.value } : null,
    then: d.then || null,
    other: d.other ? { label: d.other.label, value: d.other.value, offReason: d.other.offReason || null } : null,
    offReason: d.offReason || null,
  };
}

/** The rows whose words change with criteria; `plain` only where the plain wording differs. */
const CRITERIA_ROWS = [
  { name: 'Start', build: ['careStepStop', care(16)], want: { key: 'start', title: 'Your turn: pick the effort',
    main: act('Start shaping', 'start'), then: 'the roles write the criteria.', other: null, offReason: null } },
  { name: 'Requirements', build: ['requirementsStepStop', reqs()], want: { key: 'requirements', title: 'Your turn: agree 16 criteria',
    main: act('Agree 16 criteria', 'approve'), then: 'the prototype is offered. A criterion can still change later.', other: ASK, offReason: null } },
  { name: 'Requirements, no prototype next', build: ['requirementsStepStop', reqs({ prototypeNext: false })], want: { key: 'requirements',
    title: 'Your turn: agree 16 criteria', main: act('Agree 16 criteria', 'approve'),
    then: 'the runs are proposed. A criterion can still change later.', other: ASK, offReason: null } },
  { name: 'Requirements, a check fails', build: ['requirementsStepStop', reqs({ failing: 1, agreeOff: NO_EXAMPLE })], want: { key: 'requirements-fix',
    title: 'Your turn: fix 1 criterion', main: act('Ask for changes to 1 criterion', 'revise'), then: 'the roles write another round.',
    other: other('Agree 16 criteria', 'approve', NO_EXAMPLE), offReason: null } },
  { name: 'A remark changes a criterion', build: ['prototypeStepStop', remark('R-ux-2')], want: { key: 'prototype-remark',
    title: 'Your turn: change R-ux-2?', main: act('Change R-ux-2 and rebuild its screens', 'change'),
    then: 'the criterion is rewritten and Design rebuilds its screens.', other: other('Keep R-ux-2 as it is', 'keep'), offReason: null },
  plain: { title: 'Your turn: change the criterion?', main: act('Change it and rebuild its screens', 'change'), other: other('Keep it as it is', 'keep') } },
  { name: 'A remark with no id', build: ['prototypeStepStop', remark(null)], want: { key: 'prototype-remark',
    title: 'Your turn: change the criterion?', main: act('Change it and rebuild its screens', 'change'),
    then: 'the criterion is rewritten and Design rebuilds its screens.', other: other('Keep it as it is', 'keep'), offReason: null } },
];

for (const row of CRITERIA_ROWS) {
  for (const wording of ['technical', 'plain']) {
    test(`slice 12 (${wording}): ${row.name} with criteria reads the criteria words; criteria false reads today's`, async () => {
      const plain = wording === 'plain';
      const want = plain && row.plain ? { ...row.want, ...row.plain } : row.want;
      assert.deepEqual(await partsWith(...row.build, { plain, criteria: true }), want);
      assert.deepEqual(await partsWith(...row.build, { plain, criteria: false }), await parts(...row.build, plain), 'criteria false: today\'s words');
    });
  }
}

test('slice 12: with criteria one criterion reads in the singular and two in the plural', async () => {
  const on = { plain: false, criteria: true };
  const one = await partsWith('requirementsStepStop', reqs({ agreed: 1 }), on);
  assert.deepEqual([one.title, one.main.label], ['Your turn: agree 1 criterion', 'Agree 1 criterion']);
  const fix = await partsWith('requirementsStepStop', reqs({ agreed: 1, failing: 2, agreeOff: '2 to fix: ask for changes' }), on);
  assert.deepEqual([fix.title, fix.main.label, fix.other.label, fix.other.offReason],
    ['Your turn: fix 2 criteria', 'Ask for changes to 2 criteria', 'Agree 1 criterion', '2 to fix: ask for changes']);
  const notRevisable = await partsWith('requirementsStepStop', reqs({ revisable: false, agreed: 5, failing: 1, agreeOff: 'x' }), on);
  assert.deepEqual([notRevisable.title, notRevisable.main], ['Your turn: fix 1 criterion', { label: 'Agree 5 criteria', value: 'approve' }]);
});

test('slice 12: with criteria Start reads "Start shaping" and "the roles write the criteria." for every count, with or without a story', async () => {
  for (const n of [16, 1, undefined, 0]) {
    for (const plain of [false, true]) {
      const d = await partsWith('careStepStop', care(n), { plain, criteria: true });
      assert.deepEqual([d.main, d.then], [{ label: 'Start shaping', value: 'start' }, 'the roles write the criteria.'], `${n}, plain ${plain}`);
    }
  }
  const withStory = await partsWith('careStepStop', storied(care(16), STORY), { criteria: true });
  assert.deepEqual([withStory.title, withStory.main.label], ['Your turn: check the story and start', 'Start shaping']);
});

test('slice 12: criteria leaves the Prototype offer, build and Split rows as they are', async () => {
  for (const build of [['prototypeStepStop', offered('build')], ['prototypeStepStop', offered('skip')], ['prototypeStepStop', failed],
    ['prototypeStepStop', built(3)], ['splitStepStop', split()], ['splitStepStop', split({ objections: 2 })], ['splitStepStop', split({ n: 1 })]]) {
    assert.deepEqual(await partsWith(...build, { criteria: true }), await parts(...build, false), build[0]);
  }
  // Fails today: the Start row is the one that must change.
  assert.equal((await partsWith('careStepStop', care(16), { criteria: true })).main.label, 'Start shaping');
});
