// test/shape-stop-description.test.mjs — the one shared description of a stop (title, main, Then, other, off reason),
// proven on the plan-check stop: technical and plain wording, the counts, the run title, and which stops it describes.
// The module is imported inside each test, so each behaviour fails on its own until it exists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gateStop, planStop, concernStop } from '../src/shared/shape/run-stops.mjs';
import { verifyStop } from '../src/shared/shape/verifier.mjs';

const load = () => import('../src/shared/shape/stop-description.mjs');
const ROOT = fileURLToPath(new URL('..', import.meta.url));

const THEN = 'the Planner rewrites the plan, then the run builds.';
const TITLE = 'Secrets and the CI send check';
const RUN_TITLE = `Run 3 · ${TITLE}`;
const FAIL = { ok: false, passed: 3, total: 5, items: [{ label: 'Has tests', pass: false, detail: 'no test list' }, { label: 'Has steps', pass: true }] };
const stopFor = (check, run = 3) => planStop({ run, check });
/** The four parts a person reads, as one text per part. */
const parts = (d) => [d.title, d.main.label, d.then, d.other.label];

async function describe(check, opts = {}) {
  const { describeStop } = await load();
  return describeStop(stopFor(check), { check, ...opts });
}

test('R-arch-1: the plan-check stop in the technical wording: title, main, then, other and no off reason', async () => {
  const expected = {
    key: 'plan-check',
    body: null,
    title: 'Your turn: run 3\'s plan failed 2 of 5 checks',
    main: { label: 'Re-plan run 3 for the 2 failed checks', value: 'revise' },
    then: THEN,
    other: { label: 'Build run 3\'s plan as it is', value: 'approve' },
    offReason: null,
  };
  assert.deepEqual(await describe(FAIL), expected, 'no lead: technical');
  assert.deepEqual(await describe(FAIL, { plain: false, runTitle: RUN_TITLE }), expected, 'the run title changes nothing in the technical form');
});

test('R-arch-1: the plan-check stop in the plain wording names the run\'s title, with no run number and no requirement id', async () => {
  const d = await describe(FAIL, { plain: true, runTitle: RUN_TITLE });
  assert.deepEqual(d, {
    key: 'plan-check',
    body: null,
    title: `Your turn: the plan of ${TITLE} failed 2 of 5 checks`,
    main: { label: 'Re-plan it for the 2 failed checks', value: 'revise' },
    then: THEN,
    other: { label: 'Build the plan as it is', value: 'approve' },
    offReason: null,
  });
  for (const part of parts(d)) {
    assert.doesNotMatch(part, /\brun \d/i, part);
    assert.doesNotMatch(part, /R-[a-z]+-\d/, part);
  }
});

test('plain run title: a leading "Run N ·" or "Run N:" and every requirement id are stripped, with their dangling separators', async () => {
  const cases = [
    ['Run 3: Export the project', 'Export the project'],
    ['Export the project', 'Export the project'],
    ['Run 3 · Export · R-po-1', 'Export'],
    ['Run 3 · Export, R-po-1', 'Export'],
    ['Run 3 · R-po-1: Export', 'Export'],
    ['R-po-1, Export', 'Export'],
  ];
  for (const [runTitle, shown] of cases) {
    const d = await describe(FAIL, { plain: true, runTitle });
    assert.equal(d.title, `Your turn: the plan of ${shown} failed 2 of 5 checks`, runTitle);
  }
  const mid = await describe(FAIL, { plain: true, runTitle: 'Run 3 · Fix R-ux-2 copy' });
  assert.doesNotMatch(mid.title, /R-ux-2/);
  assert.match(mid.title, /^Your turn: the plan of Fix\s+copy failed 2 of 5 checks$/);
});

test('plain run title: nothing left reads "the plan of this run"', async () => {
  for (const runTitle of ['Run 3 · R-ux-2', 'Run 3 · R-ux-2, R-po-1', '(untitled)', '', undefined]) {
    const d = await describe(FAIL, { plain: true, runTitle });
    assert.equal(d.title, 'Your turn: the plan of this run failed 2 of 5 checks', String(runTitle));
  }
});

