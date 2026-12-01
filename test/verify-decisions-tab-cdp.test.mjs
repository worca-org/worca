// test/verify-decisions-tab-cdp.test.mjs — Shaper slice 4 (D1-D6, D8): the light and dark proof of the Decisions tab is
// the `decisions` surface of tools/verify-run-status-rows-cdp.mjs, which needs Chrome, so it is not part of `npm test`.
// This needle test pins what the surface proves, so a change that drops a world, a shot or a check fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = () => readFileSync(new URL('../tools/verify-run-status-rows-cdp.mjs', import.meta.url), 'utf8');
/** The surface's own section, up to the tool's ending, so a pin cannot pass on another surface's code. */
function section() {
  const s = src();
  const from = s.indexOf("process.env.SURFACE === 'decisions'");
  assert.ok(from >= 0, 'a section guarded by SURFACE=decisions');
  const end = s.indexOf('rows-measure.json', from);
  return s.slice(from, end < 0 ? undefined : end);
}

test('slice 4: it adds the decisions surface (SURFACE=decisions) and the WORLDS filter skips the row worlds for it', () => {
  const worlds = src().split('\n').find((l) => l.startsWith('const WORLDS =')) || '';
  assert.ok(worlds.includes("SURFACE !== 'decisions'"), 'WORLDS skips SURFACE=decisions');
  assert.ok(section().length > 0);
});

test('slice 4: it shoots light and dark at 1280px and 360px, and one shot with a stop open', () => {
  const s = section();
  assert.match(s, /decisions-\$\{[\w.]+\}-(?:1280|\$\{[\w.]+\})\.png/, 'decisions-{theme}-1280.png');
  assert.match(s, /decisions-\$\{[\w.]+\}-(?:360|\$\{[\w.]+\})\.png/, 'decisions-{theme}-360.png');
  assert.ok(s.includes('decisions-waiting-light-1280.png'), 'the shot with the stop open');
  assert.match(s, /THEMES/, 'both themes');
  assert.match(s, /\bWIDE\b|\b1280\b/);
  assert.match(s, /\b360\b|SIDE_NARROW|ORDER_NARROW|DECISIONS_NARROW/);
});

test('slice 4: it checks the lead, the group order, no sideways scroll, the run under the sentence at 360px and the shut fold', () => {
  const s = section();
  assert.match(s, /Every choice made while this feature was built|WAITING_LEAD/, 'the lead text');
  assert.match(s, /Decided for you by Worca|GROUP_HEADS/, 'the group heads, in order');
  assert.match(s, /scrollWidth/, 'no sideways scroll');
  assert.match(s, /plan-check-label/, 'the sentence is measured');
  assert.match(s, /\btop\b/);
  assert.match(s, /\bbottom\b/, 'the run sits below the sentence');
  assert.match(s, /aria-expanded/, 'the fold is closed');
  assert.match(s, /plan-fold|plan-check-line/);
});

test('slice 4: the shots are compared with the wave6-decisions-tab-plain stills, read from STILLS_DIR', () => {
  const s = src();
  assert.match(s, /STILLS_DIR/);
  assert.match(s, /wave6-decisions-tab-plain/);
});

test('slice 4: it reads the tab in plain wording, as the stills do, and fails on a cut sentence', () => {
  const s = section();
  assert.match(s, /\/api\/answerer[\s\S]{0,200}lead: 'product'/, 'a plain-wording lead');
  assert.match(s, /R-\[a-z\]\+-\\d\+/, 'no requirement id on screen');
  assert.match(s, /scrollWidth > l\.clientWidth/, 'each sentence is measured for a cut');
});

// ── Shaper slice 11 (H7): a feature saved before the rename ──────────────────────────────────────────────────────────
/** The decisions surface alone: up to the next surface or the tool's ending, whichever comes first. */
function ownSection() {
  const s = section();
  const next = s.indexOf("process.env.SURFACE === '", 1);
  return next < 0 ? s : s.slice(0, next);
}

test('slice 11: the decisions surface has the case "saved before the rename", seeded with the two saved old-word lines', () => {
  assert.ok(ownSection().includes('saved before the rename'), 'the case, named, on the decisions surface');
  const s = src();
  assert.ok(s.includes('Requirements approval **approve** by ann.'), 'the old approval line');
  assert.ok(s.includes('Verifier: 1 fix run · 1 changed requirement · decided by you'), 'the old Verifier line');
});

