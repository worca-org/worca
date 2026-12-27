import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { waitFor } from './helpers/wait.mjs';
import { checkRows } from './helpers/rows.mjs';
import { backdropClick, dragOut } from './helpers/popups.mjs';

const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async (n = 6) => { for (let i = 0; i < n; i++) await tick(); };
const until = async (fn, ms = 3000) => {
  const t0 = Date.now();
  for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) return fn(); await new Promise((r) => setTimeout(r, 20)); }
};
const click = (window, node) => node.dispatchEvent(new window.Event('click', { bubbles: true, cancelable: true }));

const STEPS = ['claude', 'project', 'run', 'ask', 'realRun', 'workflows', 'workspace', 'teamMetrics', 'teamPolicy'];
const status = (done = [], flags = {}) => ({
  steps: Object.fromEntries(STEPS.map((id) => [id, done.includes(id)])),
  done: done.length, total: 9, claude: { bin: 'claude', hint: null }, hidden: false, welcomeSeen: false, setupFinished: true, ...flags,
});

const json = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });
const refuse = (error) => Promise.resolve({ ok: false, status: 500, json: async () => ({ error }) });
const authOf = (setup) => (setup?.finding?.state === 'signin' ? 'signed-out' : setup?.ready ? 'signed-in' : undefined);
const onboardingAnswer = (ob, url) => {
  if (!ob.current.claude || !(ob.setupCalls.length > 0 || url.includes('recheck'))) return ob.current;
  const auth = ob.auth ?? authOf(ob.setup);
  return auth === undefined ? ob.current : { ...ob.current, claude: { ...ob.current.claude, auth } };
};
const server = (ob, { projects = [], level = null, settingsError = null } = {}) => (url, init) => {
  const post = init.method === 'POST';
  if (url.includes('/api/engines/claude/setup')) {
    ob.setupCalls.push(`${init.method} ${url}`);
    if (ob.hold) return ob.hold.then(() => json(ob.setup));
    if (ob.fail) return refuse(ob.fail);
    if (ob.down) return Promise.reject(new TypeError(ob.down));
    return json(ob.setup);
  }
  if (url.includes('/api/onboarding')) {
    if (post) {
      const { guidesReset, ...b } = JSON.parse(init.body);
      ob.posts.push(guidesReset ? { guidesReset, ...b } : b);
      ob.current = { ...ob.current, ...b, ...(guidesReset ? { guidesSeen: {}, workspaceGuideSeen: false } : {}) };
      return json(ob.current);
    }
    ob.gets += 1;
    if (ob.down) return Promise.reject(new TypeError(ob.down));
    const answer = () => (ob.fail ? refuse(ob.fail) : json(onboardingAnswer(ob, url)));
    return ob.hold ? ob.hold.then(answer) : answer();
  }
  if (settingsError && post && url.includes('/api/settings')) return refuse(settingsError);
  if (level && !post && url.includes('/api/settings')) return json({ uiLevel: level });
  if (url.includes('/api/projects')) return json({ projects });
  return json({ config: { steps: {}, customModels: [] }, models: [], efforts: [], pipelines: 0, projects: 0, workspaces: 0 });
};
const SETUP_READY = { name: 'claude', bin: 'claude', installed: true, ready: true, reason: null, finding: null, uses: [], shell: null };
const SETUP_SIGNED_OUT = { ...SETUP_READY, ready: false, finding: { engine: 'claude', state: 'signin', reason: 'signed-out' } };
const SETUP_MISSING = { ...SETUP_READY, installed: false, ready: false, finding: { engine: 'claude', state: 'missing', reason: 'not-found' } };
const onboardingOf = (current) => ({ current, posts: [], gets: 0, hold: null, fail: null, down: null, setup: SETUP_READY, setupCalls: [], auth: null });

const app = useSharedApp({ before, beforeEach, after }, { fetchHandler: server(onboardingOf(status([], { welcomeSeen: true }))) });

