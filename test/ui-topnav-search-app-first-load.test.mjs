// test/ui-topnav-search-app-first-load.test.mjs — the case of test/ui-topnav-search-app.test.mjs that needs a Marketplace
// page nobody has opened yet: once the page has read its lists it opens a picked plugin's sheet at once, and there is no
// slow load left for the user to move away from.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const JIRA = { name: 'jira', version: '1.0.0', pinnedSha: 'a'.repeat(40), repo: 'https://github.com/acme/plugins', subdir: 'plugins/jira',
  marketplace: null, marketplaceName: null, enabled: true, linked: false, broken: false, apiMismatch: null, pythonMissing: false,
  ignored: [], mcpSets: [], skillSets: [], contributions: { taskSources: 1, chatChannels: 0, mcpServers: 0, models: 0, agents: 0, scripts: 0, skills: 0, workflows: 0 },
  description: 'Jira task source', ref: null, latest: null, setup: { ok: true, missing: [], noProfiles: [] }, notes: [], hasSettings: false };
const json = (body) => ({ ok: true, status: 200, json: async () => body });

let held = null;   // a promise the plugin list waits for
const app = useSharedApp({ before, beforeEach, after }, { fetchHandler: async (url) => {
  const path = url.split('?')[0];
  if (path === '/api/plugins') { await held; return json({ plugins: [JIRA], orphans: [] }); }
  if (path === '/api/marketplaces') return json({ marketplaces: [] });
  return json({ config: { steps: {}, customModels: [] }, models: [], efforts: [], channels: [] });
} });

test('a plugin pick, then another Marketplace tab before the page has loaded: no manage sheet opens', async () => {
  const { window, document: doc } = app;
  doc.body.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true }));
  await app.settle(8);
  const input = doc.getElementById('tsearch-input');
  input.value = 'jira';
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  const row = [...doc.querySelectorAll('#tsearch-pop [role="option"]')].find((o) => o.querySelector('.tsearch-title').textContent === 'jira');
  assert.ok(row, '"jira" is listed');
  let release;
  held = new Promise((resolve) => { release = resolve; });
  row.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await app.settle(8);
  assert.equal(window.location.hash, '#marketplace/installed/jira');
  window.location.hash = '#marketplace/installed';
  await app.settle(8);
  release();
  await app.settle(16);
  assert.equal(doc.querySelector('.mk-tab[aria-current="page"]').dataset.tab, 'installed', 'the page loaded, on the tab the user moved to');
  assert.match(doc.querySelector('.mk-panel[data-tab="installed"]').textContent, /jira/, 'with the plugin the held read brought');
  const host = doc.getElementById('mk-sheet-host');
  assert.ok(!host || host.classList.contains('hidden'), 'no sheet over the tab the user moved to');
});