test('slice 11: it reads the new words on screen, then reads the saved lines back from the database', () => {
  const s = ownSection();
  assert.ok(s.includes('The requirements were agreed'), 'the older approval line still draws its row');
  assert.ok(s.includes('1 changed criterion'), 'the Verifier row reads the new words');
  assert.match(s, /SELECT text FROM pipeline_events/, 'the DB read-back, to compare with the seed');
});

// ── Slice 13 (R-po-3): a criteria pick row, with its Show open ───────────────────────────────────────────────────────
/** seedDecisions' own body: from its head to the closing brace at the margin. */
function seedBody() {
  const s = src();
  const from = s.indexOf('function seedDecisions(');
  assert.ok(from >= 0, 'seedDecisions');
  return s.slice(from, s.indexOf('\n}\n', from));
}

test('slice 13: the decisions seed writes a requirement-picks row with its question, answer and other answers', () => {
  const s = seedBody();
  assert.ok(s.includes("'requirement-picks'"), 'a requirement-picks row');
  for (const field of ['question', 'label', 'others']) assert.match(s, new RegExp(`\\b${field}\\s*:`), field);
});

test('slice 13: the surface opens the pick row\'s Show and checks the other answers and aria-expanded true', () => {
  const s = ownSection();
  assert.match(s, /chat-rc-log-show/, 'the row\'s Show');
  assert.match(s, /\.click\(\)/);
  assert.match(s, /chat-rc-log-detail/, 'the other answers are read');
  assert.match(s, /chat-rc-log-show[\s\S]{0,2000}?(?:expanded|aria-expanded)[^\n]*'true'/, 'aria-expanded true once open');
});

test('slice 13: it shoots decisions-picks-show-{theme}-{width}.png beside the D-decisions-show-open stills, 420 for narrow', () => {
  const s = ownSection();
  assert.match(s, /decisions-picks-show-\$\{[\w.]+\}-\$\{[\w.]+\}\.png/, 'the shot, per theme and width');
  assert.match(s, /D-decisions-show-open-/, 'the still beside it');
  assert.match(s, /D-decisions-show-open-[^\n]*420/, 'the 420px still for the narrow shot');
});