function tidy() {
  const { window, document: doc } = app;
  doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
  if (doc.getElementById('mock-switch').getAttribute('aria-checked') === 'true') click(window, doc.getElementById('mock-switch'));
  doc.getElementById('prompt').value = '';
  if (!doc.getElementById('acct-menu').hidden) click(window, doc.getElementById('side-acct'));
  for (const id of ['confirm-cancel', 'engine-setup-close', 'mode-done']) {
    const btn = doc.getElementById(id);
    if (btn && !btn.closest('.viewer-modal')?.classList.contains('hidden')) click(window, btn);
  }
}

let projectsShown = [];
async function boot({ onboarding, projects = [], level = null, settingsError = null }) {
  tidy();
  const ob = onboardingOf(onboarding);
  await app.fresh({ level, fetchHandler: server(ob, { projects, level, settingsError }) });
  if (projects.length || projectsShown.length) { projectsShown = projects; app.recv({ type: 'projects-changed' }); }
  if (level) app.recv({ type: 'settings-changed' });
  app.recv({ type: 'onboarding-changed' });
  await waitFor(() => ob.gets > 0);
  await settle();
  return { window: app.window, doc: app.document, posts: ob.posts, ob };
}

test('Hide posts {hidden:true} and removes the pill (the page stays); Settings › Show again posts {hidden:false} and opens the page', async () => {
  const { doc, window, posts } = await boot({ onboarding: status(['claude'], { welcomeSeen: true }) });
  click(window, doc.querySelector('.gs-pill'));
  await settle();
  click(window, doc.querySelector('#getting-started-host .gs-hide'));
  await settle();
  assert.deepEqual(posts, [{ hidden: true }]);
  assert.equal(doc.getElementById('getting-started-host').hidden, false, 'this page IS the checklist');
  assert.equal(doc.querySelector('#getting-started-host .gs-hide').textContent, 'Show in sidebar');
  assert.equal(doc.querySelector('.gs-pill-host').hidden, true);

  window.location.hash = 'settings';
  window.dispatchEvent(new window.Event('hashchange'));
  await settle();
  const btn = doc.getElementById('gsShowAgain');
  assert.equal(btn.textContent, 'Show again');
  assert.match(doc.getElementById('gsSettingsMsg').textContent, /^Hidden from the sidebar · 1 of 9 done/);
  click(window, btn);
  await settle();
  assert.deepEqual(posts, [{ hidden: true }, { guidesReset: true, hidden: false }]);
  assert.equal(doc.querySelector('.view[data-view="getting-started"]').classList.contains('hidden'), false, 'opens the page');
  assert.equal(doc.getElementById('getting-started-host').hidden, false, 'shelf painted');
  assert.equal(doc.querySelector('.gs-pill-host').hidden, false);
  assert.equal(doc.getElementById('welcome-modal').classList.contains('hidden'), true, 'ONLY the checklist returns — the welcome stays seen');
});

test('Settings › Show again posts only {guidesReset:true} when the checklist is not hidden — "Open checklist" resets the explainers too', async () => {
  const { doc, window, posts } = await boot({ onboarding: status(['claude'], { welcomeSeen: true, hidden: false }) });
  window.location.hash = 'settings';
  window.dispatchEvent(new window.Event('hashchange'));
  await settle();
  const btn = doc.getElementById('gsShowAgain');
  assert.equal(btn.textContent, 'Open checklist');
  click(window, btn);
  await settle();
  assert.deepEqual(posts, [{ guidesReset: true }], 'no hidden key when nothing was hidden');
  assert.equal(doc.querySelector('.view[data-view="getting-started"]').classList.contains('hidden'), false, 'opens the page');
});

