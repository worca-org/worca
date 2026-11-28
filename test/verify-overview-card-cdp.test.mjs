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

test('it measures the 360px fit, the head without a button, the run bar and its name in the accessibility tree, and the keyboard', () => {
  const src = source();
  assert.match(src, /scrollWidth/);
  assert.match(src, /clientWidth/);
  assert.match(src, /rd-sheet-head/);
  assert.match(src, /run-status-bar/);
  assert.match(src, /Accessibility\.getPartialAXTree/);
  assert.match(src, /Run 4: Build/);
  assert.match(src, /The run going now: Build/);
  assert.match(src, /['"`]Tab['"`]/);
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
