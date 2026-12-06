// test/ui-chat-home-app.test.mjs — the Chat home inside the booted app: the feature block mounts in P1's [data-chat-home],
// its cards arm the composer's intent / design-format add-ons (each registered once, before the page is built), a
// design send starts a design through POST /api/design, and More actions reads the switches the app fetched.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runPageOn } from './helpers/run-page-boot.mjs';
import { composerAddons } from '../ui/public/chat/extensions.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { applyFlags } from '../ui/public/flags.mjs';
import { takeStart } from '../ui/public/design/library.mjs';
import { _resetDesignStartSettings } from '../ui/public/design/start-settings.mjs';

const app = useSharedApp({ before, beforeEach, after });
const openRunPage = runPageOn(app);
// The run-page ctx, off Chat: the test's own go('chat/new') is then a new visit of the home, which reads every loader.
const bootApp = async (opts) => {
  const ctx = await openRunPage(opts);
  ctx.go('runs');
  await ctx.settle(3);
  return ctx;
};

const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });
const HROW = (o) => ({ id: 'aaaa0001', title: 'T', status: 'done', startedAt: '2026-10-10T10:00:00.000Z', pauseReason: null, runEngine: 'claude',
  totalCostUsd: 0.5, totalActiveMs: 60000, mtime: Date.parse('2026-10-10T11:00:00.000Z'), projectKey: 'k1', projectName: 'Proj A', projectDir: '/tmp/p', ...o });

