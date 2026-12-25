// test/ui-settings-tabs.test.mjs — Guardrails is a Settings TAB, not a view:
// the nav entry is gone, the panes live inside [data-view="settings"] and the
// tab rides in the hash (#settings/<tab>). Plugins, Sets, Models and Providers
// left for pages of their own (test/ui-addons-pages.test.mjs).
// One app per file (test/helpers/shared-app-boot.mjs); the page loaded on a legacy address is in
// test/ui-settings-tabs-deep-link.test.mjs.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp, restoreAfter } from './helpers/shared-app-boot.mjs';
import { fieldErrorText, edit } from './helpers/feedback.mjs';
import { checkRows } from './helpers/rows.mjs';

const GSETS = [
  { id: 'permissive', name: 'Permissive', origin: 'builtin',
    settings: { honorProjectSettings: true, envScrub: false, envAllowlist: [], protectedPaths: [], deny: [] } },
  { id: 'gr_org', name: 'Org Policy', origin: null,
    settings: { honorProjectSettings: true, envScrub: true, envAllowlist: ['NPM_TOKEN'], protectedPaths: [], deny: [] } },
];

const tick = () => new Promise((r) => setTimeout(r, 0));
const ticks = async (n = 6) => { for (let i = 0; i < n; i++) await tick(); };
const click = (window, node) => node.dispatchEvent(new window.Event('click', { bubbles: true }));

const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });
const app = useSharedApp({ before, beforeEach, after }, {
  url: 'http://localhost:4319/',
  fetchHandler: (u) => {
    if (u.includes('/api/guardrails')) return ok({ guardrails: GSETS });
    if (u.includes('/api/models')) return ok({ models: [], custom: [] });
    if (u.includes('/api/plugins')) return ok({ installed: [], available: [], marketplaces: [] });
    if (u.includes('/api/settings')) return ok({ root: '/tmp/x', default: '/tmp/x' });
    // The page keeps the first list of found apps for the session: refused here, so the test about it is the first to give one.
    if (u.includes('/api/actions/launchers')) return Promise.resolve({ ok: false, status: 503, json: async () => ({}) });
    return ok({ config: { steps: {}, customModels: [] }, models: [], efforts: [], projects: 0, pipelines: 0, workspaces: 0, projects_list: [], guardrails: GSETS });
  },
});

/** The shared app, put back for a test or for one row of it. `calls` gets every URL asked from here on. */
async function boot() {
  const calls = [];
  await app.fresh({ fetchHandler: (u) => { calls.push(u); return null; } });   // null: the file's answers
  // A card keeps its unsaved edits whatever the server says: its own reset button drops the ones a test left.
  for (const [card, reset] of [['actions-settings-card', 'act-reset'], ['night-settings-card', 'nightModeReset']]) {
    if (!app.document.querySelector(`#${card} .dirty-mark:not([hidden])`)) continue;
    app.document.getElementById(reset).click();
    await ticks();
  }
  calls.length = 0;
  return { window: app.window, calls };
}

// jsdom does NOT fire hashchange on a `location.hash =` assignment.
async function go(window, hash) {
  window.location.hash = hash;
  window.dispatchEvent(new window.Event('hashchange'));
  await tick(); await tick();
}

const paneOf = (window, tab) => window.document.querySelector(`.settings-pane[data-tab="${tab}"]`);
const shown = (window, tab) => !paneOf(window, tab).classList.contains('hidden');

