// The stop anatomy's real-browser proof (R-qa-4) is a CDP script that needs Chrome, so it is not part of `npm test`.
// This needle test pins what the script proves, so a change that drops a wording, a surface, a theme, a width, a still,
// a measure or the cap fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const FILE = new URL('../tools/verify-stop-anatomy-cdp.mjs', import.meta.url);
const source = () => {
  assert.ok(existsSync(FILE), 'tools/verify-stop-anatomy-cdp.mjs exists');
  return readFileSync(FILE, 'utf8');
};
/** assert.ok, not assert.match: a miss names what is missing instead of printing the whole script. */
const missingFrom = (src, needles) => needles.filter(([, re]) => !re.test(src)).map(([what]) => what);
const quoted = (word) => new RegExp(`['"\`]${word}['"\`]`);

test('npm run verify:stop-anatomy runs it', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.match(pkg.scripts['verify:stop-anatomy'] || '', /tools\/verify-stop-anatomy-cdp\.mjs/);
});

test('it shoots the technical and plain wording on the feature page, the run page and the run panel, light and dark, at 1280px and 360px', () => {
  const src = source();
  assert.deepEqual(missingFrom(src, [
    ...['technical', 'plain', 'feature-page', 'run-page', 'run-panel'].map((w) => [`state or surface ${w}`, quoted(w)]),
    ['both themes', /\[\s*'light',\s*'dark'\s*\]/],
    ['1280px', /\b1280\b/],
    ['360px', /\b360\b/],
    ['a seeded plan-check stop', /planStop/],
    ['the plain lead set over the API', /\/api\/answerer/],
  ]), []);
});

