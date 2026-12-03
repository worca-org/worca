// test/shape-docs.test.mjs — Shaper small runs D4: the docs say what was built. Each doc is sliced to its new text
// (docs/shape-it-first.md's "Small runs" section, docs/requirements.md's "Shaper's requirements (small runs)" section,
// docs/feature-flags.md's shaperSmallRuns row), so removing the new text fails a check here even if an older section
// names the same term. The quoted state words are built from the code that produces them, never typed here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FLAGS } from '../src/shared/flags/registry.mjs';
import { VERIFY_WORDS } from '../src/shared/shape/verifier.mjs';
import { MARK_WORDS, shipLedger } from '../src/shared/shape/ship-ledger.mjs';
import { careRecordLine } from '../src/shared/shape/feature-record.mjs';
// A namespace read, so a missing new export (findingsReason) fails only its own test.
import * as LEDGER from '../src/shared/shape/ship-ledger.mjs';
import * as VERIFIER from '../src/shared/shape/verifier.mjs';

const read = (name) => readFileSync(new URL(`../docs/${name}`, import.meta.url), 'utf8');
const flat = (t) => t.replace(/\s+/g, ' ');
/** A `## heading` section up to the next `## ` (or the end). */
function section(text, heading) {
  const at = text.indexOf(`\n## ${heading}\n`);
  if (at < 0) return '';
  const rest = text.slice(at + 1);
  const next = rest.indexOf('\n## ', 1);
  return next < 0 ? rest : rest.slice(0, next);
}
const DOCS = {
  'shape-it-first.md': { heading: 'section "Small runs (`shaperSmallRuns`)"', text: () => section(read('shape-it-first.md'), 'Small runs (`shaperSmallRuns`)') },
  'requirements.md': { heading: 'section "Shaper\'s requirements (small runs)"', text: () => section(read('requirements.md'), "Shaper's requirements (small runs)") },
  'feature-flags.md': { heading: 'the `shaperSmallRuns` table row', text: () => read('feature-flags.md').split('\n').find((l) => l.startsWith('| `shaperSmallRuns` |')) || '' },
};
const slices = Object.fromEntries(Object.entries(DOCS).map(([name, d]) => {
  const t = d.text();
  assert.ok(t.trim(), `${name}: no ${d.heading} found`);
  return [name, flat(t)];
}));
const missing = (text, terms) => terms.filter((t) => (t instanceof RegExp ? !t.test(text) : !text.includes(t))).map(String);

test('each doc\'s new text names shaperSmallRuns, stacked Ship, ACCEPTANCE_INCOMPLETE and confirmed by a person, and the four places', () => {
  const out = [];
  for (const [name, text] of Object.entries(slices)) {
    const gone = missing(text, ['shaperSmallRuns', /stacked/i, 'ACCEPTANCE_INCOMPLETE', 'confirmed by a person',
      /group row/i, /run panel/i, /run page/i, /feature page/i]);
    if (gone.length) out.push(`${name}: ${gone.join(', ')}`);
  }
  assert.deepEqual(out, []);
});

test('shape-it-first\'s new section states Effort is fixed after Start, the three marks with the reason rule, run 1 included, finish order, the Runs chip, and that the Requirements page is not changed', () => {
  const gone = missing(slices['shape-it-first.md'], [
    'Effort is fixed after Start', 'pausing and resuming keep it',
    'Met, Not met or Dropped', 'Not met and Dropped need a one-line reason of at most 300 characters', 'Only Met counts as met',
    'ships the whole feature as one PR', 'already has pull request', 'STACKED_ONLY', 'run 1 (the planning run) included', 'in the order the runs finished',
    'ACCEPTANCE_INCOMPLETE', 'NOT_READY', 'on record for the exact head it would ship', 'nothing of the feature is live, finishing, interrupted or pending', 'It is checked again when you press Ship', 'before each pull request Ship opens and after the changelog commit', 'a re-plan, **Resume** and a run\'s own **Create PR** are refused with `SHIPPING`', 'still opening when **One** ships refuses that ship with `HAS_SLICE_PR`', 'once more when the feature would be recorded as shipped', 'With no check on record, Ship is not ready', 'a new series, round 1', 'its chip reads "Runs"', 'The Requirements page is not changed',
    'Start', 'Requirements', 'Prototype', 'Ship', '**Build**', '**Verifier**',
    'Worca does not check that the person marking holds it', 'ship with the gap']);
  assert.deepEqual(gone.map((t) => `shape-it-first.md: ${t}`), []);
});

// One phrase per fact, so the Off text cannot go back to "works as before": the parts that read the marker stay with the
// flag off, the parts that read the live flag also act on an unmarked feature (src/core/shape/chain.mjs, verifier.mjs).
test('each doc\'s new text says what off means: the marker\'s parts stay, the live flag\'s parts stop, unmarked features included', () => {
  const FACTS = {
    'shape-it-first.md': [
      'also for a feature with no marker', 'waits only for the runs it builds on', "starts from the feature's latest finished run",
      'a resumed run first merges the latest finished work', 'on a marked feature, every finished run it lacks, whatever its base, and it records the branch it now builds on as its base',
      'HEAD_MISSING_WORK', "a finished feature's figures are recorded",
      'keeps its one card, its Care and the Care row on its Ship card, its run stops, the stacked-only Ship and the marks that block it',
      'no Verifier check starts', 'a stopped or failed check offers none', 'ten minutes after', 'never while Worca is still committing', 'Ship opens with no Verifier check', 'A check already open, or with a gap, keeps Ship at `NOT_READY`',
      'continue by the linear chain', 'is not checked, so ship it as one PR per run', 'no figures are recorded, figures already',
      "the last run's branch of an unmarked feature", 'a run still opens its own PR when it finishes',
      'its **Resume** starts a fresh check', 'the Agents tab and Overview stay as today'],
    'requirements.md': ['With the flag off', 'no Verifier check starts'],
    'feature-flags.md': [
      'also for a feature with no marker', 'waits only for the runs it builds on', "starts from the feature's latest finished run",
      'a resumed run first merges the latest finished work', 'HEAD_MISSING_WORK', 'stacked-only Ship', 'no Verifier check starts',
      'continue by the linear chain', 'is not checked, so ship it as one PR per run', 'no figures are recorded',
      "the last run's branch of an unmarked feature", 'needs **Resume** once it is on again'],
  };
  const out = [];
  for (const [name, facts] of Object.entries(FACTS)) {
    const gone = missing(slices[name], facts);
    if (gone.length) out.push(`${name}: ${gone.join(' | ')}`);
    if (/(also )?(behaves|works) as before/i.test(slices[name])) out.push(`${name}: says "as before"`);
  }
  const description = FLAGS.find((f) => f.key === 'shaperSmallRuns').description;
  const gone = missing(description, ['no marker', 'no Verifier check starts', 'linear chain']);
  if (gone.length) out.push(`registry: ${gone.join(' | ')}`);
  if (/keeps its small runs|as before/.test(description)) out.push('registry: "keeps its small runs" or "as before"');
  assert.deepEqual(out, []);
});

test('each quoted state word equals its export\'s output', () => {
  // Slice 7: the guide quotes the flag-on words, which a judged ledger (with the runs) gives.
  const ledger = shipLedger({ agreed: [{ id: 'R-comp-4', text: 'The data stays in the EU' }],
    kinds: [{ id: 'R-comp-4', kind: 'confirmed', role: 'compliance' }], runs: [] });
  const care = careRecordLine({ position: 'balanced', chosenBy: 'default', worcaPick: null });
  assert.ok(care.startsWith('Care: '));
  // With the flag on the same record reads Effort, and that is the line the guide quotes.
  const effort = careRecordLine({ position: 'balanced', chosenBy: 'default', worcaPick: null }, { effort: true });
  assert.ok(effort.startsWith('Effort: '), effort);
  const words = [VERIFY_WORDS.gaps, VERIFY_WORDS.clean, MARK_WORDS.met, MARK_WORDS['not-met'], MARK_WORDS.dropped,
    effort, `"${ledger.reason}"`];
  assert.equal(ledger.reason, 'Waiting for you to confirm R-comp-4');
  const gone = words.filter((w) => !slices['shape-it-first.md'].includes(w));
  assert.deepEqual(gone.map((w) => `shape-it-first.md: ${w}`), []);
  assert.ok(slices['shape-it-first.md'].includes(`reads "${VERIFY_WORDS.gaps}"`) && slices['shape-it-first.md'].includes(`reads "${VERIFY_WORDS.clean}"`),
    'the Verifier words are quoted as the card shows them');
});

test('no flag owner handle from the registry appears in the three docs', () => {
  const owners = [...new Set(FLAGS.map((f) => f.owner).filter(Boolean))];
  assert.ok(owners.length > 0);
  const hits = [];
  for (const name of Object.keys(DOCS)) {
    const text = read(name);
    for (const o of owners) if (text.toLowerCase().includes(o.toLowerCase())) hits.push(`${name}: ${o}`);
  }
  assert.deepEqual(hits, []);
});

test('s5: the marks paragraph names the Runs list member rows and the run page head too, and a done run\'s ship line', () => {
  const para = DOCS['shape-it-first.md'].text().split(/\n\s*\n/).map(flat).find((p) => p.includes('markDot')) || '';
  assert.ok(para, 'the paragraph that names markDot');
  assert.deepEqual(missing(para, [/Chat card/, /Runs tab/, /Runs list/i, /member rows/i, /run page/i, /ship line/i]), []);
});

// Shaper small runs slice 6 (R-po-4): the open stop list on the card.
test('s6: "Open stops on the card" sits under Small runs, after the run words, and says what a line holds up, the order and Resume', () => {
  const small = DOCS['shape-it-first.md'].text();
  const at = small.indexOf('\n### Open stops on the card\n');
  assert.ok(at >= 0, 'the heading "### Open stops on the card" under Small runs');
  assert.ok(at > small.indexOf('\n### The run words\n'), 'after "The run words"');
  const rest = small.slice(at + 1);
  const next = rest.indexOf('\n### ', 1);
  const part = flat(next < 0 ? rest : rest.slice(0, next));
  assert.deepEqual(missing(part, ['holds up', 'in run order', 'Resume']), []);
});

// Shaper small runs slice 7 (R-po-5): the state line and the need-you count, under the stop list part.
test('s7: the stop list part says what the state line names, the need-you count and who must act', () => {
  const small = DOCS['shape-it-first.md'].text();
  const at = small.indexOf('\n### Open stops on the card\n');
  const off = small.indexOf('\n### Off\n');
  assert.ok(at >= 0 && off > at, '"Open stops on the card" comes before "Off"');
  assert.deepEqual(missing(flat(small.slice(at, off)), ['next: run', 'need you', 'Nothing can go on until you act']), []);
});

// Shaper small runs slice 8 (R-ux-2): the link marks, after the marks paragraph and before the stop list part.
test('s8: a paragraph under the run words names the solid and dashed bars, click or Enter to keep, Esc, and that nothing moves', () => {
  const small = DOCS['shape-it-first.md'].text();
  const marks = small.indexOf('markDot');
  const stops = small.indexOf('\n### Open stops on the card\n');
  assert.ok(marks >= 0 && stops > marks, 'the marks paragraph comes before the stop list part');
  const paras = small.slice(marks, stops).split(/\n\s*\n/).slice(1).map(flat);
  const para = paras.find((p) => /dashed/i.test(p) && /solid/i.test(p)) || '';
  assert.ok(para, 'a paragraph of its own that names the solid and the dashed bar');
  assert.deepEqual(missing(para, [/\bsolid\b/i, /\bdashed\b/i, /builds? on/i, /\bclick/i, /\bEnter\b/, /\bEsc\b/, /(?:nothing|no row)[^.]*\bmov/i]), []);
});


// Shaper small runs slice 10 (R-ux-3, R-rel-1): Show order, and the closing check of the whole run-order feature.
/** The part of the Small runs section under `### heading`, up to the next `### ` (flattened), or ''. */
function smallPart(heading) {
  const small = DOCS['shape-it-first.md'].text();
  const at = small.indexOf(`\n### ${heading}\n`);
  if (at < 0) return '';
  const rest = small.slice(at + 1);
  const next = rest.indexOf('\n### ', 1);
  return flat(next < 0 ? rest : rest.slice(0, next));
}

test('s10: a Show order part before Off names the Runs tab, 5 runs, plain chain, closed, the rows for screen readers, and not the Chat card or Runs sidebar', () => {
  const small = DOCS['shape-it-first.md'].text();
  const at = small.indexOf('\n### Show order\n');
  const off = small.indexOf('\n### Off\n');
  assert.ok(at >= 0, 'the heading "### Show order" under Small runs');
  assert.ok(off > at, 'before "Off"');
  const part = smallPart('Show order');
  assert.deepEqual(missing(part, [/Runs tab/, /\b5 runs\b/, /branch/i, /\bjoin/i, /plain chain/i, /\bclosed\b/i, /screen reader/i,
    // what the drawing shows
    /\bmarks?\b/i, /right of/i, /\bholds?\b/i, /\bdot\b/i, /pulse/i]), []);
  const sentences = part.split(/(?<=\.)\s+/);
  assert.ok(sentences.some((s) => /Chat card/.test(s) && /Runs sidebar/i.test(s) && /\b(?:never|not|no)\b/i.test(s)),
    'one sentence says it is not on the Chat card or the Runs sidebar');
});

// R-po-1: the marked feature page's first tab, which holds the runs and Show order, reads Overview.
test('s10: the feature page bullet of "The four places" names Show order on its Overview tab', () => {
  const bullet = smallPart('The four places').split(/ - \*\*/).find((b) => b.startsWith('The feature page**')) || '';
  assert.ok(bullet, 'the feature page bullet');
  assert.deepEqual(missing(bullet, [/Show order[^.]*Overview tab/]), []);
});