test('Settings route normalisation: bare #settings shows General only; #settings/guardrails opens Guardrails with the Settings nav active; #settings/general and unknown tabs normalise to bare #settings', async () => {
  await checkRows([
    { name: 'bare #settings shows General and nothing else', run: async () => {
      const { window } = await boot();
      await go(window, 'settings');
      assert.equal(window.document.querySelector('[data-view="settings"]').classList.contains('hidden'), false);
      assert.deepEqual(['general', 'guardrails', 'memory'].map((t) => shown(window, t)),
        [true, false, false]);
      assert.ok(window.document.querySelector('#settings-tabs button[data-tab="general"]').classList.contains('on'));
      assert.ok(window.document.querySelector('#settingsRoot'), 'General still owns #settingsRoot');
    } },
    { name: 'deep link #settings/guardrails opens the Guardrails tab; the nav Settings button is active', run: async () => {
      const { window } = await boot();
      await go(window, 'settings/guardrails');
      assert.equal(shown(window, 'guardrails'), true);
      assert.ok(window.document.getElementById('acct-settings').classList.contains('active'), 'the account menu\'s Settings row');
    } },
    { name: '#settings/general and an unknown tab both normalise back to bare #settings', run: async () => {
      const { window } = await boot();
      await go(window, 'settings/general');
      assert.equal(window.location.hash, '#settings');
      assert.equal(shown(window, 'general'), true);
      await go(window, 'settings/bogus');
      assert.equal(window.location.hash, '#settings');
      assert.equal(shown(window, 'general'), true);
    } },
  ]);
});

test('clicking a tab writes the hash, swaps the pane and runs that tab loader', async () => {
  const { window, calls } = await boot();
  await go(window, 'settings');
  const before = calls.filter((u) => u.includes('/api/guardrails')).length;
  click(window, window.document.querySelector('#settings-tabs button[data-tab="guardrails"]'));
  await tick(); await tick();
  assert.equal(window.location.hash, '#settings/guardrails');
  assert.equal(shown(window, 'guardrails'), true);
  assert.equal(shown(window, 'general'), false);
  assert.ok(window.document.querySelector('#settings-tabs button[data-tab="guardrails"]').classList.contains('on'));
  assert.ok(calls.filter((u) => u.includes('/api/guardrails')).length > before, 'loadGuardrailsView ran');
  assert.equal(window.document.querySelectorAll('#guardrails-list .grv-card').length, 2);
});

test('a tab switch tears down the guardrail wizard (leave-guard now fires per TAB)', async () => {
  const { window } = await boot();
  await go(window, 'settings/guardrails/gr_org');
  const modal = window.document.querySelector('#plugin-modal');
  assert.equal(modal.classList.contains('hidden'), false, 'deep link opened the wizard');
  click(window, window.document.querySelector('#settings-tabs button[data-tab="runs"]'));
  await tick(); await tick();
  assert.equal(modal.classList.contains('hidden'), true, 'stale wizard must not float over the Runs tab');
  assert.equal(shown(window, 'runs'), true);
});

test('legacy #guardrails (incl. #guardrails/<id>) redirects to its Settings tab, keeping the id', async () => {
  await checkRows([
    { name: 'legacy #guardrails redirects to its Settings tab', run: async () => {
      const { window } = await boot();
      for (const [legacy, tab] of [['guardrails', 'guardrails']]) {
        await go(window, legacy);
        assert.equal(window.location.hash, `#settings/${tab}`, `#${legacy} should redirect`);
        assert.equal(shown(window, tab), true);
        assert.equal(window.document.querySelector('[data-view="settings"]').classList.contains('hidden'), false);
      }
    } },
    { name: 'legacy #guardrails/<id> keeps the id and opens the wizard', run: async () => {
      const { window } = await boot();
      await go(window, 'guardrails/gr_org');
      assert.equal(window.location.hash, '#settings/guardrails/gr_org');
      assert.equal(window.document.querySelector('#plugin-modal').classList.contains('hidden'), false);
    } },
  ]);
});

test('opening Runs or Chat loads the settings payload', async () => {
  for (const tab of ['runs', 'ask']) {
    const { window, calls } = await boot();
    await go(window, `settings/${tab}`);
    await tick(); await tick();
    assert.equal(shown(window, tab), true, `${tab} pane shown`);
    assert.equal(window.location.hash, `#settings/${tab}`);
    assert.ok(calls.some((u) => u.includes('/api/settings')), `${tab} fetched /api/settings`);
  }
});

