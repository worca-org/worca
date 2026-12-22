// test/ui-onboarding-shell.test.mjs
// The Getting-started wiring in app.js on a first visit: the pill mounted (not shipped) under the CTA, the one-time
// welcome, the setup assistant of a fresh install and the one-time role-defaults notice. The page does each of these once
// per load, so every test here loads the app itself; what a page past its welcome does (Hide, Show again, the guides) is
// in test/ui-onboarding-shell-shared.test.mjs. That every guide's hops ring a control that exists is
// test/ui-guide-hops.test.mjs's job.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { checkRows } from './helpers/rows.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';
import { readStyleCss } from '../src/core/read-style-css.mjs';

// Release each booted window after its test (see test/helpers/jsdom-release.mjs). That
// also clears the poll of a guide a failed assertion left mid-tour, so it cannot cascade.
const trackDom = useDomRelease(afterEach);

const __dir = dirname(fileURLToPath(import.meta.url));
const root = join(__dir, '..', 'ui', 'public');
const html = readIndexHtml();
const appPath = join(root, 'app.js');
const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async (n = 6) => { for (let i = 0; i < n; i++) await tick(); };
/** Wait for a page condition (a guide re-lights on a tick, or on its 500 ms poll) — bounded,
 *  so a loaded machine cannot fail a step that has merely not painted yet. */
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

async function boot({ onboarding = status(['claude']), width = null, holdOnboarding = null, settings = null, catalog = null } = {}) {
  const dom = trackDom(new JSDOM(html, { url: 'http://localhost:4317/', pretendToBeVisual: true }));
  const { window } = dom;
  window.Element.prototype.scrollIntoView = function () {};
  if (width) {
    window.matchMedia = (q) => { const m = /max-width:\s*(\d+)px/.exec(q); return { media: q, matches: !!m && width <= Number(m[1]), addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }; };
  }
  window.WebSocket = class { constructor() { this.readyState = 1; } send() {} close() {} addEventListener() {} };
  const posts = [];
  const urls = [];
  let current = onboarding;
  window.fetch = (u, init = {}) => {
    const url = String(u);
    urls.push(url);
    const json = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });
    if (url.includes('/api/onboarding')) {
      if (init.method === 'POST') {
        const b = JSON.parse(init.body);
        posts.push(b);
        current = { ...current, ...b };
      }
      // holdOnboarding: a promise the GET waits on (the async onboarding load lands after the user acted).
      return init.method !== 'POST' && holdOnboarding ? holdOnboarding.then(() => json(current)) : json(current);
    }
    // settings: what GET /api/settings answers (#1450's one-time notice reads modelRoles and roleDefaults).
    if (settings && url.includes('/api/settings') && init.method !== 'POST') return json(settings);
    if (url.includes('/api/projects')) return json({ projects: [] });
    // catalog: the models GET /api/config lists (a fresh install has Claude Code's built-ins, which the guide's Models gate needs).
    if (catalog && url.includes('/api/config')) return json({ config: { steps: {}, customModels: [] }, models: catalog, efforts: [] });
    // The setup assistant's load (a fresh boot opens it): minimal answers, so it paints its Check step.
    if (url.includes('/api/setup/detect')) return json({ checks: [{ id: 'claude', label: 'Claude Code', state: 'ok', line: 'Signed in.' }] });
    if (url.includes('/api/proxy/status')) return json({ settings: { enabled: false }, login: null, state: 'off' });
    if (url.includes('/api/providers')) return json({ copilot: { connected: false }, openai: { configured: false }, anthropic: { configured: false }, broker: { enabled: false } });
    return json({ config: { steps: {}, customModels: [] }, models: [], efforts: [], pipelines: 0, projects: 0, workspaces: 0 });
  };
  for (const k of ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator']) {
    try { Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true }); } catch { /* keep */ }
  }
  globalThis.window = window; globalThis.document = window.document;
  window.localStorage.clear();
  await import(pathToFileURL(appPath).href + `?b=${Date.now()}_${Math.random()}`);
  await settle();
  return { window, doc: window.document, posts, urls };
}

// ---- app.js wiring ----