test('Settings › Show again brings every How it works mark back, Workspaces included', async () => {
  const seen = { chat: true, runs: true, stats: true, workspaces: true };
  const { doc, window, posts } = await boot({ onboarding: status(['claude'], { welcomeSeen: true, hidden: true, guidesSeen: seen, workspaceGuideSeen: true }) });
  const markOf = (id) => doc.getElementById(id)?.dataset.new;
  const runsMark = () => doc.querySelector('[data-howto-slot="runs"] > .page-howto')?.dataset.new;
  window.location.hash = 'runs';
  window.dispatchEvent(new window.Event('hashchange'));
  await settle();
  assert.equal(runsMark(), 'false', 'precondition: Runs is seen');
  window.location.hash = 'workspaces';
  window.dispatchEvent(new window.Event('hashchange'));
  await settle();
  assert.equal(markOf('ws-howto-btn'), 'false', 'precondition: Workspaces is seen');
  window.location.hash = 'settings';
  window.dispatchEvent(new window.Event('hashchange'));
  await settle();
  assert.match(doc.querySelector('#getting-started-card .gs-settings-text').textContent, /How it works/, 'the card says it brings the marks back');
  click(window, doc.getElementById('gsShowAgain'));
  await settle();
  assert.deepEqual(posts, [{ guidesReset: true, hidden: false }]);
  assert.equal(markOf('ws-howto-btn'), 'true', 'Workspaces mark is back');
  window.location.hash = 'runs';
  window.dispatchEvent(new window.Event('hashchange'));
  await settle();
  assert.equal(runsMark(), 'true', 'Runs mark is back');
});

test('Connect Claude Code reads its setup route on open: a page that loaded while signed out does not keep saying so', async () => {
  const signedOut = status([], { welcomeSeen: true, claude: { bin: 'claude', hint: null, auth: 'signed-out' } });
  const { doc, window, ob } = await boot({ onboarding: signedOut });
  ob.setup = SETUP_READY;
  click(window, doc.querySelector('.gs-pill'));
  await settle();
  click(window, doc.querySelector('.gs-tile[data-step="claude"]'));
  await settle();
  assert.deepEqual(ob.setupCalls, ['GET /api/engines/claude/setup']);
  assert.deepEqual([doc.getElementById('engine-setup-state').className, doc.getElementById('engine-setup-state').textContent], ['mdl-st ok', 'Ready']);
  assert.match(doc.getElementById('engine-setup-guide').textContent, /`?claude`? is installed and signed in\./);
});

test('Connect Claude Code › Check again: busy while it asks, one POST for two presses, a line every time, the error when it fails', async () => {
  const { doc, window, ob } = await boot({ onboarding: status([], { welcomeSeen: true, claude: { bin: 'claude', hint: null, auth: 'signed-out' } }) });
  ob.setup = SETUP_SIGNED_OUT;
  click(window, doc.querySelector('.gs-pill'));
  await settle();
  click(window, doc.querySelector('.gs-tile[data-step="claude"]'));
  await settle();
  const btn = doc.getElementById('engine-setup-check');
  const checked = () => doc.querySelector('#engine-setup-status .ob-setup-checked')?.textContent;
  assert.equal(doc.getElementById('engine-setup-state').textContent, 'Not signed in');
  assert.equal(checked(), undefined, 'the check on open leaves no "Checked just now" line');
  let release; ob.hold = new Promise((r) => { release = r; });
  click(window, btn);
  await settle();
  assert.equal(btn.textContent, 'Checking…');
  assert.equal(btn.disabled, true, 'busy while it asks');
  click(window, btn);
  ob.hold = null; release();
  await settle();
  assert.deepEqual(ob.setupCalls, ['GET /api/engines/claude/setup', 'POST /api/engines/claude/setup'], 'one POST for the two presses');
  assert.equal(btn.textContent, 'Check again');
  assert.equal(btn.disabled, false);
  assert.equal(checked(), 'Checked just now: still not signed in.');
  ob.fail = 'probe exploded';
  click(window, btn);
  await settle();
  assert.equal(checked(), "Couldn't check just now: probe exploded");
  assert.equal(btn.disabled, false, 'usable again after a failure');
  ob.fail = null;
  ob.down = 'Failed to fetch';
  click(window, btn);
  await settle();
  assert.equal(checked(), "Couldn't check just now: Worca's server could not be reached. Once the connection is back, check what was changed before you try again.");
  ob.down = null;
  ob.setup = SETUP_MISSING;
  click(window, btn);
  await settle();
  assert.equal(doc.getElementById('engine-setup-state').textContent, 'Not found');
  assert.equal(checked(), 'Checked just now: still not found.');
  ob.setup = SETUP_READY;
  const before = ob.gets;
  click(window, btn);
  await settle();
  assert.equal(doc.getElementById('engine-setup-state').textContent, 'Ready');
  assert.equal(checked(), 'Checked just now: ready.');
  assert.ok(ob.gets > before, 'a Claude POST repaints Getting started with a plain GET');
  assert.ok(!ob.setupCalls.some((c) => c.includes('recheck')));
  click(window, doc.getElementById('engine-setup-close'));
  click(window, doc.querySelector('.gs-tile[data-step="claude"]'));
  await settle();
  assert.equal(checked(), undefined, 'opened again: no stale "Checked just now" line');
});