test('Editor / Terminal: the dropdown (Browse… first, then the found apps) fills the command, the ⓘ shows the server OS examples, Try and a save warning land on the field', async () => {
  const { window } = await boot();
  const base = globalThis.fetch;
  let tryAnswer = { ok: true, status: 200, json: async () => ({ ok: true }) };
  let browseAnswer = { status: 'picked', path: 'C:\\Users\\ada\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe', label: 'Code', line: '"C:\\Users\\ada\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe" {folder}' };
  const tries = [];
  globalThis.fetch = window.fetch = (u, opts) => {
    const s = String(u);
    if (s.includes('/api/actions/launchers/try')) { tries.push(JSON.parse(opts.body)); return Promise.resolve(tryAnswer); }
    if (s.includes('/api/actions/launchers/browse')) return Promise.resolve({ ok: true, status: 200, json: async () => browseAnswer });
    if (s.includes('/api/actions/launchers')) {
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ platform: 'win32',
        editor: [{ label: 'VS Code', line: '"C:\\Users\\ada\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe" {folder}' }], terminal: [],
        examples: { editor: ['code {folder}', '"C:\\Program Files\\Microsoft VS Code\\Code.exe" --new-window {folder}'], terminal: ['wt -d {folder}'] },
        detected: { editor: null, terminal: 'Command Prompt' }, browse: true }) });
    }
    if (s.includes('/api/settings')) {
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ root: '/tmp/x', default: '/tmp/x',
        actions: { keep: 'never', editor: '', terminal: '' }, actionsDetected: { editor: null, terminal: 'Command Prompt' },
        actionsWarnings: { terminal: 'wtt was not found on this machine. It is saved anyway; use Try to check it.' } }) });
    }
    return base(u, opts);
  };
  await go(window, 'settings/runs');
  for (let i = 0; i < 4; i++) await tick();
  const doc = window.document;
  const sel = doc.getElementById('act-editor-choose');
  const opts = [...sel.querySelectorAll('option')];
  assert.equal(opts[0].hidden, true, 'the closed dropdown reads Browse… through a hidden placeholder');
  assert.equal(opts[0].textContent, 'Browse…');
  assert.deepEqual(opts.slice(1).map((o) => o.textContent), ['Browse…', 'VS Code'], 'Browse… first, then what was found');
  assert.equal(sel.querySelector('optgroup').label, 'Found on this machine');
  assert.equal(doc.getElementById('act-terminal-choose').querySelector('optgroup').label, 'No terminal found on this machine');
  const tip = doc.getElementById('act-editor-tip');
  assert.match(tip.textContent, /Examples on Windows:/);
  assert.deepEqual([...tip.querySelectorAll('code')].map((c) => c.textContent), ['code {folder}', '"C:\\Program Files\\Microsoft VS Code\\Code.exe" --new-window {folder}']);
  assert.equal(doc.getElementById('act-terminal-note').textContent, 'wtt was not found on this machine. It is saved anyway; use Try to check it.');
  assert.ok(doc.getElementById('act-terminal-note').classList.contains('warn'));

  const input = doc.getElementById('act-editor');
  const pick = async (value) => { sel.value = value; sel.dispatchEvent(new window.Event('change', { bubbles: true })); for (let i = 0; i < 4; i++) await tick(); };
  // A found app fills its command line; the dropdown goes back to its label.
  await pick(opts[2].value);
  assert.equal(input.value, '"C:\\Users\\ada\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe" {folder}');
  assert.equal(sel.value, '');
  assert.equal(doc.getElementById('act-editor-note').textContent, 'Picked VS Code. Try checks that it opens a folder; Save keeps it.');
  // Browse… opens the system picker; its pick comes back as a command line.
  input.value = '';
  await pick('__browse__');
  assert.equal(input.value, '"C:\\Users\\ada\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe" {folder}');
  assert.equal(doc.getElementById('act-editor-note').textContent, 'Picked Code. Try checks that it opens a folder; Save keeps it.');
  browseAnswer = { status: 'unsupported' };
  await pick('__browse__');
  assert.equal(doc.getElementById('act-editor-note').textContent, 'No app picker can open on this machine. Pick a found app or type the command.');


  doc.getElementById('act-editor-try').click();
  for (let i = 0; i < 4; i++) await tick();
  assert.deepEqual(tries[0], { kind: 'editor', line: input.value });
  const note = doc.getElementById('act-editor-note');
  assert.equal(note.textContent, 'It opened your home folder as a test. Save to keep it.');
  assert.ok(note.classList.contains('ok'));

  tryAnswer = { ok: false, status: 409, json: async () => ({ error: "'zedd' is not recognized as an internal or external command", code: 'LAUNCH_FAILED' }) };
  doc.getElementById('act-editor-try').click();
  for (let i = 0; i < 4; i++) await tick();
  assert.equal(note.textContent, "It did not open: 'zedd' is not recognized as an internal or external command");
  assert.ok(note.classList.contains('err'));
  input.value = 'code {folder}';
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.ok(!note.classList.contains('err'), 'editing clears the Try result');
});

