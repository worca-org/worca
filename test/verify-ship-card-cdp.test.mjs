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

// Slice 19: each open To mark row (the one holding the Met / Not met / Dropped group) has its full text as tooltip.
test('it checks every open To mark row\'s tooltip equals its label text', () => {
  assert.deepEqual(missingFrom(source(), [
    ['the open rows, by their mark group', /querySelector\(['"`](?::scope )?[^'"`\n]*\.seg['"`]\)/],
    ['the title compared with the label text', /\.title\s*===?\s*[^\n]*(?:textContent|label)/],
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

// Run 13 (R-qa-4, R-ux-3): the Requirements tab's folds and rows are proof cells of the same script.
const REQ_CELLS = ['reqs-ship', 'reqs-building', 'reqs-plain', 'reqs-narrow'];

test('it shoots the Requirements tab (ship, building, plain, 360px) in light and dark beside its F-requirements-tab stills and measures icons, the all-met fold and the plain id column', () => {
  assert.deepEqual(missingFrom(source(), [
    ...REQ_CELLS.map((cell) => [`the cell ${cell}`, quoted(cell)]),
    ['both themes', /\[\s*'light',\s*'dark'\s*\]/],
    ['360px', /\b360\b/],
    ['the F-requirements-tab stills', /F-requirements-tab-/],
    ['the Requirements tab', /shape-feature-reqs/],
    ['the fold heads', /shape-role-fold-head/],
    ['their icons', /plan-check-icon/],
    ['each icon\'s accessible name', /aria-label/],
    ['against the visible name', /shape-role-fold-name/],
    ['no letter box', /shape-role-fold-ic/],
    ['the all-met fold shut', /aria-expanded/],
    ['its summary', /0 open/],
    ['the plain id column', /plan-check-id/],
    ['the notes\' right edges', /plan-check-detail/],
    ['nothing scrolls sideways', /scrollWidth/],
    ['the viewport width', /clientWidth/],
    ['the measures file', /ship-card-measure\.json/],
  ]), []);
});

test('its Requirements cells read the tab\'s new words: a waiting row with no role, the run link then the state word', () => {
  const src = source();
  assert.deepEqual(missingFrom(src, [
    ['the waiting row\'s words', /waiting for you to confirm/],
    ['the run link', /rd-fact-link/],
  ]), []);
  assert.equal(/waiting for you to confirm · /.test(src), false, 'no role after the waiting words');
});

// Slice 15 (R-qa-4, R-ux-5): the Verifier notes, unanswered and all accepted, are proof cells of the same script.
const NOTE_CELLS = ['notes-unanswered', 'notes-all-accepted'];

test('it shoots the notes unanswered and all accepted (light and dark, 1280px and 360px) beside the H-notes stills and walks the answer group by keyboard', () => {
  assert.deepEqual(missingFrom(source(), [
    ...NOTE_CELLS.map((cell) => [`the cell ${cell}`, quoted(cell)]),
    ['both themes', /\[\s*'light',\s*'dark'\s*\]/],
    ['1280px', /\b1280\b/],
    ['360px', /\b360\b/],
    ['the H-notes stills', /H-notes-/],
    ['the answer buttons', /ship-answer-/],
    ['the group\'s accessible name', /what happens to it/],
    ['each button\'s description', /aria-description/],
    ['the ArrowRight press', /ArrowRight/],
    ['the focus on the next answer', /ship-answer-note-1-fix/],
    ['the pressed state read back', /aria-pressed/],
    ['the new check of Change', /-change/],
    ['nothing scrolls sideways', /scrollWidth/],
  ]), []);
});

// Slice 16 (R-qa-14, R-qa-4): a fix run chosen, and added, are proof cells of the same script.
const FIX_CELLS = ['notes-one-fix-now', 'notes-fix-run-added'];

test('it shoots a note on Fix now and one with its fix run added, checking the add button, the added row and its count', () => {
  const src = source();
  assert.deepEqual(missingFrom(src, [
    ...FIX_CELLS.map((cell) => [`the cell ${cell}`, quoted(cell)]),
    ['both cells among the note cells', /NOTE_CELLS\s*=\s*\[[^\]]*'notes-one-fix-now'[^\]]*'notes-fix-run-added'/],
    ['the add button', /ship-fix-runs/],
    ['its label', /Add 1 fix run, then check again/],
    ['its Then line', /1 fix run starts and the Verifier checks again/],
    ['the added row', /fix run added/],
    ['the added run\'s number in its tooltip', /Fix run (?:\$\{FIX_RUN\}|\d+)/],
    ['the count line', /1 fix run added/],
    ['the H-notes stills', /H-notes-/],
  ]), []);
});

// Slice 17 (R-qa-4, R-ux-5, R-ux-6): two notes on Later on the ready card, the dialog's Follow-ups row, and the shipped
// card are proof cells of the same script.
const FOLLOW_UP_CELLS = ['notes-two-later-ready', 'notes-dialog-follow-ups', 'notes-shipped'];

test('it shoots two follow-ups on the ready card, in the dialog and on the shipped card, each beside its H-notes still', () => {
  const src = source();
  assert.deepEqual(missingFrom(src, [
    // NOTE_CELLS pairs each cell with its still: H-notes-{name without "notes-"}-{theme}.png.
    ...FOLLOW_UP_CELLS.map((cell) => [`the cell ${cell} among the note cells`, new RegExp(`NOTE_CELLS\\s*=\\s*\\[[^\\]]*'${cell}'`)]),
    ['the H-notes stills', /H-notes-\$\{name\.replace\(\/\^notes-\//],
    ['the shipped card', /data-ship-card="applied"/],
    ['the dialog row', /\.shipit-follow-ups/],
    ['the count line', /2 follow-ups(?! are)/],
    ['the dialog sentence', /2 follow-ups are listed in the pull request/],
    ['two notes seeded on Later', /answer:\s*'later'/],
    ['a shipped seed', /ship_mode/],
    ['the shipped outcome words', /'follow-up'|"follow-up"|`follow-up`/],
    ['nothing scrolls sideways', /scrollWidth/],
  ]), []);
});

// Slice 22 (D11): note 1 on Fix now with no run, note 2 unanswered: "Answer 1 note" lands on note 2.
test('it shoots a Fix now note beside an unanswered one, pressing "Answer 1 note" and checking the focus is on note 2', () => {
  assert.deepEqual(missingFrom(source(), [
    ['the cell notes-fix-and-open among the note cells', /NOTE_CELLS\s*=\s*\[[^\]]*'notes-fix-and-open'/],
    ['the head\'s button', /Answer 1 note/],
    ['note 2\'s Accept', /ship-answer-note-2-accept/],
    ['where the focus lands', /activeElement/],
  ]), []);
});

// J1–J8: the notes say what you decide. Accept all, the keyboard at 360px, the pressed and hovered looks, and a long
// note beside a short one are proof cells of the same script, beside the wave6-verifier-notes stills.
const J_CELLS = ['notes-accept-all', 'notes-narrow-keyboard', 'notes-pressed-hover', 'notes-long-short'];

test('J: it shoots Accept all, the narrow keyboard walk, the pressed and hovered answers and the long and short notes beside the wave6-verifier-notes stills', () => {
  const src = source();
  assert.deepEqual(missingFrom(src, [
    ...J_CELLS.map((cell) => [`the cell ${cell}`, quoted(cell)]),
    ['the stills', /wave6-verifier-notes-/],
    ['the sentence', /Say what happens to each before you ship/],
    ['the Accept all button', /ship-notes-accept-all/],
    ['the computed style', /getComputedStyle/],
    ['the pressed ring', /boxShadow|box-shadow/],
    ['the hover token', /--hover-on-field/],
    ['a real hover', /mouseMoved|forcePseudoState/],
    ['the new result word', /fix run to add/],
  ]), []);
  assert.equal(/Accepted by you|Answer note (?:\d|\$\{)/.test(src), false, 'no old answer word or group name is left');
});

test('J, R-qa-13: at 360px it measures every option at 28px with nothing cut, focuses one for a shot, and reads the two-line clamp', () => {
  assert.deepEqual(missingFrom(source(), [
    ['each button\'s box', /getBoundingClientRect/],
    ['the 28px height', /height[^\n]{0,60}\b28\b|\b28\b[^\n]{0,60}height/],
    ['no cut label', /scrollWidth\s*<=\s*[\w.?]*clientWidth/],
    ['the focus', /\.focus\(/],
    ['the cut note\'s height', /clientHeight/],
    ['two lines of it', /lineHeight/],
    ['Show opened to Hide', /\bHide\b/],
    ['the ArrowDown press', /ArrowDown/],
  ]), []);
});
