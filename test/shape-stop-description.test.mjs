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
  const STEP_WORDS = ['Effort is fixed after Start', 'A requirement can still change later', 'you confirm before the split',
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