test('one failed check reads "the 1 failed check"; a one-check plan reads "1 of 1 check"', async () => {
  const one = { ok: false, passed: 4, total: 5, items: [] };
  const technical = await describe(one);
  assert.equal(technical.title, 'Your turn: run 3\'s plan failed 1 of 5 checks');
  assert.equal(technical.main.label, 'Re-plan run 3 for the 1 failed check');
  assert.equal((await describe(one, { plain: true, runTitle: RUN_TITLE })).main.label, 'Re-plan it for the 1 failed check');
  const only = { ok: false, passed: 0, total: 1, items: [] };
  assert.equal((await describe(only)).title, 'Your turn: run 3\'s plan failed 1 of 1 check');
  assert.equal((await describe(only, { plain: true, runTitle: RUN_TITLE })).title, `Your turn: the plan of ${TITLE} failed 1 of 1 check`);
});

test('more passed than total never reads a negative failed count', async () => {
  assert.equal((await describe({ ok: false, passed: 6, total: 5, items: [] })).title, 'Your turn: run 3\'s plan failed 0 of 5 checks');
});

test('a 20 000-character run title is bounded before the edge trim: the plain wording stays fast', async () => {
  const runTitle = `Run 3 · ${' ·'.repeat(10000)}x`;
  const t0 = performance.now();
  await describe(FAIL, { plain: true, runTitle });
  assert.ok(performance.now() - t0 < 50, `took ${performance.now() - t0} ms`);
});

test('the counts come from passed and total, never from the number of failing items', async () => {
  const check = { ok: false, passed: 3, total: 5, items: [{ label: 'Has tests', pass: false }] };
  const d = await describe(check);
  assert.equal(d.title, 'Your turn: run 3\'s plan failed 2 of 5 checks');
  assert.equal(d.main.label, 'Re-plan run 3 for the 2 failed checks');
});

test('a plan check that could not run (no check object) gets its own words in both wordings', async () => {
  const { describeStop } = await load();
  const stop = stopFor(null);
  const technical = {
    key: 'plan-check',
    body: null,
    title: 'Your turn: run 3\'s plan check could not run',
    main: { label: 'Re-plan run 3', value: 'revise' },
    then: THEN,
    other: { label: 'Build run 3\'s plan as it is', value: 'approve' },
    offReason: null,
  };
  const plain = {
    key: 'plan-check',
    body: null,
    title: `Your turn: the plan check of ${TITLE} could not run`,
    main: { label: 'Re-plan it', value: 'revise' },
    then: THEN,
    other: { label: 'Build the plan as it is', value: 'approve' },
    offReason: null,
  };
  for (const check of [null, undefined, 'broken']) {
    assert.deepEqual(describeStop(stop, { check }), technical, String(check));
    assert.deepEqual(describeStop(stop, { check, plain: true, runTitle: RUN_TITLE }), plain, String(check));
  }
  assert.equal(describeStop(stop, { check: null, plain: true }).title, 'Your turn: the plan check of this run could not run');
});

test('a check with no counts reads 0 of 0 and does not throw', async () => {
  const d = await describe({});
  assert.equal(d.key, 'plan-check');
  assert.equal(d.title, 'Your turn: run 3\'s plan failed 0 of 0 checks');
});

test('main and other name the options that post today\'s answers', async () => {
  const { describeStop } = await load();
  const stop = stopFor(FAIL);
  for (const plain of [false, true]) {
    const d = describeStop(stop, { check: FAIL, plain, runTitle: RUN_TITLE });
    const payloadOf = (value) => stop.options.find((o) => o.value === value)?.payload;
    const revise = payloadOf(d.main.value);
    assert.deepEqual(Object.keys(revise).sort(), ['decision', 'feedback', 'source']);
    assert.equal(revise.decision, 'revise');
    assert.equal(revise.source, 'check');
    assert.match(revise.feedback, /3 of 5/);
    assert.deepEqual(payloadOf(d.other.value), { decision: 'approve' });
  }
});