const SITE = { key: 'site-00000001', name: 'site', path: '/w/p/site', displayPath: '/w/p/site', exists: true, vcs: 'none' };
function arms({ history = [], threads = [], settings = { chat: { scriptTools: false } }, sources = [], workflows = [], create = false, design = null, gear = false } = {}) {
  return (url, opts = {}) => {
    if (create && url === '/api/projects/create') {
      const b = JSON.parse(opts.body || '{}');
      if (b.dryRun) return ok({ ok: true, root: '/w/p', rootDisplay: '/w/p' });
      const p = { ...SITE, key: `${b.name}-00000001`, name: b.name, path: `/w/p/${b.name}`, displayPath: `/w/p/${b.name}` };
      return Promise.resolve({ ok: true, status: 201, json: async () => ({ project: p, projects: [p], root: '/w/p', rootDisplay: '/w/p' }) });
    }
    if (design && url === '/api/design' && String(opts.method || 'GET').toUpperCase() === 'POST') return design(opts);
    if (gear && url.startsWith('/api/design/models')) return ok({ engine: 'claude', label: 'Claude Code', efforts: [], models: [{ id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: [] }, { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', efforts: [] }],
      picks: {}, defaults: { lead: { model: 'claude-opus-5-5', effort: '', source: 'default' }, builder: { model: 'claude-opus-5-5', effort: '', source: 'default' } } });
    if (gear && url === '/api/images') return ok({ configured: true, model: 'img-1' });
    if (url === '/api/history') return ok({ pipelines: history, ghAvailable: false, prHosts: {} });
    if (url.startsWith('/api/ask/threads?limit=')) return ok({ threads, total: threads.length });
    if (url === '/api/settings') return ok(settings);
    if (url === '/api/sources') return ok({ sources });
    if (url === '/api/workflows') return ok({ workflows });
    return null;
  };
}
const bootChat = async (o = {}, { designOn = null } = {}) => {
  const ctx = await bootApp({ fetchHandler: arms(o) });
  if (designOn != null) applyFlags({ design: designOn }, ctx.window.document);
  ctx.go('chat/new');                           // P1: #chat/new is always the home (a bare #chat from another page reopens the last chat)
  await ctx.settle(6);
  return ctx;
};
const card = (doc, id) => doc.querySelector(`[data-chat-home] [data-card="${id}"]`);
const pickTab = (doc, t) => doc.querySelector(`[data-chat-home] .chat-feat-tab[data-tab="${t}"]`).click();
const moreLabels = (doc) => {
  doc.querySelector('[data-chat-home] .chat-feat-more').click();
  return [...doc.querySelectorAll('.wfv-menu .wfv-menu-l')].map((n) => n.textContent);
};
const pressMore = (doc, label) => [...doc.querySelectorAll('.wfv-menu .wfv-menu-l')].find((n) => n.textContent === label).click();

test('the feature block mounts in [data-chat-home]: four tabs, five Build cards; the add-ons are registered once and a card arms the composer', async () => {
  const ctx = await bootChat({}, { designOn: true });
  const doc = ctx.window.document;
  const home = doc.querySelector('[data-chat-page] [data-chat-home]');
  assert.ok(home, 'P1 page');
  assert.equal(home.querySelector('.chat-home-title').getAttribute('aria-label'), 'What should worca do?');
  assert.deepEqual([...home.querySelectorAll('[role=tab]:not([hidden])')].map((t) => t.textContent), ['Build', 'Review', 'Design', 'Automate']);
  assert.equal(home.querySelectorAll('.chat-feat-card').length, 5, 'five Build cards');
  assert.equal(home.querySelector('.chat-home-promos, .chat-home-actions, .chat-home-tabs'), null);
  assert.equal(composerAddons().filter((a) => a.id === 'intent').length, 1);
  assert.equal(composerAddons().filter((a) => a.id === 'design-format').length, 1);
  const ids = composerAddons().map((a) => a.id);
  assert.ok(ids.indexOf('design-format') === ids.indexOf('intent') + 1, 'registered right after the intent chip');
  const lead = doc.querySelector('[data-chat-page] [data-chat-composer-lead]');
  assert.equal(lead.querySelector('.chat-intent'), null, 'no chip until a card arms one');
  card(doc, 'run').click();
  const chip = lead.querySelector('.chat-intent');
  assert.ok(chip, 'the chip lives in the composer lead row');
  assert.equal(chip.querySelector('.chat-intent-l').textContent, 'New run');
  assert.equal(doc.querySelector('[data-chat-page] .ask-input').placeholder, 'Describe the task…');
  card(doc, 'shape').click();
  assert.equal(lead.querySelector('.chat-intent-l').textContent, 'Shape a plan');
  assert.ok(!/Shaper/.test(home.textContent + lead.textContent), 'no "Shaper" on the home');
  assert.ok(!home.classList.contains('is-centred'));
});

test('a prefill card fills and focuses the real composer; a draft is kept', async () => {
  const ctx = await bootChat();
  const doc = ctx.window.document;
  const input = doc.querySelector('[data-chat-page] .ask-input');
  card(doc, 'fix').click();
  assert.equal(input.value, 'Fix this issue: ');
  assert.equal(doc.activeElement, input);
  input.value = 'my draft';
  input.blur();
  card(doc, 'research').click();
  assert.equal(input.value, 'my draft\nResearch this and write a report:', 'the prompt goes on a new line under the draft');
  assert.equal(doc.activeElement, input);
});

test('a Pitch deck card starts a design: chip, verb and placeholder, then POST /api/design and #design/<id>, no chat message', async () => {
  const bodies = [];
  const ctx = await bootChat({ design: (opts) => { bodies.push(JSON.parse(opts.body)); return Promise.resolve({ ok: true, status: 201, json: async () => ({ design: { id: 'd_x' }, threadId: null }) }); } }, { designOn: true });
  const doc = ctx.window.document;
  pickTab(doc, 'design');
  card(doc, 'pitch').click();
  const lead = doc.querySelector('[data-chat-page] [data-chat-composer-lead]');
  assert.equal(lead.querySelector('.chat-design-format').dataset.format, 'pitch');
  assert.equal(doc.querySelector('[data-chat-home] .chat-home-title').getAttribute('aria-label'), 'What should worca design?');
  const input = doc.querySelector('[data-chat-page] .ask-input');
  assert.equal(input.placeholder, 'Who is the deck for, and what should it ask for?');
  input.value = 'Seed round deck';
  const hashes = [];
  ctx.window.addEventListener('hashchange', (e) => hashes.push(String(e.newURL || '')));
  doc.querySelector('[data-chat-page] [data-ask-send]').click();
  await ctx.settle(10);
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].kind, 'pitch');
  assert.equal(bodies[0].title, 'Seed round deck');
  assert.ok(hashes.some((u) => u.endsWith('#design/d_x')), `the route moved to #design/d_x (saw ${hashes.join(', ')})`);
  assert.equal(ctx.calls.some((c) => /\/messages$/.test(c.url) && String(c.opts?.method || '').toUpperCase() === 'POST'), false, 'no chat message was posted');
  assert.equal(lead.querySelector('.chat-design-format'), null, 'the chip is spent');
});