// ── Slice 16 (R-po-3): 7 long plain picks, stored as the writer shortens them ────────────────────────────────────────
test('slice 16: the decisions surface has the case "long picks": 7 picks as fitPickFacts stores them, all 7 rows checked', () => {
  const s = src();
  assert.match(s, /src\/shared\/shape\/pick-facts\.mjs/, 'the tool imports the writer\'s module');
  assert.match(s, /\bfitPickFacts\(/, 'the seed shortens the picks with the writer\'s own function');
  const own = ownSection();
  assert.ok(own.includes('long picks'), 'the case, named, on the decisions surface');
  assert.match(own, /===\s*7\b/, 'it checks that all 7 pick rows are drawn');
});

test('slice 16: it shoots decisions-long-picks-{theme}-{width}.png for both themes and widths', () => {
  assert.match(ownSection(), /decisions-long-picks-\$\{[\w.]+\}-\$\{[\w.]+\}\.png/, 'the shot, per theme and width');
});

// ── Slice 18 (D10): an older feature's Verifier and Clarify answers ──────────────────────────────────────────────────
/** The "decisions-older" world alone: from the block that seeds it to the next block's comment or the surface's end. */
function olderWorld() {
  const own = ownSection();
  const seeded = own.indexOf("seed('decisions-older')");
  assert.ok(seeded >= 0, 'the decisions surface seeds the world "decisions-older"');
  // A world is a block at the surface's own indent; the next one opens with a comment at that indent.
  const from = Math.max(0, own.lastIndexOf('\n  {', seeded));
  const next = own.indexOf('\n  // ', seeded);
  return own.slice(from, next < 0 ? undefined : next);
}

test('slice 18: "decisions-older" seeds the older Verifier lines with no record, and a clarify row on the origin run', () => {
  assert.match(src(), /'decisions-older':\s*\{\s*spec:/, 'the world is in SPECS');
  const s = olderWorld();
  for (const line of ['Verifier: Gap R-po-1 → fix · decided by Away mode', 'Verifier: 1 fix run · 1 changed requirement · decided by you']) {
    assert.ok(s.includes(line), line);
  }
  // Either the insert names no meta column, or it binds meta as null.
  assert.match(s, /INSERT INTO pipeline_events \((?![^)]*meta)|INSERT INTO pipeline_events[\s\S]*\bnull\b/, 'meta NULL');
  assert.match(s, /INSERT INTO clarify|writeClarify\(/, 'the origin run\'s clarify row');
});

test('slice 18: it checks each group\'s rows, shows no time, and reads the saved rows back', () => {
  const s = olderWorld();
  assert.ok(s.includes('2 questions were answered'), 'the Clarify row, in "Decided by you"');
  assert.ok(s.includes('A gap the Verifier found gets a fix run'), 'the gap row, in Worca\'s group');
  assert.ok(s.includes('1 changed criterion'), 'the Verifier summary');
  assert.match(s, /Decided for you by Worca|HEADS\[0\]/, 'the Worca group, by its head');
  assert.match(s, /Decided by you|HEADS\[1\]/, 'the person\'s group, by its head');
  assert.match(s, /\\+d(?:\\+d|\{[\d,]+\}|\+)?:\\+d/, 'a check that no row shows a time');
  assert.match(s, /scroll|\.sw <= /, 'no sideways scroll');
  assert.match(s, /cut\.length === 0/, 'no cut sentence');
  assert.match(s, /SELECT [^'"`]*FROM (?:pipeline_events|clarify)/, 'the DB read-back');
});

test('slice 18: it shoots decisions-older-{theme}-{width}.png for both themes and widths, each beside its still', () => {
  const s = olderWorld();
  assert.match(s, /for \(const theme of THEMES\)/);
  assert.match(s, /\[WIDE, DECISIONS_NARROW\]/);
  assert.match(s, /decisions-older-\$\{[\w.]+\}-\$\{[\w.]+\}\.png/, 'the shot, per theme and width');
  assert.match(s, /besideStill\(/);
  assert.match(s, /wave6-decisions-tab-plain-\$\{[^\n]*narrow-\$\{[\w.]+\}/, 'the still, the narrow one at the narrow width');
  assert.match(s, /decisions-older-vs-still-\$\{[\w.]+\}-\$\{[\w.]+\}\.png/, 'the pair\'s file');
});

// ── Slice 19 (D9): a fix run's goal under Show, on the Decisions tab and the step log ────────────────────────────────
/** The "decisions-fix-goal" world alone: from the block that seeds it to the next block's comment or the surface's end. */
function fixGoalWorld() {
  const own = ownSection();
  const seeded = own.indexOf("seed('decisions-fix-goal')");
  assert.ok(seeded >= 0, 'the decisions surface seeds the world "decisions-fix-goal"');
  // A world is a block at the surface's own indent; the next one opens with a comment at that indent.
  const from = Math.max(0, own.lastIndexOf('\n  {', seeded));
  const next = own.indexOf('\n  // ', seeded);
  return own.slice(from, next < 0 ? undefined : next);
}

test('slice 19: "decisions-fix-goal" seeds a fix run whose outline goal is the gap goal, and a plan approved after one revise', () => {
  assert.match(src(), /'decisions-fix-goal':\s*\{\s*spec:/, 'the world is in SPECS');
  const s = fixGoalWorld();
  assert.match(s, /UPDATE shape_features SET outline/, 'the goal is seeded in the saved outline');
  assert.match(s, /the requirement holds in its own run|GOAL_SENTENCES/, 'the gap goal, in the words Worca saves');
  assert.ok(s.includes('Plan approval **revise**'), 'one revise');
  assert.ok(s.includes('Plan approval **approve**'), 'then the approval');
});

test('slice 19: it opens Show on the Decisions row and the step log, checks the new words, and reads the saved goal back', () => {
  const s = fixGoalWorld();
  assert.match(s, /gpage-decisions/, 'the Decisions tab');
  assert.match(s, /step log/i, 'the step log line');
  assert.match(s, /chat-rc-log-show/, 'Show');
  assert.match(s, /\.click\(\)/);
  assert.match(s, /chat-rc-log-detail/, 'what Show opens is read');
  assert.ok(s.includes('the criterion holds in its own run'), 'the new lead');
  assert.ok(s.includes('The criterion and what is missing'), 'the new block sentence');
  assert.match(s, /outside the fence/i, 'no "requirement" outside the fenced data');
  assert.match(s, /SELECT outline FROM shape_features/, 'the saved outline is read back');
  assert.match(s, /\.goal\b[^\n]*===/, 'the saved goal, byte-equal');
});

test('slice 19: it shoots decisions-fix-goal-{theme}-{width}.png for both themes and widths, beside the Decisions still', () => {
  const s = fixGoalWorld();
  assert.match(s, /for \(const theme of THEMES\)/);
  assert.match(s, /\[WIDE, DECISIONS_NARROW\]/);
  assert.match(s, /decisions-fix-goal-\$\{[\w.]+\}-\$\{[\w.]+\}\.png/, 'the shot, per theme and width');
  assert.match(s, /besideStill\(/);
  assert.match(s, /wave6-decisions-tab-plain-\$\{[^\n]*narrow-\$\{[\w.]+\}/, 'the still, the narrow one at the narrow width');
});

// ── Slice 20 (D10): an agent's answered question on a later run ──────────────────────────────────────────────────────
/** The "decisions-agent-ask" world alone: from the block that seeds it to the next block's comment or the surface's end. */
function agentAskWorld() {
  const own = ownSection();
  const seeded = own.indexOf("seed('decisions-agent-ask')");
  assert.ok(seeded >= 0, 'the decisions surface seeds the world "decisions-agent-ask"');
  // A world is a block at the surface's own indent; the next one opens with a comment at that indent.
  const from = Math.max(0, own.lastIndexOf('\n  {', seeded));
  const next = own.indexOf('\n  // ', seeded);
  return own.slice(from, next < 0 ? undefined : next);
}

test('slice 20: "decisions-agent-ask" seeds a clarify row on the origin run with no record, and run 3\'s agent question with its record and saved answers', () => {
  assert.match(src(), /'decisions-agent-ask':\s*\{\s*spec:/, 'the world is in SPECS');
  const s = agentAskWorld();
  assert.match(s, /INSERT INTO clarify|writeClarify\(/, 'the origin run\'s clarify row');
  assert.match(s, /pipelineOf\(3\)/, 'run 3');
  assert.match(s, /answer\(s\) received/, 'the agent\'s audit line');
  assert.match(s, /logMeta\(/, 'its record');
  assert.match(s, /'clarify'/, 'the record\'s source');
  assert.match(s, /\bfacts\b[^\n]*\banswers\b/, 'the record\'s answer count');
  assert.match(s, /INSERT INTO step_questions|writeStepQuestions\(/, 'the saved answers');
});

test('slice 20: it checks the run label, Show and the kept Clarify row and reads the rows back', () => {
  const s = agentAskWorld();
  assert.ok(s.includes('Run 3 · '), 'the ask row\'s run label');
  assert.ok(s.includes('2 questions were answered'), 'both rows\' sentence');
  assert.ok(s.includes('the whole feature'), 'the first Clarify\'s row stays');
  assert.match(s, /chat-rc-log-show/, 'Show');
  assert.match(s, /\.click\(\)/);
  assert.match(s, /chat-rc-log-detail/, 'what Show opens is read');
  assert.match(s, /scroll|\.sw <= /, 'no sideways scroll');
  assert.match(s, /cut\.length === 0/, 'no cut sentence');
  for (const table of ['pipeline_events', 'clarify', 'step_questions']) {
    assert.match(s, new RegExp(`SELECT [^'"\`]*FROM ${table}\\b`), `the ${table} read-back`);
  }
});

test('slice 20: it shoots decisions-agent-ask-{theme}-{width}.png for both themes and widths, each beside its still', () => {
  const s = agentAskWorld();
  assert.match(s, /for \(const theme of THEMES\)/);
  assert.match(s, /\[WIDE, DECISIONS_NARROW\]/);
  assert.match(s, /decisions-agent-ask-\$\{[\w.]+\}-\$\{[\w.]+\}\.png/, 'the shot, per theme and width');
  assert.match(s, /besideStill\(/);
  assert.match(s, /wave6-decisions-tab-plain-\$\{[^\n]*narrow-\$\{[\w.]+\}/, 'the still, the narrow one at the narrow width');
});