// #555 D8: a failed Settings GET used to land in the Root folders card, which
// Simple mode hides. It now shows above the tabs, outside every level-gated card.
test('#555 D8: a failed /api/settings load shows above the tabs, outside every card', async () => {
  const { window } = await boot();
  const base = globalThis.fetch;
  globalThis.fetch = window.fetch = (u, opts) => (String(u).includes('/api/settings')
    ? Promise.resolve({ ok: false, status: 500, json: async () => ({ error: 'disk full' }) })
    : base(u, opts));
  await go(window, 'settings');
  await tick(); await tick();
  const msg = window.document.getElementById('settingsLoadMsg');
  assert.equal(msg.hidden, false, 'the load error is visible');
  assert.equal(msg.textContent, 'Could not load settings: disk full');
  assert.equal(msg.closest('[data-min-level]'), null, 'no UI level hides it');
  assert.equal(msg.closest('.settings-card'), null, 'it is not inside a settings card');
});

// ── #555: Settings cards report on the button, the field or the card ────────
// Wrap the boot's fetch: record POST /api/settings bodies and answer them with `answer(body)`.
function recordSettingsPosts(window, answer = null) {
  const posts = [];
  const base = globalThis.fetch;
  globalThis.fetch = window.fetch = (u, opts = {}) => {
    if (String(u).includes('/api/settings') && (opts.method || 'GET').toUpperCase() === 'POST') {
      const body = JSON.parse(opts.body);
      posts.push(body);
      if (answer) return Promise.resolve(answer(body));
    }
    return base(u, opts);
  };
  return posts;
}

test('#555 Actions: a low port above the high port flags both ports and posts nothing; a server error on the shared range lands on both', async () => {
  await checkRows([
    { name: '#555 Actions: a low port above the high port flags both ports with one message and posts nothing', run: async () => {
      const { window } = await boot();
      const posts = recordSettingsPosts(window);
      await go(window, 'settings/runs');
      await ticks();
      const doc = window.document;
      const low = doc.getElementById('act-port-low');
      const high = doc.getElementById('act-port-high');
      assert.equal(low.getAttribute('aria-label'), 'Low port');
      assert.equal(doc.getElementById('act-save').disabled, true, 'clean card: Save waits for a change');
      edit(window, low, '5000');
      edit(window, high, '4000');
      doc.getElementById('act-save').click();
      await ticks();
      assert.equal(posts.length, 0, 'nothing reaches the server');
      const msg = 'The low port can’t be higher than the high port.';
      assert.equal(fieldErrorText(low), msg);
      assert.equal(fieldErrorText(high), msg);
      assert.equal(doc.querySelectorAll('#actions-settings-card .field-error').length, 1, 'one message for the pair');
      assert.equal(low.getAttribute('aria-invalid'), 'true');
      assert.equal(high.getAttribute('aria-invalid'), 'true');
      assert.equal(doc.getElementById('actSettingsMsg'), null, 'no grey status line');
    } },
    { name: '#555 Actions: a server error on the shared port range lands on both ports', run: async () => {
      const { window } = await boot();
      const posts = recordSettingsPosts(window, () => ({ ok: false, status: 400,
        json: async () => ({ error: 'The port range must hold at least 10 ports.', field: 'actions.portRange' }) }));
      await go(window, 'settings/runs');
      await ticks();
      const doc = window.document;
      edit(window, doc.getElementById('act-port-low'), '4400');
      edit(window, doc.getElementById('act-port-high'), '4401');
      doc.getElementById('act-save').click();
      await ticks();
      assert.equal(posts.length, 1);
      assert.equal(fieldErrorText(doc.getElementById('act-port-low')), 'The port range must hold at least 10 ports.');
      assert.equal(fieldErrorText(doc.getElementById('act-port-high')), 'The port range must hold at least 10 ports.');
    } },
  ]);
});

