// test/ui-setup-guide-roles.test.mjs — the setup guide's fifth step, Roles (ui/public/setup-assistant/step-roles.mjs):
// the harness tabs, the three role cards with their model menus and effort, the Chat row and Pictures. Ported from the
// old dialog's rows (test/ui-setup-assistant.test.mjs, line numbers in each name's comment) with the new markup; the
// role menus are the shared model picker (ui/public/models/model-picker.mjs), opened from `button.sg-role-pick`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IMAGE_SERVICES } from '../src/shared/image-services.mjs';
import { roleEmptyLabel } from '../ui/public/engine-settings-view.mjs';
import {
  open, reply, check, SETTINGS, PROVIDERS, BROKER, CATALOG, STEPS3, COPILOT_ROUTES,
} from './helpers/setup-guide-rig.mjs';

const card = (h, harness, role) => h.$(`.sg-role-card[data-harness="${harness}"][data-role="${role}"]`);
const trigger = (h, harness, role) => card(h, harness, role).querySelector('button.sg-role-pick');
const modelText = (h, harness, role) => card(h, harness, role).querySelector('.sg-role-model').textContent;
const sourceText = (h, harness, role) => card(h, harness, role).querySelector('.sg-role-source').textContent;
const tabs = (h) => h.$$('.sg-role-tabs button').map((b) => b.dataset.value);
const roles = (h) => h.state().answers.models.modelRoles;

/** The open model menu (appended to <body>, outside the dialog). */
const menu = (h) => h.doc.querySelector('.mdl-pick-pop');
/** The open menu's model and choice rows: [{ label, group }] where group is the sub-group head above it ('' when none). */
function menuRows(h) {
  const out = []; let group = '';
  for (const n of menu(h).children) {
    if (n.classList.contains('ask-pop-subgroup')) { group = n.textContent; continue; }
    if (n.classList.contains('ask-model-item')) out.push({ label: n.querySelector('.ask-model-name').textContent, group, node: n });
  }
  return out;
}
/** Every model row the menu offers: the main pane, then More models when there is one (the menu is left on main). */
async function allRows(h) {
  const rows = menuRows(h);
  const more = menu(h).querySelector('.ask-more-models');
  if (!more) return rows;
  more.click(); await h.settle();
  const rest = menuRows(h);
  menu(h).querySelector('.ask-pane-back').click(); await h.settle();
  return [...rows, ...rest];
}
/** Open `anchor`'s menu and pick the row named `label` (in `group` when given), on whichever pane holds it. */
async function pick(h, anchor, label, group) {
  await h.click(anchor);
  assert.ok(menu(h), 'the menu opened');
  const find = () => menuRows(h).find((r) => r.label === label && (group == null || r.group === group));
  let row = find();
  if (!row) {
    const more = menu(h).querySelector('.ask-more-models');
    if (more) { more.click(); await h.settle(); row = find(); }
  }
  assert.ok(row, `no menu row ${label}${group ? ` in ${group}` : ''}`);
  row.node.click(); await h.settle();
  assert.equal(menu(h), null, 'a pick closes the menu');
}
/** The effort seg of a card (or the Chat row): its words, pressed one and disabled state. */
function effort(node) {
  const seg = node.querySelector('.sg-effort-seg');
  if (!seg) return null;
  const buttons = [...seg.querySelectorAll('button')];
  const dflt = node.querySelector('.sg-effort-default');
  return { words: buttons.map((b) => b.textContent), pressed: buttons.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent),
    disabled: buttons.every((b) => b.disabled), buttons, dflt };
}
const effortButton = (node, word) => effort(node).buttons.find((b) => b.textContent === word);

const ROLE_DEFAULTS = { claude: { deep: { model: 'claude-opus-5-5' }, everyday: { model: 'claude-haiku-5-5' }, quick: { model: 'claude-haiku-5-5' } } };
const harnesses = (engines) => check('harnesses', 'warn', { label: 'Engines', facts: { engines } });

// :2603 (changed: tabs for the picked harnesses, plus any harness with saved roles; a ready one that is neither has none)
test('tabs for every picked harness; the run harness first; a not-ready harness with saved roles keeps its tab, one with none has none', async () => {
  const engines = harnesses([{ name: 'claude', ready: true }, { name: 'codex', ready: true }, { name: 'copilot', ready: true },
    { name: 'goose', ready: false, line: 'Install the Goose CLI.' }, { name: 'gemini', ready: false, line: 'Install the Gemini CLI.' }]);
  const settings = { ...SETTINGS, runEngine: 'codex', modelRoles: { claude: { deep: { model: 'claude-opus-5-5' } }, codex: { deep: { cliDecides: true } }, goose: { quick: { model: 'goose-model' } },
    gemini: { deep: null, quick: {} } } };
  const h = await open({ entry: 'rerun', settings, detect: { checks: [check('claude', 'ok'), engines, check('git', 'ok')] } });
  try {
    await h.nav('roles');
    assert.equal(h.title(), 'Three kinds of work, three models');
    const sw = h.$('.sg-role-tabs');
    assert.ok(sw, 'three harnesses: tabs');
    assert.equal(sw.getAttribute('role'), 'group');
    assert.equal(sw.dataset.minLevel, undefined, 'shown at every interface level');
    assert.deepEqual(tabs(h), ['codex', 'claude', 'goose'], 'the run harness first; Copilot is ready but neither picked nor saved; Gemini\'s saved roles are empty');
    assert.equal(modelText(h, 'codex', 'deep'), 'Let Codex decide', 'Codex is "Codex" here, as today');
    assert.equal(h.$('.sg-role-tabs button[aria-pressed="true"]').dataset.value, 'codex');
    assert.deepEqual(h.$$('.sg-role-card').map((c) => `${c.dataset.harness}.${c.dataset.role}`), ['codex.deep', 'codex.everyday', 'codex.quick']);
    assert.equal(h.sub(), 'Worca picked these for OpenAI Codex. Change any of them.');
    await h.click('.sg-role-tabs button[data-value="goose"]');
    assert.ok(card(h, 'goose', 'quick'), 'the saved Goose roles are there to change');
    assert.equal(card(h, 'codex', 'deep'), null, 'one harness at a time');
    assert.equal(modelText(h, 'goose', 'quick'), 'goose-model (not in the catalog)');
    assert.match(h.sub(), /^Worca picked these for Goose\./);
  } finally { h.close(); }
  // One harness: no tabs.
  const one = await open({ entry: 'rerun' });
  try {
    await one.nav('roles');
    assert.equal(one.$('.sg-role-tabs'), null);
    assert.equal(one.$$('.sg-role-card[data-harness="claude"]').length, 3);
  } finally { one.close(); }
});