const createdGated = (bodies) => (opts) => {
  bodies.push(JSON.parse(opts.body));
  if (bodies.length === 1) return Promise.resolve({ ok: false, status: 409, json: async () => ({ error: 'x', code: 'engine-gated', overridable: true, engine: 'codex', label: 'OpenAI Codex', reasons: ['x'], notes: [] }) });
  return Promise.resolve({ ok: true, status: 201, json: async () => ({ design: { id: 'd_x' }, threadId: null }) });
};
const created = (bodies) => (opts) => { bodies.push(JSON.parse(opts.body)); return Promise.resolve({ ok: true, status: 201, json: async () => ({ design: { id: 'd_x' }, threadId: null }) }); };

test('a gated Pitch deck card opens the allow dialog in place; Allow re-posts with allowUnguarded and the engine; Cancel keeps the chip and the text', async () => {
  const bodies = [];
  const gate = { error: 'Codex runs unguarded.', code: 'engine-gated', overridable: true, engine: 'codex', label: 'OpenAI Codex', reasons: ['Codex runs unguarded.'], notes: [] };
  const ctx = await bootChat({ design: (opts) => {
    bodies.push(JSON.parse(opts.body));
    if (bodies.length < 3) return Promise.resolve({ ok: false, status: 409, json: async () => gate });
    return Promise.resolve({ ok: true, status: 201, json: async () => ({ design: { id: 'd_x' }, threadId: null }) });
  } }, { designOn: true });
  const doc = ctx.window.document;
  pickTab(doc, 'design');
  card(doc, 'pitch').click();
  const input = doc.querySelector('[data-chat-page] .ask-input');
  input.value = 'Seed round deck';
  doc.querySelector('[data-chat-page] [data-ask-send]').click();
  await ctx.settle(10);
  const dialog = () => doc.querySelector('.dz-gate-modal');
  assert.ok(dialog(), 'the allow dialog opens in place');
  assert.equal(bodies.length, 1);
  [...dialog().querySelectorAll('button')].find((b) => b.textContent === 'Cancel').click();
  await ctx.settle(6);
  assert.equal(dialog(), null);
  assert.ok(doc.querySelector('[data-chat-page] [data-chat-composer-lead] .chat-design-format'), 'the chip stays');
  assert.equal(input.value, 'Seed round deck', 'and the text');
  doc.querySelector('[data-chat-page] [data-ask-send]').click();
  await ctx.settle(10);
  [...dialog().querySelectorAll('button')].find((b) => b.textContent === 'Allow unguarded').click();
  await ctx.settle(10);
  assert.equal(bodies.length, 3);
  assert.deepEqual([bodies[2].allowUnguarded, bodies[2].engine], [true, 'codex']);
});

test('an armed card shows the gear; Build fast off reaches POST /api/design as fast:false', async () => {
  _resetDesignStartSettings();
  const bodies = [];
  const ctx = await bootChat({ design: created(bodies) }, { designOn: true });
  const doc = ctx.window.document;
  const lead = () => doc.querySelector('[data-chat-page] [data-chat-composer-lead]');
  assert.equal(lead().querySelector('.dz-set'), null, 'no gear before a format is armed');
  pickTab(doc, 'design');
  card(doc, 'pitch').click();
  assert.ok(lead().querySelector('.chat-design-format .dz-set'), 'the gear beside the chip');
  const fast = lead().querySelector('.dz-fast-input');
  assert.equal(fast.checked, true);
  fast.click();
  doc.querySelector('[data-chat-page] .ask-input').value = 'Seed round deck';
  doc.querySelector('[data-chat-page] [data-ask-send]').click();
  await ctx.settle(10);
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].fast, false);
  assert.equal(lead().querySelector('.dz-set'), null, 'the gear goes with the chip');
  _resetDesignStartSettings();
});

