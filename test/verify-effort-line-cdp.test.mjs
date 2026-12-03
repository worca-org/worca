// The Effort line's real-browser proof (R-qa-4) is a CDP script that needs Chrome, so it is not part of `npm test`.
// This needle test pins what the script proves, so a change that drops a state, a theme, a width, a measure or the cap
// fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const FILE = new URL('../tools/verify-effort-line-cdp.mjs', import.meta.url);
const source = () => {
  assert.ok(existsSync(FILE), 'tools/verify-effort-line-cdp.mjs exists');
  return readFileSync(FILE, 'utf8');
};

test('it shoots the eight states in light and dark, at 1280px and 360px, with the real painters', () => {
  const src = source();
  for (const state of ['worca-pick', 'balanced', 'lean', 'no-estimate', 'no-pick', 'narrow', 'read-only', 'read-only-narrow']) {
    assert.match(src, new RegExp(`['"\`]${state}['"\`]`), `state ${state}`);
  }
  assert.match(src, /\[\s*'light',\s*'dark'\s*\]/);
  assert.match(src, /\b360\b/);
  assert.match(src, /\b1280\b/);
  assert.match(src, /renderCareStart/);
  assert.match(src, /renderEffortLine/);
});

test('one live mock run waits at the Start card, presses Left, starts, and reads the stored level', () => {
  const src = source();
  assert.match(src, /\/api\/run\b/);
  assert.match(src, /wf_shape/);
  assert.match(src, /care-1|care-start|kind[^\n]{0,12}['"]care['"]/, 'it waits for the Start ask');
  assert.match(src, /ArrowLeft/);
  assert.match(src, /Start requirements|care-go/);
});

test('it measures the arrows, the line\'s height and the 360px fit, and reads the accessibility tree', () => {
  const src = source();
  assert.match(src, /effort-arrow/);
  assert.match(src, /effort-stretch/);
  assert.match(src, /<=\s*1\b/, 'an arrow\'s centre within 1px of its stretch\'s centre');
  assert.match(src, /height/);
  assert.match(src, /scrollWidth/);
  assert.match(src, /clientWidth/);
  assert.match(src, /Accessibility\.getPartialAXTree/);
  assert.match(src, /ArrowRight/);
  assert.match(src, /['"`]Tab['"`]/);
});

test('it writes the PNGs, the measures and the proof against the start stills into SHOTS_DIR', () => {
  const src = source();
  assert.match(src, /SHOTS_DIR/);
  assert.match(src, /effort-line-measure\.json/);
  assert.match(src, /effort-line-proof\.md/);
  assert.match(src, /B-effort-start-/);
  assert.match(src, /in A.H, matches/);
  assert.match(src, /outside A.H, today/);
});

test('it runs sandboxed: a temp HOME and WORCA_HOME, the mock engine and the flag, its own port, the cap, "incomplete" first', () => {
  const src = source();
  assert.match(src, /mkdtemp/);
  assert.match(src, /process\.env\.HOME\s*=/);
  assert.match(src, /WORCA_HOME/);
  assert.match(src, /WORCA_MOCK\s*=\s*'1'/);
  assert.match(src, /WORCA_FLAGS\s*=\s*'shaperSmallRuns'/);
  assert.match(src, /VERIFY_PORT/);
  assert.match(src, /30 \* 60 \* 1000/);
  assert.match(src, /incomplete/);
  // It never binds the inherited PORT (the host app's) nor a fixed Chrome debugging port.
  assert.doesNotMatch(src, /process\.env\.PORT\b/);
  assert.match(src, /'--remote-debugging-port=0'/);
});

// The Story on the first step (the Start card's fold).
test('it shoots the Story on the Start card at a card of exactly 521px and 520px, with and without the sentence, in both wordings', () => {
  const src = source();
  assert.match(src, /['"`]story['"`]/, 'a story state');
  assert.match(src, /care-story/);
  assert.match(src, /\b521\b/);
  assert.match(src, /\b520\b/);
  assert.match(src, /\bintro\b/);
  assert.match(src, /['"`]plain['"`]/);
  assert.match(src, /['"`]technical['"`]/);
  // The card's own width is what the rule reads, so the proof records it.
  assert.match(src, /(?:panel|qpanel)['"`)\]]*[^;\n]{0,60}\.clientWidth/i, 'the .qpanel\'s clientWidth');
});

test('it checks no label overlaps its proposal, holds the Story against its stills, and shoots the card detail with the step title', () => {
  const src = source();
  assert.match(src, /\bdt\b/);
  assert.match(src, /\bdd\b/);
  assert.match(src, /\.right\s*<=[^;\n]*\.left\b/, 'dt right edge <= dd left edge');
  assert.match(src, /D-start-first-step-story/);
  assert.match(src, /wave6-start-card-light-touch/);
  assert.match(src, /narrow-folded-dark/);
  assert.match(src, /Check the story and start/);
});

// The first step says why it is here: the sentence, the Effort row's "fixed after Start" and the one fold.
test('it proves the first step at a card of 521px and 520px, light and dark: the cap against the track, the sentence, and the fold by Enter and Space', () => {
  const src = source();
  assert.match(src, /['"`]first-step['"`]/, 'a first-step state');
  for (const state of [/\bno-story\b/, /\bnot-ready\b/, /\bflag-off\b/, /\bno-estimate\b/]) assert.match(src, state);
  assert.match(src, /first-step-/, 'its shots');
  assert.match(src, /care-why/);
  assert.match(src, /care-fixed/);
  assert.match(src, /Estimate and what/);
  // Real key presses on the fold: Enter and Space, with their key codes.
  assert.match(src, /key\(\s*['"`]Enter['"`]/);
  assert.match(src, /key\(\s*['"`] ['"`]/);
  assert.match(src, /\bEnter['"`]?\s*:\s*13\b/);
  assert.match(src, /(?:['"`] ['"`]|\bSpace['"`]?)\s*:\s*32\b/);
});

test('it holds the first step against its three stills, and no longer lists the Size row as today\'s', () => {
  const src = source();
  for (const still of ['D-start-first-step-story', 'D-start-no-story', 'D-start-no-estimate']) assert.ok(src.includes(still), still);
  assert.doesNotMatch(src, /The Size row keeps/);
});

// Change, remove and Fill in again on the Story: the two states of an edited Story, each beside its still.
test('it shoots a part being changed and a removed part with Fill in again, each beside its still', () => {
  const src = source();
  for (const state of ['story-changing', 'story-removed-fill']) {
    assert.match(src, new RegExp(`['"\`]${state}['"\`]`), `state ${state}`);
  }
  for (const still of ['E-start-story-edit', 'E-start-story-removed']) assert.ok(src.includes(still), still);
  assert.match(src, /Fill in again/, 'the removed state names its button');
  assert.match(src, /fillOnHead === true/, 'it checks "Fill in again" sits on the head line');
});


// The feature is sized again in place: "Sizing again…" on an injected card, and the new sentence from a real removal.
test('it shoots "Sizing again…" from an injected sizing card and the new sentence, as story-sizing and story-sized, light and dark', () => {
  const src = source();
  for (const state of ['story-sizing', 'story-sized']) {
    assert.match(src, new RegExp(`['"\`]${state}\\b`), `state ${state}`);
  }
  assert.match(src, /sizing:\s*true/, 'the injected care of a call in flight');
  assert.match(src, /Sizing again/);
  assert.match(src, /no still named: checked against the brief's wording/);
});

test('the sized sentence comes from a removal on a live mock run with a story and a chat source, and the proof fails when no size frame follows', () => {
  const src = source();
  for (const needle of ['createThread', 'appendMessage', 'askThreadId', 'askCardId']) assert.ok(src.includes(needle), needle);
  assert.match(src, /care\??\.story\b/, 'it checks care-1 carries a story before the removal');
  assert.match(src, /\/api\/shape\/pipelines\/[^\n]*\/story/, 'the removal is posted to the story route');
  assert.match(src, /action:\s*['"`]remove['"`]/);
  assert.match(src, /\}\.1`|['"]\.1['"]/, 'it waits for the "{rev}.1" frame');
  assert.match(src, /check\([^\n]*(?:\.1\b|sizing|size frame)/i, 'a missing size frame fails the proof');
});

test('it reads the sentence\'s role and live name, Start\'s state, and finds the focus back on Start after Tab presses and a repaint', () => {
  const src = source();
  assert.match(src, /care-why/);
  assert.match(src, /\(\s*['"`]live['"`]\s*\)|===\s*['"`]live['"`]/, 'the accessibility node\'s live value');
  assert.match(src, /aria-disabled/);
  assert.match(src, /Page\.bringToFront/);
  assert.match(src, /activeElement[^\n]{0,120}care-go/, 'document.activeElement is .care-go');
});

// The story at Start: the receipt and the Decisions tab's story rows, read by a screen reader in order.
test('the proof lists the story-receipt and story-decisions states in light and dark, at 1280px and 360px light, and reads their accessibility tree', () => {
  const src = source();
  for (const state of ['story-receipt', 'story-decisions']) {
    assert.match(src, new RegExp(`['"\`]${state}['"\`]`), `state ${state}`);
    // Each state's cells: 1280px in both themes and 360px in light.
    for (const [width, theme] of [['(?:WIDE|1280)', 'light'], ['(?:WIDE|1280)', 'dark'], ['(?:NARROW|360)', 'light']]) {
      assert.match(src, new RegExp(`\\[\\s*['"\`]${state}['"\`],\\s*${width},\\s*['"\`]${theme}['"\`]`), `${state} ${width} ${theme}`);
    }
  }
  assert.match(src, /stepReceipt|chat-rc-receipt/, 'the real receipt');
  assert.match(src, /paintFeatureDecisions/, 'the real Decisions tab');
  assert.match(src, /Accessibility\.get(?:Partial|Full)AXTree/);
  for (const words of ['Story: ', 'by Refiner', 'by you']) assert.ok(src.includes(words), words);
});

// Start with a changed field open: one press on a live mock run saves the change and starts, shot just before the press.
test('it presses Start requirements once with a changed field open on a live run, as story-start-open-field per theme, beside its still', () => {
  // Whole-line comments are left out: the header's prose alone pins nothing.
  const code = source().split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.match(code, /['"`]story-start-open-field\b/, 'the cell');
  assert.match(code, /story-start-open-field-\$\{theme\}/, 'one shot per theme: story-start-open-field-{light,dark}');
  assert.match(code, /story-start-open-field[\s\S]{0,400}?E-start-story-edit|E-start-story-edit[^\n]*story-start-open-field/,
    'paired with the still of "story on the card"');
  assert.match(code, /plan-err/, 'no error line shows after the press');
  assert.match(code, /\bby\b[^\n]{0,20}===\s*['"`]person['"`]/, 'the stored changed part is by the person');
  assert.match(code, /mockCheck/, 'the story\'s size before the edit is the mock read\'s size');
});

// The same live run, after the one press: the real feature card's care log row carries the story's counts.
test('the open-field cell reads the real feature card\'s care log row with the story\'s counts, same tab and after a load, light and dark', () => {
  // Whole-line comments are left out: the header's prose alone pins nothing.
  const code = source().split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.match(code, /story-card-log-\$\{theme\}/, 'one shot per theme: story-card-log-{light,dark}');
  assert.match(code, /li\[data-key=\\*["']care\\*["']\]/, 'the care log row of the real card');
  assert.match(code, /\.chat-rc-log-text/, 'its text');
  // The open-field cell: from its first line to the next cell's story record.
  const cell = code.slice(code.indexOf('const openFieldShots'), code.indexOf('const HANDED'));
  assert.ok(cell.includes('story-start-open-field'), 'fixture: the cell was found');
  assert.match(cell, /storyReceiptLine\(stored\)/, 'the expected counts come from the run\'s saved story');
  const sameTab = cell.search(/\b10_?000\b/);
  const load = cell.search(/\?r=log-\$\{theme\}#chat\/\$\{t\.id\}/);
  assert.ok(load >= 0, 'then a fresh load of the thread, at a distinct URL');
  assert.ok(sameTab >= 0 && sameTab < load, 'first a wait of up to 10 s in the same tab, before any navigation');
  assert.match(cell, /\b30_?000\b/, 'up to 30 s for the row after the load');
  assert.match(cell, /chat-rc-receipt/, 'the step receipt stays hidden');
  assert.match(cell, /axOf\(|Accessibility\./, 'the row\'s text read by the accessibility tree');
  assert.match(cell, /\bimg\b/, 'no img element on the card');
});