test('Connect Claude Code › Check again shows the answer of its own check, whatever the onboarding answer says', async () => {
  const { doc, window, ob } = await boot({ onboarding: status([], { welcomeSeen: true, claude: { bin: 'claude', hint: null, auth: 'signed-out' } }) });
  ob.setup = SETUP_SIGNED_OUT;
  click(window, doc.querySelector('.gs-pill'));
  await settle();
  click(window, doc.querySelector('.gs-tile[data-step="claude"]'));
  await settle();
  const state = () => doc.getElementById('engine-setup-state').textContent;
  const checked = () => doc.querySelector('#engine-setup-status .ob-setup-checked')?.textContent;
  assert.equal(state(), 'Not signed in');
  ob.setup = SETUP_READY;
  ob.auth = 'signed-out';
  click(window, doc.getElementById('engine-setup-check'));
  await settle();
  assert.equal(state(), 'Ready');
  assert.equal(checked(), 'Checked just now: ready.');
  ob.setup = SETUP_SIGNED_OUT;
  ob.auth = 'signed-in';
  click(window, doc.getElementById('engine-setup-check'));
  await settle();
  assert.equal(state(), 'Not signed in');
});

test('F12: a done Connect a model tile opens the dialog and it says Ready; a Check again with no finding drops the closed-notice key', async () => {
  const { doc, window, ob } = await boot({ onboarding: status(['claude'], { welcomeSeen: true }) });
  window.localStorage.setItem('worca-cc.cliNoticeClosed', 'claude:var-no-file:WORCA_CLAUDE_BIN');
  click(window, doc.querySelector('.gs-pill'));
  await settle();
  click(window, doc.querySelector('.gs-tile[data-step="claude"]'));
  await settle();
  assert.equal(doc.getElementById('engine-setup-state').textContent, 'Ready');
  assert.equal(ob.setupCalls.filter((c) => c.startsWith('POST')).length, 0, 'opening never posts');
  assert.equal(window.localStorage.getItem('worca-cc.cliNoticeClosed'), 'claude:var-no-file:WORCA_CLAUDE_BIN');
  click(window, doc.getElementById('engine-setup-check'));
  await settle();
  assert.equal(window.localStorage.getItem('worca-cc.cliNoticeClosed'), null);
});