test('the gear\'s Lead model and Pictures reach POST /api/design through app.js\'s startDesign forward', async () => {
  _resetDesignStartSettings();
  const bodies = [];
  const ctx = await bootChat({ design: created(bodies), gear: true }, { designOn: true });
  const doc = ctx.window.document;
  const lead = () => doc.querySelector('[data-chat-page] [data-chat-composer-lead]');
  pickTab(doc, 'design');
  card(doc, 'pitch').click();
  await ctx.settle(8);
  lead().querySelector('.dz-set-btn').click();
  lead().querySelector('.dz-model-btn[data-role="lead"]').click();
  const menu = doc.querySelector('.ask-pop-model:not([hidden])');
  assert.ok(menu, 'the model menu opens');
  [...menu.querySelectorAll('.ask-model-item')].find((b) => b.textContent.trim() === 'Sonnet 5.5').click();
  await ctx.settle(6);
  const pics = lead().querySelector('.dz-pics-input');
  assert.ok(pics, 'the Pictures switch is shown');
  pics.click();
  doc.querySelector('[data-chat-page] .ask-input').value = 'Seed round deck';
  doc.querySelector('[data-chat-page] [data-ask-send]').click();
  await ctx.settle(10);
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].pictures, false, 'Pictures off');
  assert.equal(bodies[0].models.lead.model, 'claude-sonnet-5-5', 'the Lead pick');
  _resetDesignStartSettings();
});

test('the gear\'s engine reaches the gate: Use Claude keeps the Lead pick when the picks were made on Claude', async () => {
  _resetDesignStartSettings();
  const bodies = [];
  const ctx = await bootChat({ design: createdGated(bodies), gear: true }, { designOn: true });
  const doc = ctx.window.document;
  const lead = () => doc.querySelector('[data-chat-page] [data-chat-composer-lead]');
  pickTab(doc, 'design');
  card(doc, 'pitch').click();
  await ctx.settle(8);
  lead().querySelector('.dz-set-btn').click();
  lead().querySelector('.dz-model-btn[data-role="lead"]').click();
  [...doc.querySelector('.ask-pop-model:not([hidden])').querySelectorAll('.ask-model-item')].find((b) => b.textContent.trim() === 'Sonnet 5.5').click();
  await ctx.settle(6);
  doc.querySelector('[data-chat-page] .ask-input').value = 'Seed round deck';
  doc.querySelector('[data-chat-page] [data-ask-send]').click();
  await ctx.settle(10);
  [...doc.querySelectorAll('.dz-gate-modal button')].find((b) => b.textContent === 'Use Claude').click();
  await ctx.settle(10);
  assert.equal(bodies.length, 2);
  assert.equal(bodies[1].engine, 'claude');
  assert.equal(bodies[1].models?.lead?.model, 'claude-sonnet-5-5', 'the picks were made on claude: they stay');
  _resetDesignStartSettings();
});

test('a Pitch deck send with a file: POST /api/design, the file is kept for the design\'s first message, the composer\'s chips go, no message in the home chat', async () => {
  const bodies = [];
  const ctx = await bootChat({ design: created(bodies) }, { designOn: true });
  const win = ctx.window;
  const doc = win.document;
  pickTab(doc, 'design');
  card(doc, 'pitch').click();
  const fileInput = doc.querySelector('[data-chat-page] input[type="file"]');
  Object.defineProperty(fileInput, 'files', { value: [new win.File(['brand notes'], 'brand.md', { type: 'text/markdown' })], configurable: true });
  fileInput.dispatchEvent(new win.Event('change'));
  await ctx.settle(8);
  assert.deepEqual([...doc.querySelectorAll('[data-chat-page] .ask-chip-name')].map((n) => n.textContent), ['brand.md']);
  doc.querySelector('[data-chat-page] .ask-input').value = 'Seed round deck';
  doc.querySelector('[data-chat-page] [data-ask-send]').click();
  await ctx.settle(10);
  assert.equal(bodies.length, 1);
  const kept = takeStart('d_x');
  assert.equal(kept.text, 'Seed round deck');
  assert.deepEqual(kept.files.map((f) => f.name), ['brand.md']);
  assert.equal(Buffer.from(kept.files[0].dataBase64, 'base64').toString(), 'brand notes');
  assert.deepEqual([...doc.querySelectorAll('[data-chat-page] .ask-chip-name')], [], 'the chips went with the send');
  assert.equal(ctx.calls.some((c) => /\/messages$/.test(c.url) && String(c.opts?.method || '').toUpperCase() === 'POST'), false, 'no message in the home chat');
});

