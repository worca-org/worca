// test/ui-settings-ask-engine.test.mjs — the Ask card's engine choice and one model picker per engine (D17).
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { renderAskEngineSection, readAskEngineSection, askPatchToSettingsBody } from '../ui/public/engine-settings-view.mjs';
import { setEngineLocks } from '../ui/public/engine-locks.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

// Why: `after`, never afterEach: a release after each test also stops the shared app's timers.
const trackDom = useDomRelease(after);   // this file's own windows, released at its end: never the shared app's per test
const CATALOG = [
  { id: 'claude-opus-5-5', label: 'Opus 5.5', engine: 'claude', efforts: ['medium', 'high', 'xhigh', 'max'] },
  { id: 'gpt-5.5', label: 'GPT-5.5', engine: 'codex', efforts: ['minimal', 'low', 'medium', 'high'] },
];

test('renderAskEngineSection: the engine row and one model row per engine, each listing its engine only', () => {
  const dom = trackDom(new JSDOM('<div id="h"></div>'));
  const host = dom.window.document.getElementById('h');
  renderAskEngineSection(host, { catalog: CATALOG, askEngine: 'codex', askModels: { codex: { model: 'gpt-5.5', effort: 'low' } },
    defaults: { claude: { model: 'claude-opus-5-5', effort: 'high' }, codex: { model: 'gpt-5.5', effort: 'medium' } } });
  assert.deepEqual([...host.querySelectorAll('.inherit-field')].map((f) => f.dataset.setting), ['askEngine', 'models.claude.ask', 'models.codex.ask']);
  assert.equal(host.querySelector('[data-setting="askEngine"] select').value, 'codex');
  const opts = (id) => [...host.querySelectorAll(`[data-setting="${id}"] .inherit-model option`)].map((o) => o.value).filter(Boolean);
  assert.deepEqual(opts('models.claude.ask'), ['claude-opus-5-5']);
  assert.deepEqual(opts('models.codex.ask'), ['gpt-5.5']);
  // Value first, and the Model names the model only: the Effort beside it says its own inherited value.
  assert.equal(host.querySelector('[data-setting="models.claude.ask"] .inherit-model option').textContent, 'Opus 5.5 (default)');
  assert.equal(host.querySelector('[data-setting="models.claude.ask"] .inherit-effort option').textContent, 'high (default)');
});

test('renderAskEngineSection: with no Codex model offered, Codex is marked unavailable and gets no empty model row', () => {
  const dom = trackDom(new JSDOM('<div id="h"></div>'));
  const host = dom.window.document.getElementById('h');
  renderAskEngineSection(host, { catalog: CATALOG.filter((m) => m.engine === 'claude'), askEngine: 'codex', defaults: { claude: { model: 'claude-opus-5-5', effort: 'high' } } });
  assert.deepEqual([...host.querySelectorAll('.inherit-field')].map((f) => f.dataset.setting), ['askEngine', 'models.claude.ask']);
  assert.equal(host.querySelector('[data-setting="askEngine"] select option[value="codex"]').textContent, 'OpenAI Codex (unavailable)');
  assert.match(host.querySelector('[data-setting="askEngine"]').textContent, /New chats start on Claude Code\./);
  const own = trackDom(new JSDOM('<div id="h"></div>')).window.document.getElementById('h');
  renderAskEngineSection(own, { catalog: CATALOG.filter((m) => m.engine === 'claude'), askEngine: 'claude', defaults: { claude: { model: 'claude-opus-5-5', effort: 'high' } } });
  assert.equal(own.querySelector('[data-setting="askEngine"] select option[value="claude"]').textContent, 'Claude Code', 'the picker names Claude Code like its other options');
});

function askHint(locked, catalog = CATALOG.filter((m) => m.engine === 'claude')) {
  setEngineLocks(locked.map((name) => ({ name, broker: true, reason: 'broker' })));
  const dom = trackDom(new JSDOM('<div id="h"></div>'));
  const host = dom.window.document.getElementById('h');
  try { renderAskEngineSection(host, { catalog, defaults: {} }); } finally { setEngineLocks([]); }
  return host.querySelector('[data-setting="askEngine"] .hint').textContent;
}

test('renderAskEngineSection: broker-locked engines share one sentence; "start on Claude" is said once', () => {
  const text = askHint(['codex', 'copilot', 'goose', 'opencode', 'qwen']);
  assert.match(text, /Chat on OpenAI Codex, GitHub Copilot, Goose, OpenCode and Qwen Code is off while the credential broker is on\./);
  assert.equal((text.match(/Chat on /g) || []).length, 1);
  assert.equal((text.match(/start on Claude/g) || []).length, 1);
  assert.ok(text.endsWith('New chats start on Claude Code.'));
});

