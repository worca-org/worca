// The Ship card's real-browser proof (R-qa-4, R-ux-5) is a CDP script that needs Chrome, so it is not part of `npm test`.
// This needle test pins what the script proves, so a change that drops a state, a theme, a width, a still, a measure, a
// part of the 360px sweep, the sandbox or the cap fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const FILE = new URL('../tools/verify-ship-card-cdp.mjs', import.meta.url);
const source = () => {
  assert.ok(existsSync(FILE), 'tools/verify-ship-card-cdp.mjs exists');
  return readFileSync(FILE, 'utf8');
};
// assert.ok / deepEqual on names, not assert.match: a miss names what is missing instead of printing the whole script.
const missingFrom = (src, needles) => needles.filter(([, re]) => !re.test(src)).map(([what]) => what);
const quoted = (word) => new RegExp(`['"\`]${word}['"\`]`);
const SHOTS = ['to-mark', 'to-mark-product', 'not-met-reason', 'checked-open', 'narrow'];

test('npm run verify:ship-card runs it', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.match(pkg.scripts['verify:ship-card'] || '', /tools\/verify-ship-card-cdp\.mjs/);
});

test('it shoots the five Ship states in light and dark at 1280px, each beside its F-ship still', () => {
  const src = source();
  assert.deepEqual(missingFrom(src, [
    ...SHOTS.map((state) => [`the shot ${state}`, quoted(state)]),
    ['both themes', /\[\s*'light',\s*'dark'\s*\]/],
    ['1280px', /\b1280\b/],
    ['390px for the narrow shot', /\b390\b/],
    ['the F-ship stills', /F-ship-/],
    ['SHOTS_DIR', /SHOTS_DIR/],
    ['STILLS_DIR', /STILLS_DIR/],
    ['the Product lead, set over the API', /\/api\/answerer/],
    ['the seeded features', /createSliceFeature/],
  ]), []);
});

test('it measures off Create (aria-disabled, in the Tab order, its description) and where focus lands after Met', () => {
  assert.deepEqual(missingFrom(source(), [
    ['aria-disabled', /aria-disabled/],
    ['aria-description', /aria-description/],
    ['tabIndex', /tabIndex/],
    ['a Tab press', /['"`]Tab['"`]/],
    ['the reason', /Blocked: /],
    ['the focused element', /activeElement/],
  ]), []);
});

test('it measures the 520px and 560px cards, in technical and plain wording: the control cell under the text, then in the row', () => {
  assert.deepEqual(missingFrom(source(), [
    ['a 520px card', /\b520\b/],
    ['a 560px card', /\b560\b/],
    ['the card width read back', /clientWidth/],
    ['the control cell', /ask-shipcard-ctl/],
    ['the text', /plan-check-label/],
    ['the rects compared', /getBoundingClientRect/],
    ['the chat card\'s Ship host', /chat-rc-ship/],
    ['the plain lead', /is-plain|to-mark-product/],
  ]), []);
});

test('it sweeps every R-ux-5 part at 360px in both themes: inside its card, nothing scrolling the page sideways', () => {
  const src = source();
  assert.deepEqual(missingFrom(src, [
    ['360px', /\b360\b/],
    ['420px (tile labels above values)', /\b420\b/],
    ['the page does not scroll sideways', /scrollWidth/],
    ['the viewport width', /clientWidth/],
    ['the Effort picker on the Start card', /effort-line[^\n]*is-picker|is-picker/],
    ['the read-only Effort line', /effort-line/],
    ['the Overview card', /gpage-card/],
    ['its tiles', /gpage-tiles/],
    ['its roles', /ov-role/],
    ['the status head\'s main button', /next-main/],
    ['the status head\'s detail line', /run-status-detail/],
    ['the feature tab strip', /gpage-tabs/],
    ['the open stop and the stop list', /chat-rc-stops/],
    ['the stop line', /chat-rc-stop-line/],
    ['the chat card\'s Ship card', /chat-rc-ship/],
    ['the Runs list feature row', /runs-item|data-row-key/],
    ['the Ship card', /data-ship-card/],
    ['the reason field open', /ship-mark-/],
    ['one row per part', /narrow-sweep\.md/],
    ['the accepted gap', /Known gap/],
    ['the measures file', /ship-card-measure\.json/],
  ]), []);
});

// The requirement's own example. Layout needs a real browser, so this pins that the proof measures exactly this case;
// `npm run verify:ship-card` is what runs it.
test('R-ux-5 example: at 360px in dark theme the Overview card, the Effort line labels and the Ship rows stay inside the card, and the status head\'s button sits under its detail line', () => {
  assert.deepEqual(missingFrom(source(), [
    ['360px', /\b360\b/],
    ['the dark theme', /'dark'/],
    ['the Overview card', /gpage-card/],
    ['the Effort line labels', /effort-(?:label|word|end)/],
    ['the Ship rows', /plan-check-row/],
    ['inside the card: rects compared', /getBoundingClientRect/],
    ['the status head\'s button', /next-main/],
    ['its detail line', /run-status-detail/],
    ['the button under the detail line', /\.bottom\b|bottom\b/],
  ]), []);
});

test('it runs sandboxed: a temp HOME and WORCA_HOME, the mock engine and the flag, a pinned port, the cap, "incomplete" first', () => {
  const src = source();
  assert.deepEqual(missingFrom(src, [
    ['a temp dir', /mkdtemp/],
    ['HOME', /process\.env\.HOME\s*=/],
    ['WORCA_HOME', /WORCA_HOME/],
    ['the mock engine', /WORCA_MOCK\s*=\s*'1'/],
    ['the flag', /WORCA_FLAGS\s*=\s*'shaperSmallRuns'/],
    ['its own port', /VERIFY_PORT/],
    ['a busy port is reported', /already in use/],
    ['the 30-minute cap', /30 \* 60 \* 1000/],
    ['the log written as incomplete first', /writeLog\('incomplete'\)/],
    ['a free Chrome debugging port', /'--remote-debugging-port=0'/],
  ]), []);
  // It never binds the inherited PORT (the host app's).
  assert.equal(/process\.env\.PORT\b/.test(src), false, 'never the inherited PORT');
});
