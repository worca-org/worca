import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage, held, CUT_OFF, LOST } from './helpers/fake-host.mjs';
import { UNREACHABLE_DETAIL } from '../ui/public/action-errors.mjs';
import { applyFlags } from '../ui/public/flags.mjs';
import { createSettingsCards, ensureOption, postSettingsCard } from '../ui/public/settings/cards.mjs';
import { createLookSettings } from '../ui/public/settings/look.mjs';
import { createInfoTips } from '../ui/public/settings/info-tips.mjs';
import { createAwayCard } from '../ui/public/settings/away-card.mjs';
import { createTagsCard } from '../ui/public/settings/tags-card.mjs';
import { createSmartNamingCard } from '../ui/public/settings/smart-naming-card.mjs';
import { createRunCards } from '../ui/public/settings/run-cards.mjs';
import { createAskCards } from '../ui/public/settings/ask-cards.mjs';
import { createToolCards } from '../ui/public/settings/tool-cards.mjs';
import { setExecEnvListForTests } from '../ui/public/exec-envs.mjs';
import { createSettingsView, paintMemoryModelLink } from '../ui/public/settings/settings-page.mjs';
import { createMemoryControllers } from '../ui/public/settings/memory-controllers.mjs';

const page = usePage({ beforeEach, afterEach });
const byId = (id) => page.document.getElementById(id);
const toasts = () => [...page.document.querySelectorAll('.toast')].map((t) => t.textContent);
const say = (node, type) => node.dispatchEvent(new page.window.Event(type, { bubbles: true }));
const type = (id, value) => { byId(id).value = value; say(byId(id), 'input'); };
const card = (id, save, inner, extra = '') => `<section class="card" id="${id}">${inner}<div class="card-actions">${extra}<button type="button" id="${save}">Save</button></div></section>`;
const hostOf = (...ids) => Object.fromEntries(ids.map((id) => [id.replace(/-(\w)/g, (_, c) => c.toUpperCase()), byId(id)]));

test('one card: Save waits for an edit, a refused field is marked, a lost answer never says "Not saved", one that cannot be read blanks nothing', async () => {
  page.body(card('c1', 's1', '<input id="f1" data-setting="alpha">', '<button type="button" id="r1">Reset</button>'));
  const painted = [];
  const a = createSettingsCards(); const b = createSettingsCards();
  a.mountSettingsCard({ card: 'c1', save: 's1', reset: 'r1', read: () => ({ alpha: byId('f1').value }), clear: () => ({ alpha: null }), paint: (d) => painted.push(d) });
  assert.equal(byId('s1').disabled, true);
  type('f1', 'two');
  assert.equal(byId('s1').disabled, false);
  assert.equal(b.settingsCardDirty('s1').isDirty(), false, 'another set of cards has a tracker of its own');

  page.answers['POST /api/settings'] = { status: 400, body: { error: 'Alpha is one word.', field: 'alpha' } };
  page.click(byId('s1')); await page.settle();
  assert.equal(byId('f1').getAttribute('aria-invalid'), 'true');
  assert.match(byId('c1').textContent, /Alpha is one word\./);

  page.answers['POST /api/settings'] = LOST;
  page.click(byId('s1')); await page.settle();
  assert.match(byId('c1').textContent, /It may not have been saved/);
  assert.doesNotMatch(byId('c1').textContent, /Not saved/);
  assert.equal(a.settingsCardDirty('s1').isDirty(), true, 'the edit is still there to send again');

  page.answers['POST /api/settings'] = CUT_OFF;
  page.click(byId('s1')); await page.settle();
  assert.deepEqual([painted, byId('f1').value], [[], 'two']);

  page.answers['POST /api/settings'] = { alpha: null };
  page.click(byId('r1')); await page.settle();
  assert.deepEqual([page.sent('POST').at(-1), painted, a.settingsCardDirty('s1').isDirty()], [['/api/settings', { alpha: null }], [{ alpha: null }], false]);
});

test('a value the page does not offer is added to its list; an error with no card goes back to the caller', async () => {
  page.body('<select id="n"><option value="5">5</option></select>');
  ensureOption(byId('n'), 7, '7 minutes');
  ensureOption(byId('n'), 7, '7 minutes');
  assert.deepEqual([byId('n').value, byId('n').options.length], ['7', 2]);
  page.answers['POST /api/settings'] = { status: 409, body: { error: 'Locked by your team.' } };
  assert.deepEqual(await postSettingsCard({ x: 1 }), { ok: false, status: 409, error: 'Locked by your team.', field: null });
});

