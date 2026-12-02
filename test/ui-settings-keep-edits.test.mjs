// test/ui-settings-keep-edits.test.mjs
// FEAT-1 (#1481): a settings-changed frame (another card saved, the theme or screen saver switched,
// another tab, the CLI) repaints every Settings card from the stored values, EXCEPT a card with
// unsaved edits: that card keeps all its fields and its Save stays active, with no message.
// Boots the REAL app.js against the REAL index.html under jsdom; every card is edited in one page,
// then the frame arrives, so one boot checks each card type (and several cards dirty at once).
// R-po-5's "Chat runs" has no card on this page: the global Settings page holds no Chat-runs card with a
// Save button (its source-branch card is per project; the chat links and role cards save on pick and have
// no unsaved state). The 15 cards with a Save button here, plus Away, are every card that can hold edits.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { edit } from './helpers/feedback.mjs';
import { checkRows } from './helpers/rows.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';
import { resolveNightConfig } from '../src/core/night/config.mjs';

const trackDom = useDomRelease(afterEach);
const appPath = fileURLToPath(new URL('../ui/public/app.js', import.meta.url));

const CATALOG = [
  { id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: ['medium', 'high', 'xhigh', 'max'] },
  { id: 'claude-sonnet-5', label: 'Sonnet 5', efforts: ['medium', 'high', 'xhigh', 'max'] },
];

const storedSettings = () => ({
  root: '', projectsRoot: '/p/stored', projectsRootDefault: '/home/me', default: '/home/me',
  pipelineCostLimitUsd: null, totalCostLimitUsd: 50, costLimitResetPeriod: 'weekly',
  askMaxTurns: 40, askMaxBudgetUsd: 2,
  schedule: { ifMissed: 'run', graceMin: 60, maxFailures: 3 },
  tagDimensions: [], enforceTags: true,
  sync: { beforeRun: true, onDiverged: 'ask', remote: 'origin', refreshMinutes: 30 },
  networkWait: { enabled: true, maxWaitMin: 240 },
  runLimits: { maxConcurrentRuns: 3, testWorkers: null, keepRunsDays: 7 },
  smartNaming: { suggestTitle: true, suggestBranch: true, addRunId: false, trigger: 'debounce', pattern: '{type}/{slug}', types: ['fix'] },
  autoGeneratePrDescription: false,
  actions: { keep: 'never' },
  debugSpawnEnabled: false,
  execEnv: 'local', e2bMaxSandboxes: 4, dockerSandbox: { memory: '4g' },
  workspaceScan: { scanModel: 'claude-sonnet-5', scanEffort: 'medium', agentModel: 'sonnet', agentEffort: 'medium' },
  workspaceScanDefault: { scanModel: 'claude-sonnet-5', scanEffort: 'medium', agentModel: 'sonnet', agentEffort: 'medium' },
  nightMode: {}, nightModeToggle: 'auto',
  chat: { notify: {}, channels: {} },
  app: {},
});

