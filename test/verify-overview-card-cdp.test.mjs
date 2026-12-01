// The Overview card's real-browser proof (R-qa-4) is a CDP script that needs Chrome, so it is not part of `npm test`.
// This needle test pins what the script proves, so a change that drops a state, a theme, a width, a still, a measure or
// the cap fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const FILE = new URL('../tools/verify-overview-card-cdp.mjs', import.meta.url);
const source = () => {
  assert.ok(existsSync(FILE), 'tools/verify-overview-card-cdp.mjs exists');
  return readFileSync(FILE, 'utf8');
};

test('npm run verify:overview-card runs it', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.match(pkg.scripts['verify:overview-card'] || '', /tools\/verify-overview-card-cdp\.mjs/);
});

test('it shoots the working, paused, open-PR and Product-lead states in light and dark, at 1280px and 360px', () => {
  const src = source();
  for (const state of ['working', 'paused', 'open-pr', 'working-product']) assert.match(src, new RegExp(`['"\`]${state}['"\`]`), `state ${state}`);
  assert.match(src, /\[\s*'light',\s*'dark'\s*\]/);
  assert.match(src, /\b1280\b/);
  assert.match(src, /\b360\b/);
  assert.match(src, /createSliceFeature/, 'the seeded features');
  assert.match(src, /\/api\/answerer/, 'the Product lead is set over the API');
});

// Slice 10 (R-qa-1, R-ux-6): the one bar, as the accessibility tree reads it, and where it sits.
test('it measures the 360px fit, the status head, the one bar and its value in the accessibility tree, and where the bar sits', () => {
  const src = source();
  // assert.ok / deepEqual on names: a miss names what is missing instead of printing the whole script.
  const needles = [
    ['the overflow measure', /scrollWidth/],
    ['the width it is measured against', /clientWidth/],
    ['the sheet head', /rd-sheet-head/],
    ['the one bar', /gpage-runs-bar/],
    ['its role', /progressbar/],
    ['its value text', /valuetext/i],
    ['the accessibility tree', /Accessibility\.getPartialAXTree/],
    ['the label', /\d+ of \d+ runs done/],
    ['no stage names on the card', /run-prog-mark/],
    ['the detail in words', /Run \d of \d · Build/],
    ['the bar against the status head', /run-status-head/],
    ['the bar above the label rows', /gpage-labels/],
    ['the bar label uncut at 360px', /run-chain-label/],
  ];
  assert.deepEqual(needles.filter(([, re]) => !re.test(src)).map(([what]) => what), []);
  assert.equal(/Run 4: Build|The run going now/.test(src), false, 'the current run\'s bar and its name are gone');
});