test('the theme: a refused pick goes back to what the server holds, a lost one to the last confirmed; the newer pick wins', async () => {
  const html = '<div id="theme-seg"><button data-theme-mode="light"></button><button data-theme-mode="dark"></button></div><input type="checkbox" id="screensaver-on">';
  page.body(html);
  const theme = () => page.document.documentElement.dataset.theme;
  const pick = (mode) => page.click(page.$(`[data-theme-mode="${mode}"]`));
  const a = createLookSettings({ host: hostOf('screensaver-on') }); const b = createLookSettings({ host: {} });
  page.document.documentElement.dataset.theme = 'light';
  a.wire();
  page.answers['POST /api/settings'] = { status: 500, body: { error: 'disk full' } };
  page.answers['GET /api/settings'] = { theme: 'system' };
  pick('dark');
  assert.equal(theme(), 'dark', 'at once');
  await page.settle();
  assert.deepEqual([theme(), toasts().some((t) => /Theme not saved/.test(t))], ['system', true]);

  a.paintTheme('light');
  page.answers['POST /api/settings'] = LOST;
  const reads = page.sent('GET').length;
  pick('dark'); await page.settle();
  assert.deepEqual([theme(), page.sent('GET').length], ['light', reads], 'nobody answered: nobody is asked what it holds');
  assert.ok(toasts().some((t) => /The theme may not have been saved/.test(t)), toasts().join('\n'));

  let release; const held = new Promise((r) => { release = r; });
  page.answers['POST /api/settings'] = async (c) => { if (c.body.theme === 'dark') await held; return { theme: c.body.theme }; };
  pick('dark'); pick('light'); await page.settle();
  release(); await page.settle();
  assert.equal(theme(), 'light', 'the answer to the older pick paints nothing');

  a.paintScreensaver({ enabled: true, idleMinutes: 20 });
  assert.deepEqual([a.screensaverPref, b.screensaverPref], [{ enabled: true, idleMinutes: 20 }, { enabled: false, idleMinutes: 5 }]);
});

test('the (i) bubble: shown with the icon\'s text, tied to it, gone when the pointer leaves', () => {
  page.body('<button class="info-tip" id="i1"><span class="tip-content">First</span></button><button class="info-tip" id="i2"><span class="tip-content">Second</span></button>');
  const tips = createInfoTips(); createInfoTips();
  tips.wire();
  const over = (id, t) => byId(id).dispatchEvent(new page.window.MouseEvent(t, { bubbles: true }));
  over('i1', 'mouseover');
  assert.deepEqual([byId('info-bubble').textContent, byId('i1').getAttribute('aria-describedby')], ['First', 'info-bubble']);
  over('i2', 'mouseover');
  assert.deepEqual([byId('info-bubble').textContent, byId('i1').hasAttribute('aria-describedby')], ['Second', false]);
  over('i2', 'mouseout');
  assert.deepEqual([byId('info-bubble').classList.contains('hidden'), byId('i2').hasAttribute('aria-describedby')], [true, false]);
  over('i1', 'mouseover');
  tips.hideInfoTip();
  assert.equal(byId('info-bubble').classList.contains('hidden'), true, 'a page change hides it too');
  assert.equal(page.document.querySelectorAll('.info-bubble').length, 1);
});

test('Away mode: the fields show before the server answers; a refused switch is a message and the strip is read again', async () => {
  page.body(card('night-settings-card', 'nightModeSave', '<div id="awayStatus"></div><div id="night-mode-host"></div>'));
  const { deps, names } = page.deps({ state: {} });
  const a = createAwayCard({ deps }); const b = createAwayCard({ deps: page.deps({ state: {} }).deps });
  a.wire();
  let release; const held = new Promise((r) => { release = r; });
  page.answers['GET /api/away-mode'] = async () => { await held; return { status: 500, body: {} }; };
  page.answers['GET /api/settings/models'] = { models: [] };
  const painted = a.paintNightSettings({ nightMode: {}, nightModeToggle: 'auto' });
  assert.ok(byId('night-mode-host').firstChild, 'never a blank card while the answer is on its way');
  release(); await painted;
  assert.ok(byId('night-mode-host').firstChild && names().includes('settingsCardPainted'));
  assert.ok(byId('awayStatus').querySelector('button[data-mode]'));

  page.answers['POST /api/settings'] = { status: 403, body: { error: 'Your team sets this.' } };
  const reads = page.calls.length;
  page.click(byId('awayStatus').querySelector('button[data-mode]')); await page.settle();
  assert.ok(toasts().some((t) => /Away mode not changed/.test(t) && /Your team sets this\./.test(t)), toasts().join('\n'));
  assert.ok(page.calls.length > reads + 1, 'the card reads what holds now');
  page.answers['POST /api/settings'] = LOST;
  page.click(byId('awayStatus').querySelector('button[data-mode]')); await page.settle();
  assert.ok(toasts().at(-1).startsWith('Away mode may not have changed') && toasts().at(-1).includes(UNREACHABLE_DETAIL), toasts().join('\n'));
  a.awayModelCatalog = [{ id: 'm' }];
  assert.deepEqual(b.awayModelCatalog, []);
});

