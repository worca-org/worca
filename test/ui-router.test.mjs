// test/ui-router.test.mjs — a page change closes what the page it leaves had open. The real app.js under jsdom, booted
// once: one row per close, each opening the thing by hand (or through its own button) and changing the page.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { checkRows } from './helpers/rows.mjs';

const PROJECT = { key: 'site-1', name: 'site', path: '/w/site', exists: true };
const app = useSharedApp({ before, beforeEach, after }, {
  level: 'expert',
  flags: { design: true, requirements: true },
  resetHash: 'getting-started',
  // Every page reads something on entry; what these rows look at needs none of it.
  fetchHandler: (u) => {
    const path = u.replace(/^https?:\/\/[^/]+/, '').split('?')[0];
    const body = { '/api/projects': { projects: [PROJECT] }, '/api/run': { runId: 'run_started' }, '/api/workspaces': { workspaces: [] }, '/api/config': { config: { steps: {}, customModels: [] }, models: [], efforts: [] } }[path];
    return Promise.resolve({ ok: !!body, status: body ? 200 : 404, json: async () => body || { error: 'not here' } });
  },
});

const $ = (sel) => app.document.querySelector(sel);
const shown = (sel) => { const n = $(sel); return !!n && !n.classList.contains('hidden') && !n.hidden; };
const show = (sel) => { const n = $(sel); n.classList.remove('hidden'); n.hidden = false; };
const click = (n) => n.dispatchEvent(new app.window.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
/** One plain change of the address, as a link makes it: the page hears its own hashchange. */
async function go(hash) { app.window.location.hash = hash; await app.settle(4); }

/** An info tip shown by hovering a planted icon; the bubble lives on <body>, outside every page. */
function openTip() {
  const host = app.document.createElement('button');
  host.className = 'info-tip';
  host.innerHTML = 'i<span class="tip-content hidden">Why</span>';
  app.document.body.append(host);
  host.dispatchEvent(new app.window.MouseEvent('mouseover', { bubbles: true }));
  host.remove();
  assert.ok(shown('#info-bubble'), 'the tip is up');
}
const tipGone = () => assert.ok(!shown('#info-bubble'), 'the tip is gone');

/** A page's detail shell as its open page leaves it: the class is what a close looks at. */
const parked = (shell) => ({
  open: () => $(shell).classList.add('detail-open'),
  gone: () => assert.ok(!$(shell).classList.contains('detail-open'), `${shell} is put back`),
});
const plant = (parent, html) => { const t = app.document.createElement('template'); t.innerHTML = html; $(parent).append(t.content.firstElementChild); };

test('leaving a page closes what it had open, and nothing of another page', async () => {
  const leave = (from, to, name, { open, gone }) => ({ name: `${from} -> ${to}: ${name}`, run: async () => {
    await go(from); open(); await go(to); gone();
  } });
  await checkRows([
    leave('new', 'getting-started', 'the report dialog', { open: () => show('#report-modal'), gone: () => assert.ok(!shown('#report-modal')) }),
    leave('workflows', 'getting-started', 'an open save dialog of the Workflows page', {
      open: () => { plant('#wfv-dialog-host', '<dialog open class="t-dlg"></dialog>'); assert.ok($('.t-dlg').hasAttribute('open')); },
      gone: () => { const open = $('.t-dlg').hasAttribute('open'); $('.t-dlg').remove(); assert.equal(open, false); } }),
    leave('chat', 'getting-started', 'the composer\'s open menu', {
      open: () => { click($('[data-ask-composer] [aria-haspopup]:not([hidden])') || $('.ask-composer [aria-haspopup]')); assert.ok($('.ask-pop:not([hidden])'), 'a menu is open'); },
      gone: () => assert.equal($('.ask-pop:not([hidden])'), null) }),
    leave('chat', 'getting-started', 'what the next message was armed to do', {
      open: () => { click($('[data-chat-page] [data-card="run"]')); assert.ok($('[data-chat-page] .chat-intent'), 'the composer is armed'); },
      gone: () => assert.equal($('[data-chat-page] .chat-intent'), null) }),
    leave('settings', 'getting-started', 'the info tip of Settings', { open: openTip, gone: tipGone }),
    leave('settings', 'settings/tags', 'the info tip, on a tab change too', { open: openTip, gone: tipGone }),
    { name: 'settings/memory -> settings: the Memory tab lets go; a later settings change reads no memory', run: async () => {
      const reads = async () => { app.calls.length = 0; app.recv({ type: 'settings-changed' }); await app.settle(3); return app.calls.filter((c) => c.url.includes('/api/memory')).length; };
      await go('settings/memory');
      assert.ok(await reads() > 0, 'the open tab reads its scope again');
      await go('settings');
      assert.equal(await reads(), 0);
    } },
    leave('marketplace', 'getting-started', 'the info tip of Marketplace', { open: openTip, gone: tipGone }),
    leave('models', 'getting-started', 'the info tip of Models', { open: openTip, gone: tipGone }),
    leave('connectors', 'getting-started', 'the info tip of Connectors', { open: openTip, gone: tipGone }),
    leave('connectors', 'getting-started', 'the dialog Connectors opened', { open: () => show('#plugin-modal'), gone: () => assert.ok(!shown('#plugin-modal')) }),
    leave('history/k/p1', 'getting-started', 'the saved run', parked('#hist-shell')),
    leave('group/g1', 'getting-started', 'the group page', parked('#group-shell')),
    leave('projects', 'getting-started', 'the project page', parked('#proj-shell')),
    leave('workspaces', 'getting-started', 'the workspace page', parked('#ws-shell')),
    leave('new', 'getting-started', 'the message of the New run form', { open: () => { $('#form-msg').textContent = 'Pick a project first.'; }, gone: () => assert.equal($('#form-msg').textContent, '') }),
    leave('new', 'getting-started', 'the Start menu', { open: () => show('#start-menu'), gone: () => assert.ok(!shown('#start-menu')) }),
    leave('team-metrics', 'getting-started', 'the popover of the metrics timeline', { open: () => plant('body', '<div class="tl-pop"></div>'), gone: () => assert.equal($('.tl-pop'), null) }),
    leave('getting-started', 'projects', 'the account menu', { open: () => { click($('#side-acct')); assert.ok(!$('#acct-menu').hidden, 'the menu is open'); }, gone: () => assert.ok($('#acct-menu').hidden) }),
    { name: 'new -> getting-started: the link to the chat card that filled the form', run: async () => {
      const start = async () => {
        app.calls.length = 0;
        $('#prompt').value = 'Say hello.'; $('#title').value = 'Hello';
        $('#run-form').dispatchEvent(new app.window.Event('submit', { bubbles: true, cancelable: true }));
        await app.settle(12);
        const sent = app.calls.find((c) => c.url === '/api/run' && c.opts.method === 'POST');
        assert.ok(sent, 'the run was started');
        return JSON.parse(sent.opts.body).askCardId ?? null;
      };
      const fill = async () => {
        app.window.__np.openNewPipeline({ target: 'project', projectDir: PROJECT.path, prompt: 'Say hello.', title: 'Hello', askLink: { threadId: 'ask_1', cardId: 'card_1' } });
        await app.settle(20);
      };
      await fill();
      assert.equal(await start(), 'card_1', 'the form it filled names the card');
      await go('getting-started'); await fill();
      await go('getting-started'); await go('new');
      assert.equal(await start(), null, 'a later visit names none');
      await go('getting-started');
    } },
    { name: 'the same page again keeps what is open', run: async () => {
      await go('settings/tags'); openTip(); await go('settings/tags');
      assert.ok(shown('#info-bubble'), 'a second route to the same tab closes nothing');
      await go('getting-started'); $('#info-bubble').classList.add('hidden');
      await go('models'); openTip(); await go('models/providers'); await go('models/providers');
      await go('new'); $('#form-msg').textContent = 'Still here.'; show('#start-menu'); await go('new');
      assert.equal($('#form-msg').textContent, 'Still here.');
      assert.ok(shown('#start-menu'), 'the Start menu is of this very page');
    } },
    { name: 'a plugin dialog over a page that is not Connectors stays', run: async () => {
      await go('marketplace'); show('#plugin-modal'); await go('getting-started');
      const up = shown('#plugin-modal'); $('#plugin-modal').classList.add('hidden');
      assert.ok(up, 'only Connectors and the guardrail wizard close it');
    } },
  ]);
});

test('the run on screen and its Stop dialog close with the page; a finished hop back to the list keeps the list', async () => {
  const runId = app.uid('run_');
  app.recv({ type: 'hello', runs: [{ runId, status: 'running', title: 'Fix it', projectDir: '/p', kind: 'run' }] });
  await app.settle(3);
  await go(`running/${runId}`);
  assert.ok($('#run-shell').classList.contains('detail-open'), 'the run is open');
  const stop = $('#run-detail .rd-stop, #run-detail [data-act="stop"], #run-detail .btn-danger');
  assert.ok(stop, 'the run has a Stop');
  click(stop);
  await app.settle(1);
  assert.ok(shown('#stop-modal'), 'Stop asks first');
  await go('getting-started');
  assert.ok(!shown('#stop-modal'), 'the dialog went with the page');
  assert.ok(!$('#run-shell').classList.contains('detail-open'), 'the run is not parked behind the next page');

  await go(`running/${runId}`);
  click($('#run-detail .rd-stop, #run-detail [data-act="stop"], #run-detail .btn-danger'));
  await app.settle(1);
  assert.ok(shown('#stop-modal'));
  $('#run-shell').classList.remove('detail-open');   // the run page is on its way out already
  await go('getting-started');
  assert.ok(!shown('#stop-modal'), 'the dialog goes all the same');
});

test('an address the app does not know opens Chat; an old address opens the page it means now, in place', async () => {
  await go('nowhere/at/all');
  assert.equal(app.window.location.hash, '#chat');
  assert.ok($('#toasts > .toast'), 'and says so');
  for (const [from, to] of [['plugins', '#marketplace'], ['settings/mcp', '#connectors'], ['guardrails/gr_x', '#settings/guardrails/gr_x'],
    ['feature/f1', '#runs'], ['settings/general', '#settings'], ['settings/bogus', '#settings'], ['running', '#runs'], ['history', '#runs']]) {
    await go('getting-started');
    await go(from);
    assert.equal(app.window.location.hash, to, from);
  }
});
