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
