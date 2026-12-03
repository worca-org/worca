// test/pr-follow-ups-body.test.mjs — Shaper small runs, slice 17 (R-po-6, R-sec-2): how shipFeature
// (src/core/shape/ship.mjs) writes the "Follow-ups:" list into a pull request body, and the warning when it could not.
// One mode: in the preamble of the one body. Stacked: only through the refresh of the last PR. A feature without
// follow-ups ships as before, byte for byte. Pure, with recorded fake deps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shipFeature, onePrBody } from '../src/core/shape/ship.mjs';

const pr = (n) => ({ url: `https://github.com/o/r/pull/${n}` });
const slice = (i, prOf = pr(i)) => ({ index: i, title: `Slice ${i}`, pipelineId: `p${i}`, pr: prOf, summary: `Did ${i}.`,
  checklistMd: '' });
const feature = (over = {}) => ({ id: 'feat_1', title: 'Charts', slices: [slice(1), slice(2), slice(3)], ...over });
/** One mode with no slice PR yet. */
const noPr = (over = {}) => feature({ slices: [slice(1, null), slice(2, null)], ...over });

/** Fake deps that record every call; `over` replaces one answer. */
function fake(over = {}) {
  const calls = [];
  const rec = (name, answer) => async (...args) => { calls.push([name, ...args]); return typeof answer === 'function' ? answer(...args) : answer; };
  const answers = {
    commitChangelog: { ok: true }, push: { ok: true }, openOnePr: { ok: true, url: 'https://github.com/o/r/pull/9' },
    adoptOnePr: { ok: true }, markReady: { ok: true }, close: { ok: true }, refreshBody: { ok: true }, ...over,
  };
  const deps = Object.fromEntries(Object.entries(answers).map(([name, answer]) => [name, rec(name, answer)]));
  return { deps, calls, of: (name) => calls.filter((c) => c[0] === name) };
}
const PREAMBLE = "Effort: Balanced · Worca's pick";
const NOTE = 'Translate the emails';
const BLOCK = `Follow-ups:\n- ${NOTE}`;
const NOT_LISTED = (where) => `${where}: follow-ups not listed in its pull request: ${NOTE}`;
const openBody = (f) => f.of('openOnePr')[0][1].body;
/** One mode where the forge answers with the last slice's own open PR (it is adopted). */
const adopting = (adoptOnePr) => fake({ openOnePr: { ok: true, url: pr(2).url, existed: true }, adoptOnePr });
const adoptable = (over = {}) => feature({ slices: [slice(1, null), slice(2)], ...over });

// ── One mode (D5, D7) ───────────────────────────────────────────────────────────
test('R-po-6, R-qa-9: a One body lists the follow-ups after the Effort line, before the first slice', async () => {
  const f = fake();
  const out = await shipFeature({ feature: noPr({ preamble: PREAMBLE, followUps: [NOTE] }), mode: 'one' }, f.deps);
  assert.equal(out.ok, true);
  assert.ok(openBody(f).startsWith(`${PREAMBLE}\n\n${BLOCK}\n\n## Slice 1:`), openBody(f));
  assert.equal(openBody(f).match(/^Follow-ups:$/gm).length, 1);
  assert.deepEqual(out.warnings, [], 'a new pull request carries the body it was opened with');
});

test('a One body with follow-ups and no preamble starts with the list', async () => {
  const f = fake();
  await shipFeature({ feature: noPr({ followUps: [NOTE] }), mode: 'one' }, f.deps);
  assert.ok(openBody(f).startsWith(`${BLOCK}\n\n## Slice 1:`), openBody(f));
});

test('a One body counts the follow-ups against maxBody, so the checklists give way to them', async () => {
  const slices = [1, 2].map((i) => ({ ...slice(i, null), checklistMd: `## Perspective checklist\n\n${'- [x] item\n'.repeat(20)}`.trimEnd() }));
  const head = `${PREAMBLE}\n\n${BLOCK}`;
  const bodyAt = async (maxBody) => {
    const f = fake();
    await shipFeature({ feature: feature({ slices, preamble: PREAMBLE, followUps: [NOTE] }), mode: 'one', maxBody }, f.deps);
    return openBody(f);
  };
  const full = onePrBody(slices).length;
  const fits = await bodyAt(full + head.length + 2);
  assert.ok(fits.startsWith(head) && fits.includes('## Perspective checklist'), 'room for both: every checklist is kept');
  const over = await bodyAt(full + head.length + 1);
  assert.ok(over.startsWith(head), over.slice(0, 120));
  assert.ok(!over.includes('## Perspective checklist'), 'one character short: the checklists are left out');
});

test('R-qa-8: an adopted draft whose body was not written is named in a ship warning', async () => {
  for (const answer of [{ ok: true }, { ok: true, bodyWritten: false }]) {
    const f = adopting(answer);
    const out = await shipFeature({ feature: adoptable({ preamble: PREAMBLE, followUps: [NOTE] }), mode: 'one' }, f.deps);
    assert.equal(out.ok, true, 'the ship itself succeeds');
    assert.ok(f.of('adoptOnePr')[0][1].body.startsWith(`${PREAMBLE}\n\n${BLOCK}\n\n## Slice 1:`), 'the body it was given lists them');
    assert.ok(out.warnings.includes(NOT_LISTED('the one pull request')), JSON.stringify([answer, out.warnings]));
  }
});