async function boot() {
  const dom = trackDom(new JSDOM(readIndexHtml(), { url: 'http://localhost:4317/' }));
  const { window } = dom;
  window.Element.prototype.scrollIntoView = function () {};
  let ws = null;
  window.WebSocket = class { constructor() { this.readyState = 1; this._l = {}; ws = this; } send() {} close() {} addEventListener(t, fn) { (this._l[t] ||= []).push(fn); } };
  // gates: a path -> promise the fetch waits for, so a test can type while a card's paint is in flight.
  const box = { settings: storedSettings(), awayTimeZone: 'UTC', awayToggle: 'auto', gates: {} };
  const posts = [];
  const awayCalls = [];
  const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });
  window.fetch = (url, opts = {}) => {
    const u = String(url);
    const path = u.split('?')[0];
    const method = (opts.method || 'GET').toUpperCase();
    if (path.endsWith('/api/settings')) {
      if (method === 'POST') {
        const body = JSON.parse(opts.body);
        posts.push(body);
        box.settings = { ...box.settings, ...body };
        return ok({ ...box.settings });
      }
      return ok({ ...box.settings });
    }
    if (path.endsWith('/api/away-mode')) {
      awayCalls.push(u);
      const user = { timeZone: box.awayTimeZone };
      const inherited = resolveNightConfig({});
      return ok({ config: resolveNightConfig({ user }).config, sources: {}, inherited, toggle: box.awayToggle, user, project: null });
    }
    const gate = Object.entries(box.gates).find(([p]) => path.endsWith(p))?.[1];
    if (gate && method === 'GET') {
      const body = path.endsWith('/api/chat/status') ? { channels: [] } : { config: { steps: {}, customModels: [] }, models: CATALOG };
      return gate.then(() => ({ ok: true, status: 200, json: async () => body }));
    }
    if (path.endsWith('/api/budget'))
      return ok({ pipelineLimitUsd: null, totalLimitUsd: 50, resetPeriod: 'weekly', windowStartMs: 0, windowEndMs: 0, msUntilReset: 0, windowSpendUsd: 0, allTimeSpendUsd: 0, remainingUsd: 50, blocked: false });
    if (path.includes('/api/projects')) return ok({ projects: [] });
    return ok({ config: { steps: {}, customModels: [] }, models: CATALOG, efforts: ['medium', 'high'], channels: [] });
  };
  for (const k of ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator', 'Event']) {
    try { Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true }); } catch { /* keep */ }
  }
  globalThis.window = window; globalThis.document = window.document;
  await import(pathToFileURL(appPath).href + `?b=${Date.now()}_${Math.random()}`);
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const settle = async (n = 6) => { for (let i = 0; i < n; i++) await tick(); };
  await tick();
  const doc = window.document;
  const $ = (sel) => doc.querySelector(sel);
  const send = (msg) => ws._l.message.forEach((fn) => fn({ data: JSON.stringify(msg) }));
  const frame = async () => { send({ type: 'settings-changed' }); await settle(); };
  window.location.hash = 'settings';
  window.dispatchEvent(new window.Event('hashchange'));
  await settle();
  return { window, doc, $, box, posts, awayCalls, frame, send, settle };
}

// What a person types into a control: a value that differs from the one it shows.
function typedValue(node) {
  if (node.type === 'checkbox') return !node.checked;
  if (node.tagName === 'SELECT') return [...node.options].map((o) => o.value).find((v) => v !== node.value);
  return node.type === 'number' ? '17' : 'typed-by-the-user';
}
const shown = (node) => (node.type === 'checkbox' ? node.checked : node.value);

