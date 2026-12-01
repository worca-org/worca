// The Verifier row's real-browser proof (R-qa-4, R-ux-5) is a CDP script that needs Chrome, so it is not part of
// `npm test`. This needle test pins what the script proves, so a change that drops a state, a theme, a width, a still, a
// measure, a proof column or the sandbox fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const FILE = new URL('../tools/verify-verifier-row-cdp.mjs', import.meta.url);
const source = () => {
  assert.ok(existsSync(FILE), 'tools/verify-verifier-row-cdp.mjs exists');
  return readFileSync(FILE, 'utf8');
};
// assert.ok / deepEqual on names, not assert.match: a miss names what is missing instead of printing the whole script.
const missingFrom = (src, needles) => needles.filter(([, re]) => !re.test(src)).map(([what]) => what);
const quoted = (word) => new RegExp(`['"\`]${word}['"\`]`);
const SHOTS = ['runs-list-gap', 'runs-list-done', 'feature-page', 'checking-card', 'waiting-card'];
// Slice 9 of the small runs (G7-G10): the checking head, the Overview's bar and the Runs list's checking rows.
const CHECKING_SHOTS = ['checking-head', 'checking-overview', 'runs-list-checking'];

test('npm run verify:verifier-row runs it', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.match(pkg.scripts['verify:verifier-row'] || '', /tools\/verify-verifier-row-cdp\.mjs/);
});

test('it shoots the Verifier row states in light and dark, at 1280px and 360px, each beside its G-verifier-row still', () => {
  assert.deepEqual(missingFrom(source(), [
    ...SHOTS.map((state) => [`the shot ${state}`, quoted(state)]),
    ['both themes', /\[\s*'light',\s*'dark'\s*\]/],
    ['1280px', /\b1280\b/],
    ['360px', /\b360\b/],
    ['the G stills', /G-verifier-row-/],
    ['SHOTS', /\bSHOTS/],
    ['STILLS_DIR', /STILLS_DIR/],
  ]), []);
});

test('s9: it also shoots the checking head, the Overview bar and the Runs list while the Verifier checks', () => {
  assert.deepEqual(missingFrom(source(), CHECKING_SHOTS.map((state) => [`the shot ${state}`, quoted(state)])), []);
});

test('it measures a transparent ground, the shield within 1px across and 2px down, its colours, the tile and the 360px fit', () => {
  assert.deepEqual(missingFrom(source(), [
    ['the computed style', /getComputedStyle/],
    ['the background read', /backgroundColor/],
    ['transparent', /rgba\(0, 0, 0, 0\)/],
    ['the check row', /is-check/],
    ['the Verifier row of a run list', /data-key=\\?["']verifier/],
    ['the Verifier mark', /vmark/],
    ['the run rows\' dot', /status-dot/],
    ['the rects compared', /getBoundingClientRect/],
    ['1px across', /<=\s*1\b/],
    ['2px down', /<=\s*2\b/],
    ['the peach probe', /peach/],
    ['the amber probe', /amber/],
    ['the runs-done tile', /runs done|gpage-tiles/],
    ['the page does not scroll sideways', /scrollWidth/],
    ['the viewport width', /clientWidth/],
    ['the measures file', /verifier-row-measure\.json/],
  ]), []);
});

test('it writes the proof table with a deviation column', () => {
  assert.deepEqual(missingFrom(source(), [
    ['the proof file', /verifier-row-proof\.md/],
    ['the table header', /\|\s*state\s*\|\s*theme\s*\|\s*width\s*\|\s*png\s*\|\s*still\s*\|\s*deviation\s*\|/],
  ]), []);
});

test('it runs sandboxed: a temp HOME and WORCA_HOME, the mock engine and the flag, the asking round seeded as a live gaps stop', () => {
  assert.deepEqual(missingFrom(source(), [
    ['a temp dir', /mkdtemp/],
    ['a temp HOME', /\bHOME\b/],
    ['WORCA_HOME', /WORCA_HOME/],
    ['the mock engine', /WORCA_MOCK/],
    ['the flag', /shaperSmallRuns/],
    ['the Verifier\'s gaps stop', /n_verify|asking/],
  ]), []);
});

test('it proves the grey shield of a finished round with gaps by its colour, the outcome word and the fix run row\'s cause', () => {
  assert.deepEqual(missingFrom(source(), [
    ['the grey tone in TONE_PROBE', /TONE_PROBE\s*=\s*\{[^}]*\bother\b/],
    ['the grey probe\'s token', /var\(--ink-3\)/],
    ['the outcome word', /fixed by run|shipped with a reason/],
    ['the fix run row\'s cause', /run-member-cause/],
    ['a stored cause in the seed', /\bcause\s*:/],
    ['the cause\'s words', /fix from the Verifier\\?'s round/],
    ['a plain-wording lead', /\/api\/answerer/],
    ['the screen w6-progress stills', /F-progress-/],
  ]), []);
});