test('it measures one visible primary, the Then → other → main order, the main button\'s name, the 360px fit and no run number in plain', () => {
  const src = source();
  assert.deepEqual(missingFrom(src, [
    ['the Then line', /stopa-then/],
    ['the other button', /stopa-other/],
    ['the main button', /stopa-main/],
    ['the visible primaries', /btn-primary/],
    ['scrollWidth', /scrollWidth/],
    ['clientWidth', /clientWidth/],
    ['the accessibility tree', /Accessibility\.getPartialAXTree/],
    ['the title shown on every surface', /^\s*check\(m\.titleShown,/m],
    ['no requirement id in plain', /R-\[a-z\]\+-\\d/],
  ]), []);
});

test('it writes the PNGs beside their stills, the measures and the proof into SHOTS_DIR', () => {
  const src = source();
  assert.deepEqual(missingFrom(src, [
    ['SHOTS_DIR', /SHOTS_DIR/],
    ['STILLS_DIR', /STILLS_DIR/],
    ['the shot names', /stop-anatomy-\$\{/],
    ['the measures', /stop-anatomy-measure\.json/],
    ['the proof', /stop-anatomy-proof\.md/],
    ...['D-stop-on-feature-page', 'D-stop-on-run-page', 'D-stop-on-run-panel'].map((s) => [`compared with ${s}*`, new RegExp(s)]),
  ]), []);
});

// Slice 8: the other run stops are proof scenarios too, each measured inside its own container and paired with its still.
test('it shoots the eight run-stop scenarios, each measured in the container that draws it', () => {
  const src = source();
  const scenarios = ['requirement-change', 'requirement-change-product', 'requirement-no-text', 'objection', 'held-clash', 'held-ask', 'stopped', 'stopped-failed'];
  assert.deepEqual(missingFrom(src, [
    ...scenarios.map((s) => [`scenario ${s}`, quoted(s)]),
    // The question stops on the feature page's open stop; the held rows in the controls' held block; the failed run's stop
    // on its line. (The stopped footer block sits in the same controls host.)
    ['the open stop\'s panel', /\.qpanel/],
    ['the held block', /\.shape-feature-held/],
    ['the failed line\'s body', /\.chat-rc-stop-body/],
  ]), []);
});

test('it pairs the scenarios with the six run stills', () => {
  const src = source();
  const stills = ['requirement-change', 'requirement-change-product', 'requirement-no-text', 'stopped', 'objection', 'held-clash'];
  assert.deepEqual(missingFrom(src, stills.map((s) => [`still D-run-${s}`, new RegExp(`D-run-${s}(?![\\w]|-product)`)])), []);
});

// Slice 9: the twelve step rows are proof scenarios too (STEP_SCENARIOS, named by their row), with the Split's ⋯ opened.
test('it shoots the twelve step scenarios, seeded as the marked run\'s Care, Requirements, Prototype and Split asks, and the Split\'s ⋯', () => {
  const src = source();
  const rows = ['start', 'requirements', 'requirements-fix', 'prototype-offered', 'prototype-offered-lean', 'prototype-failed', 'prototype-built',
    'prototype-remark', 'split', 'split-objections', 'split-refused', 'split-one'];
  assert.deepEqual(missingFrom(src, [
    ['STEP_SCENARIOS', /\bSTEP_SCENARIOS\b/],
    ...rows.map((s) => [`scenario ${s}`, quoted(s)]),
    ['a Care ask', /kind:\s*'care'/],
    ['a Prototype ask', /kind:\s*'prototype'/],
    ['the small-runs marker', /\bsmallRuns\b/],
    ['the Split\'s ⋯', /plan-more/],
    ['the Chat card surface, named like the other surfaces', quoted('chat-card')],
  ]), []);
});

test('it pairs the step scenarios with the thirteen step stills', () => {
  const src = source();
  // The Start still is one per theme; the others carry the theme as a suffix, like the run stills.
  const stills = ['B-effort-start-worca-pick', 'D-requirements-agree(?!-product)', 'D-requirements-agree-product', 'D-requirements-no-example',
    'D-prototype-offered(?!-lean)', 'D-prototype-offered-lean', 'D-prototype-failed', 'D-prototype-built', 'D-prototype-change',
    'D-split-approve', 'D-split-objections', 'D-split-refused', 'D-split-one-run'];
  assert.deepEqual(missingFrom(src, stills.map((s) => [`still ${s}`, new RegExp(s)])), []);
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

// Run 10 (R-qa-4): the Verifier's rows and a stopped run's page and panel (D6) are proof scenarios too.
test('it shoots the Verifier scenarios, seeded as the gap question and a halted check', () => {
  const src = source();
  assert.deepEqual(missingFrom(src, [
    ['VERIFIER_SCENARIOS', /\bVERIFIER_SCENARIOS\b/],
    ...['gap-fix', 'gap-ship', 'gap-change'].map((s) => [`scenario ${s}`, quoted(s)]),
    ['a gap stop built by verifyStop', /\bverifyStop\b/],
    ['a halted check', /['"`]halted['"`]/],
  ]), []);
});

test('it pairs them, and the stopped run\'s page and panel, with their stills', () => {
  const src = source();
  const stills = ['D-verifier-gap-fix', 'D-verifier-gap-ship', 'D-verifier-gap-change', 'D-verifier-stopped'];
  assert.deepEqual(missingFrom(src, [
    ...stills.map((s) => [`still ${s}`, new RegExp(s)]),
    ['the stopped run\'s line on its page and panel', /\.stop-home/],
    ['its link', /rd-fact-link/],
    ['the recorded differences', /recorded differences/i],
  ]), []);
});

// Run 13 (R-ux-3): the Requirements step's role folds draw the role icons, measured on its `requirements` cells.
test('its requirements cells measure the step\'s role icons named by the role and no letter box', () => {
  assert.deepEqual(missingFrom(source(), [
    ['the fold heads', /shape-role-fold-head/],
    ['their icons', /plan-check-icon/],
    ['an image', /role="img"|role=img|getAttribute\('role'\)[^\n]*'img'/],
    ['named by the role: the visible name', /shape-role-fold-name/],
    ['no letter box', /shape-role-fold-ic/],
    ['the requirements stills', /D-requirements-agree/],
  ]), []);
});
