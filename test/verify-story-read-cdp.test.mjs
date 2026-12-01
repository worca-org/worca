// The real-browser proof of "While Refiner reads" (R-qa-2) is a CDP script that needs Chrome, so it is not part of
// `npm test`. This needle test pins what the script proves, so a change that drops a state, a still, a theme, a width,
// an accessibility read or the sandbox fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const FILE = new URL('../tools/verify-story-read-cdp.mjs', import.meta.url);
const source = () => {
  assert.ok(existsSync(FILE), 'tools/verify-story-read-cdp.mjs exists');
  return readFileSync(FILE, 'utf8');
};

test('it proves the three states (reading, skipped, not-ready) on a live mock run whose runner it holds or fails', () => {
  const src = source();
  for (const state of ['reading', 'skipped', 'not-ready']) assert.match(src, new RegExp(`['"\`]${state}['"\`]`), `state ${state}`);
  assert.match(src, /_setGuideCheckForTest/);
  assert.match(src, /ui\/server\.mjs/);
  assert.match(src, /\/api\/run\b/);
  assert.match(src, /wf_shape/);
  assert.match(src, /askThreadId/);
  assert.match(src, /askCardId/);
});

test('it reaches Skip by Tab, reads its accessible name, presses it (story/skip) and reads the polite live region', () => {
  const src = source();
  assert.match(src, /['"`]Tab['"`]/);
  assert.match(src, /Accessibility\.get(?:Partial|Full)AXTree/);
  assert.match(src, /story\/skip/);
  assert.match(src, /chat-rc-skip-read/);
  assert.match(src, /care-story-missing/);
  assert.match(src, /aria-live/);
  assert.match(src, /Story not ready · continue from your message\.|STORY_NOT_READY/);
});

test('R-qa-1: it observes the "Story not ready" line from document start, so the empty-then-written order is checked', () => {
  const src = source();
  assert.match(src, /addScriptToEvaluateOnNewDocument/);
  assert.match(src, /MutationObserver/);
  assert.match(src, /__notReady/);
});

test('it shoots light and dark at 1280px and light at 420px, each beside its still from STILLS_DIR', () => {
  const src = source();
  assert.match(src, /\blight\b/);
  assert.match(src, /\bdark\b/);
  assert.match(src, /\b1280\b/);
  assert.match(src, /\b420\b/);
  assert.match(src, /STILLS_DIR/);
  for (const still of ['C-start-refiner-reads', 'C-start-story-not-ready', 'D-start-no-story']) {
    assert.ok(src.includes(still), `still ${still}`);
  }
  assert.match(src, /SHOTS_DIR/);
  assert.match(src, /story-read-proof\.md/);
});

test('it runs sandboxed on its own port, capped at 30 minutes, with the verdict "incomplete" first', () => {
  const src = source();
  assert.match(src, /mkdtemp/);
  assert.match(src, /HOME=/);
  assert.match(src, /env -u FORCE_COLOR/);
  assert.match(src, /WORCA_MOCK/);
  assert.match(src, /WORCA_FLAGS/);
  assert.match(src, /VERIFY_PORT/);
  assert.match(src, /30 \* 60 \* 1000/);
  assert.match(src, /incomplete/);
  assert.doesNotMatch(src, /process\.env\.PORT\b/);
});
