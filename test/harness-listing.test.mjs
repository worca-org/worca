// test/harness-listing.test.mjs — which harnesses a run-time harness picker lists (ui/public/harness-listing.mjs), by
// Chat's rules: the one the run is already on always; an Off one never; one not installed here offered for setup; the rest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { harnessListing } from '../ui/public/harness-listing.mjs';

const rows = [
  { name: 'claude', ready: true },
  { name: 'codex', ready: false, cause: 'missing', reason: 'cannot run codex (ENOENT)' },
  { name: 'copilot', ready: false, cause: 'signin', reason: 'not signed in' },
  { name: 'opencode', ready: true },
];

test('harnessListing: on and installed lists; Off hides; not installed is offered for setup; signed out still lists', () => {
  const at = (engine, o = {}) => harnessListing(engine, { off: ['opencode'], readiness: rows, ...o });
  assert.equal(at('claude'), 'list');
  assert.equal(at('opencode'), 'hide', 'Off: never offered');
  assert.equal(at('codex'), 'setup', 'not installed: offered for setup');
  assert.equal(at('copilot'), 'list', 'installed, signed out: one step from running');
  assert.equal(at('qwen'), 'list', 'no readiness row: nothing known, listed');
  assert.equal(harnessListing('codex', { off: ['opencode'], readiness: null }), 'list', 'readiness not read yet: listed');
});

test('harnessListing: a harness the run is already on (keep) always lists, Off or not installed', () => {
  assert.equal(harnessListing('opencode', { off: ['opencode'], readiness: rows, keep: ['opencode'] }), 'list');
  assert.equal(harnessListing('codex', { off: [], readiness: rows, keep: ['codex'] }), 'list');
  assert.equal(harnessListing('codex', { off: ['codex'], readiness: rows }), 'hide', 'Off wins over not installed');
});