test('a tile guide: "Connect Claude Code" opens the setup dialog; "Chat" rings the sidebar Chat row, then the composer; nav hops survive navigation', async () => {
  const { doc, window } = await boot({ onboarding: status([], { welcomeSeen: true }) });
  click(window, doc.querySelector('.gs-pill'));
  await settle();
  click(window, doc.querySelector('.gs-tile[data-step="claude"]'));
  const setup = doc.getElementById('engine-setup-modal');
  assert.equal(setup.classList.contains('hidden'), false);
  await settle();
  assert.equal(doc.getElementById('engine-setup-state').textContent, 'Ready');
  click(window, doc.getElementById('engine-setup-close'));
  assert.equal(setup.classList.contains('hidden'), true);
  click(window, doc.querySelector('.gs-tile[data-step="claude"]'));
  dragOut(window, doc.getElementById('engine-setup-status'), setup);
  assert.equal(setup.classList.contains('hidden'), false, 'a selection dragged out of the status does not close it');
  backdropClick(window, setup);
  assert.equal(setup.classList.contains('hidden'), true, 'read-only: a backdrop click closes it');

  click(window, doc.querySelector('.gs-tile[data-step="ask"]'));
  await settle();
  let layer = doc.querySelector('.guide-layer');
  assert.ok(layer, 'spotlight up');
  assert.ok(layer.dataset.target.startsWith('.nav button[data-nav="chat"]'), layer.dataset.target);
  assert.equal(doc.querySelector('.view[data-view="getting-started"]').classList.contains('hidden'), false, 'stays on the page');
  click(window, doc.querySelector('.nav button[data-nav="chat"]'));
  await settle();
  assert.equal(doc.querySelector('.view[data-view="chat"]').classList.contains('hidden'), false);
  const input = doc.querySelector('.ask-input');
  assert.equal(doc.querySelector('.guide-layer').dataset.target, '.ask-input');
  assert.match(doc.querySelector('.guide-text').textContent, /What did my last run change/);
  input.value = 'what changed?'; input.dispatchEvent(new window.Event('input', { bubbles: true }));
  await settle();
  assert.equal(doc.querySelector('.guide-layer').dataset.target, '.ask-send');

  click(window, doc.querySelector('.gs-tile[data-step="workspace"]'));
  await settle();
  layer = doc.querySelector('.guide-layer');
  assert.ok(layer.dataset.target.startsWith('.nav button[data-nav="projects"]'));
  assert.match(layer.querySelector('.guide-text').textContent, /at least two projects/);
  click(window, doc.querySelector('.nav button[data-nav="runs"]'));
  await settle();
  layer = doc.querySelector('.guide-layer');
  assert.ok(layer, 'still guiding');
  assert.ok(layer.dataset.target.startsWith('.nav button[data-nav="projects"]'), 'and still pointing at Projects');
  click(window, doc.querySelector('.nav button[data-nav="projects"]'));
  await settle();
  assert.equal(doc.querySelector('.guide-layer').dataset.target, '#project-add-btn');
  doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
  await settle();
  assert.equal(doc.querySelector('.guide-layer'), null);
});

test('a replay walks every stop again: a control whose state is already right is lit with its own copy and Next; a toggle is never passed by its click', async () => {
  const { doc, window } = await boot({ onboarding: status(['claude', 'project', 'run'], { welcomeSeen: true }), projects: [{ name: 'p', path: '/tmp/p', key: 'p-00000001', exists: true }] });
  const prompt = doc.getElementById('prompt');
  prompt.value = 'kept from last time';
  click(window, doc.getElementById('mock-switch'));
  assert.equal(doc.getElementById('mock-switch').getAttribute('aria-checked'), 'true');
  click(window, doc.querySelector('.gs-pill'));
  await settle();
  click(window, doc.querySelector('.gs-tile[data-step="run"]'));
  await settle();
  const target = () => doc.querySelector('.guide-layer')?.dataset.target;
  const text = () => doc.querySelector('.guide-layer .guide-text')?.textContent || '';
  const next = () => doc.querySelector('.guide-layer .guide-next');
  assert.equal(target(), '.nav button[data-nav="runs"]', 'always from the first hop: the Runs row');
  click(window, doc.querySelector('.nav button[data-nav="runs"]'));
  await until(() => target() === '#runs-new');
  assert.equal(target(), '#runs-new', 'then New run, in the Runs page head');
  click(window, doc.getElementById('runs-new'));
  await settle();
  assert.equal(target(), '#projectSelect');
  const sel = doc.getElementById('projectSelect');
  if (next()) {
    assert.match(text(), /picked here/);
    click(window, next());
  } else {
    sel.value = sel.options[1]?.value || '';
    sel.dispatchEvent(new window.Event('change', { bubbles: true }));
  }
  await until(() => target() === '#prompt');
  assert.equal(target(), '#prompt', 'the filled task box is still a stop');
  assert.match(text(), /what is there will do/, 'with copy that knows it is filled');
  assert.ok(next(), 'and a Next');
  prompt.value = 'kept from last time, edited';
  prompt.dispatchEvent(new window.Event('input', { bubbles: true }));
  await until(() => target() === '#mock-switch');
  assert.equal(target(), '#mock-switch');
  assert.match(text(), /Mock mode is on/);
  assert.ok(next());
  click(window, doc.getElementById('mock-switch'));
  await until(() => target() === '#mock-switch' && !next());
  assert.equal(target(), '#mock-switch');
  assert.match(text(), /runs the whole pipeline offline/);
  assert.equal(next(), null, 'an unmet hop has no Next');
  click(window, doc.getElementById('mock-switch'));
  await until(() => target() === '#start-btn');
  assert.equal(target(), '#start-btn', 'Mock back on: the state arrived, the hop passed');
  doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
  await settle();

  click(window, doc.querySelector('.gs-pill'));
  await settle();
  click(window, doc.querySelector('.gs-tile[data-step="run"]'));
  await settle();
  click(window, doc.querySelector('.nav button[data-nav="runs"]'));
  await until(() => target() === '#runs-new');
  click(window, doc.getElementById('runs-new'));
  await until(() => target() === '#projectSelect');
  assert.equal(target(), '#projectSelect', 'a fresh walk: nothing passed earlier carries over');
  if (next()) click(window, next());
  else { sel.value = sel.options[1]?.value || ''; sel.dispatchEvent(new window.Event('change', { bubbles: true })); }
  await until(() => target() === '#prompt');
  assert.equal(target(), '#prompt');
  click(window, next());
  await until(() => target() === '#mock-switch');
  assert.equal(target(), '#mock-switch');
  click(window, next());
  await until(() => target() === '#start-btn');
  assert.equal(target(), '#start-btn');
  doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
});