// :2640 UI part (#1450)
test('role cards: Worca’s default preselected (#1450) reads Built in · Worca’s default; Let {name} decide; the empty label from roleEmptyLabel', async () => {
  const settings = { ...SETTINGS, roleDefaults: ROLE_DEFAULTS, claudeAuth: 'signed-in', modelRoles: { claude: { quick: { cliDecides: true } } } };
  const h = await open({ entry: 'first', settings });
  try {
    await h.nav('roles');
    assert.deepEqual(h.$$('.sg-role-card .sg-role-name').map((n) => n.textContent), ['Deep thinking', 'Everyday tasks', 'Quick jobs']);
    assert.deepEqual(h.$$('.sg-role-card .sg-role-sub').map((n) => n.textContent), ['Plans and reviews', 'Code and Chat answers', 'Short helper calls']);
    assert.equal(modelText(h, 'claude', 'deep'), 'Opus 5.5');
    assert.equal(sourceText(h, 'claude', 'deep'), 'Built in · Worca’s default');
    assert.equal(modelText(h, 'claude', 'quick'), 'Let Claude Code decide', 'a saved Let … decide is kept');
    assert.equal(sourceText(h, 'claude', 'quick'), 'The harness picks the model');
    // Another built-in reads "Built in"; the menu offers Let Claude Code decide over Worca's default.
    await h.click(trigger(h, 'claude', 'deep'));
    assert.equal(trigger(h, 'claude', 'deep').getAttribute('aria-expanded'), 'true');
    const items = [...menu(h).querySelectorAll('.ask-model-item .ask-model-name')].map((n) => n.textContent);
    assert.deepEqual(items.slice(0, 2), ['No model set', 'Let Claude Code decide']);
    await h.click(trigger(h, 'claude', 'deep'));   // a second press closes it
    assert.equal(menu(h), null);
    await pick(h, trigger(h, 'claude', 'deep'), 'Haiku 5.5');
    assert.deepEqual(roles(h).claude.deep, { model: 'claude-haiku-5-5' });
    assert.equal(sourceText(h, 'claude', 'deep'), 'Built in');
    // Clear it: the empty label is roleEmptyLabel's.
    await pick(h, trigger(h, 'claude', 'deep'), 'No model set');
    assert.equal(roles(h).claude.deep, undefined);
    assert.equal(modelText(h, 'claude', 'deep'), 'No model');
    assert.equal(sourceText(h, 'claude', 'deep'), roleEmptyLabel('claude', 'deep', { roleDefaults: ROLE_DEFAULTS, claudeAuth: 'signed-in', catalog: CATALOG }).label);
    assert.equal(sourceText(h, 'claude', 'deep'), "Worca's default (Opus 5.5)");
  } finally { h.close(); }
  // Claude signed out: nothing is preselected and an empty role's jobs stop; Let … decide is offered and picked.
  const out = { ...SETTINGS, roleDefaults: ROLE_DEFAULTS, claudeAuth: 'signed-out' };
  const so = await open({ entry: 'first', settings: out });
  try {
    await so.nav('roles');
    assert.equal(modelText(so, 'claude', 'everyday'), 'No model');
    assert.equal(sourceText(so, 'claude', 'everyday'), 'None: its jobs stop until you sign in or pick one');
    assert.equal(sourceText(so, 'claude', 'everyday'), roleEmptyLabel('claude', 'everyday', { roleDefaults: ROLE_DEFAULTS, claudeAuth: 'signed-out' }).label);
    await pick(so, trigger(so, 'claude', 'everyday'), 'Let Claude Code decide');
    assert.deepEqual(roles(so).claude.everyday, { cliDecides: true });
    assert.equal(modelText(so, 'claude', 'everyday'), 'Let Claude Code decide');
  } finally { so.close(); }
  // No defaults known: the harness decides, and there is no Let … decide to pick.
  const none = await open({ entry: 'rerun', settings: { ...SETTINGS, modelRoles: { claude: { quick: { cliDecides: true } } } } });
  try {
    await none.nav('roles');
    assert.equal(sourceText(none, 'claude', 'deep'), "each job's own default");
    await none.click(trigger(none, 'claude', 'deep'));
    assert.equal([...menu(none).querySelectorAll('.ask-model-name')].some((n) => /decide/.test(n.textContent)), false);
    await none.click(trigger(none, 'claude', 'deep'));
    // A saved Let … decide is always offered, so the menu shows it ticked.
    await none.click(trigger(none, 'claude', 'quick'));
    const decide = menuRows(none).find((r) => r.label === 'Let Claude Code decide');
    assert.ok(decide, 'a saved choice stays in the menu');
    assert.ok('ticked' in decide.node.dataset);
    await none.click(trigger(none, 'claude', 'quick'));
  } finally { none.close(); }
});