// One row per Settings card type: the control the person edits, a control they leave alone, and the
// stored change that lands "elsewhere" (a repaint would write it over the card).
const chatEv = (doc, n) => doc.querySelectorAll('#chat-settings-host input.chat-ev')[n];
const CARDS = [
  { name: 'General', save: 'settingsSave', edit: ($) => $('#settingsRoot'), rest: ($) => $('#settingsProjectsRoot'), elsewhere: (s) => { s.projectsRoot = '/p/elsewhere'; } },
  { name: 'Budget', save: 'budgetSave', edit: ($) => $('#budgetPerPipeline'), rest: ($) => $('#budgetTotal'), elsewhere: (s) => { s.totalCostLimitUsd = 99; } },
  { name: 'Runs', save: 'runLimitsSave', edit: ($) => $('#runLimitsMaxRuns'), rest: ($) => $('#runLimitsKeepDays'), elsewhere: (s) => { s.runLimits = { ...s.runLimits, keepRunsDays: 30 }; } },
  { name: 'Network wait', save: 'networkWaitSave', edit: ($) => $('#networkWaitEnabled'), rest: ($) => $('#networkWaitMaxMin'), elsewhere: (s) => { s.networkWait = { enabled: true, maxWaitMin: 480 }; } },
  { name: 'Smart naming', save: 'smartNamingSave', edit: ($) => $('#smartNamingPattern'), rest: ($) => $('#smartNamingTrigger'), elsewhere: (s) => { s.smartNaming = { ...s.smartNaming, trigger: 'manual' }; } },
  { name: 'Ask limits', save: 'askLimitsSave', edit: ($) => $('#askMaxTurns'), rest: ($) => $('#askMaxBudgetUsd'), elsewhere: (s) => { s.askMaxBudgetUsd = 5; } },
  { name: 'Schedule defaults', save: 'schedDefaultsSave', edit: ($) => $('#schedMaxFailures'), rest: ($) => $('#schedGraceMin'), elsewhere: (s) => { s.schedule = { ...s.schedule, graceMin: 120 }; } },
  { name: 'Tag dimensions', save: 'tagDimsSave', edit: ($) => $('#tagsEnforce'), rest: null, elsewhere: (s) => { s.enforceTags = true; } },
  { name: 'Sync', save: 'syncDefaultsSave', edit: ($) => $('#syncDefRemote'), rest: ($) => $('#syncDefOnDiverged'), elsewhere: (s) => { s.sync = { ...s.sync, onDiverged: 'fail' }; } },
  { name: 'Chat', save: 'chatSettingsSave', edit: (_$, doc) => chatEv(doc, 0), rest: (_$, doc) => chatEv(doc, 1), elsewhere: (s) => { s.chat = { notify: {}, channels: {} }; } },
  { name: 'Pull requests', save: 'prSettingsSave', edit: ($) => $('#prAutoDescribe'), rest: null, elsewhere: (s) => { s.autoGeneratePrDescription = false; } },
  { name: 'Actions', save: 'act-save', edit: ($) => $('#act-max'), rest: ($) => $('#act-keep'), elsewhere: (s) => { s.actions = { keep: 'until-pr' }; } },
  { name: 'Execution environment', save: 'e2b-settings-save', edit: ($) => $('#e2b-max-sandboxes'), rest: ($) => $('#docker-memory'), elsewhere: (s) => { s.dockerSandbox = { memory: '8g' }; } },
  { name: 'Workspace scan models', save: 'wsScanModelsSave', edit: ($) => $('#wsScanModel'), rest: ($) => $('#wsAgentEffort'), elsewhere: (s) => { s.workspaceScan = { ...s.workspaceScan, agentEffort: 'high' }; } },
  { name: 'Debug spawn', save: 'debugSpawnSave', edit: ($) => $('#debugSpawnEnabled'), rest: null, elsewhere: (s) => { s.debugSpawnEnabled = false; } },
];

const toasts = (doc) => doc.querySelectorAll('#toasts > .toast').length;
const toastTitles = (doc) => [...doc.querySelectorAll('#toasts > .toast')].map((t) => t.textContent);
const cardOf = (doc, saveId) => doc.getElementById(saveId).closest('section.card');
const dirtyMarkShown = (card) => card.querySelector('.dirty-mark')?.hidden === false;

