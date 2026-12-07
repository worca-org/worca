// test/shape-small-runs-words.test.mjs — the words "small runs" still in the product. A literal scan over src/ and ui/
// (the pattern of test/ui-ship-words.test.mjs: string literals outside comments) lists every literal holding whitespace
// that says "small runs" or "small-runs". The one named exception is the Labs title; the keys that match a stored
// record's old reason are data (and, with the flag off, the words kept as before); everything else is listed in KNOWN
// until it is reworded, and KNOWN only shrinks. A bare hyphenated token (`small-runs` alone) is not read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { FLAGS } from '../src/shared/flags/registry.mjs';
// A namespace read, so a missing new export (LEGACY_OUTCOME_REASONS) fails only the tests that need it.
import * as PR_AUTO from '../src/shared/pr-auto.mjs';
import { groupShipChoice } from '../ui/public/ship-group-dialog.mjs';
import { requirementStatus } from '../src/shared/shape/req-status.mjs';
import { groupShipLine } from '../ui/public/run-status-card.mjs';
import { groupModel } from '../src/shared/run-model.mjs';
// A namespace read: the carried-run words are new exports.
import * as LEDGER from '../src/shared/shape/ship-ledger.mjs';
import * as VERIFIER from '../src/shared/shape/verifier.mjs';
import { flagRowsHtml } from '../ui/public/flags-view.mjs';
// Namespace reads: slice 16's held and refusal words are new exports.
import * as RUN_STATUS from '../src/shared/shape/run-status.mjs';
import { groupRow, listLine } from '../ui/public/runs-list.mjs';
// Slice 11 (H7): the parse-back readers.
import { parseDecisionLine } from '../src/shared/shape/feature-log.mjs';
import { decisionTabModel } from '../src/shared/shape/decision-rows.mjs';
import { requirementIds, describeStop } from '../src/shared/shape/stop-description.mjs';
import { STOP_DONE_RE } from '../src/shared/shape/run-stops.mjs';

const EXCEPTION = 'Shaper small runs';   // the Labs entry's title
const OLD_REASON = 'small runs ship a PR per run';

