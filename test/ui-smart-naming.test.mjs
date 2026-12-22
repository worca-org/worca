// test/ui-smart-naming.test.mjs — Smart run naming on the New run form (flag smartRunNaming): flag off is inert;
// flag on: suggested / loading / edited / failed states, the type select, the Start markers, prefill. The manual trigger is in
// newpipeline-config-first-load.test.mjs: the form keeps the first config it reads, and here that is the debounce one.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { useAppTimers } from './helpers/app-timers.mjs';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { settle, waitFor } from './helpers/wait.mjs';
import { renderIndexHtml } from '../src/core/index-html.mjs';
import { createSuggestedName } from '../ui/public/smart-naming.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';

const trackDom = useDomRelease(after);
const PROJECTS = [{ name: 'svc-iam', path: '/a/svc-iam', exists: true }];
const TASK = 'Login redirects back to /login after SSO on Safari';
const SUGGESTION = { source: 'model', title: 'Fix Safari SSO redirect loop', type: 'fix', slug: 'safari-sso-redirect-loop', branch: 'fix/safari-sso-redirect-loop',
  reason: 'the task reports broken behaviour', types: ['feat', 'fix'], pattern: '{type}/{slug}' };
const DEBOUNCE_MS = 1000;   // smart-naming.mjs: the pause after the last key