test('every Settings card with unsaved edits keeps them, untouched fields too, through settings-changed frames (R-po-1, 3, 5, 8, 9)', async () => {
  const { doc, $, box, frame, settle } = await boot();
  const before = [];
  for (const c of CARDS) {
    const target = c.edit($, doc);
    assert.ok(target, `${c.name}: the edited control exists`);
    const typed = typedValue(target);
    edit(doc.defaultView, target, typed);
    before.push({ typed, rest: c.rest?.($, doc), restShown: c.rest ? shown(c.rest($, doc)) : null });
  }
  // The Away card: edited like a person does, through its own form.
  const strategy = $('#night-mode-host .night-strategy');
  assert.ok(strategy, 'the Away form is painted');
  const awayTyped = typedValue(strategy);
  edit(doc.defaultView, strategy, awayTyped);
  const awayZone = $('#night-mode-host [data-field="timeZone"]');
  const awayZoneShown = awayZone.value;
  const toastsBefore = toasts(doc);
  for (const c of CARDS) assert.equal($(`#${c.save}`).disabled, false, `${c.name}: Save is active after typing`);

  // Several frames in a row, each with stored values that differ from every card's fields.
  for (const c of CARDS) c.elsewhere(box.settings);
  box.awayTimeZone = 'Asia/Tokyo';
  await frame();
  await frame();
  await settle();

  await checkRows([
    ...CARDS.map((c, i) => ({ name: c.name, run: () => {
      const target = c.edit($, doc);
      assert.equal(shown(target), before[i].typed, 'the typed value is still shown');
      if (c.rest) assert.equal(shown(c.rest($, doc)), before[i].restShown, 'a field the person did not touch keeps what it showed');
      assert.equal($(`#${c.save}`).disabled, false, 'Save stays active');
      assert.equal(dirtyMarkShown(cardOf(doc, c.save)), true, 'the card still reads as unsaved');
      assert.equal(cardOf(doc, c.save).querySelector('.card-alert'), null, 'no message in the card');
    } })),
    { name: 'Away', run: () => {
      assert.equal($('#night-mode-host .night-strategy').value, awayTyped);
      assert.equal($('#night-mode-host [data-field="timeZone"]').value, awayZoneShown);
      assert.equal($('#nightModeSave').disabled, false);
    } },
    { name: 'no message anywhere on the page', run: () => assert.equal(toasts(doc), toastsBefore) },
  ]);
});

test('a card without unsaved edits shows the newly stored values and stays clean (R-po-4)', async () => {
  const { $, box, frame } = await boot();
  assert.equal($('#budgetTotal').value, '50');
  box.settings.totalCostLimitUsd = 99;
  box.settings.networkWait = { enabled: true, maxWaitMin: 480 };
  await frame();
  assert.equal($('#budgetTotal').value, '99');
  assert.equal($('#networkWaitMaxMin').value, '480');
  assert.equal($('#budgetSave').disabled, true);
  assert.equal($('#networkWaitSave').disabled, true);
});

test('saving a card never cleans another card with unsaved edits; the saved card shows its values (R-po-2, 6, 11)', async () => {
  const { doc, $, box, posts, frame, settle } = await boot();
  const w = doc.defaultView;
  edit(w, $('#budgetPerPipeline'), '25');
  edit(w, $('#runLimitsMaxRuns'), '6');
  edit(w, $('#networkWaitMaxMin'), '480');
  posts.length = 0;
  $('#networkWaitSave').click();
  await settle();
  await frame();                                 // the broadcast the save caused
  assert.equal(posts.length, 1);
  assert.equal($('#networkWaitMaxMin').value, '480', 'the saved card shows what was saved');
  assert.equal(dirtyMarkShown(cardOf(doc, 'networkWaitSave')), false, 'and is clean');
  assert.equal($('#budgetPerPipeline').value, '25');
  assert.equal($('#budgetSave').disabled, false);
  assert.equal($('#runLimitsMaxRuns').value, '6');
  assert.equal($('#runLimitsSave').disabled, false);

  // A kept card still saves normally: its typed values are stored, shown, and Save goes grey.
  posts.length = 0;
  $('#budgetSave').click();
  await settle();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].pipelineCostLimitUsd, 25);
  assert.equal(box.settings.pipelineCostLimitUsd, 25);
  assert.equal($('#budgetPerPipeline').value, '25');
  assert.equal(dirtyMarkShown(cardOf(doc, 'budgetSave')), false, 'the saved card is clean');
});