test('s10 closing (R-rel-1): Small runs describes next and no word, the open stop list, the link marks and Show order', () => {
  const words = smallPart('The run words');
  assert.deepEqual(missing(words, ['`next`', /next` comes only from/, 'shows no word']), [], 'when a row reads next, and no word');
  assert.deepEqual(missing(smallPart('Open stops on the card'), ['holds up', 'Resume']), [], 'the open stop list');
  assert.ok(words.includes('solid') && words.includes('dashed bar'), 'the link marks');
  assert.ok(smallPart('Show order'), 'the "### Show order" part');
});

// Shaper small runs slice 15 (R-po-6): a run that has not started has no run page; the docs say where its two facts show.
test('s15 (R-po-6): the run page bullet says Waits for and Needed by show on a started run\'s page only, and a not-started run\'s row opens the feature page', () => {
  const bullet = smallPart('The four places').split(/ - \*\*/).find((b) => b.startsWith('The run panel and the Expert run page**')) || '';
  assert.ok(bullet, 'the run panel and run page bullet');
  assert.deepEqual(missing(bullet, [/started run/, /not started/, 'no run page', 'feature page', /point(ing)? at the row/, 'dashed bar']), []);
});

// Shaper small runs slice 16 (R-po-6): the contract's words stay in the run page bullet.
test('S16-T6 (R-po-6): the run page bullet says a run that has not started has no run page, and names Waits for, Needed by and nothing', () => {
  const bullet = smallPart('The four places').split(/ - \*\*/).find((b) => b.startsWith('The run panel and the Expert run page**')) || '';
  assert.ok(bullet, 'the run panel and run page bullet');
  assert.deepEqual(missing(bullet, ['has no run page', 'Waits for', 'Needed by', '`nothing`']), []);
});

// Shaper small runs slice 3 (R-po-2): a run that waited at a stop takes in what finished meanwhile.
test('slice 3: "Work taken in after a wait" follows the clash part and "The flag, read live" names the take-in before an answer', () => {
  const small = DOCS['shape-it-first.md'].text();
  const at = small.indexOf('Work taken in after a wait');
  assert.ok(at >= 0, 'the paragraph "Work taken in after a wait" under Small runs');
  assert.ok(at > small.indexOf('When the runs it builds on clash'), 'after "When the runs it builds on clash"');
  const para = flat(small.slice(at).split(/\n\s*\n/).slice(0, 2).join('\n'));   // a heading and its paragraph, or one paragraph
  assert.deepEqual(missing(para, [/waited at a stop/i, /paused run is resumed/i, /whatever base that run started from/i, /meanwhile|while it waited/i, '`feat/run-9 moved · run 2 starts from it`',
    /pull request/i, '`Answered · continues after run 3`', /clash/i, /not sent/i, /stays open/i, /nothing moves/i, /settle/i, /answer again/i]), []);
  const live = flat(small).split('**The flag, read live.**')[1]?.split('**A feature with the marker')[0] || '';
  assert.match(live, /waited at a stop takes in every finished run it lacks, whatever its base, before its answer goes on/);
});

// Slice 3 runner rules (R-rel-1): Pause drops a held answer; finished work comes from any base; a clash holds a resume.
test('slice 3 runner rules (R-rel-1): Open stops on the card says Pause drops a held answer', () => {
  const part = smallPart('Open stops on the card');
  assert.ok(part, 'the "### Open stops on the card" part');
  const sentences = part.split(/(?<=\.)\s+/);
  assert.ok(sentences.some((s) => /Pause/.test(s) && /drops? (a|the) held answer/i.test(s)), 'a sentence says Pause drops a held answer');
});

test('slice 3 runner rules (R-rel-1): Work taken in after a wait says "from any base" and that a clashing resume stays paused', () => {
  const small = DOCS['shape-it-first.md'].text();
  const at = small.indexOf('Work taken in after a wait');
  assert.ok(at >= 0, 'the paragraph "Work taken in after a wait" under Small runs');
  const para = flat(small.slice(at).split(/\n\s*\n/).slice(0, 2).join('\n'));
  assert.deepEqual(missing(para, ['from any base', /Resume/, /stays paused/i, /not retried/i]), []);
  assert.ok(!para.includes('goes on without that work'), 'no longer says a resumed run goes on without that work');
  const live = flat(small).split('**The flag, read live.**')[1]?.split('**A feature with the marker')[0] || '';
  assert.match(live, /on a clash it stays paused/i, '"The flag, read live" says a clashing resume stays paused');
});

test('a clash between the runs it builds on: Small runs says a run starts with all of them and how a held run is released', () => {
  const small = DOCS['shape-it-first.md'].text();
  const live = flat(small).split('**The flag, read live.**')[1]?.split('**A feature with the marker')[0] || '';
  assert.match(live, /merges in every run it builds on/, '"The flag, read live" says the start takes in every run it builds on');
  const at = small.indexOf('When the runs it builds on clash');
  assert.ok(at >= 0, 'the paragraph "When the runs it builds on clash"');
  const para = flat(small.slice(at).split(/\n\s*\n/).slice(0, 2).join('\n'));   // a heading and its paragraph, or one paragraph
  assert.deepEqual(missing(para, [/held/i, /clash/i, /settle/i, /branch/i, 'Start now', 'Re-plan the rest', 'Cancel the rest', /restart/i]), []);
});

// Shaper small runs slice 4 (R-ux-3): Ship lists the pull requests along the real branches.
test('slice 4: the Ship part says the PRs follow the real branches, which run gets none, and keeps the finish order for the other case', () => {
  const part = smallPart('Ship');
  assert.ok(part, 'the "### Ship" part');
  assert.deepEqual(missing(part, ['along the real branches', 'gets no pull request of its own', 'in the order the runs finished']), []);
});

// One PR for a feature planned in small runs: when One is on, why it is off, what it answers and what the one PR carries.
test('the Ship part says One ships the whole feature as one PR, when it is off and refused, and what the one PR carries', () => {
  const part = smallPart('Ship');
  assert.deepEqual(missing(part, ['ships the whole feature as one PR', 'already has pull request #', 'HEAD_MISSING_WORK', 'STACKED_ONLY',
    'small runs ship a PR per run', 'Satisfies', /\bEffort\b/, /carried/i]), []);
  assert.doesNotMatch(flat(read('shape-it-first.md')), /Ship is stacked only|ships stacked only/);
  // The older lines that said a small-runs feature never ships as one PR are gone.
  assert.doesNotMatch(flat(read('shape-it-first.md')), /A small-runs feature opens nothing this way|the feature ships as one PR per run\./);
  assert.doesNotMatch(flat(read('requirements.md')), /Ship is stacked, one PR per run, and/);
});

test('the flag table says Ship offers one PR or stacked PRs, stacked only with the flag off', () => {
  assert.deepEqual(missing(slices['feature-flags.md'], ['Ship offers one PR or stacked PRs; with the flag off it is stacked only']), []);
  assert.doesNotMatch(slices['feature-flags.md'], /Ship is stacked only/);
});

test('design-system.md says where One\'s reason sits, what it names, and that the applied card counts one PR once', () => {
  assert.deepEqual(missing(flat(read('design-system.md')), ['.shipit-prs-one-why', 'Run 2 already has pull request #40 open', '1 PR open']), []);
});

// Shaper small runs slice 6 (R-po-6, R-arch-2): `next` and the delivery of held answers follow one order.
test('slice 6: the run words say next and held answers follow one order', () => {
  assert.deepEqual(missing(smallPart('The run words'), ['the order held answers are delivered in', /lowest run number first/i]), []);
  const live = flat(DOCS['shape-it-first.md'].text()).split('**The flag, read live.**')[1]?.split('**A feature with the marker')[0] || '';
  assert.deepEqual(missing(live, ['held answers go on one at a time, lowest run first']), []);
});

// Shaper small runs slice 7 (R-po-4, R-po-5): a resume waits its turn.
test('slice 7: Held resumes', () => {
  const small = DOCS['shape-it-first.md'].text();
  const part = smallPart('Held resumes');
  assert.ok(part, 'the "### Held resumes" part');
  assert.ok(small.indexOf('\n### Held resumes\n') > small.indexOf('\n### Open stops on the card\n'), 'after "Open stops on the card"');
  assert.deepEqual(missing(part, ['held resume', 'restart', 'paused']), []);
  assert.deepEqual(missing(smallPart('The run words'), [/`next` comes only from the server's turn: an answer or a resume held for its turn first/]), []);
  const live = flat(small).split('**The flag, read live.**')[1]?.split('**A feature with the marker')[0] || '';
  assert.deepEqual(missing(live, ['an answer or a resume held for its turn waits']), []);
});

// Shaper small runs slice 8 (R-ux-1, R-ux-2): the row word and the Resume wording of a held resume.
test('slice 8: Held resumes names the row word and the Resume wording', () => {
  const part = smallPart('Held resumes');
  assert.deepEqual(missing(part, ['after run N', 'Resume after run N']), []);
  for (const gone of ['Until the row wording lands', "a stop line's Resume"]) assert.ok(!part.includes(gone), `no longer says: ${gone}`);
});

// R-ux-4: a stop's findings list shows on every surface where the stop can be answered.
test('R-ux-4: "One card, three hosts" says a small run\'s stop card lists its findings under its question on every surface', () => {
  const para = read('shape-it-first.md').split(/\n\s*\n/).map(flat).find((p) => p.startsWith('**One card, three hosts.**')) || '';
  assert.ok(para, 'the paragraph "One card, three hosts"');
  assert.deepEqual(missing(para, [/small runs on/i, /lists its findings under (?:its|the) question/i, /every surface/i]), []);
});

// Slice 5 (R-po-2): Ship names the carried runs and its button counts the pull requests it will open.
test('Ship guide names carried runs and the new-PR count', () => {
  const part = smallPart('Ship');
  assert.deepEqual(missing(part, ["Run 2's work ships in run 3's pull request (#40 is open)", 'The open pull request is not counted',
    /\bnew (?:PRs?|pull requests?)\b/i, /\bclosed\b/i]), []);
});

test('design system lists .shipit-prs-carried and .ask-shipcard-carried', () => {
  assert.deepEqual(missing(flat(read('design-system.md')), ['.shipit-prs-carried', '.shipit-prs-kept', '.ask-shipcard-carried']), []);
});

// Feature page slice 6 (R-ux-3, R-arch-2): the five tabs and the Cost tab with the Verifier. One next step per feature:
// "Mark {n} requirements" in the status head stands where "Mark and ship" was.
test('feature page guide: the five tabs in order, the Ship card on Requirements, the step log in Log, and Mark {n} requirements in the status head', () => {
  const doc = flat(read('shape-it-first.md'));
  assert.doesNotMatch(doc, /Mark and ship/);
  assert.deepEqual(missing(doc, [/Overview, Requirements, Decisions, Cost(?:,| and) Log\b/,
    /status head[^.]*Mark (?:\{n\}|\d+) criteria|Mark (?:\{n\}|\d+) criteria[^.]*status head/i,
    /Ship card[^.]*(?:top of|first)[^.]*Requirements|Requirements[^.]*Ship card[^.]*(?:top|first)|Ship card[^.]*Requirements[^.]*(?:top|first)/i,
    /step log/i]), []);
});

// R-po-1: Overview is the first tab, the status card opens it, and the old addresses land there.
test('feature page guide: the status card sits first in Overview, and no stale tab list or overview address remains', () => {
  const doc = flat(read('shape-it-first.md'));
  assert.deepEqual(missing(doc, [/status card is (?:the )?first[^.]*Overview|Overview[^.]*(?:opens|starts) with the (?:page's )?status card/i,
    /#feature\/[^`]*\/overview/]), []);
  assert.doesNotMatch(doc, /Runs, Requirements, Decisions/);
  assert.doesNotMatch(doc, /overview` address opens Requirements/);
});

test('design system: the marked feature page\'s tabs sit under the title, Overview first with the status card inside', () => {
  const doc = flat(read('design-system.md'));
  assert.deepEqual(missing(doc, [/Overview, Requirements, Decisions, Cost(?:,| and) Log\b/, /tabs[^.]*under the title/i,
    /status card[^.]*(?:inside|in) (?:the )?Overview|Overview[^.]*(?:opens|starts) with the (?:page's )?status card/i]), []);
  assert.doesNotMatch(doc, /Runs, Requirements, Decisions, Cost/);
});

test('feature page guide: the Cost tab counts each Verifier round once and marks a failed or stopped one', () => {
  const doc = flat(read('shape-it-first.md'));
  assert.deepEqual(missing(doc, [/Cost tab/i, /Verifier (?:rounds?|runs?)[^.]*\bonce\b/i, '· failed', '· stopped']), []);
});

test('design system: the feature page\'s Cost table and Log at every level, and no Mark and ship in the page bar', () => {
  const doc = flat(read('design-system.md'));
  assert.deepEqual(missing(doc, [/\.gpage-cost|Cost table/, /\bLog\b[^.]*every (?:UI )?level/i]), []);
  assert.doesNotMatch(doc, /Mark and ship|\.gpage-markship/);
});

// Slice 7 (R-ux-1, R-ux-2, R-arch-4): confirm in place.
test('s7: confirm in place in the guide and the design system', () => {
  const guide = flat(read('shape-it-first.md'));
  assert.deepEqual(missing(guide, ['Needs your confirmation: R-ux-2', 'waiting for you to confirm · Design', /requirements\/ship/,
    'on this page.', 'The open pull request is not counted.']), [], 'shape-it-first.md');
  const design = flat(read('design-system.md'));
  assert.deepEqual(missing(design, ['Lock tip', '.rd-tip', '.run-status-link', 'The open pull request is not counted.']), [], 'design-system.md');
  assert.doesNotMatch(`${guide} ${design}`, /#40 is not counted/);
});

// Shaper small runs slice 8 (R-po-3): the gate on the Verifier's gaps.
test('s8 (R-po-3): the Verifier part says it asks from round 1 before any run, with three answers per gap', () => {
  const part = smallPart('Runs stop, change and the Verifier');
  assert.deepEqual(missing(part, ['from round 1', 'Add a fix run', 'Ship with the gap', 'Change the criterion', 'a reason is required']), []);
  assert.doesNotMatch(part, /stops adding runs by itself/, 'the old bound rule is gone');
});

test('s8 (R-po-3): the Ship part names the shipped-gap line', () => {
  assert.deepEqual(missing(smallPart('Ship'), ['ships with a gap']), []);
});

test('s8: design-system.md describes the Gap question after the Open stop list', () => {
  const design = read('design-system.md');
  const at = design.indexOf('\n### Gap question\n');
  assert.ok(at >= 0, 'the heading "### Gap question"');
  assert.ok(at > design.indexOf('\n### Open stop list (checked)\n'), 'after "Open stop list"');
  const rest = design.slice(at + 1);
  const next = rest.indexOf('\n### ', 1);
  assert.deepEqual(missing(flat(next < 0 ? rest : rest.slice(0, next)), ['ui/public/shape/gap-question.mjs']), []);
});


// Shaper small runs slice 9 (R-po-4): findings outside the verdicts need an acknowledgement.
test('s9 (R-po-4): the guide says each note is acknowledged before Ship, never by Away mode, and names the findings key', () => {
  assert.equal(typeof LEDGER.findingsReason, 'function', 'ship-ledger exports findingsReason');
  assert.deepEqual(missing(smallPart('Ship'), [LEDGER.findingsReason(1), 'Acknowledge', 'Away mode never acknowledges']), []);
  assert.deepEqual(missing(smallPart('Runs stop, change and the Verifier'), ['`findings`']), []);
});

test('s9: design-system.md describes the Ship card notes after the Gap question', () => {
  const design = read('design-system.md');
  const at = design.indexOf('\n### Ship card notes\n');
  assert.ok(at >= 0, 'the heading "### Ship card notes"');
  assert.ok(at > design.indexOf('\n### Gap question\n'), 'after "Gap question"');
  const rest = design.slice(at + 1);
  const next = rest.indexOf('\n### ', 1);
  assert.deepEqual(missing(flat(next < 0 ? rest : rest.slice(0, next)), ['ui/public/shape/ship-card.mjs', '.plan-checks.srows.ask-shipcard-notes',
    '.btn.btn-sm', 'Acknowledge', 'acknowledged · 14:02', '.ask-card-err']), []);
});

// Shaper small runs slice 10 (R-po-5, D13): who answers a Verifier gap, and who answered it.
const heldReasons = () => ['judgement', 'scope', 'requirement'].map((k) => VERIFIER.GAP_KIND_WORDS[k].reason);

test('s10 (R-po-5): the Small runs section says both answered-by words and the three hold reasons', () => {
  assert.ok(VERIFIER.ANSWERED_BY_WORDS && VERIFIER.GAP_KIND_WORDS, 'verifier exports ANSWERED_BY_WORDS and GAP_KIND_WORDS');
  assert.deepEqual(missing(slices['shape-it-first.md'], [VERIFIER.ANSWERED_BY_WORDS.away, VERIFIER.ANSWERED_BY_WORDS.you, ...heldReasons()]), []);
});

test('s10 (R-po-5): the Away table has a Verifier gap row', () => {
  const part = section(read('shape-it-first.md'), 'Away mode on a Shaper run');
  assert.ok(part, 'the section "Away mode on a Shaper run"');
  assert.ok(part.split('\n').some((l) => l.startsWith('|') && l.includes('Verifier gap')), 'a table row "Verifier gap"');
});

test('s10: the guide says what /retry and /approve do on a gap stop', () => {
  const doc = read('shape-it-first.md');
  const both = flat(`${section(doc, 'Away mode on a Shaper run')}\n${DOCS['shape-it-first.md'].text()}`);
  assert.deepEqual(missing(both, ['`/retry`', '`/approve`']), []);
});

test('s10: design-system.md Gap question describes the decided rows and the held reason', () => {
  const design = read('design-system.md');
  const rest = design.slice(design.indexOf('\n### Gap question\n') + 1);
  const next = rest.indexOf('\n### ', 1);
  assert.deepEqual(missing(flat(next < 0 ? rest : rest.slice(0, next)), ['decided by Away mode', 'Held for you']), []);
});

// Shaper small runs slice 11 (R-ux-4): Verifier rounds show inside their feature's group.
test('s11 (R-ux-4): the guide\'s Runs list bullet describes the check rows, the group row\'s Verifier line and the title', () => {
  const bullet = smallPart('The four places').split(/ - \*\*/).find((b) => b.startsWith('The Runs list group row**')) || '';
  assert.ok(bullet, 'the Runs list group row bullet');
  assert.deepEqual(missing(bullet, ['Verifier · round 2 · 1 gap', 'check rows', 'Verifier round 2 failed · 1 gap',
    'Verifier · Sign-up · round 2', /Ready to ship[^.]*once/]), []);
});

test('s11: design-system.md\'s "Two row levels" paragraph describes the check row', () => {
  const design = read('design-system.md');
  const at = design.indexOf('\n- Two row levels');
  assert.ok(at >= 0, 'the "Two row levels" paragraph');
  const rest = design.slice(at + 1);
  const next = rest.indexOf('\n- ', 1);
  const levels = flat(next < 0 ? rest : rest.slice(0, next));
  assert.deepEqual(missing(levels, [/check row/i, '.is-check', /no ground/i, /shield/i,
    'Verifier mark', /mark column/i, /checkbox/i, 'Ready to ship']), []);
  // Slice 14 (G1): the old ground and dot sentences are gone.
  assert.deepEqual(['--field', 'RUN_MARK_DOTS'].filter((t) => levels.includes(t)), []);
});

test('s14: design-system.md\'s Role row says the Verifier row stays out of a narrowed table', () => {
  const part = designPart('Role row (checked)');
  assert.deepEqual(missing(part, [/The Verifier row stays out of a narrowed table/i]), []);
  assert.equal(part.includes('A later Verifier row'), false, 'the row is built now');
});

test('s14: shape-it-first names the Verifier row on the feature page and the chat card, never counted', () => {
  const small = section(read('shape-it-first.md'), 'Small runs (`shaperSmallRuns`)');
  // One paragraph or list item of its own.
  const parts = small.split(/\n\s*\n|\n(?=- )/).map(flat);
  const part = parts.find((p) => /Verifier row/.test(p) && /runs table/i.test(p) && /chat card/i.test(p)) || '';
  assert.ok(part, 'a paragraph naming the Verifier row, the runs table and the chat card');
  assert.deepEqual(missing(part, [/feature page/i, /\bcheck(?:s|ing)\b/i, /waits? for you|waiting for you/i, /\bpaused\b/i, /\bstopped\b/i,
    /never counted|not counted|never counts/i, /runs done/i]), []);
});

// ---- Slice 12 (R-ux-5): closed stop lines, one step card, the feature page, paused runs, no Answer ------------------
test('S12: Open stops on the card says lines open one step card and the feature page lists them, and a paused run has no line', () => {
  const part = smallPart('Open stops on the card');
  assert.ok(part, 'the "### Open stops on the card" part');
  assert.deepEqual(missing(part, [/closed/i, /one step card/i, /feature page/i, /Runs tab/, /Answer is not shown while lines are listed/]), []);
  const sentences = part.split(/(?<=\.)\s+/);
  assert.ok(sentences.some((s) => /paused/i.test(s) && /\b(?:no (?:stop )?line|not a stop|gets no)\b/i.test(s)), 'a sentence says a paused run has no line');
  assert.doesNotMatch(part, /The bar's Answer goes to the first line/);
});

test('S12: design-system.md\'s Open stop list names both hosts, the closed Row button, the one step card, paused runs and no Answer', () => {
  const design = read('design-system.md');
  const at = design.indexOf('\n### Open stop list (checked)\n');
  assert.ok(at >= 0, 'the heading "### Open stop list (checked)"');
  const rest = design.slice(at + 1);
  const next = rest.indexOf('\n### ', 1);
  const part = flat(next < 0 ? rest : rest.slice(0, next));
  assert.deepEqual(missing(part, ['ui/public/group-page.mjs', 'ui/public/chat/run-card.mjs', /feature page/i, '.row-btn', '`.chat-rc-stop-chev`',
    /closed/i, /(?:one|a single) step card/i, /paused/i, /Answer is not shown/i]), []);
  assert.doesNotMatch(part, /Its only host is the Chat card/);
  assert.doesNotMatch(part, /never show the list(?! on)[^.]*feature page|feature page and the Runs sidebar never show/);
});

// ---- Run order, later runs: links drawn faint once none holds a run back, the row's dot, where a Verifier run stands ---
test('s13: Show order says every link is drawn faint once none holds a run back, a paused or stopped run shows the row\'s dot, and a Verifier run stands right of the run before it', () => {
  const part = smallPart('Show order');
  assert.ok(part, 'the "### Show order" part');
  const sentences = part.split(/(?<=\.)\s+/);
  const says = (...res) => sentences.some((s) => res.every((re) => re.test(s)));
  assert.ok(says(/\bnone\b/i, /\bholds?\b/i, /every link/i, /\bfaint\b/i), 'once none holds a run back, every link is drawn faint');
  assert.ok(says(/\bpaused\b/i, /\bstopped\b/i, /row['’]s dot/i), 'a paused or stopped run shows the row\'s dot');
  assert.ok(says(/\bVerifier\b/, /last run before/i, /right of/i), 'a run the Verifier adds stands right of the last run before it');
  assert.doesNotMatch(part, /already\s+met\b[^.]*\bnot drawn\b/i, 'met links are no longer always left out');
});

test('s13: design-system.md\'s Run order map names .rom-link.is-faint and --line-2', () => {
  const design = read('design-system.md');
  const at = design.indexOf('\n### Run order map (checked)\n');
  assert.ok(at >= 0, 'the heading "### Run order map (checked)"');
  const section = design.slice(at + 1).split(/\n##+ /)[0];
  const row = section.split('\n').find((l) => /^\|[^|\n]*\|\s*`\.rom-link\.is-faint`\s*\|/.test(l)) || '';
  assert.ok(row, 'a table row for `.rom-link.is-faint`');
  assert.deepEqual(missing(row, ['--line-2']), []);
  assert.deepEqual(missing(flat(section), [/row['’]s dot/i]), []);
});

// ---- R-ux-6: pointing at or keeping a row marks its links, and the links follow the mock's routing ------------------
test('Show order says pointing at or keeping a row lights the run and its links and dims the rest, and how links route', () => {
  const part = smallPart('Show order');
  assert.ok(part, 'the "### Show order" part');
  const sentences = part.split(/(?<=\.)\s+/);
  const says = (...res) => sentences.some((s) => res.every((re) => re.test(s)));
  assert.ok(says(/\bpoint(?:ing|s|ed)?\b/i, /\bkeep(?:ing|s)?\b|\bkept\b/i, /\brow\b/i, /\blights?\b|\bmarks?\b/i, /\blinks?\b/i),
    'pointing at or keeping a row lights the run and its links');
  assert.ok(says(/\bdim(?:s|med|ming)?\b/i), 'the other links dim');
  assert.ok(says(/next column/i, /\b(?:one|a single) curve\b/i), 'a link to the next column is one curve');
  assert.ok(says(/\bskips?\b/i, /\blane\b/i, /(?:under|below) (?:its|the) upper row/i), 'a skipping link runs in the lane under its upper row');
  assert.ok(says(/\b7\s?px\b/i, /\bdot\b/i), 'no link passes within 7px of another run\'s dot');
  assert.doesNotMatch(part, /no line passes through another run['’]s dot/i);
});

test('design-system.md\'s Run order map describes the marks and the curved routing', () => {
  const design = read('design-system.md');
  const at = design.indexOf('\n### Run order map (checked)\n');
  assert.ok(at >= 0, 'the heading "### Run order map (checked)"');
  const section = design.slice(at + 1).split(/\n##+ /)[0];
  for (const cls of ['.rom-link.is-lit', '.rom-link.is-dim', '.rom-run.is-lit']) {
    const name = cls.replaceAll('.', '\\.');
    assert.match(section, new RegExp(`^\\|[^|\\n]*\\|\\s*\`${name}(?:::before)?\`\\s*\\|`, 'm'), `a table row for ${cls}`);
  }
  const text = flat(section);
  assert.deepEqual(missing(text, [/above its dot, cent(?:red|ered), on `--bg`/i,
    /the map shows pointing and keeping alike; the rows show which run is kept/i, /\blane\b/i, /\bcurve/i]), []);
  assert.doesNotMatch(text, /straight segments only/i);
  assert.doesNotMatch(text, /never run together/i);
  assert.doesNotMatch(text, /above right of its dot/i);
});

