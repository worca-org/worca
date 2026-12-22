// test/ui-models-catalogue-app-deep-link.test.mjs — the case of test/ui-models-catalogue-app.test.mjs that needs the app
// LOADED on a model's own address, with nothing read yet: the app reads its address once, so it has a file and a boot of
// its own.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { data } from './helpers/models-catalogue-fixture.mjs';

const ENGINE_NAMES = ['claude', 'codex', 'copilot', 'cursor', 'gemini', 'goose', 'opencode', 'qwen'];

/** GET /api/models as the server sends it: the fixture's rows without the page's own facts. */
function modelsBody() {
  const { legacy, projectName, providers, engines, runEngine, engineLocks, justImported, ...rows } = data();
  return { ...rows, efforts: ['low', 'medium', 'high'], providers: ['copilot', 'openai', 'anthropic'], uses: {} };
}

const BODIES = {
  '/api/models': modelsBody(),
  '/api/providers': {},
  '/api/settings': {},
  '/api/engines': { engines: ENGINE_NAMES.map((name) => ({ name, label: name, ready: true })) },
  '/api/projects': { projects: [] },
};
const app = useSharedApp({ before, beforeEach, after }, {
  url: 'http://localhost:4317/#models/model/gpt-6.1-sol',
  fetchHandler: (url) => Promise.resolve({ ok: true, status: 200, json: async () => BODIES[url.split('?')[0]] || { config: { steps: {}, customModels: [] }, models: [], efforts: [] } }),
});

// Read here, before the first reset routes the app away from the address it loaded on.
let loaded = null;
before(async () => {
  await app.settle(8);
  const { document: doc } = app;
  const codex = doc.querySelector('#models-list .mdl-grp[data-engine="codex"]');
  loaded = {
    panel: doc.querySelector('#model-panel-host .mdl-side')?.getAttribute('aria-label'),
    codexOpen: codex?.querySelector('.mdl-grp-toggle').getAttribute('aria-expanded'),
    selected: [...(codex?.querySelectorAll('.mdl-row.mdl-sel') || [])].map((n) => n.dataset.id),
  };
});

test('a fresh load on #models/model/<id> opens the panel, unfolds its group and marks its row', () => {
  assert.deepEqual(loaded, { panel: 'GPT-6.1 Sol', codexOpen: 'true', selected: ['gpt-6.1-sol'] });
});