test('setting a format clears the intent and the reverse', async () => {
  const ctx = await bootChat({}, { designOn: true });
  const doc = ctx.window.document;
  const lead = doc.querySelector('[data-chat-page] [data-chat-composer-lead]');
  card(doc, 'run').click();
  assert.ok(lead.querySelector('.chat-intent[data-intent]'));
  pickTab(doc, 'design');
  card(doc, 'web').click();
  assert.equal(lead.querySelector('.chat-intent[data-intent]'), null, 'the intent chip is gone');
  assert.ok(lead.querySelector('.chat-design-format'));
  pickTab(doc, 'build');
  card(doc, 'workflow').click();
  assert.equal(lead.querySelector('.chat-design-format'), null, 'the format chip is gone');
  assert.equal(lead.querySelector('.chat-intent[data-intent]').dataset.intent, 'workflow');
  assert.equal(doc.querySelector('[data-chat-home] .chat-home-title').getAttribute('aria-label'), 'What should worca do?', 'the verb is back');
});

test('leaving Chat drops an armed design format: Runs and back shows no chip, and New chat drops it too', async () => {
  const ctx = await bootChat({}, { designOn: true });
  const doc = ctx.window.document;
  const lead = doc.querySelector('[data-chat-page] [data-chat-composer-lead]');
  pickTab(doc, 'design');
  card(doc, 'web').click();
  assert.ok(lead.querySelector('.chat-design-format'), 'precondition: the format is armed');
  ctx.window.location.hash = '#runs';
  await ctx.settle(6);
  ctx.window.location.hash = '#chat';
  await ctx.settle(6);
  assert.equal(lead.querySelector('.chat-design-format'), null, 'the chip did not survive the trip');
  assert.equal(doc.querySelector('[data-chat-home] .chat-home-title').getAttribute('aria-label'), 'What should worca do?', 'the verb is back');
  pickTab(doc, 'design');
  card(doc, 'web').click();
  assert.ok(lead.querySelector('.chat-design-format'), 'precondition: armed again');
  const newBtn = doc.querySelector('[data-chat-page] [data-ask-new-btn]');
  assert.ok(newBtn, 'precondition: the New chat button exists');
  newBtn.dispatchEvent(new ctx.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.equal(lead.querySelector('.chat-design-format'), null, 'New chat drops the format');
});

test('Your designs opens the designs list: the hash is #chat/new/design/all and the start page shows its full grid', async () => {
  const TEN = Array.from({ length: 10 }, (_, i) => ({ id: `d_${String(i + 1).padStart(12, '0')}`, title: `Design ${i + 1}`, kind: 'web', status: 'done', updatedAt: '2026-11-05T10:00:00Z', costUsd: 0, thumb: null }));
  const ctx = await bootApp({ fetchHandler: (url, opts = {}) => (String(opts.method || 'GET').toUpperCase() === 'GET' && url === '/api/design'
    ? Promise.resolve({ ok: true, status: 200, json: async () => TEN, text: async () => JSON.stringify(TEN) }) : arms({})(url, opts)) });
  applyFlags({ design: true }, ctx.window.document);
  ctx.go('chat/new');
  await ctx.settle(6);
  const doc = ctx.window.document;
  pickTab(doc, 'design');
  const link = doc.querySelector('[data-chat-home] a.chat-feat-designs');
  assert.equal(link.textContent, 'Your designs');
  link.dispatchEvent(new ctx.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  if (ctx.window.location.hash !== '#chat/new/design/all') ctx.window.location.hash = link.getAttribute('href');   // jsdom does not follow an anchor's default action
  await ctx.settle(10);
  assert.equal(ctx.window.location.hash, '#chat/new/design/all');
  const slot = doc.querySelector('.chat-page[data-view="design"] [data-chat-design]');
  assert.deepEqual([slot.querySelectorAll('.dz-designs a.dz-tile').length, slot.querySelector('[data-dz-show-all]').textContent], [10, 'Show fewer']);
});

test('design flag off: no Design tab', async () => {
  const ctx = await bootChat({}, { designOn: false });
  const doc = ctx.window.document;
  assert.deepEqual([...doc.querySelectorAll('[data-chat-home] [role=tab]:not([hidden])')].map((t) => t.textContent), ['Build', 'Review', 'Automate']);
});

test('Readiness check opens the most recent project\'s readiness card', async () => {
  const ctx = await bootChat({ history: [HROW({ projectKey: 'k1' })] });
  const doc = ctx.window.document;
  await ctx.settle(4);
  assert.ok(moreLabels(doc).includes('Readiness check'));
  pressMore(doc, 'Readiness check');
  await ctx.settle(4);
  assert.equal(ctx.window.location.hash, '#projects/k1/settings');
});

test('More actions: a plugin task source brings Find tasks; a prompt source does not; script tools off; Simple lists the Simple items', async () => {
  const ctx = await bootChat({ sources: [{ type: 'plugin', plugin: 'jira', sourceId: 'issues' }] });
  assert.ok(moreLabels(ctx.window.document).includes('Find tasks'));
  const none = await bootChat({ sources: [{ type: 'prompt' }] });
  const items = moreLabels(none.window.document);
  assert.ok(items.includes('Add project'), 'the menu is open');
  assert.equal(items.includes('Find tasks'), false);
  assert.equal(items.includes('Write a script'), false, 'GET /api/settings chat.scriptTools:false');
  assert.equal(items.includes('Step away'), false, 'Away mode is a card');
  const simple = await bootChat({ sources: [{ type: 'plugin', plugin: 'jira', sourceId: 'issues' }] });
  simple.window.document.documentElement.dataset.level = 'simple';
  assert.deepEqual(moreLabels(simple.window.document), ['Add project', 'Readiness check', 'Tidy memory']);
});

test('Add project: the More item and the scope menu\'s entry open the dialog on New; the created project becomes the chat\'s scope', async () => {
  const ctx = await bootChat({ create: true });
  const doc = ctx.window.document;
  const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)); };
  moreLabels(doc);
  pressMore(doc, 'Add project'); await flush();
  assert.equal(doc.getElementById('project-add-modal').classList.contains('hidden'), false);
  assert.equal(doc.getElementById('proj-add-tab-new').getAttribute('aria-selected'), 'true');
  const name = doc.getElementById('proj-add-name');
  name.value = 'site'; name.dispatchEvent(new ctx.window.Event('input', { bubbles: true }));
  doc.getElementById('proj-add-save').click(); await flush();
  assert.equal(doc.getElementById('project-add-modal').classList.contains('hidden'), true);
  assert.equal(doc.querySelector('[data-chat-page] [data-ask-scope-btn] .ask-scope-label').textContent, 'site', 'askPanel.setScope (P4b)');
  ctx.window.__projects.openAddProject(); await flush();        // what the scope menu's Add project… calls
  assert.equal(doc.getElementById('project-add-modal').classList.contains('hidden'), false);
  assert.equal(doc.getElementById('proj-add-tab-new').getAttribute('aria-selected'), 'true');
  name.value = 'docs'; name.dispatchEvent(new ctx.window.Event('input', { bubbles: true }));
  doc.getElementById('proj-add-save').click(); await flush();
  assert.equal(doc.querySelector('[data-chat-page] [data-ask-scope-btn] .ask-scope-label').textContent, 'docs', 'the scope menu path scopes the chat too (S-P2-5)');
});