test('Actions › Preview ports: All local ports by default, posted on Save, cleared by Reset; locked to the range on a hosted Worca', async () => {
  // The page keeps the select as the row before left it: on the file's own answers it goes back to the default first,
  // so what a row reads is what its server said.
  const defaultFirst = async (window) => {
    await go(window, 'settings/runs');
    await ticks();
    assert.equal(window.document.getElementById('act-preview-ports').value, 'all');
    await go(window, 'new');
  };
  await checkRows([
    { name: 'local: the default is All local ports and Save posts the pick', run: async () => {
      const { window } = await boot();
      const posts = recordSettingsPosts(window);
      await go(window, 'settings/runs');
      await ticks();
      const doc = window.document;
      const sel = doc.getElementById('act-preview-ports');
      assert.deepEqual([...sel.options].map((o) => [o.value, o.textContent]), [['all', 'All local ports'], ['range', 'Actions range only']]);
      assert.equal(sel.value, 'all');
      assert.equal(sel.disabled, false);
      sel.value = 'range';
      sel.dispatchEvent(new window.Event('change', { bubbles: true }));
      doc.getElementById('act-save').click();
      await ticks();
      assert.equal(posts.at(-1).actions.previewPorts, 'range');
      doc.getElementById('act-reset').click();
      await ticks();
      assert.equal(posts.at(-1).actions.previewPorts, null, 'Reset clears it back to the default');
    } },
    { name: 'local: a stored Actions range only paints selected and enabled', run: async () => {
      const { window } = await boot();
      await defaultFirst(window);
      const base = globalThis.fetch;
      globalThis.fetch = window.fetch = (u, opts = {}) => (String(u).includes('/api/settings') && (opts.method || 'GET').toUpperCase() === 'GET'
        ? Promise.resolve({ ok: true, status: 200, json: async () => ({ root: '/tmp/x', default: '/tmp/x',
          actions: { keep: 'never', portLow: 4400, portHigh: 4499, editor: '', terminal: '', maxCheckouts: null, previewPorts: 'range' },
          actionsGate: { remote: false, enabled: true, previewPorts: 'range', previewPortsLocked: false } }) })
        : base(u, opts));
      const sel = window.document.getElementById('act-preview-ports');
      await go(window, 'settings/runs');
      await ticks();
      assert.equal(sel.value, 'range');
      assert.equal(sel.disabled, false);
      assert.equal(window.document.getElementById('act-preview-ports-note').textContent, '');
    } },
    { name: 'hosted: the select shows Actions range only, disabled, says why, and Save never sends it', run: async () => {
      const { window } = await boot();
      await defaultFirst(window);
      const base = globalThis.fetch;
      globalThis.fetch = window.fetch = (u, opts = {}) => (String(u).includes('/api/settings') && (opts.method || 'GET').toUpperCase() === 'GET'
        ? Promise.resolve({ ok: true, status: 200, json: async () => ({ root: '/tmp/x', default: '/tmp/x',
          actions: { keep: 'never', portLow: 4400, portHigh: 4499, editor: '', terminal: '', maxCheckouts: null, previewPorts: 'all' },
          actionsGate: { remote: true, enabled: true, previewPorts: 'range', previewPortsLocked: true } }) })
        : base(u, opts));
      const posts = recordSettingsPosts(window);
      const doc = window.document;
      const sel = doc.getElementById('act-preview-ports');
      await go(window, 'settings/runs');
      await ticks();
      assert.equal(sel.value, 'range');
      assert.equal(sel.disabled, true);
      assert.equal(doc.getElementById('act-preview-ports-note').textContent, 'This hosted Worca previews only the Actions range and running Actions.');
      edit(window, doc.getElementById('act-max'), '5');
      doc.getElementById('act-save').click();
      await ticks();
      assert.equal(posts.length, 1);
      assert.equal('previewPorts' in posts[0].actions, false, 'a locked choice is never posted');
    } },
  ]);
});

