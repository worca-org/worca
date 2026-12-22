// test/ui-settings-tabs-deep-link.test.mjs — the case of test/ui-settings-tabs.test.mjs that needs the app LOADED on a
// legacy address: the app reads its address once, so it has a file and a boot of its own.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const GSETS = [{ id: 'gr_org', name: 'Org Policy', origin: null,
  settings: { honorProjectSettings: true, envScrub: true, envAllowlist: ['NPM_TOKEN'], protectedPaths: [], deny: [] } }];
const app = useSharedApp({ before, beforeEach, after }, {
  url: 'http://localhost:4319/#guardrails/gr_org',
  fetchHandler: (u) => (u.includes('/api/guardrails') ? Promise.resolve({ ok: true, status: 200, json: async () => ({ guardrails: GSETS }) }) : null),
});

// Read here, before the first reset routes the app away from the address it loaded on.
let loaded = null;
before(async () => {
  await app.settle(3);
  const { window, document: doc } = app;
  loaded = {
    hash: window.location.hash,
    guardrails: !doc.querySelector('.settings-pane[data-tab="guardrails"]').classList.contains('hidden'),
    wizard: !doc.querySelector('#plugin-modal').classList.contains('hidden'),
  };
});

test('a legacy deep link at BOOT lands on the tab (no hashchange involved)', () => {
  assert.deepEqual(loaded, { hash: '#settings/guardrails/gr_org', guardrails: true, wizard: true });
});
