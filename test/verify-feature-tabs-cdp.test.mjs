// The feature page's tab order real-browser proof (R-qa-4) is a CDP script that needs Chrome, so it is not part of
// `npm test`. This needle test pins what the script proves, so a change that drops a state, a theme, a width, an
// address, a measure or the cap fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const FILE = new URL('../tools/verify-feature-tabs-cdp.mjs', import.meta.url);
const source = () => {
  assert.ok(existsSync(FILE), 'tools/verify-feature-tabs-cdp.mjs exists');
  return readFileSync(FILE, 'utf8');
};

test('npm run verify:feature-tabs runs it', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.match(pkg.scripts['verify:feature-tabs'] || '', /tools\/verify-feature-tabs-cdp\.mjs/);
});

test('it shoots a working and a paused feature in light and dark, at 1280px and 360px, and an unmarked feature', () => {
  const src = source();
  for (const state of ['working', 'paused']) assert.match(src, new RegExp(`['"\`]${state}['"\`]`), `state ${state}`);
  assert.match(src, /\[\s*'light',\s*'dark'\s*\]/);
  assert.match(src, /\b1280\b/);
  assert.match(src, /\b360\b/);
  assert.match(src, /createSliceFeature/, 'the seeded features');
  assert.match(src, /unmarked/i);
});

test('it checks the three Overview addresses, the Ship card address, the card\'s place and the 360px fit', () => {
  const src = source();
  assert.match(src, /['"`\/]runs['"`]/);
  assert.match(src, /['"`\/]overview['"`]/);
  assert.match(src, /requirements\/ship/);
  assert.match(src, /data-ship-card/);
  assert.match(src, /aria-selected/);
  assert.match(src, /gpage-card/);
  assert.match(src, /scrollWidth/);
  assert.match(src, /clientWidth/);
  assert.match(src, /auditGroupPageLayout/);
});

test('it reads the accessibility tree and walks the tabs with the keyboard', () => {
  const src = source();
  assert.match(src, /Accessibility\.getPartialAXTree/);
  assert.match(src, /tablist/);
  assert.match(src, /['"`]Tab['"`]/);
  assert.match(src, /['"`]Enter['"`]/);
});

test('it writes the PNGs, the measures and the proof against the Overview stills into SHOTS_DIR', () => {
  const src = source();
  assert.match(src, /SHOTS_DIR/);
  assert.match(src, /STILLS_DIR/);
  assert.match(src, /feature-tabs-measure\.json/);
  assert.match(src, /feature-tabs-proof\.md/);
  assert.match(src, /A-overview-working-/);
  assert.match(src, /A-overview-paused-/);
  assert.match(src, /in A1, A2, A11, matches/);
  assert.match(src, /outside A1, A2, A11, today/);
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