test('effort: disabled until a model; Model default clears it; the picked model\'s own efforts, else the harness\'s ENGINE_EFFORTS; no seg for Cursor', async () => {
  const sonnet = { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', custom: false, efforts: ['low', 'medium', 'high'] };
  const settings = { ...SETTINGS, modelRoles: { cursor: { deep: { model: 'cursor-fast' } } } };
  const h = await open({ entry: 'rerun', settings, routes: { '/api/config': reply({ models: [...CATALOG, sonnet] }) } });
  try {
    await h.nav('roles');
    const deep = () => card(h, 'claude', 'deep');
    let e = effort(deep());
    assert.deepEqual(e.words, ['Medium', 'High', 'X-high', 'Max'], 'no model: the harness\'s efforts, in the design\'s words');
    assert.equal(e.disabled, true);
    assert.equal(e.dflt.disabled, true);
    assert.equal(e.dflt.textContent, 'Model default');
    assert.equal(e.dflt.title, "Pick a model first: a role's effort goes with its model.");
    assert.equal(e.buttons[0].title, "Pick a model first: a role's effort goes with its model.");
    await pick(h, trigger(h, 'claude', 'deep'), 'Haiku 5.5');
    e = effort(deep());
    assert.equal(e.disabled, false);
    assert.deepEqual(e.words, ['Medium', 'High', 'X-high', 'Max'], 'a model with no efforts of its own: the harness\'s');
    assert.deepEqual(e.pressed, [], 'Model default: nothing pressed');
    await h.click(effortButton(deep(), 'X-high'));
    assert.deepEqual(roles(h).claude.deep, { model: 'claude-haiku-5-5', effort: 'xhigh' });
    assert.deepEqual(effort(deep()).pressed, ['X-high']);
    await pick(h, trigger(h, 'claude', 'deep'), 'Opus 5.5');
    assert.deepEqual(roles(h).claude.deep, { model: 'claude-opus-5-5', effort: 'xhigh' }, 'a new model that takes the effort keeps it');
    await h.click(effort(deep()).dflt);
    assert.deepEqual(roles(h).claude.deep, { model: 'claude-opus-5-5' }, 'Model default clears it');
    await h.click(effortButton(deep(), 'Max'));
    await pick(h, trigger(h, 'claude', 'deep'), 'Sonnet 5.5');
    assert.deepEqual(roles(h).claude.deep, { model: 'claude-sonnet-5-5' }, 'a new model without that effort drops it');
    await h.click(effortButton(deep(), 'High'));
    assert.deepEqual(effort(deep()).words, ['Medium', 'High'], 'the picked model\'s own efforts');
    assert.deepEqual(roles(h).claude.deep, { model: 'claude-sonnet-5-5', effort: 'high' });
    await h.click(effortButton(deep(), 'Medium'));
    await pick(h, trigger(h, 'claude', 'deep'), 'Haiku 5.5');
    assert.deepEqual(roles(h).claude.deep, { model: 'claude-haiku-5-5', effort: 'medium' });
    await h.click('.sg-role-tabs button[data-value="cursor"]');
    assert.ok(card(h, 'cursor', 'deep'));
    assert.equal(effort(card(h, 'cursor', 'deep')), null, 'Cursor takes no effort: no seg');
    assert.equal(card(h, 'cursor', 'deep').querySelector('.sg-effort'), null);
  } finally { h.close(); }
});

// :2080 (changed: the skip is on Roles, the old "Models" step)
test('Copilot: Skip on Roles drops picked imports; a status-0 poll is tried again', async () => {
  const h = await open({ routes: { ...COPILOT_ROUTES(['throw', reply({ ok: true, login: 'jdoe' })]), '/api/setup/apply': reply({ id: 'stp_1', steps: STEPS3 }, 202) } });
  try {
    await h.goTo('models');
    await h.click('.sg-cp-signin');
    assert.equal(h.$('.mv-cp-code').textContent, 'ABCD-1234');
    await h.flush(); await h.flush();
    assert.equal(h.log.filter((r) => r.url.startsWith('/api/providers/copilot/login/')).length, 2, 'the unreachable poll was re-armed');
    assert.match(h.$('.sg-copilot').textContent, /Connected as @jdoe/);
    await h.nav('roles');
    await pick(h, trigger(h, 'claude', 'deep'), 'Claude Opus 5.5', 'GitHub Copilot');
    assert.deepEqual(h.state().answers.access.importModels, ['claude-opus-5-5'], 'a pick of a model still to import imports it');
    assert.equal(sourceText(h, 'claude', 'deep'), 'GitHub Copilot');
    assert.equal(h.$('.sg-second').textContent, 'Use saved values');
    await h.click('.sg-second');
    assert.deepEqual(h.state().answers.access.importModels, []);
    assert.equal(h.step(), 'roles', 'Use saved values stays on the step');
    await h.nav('review');
    await h.click('.sg-primary');
    const body = h.applies()[0].body;
    assert.equal(body.access.copilot.signIn, true);
    assert.equal(body.access.copilot.importModels, undefined);
    assert.equal(body.models, undefined);
  } finally { h.close(); }
});

// :1051 and the import part of :1170
test('Copilot models still to import show (Copilot) in the menus; old snapshots are left out; a repeated name shows its id; a pick imports', async () => {
  const copilot = { connected: true, accountType: 'individual', login: 'jdoe' };
  const models = [
    { id: 'gpt-6-sol', name: 'GPT-6 Sol', api: 'responses', catalogId: 'copilot-gpt-6-sol', inCatalog: false, pickerEnabled: true },
    { id: 'gpt-4o-2024-05-13', name: 'GPT-4o', api: 'chat', catalogId: 'copilot-gpt-4o-2024-05-13', inCatalog: false, pickerEnabled: false },
    { id: 'gpt-5.6-a', name: 'GPT-5.6', api: 'responses', catalogId: 'copilot-gpt-5.6-a', inCatalog: false, pickerEnabled: true },
    { id: 'gpt-5.6-b', name: 'GPT-5.6', api: 'responses', catalogId: 'copilot-gpt-5.6-b', inCatalog: false, pickerEnabled: true },
  ];
  const h = await open({ entry: 'rerun', providers: { ...PROVIDERS, copilot },
    routes: { '/api/providers/copilot/models': reply({ models }), '/api/setup/apply': reply({ id: 'stp_1', steps: STEPS3 }, 202) } });
  try {
    await h.nav('roles');   // Roles asks for the list itself when Models was never opened
    assert.equal(h.log.filter((r) => r.url === '/api/providers/copilot/models').length, 1);
    await h.click(trigger(h, 'claude', 'deep'));
    const rows = await allRows(h);
    const copilotRows = rows.filter((r) => r.group === 'GitHub Copilot').map((r) => r.label);
    // The picker names a model without its " (Copilot)" suffix (modelName): the group head says GitHub Copilot.
    assert.ok(copilotRows.includes('GPT-6 Sol'), copilotRows.join(' | '));
    // More models lists the rest of the family under no head (one group there).
    const labels = rows.map((r) => r.label);
    assert.ok(labels.includes('GPT-5.6 · gpt-5.6-a') && labels.includes('GPT-5.6 · gpt-5.6-b'), 'a repeated name shows its id');
    assert.equal(rows.some((r) => r.label.startsWith('GPT-4o')), false, 'not in GitHub\'s picker: left out');
    assert.equal(rows.filter((r) => r.group === 'Claude sign-in').some((r) => /GPT/.test(r.label)), false, 'none under the Claude sign-in');
    await h.click(trigger(h, 'claude', 'deep'));
    await pick(h, trigger(h, 'claude', 'deep'), 'GPT-5.6 · gpt-5.6-b');
    assert.equal(modelText(h, 'claude', 'deep'), 'GPT-5.6 · gpt-5.6-b');
    assert.equal(sourceText(h, 'claude', 'deep'), 'GitHub Copilot');
    await h.nav('review');
    await h.click('.sg-primary');
    const body = h.applies().at(-1).body;
    assert.deepEqual(body.access.copilot.importModels, ['gpt-5.6-b']);
    assert.equal(body.models.modelRoles.claude.deep.model, 'copilot-gpt-5.6-b');
  } finally { h.close(); }
});

// :1149
test('Chat row: shows what Chat uses now, posts model + effort for Chat\'s engine, only on that engine\'s tab', async () => {
  const engines = harnesses([{ name: 'claude', ready: true }, { name: 'codex', ready: true }]);
  const settings = { ...SETTINGS, modelRoles: { claude: { everyday: { model: 'claude-haiku-5-5' } }, codex: { deep: { cliDecides: true } } } };
  const h = await open({ entry: 'rerun', settings, detect: { checks: [check('claude', 'ok'), engines, check('git', 'ok')] },
    routes: { '/api/setup/apply': reply({ id: 'stp_1', steps: STEPS3 }, 202) } });
  try {
    await h.nav('roles');
    const row = () => h.$('.sg-chat-row');
    assert.ok(row(), 'the Chat row renders for the saved Chat engine');
    assert.equal(row().querySelector('.sg-extra-name').textContent, 'Chat');
    assert.equal(row().querySelector('.sg-chat-line').textContent, 'Same as Everyday tasks · Haiku 5.5', 'nothing stored: it follows the role');
    const change = () => row().querySelector('button.sg-chat-change');
    assert.equal(change().textContent, 'Change');
    // The card is its head only (the same height as Pictures beside it): the note is the Change button's title.
    assert.equal(row().querySelector('.sg-chat-note'), null);
    assert.deepEqual([...row().children].map((n) => n.className), ['sg-extra-head']);
    assert.equal(change().title, 'New chats on Claude Code start with this model.');
    assert.equal(change().dataset.saField, 'models.askModels.claude');
    assert.equal(effort(row()), null, 'no model of its own: no effort');
    await h.click(change());
    assert.equal(menuRows(h)[0].label, 'Same as Everyday tasks', 'the empty choice');
    assert.equal(menuRows(h).some((r) => /decide/.test(r.label)), false);
    await h.click(change());
    await pick(h, change(), 'Opus 5.5');
    await h.click(effortButton(row(), 'High'));
    assert.equal(row().querySelector('.sg-chat-line').textContent, 'Opus 5.5 · High answers in Chat');
    await pick(h, change(), 'Haiku 5.5');
    assert.deepEqual(h.state().answers.models.askModel, { model: 'claude-haiku-5-5', effort: 'high' }, 'a new model that takes it keeps the effort');
    await pick(h, change(), 'Opus 5.5');
    await h.click('.sg-role-tabs button[data-value="codex"]');
    assert.equal(row(), null, 'only on Chat\'s engine\'s tab');
    await h.nav('review');
    assert.equal(h.$('.sg-test-roles'), null, 'a Chat-only change runs no role tests');
    assert.match(h.$('.sg-review tr[data-step="roles"] .sg-review-line').textContent, /^Chat Opus 5\.5/);
    await h.click('.sg-primary');
    assert.deepEqual(h.applies()[0].body.models, { askModels: { claude: { model: 'claude-opus-5-5', effort: 'high' } } });
  } finally { h.close(); }
});

// :1170
test('Chat row: the empty choice tracks the Everyday pick live', async () => {
  const copilot = { connected: true, accountType: 'individual', login: 'jdoe' };
  const h = await open({ entry: 'rerun', providers: { ...PROVIDERS, copilot },
    routes: { ...COPILOT_ROUTES(), '/api/setup/apply': reply({ id: 'stp_1', steps: STEPS3 }, 202) } });
  try {
    await h.nav('roles');
    const line = () => h.$('.sg-chat-row .sg-chat-line').textContent;
    assert.equal(line(), 'Same as Everyday tasks');
    await pick(h, trigger(h, 'claude', 'everyday'), 'Haiku 5.5');
    assert.equal(line(), 'Same as Everyday tasks · Haiku 5.5');
    await pick(h, h.$('.sg-chat-row .sg-chat-change'), 'Claude Opus 5.5', 'GitHub Copilot');
    assert.equal(line(), 'Claude Opus 5.5 answers in Chat');
    await pick(h, h.$('.sg-chat-row .sg-chat-change'), 'Same as Everyday tasks');
    assert.equal(h.state().answers.models.askModel, null);
    assert.equal(line(), 'Same as Everyday tasks · Haiku 5.5');
    await pick(h, h.$('.sg-chat-row .sg-chat-change'), 'Claude Opus 5.5', 'GitHub Copilot');
    await h.nav('review');
    await h.click('.sg-primary');
    const body = h.applies().at(-1).body;
    assert.ok(body.access.copilot.importModels.includes('claude-opus-5-5'));
    assert.equal(body.models.askModels.claude.model, 'copilot-claude-opus-5-5');
  } finally { h.close(); }
});

// :2515 (the Review half is Task 10's)
test('an unmapped team role says none of your sources offer it on Roles', async () => {
  const TEAM_FILE = { file: { found: true, ok: true, path: '~/.worca-cc/team-setup.json', hash: 'aaaa', warnings: [],
    unmapped: [{ harness: 'claude', role: 'deep', upstream: 'claude-opus-5-5', line: 'None of your sources offer it.' }],
    values: { models: { modelRoles: { claude: { quick: { model: 'claude-haiku-5-5' } } } } }, keys: ['models.modelRoles.claude.quick'] }, homes: [] };
  // With the person's own Deep thinking model, the line says it is kept.
  const mine = await open({ entry: 'first', team: TEAM_FILE, settings: { ...SETTINGS, modelRoles: { claude: { deep: { model: 'claude-sonnet-5-5' } } } } });
  try {
    await mine.nav('roles');
    assert.equal(card(mine, 'claude', 'deep').querySelector('.sg-role-team').textContent,
      'Your team named claude-opus-5-5. None of your sources offer it. Your pick is kept.');
    assert.equal(card(mine, 'claude', 'everyday').querySelector('.sg-role-team'), null);
    // The team filled Quick jobs: the team line, and the card's Team chip.
    const teamLine = mine.$('.sg-team-line');
    assert.ok(teamLine);
    assert.equal(teamLine.querySelector('.badge.team').textContent, 'Team');
    assert.equal(teamLine.textContent, 'Team Your team recommends these roles.');
    assert.equal(card(mine, 'claude', 'quick').querySelector('.badge.team').textContent, 'Team');
    assert.equal(card(mine, 'claude', 'deep').querySelector('.badge.team'), null);
  } finally { mine.close(); }
  // Without one, nothing is "kept" (ux-2-1); a team that filled no role draws no team line.
  const team = { ...TEAM_FILE, file: { ...TEAM_FILE.file, values: { work: { uiLevel: 'advanced' } }, keys: ['work.uiLevel'] } };
  const none = await open({ entry: 'first', team });
  try {
    await none.nav('roles');
    assert.equal(card(none, 'claude', 'deep').querySelector('.sg-role-team').textContent, 'Your team named claude-opus-5-5. None of your sources offer it.');
    assert.equal(none.$('.sg-team-line'), null);
  } finally { none.close(); }
});

test('Pictures: Set up opens the form; the service seg fills the preset; Test picture posts the on-screen fields; Save PATCHes the picturesBody now, refreshes the saved providers and marks Review\'s Roles row Saved; broker shows the key page', async () => {
  const saved = { ...PROVIDERS, images: { configured: true, service: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'my-model', price: 0.05, keyMasked: 'sk-…0001' } };
  const tests = [reply({ ok: true, w: 1024, h: 1536, ms: 2400 }), reply({ ok: false, message: 'The service refused the key.' })];
  const h = await open({ entry: 'rerun', routes: {
    '/api/images/test': (_o, n) => tests[n - 1], '/api/providers/images': reply(saved),
  } });
  try {
    await h.nav('roles');
    const pics = () => h.$('.sg-pictures');
    assert.equal(pics().querySelector('.sg-extra-name').textContent, 'Pictures');
    assert.equal(pics().querySelector('.badge.grey').textContent, 'Off');
    assert.equal(pics().querySelector('.sg-pic-line').textContent, 'Draws pictures for your designs');
    assert.equal(pics().querySelector('.sg-pic-form'), null, 'folded until Set up');
    await h.click(pics().querySelector('button.sg-pic-open'));
    assert.equal(pics().querySelector('button.sg-pic-open'), null, 'the form is open: its own Cancel closes it');
    const segWords = () => [...pics().querySelectorAll('.sg-pic-service button')].map((b) => b.textContent);
    assert.deepEqual(segWords(), ['OpenAI', 'xAI', 'OpenRouter', 'Other']);
    assert.deepEqual([...pics().querySelectorAll('.sg-pic-service button')].map((b) => b.dataset.value), Object.keys(IMAGE_SERVICES));
    const pressed = () => pics().querySelector('.sg-pic-service button[aria-pressed="true"]').dataset.value;
    const model = () => pics().querySelector('select.sg-pic-model');
    const price = () => pics().querySelector('input.sg-pic-price');
    const url = () => pics().querySelector('input.sg-pic-url');
    assert.equal(pressed(), 'openai');
    assert.equal(model().value, 'gpt-image-2.6-flare');
    assert.deepEqual([...model().options].map((o) => o.textContent), [...IMAGE_SERVICES.openai.models, 'Type a model id']);
    assert.equal(price().value, '0.04');
    assert.equal(url(), null, 'Base URL is Other\'s only');
    assert.ok(pics().querySelector('input.sg-pic-key'));
    await h.click(pics().querySelector('.sg-pic-service button[data-value="xai"]'));
    assert.equal(pressed(), 'xai');
    assert.equal(model().value, 'grok-imagine-image-2.0');
    await h.click(pics().querySelector('.sg-pic-service button[data-value="other"]'));
    assert.equal(model(), null, 'no list: a typed id');
    assert.ok(pics().querySelector('input.sg-pic-model-id'));
    assert.equal(price().value, '');
    assert.ok(url(), 'Other shows the Base URL');
    await h.click(pics().querySelector('.sg-pic-service button[data-value="openai"]'));
    await h.pick(model(), '__other__');
    await h.type(pics().querySelector('input.sg-pic-model-id'), 'my-model');
    await h.type(price(), '0.05');
    await h.type(pics().querySelector('input.sg-pic-key'), 'sk-new');
    const want = { service: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'my-model', price: 0.05, apiKey: 'sk-new' };
    await h.click(pics().querySelector('button.sg-pic-test'));
    const posts = h.log.filter((r) => r.url === '/api/images/test');
    assert.equal(posts.length, 1);
    assert.equal(posts[0].method, 'POST');
    assert.deepEqual(posts[0].body, want, 'the fields on screen');
    assert.equal(pics().querySelector('.sg-pic-result').textContent, 'Test picture made · 1024×1536 in 2 s');
    assert.equal(pics().querySelector('.sg-pic-result').classList.contains('err'), false);
    await h.click(pics().querySelector('button.sg-pic-test'));
    assert.equal(pics().querySelector('.sg-pic-result').textContent, 'The service refused the key.');
    assert.ok(pics().querySelector('.sg-pic-result').classList.contains('err'));
    assert.equal(h.state().picturesSaved, false);
    await h.click(pics().querySelector('button.sg-pic-save'));
    const patches = h.log.filter((r) => r.url === '/api/providers/images');
    assert.equal(patches.length, 1);
    assert.equal(patches[0].method, 'PATCH');
    assert.deepEqual(patches[0].body, want);
    assert.equal(h.state().picturesSaved, true, 'Review\'s Roles row reads Saved');
    assert.deepEqual(h.state().saved.providers, saved, 'the saved providers are the answer');
    assert.equal(pics().querySelector('.sg-pic-form'), null, 'saved: the form folds');
    assert.equal(pics().querySelector('.sg-pic-line').textContent, 'my-model · OpenAI');
    assert.equal(pics().querySelector('.badge.grey'), null);
    assert.equal(h.applies().length, 0, 'Apply never writes Pictures');
    // Change: the saved values, the masked key kept unless typed.
    await h.click(pics().querySelector('button.sg-pic-open'));
    assert.equal(pics().querySelector('button.sg-pic-open'), null);
    assert.equal(pics().querySelector('input.sg-pic-key').value, 'sk-…0001');
    assert.equal(pics().querySelector('input.sg-pic-model-id').value, 'my-model', 'a saved id off the list is a typed one');
    await h.click(pics().querySelector('.sg-pic-service button[data-value="xai"]'));
    assert.equal(pics().querySelector('input.sg-pic-key').value, '', 'another address: the saved key does not go along');
    await h.click(pics().querySelector('.sg-pic-service button[data-value="openai"]'));
    assert.equal(pics().querySelector('input.sg-pic-key').value, 'sk-…0001', 'the saved service brings its key back');
    assert.equal(pics().querySelector('input.sg-pic-model-id').value, 'my-model');
    await h.click(pics().querySelector('button.sg-pic-save'));
    assert.equal('apiKey' in h.log.filter((r) => r.url === '/api/providers/images')[1].body, false, 'the masked key is kept');
    // Cancel drops what was typed.
    await h.click(pics().querySelector('button.sg-pic-open'));
    await h.type(price(), '9');
    await h.click(pics().querySelector('button.sg-pic-cancel'));
    assert.equal(pics().querySelector('.sg-pic-form'), null);
    await h.click(pics().querySelector('button.sg-pic-open'));
    assert.equal(price().value, '0.05');
  } finally { h.close(); }
  // A failed save keeps the form open with the server's words.
  const bad = await open({ entry: 'rerun', routes: { '/api/providers/images': reply({ error: 'Enter a price; 0 for a free server' }, 400) } });
  try {
    await bad.nav('roles');
    await bad.click('.sg-pictures button.sg-pic-open');
    await bad.click('.sg-pictures button.sg-pic-save');
    assert.equal(bad.$('.sg-pictures .sg-pic-result').textContent, 'Enter a price; 0 for a free server');
    assert.ok(bad.$('.sg-pictures .sg-pic-form'));
    assert.equal(bad.state().picturesSaved, false);
  } finally { bad.close(); }
  // The credential broker keeps the key: the key page line, no key field.
  const br = await open({ entry: 'rerun', providers: { ...BROKER('set'), images: { configured: true, service: 'openai', model: 'gpt-image-2.6-flare', keyMasked: 'sk-…0001', settable: false } },
    routes: { '/api/images/test': reply({ ok: true, w: 1, h: 1, ms: 1 }) } });
  try {
    await br.nav('roles');
    await br.click('.sg-pictures button.sg-pic-open');
    assert.equal(br.$('.sg-pictures input.sg-pic-key'), null);
    await br.click('.sg-pictures .sg-pic-service button[data-value="xai"]');
    await br.click('.sg-pictures button.sg-pic-test');
    assert.equal('apiKey' in br.log.find((r) => r.url === '/api/images/test').body, false, 'the broker keeps the key: none is ever sent');
    const note = br.$('.sg-pictures .sg-broker');
    assert.match(note.textContent, /^Keys are kept by the credential broker\. Add this one on its key page\./);
    assert.equal(note.querySelector('a').getAttribute('href'), 'https://keys.acme.example/');
  } finally { br.close(); }
});

test('Pictures: a second Test picture press while one is out posts nothing', async () => {
  let release; const held = new Promise((r) => { release = r; });
  const h = await open({ entry: 'rerun', routes: { '/api/images/test': () => held.then(() => reply({ ok: true, w: 1, h: 1, ms: 10 })) } });
  try {
    await h.nav('roles');
    await h.click('.sg-pictures button.sg-pic-open');
    const test = () => h.$('.sg-pictures button.sg-pic-test');
    await h.click(test());
    assert.equal(test().textContent, 'Testing…');
    assert.equal(test().disabled, true);
    assert.equal(h.$('.sg-pictures button.sg-pic-save').disabled, true);
    test().dispatchEvent(new h.window.Event('click'));   // a plain event reaches a disabled button too
    await h.settle();
    assert.equal(h.log.filter((r) => r.url === '/api/images/test').length, 1);
    release(); await h.settle();
    assert.equal(test().disabled, false);
    assert.equal(h.$('.sg-pictures .sg-pic-result').textContent, 'Test picture made · 1×1 in 1 s');
  } finally { h.close(); }
});

test('OpenAI-compatible picks are in the role menus under their source, by their catalog id', async () => {
  const h = await open({ entry: 'rerun', providers: { ...PROVIDERS, openai: { configured: true, baseUrl: 'http://localhost:11434/v1' } },
    routes: { '/api/setup/apply': reply({ id: 'stp_1', steps: STEPS3 }, 202) } });
  try {
    // What Models › OpenAI-compatible › Find models leaves behind: the endpoint's rows and the ids picked from them.
    h.state().openaiModels = [{ id: 'qwen3-coder:30b', catalogId: 'openai-qwen3-coder-30b', name: 'qwen3-coder:30b', inCatalog: false, importable: true }];
    h.state().answers.access.openaiImportModels = ['qwen3-coder:30b'];
    await h.nav('roles');
    await h.click(trigger(h, 'claude', 'everyday'));
    const row = (await allRows(h)).find((r) => r.label === 'qwen3-coder:30b');
    assert.ok(row, 'the pick is offered');
    await h.click(trigger(h, 'claude', 'everyday'));
    await pick(h, trigger(h, 'claude', 'everyday'), 'qwen3-coder:30b');
    assert.deepEqual(roles(h).claude.everyday, { model: 'openai-qwen3-coder-30b' });
    assert.equal(sourceText(h, 'claude', 'everyday'), 'OpenAI-compatible');
  } finally { h.close(); }
});

// :2515, the Review half (T10)
test('an unmapped team role says none of your sources offer it on Review', async () => {
  const TEAM_FILE = { file: { found: true, ok: true, path: '~/.worca-cc/team-setup.json', hash: 'aaaa', warnings: [],
    unmapped: [{ harness: 'claude', role: 'deep', upstream: 'claude-opus-5-5', line: 'None of your sources offer it.' }],
    values: { work: { uiLevel: 'advanced' } }, keys: ['work.uiLevel'] }, homes: [] };
  // With the person's own Deep thinking model, the line says it is kept.
  const mine = await open({ entry: 'first', team: TEAM_FILE, settings: { ...SETTINGS, modelRoles: { claude: { deep: { model: 'claude-sonnet-5-5' } } } } });
  try {
    await mine.nav('review');
    const line = mine.$('.sg-review-unmapped');
    assert.equal(line.querySelector('strong').textContent, 'Deep thinking · claude-opus-5-5.');
    assert.equal(line.textContent, 'Deep thinking · claude-opus-5-5. None of your sources offer it. Your pick is kept.');
    assert.equal(mine.$$('.sg-review-unmapped').length, 1);
  } finally { mine.close(); }
  // Without one, nothing is "kept" (ux-2-1).
  const none = await open({ entry: 'first', team: TEAM_FILE });
  try {
    await none.nav('review');
    assert.equal(none.$('.sg-review-unmapped').textContent, 'Deep thinking · claude-opus-5-5. None of your sources offer it.');
  } finally { none.close(); }
});

// T10
test('Pick another from Ready opens the role\'s picker', async () => {
  const steps = [{ id: 'role-test.claude.deep', label: 'Deep thinking · Claude' }, { id: 'role-test.claude.everyday', label: 'Everyday tasks · Claude' }];
  const h = await open({ entry: 'rerun', deps: { finishSetup: async () => ({ missing: [] }) }, routes: { '/api/setup/apply': reply({ id: 'stp_1', steps }, 202) } });
  try {
    h.state().answers.models.modelRoles.claude = { deep: { model: 'claude-opus-5-5' }, everyday: { model: 'claude-haiku-5-5' } };
    await h.nav('review');
    await h.click('.sg-primary');
    h.handle.onFrame({ type: 'setup-apply', id: 'stp_1', result: { id: 'role-test.claude.everyday', state: 'failed', line: 'No answer.' } });
    h.handle.onFrame({ type: 'setup-apply', id: 'stp_1', result: { id: 'role-test.claude.deep', state: 'ok', line: 'Answered.' } });
    h.handle.onFrame({ type: 'setup-apply', id: 'stp_1', done: true, ok: false, retry: 'role-test.claude.everyday' });
    await h.settle();
    assert.equal(h.step(), 'ready');
    assert.equal(h.$('.sg-ready-role[data-role="deep"] .sg-pick-another'), null, 'a role that answered has no Pick another');
    const reads = () => h.log.filter((c) => c.url === '/api/settings').length;
    const before = reads();
    await h.click('.sg-ready-role[data-role="everyday"] .sg-pick-another');
    assert.equal(h.step(), 'roles');
    // As every way back from a finished setup (backToGuide): the answers are read again from what is saved, so Review
    // never marks what this Apply saved as Changed again; the role's menu still opens after that read.
    assert.equal(reads(), before + 1, 'Pick another reads the saved settings again first');
    assert.ok(menu(h), 'the role\'s menu is open');
    assert.equal(trigger(h, 'claude', 'everyday').getAttribute('aria-expanded'), 'true', 'Everyday tasks\' menu, not another role\'s');
    assert.equal(trigger(h, 'claude', 'deep').getAttribute('aria-expanded'), 'false');
    assert.equal(h.state().openRole, null, 'the request is used once');
    const picked = menuRows(h).find((r) => r.label === 'Opus 5.5');
    assert.ok(picked, 'the menu offers the catalog');
    picked.node.click(); await h.settle();
    assert.deepEqual(roles(h).claude.everyday, { model: 'claude-opus-5-5' });
  } finally { h.close(); }
});

// Review M5: Pick another switches Roles to the role's harness tab, whatever tab was on screen before the Apply.
test('Pick another from Ready on a Codex role opens Roles on the Codex tab with that role\'s picker', async () => {
  const engines = harnesses([{ name: 'claude', ready: true }, { name: 'codex', ready: true }]);
  const settings = { ...SETTINGS, runEngine: 'codex', modelRoles: { claude: { deep: { model: 'claude-opus-5-5' } }, codex: { deep: { cliDecides: true } } } };
  const steps = [{ id: 'role-test.codex.deep', label: 'Deep thinking · Codex' }];
  const h = await open({ entry: 'rerun', settings, detect: { checks: [check('claude', 'ok'), engines, check('git', 'ok')] },
    deps: { finishSetup: async () => ({ missing: [] }) }, routes: { '/api/setup/apply': reply({ id: 'stp_1', steps }, 202) } });
  try {
    await h.nav('roles');
    await h.click('.sg-role-tabs button[data-value="claude"]');
    assert.equal(h.state().tab, 'claude', 'Claude Code\'s tab is on screen');
    h.state().answers.work.pipelineCostLimitUsd = 7;
    await h.nav('review');
    await h.click('.sg-primary');
    h.handle.onFrame({ type: 'setup-apply', id: 'stp_1', result: { id: 'role-test.codex.deep', state: 'failed', line: 'No answer.' } });
    h.handle.onFrame({ type: 'setup-apply', id: 'stp_1', done: true, ok: false, retry: 'role-test.codex.deep' });
    await h.settle();
    assert.equal(h.step(), 'ready');
    await h.click('.sg-ready-role[data-role="deep"] .sg-pick-another');
    assert.equal(h.step(), 'roles');
    assert.equal(h.state().tab, 'codex');
    assert.equal(h.$('.sg-role-tabs button[data-value="codex"]').getAttribute('aria-pressed'), 'true');
    assert.ok(menu(h), 'the role\'s menu is open');
    assert.equal(trigger(h, 'codex', 'deep').getAttribute('aria-expanded'), 'true');
  } finally { h.close(); }
});