// A child that boots app.js onto the Chat home under jsdom and never closes its window — as several app-booting suites
// do (test/ui-history-workspace-pr.test.mjs). An interval created through the jsdom window is never unref'd, so the child
// (and `npm test`, which waits for every test file to exit) would hang for ever.
const CHILD = `
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
const root = process.cwd();
const { readIndexHtml } = await import(pathToFileURL(root + '/src/core/read-index-html.mjs').href);
const dom = new JSDOM(readIndexHtml(), { url: 'http://localhost:4317/' });
const { window } = dom;
window.Element.prototype.scrollIntoView = function () {};
window.WebSocket = class { constructor() { this.readyState = 1; } send() {} close() {} addEventListener() {} };
window.fetch = async () => ({ ok: true, status: 200, json: async () => ({ projects: [], config: { steps: {}, customModels: [] }, models: [], efforts: [] }) });
for (const k of ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator']) {
  try { Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true }); } catch {}
}
await import(pathToFileURL(root + '/ui/public/app.js').href);
await new Promise((r) => setTimeout(r, 1500));
console.log(window.document.querySelector('[data-chat-home] .chat-home-title') ? 'HOME' : 'NOHOME');
`;

test('a booted app keeps nothing alive: a child that boots onto the Chat home and never closes its window exits by itself', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', CHILD], { cwd: root, encoding: 'utf8', timeout: 30000 });
  assert.equal(r.error && r.error.code, undefined, 'the child hung: a timer keeps its event loop alive (unref it, like app.js _timerTick)');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^HOME$/m, 'the home was mounted and visited (its tick and the intent rotation were running)');
});