// ---- Slice 15 (R-qa-3, R-po-4): no "small runs" left on screen, and a lone Verifier note is said once ---------------
/** The `### heading` part of design-system.md, up to the next `### ` or `## ` (flattened), or ''. */
function designPart(heading) {
  const design = read('design-system.md');
  const at = design.indexOf(`\n### ${heading}\n`);
  return at < 0 ? '' : flat(design.slice(at + 1).split(/\n##+ /)[0]);
}

test('s15 (R-qa-3): the guide\'s The words paragraph names the Labs title, the new words, the refusals and what stays with the flag off', () => {
  const small = section(read('shape-it-first.md'), 'Small runs (`shaperSmallRuns`)');
  const words = flat(small.split(/\n\s*\n/).find((p) => p.trim().startsWith('**The words.**')) || '');
  assert.ok(words, 'a "**The words.**" paragraph in the Small runs section');
  assert.deepEqual(missing(words, [/["“]small runs["”]/, 'Shaper small runs', 'a chain of runs that each own a few requirements',
    'has no runs that own its requirements', 'the Shaper Labs switch is off', /flag off/i, /One reason/,
    'each run of this feature ships its own pull request']), []);
});

// Run 12: the Ship card on one row grid. The old sentences (a state line describing a disabled button, a visible
// acknowledged time) give way to the new ones.
test('the guide\'s Ship section states the sections, the count line, the row grid, Met by you and Change, Show and Hide, and the off Create PR', () => {
  const ship = smallPart('Ship');
  assert.deepEqual(missing(ship, ['To mark', 'Verifier notes', 'Checked by the runs and the Verifier', 'Everything is marked and answered',
    'Met by you', /\bChange\b/, /\bShow\b/, /\bHide\b/, 'Create PR', /\boff\b/i, /tooltip/i]), []);
  assert.equal(ship.includes('the disabled Ship button is described by that line'), false, 'Create is described by its own reason');
  assert.equal(ship.includes('An acknowledged note reads "acknowledged · 14:02".'), false, 'the time is in the tooltip only');
});

test('s15 (R-qa-3): design-system.md\'s Do and don\'t has the row that keeps "small runs" off the screen', () => {
  const table = section(read('design-system.md'), 'Do and don\'t');
  const row = table.split('\n').find((l) => l.startsWith('|') && l.includes('"small runs"')) || '';
  assert.ok(row, 'a table row naming "small runs"');
  const [, say, dont] = row.split('|');
  assert.deepEqual(missing(say, ['"a chain of runs that each own a few requirements"']), []);
  assert.deepEqual(missing(dont, ['"small runs"', /tooltip/i, /aria label/i]), []);
});

test('design-system.md\'s Ship card notes says Create carries its own reason and no reason line is drawn', () => {
  const part = designPart('Ship card notes');
  assert.deepEqual(missing(part, ['aria-description', /tooltip/i, /no (?:visible )?reason line/i]), []);
  assert.equal(/state line \(`\.ask-shipcard-stats`\)\s+says it and describes Create/.test(part), false, 'the old sentence is gone');
  assert.equal(part.includes('"from the Verifier"'), false, 'the card draws no such line');
});

// ---- Slice 16 (R-qa-4, R-qa-5): held and refused words, row word contrast, and the lane clear of every number ------
const sentencesOf = (part) => part.split(/(?<=\.)\s+/);

test('s16 (R-qa-4): Held resumes names the held words on the group line, in More ways to resume and on Resume, and one text per cause', () => {
  assert.deepEqual(missing(smallPart('Held resumes'), [
    'waiting for its turn', /group line/i, 'More ways to resume', /Waiting for its turn after run (?:N\b|\d)/, /`Waiting for its turn`/,
    /Goes on after run (?:N\b|\d)/, /Run (?:N|\d+) is still saving its work/, /Run (?:N|\d+) holds the turn/, /clash/i,
    'Not resumed: the cost limit is reached', 'not resumed: ',
  ]), []);
});

test('s16: The run words table has a cannot start row and a not resumed row', () => {
  const rows = (section(read('shape-it-first.md'), 'Small runs (`shaperSmallRuns`)').split('\n### The run words\n')[1] || '')
    .split('\n### ')[0].split('\n').filter((l) => l.startsWith('|'));
  assert.ok(rows.some((r) => /cannot start · waits for run (?:3|N) \(was canceled\)/.test(r)), 'a "cannot start · waits for run 3 (was canceled)" row');
  assert.ok(rows.some((r) => /`not resumed: /.test(r)), 'a "not resumed: …" row');
});

test('s16 (R-qa-5): the guide\'s Colour part gives the row words "waiting for you" and "failed" the stronger inks, for 4.5:1 on --bg', () => {
  assert.deepEqual(missing(designPart('Colour (checked)'), ['waiting for you', /\bfailed\b/, '--amber-ink-strong', '--red-ink-strong', /4\.5\s?:\s?1/, '--bg']), []);
});

test('s16: Show order and the guide\'s Run order map say the lane runs in the gap under its upper row, clear of every number', () => {
  for (const [where, part] of [['shape-it-first.md Show order', smallPart('Show order')], ['design-system.md Run order map', designPart('Run order map (checked)')]]) {
    const lane = sentencesOf(part).filter((s) => /\blane\b/i.test(s));
    assert.ok(lane.some((s) => /\bgap\b/i.test(s)), `${where}: the lane runs in the gap`);
    assert.ok(sentencesOf(part).some((s) => /\b(?:lane|link)\b/i.test(s) && /\b(?:clear of|never|no)\b[^.]*\bnumbers?\b/i.test(s)),
      `${where}: no link passes through a number`);
    assert.doesNotMatch(part, /lane midway under its upper row/i, `${where}: the old lane rule is gone`);
  }
});

// The run order map fits its card's width: the guide says so, with the limits and the names of its points.
test('Show order says the drawing fits its card\'s width, holds the 7px rule from 28px, keeps the first, last and current numbers and names each point', () => {
  const part = smallPart('Show order');
  assert.ok(part, 'the "### Show order" part');
  const sentences = sentencesOf(part);
  const says = (...res) => sentences.some((s) => res.every((re) => re.test(s)));
  assert.ok(says(/\bfits?\b/i, /\bwidth\b/i), 'the drawing fits its card\'s width');
  assert.ok(says(/\b28\s?px\b/i), 'the link rule holds from 28px spacing');
  assert.ok(says(/\bfirst\b/i, /\blast\b/i, /\bcurrent\b/i), 'the first, last and current runs keep their numbers');
  assert.ok(says(/\bpoint\b|\bdot\b/i, /\bnames?\b/i, /\bstate\b/i), 'each point names its run and state');
  assert.match(part, /screen reader/i);
  assert.doesNotMatch(part, /drawing is hidden from screen readers/i, 'the map is no longer hidden');
});

test('design-system.md\'s Run order map no longer says fixed px, a hidden map or a sideways scroll box', () => {
  const part = designPart('Run order map (checked)');
  assert.ok(part, 'the "### Run order map (checked)" section');
  assert.doesNotMatch(part, /Geometry is fixed px/i);
  assert.doesNotMatch(part, /The map is `aria-hidden`/i);
  assert.doesNotMatch(part, /sideways scroll box/i);
  const root = read('design-system.md').split('\n').find((l) => /^\|[^|\n]*\|\s*`\.rom`\s*\|/.test(l)) || '';
  assert.ok(root, 'a table row for `.rom`');
  assert.doesNotMatch(root, /\(`aria-hidden`/, 'the root row');
});

// Slice 18 (D12): where a chat-less feature's gaps are answered, and what outranks In review.
test('s18 (R-arch-4): the guide says a feature with no chat is answered on its feature page in the Worca UI', () => {
  assert.deepEqual(missing(smallPart('Runs stop, change and the Verifier'), [
    'A feature started without a chat has no feature card', 'answer on its feature page in the Worca UI',
  ]), []);
});

// Slice 19 (R-arch-4): Chat home's Answer on a chat-less feature's Verifier question lands on the feature page too.
test('s19 (R-arch-4): the guide says Answer on a chat-less feature\'s Verifier question opens its feature page', () => {
  assert.deepEqual(missing(flat(read('shape-it-first.md')), ['or on its Verifier\'s question, opens its feature page']), [], 'shape-it-first.md');
});

test('s18: the guide and the design system say a failed Verifier round or an open confirmation outranks In review', () => {
  const guide = flat(DOCS['shape-it-first.md'].text());
  assert.deepEqual(missing(guide, [/failed Verifier round or an open confirmation outranks In review/i]), [], 'shape-it-first.md');
  const design = flat(read('design-system.md'));
  assert.deepEqual(missing(design, [/failed Verifier round or an open confirmation outranks In review/i]), [], 'design-system.md');
});

test('ask screens s2 (R-po-6): Requirements first describes the flag-on card and Settings › Chat "Your role", and keeps the flag-off sentence; Who is asking points there', () => {
  const requirements = flat(section(read('shape-it-first.md'), 'Requirements first'));
  assert.ok(requirements.includes('You lead as'), 'the flag-off sentence stays');
  for (const term of ['shaperSmallRuns', 'Your role', 'Supported by', 'Settings › Chat', 'Shape requirements', 'saved lead, else Product']) {
    assert.ok(requirements.includes(term), `"${term}" in Requirements first`);
  }
  const small = section(read('shape-it-first.md'), 'Small runs (`shaperSmallRuns`)');
  const asking = flat((small.split('\n**Who is asking.**')[1] || '').split('\n### ')[0]);
  assert.ok(asking.includes('(#requirements-first)'), 'the Who is asking paragraph points at the card');
});

// Shaper ask screens, slice 3: the Guide job on Models, and the Guide switch and line in the composer.
test('ask screens s3 (R-arch-3): docs/models.md names the Guide job with its flag, under Helper jobs\' wording', () => {
  const blocks = read('models.md').split(/\n\n+/);
  assert.ok(blocks.some((b) => /\bRefiner\b/.test(b) && b.includes('shaperSmallRuns')), 'a paragraph names Refiner and shaperSmallRuns together');
  assert.match(read('models.md'), /^\|[^\n]*Helper jobs › Refiner\b[^\n]*\|/m, 'a Refiner row in the models table');
});

test('Refiner (R-arch-3): the Refiner paragraph of docs/models.md names the switch and the job, and says the setting, fields and codes keep guide', () => {
  const text = guideJob();
  assert.ok(text, 'a "*Refiner* is" paragraph, before the Requirements interview one');
  assert.deepEqual(missing(text, ["composer's Refiner switch", 'Helper jobs › Refiner',
    'The setting is stored as `guideModel`, and its API fields and error codes keep the `guide` name.']), []);
  assert.doesNotMatch(text, /Guide switch|Helper jobs › Guide/);
});

test('Refiner (R-arch-3): a Refiner paragraph, right after Who is asking, names the switch, the job and its messages and says guide stays in code', () => {
  const small = section(read('shape-it-first.md'), 'Small runs (`shaperSmallRuns`)');
  const paragraphs = small.split(/\n\s*\n/).map((p) => p.trim());
  const who = paragraphs.findIndex((p) => p.startsWith('**Who is asking.**'));
  assert.ok(who >= 0, 'the "**Who is asking.**" paragraph');
  const text = flat(paragraphs[who + 1] || '');
  assert.ok(text.startsWith('**Refiner.**'), 'a "**Refiner.**" paragraph after **Who is asking.**');
  assert.deepEqual(missing(text, [/\bswitch\b/i, 'Models › Jobs', /\bmessages\b/i, /\bfields\b/i, /error codes/i, /CSS classes/i, '`guide`']), []);
  assert.doesNotMatch(text, HOME_PATH);
});

// Shaper ask screens, slice 4: what the Guide job is asked and what it returns.
test('slice 4: the Guide paragraph of docs/models.md says what Guide is asked, what it returns and the 8000 limit', () => {
  const doc = read('models.md');
  const at = doc.indexOf('\n*Refiner* is ');
  const end = doc.indexOf('\nThe *Requirements interview* helper', at);
  assert.ok(at >= 0 && end > at, 'the Refiner paragraph, before the Requirements interview one');
  assert.deepEqual(missing(flat(doc.slice(at, end)), [/\bfive\b|\b5\b/i, /\bcovered\b/i, /\bquestion\b/i, /\bplain\b/i, /\btechnical\b/i,
    /\bsmall\b/i, /\bmedium\b/i, /\blarge\b/i, /\b8,?000\b/]), []);
});

// The quiet composer: nothing from Refiner before Send, and its switch in the composer's bar.
/** A home-directory path (a mock or scratch folder) never belongs in a doc. */
const HOME_PATH = /(?:^|[\s("'`])(?:~\/|\/Users\/|\/home\/)/;
/** The Small runs section's paragraphs, trimmed. */
const smallParagraphs = () => section(read('shape-it-first.md'), 'Small runs (`shaperSmallRuns`)').split(/\n\s*\n/).map((p) => p.trim());
const TIP_START = "Refiner fills in what your message leaves open, on the feature's card. Applies from your next message.";
const TIP_ENDS = ['(change it in Models › Jobs)', 'Runs on no model yet (pick one in Models › Jobs)'];

test('quiet composer: a Quiet composer paragraph after Refiner says nothing shows and no call is made before Send, the field keeps its height and the message is your own words', () => {
  const paragraphs = smallParagraphs();
  const refiner = paragraphs.findIndex((p) => p.startsWith('**Refiner.**'));
  const at = paragraphs.findIndex((p) => p.startsWith('**Quiet composer.**'));
  assert.ok(at >= 0, 'a "**Quiet composer.**" paragraph in the Small runs section');
  assert.ok(refiner >= 0 && at > refiner, 'after **Refiner.**');
  const text = flat(paragraphs[at]);
  assert.deepEqual(missing(text, [/before (you press )?Send/i, /\bnothing\b/i, /\bno\b[^.]*\bcall/i, /\bheight\b/i, /\bown words\b/i]), []);
  assert.doesNotMatch(text, HOME_PATH);
  const small = flat(DOCS['shape-it-first.md'].text());
  assert.deepEqual(['Write it out', 'Checking your prompt', 'Undo', 'Guide checks.', 'Guide rows.'].filter((t) => small.includes(t)), []);
  const whole = flat(read('shape-it-first.md'));
  assert.deepEqual(['Write it out', 'Checking your prompt', 'the composer says the size in words'].filter((t) => whole.includes(t)), []);
});

test('Refiner: the paragraph names the switch in the bar before the model picker and quotes both tip sentences', () => {
  const text = flat(smallParagraphs().find((p) => p.startsWith('**Refiner.**')) || '');
  assert.ok(text, 'the "**Refiner.**" paragraph');
  assert.deepEqual(missing(text, [/composer's bar/i, /before the model picker/i, TIP_START, ...TIP_ENDS]), []);
});

test('design system: Composer bar describes the switch before the model picker with its wrapping tip, and no Guide line or rows', () => {
  const bar = designPart('Composer bar');
  assert.deepEqual(missing(bar, ['.ask-guide-sw', '[data-ask-model-btn]', /flex:\s?none/, 'data-tip', 'aria-description']), []);
  assert.deepEqual(['.ask-guide-rows', '.ask-guide-t', '.ask-guide-fold', '.ask-guide-do', '.ask-guide-ans', 'Sending works as it is.', 'Write it out']
    .filter((t) => bar.includes(t)), []);
  assert.doesNotMatch(bar, HOME_PATH);
});

test('chat-home\'s Guide bullet names the switch in the docked bar and nothing before Send', () => {
  const bullet = flat(section(read('chat-home.md'), 'Ask worca beside the page')
    .split(/\n(?=- |\n|## )/).find((b) => /^- \*\*(Guide|Refiner)\.\*\*/.test(b)) || '');
  assert.ok(bullet, 'a "- **Guide.**" bullet');
  assert.deepEqual(missing(bullet, [/\bswitch\b/i, /\bbar\b/i, /before (you press )?Send/i, /\bnothing\b|\bno\b[^.]*\b(call|line)/i]), []);
  assert.deepEqual(['Write it out', 'Undo', 'Add on a gap row', 'Large: several runs', '2 seconds'].filter((t) => bullet.includes(t)), []);
  assert.doesNotMatch(bullet, HOME_PATH);
});

test('models.md\'s Refiner paragraph says the composer makes no Refiner call before Send', () => {
  const text = guideJob();
  assert.ok(text, 'the "*Refiner* is" paragraph');
  assert.deepEqual(missing(text, [/composer makes no Refiner call before (you press )?Send/i]), []);
  assert.deepEqual(['Write it out', 'Add on a gap row', 'composer shows the size'].filter((t) => text.includes(t)), []);
});

/** The `*Refiner* is …` paragraph of docs/models.md, up to the Requirements interview one (flattened), or ''. */
function guideJob() {
  const doc = read('models.md');
  const at = doc.indexOf('\n*Refiner* is ');
  const end = doc.indexOf('\nThe *Requirements interview* helper', at);
  return at >= 0 && end > at ? flat(doc.slice(at, end)) : '';
}
test('the guides call the level Effort, and shape-it-first says a marked feature with the flag off still reads "Care"', () => {
  assert.deepEqual({
    record: missing(smallPart('Effort and its record'), [/reads "Care"/]),
    flagRow: missing(slices['feature-flags.md'], ['Effort, fixed after Start']),
    levels: missing(read('ui-levels.md'), ['the Effort row', 'the Effort dial']),
    oldHeading: /\n### Care and its record\n/.test(read('shape-it-first.md')),
  }, { record: [], flagRow: [], levels: [], oldHeading: false });
});

test('the first step\'s sentence: Effort and its record quotes it with its runs and the one without an estimate; the flag row names it', () => {
  assert.deepEqual({
    care: missing(smallPart('Effort and its record'), [/about \d+ story criteria\. Worca writes them down first, then builds in about \d+ runs/,
      'Worca writes the story criteria down first, then builds.']),
    flagRow: missing(slices['feature-flags.md'], [/the first step['’]s sentence/]),
  }, { care: [], flagRow: [] });
});

test('The first step: a paragraph after While Refiner reads says the head detail, the title, the sentence, the Effort row, the fold, Then and the one button', () => {
  const paragraphs = smallParagraphs();
  const reads = paragraphs.findIndex((p) => p.startsWith('**While Refiner reads.**'));
  const at = paragraphs.findIndex((p) => p.startsWith('**The first step.**'));
  assert.ok(at >= 0, 'a "**The first step.**" paragraph in the Small runs section');
  assert.ok(reads >= 0 && at > reads, 'after **While Refiner reads.**');
  const text = flat(paragraphs[at]);
  assert.deepEqual(missing(text, [/pick the effort/i, /check the story and start/i, /\btitle\b/i, /\bsentence\b/i, /\bStory\b/,
    'Story not ready', 'fixed after Start', /\b520\b/, 'Gives up', /\bModels\b/, 'Estimate and what', /\bThen\b/, 'Start shaping']), []);
  assert.doesNotMatch(text, /Start requirements/);
  assert.doesNotMatch(text, HOME_PATH);
});

test('The first step: the flag row\'s Off part says a Start step already asked keeps the size it was asked with', () => {
  const row = slices['feature-flags.md'];
  const at = row.indexOf(' Off, ');
  assert.ok(at >= 0, 'the row\'s Off part');
  assert.deepEqual(missing(row.slice(at), [/keeps the size it was asked with/]), []);
});

// ---- Overview status card (slice 4, R-po-2): the card's parts, its readings and the PR actions in ⋯ ----------------
test('overview card guide: the card\'s parts in order, the branch and Pull request readings, and the Project row', () => {
  const small = slices['shape-it-first.md'];
  assert.deepEqual(missing(small, [/Where the work is/, /\d+ of \d+ runs done|\{d\} of \{n\} runs done/i, /Goal[^.]*Effort[^.]*Story criteria/,
    'Nothing is in it yet', /runs are in it/, 'Opens at Ship', /Opens after your/, /is open/, /are open/, /base branch/i,
    // Slice 10 (R-ux-6, R-qa-6): one bar, the stage said in words, and the role badges on one axis.
    /runs done" bar|\bone bar\b/i, /Run 6 of 9 · Build/, /badges? (?:share|on) one (?:left edge|axis)/i, /648px/, /Project row/i,
    // Slice 5: the Project row, then the four tiles, in place of the Runs and Total cost facts.
    /Project row[^.]*tiles[^.]*runs done[^.]*story criteria built[^.]*cost[^.]*time/i]), []);
  assert.doesNotMatch(small, /Project row and the other facts/, 'the Runs and Total cost rows are gone from this Overview');
  assert.doesNotMatch(small, /The run going now/, 'the current run\'s bar is gone from this Overview');
  assert.doesNotMatch(small, /Run \d+ reviewing · next: run/, 'the state line examples use the new wording');
});

test('overview card guide: the status head has the one main button, the Effort row says the runs and Worca\'s reason, and the PR actions sit in ⋯', () => {
  const small = slices['shape-it-first.md'];
  assert.deepEqual(missing(small, [/status head[^.]*\b(?:one|1) main\b/i, /Effort row[^.]*runs[^.]*reason|Effort row[^.]*reason[^.]*runs/i,
    /View PR[^.]*⋯|⋯[^.]*View PR/]), []);
  assert.doesNotMatch(small, /status head has no button/i);
  assert.doesNotMatch(small, /Its head button reads/, 'the feature page\'s head has no Create PR any more');
});

test('next step guide: the Runs list bullet says the next step as text with the row\'s time and no button', () => {
  const bullet = smallPart('The four places').split(/ - \*\*/).find((b) => /Runs list group row\*\*/.test(b)) || '';
  assert.ok(bullet, 'the Runs list bullet');
  assert.deepEqual(missing(bullet, [/next step|Your turn/i, /\btime\b/i, /no button/i]), []);
});

test('design system: Route names the feature page\'s three rows, and Card head says its status head holds the one main, hidden while a stop is open', () => {
  assert.deepEqual({
    route: missing(designPart('Route'), [/feature (?:page|layout)/i, /branch[^.]*Pull request[^.]*base/i]),
    cardHead: missing(designPart('Card head'), [/feature page[^.]*\b(?:one|1) (?:main|primary)/i,
      /hidden[^.]*stop[^.]*open|stop[^.]*open[^.]*hidden/i]),
  }, { route: [], cardHead: [] });
  assert.doesNotMatch(designPart('Card head'), /status head has no button/i);
});

// ---- Overview roles (slice 6, R-ux-2): the role row and the narrowed runs -----------------------------------------
const BADGE_ORDER = /your mark[\s\S]{0,250}?\basks\b[\s\S]{0,250}?\bbuilding\b[\s\S]{0,250}?\bdone\b[\s\S]{0,250}?\bshaping\b[\s\S]{0,250}?\bsupports\b/;

test('design system: the Role row section, after Stat tiles, names the module, its test, the parts and the badge order', () => {
  const design = read('design-system.md');
  const at = design.indexOf('\n### Role row (checked)\n');
  assert.ok(at >= 0, 'the section "### Role row (checked)"');
  assert.ok(at > design.indexOf('\n### Stat tiles (checked)\n'), 'after "Stat tiles (checked)"');
  const part = designPart('Role row (checked)');
  assert.deepEqual(missing(part, ['ui/public/shape/overview-roles.mjs', 'test/ui-shape-overview-roles.test.mjs', BADGE_ORDER,
    ...['ov-roles', 'ov-role', 'ov-role-name', 'badge', 'ov-role-count', 'gpage-narrow', 'gpage-narrow-line', 'gpage-narrow-all']
      .map((c) => `\`.${c}\``),
    /peach/, /green/, /grey/, /648px/, '--ov-role-name', 'aria-pressed', /polite/i, /0 runs/, /focus/i]), []);
  // Slice 10 (D17): the prose and the table say the same CSS: one column up to a 648px card, not 520px.
  assert.doesNotMatch(part, /520px/, 'no line of the section keeps the old one-column width');
});

test('design system: Status dot and symbols names the role row\'s static peach dot as an exception', () => {
  assert.deepEqual(missing(designPart('Status dot and symbols (checked)'), [/role row[^.]*peach[^.]*(?:static|no pulse|never pulses|does not pulse)|role row[^.]*(?:static|no pulse|never pulses|does not pulse)[^.]*peach|peach[^.]*role row[^.]*(?:static|no pulse|never pulses|does not pulse)/i]), []);
});

test('overview roles guide: the roles, their badge order and count, and narrowing the runs in both wordings', () => {
  assert.deepEqual(missing(slices['shape-it-first.md'], [/asking role/i, BADGE_ORDER, /\{b\} of \{m\}|\d+ of \d+ criteria built/,
    /Design · \d+ runs?|\{Role\} · \{n\} runs/, 'Show all', /R-[a-z]+-\d+ · Review · fixing 1 finding/, /["“]2 criteria["”]/,
    'waiting for you']), []);
});

test('narrowed rows in both docs: the ids, then the row\'s own word, none for a done run; no "· built" or "· building"', () => {
  /** From "Pressing a role narrows" to the sentence on a role with no run. */
  const narrowing = (text) => {
    const at = text.indexOf('Pressing a role narrows');
    const end = text.indexOf('A role with', at);
    return at < 0 || end < 0 ? '' : text.slice(at, end);
  };
  for (const [name, text] of [['shape-it-first.md', slices['shape-it-first.md']], ['design-system.md', designPart('Role row (checked)')]]) {
    const part = narrowing(text);
    assert.ok(part, `${name}: the narrowing sentences, from "Pressing a role narrows" to "A role with"`);
    assert.deepEqual(missing(part, [/R-ux-1, R-ux-2["”]/, /["“]R-ux-3 · Review · fixing 1 finding["”]/, /["“]2 criteria["”]/]), [], name);
    assert.doesNotMatch(part, /· buil(t|ding)\b/, name);
    assert.doesNotMatch(part, /\bone word\b/, `${name}: a narrowed row adds no state word of its own`);
  }
});

// ---- One anatomy for every stop (R-arch-1): the four parts and the plan-check row, then the row for no check ---------
test('stop anatomy guide: "One anatomy for every stop" gives the four parts, the off reason and the plan-check row in both wordings', () => {
  const small = DOCS['shape-it-first.md'].text();
  const at = small.indexOf('\n### One anatomy for every stop\n');
  assert.ok(at >= 0, 'the heading "### One anatomy for every stop" under Small runs');
  assert.ok(at > small.indexOf('\n### Open stops on the card\n'), 'after "Open stops on the card"');
  const part = smallPart('One anatomy for every stop');
  assert.deepEqual(missing(part, [/Your turn:/, /main button/i, /Then:/, /(?:at most one )?other button/i, /at most one/i,
    /tooltip/i, /aria-description/,
    // The plan check, technical and plain (a run number or title may be written as a placeholder or an example).
    /Your turn: run [^|]{1,20}?['’]s plan failed [^|]{1,40}?checks?/,
    /Re-plan run [^|]{1,20}? for the [^|]{1,30}?failed checks?/,
    /Build run [^|]{1,20}?['’]s plan as it is/,
    /Your turn: the plan of [^|]{1,60}? failed [^|]{1,40}?checks?/,
    /Re-plan it for the [^|]{1,30}?failed checks?/,
    'Build the plan as it is',
    'the Planner rewrites the plan, then the run builds',
    // The check that could not run.
    /Your turn: run [^|]{1,20}?['’]s plan check could not run/,
    /Your turn: the plan check of [^|]{1,60}? could not run/]), []);
  assert.ok(part.search(/plan check could not run|plan check of [^|]{1,60}? could not run/) > part.search(/plan failed/),
    'the could-not-run row sits under the plan-check row');
});

// ---- slice 8 (R-qa-2): the other run stops of D7 in the same guide, in both wordings ----------------------------------
const RUN_STOP_ROWS = {
  'requirement change with a new text': [/Your turn: change [^|]{1,40}?\?/, /Change [^|]{1,40}? and re-plan run/, 'Change it and re-plan',
    /Keep [^|]{1,40}? as agreed/, 'Keep it as agreed'],
  'its Then variants': [/changes? now; run [^|]{1,20}? plans from the new text\. No undo\./, /stops and re-plans\. No undo\./,
    /run [^|]{1,20}? is added\. No undo\./, 'the criterion changes now; one run is added. No undo.'],
  'requirement change with no text': [/Your turn: keep [^|]{1,40}? or stop run/, 'Your turn: keep the criterion or stop this run',
    /Keep [^|]{1,40}? and build run/, 'Keep it and build', /run [^|]{1,20}? builds the plan as written\./, /Stop run [^|]{1,20}? so [^|]{1,40}? can change/,
    'Stop this run so it can change'],
  outline: [/Your turn: the outline does not fit run/, /Your turn: the outline does not fit (?!run )/, /Build run [^|]{1,20}? as outlined/,
    'Build it as outlined', 'the plan is built as written', 'Stop this run'],
  'a role objects': [/Your turn: [^|]{1,40}? objects? in run/, /Your turn: [^|]{1,40}? objects? on /, /Run one more fix cycle for/,
    'fixers and reviewers run once more. It can be paused.', /Accept run [^|]{1,20}? with [^|]{1,30}? open/, /Accept it with [^|]{1,30}? open/],
  'the Implementer objects': [/Your turn: the Implementer objects to run [^|]{1,20}?['’]s plan/, 'Your turn: the Implementer objects to the plan of',
    /Build run [^|]{1,20}?['’]s plan as written/, 'Build the plan as written', /Re-plan run [^|]{1,20}? for this concern/, 'Re-plan it for this concern'],
  'held on a clash': [/Your turn: settle the clash in run/, 'Your turn: settle a clash before', /Start run [^|]{1,20}? after settling the clash/,
    'Start it after settling the clash', /once runs [^|]{1,30}? no longer clash/, 'it starts once the two no longer clash'],
  'held by Ask before each run': ['Ask before each run', /Your turn: start run/, /Start run [^|]{1,20}? now/, 'Start it now',
    /run [^|]{1,20}? starts and the rest follow/, 'it starts and the rest follow'],
  'run stopped': [/Your turn: run [^|]{1,20}? stopped/, /Your turn: (?!run )[^|]{1,60}? stopped/, /Resume run/, 'Resume the run', /after run/,
    /run [^|]{1,20}? goes on and takes in finished work first/, 'the run goes on and takes in finished work first', 'Re-plan the rest'],
};

test('stop anatomy guide: every other run stop of D7 is listed in both wordings, with where held and stopped stops sit', () => {
  const part = smallPart('One anatomy for every stop');
  for (const [name, terms] of Object.entries(RUN_STOP_ROWS)) assert.deepEqual(missing(part, terms), [], name);
  assert.match(part, /held[^|]{0,200}?(?:controls|stop list|footer|failed (?:run's )?line)/i, 'where the held stop sits');
  assert.match(part, /stopped[^|]{0,200}?(?:footer|stop list|failed (?:run's )?line)/i, 'where the stopped stop sits');
});

// ---- slice 9 (R-po-4): the Start, Requirements, Prototype and Split rows of D7, in the same guide --------------------
const STEP_STOP_ROWS = {
  start: ['Your turn: pick the effort', 'Start shaping', /the roles write the criteria\./],
  requirements: [/Your turn: agree [^|]{1,20}? criteri(?:on|a)\b/, /\bAgree [^|]{1,20}? criteri(?:on|a)\b/,
    'the prototype is offered. A criterion can still change later', 'the runs are proposed. A criterion can still change later', 'Ask for changes'],
  'requirements, a check fails': [/Your turn: fix [^|]{1,20}? criteri(?:on|a)\b/, /Ask for changes to [^|]{1,20}? criteri(?:on|a)\b/, 'the roles write another round'],
  'prototype offered': ['Your turn: prototype the screens first?', 'Build the prototype', /Design['’]s agents build the screens; you confirm before the split/,
    'Skip the prototype'],
  'prototype offered, Lean': ['Your turn: skip the prototype?', 'the split follows now. Cannot be undone'],
  'prototype did not build': ['Your turn: the prototype did not build', 'Build the prototype again', 'Design starts a fresh build'],
  'prototype built': ['Your turn: confirm the prototype', /Confirm the prototype of [^|]{1,20}? screens?/,
    'this version becomes the reference; the split follows. No undo.', 'Send remark'],
  'a remark changes a requirement': [/Change [^|]{1,40}? and rebuild its screens/, 'Change it and rebuild its screens',
    'the criterion is rewritten and Design rebuilds its screens', /Keep [^|]{1,40}? as it is(?! agreed)/, 'Keep it as it is'],
  split: [/Your turn: approve [^|]{1,20}? runs/, /Start [^|]{1,20}? runs, one after another/, 'run 1 starts now, the rest follow. Pause and Stop stay'],
  'split, objections open': [/Your turn: [^|]{1,20}? objections? (?:is|are) open/, /Start [^|]{1,20}? runs and keep the split/,
    /run 1 starts now\. Recorded as [^|]{1,20}? objections? kept/],
  'split, a rule nobody can waive': ['Your turn: fix the split'],
  'split, one run left': ['Your turn: plan it as one?', 'Plan it as one', 'the whole task is planned as one run'],
};

test('stop anatomy guide: the twelve Start, Requirements, Prototype and Split rows of D7 are listed in both wordings', () => {
  const part = smallPart('One anatomy for every stop');
  for (const [name, terms] of Object.entries(STEP_STOP_ROWS)) assert.deepEqual(missing(part, terms), [], name);
});

test('stop anatomy guide: it says what moved to the card\'s menu on the Split and Prototype steps', () => {
  const part = smallPart('One anatomy for every stop');
  assert.deepEqual(missing(part, [/menu|⋯/, /Don['’]t split \(plan it as one\)/, 'Fix all']), []);
});

test('design system: the Stop anatomy section names the feature controls and stop list hosts; a held stop has no other button', () => {
  const part = designPart('Stop anatomy (checked)');
  assert.deepEqual(missing(part, ['ui/public/shape/feature-actions.mjs', 'ui/public/shape/stop-list.mjs', /held stop[^.]{0,40}?no other button/i]), []);
});

test('design system: the Stop anatomy section names its module, test, description, parts and off state', () => {
  const part = designPart('Stop anatomy (checked)');
  assert.ok(part, 'the "### Stop anatomy (checked)" section');
  assert.deepEqual(missing(part, ['ui/public/shape/stop-anatomy.mjs', 'test/ui-shape-stop-anatomy.test.mjs', 'ui/public/shape/step-card.mjs',
    'src/shared/shape/stop-description.mjs', '`.stopa-actions`', '`.stopa-then`', '`.stopa-main`', '`.stopa-other`',
    /Then:/, /at most one/i, 'aria-disabled', 'aria-description', /360/]), []);
});

// ---- Run 10 (D5, D6, D10, D7's Ship rows): the Verifier rows, picks naming the main, the closed failed line, Ship ----
const VERIFIER_STOP_ROWS = {
  'verifier gaps': [/Your turn: answer [^|]{1,20}? gaps?/, /Add [^|]{1,30}?fix runs?, then check again/, /Ship with [^|]{1,20}? gaps?/,
    /Change [^|]{1,30}?, then check again/, /the fix run(?:s|\(s\))? start(?:s|\(s\))? without asking; the Verifier checks again\./,
    'listed at Ship with your reason', 'a change run builds the new text; the Verifier checks again', 'Why it can ship as is first',
    'The criterion as it should read first'],
  'verifier stopped': ['Your turn: the Verifier stopped', 'The check did not finish. Nothing is added or shipped until it runs again.',
    'Run the Verifier check again', 'a fresh check starts.'],
};

test('stop anatomy guide: the Verifier gaps and Verifier stopped rows are listed, with their off reasons', () => {
  const part = smallPart('One anatomy for every stop');
  for (const [name, terms] of Object.entries(VERIFIER_STOP_ROWS)) assert.deepEqual(missing(part, terms), [], name);
});

test('stop anatomy guide: picks name the main button, and a failed run\'s line opens on a press', () => {
  const part = smallPart('One anatomy for every stop');
  assert.deepEqual(missing(part, [/picks?[^.|]{0,120}?main button|main button[^.|]{0,120}?picks?/i,
    /failed[^.|]{0,160}?(?:opens? on a press|press(?:ing)?[^.|]{0,40}?opens?|paints? closed|closed (?:until|when))/i]), []);
});

test('guide: the Ship rows are written, and say the Ship card draws them', () => {
  const small = flat(DOCS['shape-it-first.md'].text());
  const at = small.indexOf('Ship rows');
  assert.ok(at >= 0, 'a "Ship rows" paragraph under Small runs');
  const rows = small.slice(at, at + 700);
  assert.deepEqual(missing(rows, [/description/i, /card[^.]{0,80}?\bdraws?\b|\bdraws?\b[^.]{0,80}?card/i]), []);
  assert.equal(/does not draw|not yet|a later run/i.test(rows), false, 'the card draws them now');
});

test('design system: Stop anatomy says the main follows the picks, and names the stopped run\'s line with no buttons', () => {
  const part = designPart('Stop anatomy (checked)');
  assert.deepEqual(missing(part, [/main[^.|]{0,80}?follows[^.|]{0,40}?picks?|picks?[^.|]{0,80}?main/i, '.stop-home',
    /no buttons?/i]), []);
});

test('next step guide: the Ship rows paragraph says the summarised main in the status head and the place each opens', () => {
  const text = DOCS['shape-it-first.md'].text();
  const at = text.indexOf('Ship rows');
  assert.ok(at >= 0, 'a "Ship rows" paragraph under Small runs');
  const para = flat(text.slice(at).split(/\n\s*\n/)[0]);
  assert.deepEqual(missing(para, [/Mark (?:\{n\}|\d+) criteria/, /Answer (?:\{k\}|\d+) notes?/, /status head/i,
    /first open mark/i, /first (?:open|unanswered) note/i]), []);
});

// Run 13 (R-ux-3): the Requirements tab's role icons, folds and plain wording are written down.
test('s13: the docs state the Requirements tab\'s role icons, \'{n} · {k} met · {o} open\', all-met starts shut, and plain without the id column', () => {
  const small = DOCS['shape-it-first.md'].text();
  const para = small.split(/\n\s*\n/).map(flat).find((p) => /Requirements tab/.test(p) && p.includes('{n} · {k} met · {o} open')) || '';
  assert.ok(para, 'a Requirements-tab paragraph in the Small runs section with "{n} · {k} met · {o} open"');
  assert.deepEqual(missing(para, [/\bicons?\b/i, /named (?:by|after|with) (?:the |its )?role|the role['’]s name/i, /\b(?:shut|closed)\b/i, /plain/i,
    /\b(?:no|without(?: the| an?)?) (?:requirement )?ids?\b/i]), []);
  // The tab's own words: a waiting row names no role.
  assert.deepEqual(missing(flat(small), [/waiting for you to confirm["”`'](?:[^·]|$)/]), []);
  const part = designPart('Ship row grid (checked)');
  const row = read('design-system.md').split('\n').find((l) => l.startsWith('| Requirements tab |')) || '';
  assert.ok(row, 'a "Requirements tab" row in the Ship row grid\'s part table');
  assert.ok(row.includes('`.shape-feature-reqs.is-grid`') || row.includes('.shape-feature-reqs.is-grid'), row);
  assert.ok(part.includes('.shape-feature-reqs.is-grid'), 'under the Ship row grid heading');
  assert.match(part, /fold head[^|]*icon|icon[^|]*fold head/i, 'the fold head\'s icon sentence');
});

// Shaper small runs slice 15 (R-po-6): a Verifier note is answered Accept, Fix now or Later.
test('s15: the guide\'s Ship part names the three answers, their answered forms, one answer per note and the finisher\'s hold', async () => {
  const { NOTE_ANSWERS } = await import('../src/shared/shape/note-answers.mjs');
  const words = Object.values(NOTE_ANSWERS).flatMap((a) => [a.label, a.done]);
  assert.deepEqual(missing(smallPart('Ship'), [...words, /one answer/i, /your answer to the Verifier's note/]), []);
});

test('s15: design-system.md says a note\'s answer group reuses the .seg mark pattern and the quiet Change', () => {
  const design = read('design-system.md');
  const part = (heading) => {
    const at = design.indexOf(`\n### ${heading}\n`);
    assert.ok(at >= 0, `the heading "### ${heading}"`);
    const rest = design.slice(at + 1);
    const next = rest.indexOf('\n### ', 1);
    return flat(next < 0 ? rest : rest.slice(0, next));
  };
  assert.deepEqual(missing(`${part('Ship card notes')} ${part('Ship row grid (checked)')}`, [/\.seg\b/, 'Fix before shipping', 'Change']), []);
});

test('J1–J7: the docs name the notes sentence, the consequence tips, Accept all, the arrow keys with Home and End, and the 520px column', async () => {
  const { NOTE_ANSWERS } = await import('../src/shared/shape/note-answers.mjs');
  assert.deepEqual(missing(smallPart('Ship'), [/Say what happens to each before you ship/, ...Object.values(NOTE_ANSWERS).map((a) => a.tip),
    'Accept all', /arrow keys?/i, /\bHome\b/, /\bEnd\b/, /\b520\s?px\b/]), []);
  assert.deepEqual(missing(`${designPart('Ship card notes')} ${designPart('Ship row grid (checked)')}`,
    ['.ask-shipcard-sect-lead', '.ask-shipcard-pick', 'Accept all', '--hover-on-field', /\b520\s?px\b/]), []);
});

test('J8: the guide\'s Decisions tab part says a note row reads "Verifier note {i}: accepted"', () => {
  const para = DOCS['shape-it-first.md'].text().split(/\n\s*\n/).map(flat).find((p) => p.startsWith("The feature page's Decisions tab draws")) || '';
  assert.ok(para, 'the Decisions tab paragraph');
  assert.deepEqual(missing(para, [/Verifier note (?:\{i\}|\d+): accepted/]), []);
});

test('s15: feature-files.md lists the note-answer route module', () => {
  assert.deepEqual(missing(read('feature-files.md'), ['`ui/routes/shape/note-answers.mjs`']), []);
});

// Shaper small runs slice 16 (R-po-6): Fix now adds runs, and Ship waits for them.
test('s16: the guide\'s Ship part names the add, "fix run added" with "Fix run {n}" and Change gone, and that Away mode, --yes and the finisher never answer', () => {
  assert.deepEqual(missing(smallPart('Ship'), [
    /fix run added/,
    /Fix run (?:\{n\}|\d+(?!\d))(?! added)/,
    /Change is gone once the run is added/i,
    /Away mode, `--yes` and the finisher never answer a note or add its fix run/,
  ]), []);
});

test('s16: the guide writes the D7 row "Ship: a fix run chosen" and the Decisions line of a Fix now answer', () => {
  const small = flat(DOCS['shape-it-first.md'].text());
  assert.deepEqual(missing(small, [
    /a fix run chosen/i,
    /Your turn: add (?:1|\{a\}) fix run/,
    /Add (?:1|\{a\}) fix run(?:\(s\))?, then check again/,
    /fix runs?(?:\(s\))? starts?(?:\(s\))? and the Verifier checks again/i,
    /Note (?:\{i\}|\d+) → Fix run (?:\{n\}|\d+) added · decided by you/,
  ]), []);
});

test('s16: design-system.md says an added note has no Change, and the Ship main reads the fix label with no PR icon', () => {
  assert.deepEqual(missing(designPart('Ship card notes'), [/fix run added/, /Fix run (?:\{n\}|\d+(?!\d))(?! added)/, /\bno\b[^.]{0,30}Change|Change is gone|without (?:a |the )?Change/i]), []);
  assert.deepEqual(missing(designPart('Ship row grid (checked)'), ['ship-fix-runs', /\bno\b[^.]{0,30}icon|without (?:a |the )?[^.]{0,20}icon/i]), []);
});

// Shaper small runs slice 17 (R-po-6, R-sec-2): the closing docs pass.
/** The rows of the D7 table(s) under "One anatomy for every stop", as cells: [stop or step, wording, title, main, other, then]. */
function anatomyRows() {
  const small = DOCS['shape-it-first.md'].text();
  const at = small.indexOf('\n### One anatomy for every stop\n');
  assert.ok(at >= 0, 'the "### One anatomy for every stop" part');
  const rest = small.slice(at + 1);
  const end = rest.indexOf('\n### ', 1);
  return (end < 0 ? rest : rest.slice(0, end)).split('\n')
    .filter((l) => l.startsWith('|') && !/^\|\s*-{3}/.test(l) && !/^\|\s*(Stop|Step)\s*\|\s*Wording\s*\|/.test(l))
    .map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));
}
const SHIP_ROWS = {
  'marks open': { title: /^Your turn: mark (?:\d+|\{n\}) criteri(?:on|a)$/ },
  'notes open': { title: /^Your turn: answer (?:\d+|\{n\}|\{k\}) notes?$/ },
  'a fix run chosen': { title: /^Your turn: add (?:\d+|\{a\}) fix runs?(?:\(s\))?$/, main: /Add (?:\d+|\{a\}) fix runs?(?:\(s\))?, then check again/,
    then: /fix runs?(?:\(s\))? starts?(?:\(s\))? and the Verifier checks again/ },
  'ready, one PR': { title: /^Your turn: create the PR$/, main: /Create PR/, then: /the branch is pushed and one PR opens\. No agents run\./ },
  'ready, N PRs': { title: /^Your turn: create (?:\d+|\{[a-zA-Z]\}) PRs$/, main: /Create (?:\d+|\{[a-zA-Z]\}) PRs/,
    then: /the branches are pushed and (?:\d+|\{[a-zA-Z]\}) stacked PRs open\. No agents run\./ },
};

test('s17 D21: the D7 table has a row for each Ship state: marks open, notes open, a fix run chosen, ready with one PR and with several', () => {
  const rows = anatomyRows();
  for (const [name, want] of Object.entries(SHIP_ROWS)) {
    const row = rows.find((c) => want.title.test(c[2] || ''));
    assert.ok(row, `a table row for Ship: ${name}`);
    assert.equal(row.length, 6, `${name}: all six cells`);
    if (want.main) assert.match(row[3], want.main, `${name}: main`);
    if (want.then) assert.match(row[5], want.then, `${name}: Then`);
  }
});

test('s17 D21: every D7 row names its wording (technical, plain or both), and each technical row has its plain partner', () => {
  const rows = anatomyRows();
  assert.ok(rows.length > 20, `the table's rows (${rows.length})`);
  rows.forEach((c, i) => {
    assert.ok(['technical', 'plain', 'both'].includes(c[1]), `row ${i + 1} wording "${c[1]}": ${c.join(' | ')}`);
    assert.ok(c[2], `row ${i + 1} has a title: ${c.join(' | ')}`);
    if (c[1] === 'technical') assert.deepEqual([rows[i + 1]?.[0], rows[i + 1]?.[1]], ['', 'plain'], `the plain partner of: ${c.join(' | ')}`);
  });
});

test('s17: a Follow-ups paragraph names the last PR of a stack, both dialog sentences, the count line, the warning and the shipped card', () => {
  const small = DOCS['shape-it-first.md'].text();
  const lead = /^(?:\*\*|#{3,4} )Follow-ups\b/m.exec(small);
  assert.ok(lead, 'a "Follow-ups" paragraph under Small runs');
  const rest = small.slice(lead.index);
  const end = rest.indexOf('\n### ', 1);
  const part = flat(end < 0 ? rest : rest.slice(0, end));
  assert.deepEqual(missing(part, ['Follow-ups:',
    /last (?:PR|pull request) (?:of|in) (?:a|the) stack|last stacked (?:PR|pull request)|stack['’]s last (?:PR|pull request)/i,
    /(?:1 follow-up is|\{n\} follow-ups are) listed in the pull request/,
    /cannot be listed in stacked pull requests here; choose One to list (?:it|them)/,
    /count line/i, /follow-ups not listed in its pull request/, /toast/i, /withheld/i, /escape/i,
    'accepted · follow-up', /shipped card/i, /Decisions/, /Azure/, /Bitbucket/]), []);
});

test('s17: the guide\'s Ship part says where a Later note goes', () => {
  assert.deepEqual(missing(smallPart('Ship'), [/Follow-ups/]), []);
});

test('s17 R-po-3: every "Care" left in docs/shape-it-first.md is in a flag-off statement', () => {
  const lines = read('shape-it-first.md').split('\n');
  const from = lines.findIndex((l) => l.startsWith('**A feature with the marker, flag off.**'));
  const to = lines.findIndex((l) => l.startsWith('**Every feature, flag off.**'));
  assert.ok(from >= 0 && to > from, 'the "A feature with the marker, flag off" part');
  const stray = lines.filter((l, i) => /\bCare\b/.test(l) && !/flag off/i.test(l) && !(i >= from && i < to));
  assert.deepEqual(stray, []);
});

test('s17: design-system.md names the dialog\'s Follow-ups zone and the shipped card\'s note rows', () => {
  assert.deepEqual(missing(read('design-system.md'), ['.shipit-follow-ups']), []);
  assert.deepEqual(missing(designPart('Ship card notes'), [/shipped/i, 'accepted · follow-up', /\bShow\b/]), []);
});

// ---- R-po-4: a planning run's open step in its Runs list row, before its feature exists -------------------------------
/** The sentences of flattened `text`. */
const sentences = (text) => flat(text).split(/(?<=[.!?])\s+(?=[A-Z`*(])/);

test('next step guide: the Runs list bullet says the planning run\'s row reads its step before a feature exists', () => {
  const bullet = smallPart('The four places').split(/ - \*\*/).find((b) => /Runs list group row\*\*/.test(b)) || '';
  assert.ok(bullet, 'the Runs list bullet');
  assert.ok(sentences(bullet).some((x) => /planning run/i.test(x) && /\b(?:before|until|while|no)\b[^.]*\bfeature\b/i.test(x) && /\bstep\b|Your turn/i.test(x)),
    'one sentence: the planning run\'s row, no feature yet, its step');
});

test('next step guide: the Runs list bullet says a re-planning feature at its re-plan\'s Split reads the Split card\'s own title', () => {
  const bullet = smallPart('The four places').split(/ - \*\*/).find((b) => /Runs list group row\*\*/.test(b)) || '';
  assert.ok(bullet, 'the Runs list bullet');
  assert.ok(sentences(bullet).some((x) => /re-plan['’]s Split/.test(x) && /\btitle\b/i.test(x)),
    'one sentence: the re-plan\'s Split, the card\'s own title');
});

test('design system: Stop anatomy says the Runs list row reads only the stop\'s title, as text', () => {
  const part = designPart('Stop anatomy (checked)');
  assert.ok(part, 'the "### Stop anatomy (checked)" section');
  assert.ok(sentences(part).some((x) => /Runs list/.test(x) && /\btitle\b/i.test(x) && /\b(?:only|alone)\b/i.test(x) && /\btext\b/i.test(x)),
    'one sentence: the Runs list row, the title only, as text');
});

// ---- Slice 19 (R-po-2): where the Overview's Goal comes from, and the open To mark row's tooltip ---------------------
test('s19: the Goal is the request\'s first sentence, never the split reason', () => {
  const small = slices['shape-it-first.md'];
  assert.deepEqual(missing(small, [/first sentence of the request that started the feature/, /never the Planner's reason for the split/,
    /open criterion's full text is in its tooltip/]), []);
  assert.doesNotMatch(small, /Goal is the feature's stored goal/);
});

// Refiner reads the message after Send.
test('Refiner reads after Send: a paragraph after Refiner says one call before the first step, its 10 s limit and gates, and when nothing is read', () => {
  const paragraphs = smallParagraphs();
  const refiner = paragraphs.findIndex((p) => p.startsWith('**Refiner.**'));
  const at = paragraphs.findIndex((p) => p.startsWith('**Refiner reads after Send.**'));
  assert.ok(at >= 0, 'a "**Refiner reads after Send.**" paragraph in the Small runs section');
  assert.ok(refiner >= 0 && at > refiner, 'after **Refiner.**');
  const text = flat(paragraphs[at]);
  assert.deepEqual(missing(text, [/\bswitch\b/i, /\bone call\b/i, /before the first step/i, /\b10\b/, /cost limit/i, /\bmodel\b/i, /\brate\b/i,
    /chat card/i, /\bnothing is read\b/i]), []);
  assert.doesNotMatch(text, HOME_PATH);
});

// The switch counts as it was at Send.
test('Refiner reads after Send: the paragraph says the switch counts as it was when the message was sent', () => {
  const paragraph = smallParagraphs().find((p) => p.startsWith('**Refiner reads after Send.**'));
  assert.ok(paragraph, 'a "**Refiner reads after Send.**" paragraph in the Small runs section');
  assert.deepEqual(missing(flat(paragraph), [
    'The switch counts as it was when the message was sent: a message sent with it off is never read, even if it is turned on before Start.',
  ]), []);
});

// The Story drawn on the first step.
test('Story on the card: a paragraph after Refiner reads after Send says the fold, its head and rows, Change, Remove and Fill in again, the 520px rule, the title and the once-only sentence', () => {
  const paragraphs = smallParagraphs();
  const reads = paragraphs.findIndex((p) => p.startsWith('**Refiner reads after Send.**'));
  const at = paragraphs.findIndex((p) => p.startsWith('**Story on the card.**'));
  assert.ok(at >= 0, 'a "**Story on the card.**" paragraph in the Small runs section');
  assert.ok(reads >= 0 && at > reads, 'after **Refiner reads after Send.**');
  const text = flat(paragraphs[at]);
  assert.deepEqual(missing(text, [/\bfold\b/i, 'Story · ', /\brows?\b/i, /\b520\b/, /\bChange\b/, /\bRemove\b/,
    /Fill in again/, /\bEnter\b/, /\bEscape\b/, /check the story and start/i, /\bonce\b|\bfirst\b/i, /\bswitch\b/i]), []);
  assert.doesNotMatch(text, /do nothing yet|a later step makes them act/i, 'the buttons act now');
  assert.doesNotMatch(text, HOME_PATH);
});

// While Refiner reads: Worca is working, Skip, and nothing ever blocks.
test('While Refiner reads: a paragraph after Story on the card says the working state, Skip and the switch, the line and the late result', () => {
  const paragraphs = smallParagraphs();
  const onCard = paragraphs.findIndex((p) => p.startsWith('**Story on the card.**'));
  const at = paragraphs.findIndex((p) => p.startsWith('**While Refiner reads.**'));
  assert.ok(at >= 0, 'a "**While Refiner reads.**" paragraph in the Small runs section');
  assert.ok(onCard >= 0 && at > onCard, 'after **Story on the card.**');
  const text = flat(paragraphs[at]);
  assert.deepEqual(missing(text, ['Worca is working', 'Refiner reads your message · Worca sizes the feature', /\bSkip\b/, /\bswitch\b/i,
    /this once/i, /next (?:message|send)/i, /\b10\b/, /fail/i, /no model/i, 'Story not ready · continue from your message.',
    /\blate\b/i, /reload/i, /(?:another|second) tab/i, /\bopen\b/i, /changes nothing|nothing changes/i, /announc/i]), []);
  assert.doesNotMatch(text, HOME_PATH);
});

// The feature is sized again in place after each edit.
test('Sizing again: the Small runs section says each change, removal and Fill in again sizes again, a failure keeps the last size, and the sentence is a polite live region', () => {
  const paragraphs = smallParagraphs();
  const onCard = paragraphs.findIndex((p) => p.startsWith('**Story on the card.**'));
  const at = paragraphs.findIndex((p) => p.includes('Sizing again…'));
  assert.ok(at >= 0, 'a paragraph naming "Sizing again…" in the Small runs section');
  assert.ok(onCard >= 0 && at > onCard, 'after **Story on the card.**');
  const text = flat(paragraphs[at]);
  assert.deepEqual(missing(text, [/\bchange\b/i, /\bremov/i, /Fill in again/, /\bfail/i, /\blast size\b|\bkeeps?\b/i, /\bEffort\b/,
    /\bpolite\b/i, /screen reader/i]), []);
  assert.doesNotMatch(text, HOME_PATH);
});

// Start with a changed field open saves the change and starts in one press.
test('R-po-5: the Story on the card paragraph says Start with a changed field open saves that change and starts in the same press', () => {
  const part = smallParagraphs().find((p) => p.startsWith('**Story on the card.**')) || '';
  assert.deepEqual(missing(flat(part), ['saves that change and starts in the same press']), []);
});

// The story reaches the roles at Start requirements.
test('The story reaches the roles: a paragraph after Quiet composer says the story reaches the roles, gives the receipt words, names the Decisions Story row and the size at Start', () => {
  const paragraphs = smallParagraphs();
  const quiet = paragraphs.findIndex((p) => p.startsWith('**Quiet composer.**'));
  const at = paragraphs.findIndex((p) => p.startsWith('**The story reaches the roles.**'));
  assert.ok(at >= 0, 'a "**The story reaches the roles.**" paragraph in the Small runs section');
  assert.ok(quiet >= 0 && at > quiet, 'after **Quiet composer.**');
  const text = flat(paragraphs[at]);
  assert.deepEqual(missing(text, ['Start shaping', /\bRefiner\b/, /\bauthor|\bby (?:Refiner|you|the person)\b/i, /open points?/i,
    /\bquoted\b/i, /\bdata\b/i, /\bask/i, /\bsmall\b/i, /\bplanner\b/i, /\bclarify\b/i,
    'Story: ', /\bparts\b/i, /changed by you/i, /left out|leaves? out|\bzero\b|\bonly\b/i, /\bDecisions\b/, /\bStory\b[^.]*\brow\b|\brow\b[^.]*\bStory\b/i,
    /\bsize\b/i, /\bStart\b/, /\bmessage\b/i, /ordinary/i, /\bstory\b/i]), []);
  assert.doesNotMatch(text, HOME_PATH);
});

// The story's counts on the feature's card: its Effort row is where a person reads them after Start.
test('R-po-6: the Small runs section says that once Start hands the story over, the feature card\'s Effort row reads the Effort line and the counts', () => {
  assert.deepEqual(missing(slices['shape-it-first.md'], [
    /feature(?:'s)? card[^.]{0,80}Effort row|Effort row[^.]{0,80}feature(?:'s)? card/i,
    'Effort: … · Story: 3 parts, 1 changed by you, 1 open',
  ]), []);
});

// ── Slice 11 of the small-runs story (R-rel-3, D15, D16): the docs say the Verifier lines, and name Refiner ─────────
const WHY_RUNS = 'All runs are done, so the result is checked against the requirements.';
// Slice 12 (H): what a marked feature with the flag on reads, and so what the guide quotes.
const WHY_MARKED = 'All runs are done, so the result is checked against the story criteria.';

test('R-rel-3: shape-it-first says why the Verifier runs and where: the first line of an open stop', () => {
  assert.equal(VERIFIER.VERIFIER_WHY, WHY_RUNS);
  const parts = smallParagraphs().flatMap((p) => p.split(/\n(?=- )/)).map(flat);
  const part = parts.find((p) => p.includes(WHY_MARKED)) || '';
  assert.ok(part, 'a paragraph quoting the sentence');
  assert.deepEqual(missing(part, [/first line/i, /\bstop(?:ped|s)?\b/i, /\bonce\b/i]), []);
});

// Shaper small runs slice 9 (G7-G9, D13): while the Verifier checks, one sentence, one bar, the stage block and the pulse.
test('s9: the guide says the one checking sentence with its round, and no longer quotes the old group line', () => {
  const small = slices['shape-it-first.md'];
  const text = flat(small);
  assert.deepEqual(missing(text, ['The Verifier is checking the result against the story criteria', /after (?:\d+|\{k\}) fix runs?/i, /\bround\b/i]), []);
  assert.equal(flat(read('shape-it-first.md')).includes('Verifier round 1 checking'), false, 'the old group line is gone');
});

test('s9: the guide says the round follows the stored check: round 1 again after a passed round', () => {
  const sentences = sentencesOf(slices['shape-it-first.md']);
  assert.ok(sentences.some((s) => [/\bround 1 again\b|\bagain\b[^.]*\bround 1\b/i, /pass/i].every((re) => re.test(s))), 'round 1 again after a pass');
});

test('s9: the guide says the bar stays one stretch short until the check passes, the check row\'s stage bar and the pulsing shield', () => {
  const sentences = sentencesOf(slices['shape-it-first.md']);
  const says = (...res) => sentences.some((s) => res.every((re) => re.test(s)));
  assert.ok(says(/\bbar\b/i, /\bshort\b/i, /pass/i), 'the bar is one stretch short until the check passes');
  assert.ok(says(/\bVerifier\b|\bcheck(?:ing)? row\b|\bround\b/i, /stage (?:bar|block)/i, /check/i), 'the checking round\'s row draws its stage block');
  assert.ok(says(/shield/i, /puls/i), 'the shield pulses while it checks');
  assert.ok(says(/puls/i, /reduced motion/i), 'none under reduced motion');
});

test('R-rel-3: shape-it-first describes a fix run\'s cause: technical, plain, a note, none for a change run, the tooltip in the Runs list', () => {
  const small = slices['shape-it-first.md'];
  assert.deepEqual(missing(small, ["fix from the Verifier's round", /fix from the Verifier's round \d+ · R-[a-z]+-\d+/, /\bplain\b/i,
    /round \d+ · note \d+/, /change runs?[^.]*\bno(?:ne)?\b|\bno(?:ne)?\b[^.]*change runs?/i, /tooltip/i]), []);
});

test('R-rel-3: shape-it-first says what happened to a finished round\'s gaps, and that its shield is grey while green is for no gaps', () => {
  const small = slices['shape-it-first.md'];
  assert.deepEqual(missing(small, ['fixed by run', 'shipped with a reason', '2 gaps · 1 fixed by run 22, 1 shipped with a reason',
    /gr[ae]y shield|shield[^.]*\bgr[ae]y\b/i, /green[^.]*\bno gaps\b|\bno gaps\b[^.]*green/i, /\bfinished\b/]), []);
});

test('R-rel-3 example: the shape doc names Refiner, not Guide, and keeps the quiet composer, the story, the first step\'s order and the one bar', () => {
  const small = slices['shape-it-first.md'];
  assert.deepEqual(missing(small, [WHY_MARKED, '**Refiner.**', '**Quiet composer.**', 'Story · ', /Then[^.]*Start shaping|Start shaping/,
    /runs done" bar|\bone bar\b/i, "fix from the Verifier's round"]), []);
  // "guide" stays only as a code name (`guide`, GUIDE_*); a person reads Refiner.
  assert.doesNotMatch(read('shape-it-first.md'), /\bGuide\b/);
});

test('R-rel-2 (D15): design-system.md reads a finished round with gaps grey on a feature started with the flag, and names the cause\'s class', () => {
  const mark = designPart('Verifier mark (checked)');
  assert.deepEqual(missing(mark, [/done"\]`[^|]*\|[^|]*no gaps/i, /done"\]`[^|]*\|[^|]*without the flag/i,
    /other"\]`[^|]*\|[^|]*with gaps[^|]*with the flag/i, /other"\]`[^|]*\|[^|]*no record/i]), []);
  assert.match(mark, /\| [^|]+ \| `\.run-member-cause` \| [^|]+ \|/, 'a table row for .run-member-cause');
  assert.doesNotMatch(mark, /a gaps round, a finished check whose gaps were answered, reads done,/, 'the old line is gone');
});

// The feature log's record (D7): what it holds, for whom, and the two timeline lines it adds.
test('feature log guide: the record of who, when and decision or event, only for a feature started with the flag, and its two new lines', () => {
  const doc = flat(read('shape-it-first.md'));
  assert.deepEqual(missing(doc, [/stopped to ask/, /Chat: [^.]{0,40}· not now/, /\bdecision\b[^.]{0,80}\bevent\b|\bevent\b[^.]{0,80}\bdecision\b/i]), []);
});


// ── Shaper slice 4 (D1-D6, D8): the Decisions lines ─────────────────────────────────────────────────────────────────
test('slice 4: the guide says what the Decisions tab shows, and no longer that it does not draw the record', () => {
  const doc = flat(read('shape-it-first.md'));
  assert.deepEqual(missing(doc, ['Every choice made while this feature was built', 'Decided for you by Worca', 'plans approved without changes']), []);
  assert.equal(doc.includes('The Decisions and Log tabs do not draw the record yet'), false);
});

// ── Shaper slice 5 (E1-E5): the Log lines ────────────────────────────────────────────────────────────────────────────
test('slice 5: the guide says what the Log tab shows, the cap, the Run logs fold, and no longer the old Log', () => {
  const doc = flat(read('shape-it-first.md'));
  assert.deepEqual(missing(doc, ['What happened while this feature was built', /newest first/i, /\b20\b[^.]{0,120}Show all|Show all[^.]{0,120}\b20\b/,
    'Run logs', /Run logs[^.]{0,200}\bExpert\b|\bExpert\b[^.]{0,200}Run logs/]), []);
  assert.equal(doc.includes('The Log tab does not draw the record yet'), false);
  assert.doesNotMatch(doc, /Log holds the per-run "Open logs" rows \(Expert only\) and then the step log/);
});

test('slice 5: design-system.md names the Log\'s Run logs fold for technical wording at Expert, not the old step log and rows', () => {
  const design = flat(read('design-system.md'));
  assert.deepEqual(missing(design, [/Run logs[^.]{0,200}\bExpert\b|\bExpert\b[^.]{0,200}Run logs/, /Run logs[^.]{0,200}technical|technical[^.]{0,200}Run logs/i]), []);
  assert.doesNotMatch(design, /because it holds the step log, while its "Open logs" rows stay Expert-only/);
});

// Shaper small runs slice 7 (G1-G6): the guide says how a working run is described, on each surface.
test('s7: The run words say a working run reads its stage then what it does, beside a bar the detail only, and the feature row', () => {
  const part = smallPart('The run words');
  assert.deepEqual(missing(part, ['`Review · fixing 1 finding`', 'Run 9 · Review · fixing 1 finding', /stage bar/i, /plain/i, /\btitle\b/i]), []);
  const sentences = sentencesOf(part);
  const says = (...res) => sentences.some((s) => res.every((re) => re.test(s)));
  assert.ok(says(/\bbar\b/i, /\bdetail\b/i, /\bonly\b|\balone\b/i), 'a row with a stage bar shows only the detail');
  assert.ok(says(/\bdetail\b/i, /\bcut\b/i, /\bfirst\b/i), 'the detail is cut first');
  assert.doesNotMatch(part, /`writing tests`, `building`, `reviewing`/, 'the old step-word row is gone');
});

// Shaper small runs slice 8 (R-po-5: G11, G12): a held answer says so, and a done row in a run list is mark and title.
test('slice 8: a held answer says so: the new words, one receipt line, a still bar, and a done row\'s mark and title', () => {
  const small = slices['shape-it-first.md'];
  assert.deepEqual(missing(smallPart('The run words'), ['`Answered · continues after run 3`']), []);
  assert.deepEqual(missing(smallPart('Open stops on the card'), ['`Answered · continues after run 3`']), []);
  assert.equal(small.includes('`after run 3`'), false, 'a held answer no longer reads the bare words');
  const sentences = sentencesOf(small);
  const says = (...res) => sentences.some((s) => res.every((re) => re.test(s)));
  assert.ok(says(/run page/i, /receipt line/i), 'the run page shows one receipt line');
  assert.ok(says(/\bbar\b/i, /\bstill\b/i, /held|answer/i), 'a held run\'s bar stands still');
  assert.ok(says(/\bdone\b/i, /\blists?\b/i, /\bmark\b/i, /\btitle\b/i), 'a done row in a run list shows its mark and title');
});

// Shaper small runs slice 10 (R-ux-2, I1-I7): a flag-started run's agents sit on the Agents tab.
test('slice 10: the run page bullet puts a flag-started run\'s agents on the Agents tab at every level, with one linking line elsewhere', () => {
  const doc = flat(read('shape-it-first.md'));
  assert.doesNotMatch(doc, /one Agents place/);
  assert.doesNotMatch(doc, /Agents tab is hidden/i);
  const bullet = smallPart('The four places').split(/ - \*\*/).find((b) => b.startsWith('The run panel and the Expert run page**')) || '';
  assert.ok(bullet, 'the run panel and run page bullet');
  assert.deepEqual(missing(bullet, ['Agents tab at every level', 'Sub-agents', 'Review · fixing 1 finding · Correctness reviewer',
    /\bExpert\b[^.]*\bonly\b/, /\blinks?\b/i, /no agent[^.]*works?\b/i, 'the Agents tab and Overview stay as today']), []);
});

test('slice 10: ui-levels.md says the Agents tab is Simple for a run started with the Shaper\'s small runs flag', () => {
  const row = read('ui-levels.md').split('\n').find((l) => l.startsWith('| Agents tab') && l.includes('Auto proposal tunables table')) || '';
  assert.ok(row, 'the Running-page row of the Agents tab');
  assert.match(row, /a run started with the Shaper['’]s small runs flag: S\b/);
  assert.match(row, /\|\s*E\b/, 'every other run stays Expert');
});

// Shaper slice 11 (H7): the readers accept both words; a saved Verifier line in the old words shows in the new words.
test('H7: the guide says readers accept both words, and that a saved Verifier line in the old words shows in the new words', () => {
  const small = slices['shape-it-first.md'];
  assert.deepEqual(missing(small, [/\bread\w*\b[^.]{0,120}\b(?:both words|old and (?:the )?new words)\b/i]), []);
  const sentences = small.split(/(?<=\.)\s+/);
  const says = (...res) => sentences.some((s) => res.every((re) => re.test(s)));
  assert.ok(says(/Verifier/, /\bsaved\b|\bstored\b/i, /\bold words\b/i, /\bnew words\b/i, /Decisions tab/, /flag/i),
    'a saved Verifier line in the old words shows in the new words on the Decisions tab of a flag-started feature');
  assert.match(small, /nothing (?:that is )?(?:saved|stored) changes/i);
});

// ── Shaper slice 12 (H10, F1, F2, R-qa-13): the Shaper's items are story criteria ───────────────────────────────────
const H10_SENTENCE = /The Shaper's items are story criteria; the Requirements feature's items are acceptance criteria\./g;
/** The Small runs section split at its `### Off` part (flattened): [everything but Off, the Off part]. */
function offSplit() {
  const small = DOCS['shape-it-first.md'].text();
  const at = small.indexOf('\n### Off\n');
  assert.ok(at >= 0, 'the "### Off" part of the Small runs section');
  const rest = small.slice(at + 1);
  const end = rest.indexOf('\n### ', 1);
  return [flat(small.slice(0, at + 1) + (end < 0 ? '' : rest.slice(end))), flat(end < 0 ? rest : rest.slice(0, end))];
}

test('s12 (H10): shape-it-first says exactly once, at the top of Small runs, that the Shaper\'s items are story criteria and the Requirements feature\'s are acceptance criteria', () => {
  assert.equal((flat(read('shape-it-first.md')).match(H10_SENTENCE) || []).length, 1, 'once in the whole guide');
  const paragraphs = smallParagraphs();
  const words = paragraphs.findIndex((p) => p.startsWith('**The words.**'));
  assert.ok(words > 0, 'a "**The words.**" paragraph in the Small runs section');
  assert.ok(paragraphs.slice(0, words).some((p) => new RegExp(H10_SENTENCE.source).test(flat(p))), 'before **The words.**, at the section\'s top');
});

test('s12 (H5, D15): Small runs says "Start shaping", and only its Off part names "Start requirements", with the words going back to "Requirements"', () => {
  const [rest, off] = offSplit();
  assert.deepEqual(rest.match(/Start requirements/g) || [], [], 'no "Start requirements" outside Off');
  assert.ok(rest.includes('Start shaping'), '"Start shaping" in the Small runs section');
  assert.ok(off.includes('Start requirements'), 'the Off part names "Start requirements"');
  const sentences = off.split(/(?<=\.)\s+/);
  assert.ok(sentences.some((s) => /["“]Requirements["”]/.test(s) && /["“]Start requirements["”]/.test(s)),
    'one Off sentence: the words go back to "Requirements" and "Start requirements"');
  assert.match(off, /\bsaved\b[^.]*\bkeep\b[^.]*\bwords\b/i, 'lines saved while on keep their words');
});

test('s12 (F2): design-system.md\'s Role row and Gap question quote the criteria words', () => {
  const role = designPart('Role row (checked)');
  assert.ok(role.includes('"Design, building, 1 of 3 criteria built"'), 'the role button\'s name');
  assert.doesNotMatch(role, /requirements built/);
  const gap = designPart('Gap question');
  assert.ok(gap.includes('(Add a fix run, Ship with the gap, Change the criterion)'), 'the three answers');
});

test('s12 (H5): ui-levels.md\'s Start step row ends with "Start shaping"; the Requirements step row reads "Agree criteria"', () => {
  const rows = read('ui-levels.md').split('\n');
  const start = rows.find((l) => l.startsWith('| Small runs, Start step:')) || '';
  assert.ok(start, 'the Start step row');
  assert.match(start, /, Start shaping \|/);
  assert.doesNotMatch(start, /Start requirements/);
  const req = rows.find((l) => /^\| Small runs, (?:Requirements|Story criteria) step:/.test(l)) || '';
  assert.ok(req, 'the Requirements step row');
  assert.match(req, /, Agree criteria \|/);
  assert.doesNotMatch(req, /Agree requirements/);
});

// ── Shaper slice 18 (D11): an older feature's Verifier and Clarify answers are Decisions rows ───────────────────────
test('slice 18: the guide says an older feature\'s Verifier answers and Clarify answers are rows too, and where they are read from', () => {
  const small = slices['shape-it-first.md'];
  const from = small.indexOf('Lines written before the record');
  assert.ok(from >= 0, 'the sentence about older lines');
  // In the Decisions paragraph: from that sentence to the readers paragraph.
  const part = small.slice(from, small.indexOf('Readers of the Shaper', from));
  const says = (...res) => part.split(/(?<=\.)\s+/).some((s) => res.every((re) => re.test(s)));
  assert.ok(says(/\bolder\b/i, /Verifier answers/, /Clarify answers/, /\brows?\b/i, /saved line/i),
    'one sentence: both are rows, read from their saved line and from the feature\'s Clarify answers');
});

// ── Shaper slice 19 (R-qa-4): a fix run's goal under Show reads the new words ───────────────────────────────────────
test('slice 19: the guide says a fix run\'s or change run\'s saved goal shows in the new words under Show, and nothing saved changes', () => {
  const sentences = slices['shape-it-first.md'].split(/(?<=\.)\s+/);
  const said = sentences.find((s) => /\bfix run/i.test(s) && /\bgoal\b/i.test(s) && /\bShow\b/.test(s)) || '';
  assert.ok(said, 'a sentence about a fix run\'s goal under Show');
  assert.deepEqual(missing(said, [/change run/i, /\bold words\b/i, /\bnew words\b/i, 'the criterion holds in its own run', /chat card/i,
    /Decisions tab/, /flag/i, /saved goal/i, /\bprompt\b/i, /\b(?:not|never)\b[^.]*\bchange|\bunchanged\b/i]), []);
});

// ── Shaper slice 20 (R-po-3): an agent's answered question is a row on its run ──────────────────────────────────────
test('slice 20: the guide says an agent\'s answered questions are a row on its run with its own answers under Show', () => {
  const small = slices['shape-it-first.md'];
  const from = small.indexOf('The feature page\'s Decisions tab draws that record');
  assert.ok(from >= 0, 'the Decisions paragraph');
  const sentences = small.slice(from, small.indexOf('Readers of the Shaper', from)).split(/(?<=\.)\s+/);
  const said = sentences.find((s) => /\bagent/i.test(s) && /\banswered questions\b/i.test(s)) || '';
  assert.ok(said, 'a sentence about an agent\'s answered questions');
  assert.deepEqual(missing(said, [/\brow\b/i, /\brun\b/i, /\bown answers\b/i, /\bShow\b/, /first Clarify/, /\b(?:stays|kept|remains)\b/i]), []);
});
