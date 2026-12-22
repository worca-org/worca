// test/ui-settings-about-first-load.test.mjs — the cases of test/ui-settings-about.test.mjs that need an app no answer has
// painted yet: the About card's static fallback (a painted card never goes back to it), and the version answer the page
// asks for while it loads. No settings answer of this file names a usable repo or release.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { checkRows } from './helpers/rows.mjs';

const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'));
// package.json repository.url in browsable form (same normalisation as ui/server.mjs).
const REPO_URL = pkg.repository.url.replace(/^git\+/, '').replace(/\.git$/, '');
// U+2014: what index.html's `&mdash;` placeholder parses to.
const EM_DASH = '\u2014';
const PAINTED_VERSION = '9.9.9-test';   // not package.json's, so a painted and a static card differ

const OUTDATED = { current: PAINTED_VERSION, latest: '10.0.0', status: 'outdated', enabled: true, checkedAt: '2026-10-23T00:00:00.000Z', links: {} };
const NO_APP = {
  root: '', projectsRoot: '', projectsRootDefault: '/home/me', default: '/home/me',
  pipelineCostLimitUsd: null, totalCostLimitUsd: null, costLimitResetPeriod: 'monthly', askMaxTurns: 40, askMaxBudgetUsd: 2, chat: {},
};
const json = (b) => Promise.resolve({ ok: true, status: 200, json: async () => b });
/** GET /api/settings answers `settings`; the version is outdated; the rest is the helper's empty answer. */
const server = (settings) => (u) => (u.includes('/api/app/version') ? json(OUTDATED) : u.includes('/api/settings') ? json(settings) : null);
const app = useSharedApp({ before, beforeEach, after }, { fetchHandler: server(NO_APP) });
const $ = (sel) => app.document.querySelector(sel);

// Read here, before the first reset: the answer to the page's own request while it loaded.
let loadedMark = null;
before(async () => { await app.settle(3); loadedMark = { hidden: $('#side-update').hidden, label: $('#side-update').getAttribute('aria-label') }; });

test('the sidebar marker shows from the version answer the page loads with', () => {
  assert.deepEqual(loadedMark, { hidden: false, label: 'Update available: Worca 10.0.0' });
});

// In this order: the first payload paints nothing on the card, the second one only its version.
test('a payload with no app block or malformed repoUrl/releaseUrl never blanks the card nor aborts the rest of the settings paint', async () => {
  const openSettings = async (settings) => {
    await app.fresh({ fetchHandler: server(settings) });
    app.go('settings');
    await app.settle(1);
  };
  await checkRows([
    { name: 'a payload with no `app` block leaves the static fallback alone (never blanks the card)', run: async () => {
      await openSettings(NO_APP);
      assert.equal($('#aboutVersion').textContent.trim(), EM_DASH, 'placeholder kept, not emptied');
      assert.equal($('#aboutVersion').hasAttribute('href'), false, 'placeholder still unlinked');
      assert.equal($('#aboutRepoLink').getAttribute('href'), REPO_URL, 'static href kept');
      // Without paintAbout's `if (!info) return` the throw would abort every later paint.
      assert.equal($('#settingsLoadMsg').hidden, true, 'the rest of the settings paint still ran');
      assert.equal($('#settingsLoadMsg').textContent, '');
    } },
    { name: 'malformed `repoUrl`/`releaseUrl` cannot abort the rest of the settings paint', run: async () => {
      await openSettings({ ...NO_APP, app: { version: PAINTED_VERSION, repoUrl: 42, releaseUrl: null } });
      assert.equal($('#settingsLoadMsg').hidden, true, 'no throw reached the loadSettings catch');
      assert.equal($('#settingsLoadMsg').textContent, '');
      assert.equal($('#aboutRepoLink').getAttribute('href'), REPO_URL, 'static href kept');
      assert.equal($('#aboutVersion').textContent.trim(), PAINTED_VERSION, 'the usable part still painted');
      assert.equal($('#aboutVersion').hasAttribute('href'), false, 'no release link without a usable URL');
    } },
  ]);
});