test('the plan-check stop is a check stop with no form from any node but the Verifier\'s', async () => {
  const { describeStop } = await load();
  for (const node of ['n_refine', 'n_plan', null]) {
    assert.equal(describeStop(planStop({ run: 3, check: FAIL, node }), { check: FAIL })?.key, 'plan-check', String(node));
  }
  const stop = planStop({ run: 3, check: FAIL, node: 'n_refine' });
  assert.equal(describeStop({ ...stop, node: 'n_verify' }, { check: FAIL }), null, 'the Verifier\'s node');
  assert.equal(describeStop({ ...stop, form: 'gaps' }, { check: FAIL }), null, 'a form');
});

test('each run stop has its describer: gate, requirement, outline and the Implementer\'s concern', async () => {
  const { describeStop } = await load();
  const described = {
    objection: gateStop({ run: 8, issues: [{ severity: 'major', title: 'Token leaks' }], fixCycles: 3, nodeId: 'n_review' }),
    'requirement-keep': planStop({ run: 5, check: FAIL, concern: { title: 'too strict', kind: 'requirement', requirements: ['R-arch-2'] } }),
    outline: planStop({ run: 5, outlineChange: 'The split no longer fits.' }),
    implementer: concernStop({ run: 5, concern: { title: 'Use the DB' }, decidedBefore: true }),
  };
  for (const [key, stop] of Object.entries(described)) assert.equal(describeStop(stop, { check: FAIL })?.key, key, key);
});

test('a stop with no describer gives null: no stop and a text', async () => {
  const { describeStop } = await load();
  const others = {
    none: null,
    missing: undefined,
    text: 'plan-check',
  };
  for (const [name, stop] of Object.entries(others)) assert.equal(describeStop(stop, { check: FAIL }), null, name);
});

test('run 10 (R-arch-7): the Verifier\'s gaps stop and its stopped check are described', async () => {
  const { describeStop } = await load();
  const gaps = verifyStop({ gaps: [{ id: 'R-po-2', why: 'no email' }], round: 1, fixCycles: 2 });
  assert.equal(describeStop(gaps, { check: FAIL })?.key, 'verifier-gaps');
  const { verifierStoppedStop } = await import('../src/shared/shape/verifier.mjs');
  assert.equal(typeof verifierStoppedStop, 'function', 'verifier.mjs exports verifierStoppedStop');
  assert.equal(describeStop(verifierStoppedStop({ state: 'halted' }))?.key, 'verifier-stopped');
});

test('STOP_DESCRIBERS is the registry: a Map of the run stops, the Verifier\'s two, the four steps and Ship, whose plan-check entry matches the stop and describes it', async () => {
  const { STOP_DESCRIBERS } = await load();
  assert.ok(STOP_DESCRIBERS instanceof Map);
  assert.deepEqual([...STOP_DESCRIBERS.keys()].sort(),
    ['held', 'implementer', 'objection', 'outline', 'plan-check', 'prototype', 'requirement-change', 'requirement-keep', 'requirements',
      'ship', 'split', 'start', 'stopped', 'verifier-gaps', 'verifier-stopped']);
  // R-arch-7: the Verifier's two sit between the stopped run and the steps.
  const keys = [...STOP_DESCRIBERS.keys()];
  assert.deepEqual(keys.slice(keys.indexOf('stopped'), keys.indexOf('stopped') + 3), ['stopped', 'verifier-gaps', 'verifier-stopped']);
  assert.ok(keys.indexOf('verifier-stopped') < keys.indexOf('start'), 'before the step rows');
  const entry = STOP_DESCRIBERS.get('plan-check');
  assert.equal(typeof entry.match, 'function');
  assert.equal(typeof entry.describe, 'function');
  assert.ok(entry.match(stopFor(FAIL)));
});