const noComments = (s) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).map((l) => l.replace(/\s\/\/.*$/, '')).join('\n');
const literals = (src) => src.match(/'[^'\n]*'|"[^"\n]*"|`[^`]*`/g) || [];
const walkFrom = (root, dir = '') => readdirSync(new URL(`../${root}/${dir}`, import.meta.url), { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? (e.name === 'vendor' ? [] : walkFrom(root, `${dir}${e.name}/`)) : /\.(mjs|js)$/.test(e.name) ? [`${root}/${dir}${e.name}`] : []);
const readRepo = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

/** The literals of `src` (without their quotes) that hold whitespace and say small runs; an `is-small-runs` class token is not words. */
const hits = (src) => literals(noComments(src).replace(/\/\*[\s\S]*?\*\//g, '')).map((lit) => lit.slice(1, -1))
  .filter((text) => /\s/.test(text) && /small[ -]runs/i.test(text.replace(/(^|\s)is-small-runs(?=\s|$)/g, '$1')));
const FOUND = ['src', 'ui'].flatMap((root) => walkFrom(root)).sort()
  .flatMap((file) => hits(readRepo(file)).map((text) => ({ file, text })));

/** Each entry is a literal's file and its first 60 characters. */
const head = ({ file, text }) => ({ file, text: text.slice(0, 60) });
const KNOWN = [];
const byPlace = (a, b) => `${a.file}\n${a.text}`.localeCompare(`${b.file}\n${b.text}`);
const legacyKeys = () => Object.keys(PR_AUTO.LEGACY_OUTCOME_REASONS || {});
/** What of `found` is neither the Labs title nor a legacy record key. */
const leftOver = (found) => {
  const legacy = new Set(legacyKeys());
  return found.filter(({ text }) => text !== EXCEPTION && !legacy.has(text)).map(head);
};
/** The Labs row of `flag` as Settings draws it: the pieces of its text, titles and aria labels that say small runs
 *  once the Labs title itself is taken out. Empty means clean. */
const labsLeaks = (flag) => {
  const markup = flagRowsHtml([{ ...flag, on: false, locked: false, docsUrl: null }]);
  const named = [...markup.matchAll(/\s(?:title|aria-label)="([^"]*)"/g)].map((m) => m[1]);
  return [...markup.split(/<[^>]*>/), ...named].map((piece) => piece.replaceAll(EXCEPTION, ''))
    .filter((piece) => /small[ -]runs/i.test(piece));
};
const labsFlag = () => FLAGS.find((f) => f.key === 'shaperSmallRuns');

test('the scan reads literals, not comments or bare tokens (mutation check)', () => {
  assert.deepEqual(hits("const a = 'small runs ship a PR per run';"), [OLD_REASON]);
  assert.deepEqual(hits('el.title = `a small-runs feature ${x}`;'), ['a small-runs feature ${x}']);
  assert.deepEqual(hits("// a 'small runs' note\n/* 'small runs here' */\nimport x from './small-runs.mjs';\nconst k = 'small-runs';"), []);
  assert.deepEqual(hits("h('div', `ask-card is-${p} is-small-runs`)"), [], 'a class token is not words');
});

test('every small-runs literal is the Labs title, a legacy record key or a known one', () => {
  assert.deepEqual(leftOver(FOUND).sort(byPlace), [...KNOWN].sort(byPlace));
});

// ── R-qa-3: the Labs entry ────────────────────────────────────────────────────────────────────────────────────
const LABS_DESCRIPTION = 'Shaper builds a feature as a chain of runs that each own a few requirements, checked as a whole by a Verifier and shipped as one PR or as stacked PRs. Features with no marker also start from the latest finished work. Off: runs follow the linear chain, and a feature started with it on keeps its card, Care and stacked Ship, but no Verifier check starts.';

test('the Labs entry says small runs only in its title', () => {
  const flag = labsFlag();
  const markup = flagRowsHtml([{ ...flag, on: false, locked: false, docsUrl: null }]);
  assert.ok(markup.includes(`aria-label="${EXCEPTION}"`), 'the switch is named by the title');
  assert.deepEqual(labsLeaks(flag), []);
  assert.doesNotMatch(flag.description, /small[ -]runs/i);
  assert.equal(flag.description, LABS_DESCRIPTION);
});

test('a Labs description that says small runs fails (mutation check)', () => {
  const doctored = 'Shaper builds a feature as small runs.';
  assert.equal(labsLeaks({ ...labsFlag(), description: doctored }).length, 1, 'the rendered row');
  const registry = readRepo('src/shared/flags/registry.mjs');
  const source = registry.replace(/(key: 'shaperSmallRuns',[\s\S]*?description: )("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`[^`]*`)/,
    (all, before) => `${before}'${doctored}'`);
  assert.notEqual(source, registry, 'the description literal was replaced');
  assert.deepEqual(leftOver(hits(source).map((text) => ({ file: 'src/shared/flags/registry.mjs', text }))),
    [{ file: 'src/shared/flags/registry.mjs', text: doctored }]);
});

test('the One reason is gone from every flag-on word; it stays only as the legacy constant the flag-off paths share', () => {
  assert.deepEqual(FOUND.filter(({ text }) => text === OLD_REASON).map(({ file }) => file), ['src/shared/shape/ship-ledger.mjs'],
    'the old reason stays only as the key that maps a stored record');
  assert.deepEqual(legacyKeys(), [OLD_REASON]);
  assert.equal(KNOWN.some(({ text }) => text === OLD_REASON), false);
  const url = 'https://github.com/me/repo/pull/40';
  for (const oneOk of [true, false]) {
    for (const pr of [null, { url, number: 40, state: 'OPEN' }]) {
      const members = [{ position: 1, pr: null }, { position: 2, pr }];
      const { oneOff } = groupShipChoice({ kind: 'feature', members, all: members, smallRuns: true, oneOk });
      // With the flag off, nothing changes for a small-runs feature, wording included (owner direction).
      if (oneOk) assert.doesNotMatch(oneOff, /small[ -]runs/i, `oneOk ${oneOk}, pr ${!!pr}`);
      else assert.equal(oneOff, OLD_REASON, `flag off, pr ${!!pr}: the words as before`);
    }
  }
});

test('the exception is the Labs title', () => {
  assert.equal(FLAGS.find((f) => f.key === 'shaperSmallRuns').title, EXCEPTION);
  assert.deepEqual(FOUND.filter(({ text }) => text === EXCEPTION).map(({ file }) => file), ['src/shared/flags/registry.mjs']);
});

test('the Labs description says a feature ships as one PR or as stacked PRs, and keeps what Off does', () => {
  const { description } = FLAGS.find((f) => f.key === 'shaperSmallRuns');
  assert.ok(description.includes('shipped as one PR or as stacked PRs'), description);
  assert.doesNotMatch(description, /shipped as one stacked PR per run/);
  assert.ok(description.includes('stacked Ship'), 'with the flag off, Ship stays stacked');
});

test('the carried-run and not-counted words say no small runs', () => {
  const url = (n) => `https://github.com/me/repo/pull/${n}`;
  const open = (n) => ({ url: url(n), number: n, state: 'OPEN' });
  const words = [
    LEDGER.carriedLine({ index: 2, by: 3, pr: open(40) }),
    LEDGER.carriedLine({ index: 2, by: 3, pr: { url: 'created:2', state: 'OPEN' } }),
    LEDGER.carriedLine({ index: 2, by: 3, pr: null }),
    LEDGER.keptOpenNote([{ index: 2, pr: open(40) }]),
    LEDGER.keptOpenNote([{ index: 2, pr: open(40) }, { index: 4, pr: open(41) }]),
  ];
  assert.ok(words.every((w) => typeof w === 'string' && /\s/.test(w)), JSON.stringify(words));
  assert.deepEqual(words.flatMap((w) => hits(JSON.stringify(w))), []);
});

// ── Slice 7 (D15): confirm in place's new texts ───────────────────────────────────────────────────────────────
test('s7: the confirm-in-place texts say no small runs', () => {
  assert.equal(typeof LEDGER.confirmHold, 'function', 'ship-ledger exports confirmHold');
  const ledger = LEDGER.shipLedger({ agreed: [{ id: 'R-ux-2', text: 'x' }], kinds: [{ id: 'R-ux-2', kind: 'confirmed', role: 'design' }], runs: [] });
  const done = { status: 'done', endReached: true };
  const model = groupModel({ kind: 'feature', title: 'F', members: [done, { status: 'running' }] });
  const line = groupShipLine({ kind: 'chain', groupKind: 'feature', model, members: model.members.map((m, i) => ({ position: i + 1, model: m })) }, { hasChat: false });
  const url = (n) => `https://github.com/me/repo/pull/${n}`;
  const refusal = literals(readRepo('src/core/shape/verifier.mjs')).filter((l) => l.includes('Ship stopped'));
  assert.equal(refusal.length, 1, 'the Verifier\'s Ship refusal');
  assert.match(refusal[0], /Resume on the feature page/);
  const words = [requirementStatus(ledger.confirmed[0]).text, ledger.reason, LEDGER.confirmHold(ledger), line,
    LEDGER.keptOpenNote([{ index: 2, pr: { url: url(40), number: 40, state: 'OPEN' } }]), ...refusal];
  assert.ok(words.every((w) => typeof w === 'string' && /\s/.test(w)), JSON.stringify(words));
  assert.ok(line.endsWith('on this page.'), line);
  assert.deepEqual(words.flatMap((w) => hits(JSON.stringify(w))), []);
});

test('s7: no waiting row reads confirmed by a person', () => {
  for (const role of ['Product', 'Design', 'Engineering', 'QA', 'Security', 'Compliance']) {
    const row = requirementStatus({ id: 'R-x-1', roleLabel: role, state: 'waiting', mark: null, reason: null });
    assert.doesNotMatch(`${row.word} ${row.text}`, /confirmed by a person/, role);
    assert.equal(row.text, `waiting for you to confirm · ${role}`);
  }
});

/** The files whose literals may still say `confirmed by a person`: the coverage rule's words (a requirement's kind),
 *  the one-card proposal, the flag-off Ship card note (noteOf's fallback) and the ledger row's owner key. */
const SAYS_BY_A_PERSON = ['src/shared/shape/feature-record.mjs', 'src/shared/shape/req-status.mjs', 'src/shared/shape/slices.mjs',
  'ui/public/shape/proposal.mjs', 'ui/public/shape/ship-card.mjs'];
test('s7: confirmed by a person stays only in the rule words, the owner key and the flag-off fallback', () => {
  const said = ['src', 'ui'].flatMap((root) => walkFrom(root)).sort().flatMap((file) =>
    literals(noComments(readRepo(file)).replace(/\/\*[\s\S]*?\*\//g, '')).filter((l) => /confirmed by a person/i.test(l)).map((text) => ({ file, text })));
  assert.deepEqual(said.filter(({ file }) => !SAYS_BY_A_PERSON.includes(file)), []);
  // In the status function it is only the row's owner key, never words a waiting row shows.
  assert.deepEqual(said.filter(({ file }) => file === 'src/shared/shape/req-status.mjs').map(({ text }) => text.slice(1, -1))
    .filter((t) => t !== 'confirmed by a person'), []);
});

// ── Slice 8 (D15): the Verifier gate's new texts ──────────────────────────────────────────────────────────────
test('s8: the gap gate\'s texts say no small runs', () => {
  assert.ok(Array.isArray(VERIFIER.GAP_ANSWERS), 'verifier.mjs exports GAP_ANSWERS');
  assert.equal(typeof LEDGER.shippedGapLine, 'function', 'ship-ledger exports shippedGapLine');
  const gaps = [{ id: 'R-po-2', why: 'x' }, { id: 'R-ux-1', why: 'y' }];
  const texts = { 'R-po-2': 'People export', 'R-ux-1': 'The list is dense' };
  const stops = [1, 2].map((round) => VERIFIER.verifyStop({ gaps, round, fixCycles: 2, texts }));
  const decide = (...answers) => ({ decision: 'answer', answers });
  const FIX = { id: 'R-ux-1', answer: 'fix' };
  const refusals = [
    { decision: 'another' }, decide(), decide({ id: 'R-x-1', answer: 'fix' }),
    decide({ id: 'R-po-2', answer: 'ship' }, FIX), decide({ id: 'R-po-2', answer: 'change', text: '' }, FIX),
    decide({ id: 'R-po-2', answer: 'change', text: 'People export' }, FIX),
  ].map((raw) => VERIFIER.verifyGateAnswer(stops[0], raw).error);
  const words = [...VERIFIER.GAP_ANSWERS.flatMap((a) => [a.label, a.sub]), ...stops.flatMap((s) => [s.head, s.text, ...s.options.flatMap((o) => [o.label, o.sub])]),
    ...refusals, LEDGER.shippedGapLine({ id: 'R-po-2', reason: 'covered by a later feature' }), LEDGER.shippedGapLine({ id: 'R-po-2' })];
  assert.ok(words.every((w) => typeof w === 'string' && /\s/.test(w)), JSON.stringify(words));
  assert.deepEqual(words.flatMap((w) => hits(JSON.stringify(w))), []);
});

// ── Slice 16 (R-qa-4): the held, refusal and cannot-start texts ───────────────────────────────────────────────
test('s16: the held and refusal texts say no small runs', () => {
  for (const name of ['resumeWhy', 'resumeNote', 'heldResumeNote', 'heldResumeTitle']) {
    assert.equal(typeof RUN_STATUS[name], 'function', `run-status.mjs exports ${name}`);
  }
  const replies = [
    { ok: true, held: true, after: 3, saving: true }, { ok: true, held: true, after: 3 },
    { code: 'TAKE_IN_REFUSED', error: 'runs 2 and 3 clash in a.mjs' }, { error: 'total cost limit reached' },
  ];
  const cannot = RUN_STATUS.runStatus({ slice: { index: 4, state: 'planned', cannotStart: { run: 3, reason: 'was canceled' } } }).word;
  const refused = RUN_STATUS.runStatus({ slice: { index: 4, state: 'paused', resumeRefused: { code: null, error: 'total cost limit reached' } } }).word;
  const line = (three) => {
    const member = (position, status, slice = {}) => ({ position, title: `Slice ${position}`, pipelineId: `p${position}`, kind: 'hist',
      run: { status }, slice: { index: position, state: status, ...slice } });
    const row = groupRow({ id: 'f', groupKind: 'feature', title: 'Four runs', smallRuns: true,
      members: [member(1, 'done'), member(2, 'done'), member(3, three), member(4, 'paused', { heldResume: { after: 3 } })] });
    return [listLine(row, { section: 'needs' }), row.model.line];
  };
  const words = [...replies.map((r) => RUN_STATUS.resumeWhy(r)),
    ...replies.flatMap((r) => { const n = RUN_STATUS.resumeNote(r, r.held ? 200 : 409); return [n.title === 'Waiting' ? n.detail : n.title, n.detail]; }),
    RUN_STATUS.resumeLabel(null, { heldAfter: 3 }), RUN_STATUS.heldResumeNote(3), RUN_STATUS.heldResumeTitle(3), cannot, refused,
    ...line('done'), ...line('running')];
  assert.ok(words.every((w) => typeof w === 'string' && /\s/.test(w)), JSON.stringify(words));
  assert.deepEqual(words.flatMap((w) => hits(JSON.stringify(w))), []);
});


// ── Slice 11 (H7, R-arch-4): readers accept both words; stored old sentences show in the new words ─────────────
// The words module is imported inside each test, so only these tests fail while it is missing.
const storedWords = () => import('../src/shared/shape/stored-words.mjs');
/** A marked feature as the page holds it, with the record the server sends while the flag is on. */
const markedFeature = (history, over = {}) => ({ id: 'f1', title: 'Billing', status: 'active', total: 1, done: 0,
  slices: [{ index: 1, title: 'Store tags', goal: 'Tags are stored', pipelineId: 'p1' }],
  care: { position: 'balanced', chosenBy: 'default', worcaPick: 'balanced' }, log: [], history,
  ship: { ready: false, mode: null, smallRuns: { owned: [], confirmed: [], care: { line: "Effort: Balanced · Worca's pick" } } },
  ...over });
const recorded = (key, source, text, over = {}) => ({ key, run: 1, at: '2026-11-28T10:00:00.000Z', kind: 'decision', by: 'you', source, text, ...over });
const GAP = (what) => recorded('v', 'verifier', `Verifier: ${what} · decided by you`, { run: null, facts: { round: 1 } });
/** Every row of the Decisions tab of a marked feature holding `history`, the fold's included. */
const tabRows = (history, over) => {
  const m = decisionTabModel(markedFeature(history, over));
  return [...m.groups.flatMap((g) => g.lines), ...(m.fold ? m.fold.lines : [])];
};
const tabRow = (history, key, over) => tabRows(history, over).find((l) => l.key === key);
const requirementStopFixture = (text, head) => ({ reason: 'requirement', run: 3, node: null, pick: 'keep', head, text,
  findingsLine: 'Retries', options: [{ value: 'keep', short: 'keep', payload: { decision: 'approve' } },
    { value: 'change', short: 'change', payload: { decision: 'stop' } }] });

test('s11: a stored stop sentence reads in the new words, and the saved line is byte-unchanged', async () => {
  const { rewordStored } = await storedWords();
  const stop = requirementStopFixture('a requirement would have to change', 'Run 3 · R-ux-4 would have to change');
  const saved = JSON.stringify(stop);
  assert.equal(rewordStored(stop.text), 'a criterion would have to change');
  assert.equal(JSON.stringify(stop), saved, 'the stored stop is not changed');
  assert.deepEqual(requirementIds(stop), ['R-ux-4']);
  const [old, now] = ['requirement', 'criterion'].map((word) => requirementStopFixture(`a ${word} would have to change`,
    `Run 3 · ${word} R-ux-4 would have to change`));
  assert.deepEqual(requirementIds(old), requirementIds(now));
  assert.deepEqual(requirementIds(now), ['R-ux-4']);
});

test('s11: drawing a saved Verifier line shows the new words, and the saved line byte-unchanged', async () => {
  await storedWords();
  for (const [stored, drawn] of [['1 fix run · 1 changed requirement', '1 fix run, 1 changed criterion'],
    ['2 changed requirements · 1 ships with a gap', '2 changed criteria, 1 ships with a gap']]) {
    const f = markedFeature([GAP(stored)]);
    const saved = JSON.stringify(f);
    const row = decisionTabModel(f).groups.flatMap((g) => g.lines).find((l) => l.key === 'v');
    assert.equal(row.text, `The Verifier's gaps were answered in round 1: ${drawn}`);
    assert.ok(row.tip.startsWith(row.text), row.tip);
    assert.equal(JSON.stringify(f), saved, 'drawing changes no saved line');
  }
});

test('s11: every parse-back reader returns the same result for old and new words', async () => {
  const { rewordStored, stripPickCount, isRequirementsAgreed, NEW_WORDS, STORED_PATTERNS } = await storedWords();
  const stopHead = (head) => requirementIds({ head });
  const stopRow = (short) => tabRows([{ key: 's', run: 1, text: `Run 1: ${short} · decided by you` }]);
  /** [reader, old input, new input, the closed-list pattern the row covers (or null)] */
  const table = [
    ['parseDecisionLine, the approval line', parseDecisionLine, 'Requirements approval **approve** by ann.', `${NEW_WORDS.approval} **approve** by ann.`],
    ['parseDecisionLine, the Away line', parseDecisionLine, 'Requirements approval **approve** by night-mode.', `${NEW_WORDS.approval} **approve** by night-mode.`],
    ['the Decisions row of an older approval line', (text) => tabRows([{ key: 'a', run: 1, text }]),
      'Requirements approval **approve** by ann.', `${NEW_WORDS.approval} **approve** by ann.`],
    ['stripPickCount, the Lean reason', stripPickCount, 'Worca picks Lean: about 4 requirements in one part (the server), no screen',
      `Worca picks Lean: about 4 ${NEW_WORDS.many} in one part (the server), no screen`],
    ['stripPickCount, the Lean reason for one', stripPickCount, 'Worca picks Lean: about 1 requirements, nothing sensitive, no screen',
      `Worca picks Lean: about 1 ${NEW_WORDS.one}, nothing sensitive, no screen`],
    ['stripPickCount, the Balanced reason', stripPickCount, 'Worca picks Balanced: it touches nothing sensitive, about 16 requirements',
      `Worca picks Balanced: it touches nothing sensitive, about 16 ${NEW_WORDS.many}`],
    ['isRequirementsAgreed', isRequirementsAgreed, 'Requirements agreed', NEW_WORDS.agreed],
    ['the Decisions Verifier row, one', (what) => tabRows([GAP(what)]), '1 fix run · 1 changed requirement',
      `1 fix run · 1 changed ${NEW_WORDS.one}`, 'gap-changed'],
    ['the Decisions Verifier row, two', (what) => tabRows([GAP(what)]), '2 changed requirements', `2 changed ${NEW_WORDS.many}`, 'gap-changed'],
    ['rewordStored, a changed count', rewordStored, '2 changed requirements', `2 changed ${NEW_WORDS.many}`, 'gap-changed'],
    ['rewordStored, the stop sentence', rewordStored, 'a requirement would have to change', `a ${NEW_WORDS.one} would have to change`,
      'stop-would-change'],
    ['rewordStored, the Prototype skip line', rewordStored, 'Prototype skipped · no screen requirements',
      'Prototype skipped · no criteria with a screen', 'proto-skip-no-screens'],
    ['requirementIds, the stop head', stopHead, 'Run 3 · requirement R-ux-4 would have to change', `Run 3 · ${NEW_WORDS.one} R-ux-4 would have to change`],
    ['STOP_DONE_RE', (line) => STOP_DONE_RE.test(line), 'Run 3: keep the requirement · decided by you', `Run 3: keep the ${NEW_WORDS.one} · decided by you`],
    ['the Decisions row of an older stop line', stopRow, 'keep the requirement', `keep the ${NEW_WORDS.one}`],
  ];
  for (const [name, read, old, now] of table) {
    assert.notEqual(old, now, `${name}: the two inputs differ`);
    const was = read(old);
    // A reader that reads neither wording would pass the comparison below, so the old one must read something.
    assert.ok(was !== null && was !== undefined && was !== false && was.length !== 0, `${name}: reads the old words`);
    assert.deepEqual(read(now), was, name);
  }
  assert.deepEqual(STORED_PATTERNS.map((p) => p.id).sort(), [...new Set(table.map((r) => r[4]).filter(Boolean))].sort(),
    'every pattern of the closed list has a row here');
});

test('s11: person and model text drawn unchanged, a criterion, a finding and a note that say requirement', async () => {
  const { rewordStored } = await storedWords();
  const keep = (key, text) => recorded(key, 'stop', 'Run 1: keep · decided by you', { facts: { option: 'keep', short: 'keep',
    ask: 'concern', plan: 'approve', reason: 'requirement', ids: ['R-ux-4'], text } });
  const history = [
    keep('criterion', 'Keep the requirement on retries'),
    // A person's words that equal a closed-list sentence: only the app's own Verifier line is re-worded.
    keep('same-as-gap', '1 changed requirement'),
    keep('same-as-stop', 'a requirement would have to change'),
    recorded('note', 'note', 'Note: the requirement wording is unclear · decided by you', { run: null }),
    recorded('plan', 'plan', 'Plan approval **approve** by ann.', { rounds: 1, facts: { decision: 'approve' } }),
  ];
  const slices = [{ index: 1, title: 'Store the requirement', goal: 'Meet 1 changed requirement', pipelineId: 'p1' }];
  const f = markedFeature(history, { slices });
  const saved = JSON.stringify(f);
  const model = decisionTabModel(f, { runTitleOf: () => slices[0].title });
  const row = (key) => model.groups.flatMap((g) => g.lines).find((l) => l.key === key);
  assert.equal(row('criterion').text, 'Kept keep the requirement on retries · R-ux-4');
  assert.equal(row('same-as-gap').text, 'Kept 1 changed requirement · R-ux-4');
  assert.equal(row('same-as-stop').text, 'Kept a requirement would have to change · R-ux-4');
  assert.equal(row('note').text, 'Note: the requirement wording is unclear');
  assert.deepEqual(row('plan').detail, ['Goal: Meet 1 changed requirement']);
  assert.equal(row('plan').runLabel, 'Run 1 · Store the requirement');
  assert.equal(JSON.stringify(f), saved, 'no saved record is changed');

  const stop = { ...requirementStopFixture('A reviewer wants an agreed requirement changed: Retries.', 'Run 3 · R-ux-4 would have to change'),
    findingsLine: '1 requirement is unclear' };
  const stored = JSON.stringify(stop);
  assert.equal(describeStop(stop).body, 'A reviewer wants an agreed requirement changed: Retries.');
  assert.equal(rewordStored(stop.text), stop.text, 'live stop text is not on the closed list');
  assert.equal(rewordStored(stop.findingsLine), '1 requirement is unclear');
  assert.equal(JSON.stringify(stop), stored);
});

// ── Slice 12 (H1-H6, T2): a marked feature with the flag on names the Shaper's items "Story criteria" ─────────────
// Every module is imported inside its test, so a missing or failing one fails only these tests.
const H6_TIP = 'Story criteria: what must be true for this story to be done.';
/** Runs `fn(doc)` on a fresh document whose <html> carries `flags`. It is also the page's document while `fn` runs
 *  (stepChip and stepTitle read the page's), then the earlier global is put back and the window closed. */
async function onPage(flags, fn) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM(`<!doctype html><html data-flags="${flags}"><body></body></html>`, { pretendToBeVisual: true });
  const had = Object.hasOwn(globalThis, 'document');
  const prev = globalThis.document;
  globalThis.document = dom.window.document;
  try { return await fn(dom.window.document); } finally {
    if (had) globalThis.document = prev; else delete globalThis.document;
    dom.window.close();
  }
}
/** The feature page of a marked feature in the feature layout, as app.js paints it (test/ui-shape-overview-card.test.mjs). */
async function markedPage(doc, tab = 'requirements') {
  const { buildGroupPage, paintGroupPage } = await import('../ui/public/group-page.mjs');
  const { rowOf, featureOf } = await import('./helpers/shape-overview-card.mjs');
  const root = buildGroupPage(doc);
  doc.body.append(root);
  const runs = ['done', 'done', 'done', 'working', 'scheduled'];
  const row = Object.assign(rowOf(runs), { smallRuns: true });
  paintGroupPage(root, { row, project: 'acme', tab, overview: true, logs: true, requirements: true, feature: featureOf({ runs }) },
    { onAction() {}, onTab() {}, mountQuestion() {}, mountOverview() {}, mountDecisions() {}, mountRequirements: () => null, logsHref: (mb) => mb.href || '#' });
  return root;
}
/** A step card's deps as the anatomy harness gives them (test/ui-shape-step-stops-anatomy.test.mjs). */
const stepDeps = (doc, over = {}) => ({ doc, run: {}, extras: true, fetchPlan: async () => null, title: 'the host\'s own title', describe: true,
  plain: false, submit: async () => true, confirm: async () => true, ...over });
const careStartPq = () => ({ id: 'care-1', kind: 'care', care: {
  size: 'large', facts: { touches: ['payments'], requirements: 16, subsystems: [], screens: false, size: 'large' },
  pick: { position: 'thorough', reason: 'Worca picks Thorough: it touches payments' },
  positions: Object.fromEntries(['lean', 'balanced', 'thorough'].map((p) => [p, { description: `${p} does`, estimate: { costUsd: 18, minutes: 10, perRun: 18 } }])),
  estimateCap: null,
  history: Object.fromEntries(['lean', 'balanced', 'thorough'].map((p) => [p, { enough: false, features: 0, line: `${p}: not enough history yet` }])),
  names: { everyday: 'Sonnet', strong: 'Opus', second: 'GPT' }, modelsLine: null } });
const requirementsPq = () => ({ id: 'q-req-1', kind: 'plan', nodeId: 'requirements', executionId: 'e1',
  plan: { file: '/x/requirements.md', round: 1, revisable: true, nodeId: 'requirements', smallRuns: true, roleNode: 'n_reqroles', decisions: [], lead: 'architect',
    criteria: { ok: true, passed: 2, total: 2, criteria: [{ id: 'R-po-1', text: 'A person can export' }, { id: 'R-arch-1', text: 'It reads stored runs' }],
      items: [{ id: 'R-po-1', label: 'R-po-1 · A person can export', pass: true, example: 'case' }, { id: 'R-arch-1', label: 'R-arch-1 · It reads stored runs', pass: true, example: 'case' }] } } });
/** 16 of 29 met, 1 gap at the end, no change after ship, Worca's pick: the line written out in full (H9). */
const CARE = { position: 'balanced', chosenBy: 'default', worcaPick: 'balanced' };
const FIGURES = { gapsAtEnd: 1, changesAfterShip: 0 };
const SIXTEEN_OF_29 = { met: 16, total: 29 };
const EFFORT_LINE = "Effort: Balanced · Worca's pick · 16 of 29 built criteria met · 1 gap found at the end · 0 changes after ship so far";

test('s12 (H5): the marked feature\'s tab data-tab="requirements" reads "Story criteria"; the tab id stays', async () => {
  await onPage('shaperSmallRuns', async (doc) => {
    const root = await markedPage(doc);
    const tab = root.querySelector('.gpage-tabs .rd-tab[data-tab="requirements"]');
    assert.ok(tab, 'the tab is drawn');
    assert.equal(tab.textContent, 'Story criteria');
    assert.equal(tab.getAttribute('aria-selected'), 'true');
  });
});

test('s12 (H9): the Effort outcome for 16 met of 29 is the whole line, on the ledger and on the shipped Ship card', async () => {
  const { careOutcome } = await import('../src/shared/shape/ship-ledger.mjs');
  const care = careOutcome(CARE, FIGURES, SIXTEEN_OF_29, { effort: true, criteria: true });
  assert.equal(care.line, EFFORT_LINE);
  assert.ok(care.line.includes('16 of 29 built criteria met'), care.line);
  // Without `criteria` the line is today's (R-arch-8).
  assert.equal(careOutcome(CARE, FIGURES, SIXTEEN_OF_29, { effort: true }).line, EFFORT_LINE.replace('built criteria met', 'built requirements met'));
  await onPage('shaperSmallRuns', async (doc) => {
    const { renderShipCard } = await import('../ui/public/shape/ship-card.mjs');
    const sr = { confirmed: [], owned: [{ id: 'R-po-1', text: 'People see it', run: 1, status: 'holds' }], waiting: [], blocked: false, reason: null,
      met: SIXTEEN_OF_29, care, base: 'dev', order: [{ index: 1, pipelineId: 'p1', title: 'Pin charts', pr: { number: 11, url: 'https://x/pull/11' }, onto: null }] };
    const el = renderShipCard(doc, { phase: 'applied', featureId: 'feat_s12', title: 'Charts', runs: 1, smallRuns: sr, result: { mode: 'stacked' } }, {});
    doc.body.append(el);
    const rows = el.querySelectorAll('.rd-kv-row[data-fact="care"]');
    assert.equal(rows.length, 1);
    const [k, v] = ['.rd-kv-k', '.rd-kv-v'].map((s) => rows[0].querySelector(s).textContent);
    assert.equal(`${k}: ${v}`, EFFORT_LINE);
  });
});

test('s12 (H3): the Start card\'s main button reads "Start shaping"', async () => {
  await onPage('shaperSmallRuns design', async (doc) => {
    const { renderCareStart } = await import('../ui/public/shape/proposal.mjs');
    const { _resetAnswerer } = await import('../ui/public/answerer.mjs');
    try {
      const panel = doc.body.appendChild(doc.createElement('div'));
      panel.className = 'qpanel';
      renderCareStart(doc, careStartPq(), { ...stepDeps(doc), chip: 'Start' }).render(panel);
      const shown = [...panel.querySelectorAll('.stopa-actions button')].filter((b) => !b.closest('[hidden]'));
      assert.deepEqual(shown.map((b) => b.textContent), ['Start shaping']);
      assert.equal(panel.querySelector('.stopa-main').textContent, 'Start shaping');
    } finally { _resetAnswerer(); }
  });
});

test('s12 (H6): the Requirements step\'s chip reads "Story criteria" with the tip as title and aria-description', async () => {
  await onPage('shaperSmallRuns design', async (doc) => {
    const { renderPlanBody } = await import('../ui/public/shape/plan-body.mjs');
    const { stepChip, stepTitle } = await import('../ui/public/shape/step-card.mjs');
    const pq = requirementsPq();
    const panel = doc.body.appendChild(doc.createElement('div'));
    panel.className = 'qpanel';
    // As app.js stepDeps hands it over: the chip and title from the step card's own functions.
    renderPlanBody(panel, pq, { ...stepDeps(doc, { title: stepTitle(pq, '') }), chip: stepChip(pq, {}) });
    const chip = panel.querySelector('.step-head .ask-mcard-kind');
    assert.ok(chip, 'the step head draws a chip');
    assert.equal(chip.textContent, 'Story criteria');
    assert.equal(chip.getAttribute('title'), H6_TIP);
    assert.equal(chip.getAttribute('aria-description'), H6_TIP);
    assert.equal(chip.hasAttribute('tabindex'), false, 'the tip adds no tab stop');
  });
});

test('s12 (H6): the Overview card\'s "Story criteria" label carries the tip as title and aria-description', async () => {
  await onPage('shaperSmallRuns', async (doc) => {
    const root = await markedPage(doc, 'runs');
    const label = root.querySelector('.gpage-card > .gpage-labels > .rd-kv-row[data-fact="requirements"] > .rd-kv-k');
    assert.ok(label, 'the label row is drawn');
    assert.equal(label.textContent, 'Story criteria');
    assert.equal(label.getAttribute('title'), H6_TIP);
    assert.equal(label.getAttribute('aria-description'), H6_TIP);
  });
});

test('s12 (R-arch-7): flag off, the same marked page and cards keep today\'s words', async () => {
  await onPage('', async (doc) => {
    const root = await markedPage(doc);
    assert.equal(root.querySelector('.gpage-tabs .rd-tab[data-tab="requirements"]').textContent, 'Requirements');
    const label = root.querySelector('.gpage-card > .gpage-labels > .rd-kv-row[data-fact="requirements"] > .rd-kv-k');
    assert.equal(label.textContent, 'Requirements');
    assert.equal(label.hasAttribute('aria-description'), false);
    const { stepChip } = await import('../ui/public/shape/step-card.mjs');
    assert.equal(stepChip(requirementsPq(), {}), 'Requirements');
  });
});

// ── R-ux-1's example: the tab "Story criteria", a row saying 16 of 29 met, and the Requirements page unchanged ────────
test('R-ux-1 example: the tab reads "Story criteria", a row under it reads 16 of 29 met, and the Requirements page still says "acceptance criteria"', async () => {
  const { careOutcome } = await import('../src/shared/shape/ship-ledger.mjs');
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<!doctype html><html data-flags="shaperSmallRuns"><body></body></html>', { url: 'http://localhost/#requirements', pretendToBeVisual: true });
  const names = ['window', 'document', 'location', 'Event', 'HTMLElement', 'navigator', 'fetch'];
  const had = new Map(names.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  const set = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  const routes = {
    'GET /api/requirements/4': { turns: [], feature: { seq: 4, id: 'FEAT-4', scopeType: 'project', scopeKey: 'shop-1', title: 'Cancel order', status: 'your_turn',
      rounds: 1, costUsd: 0, busy: false, orientation: { summary: 'Orders have a status.', files: [], skipped: null },
      spec: { goal: { text: 'Cancel', measure: '' }, actors: [], flow: [], edgeCases: [], rules: [], outOfScope: [],
        criteria: [{ id: 'R-po-1', text: 'Cancel while unpaid' }], assumptions: [], openQuestions: [], edited: {} },
      pending: null, lastError: null, state: 'your_turn', readiness: { ok: false, passed: 0, total: 0, checks: [], overridable: false },
      starts: [], unaskedRejections: [], changedSinceStart: [] } },
    'GET /api/projects': { projects: [{ key: 'shop-1', name: 'shop' }] },
    'GET /api/workspaces': { workspaces: [] },
  };
  try {
    for (const k of ['window', 'document', 'location', 'Event', 'HTMLElement']) set(k, k === 'window' ? dom.window : dom.window[k]);
    set('navigator', { clipboard: { writeText: async () => {} } });
    set('fetch', async (url, opts = {}) => {
      const body = routes[`${opts.method || 'GET'} ${url}`];
      return { ok: body !== undefined, status: body === undefined ? 404 : 200, json: async () => body ?? { error: 'not found' }, text: async () => '' };
    });
    const doc = dom.window.document;
    // The Requirements page, with the Shaper's flag on: its own items keep their name.
    const { createRequirementsView } = await import('../ui/public/requirements-view.mjs');
    const host = doc.body.appendChild(doc.createElement('div'));
    const view = createRequirementsView({ host, subEl: doc.createElement('div'), msgEl: doc.createElement('p'), deps: { route() {}, openRun() {} } });
    await view.show('feature/4?tab=criteria');
    assert.equal(host.querySelector('[data-section="criteria"] h4')?.textContent, 'Acceptance criteria');
    assert.doesNotMatch(host.textContent, /story criteria/i);
    // The Shaper's feature page and its row.
    const page = await markedPage(doc);
    assert.equal(page.querySelector('.gpage-tabs .rd-tab[data-tab="requirements"]').textContent, 'Story criteria');
    assert.match(careOutcome(CARE, FIGURES, SIXTEEN_OF_29, { effort: true, criteria: true }).line, /· 16 of 29 built criteria met ·/);
  } finally {
    for (const [k, d] of had) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
    dom.window.close();
  }
});

// ── R-arch-6: one source of the new words ─────────────────────────────────────────────────────────────────────────────
test('R-arch-6: "Start shaping" and the H6 tooltip are written once, in stored-words.mjs, and read from there', () => {
  const files = ['src', 'ui/public'].flatMap((root) => walkFrom(root));
  for (const words of ['Start shaping', 'Story criteria: what must']) {
    const at = files.flatMap((file) => literals(noComments(readRepo(file)).replace(/\/\*[\s\S]*?\*\//g, ''))
      .filter((lit) => lit.includes(words)).map(() => file));
    assert.deepEqual(at, ['src/shared/shape/stored-words.mjs'], words);
  }
});