test('an intent riding a send in flight never follows the logo to a new chat: the next message goes out as typed', async () => {
  let release;
  const held = new Promise((r) => { release = r; });
  const base = arms();
  const ids = ['ask_0000000a', 'ask_0000000b'];
  const THREAD = (id) => ({ id, title: null, createdAt: 't', updatedAt: 't', model: null, effort: null, sessionId: null, context: null, totals: {} });
  const res = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
  const ctx = await bootApp({ fetchHandler: (url, opts) => {
    const method = String(opts.method || 'GET').toUpperCase();
    if (url === '/api/ask/threads' && method === 'POST') return res({ thread: THREAD(ids.shift()) }, 201);
    if (/^\/api\/ask\/threads\/ask_[0-9a-f]{8}\/messages$/.test(url) && method === 'POST') {
      return held.then(() => ({ ok: true, status: 202, json: async () => ({ userMessageId: 'askm_00000001', attachments: [], contexts: [] }) }));
    }
    const one = /^\/api\/ask\/threads\/(ask_[0-9a-f]{8})$/.exec(url);
    if (one) return res({ thread: THREAD(one[1]), messages: [], attachments: [], runLinks: [], inFlight: null });
    return base(url, opts);
  } });
  ctx.go('chat/new');
  await ctx.settle(6);
  const doc = ctx.window.document;
  doc.querySelector('[data-chat-home] [data-card="run"]').click();
  const input = doc.querySelector('[data-chat-page] .ask-input');
  input.value = 'fix the upload test';
  doc.querySelector('[data-chat-page] [data-ask-send]').click();
  await ctx.settle(8);
  assert.equal(ctx.window.location.hash, '#chat/ask_0000000a', 'the send made its chat; its message POST is still out');
  ctx.go('chat/new');                                               // the worca logo
  await ctx.settle(8);
  assert.equal(doc.querySelector('[data-chat-page] .chat-intent'), null, 'the intent stayed with the chat its send created');
  release();
  await ctx.settle(10);
  input.value = 'what time is it';
  doc.querySelector('[data-chat-page] [data-ask-send]').click();
  await ctx.settle(10);
  const sent = ctx.calls.filter((c) => /\/messages$/.test(c.url) && String(c.opts.method || '').toUpperCase() === 'POST')
    .map((c) => JSON.parse(c.opts.body).text);
  assert.deepEqual(sent, ['Propose a pipeline run for this task.\n\nfix the upload test', 'what time is it']);
});

test('the head\'s New chat + is a trip to a new chat: an intent set on the home is dropped', async () => {
  const ctx = await bootChat();
  const doc = ctx.window.document;
  doc.querySelector('[data-chat-home] [data-card="run"]').click();
  assert.ok(doc.querySelector('[data-chat-page] .chat-intent'), 'armed');
  doc.querySelector('[data-chat-page] .chat-head [data-ask-new-btn]').click();
  await ctx.settle(4);
  assert.equal(doc.querySelector('[data-chat-page] .chat-intent'), null, 'the intent add-on\'s capture listener saw [data-ask-new-btn]');
  assert.equal(ctx.window.location.hash, '#chat');
});