test('boot: the pill mounts at the top of the sidebar and routes to the page (where the shelf paints), the welcome shows once', async () => {
  const { doc, window, posts } = await boot();
  const host = doc.getElementById('getting-started-host');
  assert.equal(host.hidden, true, 'not painted while the page is not open');
  const pillHost = doc.querySelector('.nav').firstElementChild;
  assert.ok(pillHost && pillHost.classList.contains('gs-pill-host'), 'the pill host is the first child of the nav (New run has no row)');
  assert.equal(pillHost.nextElementSibling.dataset.nav, 'chat', 'right above Chat');
  assert.equal(pillHost.querySelector('.gs-pill').textContent, 'Finish setup');
  assert.equal(pillHost.querySelector('.gs-pill .nav-count'), null);
  assert.equal(doc.querySelectorAll('.nav button[data-nav]').length, 13, 'the nav census (Chat, Schedules, Team policy, Workflows, Requirements and the three Add-ons pages included; Running and History are one Runs item; Settings is in the account menu; New run is the top bar\'s button)');
  assert.equal(doc.getElementById('welcome-modal').classList.contains('hidden'), false, 'first visit to the home page (Chat): welcome up');
  assert.deepEqual(posts, [], 'showing the welcome writes nothing until a choice');
  click(window, doc.querySelector('#welcome-modal .ob-skip'));
  click(window, doc.querySelector('.gs-pill'));
  await settle();
  assert.equal(doc.querySelector('.view[data-view="getting-started"]').classList.contains('hidden'), false, 'the pill opens the page');
  assert.ok(doc.querySelector('.gs-pill').classList.contains('active'), 'and reads as the current view');
  assert.equal(host.hidden, false);
  assert.equal(host.querySelectorAll('.gs-tile').length, 9);
  assert.equal(host.querySelector('.gs-progress').textContent, '1 of 9');
  assert.equal(host.querySelector('.gs-hide').textContent, 'Hide from sidebar');
});

test('welcome: shows once; Skip or a door posts {welcomeSeen:true}; never shown when seen, and marked seen when everything is done', async () => {
  // Each row boots as many times as it needs (one boot per onboarding status).
  await checkRows([
    { name: 'welcome: Skip marks it seen and never returns; a door marks it seen and starts that guide (navigating to its view)', run: async () => {
      let { doc, window, posts } = await boot();
      click(window, doc.querySelector('#welcome-modal .ob-skip'));
      await settle();
      assert.equal(doc.getElementById('welcome-modal').classList.contains('hidden'), true);
      assert.deepEqual(posts, [{ welcomeSeen: true }]);

      ({ doc, window, posts } = await boot());
      click(window, doc.querySelector('#welcome-modal [data-door="project"]'));
      await settle();
      assert.deepEqual(posts, [{ welcomeSeen: true }]);
      // Getting to Projects is the FIRST hop: the sidebar entry is ringed, the view stays.
      assert.equal(doc.querySelector('.view[data-view="chat"]').classList.contains('hidden'), false, 'no auto-navigation');
      let layer = doc.querySelector('.guide-layer.spotlight');
      assert.ok(layer, 'a spotlight is up');
      assert.ok(layer.dataset.target.startsWith('.nav button[data-nav="projects"]'), layer.dataset.target);
      assert.ok(!layer.dataset.target.includes('topnav'), 'there is no compact twin any more');
      // The user's own click on that entry routes, and the guide re-lights the next control.
      click(window, doc.querySelector('.nav button[data-nav="projects"]'));
      await settle();
      assert.equal(doc.querySelector('.view[data-view="projects"]').classList.contains('hidden'), false);
      layer = doc.querySelector('.guide-layer.spotlight');
      assert.equal(layer.dataset.target, '#project-add-btn');
    } },
    { name: 'welcome: not shown again once seen; not shown when everything is already done (marked seen instead)', run: async () => {
      let { doc, posts } = await boot({ onboarding: status(['claude'], { welcomeSeen: true }) });
      assert.equal(doc.getElementById('welcome-modal').classList.contains('hidden'), true);
      assert.deepEqual(posts, []);
      ({ doc, posts } = await boot({ onboarding: status(STEPS) }));
      assert.equal(doc.getElementById('welcome-modal').classList.contains('hidden'), true);
      assert.deepEqual(posts, [{ welcomeSeen: true }], 'nothing left to teach: silently marked seen');
      assert.equal(doc.querySelector('.gs-pill-host').hidden, true, 'and no pill');
    } },
  ]);
});