test('#555 Away: unsaved edits stay dirty when another card\'s save fires settings-changed', async () => {
  const { window } = await boot();
  await go(window, 'settings/runs');
  await ticks();
  const doc = window.document;
  const save = doc.getElementById('nightModeSave');
  assert.equal(save.disabled, true);
  const num = doc.querySelector('#night-mode-host [data-field="maxDecisions"]');
  edit(window, num, '12');
  assert.equal(save.disabled, false);
  app.recv({ type: 'settings-changed' });
  await ticks(10);
  assert.equal(doc.querySelector('#night-mode-host [data-field="maxDecisions"]').value, '12', 'the edit survived the repaint');
  assert.equal(save.disabled, false, 'Save stays enabled');
  assert.equal(doc.querySelector('#night-settings-card .dirty-mark').hidden, false, 'the marker stays');
});

test('#555 Away: a server field nightMode.maxDecisions lands on the data-field input', async () => {
  const { window } = await boot();
  recordSettingsPosts(window, () => ({ ok: false, status: 400,
    json: async () => ({ error: '“Answer limit” must be a whole number from 1 to 500.', field: 'nightMode.maxDecisions' }) }));
  await go(window, 'settings/runs');
  await ticks();
  const doc = window.document;
  const num = doc.querySelector('#night-mode-host [data-field="maxDecisions"]');
  edit(window, num, '7');
  doc.getElementById('nightModeSave').click();
  await ticks();
  assert.equal(num.getAttribute('aria-invalid'), 'true');
  assert.equal(fieldErrorText(num), '“Answer limit” must be a whole number from 1 to 500.');
  assert.equal(doc.getElementById('nightModeMsg'), null, 'no grey status line');
});

test('Settings › Tags: its own tab at every level', async () => {
  await checkRows([
    { name: '#settings/tags shows the Tags pane and nothing else', run: async () => {
      const { window } = await boot();
      await go(window, 'settings/tags');
      assert.equal(shown(window, 'tags'), true);
      assert.equal(shown(window, 'general'), false);
      assert.equal(window.document.querySelector('#settings-tabs button[data-tab="tags"]').getAttribute('aria-pressed'), 'true');
    } },
    { name: 'the chip is a Simple-level tab with no flag gate; neither is the pane', run: async () => {
      const { window } = await boot();
      const chip = window.document.querySelector('#settings-tabs button[data-tab="tags"]');
      assert.equal(chip.dataset.minLevel, 'simple');
      assert.equal(chip.dataset.flag, undefined);
      assert.equal(chip.previousElementSibling.dataset.tab, 'presets', 'after Runs and Presets, with what shapes a run');
      assert.equal(paneOf(window, 'tags').dataset.flag, undefined);
      assert.equal(window.document.getElementById('tag-dims-settings-card').dataset.minLevel, 'simple');
      assert.equal(paneOf(window, 'runs').querySelector('#tag-dims-settings-card'), null, 'the card left the Runs pane');
    } },
  ]);
});