test('an adopted draft whose body was written gives no follow-up warning', async () => {
  const f = adopting({ ok: true, bodyWritten: true });
  const out = await shipFeature({ feature: adoptable({ followUps: [NOTE] }), mode: 'one' }, f.deps);
  assert.ok(f.of('adoptOnePr')[0][1].body.startsWith(`${BLOCK}\n\n`), f.of('adoptOnePr')[0][1].body);
  assert.deepEqual(out.warnings, []);
});

test('with no follow-ups an adopted draft whose body was not written warns nothing, as before', async () => {
  const f = adopting({ ok: true });
  const out = await shipFeature({ feature: adoptable({ preamble: PREAMBLE }), mode: 'one' }, f.deps);
  assert.deepEqual(out.warnings, []);
});

// ── Stacked (D6, D7) ────────────────────────────────────────────────────────────
test('R-po-6, R-qa-8: stacked gives the follow-ups to the last PR\'s refresh only; every other call keeps two arguments', async () => {
  const f = fake();
  const out = await shipFeature({ feature: feature({ followUps: [NOTE] }), mode: 'stacked' }, f.deps);
  assert.deepEqual(f.of('refreshBody').map((c) => c.slice(1)),
    [[pr(1).url, 'p1'], [pr(2).url, 'p2'], [pr(3).url, 'p3', [NOTE]]]);
  assert.deepEqual(out.warnings, []);
});

test('the last PR of the stack is the one whose branch ships (headPipelineId)', async () => {
  const f = fake({ refreshBody: (url) => (url === pr(2).url ? null : { ok: true }) });
  const out = await shipFeature({ feature: feature({ followUps: [NOTE] }), mode: 'stacked', headPipelineId: 'p2' }, f.deps);
  assert.deepEqual(f.of('refreshBody').map((c) => c.slice(1)),
    [[pr(1).url, 'p1'], [pr(2).url, 'p2', [NOTE]], [pr(3).url, 'p3']]);
  assert.deepEqual(out.warnings, [NOT_LISTED('slice 2')]);
});

test('R-qa-8: the last PR\'s refresh that returns nothing, fails or throws names the follow-ups in a warning', async () => {
  const answers = { 'returns null': null, 'returns undefined': undefined, 'returns not ok': { ok: false, error: 'boom' },
    throws: () => { throw new Error('boom'); } };
  for (const [name, answer] of Object.entries(answers)) {
    const f = fake({ refreshBody: (url) => {
      if (url !== pr(3).url) return { ok: true };
      return typeof answer === 'function' ? answer() : answer;
    } });
    const out = await shipFeature({ feature: feature({ followUps: [NOTE] }), mode: 'stacked' }, f.deps);
    assert.equal(out.ok, true, name);
    assert.ok(out.warnings.includes(NOT_LISTED('slice 3')), `${name}: ${JSON.stringify(out.warnings)}`);
    assert.equal(out.warnings.filter((w) => w.includes('follow-ups not listed')).length, 1, name);
    // The existing links warning stays for a refresh that throws.
    assert.equal(out.warnings.includes('slice 3: links not refreshed'), name === 'throws', name);
  }
});

test('another slice\'s refresh that returns nothing warns of no follow-up', async () => {
  const f = fake({ refreshBody: (url) => (url === pr(3).url ? { ok: true } : null) });
  const out = await shipFeature({ feature: feature({ followUps: [NOTE] }), mode: 'stacked' }, f.deps);
  assert.deepEqual(f.of('refreshBody').at(-1).slice(1), [pr(3).url, 'p3', [NOTE]]);
  assert.deepEqual(out.warnings, []);
});

// ── No follow-ups: today's bytes (R-qa-12) ──────────────────────────────────────
test('R-qa-12: a feature without follow-ups ships with the same body, the same refresh arguments and the same warnings', async () => {
  for (const extra of [{}, { followUps: [] }, { followUps: null }, { followUps: 'Translate the emails' }]) {
    const label = JSON.stringify(extra);
    const one = fake();
    const outOne = await shipFeature({ feature: noPr(extra), mode: 'one' }, one.deps);
    assert.equal(openBody(one), onePrBody(noPr().slices), label);
    assert.deepEqual(outOne.warnings, [], label);

    const withPreamble = fake();
    await shipFeature({ feature: noPr({ preamble: PREAMBLE, ...extra }), mode: 'one' }, withPreamble.deps);
    assert.equal(openBody(withPreamble), `${PREAMBLE}\n\n${onePrBody(noPr().slices)}`, label);

    // A refresh that answers nothing (an Azure or Bitbucket body) warns nothing without a follow-up.
    const stacked = fake({ refreshBody: null });
    const outStacked = await shipFeature({ feature: feature(extra), mode: 'stacked' }, stacked.deps);
    assert.deepEqual(stacked.of('refreshBody'), [1, 2, 3].map((i) => ['refreshBody', pr(i).url, `p${i}`]), label);
    assert.deepEqual(outStacked, { ok: true, mode: 'stacked', prUrl: null, warnings: [] }, label);
  }
});

test('R-sec-2: a hostile note reaches the one PR body only as escaped plain text', async () => {
  const f = fake();
  await shipFeature({ feature: noPr({ followUps: ['<img src=x onerror=alert(1)>'] }), mode: 'one' }, f.deps);
  const body = openBody(f);
  assert.ok(body.startsWith('Follow-ups:\n- \\<img src\\=x onerror\\=alert\\(1\\)\\>\n\n'), body);
  assert.doesNotMatch(body, /(?<!\\)<img/, 'no unescaped <img');
});