test('a step above the interface mode asks to switch first (Not now leaves all as it was; confirm switches and starts at the first real hop); at or below it asks nothing', async () => {
  await checkRows([
    { name: 'a step above the interface mode asks to switch first; "Not now" leaves everything as it was', run: async () => {
      const { doc, window } = await boot({ level: 'simple', onboarding: status(['claude', 'project'], { welcomeSeen: true }), projects: [{ name: 'p', path: '/tmp/p', key: 'p-00000001', exists: true }] });
      click(window, doc.querySelector('.gs-pill'));
      await settle();
      click(window, doc.querySelector('.gs-tile[data-step="workspace"]'));
      await settle();
      const modal = doc.getElementById('confirm-modal');
      assert.ok(!modal.classList.contains('hidden'), 'the confirm opens before any hop');
      assert.equal(doc.getElementById('confirm-title').textContent, 'Switch to Advanced?');
      assert.equal(doc.getElementById('confirm-ok').textContent, 'Switch to Advanced and start');
      assert.equal(doc.querySelector('.guide-layer'), null, 'no ring behind the question');
      click(window, doc.getElementById('confirm-cancel'));
      await settle();
      assert.equal(doc.documentElement.dataset.level, 'simple', 'Not now keeps the mode');
      assert.equal(doc.querySelector('.guide-layer'), null, 'and starts no tour');
    } },
    { name: 'confirming switches the mode and starts the tour at its first real hop', run: async () => {
      const { doc, window } = await boot({ level: 'simple', onboarding: status(['claude', 'project', 'teamPolicy'], { welcomeSeen: true }), projects: [{ name: 'p', path: '/tmp/p', key: 'p-00000001', exists: true }] });
      click(window, doc.querySelector('.gs-pill'));
      await settle();
      click(window, doc.querySelector('.gs-tile[data-step="teamMetrics"]'));
      await settle();
      assert.equal(doc.getElementById('confirm-title').textContent, 'Switch to Expert?');
      click(window, doc.getElementById('confirm-ok'));
      await settle();
      assert.equal(doc.documentElement.dataset.level, 'expert');
      const target = doc.querySelector('.guide-layer')?.dataset.target || '';
      assert.ok(target.startsWith('.nav button[data-nav="projects"]'), `the tour itself, not the mode switch: ${target}`);
      doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
    } },
    { name: 'a step at or below the mode starts with no question', run: async () => {
      const { doc, window } = await boot({ level: 'advanced', onboarding: status(['claude', 'project'], { welcomeSeen: true }), projects: [{ name: 'p', path: '/tmp/p', key: 'p-00000001', exists: true }] });
      click(window, doc.querySelector('.gs-pill'));
      await settle();
      click(window, doc.querySelector('.gs-tile[data-step="workflows"]'));
      await settle();
      assert.ok(doc.getElementById('confirm-modal').classList.contains('hidden'));
      assert.ok((doc.querySelector('.guide-layer')?.dataset.target || '').startsWith('.nav button[data-nav="workflows"]'));
      doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
    } },
  ]);
});