// ── Settings sidebar: the tab strip stands as a left column (CSS), each tab has an icon, and General and Runs
// list their cards as links under the open tab. Same tabs, same routes, same mode and Labs gates.
test('Settings sidebar: tabs keep their order, labels and gates, each with one icon; General and Runs list their cards as links', async (t) => {
  const { SETTING_ENTRIES, UNLISTED_CARDS } = await import('../ui/public/settings-index.mjs');
  const entry = new Map(SETTING_ENTRIES.filter((e) => e.type === 'card').map((e) => [e.id.slice(5), e]));
  const subLinks = (window) => [...window.document.querySelectorAll('#settings-tabs .settings-sub a')];
  await checkRows([
    { name: 'nine tabs ordered by meaning (you, runs, chat and agents, Labs last), the label is the only text, one decorative icon each', run: async () => {
      const { window } = await boot();
      const tabs = [...window.document.querySelectorAll('#settings-tabs button[data-tab]')];
      assert.deepEqual(tabs.map((b) => [b.dataset.tab, b.dataset.minLevel, b.dataset.flag || '']), [
        ['general', 'simple', ''], ['runs', 'simple', ''], ['presets', 'advanced', ''], ['tags', 'simple', ''],
        ['automations', 'advanced', ''], ['ask', 'advanced', ''], ['guardrails', 'advanced', ''],
        ['memory', 'advanced', ''], ['experimental', 'simple', ''],
      ]);
      for (const b of tabs) {
        const icons = b.querySelectorAll(':scope > svg');
        assert.equal(icons.length, 1, `${b.dataset.tab} has one icon`);
        assert.equal(icons[0].getAttribute('aria-hidden'), 'true');
        assert.equal(icons[0].getAttribute('stroke'), 'currentColor', 'one icon set for both themes');
      }
      assert.deepEqual(tabs.filter((b) => b.dataset.tab !== 'automations').map((b) => b.textContent),
        ['General', 'Runs', 'Presets', 'Tags', 'Chat', 'Guardrails', 'Memory', 'Labs']);
    } },
    ...['general', 'runs'].map((tab) => ({ name: `${tab}: one link per listed card, in pane order, right under its tab`, run: async () => {
      const { window } = await boot();
      await go(window, tab === 'general' ? 'settings' : `settings/${tab}`);
      const sub = window.document.querySelector('#settings-tabs .settings-sub');
      assert.equal(sub.previousElementSibling.dataset.tab, tab);
      const cards = [...paneOf(window, tab).querySelectorAll(':scope > .settings-card')].filter((c) => !UNLISTED_CARDS.includes(c.id));
      const links = subLinks(window);
      assert.deepEqual(links.map((a) => a.dataset.card), cards.map((c) => c.id));
      for (const [i, a] of links.entries()) {
        const e = entry.get(a.dataset.card);
        assert.equal(a.getAttribute('href'), e.href, 'the address the top bar search uses');
        assert.equal(a.textContent, e.title, 'the name the top bar search uses');
        assert.equal(a.title, e.title);
        assert.equal(a.dataset.minLevel, cards[i].dataset.minLevel, 'hidden by the same mode rule as its card');
        assert.equal(a.dataset.flag, cards[i].dataset.flag, 'hidden by the same Labs rule as its card');
        assert.equal('needsGit' in a.dataset, 'needsGit' in cards[i].dataset, 'hidden without git like its card');
      }
    } })),
    { name: 'a tab with one or two cards lists none; leaving Runs removes its list', run: async () => {
      const { window } = await boot();
      await go(window, 'settings/runs');
      assert.ok(subLinks(window).length > 0);
      await go(window, 'settings/tags');
      assert.equal(window.document.querySelector('#settings-tabs .settings-sub'), null);
      assert.equal(window.document.querySelector('#settings-tabs button[data-tab="runs"]').nextElementSibling.dataset.tab, 'presets');
    } },
    { name: 'a narrow strip brings the open tab into view and says which sides hide more tabs', run: async () => {
      const { window } = await boot();
      const strip = window.document.getElementById('settings-tabs');
      for (const k of ['scrollWidth', 'clientWidth']) restoreAfter(t, strip, k);
      const size = (o) => { for (const [k, v] of Object.entries(o)) Object.defineProperty(strip, k, { value: v, configurable: true }); };
      const memory = strip.querySelector('button[data-tab="memory"]');
      for (const [k, value] of [['offsetLeft', 600], ['offsetWidth', 100]]) {
        restoreAfter(t, memory, k);
        Object.defineProperty(memory, k, { value, configurable: true });
      }
      size({ scrollWidth: 800, clientWidth: 400 });
      await go(window, 'settings/memory');
      assert.equal(strip.scrollLeft, 450, 'the open tab is centred in the strip');
      assert.equal(strip.dataset.more, 'left', 'at the right end only the left side hides tabs');
      strip.scrollLeft = 100;
      strip.dispatchEvent(new window.Event('scroll'));
      assert.equal(strip.dataset.more, 'left right');
      strip.scrollLeft = 0;
      strip.dispatchEvent(new window.Event('scroll'));
      assert.equal(strip.dataset.more, 'right');
      size({ scrollWidth: 400, clientWidth: 400 });
      window.dispatchEvent(new window.Event('resize'));
      assert.equal(strip.dataset.more, '', 'everything fits: no hint');
    } },
    { name: 'a card link opens its card: the hash, the pane and the highlight', run: async () => {
      const { window } = await boot();
      await go(window, 'settings/runs');
      const a = subLinks(window).find((x) => x.dataset.card === 'pr-settings-card');
      await go(window, a.getAttribute('href').slice(1));
      await ticks();
      assert.equal(shown(window, 'runs'), true);
      assert.ok(window.document.getElementById('pr-settings-card').classList.contains('is-found'));
      assert.equal(subLinks(window).length > 0, true, 'the list is still there after the landing');
    } },
    { name: 'a link shows its card before the page has read anything; its first field gets the focus, and the card its highlight, once the values are in', run: async () => {
      const { window } = await boot();
      let answer;
      const read = new Promise((r) => { answer = r; });
      await app.fresh({ fetchHandler: (u) => (u.includes('/api/settings') ? read.then(() => ok({ root: '/tmp/x', default: '/tmp/x' })) : null) });
      const card = window.document.getElementById('budget-settings-card');
      let shows = 0;
      card.scrollIntoView = () => { shows += 1; };
      window.location.hash = 'settings/runs/budget-settings-card';   // one route, as in a browser (go() makes two)
      await ticks();
      assert.equal(shows, 1);
      assert.equal(card.contains(window.document.activeElement), false, 'nobody types over a value that is still to come');
      assert.equal(card.classList.contains('is-found'), false);
      answer();
      await ticks();
      assert.equal(window.document.activeElement, card.querySelector('input'));
      assert.ok(card.classList.contains('is-found'));
    } },
    { name: 'picking the link that is already open lands on its card again; a modifier click leaves the page alone', run: async () => {
      const { window } = await boot();
      await go(window, 'settings/runs/pr-settings-card');
      await ticks();
      const card = window.document.getElementById('pr-settings-card');
      const a = subLinks(window).find((x) => x.dataset.card === 'pr-settings-card');
      const click = (o = {}) => { a.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, ...o })); return ticks(); };
      for (const o of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
        card.classList.remove('is-found');
        await click(o);
        assert.equal(card.classList.contains('is-found'), false, `${JSON.stringify(o)} does not land here`);
      }
      await click();
      assert.equal(card.classList.contains('is-found'), true, 'a plain click lands on the card again');
      assert.equal(window.location.hash, '#settings/runs/pr-settings-card');
    } },
  ]);
});