const awayWith = (graceMinutes) => ({ toggle: 'auto', config: { graceMinutes }, user: { graceMinutes }, sources: {}, inherited: { config: {}, sources: {} } });
const awayMinutes = () => page.$('#night-mode-host [data-field="graceMinutes"]');
function awayPage() {
  page.body(card('night-settings-card', 'nightModeSave', '<div id="awayStatus"></div><div id="night-mode-host"></div>'));
  page.answers['GET /api/settings/models'] = { models: [] };
  page.answers['GET /api/away-mode'] = awayWith(5);
  const cards = createSettingsCards();
  const away = createAwayCard({ deps: page.deps({ state: {}, ...cards }).deps });
  away.wire();
  return { away, tracker: cards.settingsCardDirty('nightModeSave') };
}

test('Away mode: of two reads the later one shows, also when the answer to the first comes last', async () => {
  const { away } = awayPage();
  const [late, release] = held(awayWith(5));
  page.answers['GET /api/away-mode'] = late;
  const first = away.paintNightSettings(null);
  page.answers['GET /api/away-mode'] = awayWith(30);
  await away.paintNightSettings(null);
  release(); await first;
  assert.equal(awayMinutes().value, '30');
});

test('Away mode: once the form is saved, a change made elsewhere shows in it', async () => {
  const { away } = awayPage();
  await away.paintNightSettings(null);
  awayMinutes().value = '45'; say(awayMinutes(), 'input');
  page.answers['POST /api/settings'] = { nightMode: { graceMinutes: 45 } };
  page.answers['GET /api/away-mode'] = awayWith(45);
  page.click(byId('nightModeSave')); await page.settle();
  page.answers['GET /api/away-mode'] = awayWith(60);
  await away.paintNightSettings({});
  assert.equal(awayMinutes().value, '60');
});

test('Away mode: a press on "I am away" or "I am here" does not count what is typed in the form as saved', async () => {
  const { away, tracker } = awayPage();
  await away.paintNightSettings(null);
  awayMinutes().value = '45'; say(awayMinutes(), 'input');
  page.answers['POST /api/settings'] = { nightModeToggle: 'on' };
  page.click(byId('awayStatus').querySelector('button[data-mode]')); await page.settle();
  assert.deepEqual([page.sent('POST').length, awayMinutes().value, tracker.isDirty(), byId('nightModeSave').disabled], [1, '45', true, false]);
});

test('Tags: what the team sets is shown locked and not sent; a rename whose answer was lost is said', async () => {
  applyFlags({ runLabels: true });
  page.body(card('tag-dims-settings-card', 'tagDimsSave', '<p id="tagsTeamNote"></p><input type="checkbox" id="tagsEnforce"><p id="tagsEnforceNone"></p><div id="tagDimsEditor"></div>')
    + '<p id="labelsSettingsError" hidden></p><div id="labelsSettingsList"></div>');
  const reads = [];
  const known = (extra) => ({ settingsCardPainted() {}, mountSettingsCard: ({ read }) => reads.push(read), ...extra });
  const a = createTagsCard({ deps: page.deps(known({ promptModal: async () => ({ label: 'web' }) })).deps });
  a.wire();
  a.paintTagDimsSettings({ tagDimensions: [{ key: 'kind', label: 'Kind', values: ['fix'], required: false }], enforceTags: true });
  assert.equal(byId('tagsEnforceNone').hidden, false, 'the switch on with nothing mandatory says that it does nothing');
  assert.deepEqual(reads[0]().tagDimensions.map((d) => d.key), ['kind']);
  page.answers['GET /api/tag-dimensions'] = { team: { home: 'acme/policy', dims: [{ key: 'team', label: 'Team', values: ['web'], required: true }], enforce: true } };
  await a.loadTagsTeam();
  assert.deepEqual([byId('tagsTeamNote').textContent, byId('tagsEnforce').disabled, byId('tagDimsSave').hidden], ['Set by your team (acme/policy).', true, true]);
  assert.deepEqual(reads[0](), {}, 'nothing the team set is sent');

  page.answers['GET /api/labels'] = { labels: [{ label: 'site', count: 2 }] };
  await a.loadLabelsSection();
  page.answers['POST /api/labels/rename'] = LOST;
  byId('labelsSettingsList').querySelector('.lbl-set-more').click();
  [...page.document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent === 'Rename').click();
  await page.settle(12);
  assert.deepEqual(page.sent('POST'), [['/api/labels/rename', { from: 'site', to: 'web' }]]);
  assert.deepEqual([byId('labelsSettingsError').textContent, byId('labelsSettingsError').hidden], [UNREACHABLE_DETAIL, false]);

  const b = createTagsCard({ deps: page.deps(known()).deps });
  b.paintTagDimsSettings({ enforceTags: false });
  assert.deepEqual([byId('tagsEnforce').disabled, byId('tagsTeamNote').hidden], [false, true]);
  applyFlags({ runLabels: false });
});