test('renderAskEngineSection: a mix of reasons gives one sentence per reason; one engine reads naturally', () => {
  const mixed = askHint(['codex', 'copilot']);
  assert.match(mixed, /Chat on OpenAI Codex and GitHub Copilot is off while the credential broker is on\./);
  assert.match(mixed, /Chat on Goose, OpenCode and Qwen Code needs a model of their own/);
  assert.equal((mixed.match(/start on Claude/g) || []).length, 1);
  const all = CATALOG.filter((m) => m.engine === 'claude').concat(['copilot', 'gemini', 'goose', 'opencode', 'qwen'].map((engine) => ({ id: `${engine}-m`, label: engine, engine })));
  const one = askHint(['codex'], all);
  assert.match(one, /Chat on OpenAI Codex is off while the credential broker is on\. New chats start on Claude Code\.$/);
});

test('renderAskEngineSection: engines unavailable on this version share one sentence', () => {
  const rest = ['gemini', 'goose', 'opencode', 'qwen'].map((engine) => ({ id: `${engine}-m`, label: engine, engine }));
  const catalog = CATALOG.filter((m) => m.engine === 'claude').concat(rest);
  const two = askHint([], catalog);
  assert.match(two, /Chat on OpenAI Codex and GitHub Copilot is unavailable on these engine versions\. New chats start on Claude Code\.$/);
  const one = askHint([], catalog.concat([{ id: 'copilot-m', label: 'copilot', engine: 'copilot' }]));
  assert.match(one, /Chat on OpenAI Codex is unavailable on this codex version\. New chats start on Claude Code\.$/);
});

test('askPatchToSettingsBody maps the field ids onto the settings keys', () => {
  assert.deepEqual(askPatchToSettingsBody({ askEngine: 'codex', 'models.codex.ask': { model: 'gpt-5.5' }, 'models.claude.ask': null }),
    { askEngine: 'codex', askModels: { codex: { model: 'gpt-5.5' }, claude: null } });
  assert.deepEqual(readAskEngineSection(trackDom(new JSDOM('<div></div>')).window.document.body), {});
});

test('renderAskEngineSection: a saved unavailable Chat engine (e.g. gemini) is shown as unavailable without switching by itself', () => {
  const dom = trackDom(new JSDOM('<div id="h"></div>'));
  const host = dom.window.document.getElementById('h');
  renderAskEngineSection(host, { catalog: CATALOG, askEngine: undefined, askEngineUnavailable: 'gemini', defaults: {} });
  const sel = host.querySelector('[data-setting="askEngine"] select');
  assert.equal(sel.value, 'gemini');
  const opt = sel.querySelector('option[value="gemini"]');
  assert.equal(opt.disabled, true);
  assert.equal(opt.textContent, 'Antigravity (AGY) (unavailable)');
  assert.match(host.querySelector('.ask-engine-unavailable').textContent, /Antigravity \(AGY\).*no longer available for Chat/);
  // Picking another engine (or clicking Use default) marks askEngine dirty for Save.
  sel.value = 'codex';
  sel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  assert.deepEqual(askPatchToSettingsBody(readAskEngineSection(host)), { askEngine: 'codex' });
  host.querySelector('[data-setting="askEngine"] .inherit-clear').click();
  assert.deepEqual(askPatchToSettingsBody(readAskEngineSection(host)), { askEngine: null });
});

// ---- The card in the app ----
const json = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });
let saved;   // what the server holds
const app = useSharedApp({ before, beforeEach, after }, { fetchHandler: (url, opts) => {
  if (url === '/api/ask/models') return json({ models: CATALOG, defaults: {} });
  if (url !== '/api/settings') return null;
  if (opts.method === 'POST') Object.assign(saved, JSON.parse(opts.body));
  return json(saved);
} });

test('in the app: the card is painted from the saved settings; Save sends what was changed, and nothing when nothing was', async () => {
  saved = { chat: {}, askEngine: 'claude' };
  app.go('settings/ask');
  await app.settle(8);
  const select = (setting, cls = '') => app.document.querySelector(`#ask-engine-root [data-setting="${setting}"] select${cls}`);
  const save = async () => { app.document.getElementById('askEngineSave').click(); await app.settle(6); };
  const posts = () => app.calls.filter((c) => c.url === '/api/settings' && c.opts.method === 'POST').map((c) => JSON.parse(c.opts.body));
  const choose = (node, value) => { node.value = value; node.dispatchEvent(new app.window.Event('change', { bubbles: true })); };
  assert.equal(select('askEngine').value, 'claude');
  await save();
  assert.deepEqual([posts(), app.document.getElementById('askEngineMsg').textContent], [[], 'Nothing changed.']);
  choose(select('askEngine'), 'codex');
  choose(select('models.codex.ask', '.inherit-model'), 'gpt-5.5');
  await save();
  assert.deepEqual(posts(), [{ askEngine: 'codex', askModels: { codex: { model: 'gpt-5.5' } } }]);
  await save();
  assert.deepEqual([posts().length, app.document.getElementById('askEngineMsg').textContent], [1, 'Nothing changed.'], 'painted again from the answer: nothing is left to save');
});