test('the module builds no payload of its own: no decision literal in it', async () => {
  await load();
  for (const file of ['src/shared/shape/stop-description.mjs', 'src/shared/shape/step-stops.mjs', 'src/shared/shape/ship-stops.mjs']) {
    const src = readFileSync(join(ROOT, file), 'utf8');
    assert.doesNotMatch(src, /\bdecision['"]?\s*:/, file);
  }
});

test('R-arch-1: the stop words are written once, in the shared module, and in no file under ui/public', () => {
  const walk = (dir, out = []) => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === 'vendor') continue;
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full, out);
      else if (/\.(mjs|js|html|css)$/.test(name)) out.push(full);
    }
    return out;
  };
  const WORDS = ['s plan failed', 'Re-plan run ', 'Re-plan it for'];
  // The other run stops' phrases, each narrow enough to miss today's words ("keeps the requirement as agreed", "can't be
  // built as outlined", "objects only"). "Resume run", "Re-plan the rest", "Start now", "Keep it", "Change it" and
  // "is held" stay in today's unmarked DOM, so they are not scanned.
  const RUN_STOP_WORDS = [/Your turn: settle/, /settle the clash/, /Keep [^\n'"`]{0,40} as agreed/, /objects in run/, /objects on /,
    /Build [^\n'"`]{0,40}as outlined/, /and re-plan run/, /for this concern/, /goes on and takes in finished work/];
  // Slice 9: the step stops' own phrases, written once, in src/shared/shape/step-stops.mjs.
  const STEP_WORDS = ['fixed after Start', 'A requirement can still change later', 'you confirm before the split',
    'the split follows now. Cannot be undone', 'Design starts a fresh build', 'this version becomes the reference', 'and rebuild its screens',
    'Pause and Stop stay', 'and keep the split', 'the whole task is planned as one run', 'Your turn: plan it as one?'];
  const hits = [];
  for (const file of walk(join(ROOT, 'ui/public'))) {
    const text = readFileSync(file, 'utf8');
    for (const w of [...WORDS, ...STEP_WORDS]) if (text.includes(w)) hits.push(`${relative(ROOT, file).split(sep).join('/')}: ${w}`);
    for (const w of RUN_STOP_WORDS) if (w.test(text)) hits.push(`${relative(ROOT, file).split(sep).join('/')}: ${w.source}`);
  }
  assert.deepEqual(hits, []);
  const shared = readFileSync(join(ROOT, 'src/shared/shape/stop-description.mjs'), 'utf8');
  assert.deepEqual(WORDS.filter((w) => !shared.includes(w)), [], 'the shared module holds the words');
  const steps = readFileSync(join(ROOT, 'src/shared/shape/step-stops.mjs'), 'utf8').replaceAll('\\\'', '\'');
  assert.deepEqual(STEP_WORDS.filter((w) => !steps.includes(w)), [], 'the step module holds the step words');
});

// ── Shaper slice 4 (D4): the sentence of an answered stop, for the feature page's Decisions tab ───────────────────────
/** The facts a requirement stop's record keeps; a "keep" answer is also an approval of the plan, as the engine writes it. */
const keptFacts = (over = {}) => ({ option: 'keep', short: 'keep', ask: 'concern', plan: 'approve', reason: 'requirement',
  ids: ['R-ux-4'], text: 'The 30-second timeout', ...over });
const changedFacts = (over = {}) => keptFacts({ option: 'change', short: 'change', plan: null, ...over });
const sentence = async (facts, opts) => (await load()).stopAnswerSentence(facts, opts);

test('D4: a requirement stop answered keep or change names the requirement\'s text; technical ends with the id', async () => {
  assert.equal(await sentence(keptFacts(), { plain: true }), 'Kept the 30-second timeout');
  assert.equal(await sentence(keptFacts(), { plain: false }), 'Kept the 30-second timeout · R-ux-4');
  assert.equal(await sentence(keptFacts()), 'Kept the 30-second timeout · R-ux-4', 'technical by default');
  assert.equal(await sentence(keptFacts({ ask: 'plan' }), { plain: true }), 'Kept the 30-second timeout', 'asked on the plan approval too');
  assert.equal(await sentence(changedFacts(), { plain: true }), 'Changed the 30-second timeout');
  assert.equal(await sentence(changedFacts(), { plain: false }), 'Changed the 30-second timeout · R-ux-4');
});

test('D4: the requirement\'s text loses its full stop, and its first letter is lowered only before a lowercase one', async () => {
  const kept = (text) => sentence(keptFacts({ text }), { plain: true });
  assert.equal(await kept('The 30-second timeout.'), 'Kept the 30-second timeout');
  assert.equal(await kept('API keys are hashed'), 'Kept API keys are hashed');
  assert.equal(await kept('A signed copy is kept'), 'Kept A signed copy is kept');
});

test('D4: two or more requirements are counted, not quoted', async () => {
  const two = { ids: ['R-ux-4', 'R-ux-5'], text: undefined };
  for (const plain of [true, false]) {
    assert.equal(await sentence(keptFacts(two), { plain }), 'Kept 2 requirements as agreed', String(plain));
    assert.equal(await sentence(changedFacts(two), { plain }), 'Changed 2 requirements', String(plain));
  }
});

test('D4: a stop answer that approved the plan reads "The plan was approved as written"', async () => {
  for (const [short, reason, ask] of [['approved as is', 'check', 'plan'], ['build the plan', 'objection', 'concern']]) {
    assert.equal(await sentence({ short, reason, ask, plan: 'approve', ids: [] }, { plain: true }), 'The plan was approved as written', short);
  }
});

test('D4: without a text the answer\'s short word picks the generic sentence, from a closed frozen map', async () => {
  const { GENERIC_STOP_WORDS } = await load();
  const words = {
    keep: 'Kept a requirement as agreed',
    change: 'Changed a requirement',
    'another cycle': 'Started another review cycle',
    'accepted as is': 'Accepted the review as it is',
    're-plan': 'Sent the plan back to be re-planned',
    'approved as is': 'The plan was approved as written',
    'build the plan': 'The plan was built as it is',
    answered: 'Answered the run\'s question',
  };
  assert.ok(Object.isFrozen(GENERIC_STOP_WORDS));
  assert.deepEqual({ ...GENERIC_STOP_WORDS }, words);
  for (const [short, text] of Object.entries(words)) assert.equal(await sentence({ short }, { plain: true }), text, short);
  assert.equal(await sentence(keptFacts({ text: undefined }), { plain: true }), 'Kept a requirement as agreed', 'a requirement stop with no stored text');
  assert.equal(await sentence({ short: 'something new' }, { plain: true }), words.answered);
  assert.equal(await sentence({ short: 'toString' }, { plain: true }), words.answered, 'only the map\'s own keys');
});

test('D4: null or malformed facts still read as a sentence and never throw', async () => {
  const { stopAnswerSentence } = await load();
  for (const facts of [null, undefined, {}, 'keep', 42, { reason: 'requirement', short: 'keep', ids: 'R-ux-4', text: 7 }]) {
    const s = stopAnswerSentence(facts, { plain: true });
    assert.ok(typeof s === 'string' && s.length > 0, JSON.stringify(facts));
  }
});

test('D4: the id helpers are exported: a stop\'s requirement ids, ids stripped from a text, and the plain run title', async () => {
  const { requirementIds, stripRequirementIds, plainRunTitle } = await load();
  assert.deepEqual(requirementIds({ change: [{ id: 'R-po-1' }, { id: 'R-ux-2' }], head: 'Run 3 · R-qa-9 would have to change' }), ['R-po-1', 'R-ux-2']);
  assert.deepEqual(requirementIds({ head: 'Run 3 · R-po-1, R-ux-2 would have to change' }), ['R-po-1', 'R-ux-2']);
  assert.deepEqual(requirementIds({ head: 'Run 3 · the outline would have to change' }), []);
  assert.equal(stripRequirementIds('R-po-1, R-po-2: People save a chart'), 'People save a chart');
  assert.equal(stripRequirementIds('A gap · R-ux-4'), 'A gap');
  assert.equal(stripRequirementIds('Run 3 · R-ux-4 · Retry'), 'Run 3 · Retry', 'only the ids go: the run prefix stays');
  assert.equal(stripRequirementIds('Keeps R-ux-4 honest'), 'Keeps honest');
  assert.equal(stripRequirementIds('Nothing to strip here'), 'Nothing to strip here');
  assert.equal(plainRunTitle('Run 3 · Export, R-po-1'), 'Export');
  assert.equal(plainRunTitle('(untitled)'), '');
});

// ── Shaper small runs slice 8 (R-po-5, D3, D4): plain run names, and the receipt of a held answer ──────────────────
test('s8 D3: plainRunNames maps each run (position, else index) to its plain title, skipping empty and untitled ones', async () => {
  const { plainRunNames } = await load();
  assert.equal(typeof plainRunNames, 'function', 'stop-description.mjs exports plainRunNames');
  const names = plainRunNames([{ position: 3, title: 'R-po-3 · Retry logic' }, { index: 4, title: 'Run 4 · Auth setup' },
    { position: 5, index: 9, title: 'Export' }, { position: 6, title: '(untitled)' }, { position: 7, title: '' }, { position: 8, title: 'R-ux-1' }, { position: 10 }]);
  assert.ok(names instanceof Map);
  assert.deepEqual([...names], [[3, 'Retry logic'], [4, 'Auth setup'], [5, 'Export']]);
  for (const none of [undefined, null, 'x', {}]) assert.deepEqual([...plainRunNames(none)], [], String(none));
});

/** A requirement stop of run 9 with one proposed text, so the stop holds the requirement's agreed text. */
const HELD_CHANGE = () => concernStop({ run: 9, nodeId: 'n_impl', concern: { kind: 'requirement', title: 'Too short', requirements: ['R-ux-4'],
  proposals: [{ id: 'R-ux-4', from: 'The 30-second timeout.', text: 'A 60-second timeout', landsAs: 'running', landsRun: 9 }] } });
async function receipt(stop, value, opts) {
  const { heldReceiptSentence } = await load();
  assert.equal(typeof heldReceiptSentence, 'function', 'stop-description.mjs exports heldReceiptSentence');
  return heldReceiptSentence(stop, value, opts);
}

test('s8 D4: a held keep reads "Kept …" with the requirement\'s agreed text; plain wording drops the id', async () => {
  assert.equal(await receipt(HELD_CHANGE(), 'keep', { kind: 'plan' }), 'Kept the 30-second timeout · R-ux-4', 'technical by default');
  assert.equal(await receipt(HELD_CHANGE(), 'keep', { plain: true, kind: 'plan' }), 'Kept the 30-second timeout');
  assert.equal(await receipt(HELD_CHANGE(), 'change', { plain: false, kind: 'concern' }), 'Changed the 30-second timeout · R-ux-4');
});

test('s8 D4: a held keep with no stored text reads the generic "Kept a requirement as agreed", never the bare "keep"', async () => {
  const stop = planStop({ run: 5, concern: { kind: 'requirement', title: 'Too strict', requirements: ['R-arch-2'] } });
  assert.equal(await receipt(stop, 'keep', { kind: 'plan' }), 'Kept a requirement as agreed');
});

test('s8 D4: every other held answer reads its full sentence, and none ends in "decided by you"', async () => {
  const gate = gateStop({ run: 8, issues: [{ severity: 'major', title: 'x' }], fixCycles: 3 });
  const check = stopFor(FAIL);
  const objection = concernStop({ run: 3, concern: { title: 'Use the DB' }, decidedBefore: true });
  const rows = [
    [gate, 'another', 'gate', 'Started another review cycle'],
    [gate, 'continue', 'gate', 'Accepted the review as it is'],
    [check, 'revise', 'plan', 'Sent the plan back to be re-planned'],
    [check, 'approve', 'plan', 'The plan was approved as written'],
    [objection, 'revise', 'concern', 'Sent the plan back to be re-planned'],
    [objection, 'approve', 'concern', 'The plan was approved as written'],
  ];
  for (const [stop, value, kind, want] of rows) {
    const got = await receipt(stop, value, { kind });
    assert.equal(got, want, `${stop.reason} ${value}`);
    assert.doesNotMatch(got, /decided by you/);
  }
});

test('s8 D4: a value that is not one of the stop\'s options gives no sentence', async () => {
  const gate = gateStop({ run: 8, issues: [{ severity: 'major', title: 'x' }], fixCycles: 3 });
  for (const value of ['keep', '', null, undefined]) assert.equal(await receipt(gate, value, { kind: 'gate' }), '', String(value));
});

// ── Slice 12 (D3, D5): the change and keep stops and the answer sentences with { criteria: true } ──────────────────────
/** The parts a person reads, without the body (the stop's own text, built on the server). */
const readParts = (d) => ({ title: d.title, main: d.main, then: d.then, other: d.other });
const D12_REQ = { kind: 'requirement', title: 'Members only is too strict', requirements: ['R-arch-2'] };

test('slice 12: the change stop with criteria, plain: "Your turn: change the criterion?" and "the criterion changes now"', async () => {
  const { describeStop } = await load();
  assert.deepEqual(readParts(describeStop(HELD_CHANGE(), { plain: true, criteria: true })), {
    title: 'Your turn: change the criterion?',
    main: { label: 'Change it and re-plan', value: 'change' },
    then: 'the criterion changes now; the run that owns it stops and re-plans. No undo.',
    other: { label: 'Keep it as agreed', value: 'keep' },
  });
  assert.deepEqual(readParts(describeStop(HELD_CHANGE(), { plain: true, criteria: false })), {
    title: 'Your turn: change the requirement?',
    main: { label: 'Change it and re-plan', value: 'change' },
    then: 'the requirement changes now; the run that owns it stops and re-plans. No undo.',
    other: { label: 'Keep it as agreed', value: 'keep' },
  });
  // Technical: the ids name it, so criteria changes nothing.
  assert.deepEqual(describeStop(HELD_CHANGE(), { criteria: true }), describeStop(HELD_CHANGE()));
});

test('slice 12: the keep stop with criteria: "Your turn: keep the criterion or stop this run"; with no id the technical form says "the criterion"', async () => {
  const { describeStop } = await load();
  const stop = planStop({ run: 5, concern: D12_REQ });
  assert.deepEqual(readParts(describeStop(stop, { plain: true, criteria: true })), {
    title: 'Your turn: keep the criterion or stop this run',
    main: { label: 'Keep it and build', value: 'keep' },
    then: 'the run builds the plan as written.',
    other: { label: 'Stop this run so it can change', value: 'change' },
  });
  assert.equal(describeStop(stop, { plain: true }).title, 'Your turn: keep the requirement or stop this run', 'without criteria: today');
  assert.deepEqual(describeStop(stop, { criteria: true }), describeStop(stop), 'technical with an id: unchanged');
  const none = planStop({ run: 5, concern: { ...D12_REQ, requirements: [] } });
  assert.deepEqual(readParts(describeStop(none, { criteria: true })), {
    title: 'Your turn: keep the criterion or stop run 5',
    main: { label: 'Keep the criterion and build run 5', value: 'keep' },
    then: 'run 5 builds the plan as written.',
    other: { label: 'Stop run 5 so the criterion can change', value: 'change' },
  });
  assert.equal(describeStop(none).title, 'Your turn: keep the requirement or stop run 5');
});

test('slice 12: stopAnswerSentence with criteria counts criteria and words the generic keep and change; a stored text is unchanged', async () => {
  const two = { ids: ['R-ux-4', 'R-ux-5'], text: undefined };
  for (const plain of [true, false]) {
    assert.equal(await sentence(keptFacts(two), { plain, criteria: true }), 'Kept 2 criteria as agreed', String(plain));
    assert.equal(await sentence(changedFacts(two), { plain, criteria: true }), 'Changed 2 criteria', String(plain));
    assert.equal(await sentence(keptFacts(two), { plain, criteria: false }), 'Kept 2 requirements as agreed', `${plain}: off`);
  }
  assert.equal(await sentence({ short: 'keep' }, { plain: true, criteria: true }), 'Kept a criterion as agreed');
  assert.equal(await sentence({ short: 'change' }, { plain: true, criteria: true }), 'Changed a criterion');
  assert.equal(await sentence(keptFacts({ text: undefined }), { plain: true, criteria: true }), 'Kept a criterion as agreed', 'no stored text');
  assert.equal(await sentence(keptFacts(), { criteria: true }), 'Kept the 30-second timeout · R-ux-4', 'the stored text is the person\'s');
  for (const short of ['another cycle', 'accepted as is', 're-plan', 'approved as is', 'build the plan', 'answered']) {
    assert.equal(await sentence({ short }, { plain: true, criteria: true }), await sentence({ short }, { plain: true }), short);
  }
  const { GENERIC_STOP_WORDS } = await load();
  assert.equal(GENERIC_STOP_WORDS.keep, 'Kept a requirement as agreed', 'the frozen map keeps today\'s words');
});