test('Smart naming: the last type stays on; after destroy() the flag no longer reaches the card', async () => {
  page.body(card('smart-naming-settings-card', 'smartNamingSave', `<input type="checkbox" id="smartNamingTitle"><input type="checkbox" id="smartNamingBranch"><input type="checkbox" id="smartNamingRunId">
    <select id="smartNamingTrigger"><option value="blur"></option></select><input id="smartNamingPattern"><p id="smartNamingPreview"></p><p id="smartNamingCost"></p><p id="smartNamingMsg"></p>
    <div id="smartNamingTypes"></div><input type="hidden" id="smartNamingTypesValue">`));
  const reads = [];
  const make = () => { const d = page.deps({ settingsCardPainted() {}, mountSettingsCard: ({ read }) => reads.push(read) }); return { ...d, c: createSmartNamingCard(d) }; };
  const a = make(); const b = make();
  a.c.wire(); b.c.wire();
  a.c.paintSmartNamingSettings({ smartNaming: { suggestTitle: true, trigger: 'blur', pattern: '{type}/{slug}', types: ['fix'] } });
  const chip = (t) => [...byId('smartNamingTypes').querySelectorAll('button')].find((n) => n.textContent === t);
  page.click(chip('fix'));
  assert.deepEqual([byId('smartNamingMsg').textContent, reads[0]().smartNaming.types], ['At least one type stays on.', ['fix']]);
  page.click(chip('feat'));
  assert.deepEqual([byId('smartNamingMsg').textContent, [...reads[0]().smartNaming.types].sort(), reads[1]().smartNaming.types], ['', ['feat', 'fix'], []]);

  a.c.destroy();
  applyFlags({ smartRunNaming: true });
  assert.deepEqual([a.names(), b.names()], [[], ['repaintJobs']]);
  b.c.destroy();
  applyFlags({ smartRunNaming: false });
  assert.deepEqual(b.names(), ['repaintJobs']);
});

test('the run cards: a limit under a cent is refused beside its field, a blank one is no limit', () => {
  const ids = ['budgetPerPipeline', 'budgetTotal', 'budgetHumanRate', 'budgetResetPeriod', 'budgetReadout'];
  page.body(card('budget-settings-card', 'budgetSave', `<input id="${ids[0]}"><input id="${ids[1]}"><input id="${ids[2]}"><select id="${ids[3]}"><option value="monthly"></option><option value="weekly"></option></select><div id="${ids[4]}"></div>`)
    + card('schedule-settings-card', 'schedDefaultsSave', '<select id="schedIfMissed"><option value="run"></option><option value="skip"></option></select><select id="schedGraceMin"><option value="60"></option></select><input id="schedMaxFailures">'));
  const cards = {};
  const { deps, asked } = page.deps({ budgetState: { budget: null }, mountSettingsCard: (o) => { cards[o.card] = o; } });
  const a = createRunCards({ host: hostOf(...ids), deps });
  a.wire();
  a.paintBudgetSettings({ pipelineCostLimitUsd: 5, costLimitResetPeriod: 'weekly' });
  assert.deepEqual(cards['budget-settings-card'].read(), { pipelineCostLimitUsd: 5, totalCostLimitUsd: null, costLimitResetPeriod: 'weekly', humanRateUsdPerHour: null, resumeAfterUsageLimit: false });
  type('budgetTotal', '0.001');
  assert.equal(cards['budget-settings-card'].read(), null);
  assert.match(byId('budget-settings-card').textContent, /at least \$0\.01/);
  assert.deepEqual([cards['budget-settings-card'].clear(), byId('budgetTotal').value], [{ pipelineCostLimitUsd: null, totalCostLimitUsd: null }, '']);

  a.paintScheduleSettings({ schedule: { ifMissed: 'skip', graceMin: 45, maxFailures: 3 } });
  assert.deepEqual([byId('schedGraceMin').value, byId('schedGraceMin').disabled], ['45', true], 'a saved wait the list does not offer is kept');
  type('schedMaxFailures', '101');
  assert.equal(cards['schedule-settings-card'].read(), null);
  type('schedMaxFailures', '');
  assert.equal(cards['schedule-settings-card'].read().schedule.maxFailures, '');
  assert.deepEqual(asked, [['settingsCardPainted', 'budgetSave'], ['settingsCardPainted', 'schedDefaultsSave']]);
  a.paintBudgetReadout();
  assert.equal(byId('budgetReadout').childNodes.length, 0, 'no spend read yet: nothing is drawn');
});