// Slice 10 (R-qa-6, R-qa-2): one badge left edge per column of roles (the agreed F-progress still), at every width.
test('it measures every role badge\'s left edge per column with short and long role names, beside the F-progress stills', () => {
  const src = source();
  const needles = [
    ['the badges', /\.ov-role > \.badge/],
    ['their left edge', /getBoundingClientRect\(\)\.left/],
    ['a spread of 0.5px or less', /0\.5\b/],
    ['a QA requirement seeded', /R-qa-\d/],
    ['an Engineering requirement seeded', /R-arch-\d/],
    ['a Compliance requirement seeded', /R-comp-\d/],
    ['the widest count', /10 of 12/],
    ['the progress state', /['"`]progress['"`]/],
    ['the 1280px still', /F-progress-(?!420)/],
    ['the 420px still', /F-progress-420-/],
    ['a 648px and a 649px card', /PROGRESS_CARDS = \[648, 649\]/],
    ['the card\'s content width, as the container query reads it', /paddingLeft[\s\S]*borderLeftWidth|borderLeftWidth[\s\S]*paddingLeft/],
    ['the measured bracket when no viewport hits the edge', /bracket/],
    ['the column count', /columns/],
    ['no badge cut', /cutBadges/],
    ['no role row overflowing', /overflowRows/],
    ['the bar label uncut', /cutLabel/],
    ['the cut count, with "…" and its title', /cutCounts[\s\S]*textOverflow[\s\S]*10 of 12 requirements built/],
    ['the bar named "Runs"', /name === 'Runs'/],
    ['the worst case seeded as data', /WORST_OUTLINE/],
    ['a name longer than its column', /Compliance and legal review/],
  ];
  assert.deepEqual(needles.filter(([, re]) => !re.test(src)).map(([what]) => what), []);
  // A fixed name column never shrinks with its button: the old narrowing loop would push the name out of it.
  assert.equal(/b\.style\.width = px/.test(src), false, 'no loop narrows a role button until its name shrinks');
  assert.equal(/textContent = 'your mark'|textContent = '10 of 12'/.test(src), false, 'the worst case is seeded data, not a text swap');
  assert.equal(/\b521\b|PROGRESS_CARDS = \[521/.test(src), false, 'the slice-6 two-column edge is gone');
});

// Slice 10 (D15): the reviewer reads each roles cell's pass from the measure JSON by these names.
test('its measure JSON names the pass fields of a roles cell, both sides of the 598px edge, and the proof states the seed\'s counts', () => {
  const src = source();
  const needles = [
    ...['spreads', 'columns', 'contentWidth', 'cutNames', 'cutBadges', 'overflowRows', 'cutLabel', 'cutCounts']
      .map((field) => [`the ${field} field`, new RegExp(`\\b${field}\\b`)]),
    ['the 598px side of the edge', /\b598\b/],
    ['the 599px side of the edge', /\b599\b/],
    ['the seed\'s counts beside the stills', /5 runs, 3 done, run 4 at build/],
  ];
  assert.deepEqual(needles.filter(([, re]) => !re.test(src)).map(([what]) => what), []);
});

test('it measures the four tiles: their order under the Project row, one row wide, 2 × 2 at a 520px card, labels above at 420px, no focus stop', () => {
  const src = source();
  // assert.ok, not assert.match: a miss names what is missing instead of printing the whole script.
  const needles = [
    ['the card order', /rd-sheet-head,labels,route,rd-kv,tiles/],
    ['the tiles', /\.gpage-tiles/],
    ...['runs done', 'story criteria built', 'cost', 'time'].map((label) => [`the ${label} tile`, new RegExp(`['"\`]${label}['"\`]`)]),
    ['rows and columns from the tiles\' positions', /getBoundingClientRect/],
    ['a 520px card', /\b520\b/],
    ['a 420px card', /\b420\b/],
    ['the label of a fact row', /rd-kv-k/],
    ['the value of a fact row', /rd-kv-v/],
    ['nothing in the tiles takes the focus', /tabindex|focusable/i],
  ];
  assert.deepEqual(needles.filter(([, re]) => !re.test(src)).map(([what]) => what), []);
  assert.equal(/s5, not built here|s5 removes them/.test(src), false, 'the proof\'s regions say the tiles are built');
});

test('it shoots the three role states, compared with their C-roles stills', () => {
  const src = source();
  // assert.ok, not assert.match: a miss names what is missing instead of printing the whole script.
  const missing = [];
  for (const state of ['roles-your-mark', 'roles-filter-design', 'roles-filter-asking-stop']) {
    if (!new RegExp(`['"\`]${state}['"\`]`).test(src)) missing.push(`state ${state}`);
  }
  for (const still of ['C-roles-your-mark-', 'C-roles-filter-design-', 'C-roles-filter-asking-stop-']) {
    if (!src.includes(still)) missing.push(`compared with ${still}*`);
  }
  assert.deepEqual(missing, []);
});

test('it measures the pressed role, the narrowed line, what gives way, the stops, and the 360px role column', () => {
  const src = source();
  const needles = [
    ['the role buttons', /\.ov-role\b/],
    ['the pressed state', /aria-pressed/],
    ['the narrowed line', /gpage-narrow-line/],
    ['its live region', /aria-live/],
    ['the Ship line', /gpage-ship/],
    ['Show order', /gpage-order/],
    ['the open stops', /chat-rc-stops/],
    ['a long role name', /ov-role-name/],
    ['its ellipsis', /ellipsis|textOverflow/],
    // R-qa-14: a name actually cut at 360px (asserted, not only styled), and shots tall enough for the narrowed parts.
    ['a name that is cut', /cut && [^\n]*ellipsis/],
    ['the stops list present', /the stops list present/],
    ['a shot down to the runs', /captureBeyondViewport|tallShot/],
    ['a role with no run', /0 runs/],
  ];
  assert.deepEqual(needles.filter(([, re]) => !re.test(src)).map(([what]) => what), []);
});

// R-po-5: a narrowed row is the role's ids, then the row's own word, none for a done run.
test('it expects the Design rows without a state word of their own, and fails on a narrowed row saying built or building', () => {
  const src = source();
  // assert.ok / deepEqual on names: a miss names what is missing instead of printing the whole script.
  const needles = [
    ['the done Design row, its ids alone', /\['oq000002', 'R-ux-1, R-ux-2'\]/],
    ['the waiting Design row', /\['oq000004', 'R-ux-3 · waiting for you'\]/],
    ['the check for "built" or "building" on a narrowed row', /\\+bbuil\((?:\?:)?(?:t\|ding|ding\|t)\)\\+b/],
  ];
  assert.deepEqual(needles.filter(([, re]) => !re.test(src)).map(([what]) => what), []);
});

// R-po-2: the Goal row reads the seeded request's first sentence, never the seeded split reason.
test('it reads the Goal row and checks it is the seeded request\'s first sentence', () => {
  const src = source();
  // assert.ok, not assert.match: a miss names what is missing instead of printing the whole script.
  const needles = [
    ['the Goal row check', /m\.goal === 'Let people tag runs\.'/],
    ['the seeded request', /Let people tag runs\. Then filter by tag\./],
  ];
  assert.deepEqual(needles.filter(([, re]) => !re.test(src)).map(([what]) => what), []);
  assert.equal(/a stored goal/.test(src), false, 'the app stores no goal: the header says so no more');
});

// One next step per feature (R-qa-4): the head's one main in the your-turn and Mark cells, none while paused.
test('it shoots the your-turn, Mark and paused cells and the chat card\'s your-turn cell, beside their stills', () => {
  const src = source();
  const missing = [];
  for (const state of ['your-turn', 'mark', 'paused']) if (!new RegExp(`['"\`]${state}['"\`]`).test(src)) missing.push(`state ${state}`);
  for (const still of ['A-overview-your-turn-', 'A-overview-mark-', 'A-overview-paused-', 'E-chat-card-your-turn-']) {
    if (!src.includes(still)) missing.push(`compared with ${still}*`);
  }
  assert.deepEqual(missing, []);
});

test('it checks the head\'s one main, no primary in the page bar, the Mark press on the Ship card and Tab to the main with its name', () => {
  const src = source();
  const needles = [
    ['the head\'s main', /next-main/],
    ['no primary in the page bar', /gpage-bar[^\n]*btn-primary/],
    ['the Ship card', /data-ship-card/],
    ['where the focus lands', /activeElement[^\n]*data-ship-card|data-ship-card[^\n]*activeElement|contains\(document\.activeElement\)/],
    ['the accessibility tree', /Accessibility\.getPartialAXTree/],
    ['Tab', /['"`]Tab['"`]/],
  ];
  assert.deepEqual(needles.filter(([, re]) => !re.test(src)).map(([what]) => what), []);
  assert.equal(/s11, not built here/.test(src), false, 'the proof\'s regions say the head\'s one button is built');
});

test('it writes the PNGs, the measures and the proof against the Overview stills into SHOTS_DIR', () => {
  const src = source();
  assert.match(src, /SHOTS_DIR/);
  assert.match(src, /STILLS_DIR/);
  assert.match(src, /overview-card-measure\.json/);
  assert.match(src, /overview-card-proof\.md/);
  for (const still of ['A-overview-working-', 'A-overview-paused-', 'A-overview-shipped-', 'A-overview-working-product-', 'A-overview-narrow-']) {
    assert.ok(src.includes(still), `compared with ${still}*`);
  }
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

// Slice 22 (D11): a stopped run 2 after Re-plan the rest and after Cancel the rest, beside the feature still.
test('it shoots the replan-after-stop and cancel-after-stop cells, checking the status head\'s words, no head main and the Runs row', () => {
  const src = source();
  // assert.ok / deepEqual on names: a miss names what is missing instead of printing the whole script.
  const needles = [
    ...['replan-after-stop', 'cancel-after-stop'].map((cell) => [`the cell ${cell}`, new RegExp(`['"\`]${cell}['"\`]`)]),
    ['the re-planning words', /Re-planning the rest/],
    ['the canceled words', /The rest was canceled/],
    ['the Canceled word', /['"`]Canceled['"`]/],
    ['the rest canceled as the app cancels it', /cancelRest|\/cancel\b/],
    ['the Runs row line', /runs-row-sub/],
  ];
  assert.deepEqual(needles.filter(([, re]) => !re.test(src)).map(([what]) => what), []);
});