test('a mode lowered mid-tour: the hop rings the account corner, then Interface mode, then the mode; choosing it carries the tour on', async () => {
  const { doc, window } = await boot({ level: 'advanced', onboarding: status(['claude', 'project'], { welcomeSeen: true }), projects: [{ name: 'p', path: '/tmp/p', key: 'p-00000001', exists: true }, { name: 'q', path: '/tmp/q', key: 'q-00000002', exists: true }] });
  const target = () => doc.querySelector('.guide-layer')?.dataset.target || '';
  click(window, doc.querySelector('.gs-pill'));
  await settle();
  click(window, doc.querySelector('.gs-tile[data-step="workspace"]'));
  await settle();
  assert.ok(target().startsWith('.nav button[data-nav="workspaces"]'), target());
  click(window, doc.getElementById('side-acct'));
  click(window, doc.getElementById('acct-lvl'));
  click(window, doc.querySelector('#lvl-menu [data-level-choice="simple"]'));
  assert.equal(doc.documentElement.dataset.level, 'simple');
  assert.equal(await until(() => target() === '#lvl-menu [data-level-choice="advanced"]'), true, target());
  click(window, doc.querySelector('.main'));
  assert.equal(doc.getElementById('acct-menu').hidden, true);
  assert.equal(await until(() => target() === '#side-acct'), true, `the corner first: ${target()}`);
  click(window, doc.getElementById('side-acct'));
  assert.equal(await until(() => target() === '#acct-lvl'), true, `then Interface mode: ${target()}`);
  click(window, doc.getElementById('acct-lvl'));
  assert.equal(await until(() => target() === '#lvl-menu [data-level-choice="advanced"]'), true, `then the mode: ${target()}`);
  click(window, doc.querySelector('#lvl-menu [data-level-choice="advanced"]'));
  assert.equal(doc.documentElement.dataset.level, 'advanced');
  assert.equal(await until(() => target().startsWith('.nav button[data-nav="workspaces"]')), true, `the tour carries on: ${target()}`);
});

test('a switch the server refuses when a tour starts: the dialog says why, once (no toast as well), and no tour starts', async () => {
  const { doc, window } = await boot({ level: 'simple', settingsError: 'disk full', onboarding: status(['claude', 'project'], { welcomeSeen: true }), projects: [{ name: 'p', path: '/tmp/p', key: 'p-00000001', exists: true }] });
  click(window, doc.querySelector('.gs-pill'));
  await settle();
  click(window, doc.querySelector('.gs-tile[data-step="workspace"]'));
  await settle();
  assert.equal(doc.getElementById('confirm-title').textContent, 'Switch to Advanced?');
  click(window, doc.getElementById('confirm-ok'));
  await settle();
  assert.equal(doc.documentElement.dataset.level, 'simple', 'the refused switch goes back');
  assert.equal(doc.getElementById('mode-modal').classList.contains('hidden'), false, 'the dialog opens to say why');
  assert.equal(doc.getElementById('mode-msg').textContent, 'Could not save the mode: disk full');
  assert.equal(doc.querySelector('.toast[data-key="ui-level-save"]'), null, 'and no toast says it a second time');
  assert.equal(doc.querySelector('.guide-layer'), null, 'no tour starts');
});