/** One made-up server, and what it was asked. */
function makeServer({ suggest = () => SUGGESTION } = {}) {
  const runBodies = []; const calls = [];
  const json = (data, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => data });
  const handle = (u, opts) => {
    calls.push({ url: u, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
    if (u.includes('/api/naming/config')) return json({ trigger: 'debounce', pattern: '{type}/{slug}' });
    if (u.includes('/api/naming/suggest')) return Promise.resolve(suggest(JSON.parse(opts.body))).then((r) => json(r));
    if (u.includes('/api/projects')) return json({ projects: PROJECTS });
    if (u.includes('/api/workspaces')) return json({ workspaces: [] });
    if (u.includes('/api/branches')) return json({ branches: ['main'], current: 'main', runs: [] });
    if (u.endsWith('/api/run') && opts.method === 'POST') { runBodies.push(JSON.parse(opts.body)); return json({ runId: app.uid() }); }
    if (u.includes('/api/schedules')) return json({ schedules: [], tickets: [], counts: { scheduled: 0, missed: 0, recurring: 0, unread: 0 }, defaults: { graceMin: 360, ifMissed: 'run', maxFailures: 3 } });
    return json({ config: { steps: {}, customModels: [] }, models: [], efforts: [] });
  };
  return { handle, runBodies, calls, naming: () => calls.filter((c) => c.url.includes('/api/naming/suggest')) };
}

let server = makeServer();
const app = useSharedApp({ before, beforeEach, after }, {
  resetHash: 'new',
  fetchHandler: (u, opts) => server.handle(u, opts),
  // A browser throws "Illegal invocation" when setTimeout / clearTimeout run with a `this` that is not the window; Node
  // and jsdom do not, so this stands in for Chrome, from before the app is loaded.
  setup: () => {
    const strict = (fn) => function (...args) {
      if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation');
      return fn(...args);
    };
    globalThis.setTimeout = strict(globalThis.setTimeout);
    globalThis.clearTimeout = strict(globalThis.clearTimeout);
  },
});

/** New run on a server of the test's own, the project picked and the form empty: a start is what empties it, and it ends
 *  what the last test's suggestions left behind. */
async function boot({ suggest, on = true } = {}) {
  const { window, document: doc } = app;
  server = makeServer();
  await app.fresh();
  const projects = doc.getElementById('projectSelect');
  projects.value = '/a/svc-iam';
  projects.dispatchEvent(new window.Event('change', { bubbles: true }));
  await settle(window, 6);
  doc.getElementById('featureBranch').value = '';
  doc.getElementById('prompt').value = 'Empty the form';
  doc.getElementById('start-btn').click();
  await waitFor(() => !doc.getElementById('prompt').value);
  server = makeServer({ suggest });
  await app.fresh({ flags: { smartRunNaming: on } });
  return { window, doc, runBodies: server.runBodies, calls: server.calls, naming: server.naming };
}
const type = (ctx, el, v) => { el.value = v; el.dispatchEvent(new ctx.window.Event('input', { bubbles: true })); };
const $ = (ctx, id) => ctx.doc.getElementById(id);
const chips = (ctx) => ctx.doc.querySelectorAll('.sn-chip').length;
/** Type the task and let the debounce run out on the test's clock: the call goes out then, not a moment before. */
async function typeTask(ctx, t) {
  const timers = useAppTimers(t);
  const before = ctx.naming().length;
  type(ctx, $(ctx, 'prompt'), TASK);
  await timers.settle();                       // the debounce is armed once /api/naming/config answered
  await timers.advance(DEBOUNCE_MS - 1);
  assert.equal(ctx.naming().length, before, 'no call before the debounce ran out');
  await timers.advance(1);
  assert.equal(ctx.naming().length, before + 1);
  return timers;
}

test('flag off: typing a task never calls the model and shows no chip', async (t) => {
  const ctx = await boot({ on: false });
  const timers = useAppTimers(t);
  type(ctx, $(ctx, 'prompt'), TASK);
  await timers.settle();
  await timers.advance(DEBOUNCE_MS * 2);
  assert.equal(ctx.calls.filter((c) => c.url.includes('/api/naming')).length, 0);
  assert.equal(chips(ctx), 0);
  assert.match($(ctx, 'titleHint').textContent, /Leave empty and Worca will propose one/);
});

test('flag off: the shell hides every naming control', () => {
  const html = renderIndexHtml(readIndexHtml(), 'system', 'simple', { smartRunNaming: false });
  assert.match(html, /<style id="flag-gates">[^<]*\[data-flag~="smartRunNaming"\]\{display:none/);
});

test('suggested: after the debounce both fields fill, chips and the reason show, Start is enabled', async (t) => {
  const ctx = await boot();
  await typeTask(ctx, t);
  assert.equal($(ctx, 'title').value, 'Fix Safari SSO redirect loop');
  assert.equal($(ctx, 'featureBranch').value, 'fix/safari-sso-redirect-loop');
  assert.equal(chips(ctx), 2);
  assert.match($(ctx, 'featureBranchHint').textContent, /fix because the task reports broken behaviour/);
  assert.equal($(ctx, 'branchTypeWrap').hidden, false);
  assert.equal($(ctx, 'start-btn').disabled, false);
  assert.equal(ctx.naming().length, 1);
});

test('type change renames the branch locally and keeps the chip', async (t) => {
  const ctx = await boot();
  await typeTask(ctx, t);
  const sel = $(ctx, 'branchType');
  assert.deepEqual([...sel.options].map((o) => o.value), ['feat', 'fix']);
  sel.value = 'feat';
  sel.dispatchEvent(new ctx.window.Event('change', { bubbles: true }));
  assert.equal($(ctx, 'featureBranch').value, 'feat/safari-sso-redirect-loop');
  assert.equal(chips(ctx), 2);
  assert.equal(ctx.naming().length, 1, 'no second model call');
});

test('loading: shimmer shows, Start stays enabled', async (t) => {
  let release;
  const ctx = await boot({ suggest: () => new Promise((r) => { release = () => r(SUGGESTION); }) });
  const timers = await typeTask(ctx, t);
  assert.ok(ctx.doc.querySelector('.sn-adorn.sn-loading'));
  assert.equal($(ctx, 'start-btn').disabled, false);
  assert.match($(ctx, 'titleHint').textContent, /Start is never blocked/);
  release();
  await timers.settle();
  assert.equal(ctx.doc.querySelector('.sn-adorn.sn-loading'), null);
  assert.equal($(ctx, 'title').value, 'Fix Safari SSO redirect loop');
});

test('edited: a typed branch is kept, no chip, a later suggestion does not overwrite it, retry replaces it', async (t) => {
  const ctx = await boot();
  type(ctx, $(ctx, 'featureBranch'), 'hotfix/sso-cookie');
  const timers = await typeTask(ctx, t);
  assert.equal($(ctx, 'featureBranch').value, 'hotfix/sso-cookie');
  assert.equal($(ctx, 'title').value, 'Fix Safari SSO redirect loop', 'the title was free, so it filled');
  assert.equal(ctx.doc.querySelectorAll('.sn-chip').length, 1, 'only the title chip');
  assert.match($(ctx, 'featureBranchHint').textContent, /Your name is kept/);
  $(ctx, 'branchSnRetry').click();
  await timers.settle();
  assert.equal($(ctx, 'featureBranch').value, 'fix/safari-sso-redirect-loop');
});

test('failed: title stays empty, the branch shows today\'s name without a chip, Start sends featureBranchFallback until edited', async (t) => {
  const ctx = await boot({ suggest: () => ({ source: 'fallback', error: 'down', branchHint: 'worca-cc/safari-sso' }) });
  const timers = await typeTask(ctx, t);
  assert.equal($(ctx, 'title').value, '');
  assert.equal($(ctx, 'featureBranch').value, 'worca-cc/safari-sso');
  assert.equal(chips(ctx), 0);
  assert.ok($(ctx, 'featureBranchHint').classList.contains('warn'));
  assert.match($(ctx, 'featureBranchHint').textContent, /Could not suggest/);
  const projects = $(ctx, 'projectSelect');
  assert.ok(projects.value);
  $(ctx, 'start-btn').click();
  await timers.settle(10);
  assert.equal(ctx.runBodies[0].featureBranchFallback, true);
  assert.equal('featureBranchSuggested' in ctx.runBodies[0], false);
  $(ctx, 'featureBranch').value = '';                  // the start emptied the task: the same again, the branch edited
  type(ctx, $(ctx, 'prompt'), TASK);
  await timers.settle();
  await timers.advance(DEBOUNCE_MS);
  assert.equal($(ctx, 'featureBranch').value, 'worca-cc/safari-sso');
  type(ctx, $(ctx, 'featureBranch'), 'worca-cc/safari-sso-mine');
  $(ctx, 'start-btn').click();
  await timers.settle(10);
  assert.equal(ctx.runBodies[1].featureBranch, 'worca-cc/safari-sso-mine');
  assert.equal('featureBranchFallback' in ctx.runBodies[1], false);
});

test('a still-suggested branch is marked on Start; a typed one is not', async (t) => {
  const ctx = await boot();
  const timers = await typeTask(ctx, t);
  $(ctx, 'start-btn').click();
  await timers.settle(10);
  assert.equal(ctx.runBodies[0].featureBranch, 'fix/safari-sso-redirect-loop');
  assert.equal(ctx.runBodies[0].featureBranchSuggested, true);
  assert.equal(ctx.runBodies[0].title, 'Fix Safari SSO redirect loop');
});

test('a short task or "run on the source branch" asks nothing', async (t) => {
  const ctx = await boot();
  const timers = useAppTimers(t);
  const typeAndWait = async (text) => { type(ctx, $(ctx, 'prompt'), text); await timers.settle(); await timers.advance(DEBOUNCE_MS * 2); };
  await typeAndWait('Do it');
  assert.equal(ctx.naming().length, 0);
  $(ctx, 'sameAsSource').checked = true;
  await typeAndWait(TASK);
  assert.equal(ctx.naming().length, 0);
  $(ctx, 'sameAsSource').checked = false;
  await typeAndWait(`${TASK} again`);
  assert.equal(ctx.naming().length, 1, 'the same wait does ask once neither holds');
});

test('the clear button empties a suggestion and keeps it from coming back', async (t) => {
  const ctx = await boot();
  const timers = await typeTask(ctx, t);
  $(ctx, 'titleSnClear').click();
  assert.equal($(ctx, 'title').value, '');
  type(ctx, $(ctx, 'prompt'), `${TASK} again`);
  await timers.settle();
  await timers.advance(DEBOUNCE_MS);
  assert.equal($(ctx, 'title').value, '', 'an emptied title is the person\'s choice');
});

// reset() runs after every Start, flag on or off (1.13.0 regression: the form said "Run not started" for a run that had
// started). The strict timers above are the browser's; real time, so the app's own timer calls run through them.
test('browser timers: Start clears the task and reports no error, flag off and on', async () => {
  for (const on of [false, true]) {
    const ctx = await boot({ on });
    type(ctx, $(ctx, 'prompt'), TASK);
    if (on) await waitFor(() => $(ctx, 'title').value, { timeout: 5000 });
    $(ctx, 'start-btn').click();
    await waitFor(() => !$(ctx, 'prompt').value, { timeout: 3000 });
    assert.equal(ctx.runBodies.length, 1, `flag ${on ? 'on' : 'off'}: one run started`);
    assert.doesNotMatch(ctx.doc.body.textContent, /Run not started|Illegal invocation/);
  }
});

test('createSuggestedName: loading → suggested; typing wins; a failure leaves the field empty', async () => {
  const { window } = trackDom(new JSDOM('<!doctype html><body><span id="c"></span><div class="sn-adorn"><input id="n" class="input"></div><p id="h"></p><button id="r"></button><button id="x"></button></body>'));
  const doc = window.document;
  const $ = (id) => doc.getElementById(id);
  let release;
  const f = createSuggestedName({ doc, input: $('n'), chipSlot: $('c'), hint: $('h'), retry: $('r'), clear: $('x'),
    icon: (d) => d.createElement('i'), suggest: () => new Promise((r) => { release = r; }) });
  void f.run();
  assert.equal(f.state(), 'loading');
  assert.ok(doc.querySelector('.sn-adorn.sn-loading'));
  assert.equal($('n').getAttribute('aria-busy'), 'true');
  release({ source: 'model', name: 'Release prep' });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal($('n').value, 'Release prep');
  assert.equal($('c').textContent, 'Suggested');
  $('n').value = 'Mine';
  $('n').dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal(f.state(), 'edited');
  assert.equal($('c').textContent, '');
  const g = createSuggestedName({ doc, input: $('n'), chipSlot: $('c'), retry: null, clear: null, icon: () => null,
    suggest: async () => ({ source: 'fallback', error: 'x' }) });
  await g.run();
  assert.equal($('n').value, '');
  assert.equal(g.state(), 'idle');
  assert.equal(doc.querySelector('.sn-adorn.sn-loading'), null);
});