test('the chat cards: limits are checked before they are sent; deleting the chats says what the server did', async () => {
  page.body(card('ask-settings-card', 'askLimitsSave', '<input id="askMaxTurns"><input id="askMaxBudgetUsd"><input type="checkbox" id="askNoCap">')
    + '<p id="askHistoryMsg"></p><p id="askHistoryCounts"></p><button id="askHistoryDelete"></button><b class="chat-state" data-channel-key="slack/C1"></b>');
  const cards = {};
  const known = { mountSettingsCard: (o) => { cards[o.save] = o; }, confirmModal: async () => true, marketplacePage: null };
  const a = createAskCards({ host: {}, deps: page.deps(known).deps });
  a.wire();
  const read = cards.askLimitsSave.read;
  type('askMaxTurns', '501');
  assert.equal(read(), null);
  type('askMaxTurns', '40'); byId('askNoCap').checked = true;
  assert.deepEqual(read(), { askMaxTurns: 40, askMaxBudgetUsd: null });

  page.answers['GET /api/ask/history'] = { threads: 2, worktrees: 1 };
  page.answers['DELETE /api/ask/threads'] = LOST;
  page.click(byId('askHistoryDelete')); await page.settle();
  assert.equal(byId('askHistoryCounts').textContent, '2 chats · 1 worktree');
  assert.match(page.document.body.textContent, /could not be reached/);
  page.answers['DELETE /api/ask/threads'] = { removed: { threads: 1, worktrees: 1 }, failed: ['x'] };
  page.click(byId('askHistoryDelete')); await page.settle();
  assert.match(page.document.body.textContent, /Deleted 1 chat and 1 worktree\. 1 chat could not be removed\./);
  a.onChannelStatus({ plugin: 'slack', channelId: 'C1', state: 'degraded', detail: 'slow' });
  assert.deepEqual([page.$('.chat-state').textContent, page.$('.chat-state').className], ['degraded', 'badge waiting chat-state']);
});

test('the chat engine card: an older list that comes late paints nothing', async () => {
  page.body('<div id="ask-engine-root"></div>');
  let release; const held = new Promise((r) => { release = r; });
  page.answers['GET /api/ask/models'] = async () => { await held; return { models: [] }; };
  const a = createAskCards({ host: {}, deps: page.deps().deps }); const b = createAskCards({ host: {}, deps: page.deps().deps });
  const older = a.paintAskEngine({ askEngine: { engine: 'codex' } });
  page.answers['GET /api/ask/models'] = { models: [{ id: 'claude-x', displayName: 'X' }] };
  await a.paintAskEngine({ askEngine: { engine: 'claude' } });
  const now = byId('ask-engine-root').firstChild;
  assert.ok(now);
  release(); await older;
  assert.equal(byId('ask-engine-root').firstChild, now);
  await b.paintAskEngine({ askEngine: { engine: 'claude' } });
  assert.notEqual(byId('ask-engine-root').firstChild, now, 'another set of cards counts its own paints');
});

const engineChoice = () => page.$('#ask-engine-root [data-setting="askEngine"] select');
const pickEngine = (name) => { engineChoice().value = name; say(engineChoice(), 'change'); };

test('the chat engine card: a choice made while the model list loads stays', async () => {
  page.body('<div id="ask-engine-root"></div>');
  page.answers['GET /api/ask/models'] = { models: [] };
  const a = createAskCards({ host: {}, deps: page.deps().deps });
  await a.paintAskEngine({});
  const [late, release] = held({ models: [] });
  page.answers['GET /api/ask/models'] = late;
  const painted = a.paintAskEngine({});
  pickEngine('codex');
  release(); await painted;
  assert.equal(engineChoice().value, 'codex');
});

test('the chat engine card: its Save keeps what is typed in the card with the chat limits', async () => {
  page.body(card('ask-settings-card', 'askLimitsSave', '<input id="askMaxTurns"><input id="askMaxBudgetUsd"><input type="checkbox" id="askNoCap">')
    + card('ask-engine-card', 'askEngineSave', '<div id="ask-engine-root"></div>'));
  page.answers['GET /api/ask/models'] = { models: [] };
  const a = createAskCards({ host: {}, deps: page.deps(createSettingsCards()).deps });
  a.wire();
  await a.paintAskEngine({});
  type('askMaxTurns', '77');
  pickEngine('codex');
  page.answers['POST /api/settings'] = { askMaxTurns: 20, askEngine: 'codex' };
  page.click(byId('askEngineSave')); await page.settle();
  assert.deepEqual([page.sent('POST'), byId('askMaxTurns').value], [[['/api/settings', { askEngine: 'codex' }]], '77']);
});