test('welcome at 375px: the nav drawer is closed behind it (F-21)', async () => {
  let release;
  const holdOnboarding = new Promise((r) => { release = r; });
  const { doc, window } = await boot({ width: 375, holdOnboarding });
  doc.getElementById('mbar-menu').click();
  assert.ok(doc.body.classList.contains('nav-open'), 'precondition: the drawer is open');
  release();
  await settle();
  assert.equal(doc.getElementById('welcome-modal').classList.contains('hidden'), false);
  assert.equal(doc.body.classList.contains('nav-open'), false);
  assert.equal(doc.querySelector('.main').hasAttribute('inert'), false);
  const css = readStyleCss();
  // The .dlg card selector beats `.viewer-modal .card`'s 86vh, so the phone allowance takes effect.
  assert.match(css, /@media \(max-width:760px\)\{\s*\.viewer-modal \.card\.dlg\.ob-welcome\{max-height:calc\(100dvh - 24px\)/);
});

test('the project tour: the dialog opens on New (canvas AddNew), the guide rings Name then Create project — never the hidden folder field', async () => {
  const { doc, window } = await boot();
  click(window, doc.querySelector('#welcome-modal [data-door="project"]')); await settle();
  click(window, doc.querySelector('.nav button[data-nav="projects"]')); await settle();
  assert.equal(doc.querySelector('.guide-layer').dataset.target, '#project-add-btn');
  click(window, doc.querySelector('#project-add-btn')); await settle();
  assert.equal(await until(() => doc.querySelector('.guide-layer')?.dataset.target === '#proj-add-name'), true);
  assert.match(doc.querySelector('.guide-text').textContent, /worca creates a folder with this name/);
  const name = doc.querySelector('#proj-add-name');
  name.value = 'site'; name.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal(await until(() => doc.querySelector('.guide-layer')?.dataset.target === '#proj-add-save'), true);
  assert.equal(doc.querySelector('.guide-text').textContent, 'Create it. The dialog closes and the project joins the list.');
});

test('first start: a fresh install opens the setup assistant before the welcome; Skip all shows the welcome (AC-4.1)', async () => {
  await checkRows([
    { name: 'fresh: #setup-modal up, #welcome-modal hidden; Skip all closes it at once and shows the welcome', run: async () => {
      const { doc, window, posts } = await boot({ onboarding: status(['claude'], { fresh: true }) });
      assert.ok(doc.getElementById('setup-modal'), 'the assistant is up');
      assert.equal(doc.getElementById('welcome-modal').classList.contains('hidden'), true);
      await until(() => doc.querySelector('#setup-modal .sg-body[data-step="welcome"]'));
      click(window, doc.querySelector('#setup-modal .sg-later'));
      await settle();
      assert.equal(doc.getElementById('setup-modal'), null);
      assert.equal(doc.querySelector('.discard-modal'), null, 'no Discard changes? question');
      assert.equal(doc.getElementById('welcome-modal').classList.contains('hidden'), false, 'the welcome follows');
      assert.deepEqual(posts, [], 'Skip all writes nothing');
    } },
    { name: 'a boot without fresh shows the welcome first, and no assistant', run: async () => {
      const { doc } = await boot();
      assert.equal(doc.getElementById('setup-modal'), null);
      assert.equal(doc.getElementById('welcome-modal').classList.contains('hidden'), false);
    } },
  ]);
});

// ---- #1450: the one-time notice about Worca's role defaults ----
const ROLE_DEFAULTS = { claude: { deep: { model: 'claude-opus-5-5' }, everyday: { model: 'claude-sonnet-5-5' }, quick: { model: 'claude-haiku-5-5' } } };
// The notice's warn toast (#toasts), or null.
const noticeToast = (doc) => [...doc.querySelectorAll('#toasts .toast.warn')]
  .find((t) => t.querySelector('.tt')?.textContent === 'Steps now run on Worca’s defaults') || null;

test('role-defaults notice: a warn toast shown once with an empty role (never over the welcome), seen recorded on show, Open Models goes to Models; hidden once seen or with every role set', async () => {
  const seenWelcome = status(['claude'], { welcomeSeen: true });
  const { doc, window, posts } = await boot({ onboarding: seenWelcome, settings: { modelRoles: {}, roleDefaults: ROLE_DEFAULTS } });
  await until(() => noticeToast(doc));
  const toast = noticeToast(doc);
  assert.ok(toast, 'the warn toast is up');
  assert.match(toast.querySelector('.td').textContent, /^Steps with no model now run on Worca's defaults \(Opus 5\.5 \/ Sonnet 5\.5 \/ Haiku 5\.5\)/);
  assert.equal(toast.querySelector('.toast-act').textContent, 'Open Models');
  assert.equal(doc.getElementById('confirm-modal').classList.contains('hidden'), true, 'no modal opens');
  assert.equal(doc.getElementById('toasts').contains(doc.activeElement), false, 'the toast never takes focus');
  await until(() => posts.some((p) => p.roleDefaultsNoticeSeen === true));
  assert.ok(posts.some((p) => p.roleDefaultsNoticeSeen === true), `seen is recorded on show, before any click: ${JSON.stringify(posts)}`);
  click(window, toast.querySelector('.toast-act'));
  await settle();
  assert.equal(window.location.hash, '#models/jobs');
  assert.equal(noticeToast(doc), null, 'Open Models closes the toast');

  const again = await boot({ onboarding: { ...seenWelcome, roleDefaultsNoticeSeen: true }, settings: { modelRoles: {}, roleDefaults: ROLE_DEFAULTS } });
  await settle(10);
  assert.equal(noticeToast(again.doc), null, 'seen: never again');
  const allSet = { claude: { deep: { model: 'claude-opus-5-5' }, everyday: { cliDecides: true }, quick: { model: 'claude-haiku-5-5' } } };
  const set = await boot({ onboarding: seenWelcome, settings: { modelRoles: allSet, roleDefaults: { claude: ROLE_DEFAULTS.claude } } });
  await settle(10);
  assert.equal(noticeToast(set.doc), null, 'every role set: nothing to say');
  const welcome = await boot({ settings: { modelRoles: {}, roleDefaults: ROLE_DEFAULTS } });
  await settle(10);
  assert.equal(noticeToast(welcome.doc), null, 'the welcome is up: no notice over it');
});

// Claude Code's built-in models, as a fresh install's catalog lists them.
const BUILT_IN = [{ id: 'claude-opus-5-5', label: 'Opus 5.5', custom: false }, { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', custom: false }, { id: 'claude-haiku-5-5', label: 'Haiku 5.5', custom: false }];

test('fresh install: open -> setup done -> Finish -> Chat, and at most 2 modal dialogs were ever opened before it (R-po-3)', async () => {
  const { doc, window } = await boot({ onboarding: status(['claude'], { fresh: true }), catalog: BUILT_IN });
  const opened = new Set();
  const OPEN = '.viewer-modal:not(.hidden), dialog[open]';
  const watch = () => { for (const n of doc.querySelectorAll(OPEN)) opened.add(n); };
  const observer = new window.MutationObserver(watch);
  observer.observe(doc.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'open', 'hidden'] });
  watch();
  try {
    assert.ok(doc.getElementById('setup-modal'), 'the assistant is up');
    // Walk the guide to its Finish: every step's primary (Start, Continue, Apply or Finish), up to the ready screen's Finish.
    for (let i = 0; i < 12 && !doc.querySelector('#setup-modal .sg-finish'); i++) {
      const next = await until(() => doc.querySelector('#setup-modal .sg-primary:not([disabled])'), 1500);
      if (!next) break;
      click(window, next);
      await settle();
    }
    const go = await until(() => doc.querySelector('#setup-modal .sg-finish'));
    assert.ok(go, 'the ready screen is up');
    assert.equal(go.textContent, 'Finish');
    click(window, go);
    await settle(12);
    watch();
    assert.equal(doc.getElementById('setup-modal'), null, 'the assistant closed');
    assert.equal(window.location.hash, '#chat', 'and it went to Chat');
    assert.ok(opened.size <= 2, `${opened.size} modal dialogs were opened: ${[...opened].map((n) => n.id || n.className).join(', ')}`);
    // The ready screen was the welcome: #welcome-modal never opens after it (D-11, R-po-3), not even on the #chat route.
    assert.ok(doc.getElementById('welcome-modal')?.classList.contains('hidden') ?? true, 'the first-run welcome stays closed');
  } finally { observer.disconnect(); }
});

test('fresh install with no provider signed in: the ready screen names it and Finish still goes to Chat (finishSetup)', async () => {
  const { doc, window } = await boot({ onboarding: status(['claude'], { fresh: true, providerSignedIn: false }), catalog: BUILT_IN });
  assert.ok(doc.getElementById('setup-modal'), 'the assistant is up');
  for (let i = 0; i < 12 && !doc.querySelector('#setup-modal .sg-finish'); i++) {
    const next = await until(() => doc.querySelector('#setup-modal .sg-primary:not([disabled])'), 1500);
    if (!next) break;
    click(window, next);
    await settle();
  }
  const go = await until(() => doc.querySelector('#setup-modal .sg-finish'));
  assert.ok(go, 'the ready screen is up');
  assert.ok(doc.querySelector('#setup-modal p.sg-ready-missing'), 'the sign-in line shows');
  assert.equal(go.textContent, 'Finish');
  click(window, go);
  await settle(12);
  assert.equal(doc.getElementById('setup-modal'), null, 'the assistant closed');
  assert.equal(window.location.hash, '#chat', 'a first start always ends on Chat');
});

test('boot asks nothing of /api/worca-level and #profile/level lands on Chat', async () => {
  const { doc, window, urls } = await boot({ onboarding: status(['claude'], { welcomeSeen: true }) });
  window.location.hash = '#profile/level';
  window.dispatchEvent(new window.Event('hashchange'));
  await settle(12);
  assert.deepEqual(urls.filter((u) => /\/api\/worca-level/.test(u)), []);
  const shown = [...doc.querySelectorAll('section.view[data-view]')].filter((v) => !v.classList.contains('hidden')).map((v) => v.dataset.view);
  assert.deepEqual(shown, ['chat']);
  assert.equal(doc.getElementById('mode-suggest-host'), null);
  assert.equal(doc.querySelector('.worca-dlg'), null);
  assert.equal(doc.querySelector('[data-dialog^="welcome-level"]'), null);
});