test('a card saved in another tab keeps this tab\'s edits, and this tab\'s Save then wins without a warning (R-po-10)', async () => {
  const { doc, $, box, posts, frame, settle } = await boot();
  edit(doc.defaultView, $('#budgetPerPipeline'), '25');
  box.settings.pipelineCostLimitUsd = 10;        // the other tab's save of the same card
  await frame();
  assert.equal($('#budgetPerPipeline').value, '25');
  assert.equal($('#budgetSave').disabled, false);
  posts.length = 0;
  const toastsBefore = toastTitles(doc);
  $('#budgetSave').click();
  await settle();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].pipelineCostLimitUsd, 25, 'this tab\'s value is what is posted');
  assert.equal(box.settings.pipelineCostLimitUsd, 25);
  assert.equal($('#budgetPerPipeline').value, '25');
  assert.equal(cardOf(doc, 'budgetSave').querySelector('.card-alert'), null);
  const added = toastTitles(doc).slice(toastsBefore.length);
  assert.equal(added.length, 1, 'one new toast');
  assert.match(added[0], /saved/i, 'and it is the Saved one, not a warning');
});

test('the Away card keeps its form but its status summary still refreshes (R-po-7)', async () => {
  const { doc, $, awayCalls, box, frame } = await boot();
  const strategy = $('#night-mode-host .night-strategy');
  const typed = typedValue(strategy);
  edit(doc.defaultView, strategy, typed);
  const summaryBefore = $('#night-mode-host .away-summary').textContent;
  awayCalls.length = 0;
  box.awayTimeZone = 'Asia/Tokyo';
  box.awayToggle = 'on';                           // "I'm away now" was pressed elsewhere: the summary line says so
  await frame();
  assert.ok(awayCalls.length > 0, 'the Away body is read again');
  assert.notEqual($('#night-mode-host .away-summary').textContent, summaryBefore, 'the status summary is refreshed');
  assert.equal($('#night-mode-host .night-strategy').value, typed);
  assert.equal($('#nightModeSave').disabled, false);
});

test('editing a value back to the stored one makes the card clean again, so a frame refreshes it', async () => {
  const { doc, $, box, frame } = await boot();
  const w = doc.defaultView;
  edit(w, $('#budgetTotal'), '77');
  edit(w, $('#budgetTotal'), '50');
  assert.equal($('#budgetSave').disabled, true);
  box.settings.totalCostLimitUsd = 99;
  await frame();
  assert.equal($('#budgetTotal').value, '99');
});

test('a card edited while its own paint awaits a fetch keeps the edit (Chat, Workspace scan models)', async () => {
  const { doc, $, box, frame, settle } = await boot();
  const gateOn = (path) => {
    let release;
    box.gates[path] = new Promise((r) => { release = r; });
    return () => { delete box.gates[path]; release(); };
  };
  // loadSettings awaits the Workspace scan paint before it starts the Chat paint, so each card gets its own
  // frame: the gate parks that card's paint on its fetch while the card is still clean, then the person types.
  const releaseChat = gateOn('/api/chat/status');
  await frame();
  const ev = chatEv(doc, 0);
  const evTyped = !ev.checked;
  edit(doc.defaultView, ev, evTyped);
  releaseChat();
  await settle();
  assert.equal(chatEv(doc, 0).checked, evTyped, 'Chat keeps the typed switch');
  assert.equal($('#chatSettingsSave').disabled, false);

  const releaseScan = gateOn('/api/config');
  await frame();
  const effort = $('#wsAgentEffort');
  const effortTyped = [...effort.options].map((o) => o.value).find((v) => v !== effort.value);
  edit(doc.defaultView, effort, effortTyped);
  releaseScan();
  await settle();
  assert.equal($('#wsAgentEffort').value, effortTyped, 'Workspace scan models keeps the typed effort');
  assert.equal($('#wsScanModelsSave').disabled, false);
});

test('a smartRunNaming flag change (another tab) does not mark an edited Smart naming card clean', async () => {
  const { doc, $, send, settle } = await boot();
  edit(doc.defaultView, $('#smartNamingPattern'), 'typed-by-the-user');
  assert.equal($('#smartNamingSave').disabled, false);
  send({ type: 'flags', flags: { smartRunNaming: true } });
  await settle();
  assert.equal($('#smartNamingPattern').value, 'typed-by-the-user');
  assert.equal($('#smartNamingSave').disabled, false);
  assert.equal(dirtyMarkShown(cardOf(doc, 'smartNamingSave')), true);
});