test('the tool cards: ports in the wrong order are refused; Try says what happened until the field changes', async () => {
  const tool = (k) => `<input id="act-${k}"><p id="act-${k}-note"></p><select id="act-${k}-choose"></select><button id="act-${k}-try">Try</button>`;
  page.body(card('actions-settings-card', 'act-save', `<select id="act-keep"><option value="never"></option></select><input id="act-port-low"><input id="act-port-high"><input id="act-max">${tool('editor')}${tool('terminal')}`));
  const cards = {};
  const make = () => createToolCards({ deps: page.deps({ mountSettingsCard: (o) => { cards[o.save] = o; }, settingsCardDirty: () => null }).deps });
  const a = make();
  a.wire();
  page.answers['GET /api/actions/launchers'] = { platform: 'darwin', browse: true, editor: [{ label: 'Ed', line: 'ed .' }], terminal: [] };
  a.paintActionsSettings({ actions: { portLow: 9, portHigh: 5 }, actionsDetected: { editor: 'Ed' } });
  await page.settle();
  assert.equal(byId('act-editor-note').textContent, 'Left blank, Worca uses Ed.');
  assert.equal(cards['act-save'].read(), null);
  assert.match(byId('actions-settings-card').textContent, /The low port can’t be higher than the high port\./);

  page.answers['POST /api/actions/launchers/try'] = LOST;
  page.click(byId('act-editor-try')); await page.settle();
  assert.match(byId('act-editor-note').textContent, /could not be reached.*[Tt]ry again/, 'a test stores nothing: it can be run again');
  assert.deepEqual([byId('act-editor-try').disabled, byId('act-editor-try').textContent], [false, 'Try']);
  type('act-editor', 'ed .');
  assert.equal(byId('act-editor-note').hidden, true);

  byId('act-editor-choose').value = '__browse__'; say(byId('act-editor-choose'), 'change');
  assert.equal(byId('act-editor-choose').disabled, true, 'one picker at a time');
  page.answers['POST /api/actions/launchers/browse'] = { status: 'busy' };
  await page.settle();
  assert.equal(byId('act-editor-choose').disabled, false);

  const lists = () => page.calls.filter((c) => c.url === '/api/actions/launchers').length;
  assert.equal(lists(), 1);
  const other = make();
  page.answers['GET /api/actions/launchers'] = CUT_OFF;
  other.paintActionsSettings({}); await page.settle();
  assert.equal(lists(), 2, 'another set of cards asks for its own list');
  page.answers['GET /api/actions/launchers'] = { platform: 'darwin', browse: false, editor: [{ label: 'Late', line: 'late .' }], terminal: [] };
  other.paintActionsSettings({}); await page.settle();
  assert.equal(lists(), 3, 'a list that could not be read is asked for again');
  assert.ok([...byId('act-editor-choose').options].some((o) => o.textContent === 'Late'));
});

test('the tool cards: a saved sandbox that is not among the options of the page yet is sent back unchanged', () => {
  page.body(card('e2b-settings-card', 'e2b-settings-save', '<select id="e2b-exec-env"><option value="local">Local</option><option value="e2b">E2B sandbox</option></select>'));
  const cards = {};
  const a = createToolCards({ deps: page.deps({ mountSettingsCard: (o) => { cards[o.save] = o; } }).deps });
  a.wire();
  setExecEnvListForTests([{ name: 'local', label: 'Local' }, { name: 'docker', label: 'Local sandbox (Docker)' }]);
  try { a.paintE2bSettings({ execEnv: 'docker' }); } finally { setExecEnvListForTests(null); }
  assert.equal(cards['e2b-settings-save'].read().execEnv, 'docker');
});

const BUDGET = ['budget-per-pipeline', 'budget-total', 'budget-reset-period', 'budget-human-rate'];
const SETTINGS = `<main class="main"><div data-view="settings"><div id="settings-tabs"><button data-tab="general"><svg></svg>General</button><button data-tab="tags">Tags</button><button data-tab="memory">Memory</button></div>
  <p id="settingsLoadMsg" hidden></p>
  <div class="settings-pane" data-tab="general">${card('root-settings-card', 'settingsSave', '<input id="settings-root"><input id="settings-projects-root">')}${BUDGET.map((id) => `<input id="${id}">`).join('')}</div>
  <div class="settings-pane hidden" data-tab="tags"></div>
  <div class="settings-pane hidden" data-tab="memory"><p class="mem-model-link"><a></a></p></div></div></main>`;
function settingsView(extra = {}) {
  const router = { currentShownView: 'settings' };
  const d = page.deps({ state: {}, router, currentView: () => 'settings', WS_SCAN_SETTINGS_IDS: {}, budgetState: {}, levelCtl: { confirm() {} }, alerts: null, ...extra });
  const host = hostOf('settings-tabs', 'settings-root', 'settings-projects-root', ...BUDGET);
  return { ...d, router, view: createSettingsView({ host, deps: d.deps }) };
}

test('the Settings page: one tab shows and only its own loader runs', async () => {
  page.body(SETTINGS);
  const a = settingsView(); const b = settingsView();
  a.view.show('memory/notes');
  const shown = () => [...page.document.querySelectorAll('.settings-pane:not(.hidden)')].map((p) => p.dataset.tab);
  assert.deepEqual([shown(), a.router.currentSettingsTab, b.router.currentSettingsTab], [['memory'], 'memory', undefined]);
  assert.deepEqual(a.asked.filter(([n]) => n.startsWith('load')), [['loadMemoryTab', 'notes']]);
  assert.deepEqual(page.calls, [], 'a tab with no form asks for no settings');
  assert.equal(page.$('[data-tab="memory"] .settings-pane-title').textContent, 'Memory');
  assert.equal(page.$('#settings-tabs button.on').getAttribute('aria-pressed'), 'true');
  a.view.show('memory');
  assert.equal(page.document.querySelectorAll('[data-tab="memory"] .settings-pane-head').length, 1);
});

test('the Settings page: a failed read is said above the tabs; an edited card is not drawn over', async () => {
  page.body(SETTINGS);
  const a = settingsView();
  page.answers['GET /api/settings'] = { status: 500, body: { error: 'settings.json is damaged' } };
  await a.view.load();
  assert.deepEqual([byId('settingsLoadMsg').hidden, byId('settingsLoadMsg').textContent], [false, 'Could not load settings: settings.json is damaged']);
  page.answers['GET /api/settings'] = LOST;
  await a.view.load();
  assert.match(byId('settingsLoadMsg').textContent, /^Could not load settings: Worca's server could not be reached\./);

  page.answers['GET /api/settings'] = { root: '', default: '/home/w', theme: 'dark', settingsProblem: 'settings.json is not valid JSON (line 3, column 1)' };
  await a.view.load();
  assert.deepEqual([byId('settings-root').placeholder, byId('settingsLoadMsg').hidden, byId('settingsLoadMsg').textContent],
    ['/home/w', false, 'Could not load settings: settings.json is not valid JSON (line 3, column 1)'], 'the page paints the defaults and says why');

  page.answers['GET /api/settings'] = { root: '/one', default: '/home/w', theme: 'dark' };
  await a.view.load();
  assert.deepEqual([byId('settings-root').value, byId('settings-root').placeholder, byId('settingsLoadMsg').hidden], ['/one', '/home/w', true]);
  type('settings-root', '/typed');
  page.answers['GET /api/settings'] = { root: '/two', theme: 'light' };
  await a.view.load();
  assert.equal(byId('settings-root').value, '/typed');
  assert.deepEqual(a.asked.filter(([n]) => n === 'paintTheme').map((x) => x[1]), ['dark', 'dark', 'light'], 'what shows outside the card follows');
  await page.settle();
});

test('the Settings page: after destroy() the window and the document no longer reach it', () => {
  page.body(SETTINGS);
  const a = settingsView();
  a.view.wire();
  const more = byId('settings-tabs').dataset;
  const hear = (target, name) => { more.more = 'stale'; target.dispatchEvent(new page.window.Event(name)); return more.more; };
  assert.deepEqual([hear(page.window, 'resize'), hear(page.document, 'worca:level')], ['', '']);
  a.view.destroy();
  assert.deepEqual([hear(page.window, 'resize'), hear(page.document, 'worca:level')], ['stale', 'stale']);
});

test('Settings › Memory names the harness whose job a defragment run uses', () => {
  page.body('<p class="mem-model-link"><a></a></p>');
  const link = () => { const a = page.$('.mem-model-link a'); return a.getAttribute('href'); };
  paintMemoryModelLink({ runEngine: 'codex' });
  assert.equal(link(), '#models/jobs/helpers/codex');
  paintMemoryModelLink({ runEngine: 'cursor' });
  assert.equal(link(), '#models/jobs/roles/cursor');
  paintMemoryModelLink({ runEngine: 'constructor' });
  assert.equal(link(), '#models/jobs/helpers/claude', 'a name that is no harness reads as the default');
});

test('a Memory list: a change from outside keeps what is being typed; a closed one hears no click', async () => {
  page.body('<div id="memory-host"></div><p id="memory-msg"></p><div id="other"></div>');
  const FILES = '/api/memory/global';
  page.answers[`GET ${FILES}`] = { scope: 'global', files: [{ name: 'a', bytes: 3, lines: 1 }], totals: {}, findings: [], limits: {}, defragRunId: null };
  page.answers[`GET ${FILES}/history`] = { snapshots: [] };
  page.answers['GET /api/memory/proposals'] = { proposals: [] };
  page.answers[`GET ${FILES}/files/a`] = { text: 'one' };
  const { deps, names } = page.deps({ state: { projects: [] }, selectedProjectPath: () => '', historyAll: [{ id: 'r1', title: ' Tidy ' }], histDetailParam: (p) => `k/${p.id}` });
  const a = createMemoryControllers({ host: hostOf('memory-host', 'memory-msg'), deps }); const b = createMemoryControllers({ host: {}, deps });
  await a.loadMemoryTab('a');
  assert.ok(names().includes('ensureHistoryLoaded'));
  assert.deepEqual([a.memoryTabCtl.selectedName(), a.memoryHosts.size, b.memoryHosts.size, b.memoryTabCtl], ['a', 1, 0, null]);
  assert.deepEqual([a.memoryRunInfo('r1'), a.memoryRunInfo('gone')], [{ title: 'Tidy', href: '#history/k/r1' }, null]);

  const text = () => page.$('.mem-text');
  text().value = 'one and more';
  page.answers[`GET ${FILES}/files/a`] = { text: 'someone else' };
  await a.memoryTabCtl.load('a', { fromFrame: true });
  assert.equal(text().value, 'one and more');
  assert.match(byId('memory-msg').textContent, /changed on disk while you were editing/);

  page.answers[`PUT ${FILES}/files/a`] = { status: 409, body: { error: 'A defragment run owns it.' } };
  page.click(page.$('.mem-save')); await page.settle();
  assert.match(page.$('.mem-editor').textContent, /Not saved.*A defragment run owns it\./);
  page.answers[`PUT ${FILES}/files/a`] = LOST;
  page.click(page.$('.mem-save')); await page.settle();
  assert.match(page.$('.mem-editor').textContent, /It may not have been saved/);
  a.memoryTabCtl.destroy();
  assert.deepEqual([a.memoryHosts.size, byId('memory-host').childNodes.length], [0, 0]);
  byId('memory-host').innerHTML = '<div class="mem-row" data-name="a"><button class="mem-row-main">a</button></div>';
  const before = [page.calls.length, page.window.location.hash];
  page.click(page.$('.mem-row-main'));
  page.$('.mem-row-main').dispatchEvent(new page.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await page.settle();
  assert.deepEqual([page.calls.length, page.window.location.hash], before);
});

test('a memory file opened again on a new page while its Save is still out shows the text that was saved', async () => {
  page.body('<div id="first"></div><div id="second"></div>');
  const PROJECT = '/api/memory/projects/k1';
  page.answers[`GET ${PROJECT}`] = { scope: 'projects/k1', files: [{ name: 'a', bytes: 3, lines: 1 }], totals: {}, findings: [], limits: {}, defragRunId: null };
  page.answers[`GET ${PROJECT}/files/a`] = { text: 'old' };
  const [late, release] = held(({ body }) => { page.answers[`GET ${PROJECT}/files/a`] = body; return { ok: true }; });
  page.answers[`PUT ${PROJECT}/files/a`] = late;
  const { deps } = page.deps({ state: { projects: [] }, historyAll: [] });
  const { createMemoryController } = createMemoryControllers({ host: {}, deps });
  const open = (id) => createMemoryController({ host: byId(id), msgEl: null, scopeKey: 'projects/k1', navigate: false });
  const first = open('first');
  await first.load('a');
  page.$('#first .mem-text').value = 'saved';
  page.click(page.$('#first .mem-save')); await page.settle();
  first.destroy();
  const opening = open('second').load('a');
  await page.settle();
  release(); await opening;
  assert.equal(page.$('#second .mem-text').value, 'saved');
});

test('Team memory: a change whose answer was lost never says that it did not happen', async () => {
  page.body('<div id="toasts"></div><div id="team-host"></div><p id="team-msg"></p>');
  const BASE = '/api/memory/team/k1';
  const status = { projectKey: 'k1', enabled: true, branch: 'worca-memory', caps: { localMaxFiles: 50, teamMaxFiles: 50 },
    remote: { exists: true, headSha: 'abcdef1234', fetchedAt: '2026-10-17T10:00:00.000Z' }, counts: { team: 1 },
    notes: [{ name: 'ana', state: 'team', local: false, team: true, mounted: true, author: 'Ana' }],
    seed: { offer: 'done', last: { at: '2026-10-17T10:01:00.000Z', snapshotId: 's', shared: 1, tookTeam: 0, held: 0 } } };
  page.answers[`GET ${BASE}`] = status;
  const { deps } = page.deps({ state: { projects: [] }, selectedProjectPath: () => '', historyAll: [], confirmModal: async () => true });
  const { createTeamMemoryController } = createMemoryControllers({ host: {}, deps });
  const team = createTeamMemoryController({ host: byId('team-host'), msgEl: byId('team-msg'), projectKey: 'k1' });
  await team.load();
  for (const [name, sel, call, title] of [
    ['Undo last seeding', '.mem-team-undo', `POST ${BASE}/seed/undo`, 'It may not have been undone'],
    ['Remove from team', '.mem-team-remove', `DELETE ${BASE}/notes/ana`, 'It may not have been removed'],
    ['off', '.mem-team-load[data-load="local"]', 'PATCH /api/projects/k1/settings', 'Team memory may not have changed'],
  ]) {
    page.answers[call] = LOST;
    page.click(page.$(sel)); await page.settle(12);
    assert.ok(toasts().at(-1).startsWith(title) && toasts().at(-1).includes(UNREACHABLE_DETAIL), `${name}: ${toasts().join('\n')}`);
  }
  page.answers[`POST ${BASE}/sync`] = { status, flush: { ok: false, code: 'PUSH_REJECTED', stderr: 'To github.com:acme/api.git\n ! [remote rejected] HEAD -> worca-memory (pre-receive hook declined)', hint: null } };
  page.click(page.$('.mem-team-sync')); await page.settle(12);
  assert.match(toasts().at(-1), /^The push failed.*! \[remote rejected\] HEAD -> worca-memory \(pre-receive hook declined\)/, 'a refused push says why, not where it went');
});
