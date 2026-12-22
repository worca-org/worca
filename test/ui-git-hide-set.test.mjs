// test/ui-git-hide-set.test.mjs (part 1) — the shell's git-only markup carries data-needs-git and is gated at first
// paint while git is off; the U2a surfaces never are.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { checkRows } from './helpers/rows.mjs';
import { renderIndexHtml } from '../src/core/index-html.mjs';

const trackDom = useDomRelease(afterEach);
const html = readIndexHtml();
const rules = styleRules();
const MARKUP = ['#branch-fields', '#proj-add-tab-clone', '#sync-settings-card', '#actions-settings-card', '#pr-settings-card',
  '.rd-base', '.rd-branch-copy', '.rd-sync', '.hist-merge', '.hd-pr',
  '.hd-publish', '.hd-pr-link', '.hd-push', '.hd-published', '.hd-base-check', '.hd-pr-repos', '.hd-base', '.hd-branch-copy',
  '.wiz-import', '[data-pdest="marketplace"]', '#export-marketplace-field'];   // dev's git-spawning workspace import and #717 export
const KEPT = ['[data-nav="workspaces"]', '[data-nav="marketplace"]', '[data-nav="team-metrics"]', '[data-nav="team-policy"]',
  '#mk-root', '#proj-add-tab-folder', '#projectSelect'];
const doc = (git) => trackDom(new JSDOM(renderIndexHtml(html, 'system', 'expert', undefined, { git }))).window.document;
const gated = (el, d = el.ownerDocument) => d.documentElement.dataset.git === 'off' && !!el.closest('[data-needs-git]');
// The run and History pages are <template>s (#run-detail-tpl, #hist-detail-tpl): querySelectorAll never enters a
// template's content, whose nodes belong to an inert document — search every template too and read data-git off the shell.
const all = (d, s) => [d, ...[...d.querySelectorAll('template')].map((t) => t.content)].flatMap((r) => [...r.querySelectorAll(s)]);

test('hide set: static markup', async () => {
  await checkRows([
    { name: 'every git-only element is tagged and gated while off; none while on', run: () => {
      const off = doc(false); const on = doc(true);
      for (const s of MARKUP) {
        const els = all(off, s);
        assert.ok(els.length > 0, `${s} exists`);
        for (const e of els) assert.ok(gated(e, off), `${s} gated`);
        for (const e of all(on, s)) assert.ok(!gated(e, on), `${s} shown with git`);
      }
    } },
    { name: 'U2a and the rest stay', run: () => { const off = doc(false); for (const s of KEPT) assert.ok(!gated(off.querySelector(s)), s); } },
    { name: 'the Projects grid drops its sync column at every width', run: () => {
      const off = ':root[data-git="off"] #projects-list';
      const grid = (media, want) => assert.ok(rules.some((r) => r.media === media && r.sel.split(', ').includes(`${off} .pl-row`) && r.body.trim() === want), `${media || 'any width'}: ${want}`);
      grid('', 'grid-template-columns:minmax(0,1fr) var(--pl-team-col) 30px;');
      grid('', 'grid-template-areas:"proj team chev";');
      grid('@container pl-list (max-width:1000px)', 'grid-template-columns:minmax(0,1fr) auto 30px;grid-template-areas:"proj team chev";');
      grid('@container pl-list (max-width:560px)', 'grid-template-columns:minmax(0,1fr) auto;grid-template-areas:"proj chev" "team team";');
      assert.ok(rules.some((r) => r.sel === `${off} .proj-cols, ${off} .pl-row`), 'the column heads follow the rows');
    } },
  ]);
});

import { bootGitApp } from './helpers/git-app-boot.mjs';
import * as homeFeatures from '../ui/public/chat/home-features.mjs';   // namespace: a missing FEATURE_CARDS is a row failure, not a link error
import { buildPullRequestCard } from '../ui/public/chat/action-cards.mjs';
import { createSchedulesView } from '../ui/public/schedules-view.mjs';
const bootApp = (o = {}) => bootGitApp({ trackDom, ...o });
const tick = () => new Promise((r) => setTimeout(r, 0));
const pastCoalesce = () => new Promise((r) => setTimeout(r, 400));   // refreshSyncChips is coalesced (SYNC_CHIPS_MS = 300)

test('hide set: JS-built surfaces and requests', async () => {
  await checkRows([
    { name: 'Projects without git: no sync request; bars, filters, Checked and Sync all gated; Team stays', run: async () => {
      const { window, doc, calls } = await bootApp({ git: false });
      window.location.hash = 'projects'; await pastCoalesce();
      assert.ok(!calls.some((u) => u.startsWith('/api/sync/projects')));
      for (const s of ['.pl-sync', '.proj-filters', '.sync-checked', '#projects-sync-all', '.proj-cols-sync']) assert.ok(gated(doc.querySelector(s)), s);
      assert.ok(!gated(doc.querySelector('.pl-team')));
    } },
    { name: 'Add project without git and without a folder picker opens on New', run: async () => {
      const { window, doc } = await bootApp({ git: false });
      window.location.hash = 'projects'; await tick(); await tick();
      doc.querySelector('#project-add-btn').dispatchEvent(new window.Event('click', { bubbles: true })); for (let i = 0; i < 4; i++) await tick();
      assert.equal([...doc.querySelectorAll('#proj-add-tabs .md-tab')].find((t) => t.getAttribute('aria-selected') === 'true')?.dataset.mode, 'new');
    } },
    { name: 'New workspace without git: the step 1 hint names no hidden Add… or paste box', run: async () => {
      const hint = async (git) => {
        const { window, doc } = await bootApp({ git });
        window.location.hash = 'workspace-create'; for (let i = 0; i < 8; i++) await tick();
        return doc.querySelector('#wiz-step1-hint').textContent;
      };
      assert.equal(await hint(false), 'Pick at least two projects.');
      assert.match(await hint(true), /Add… or the paste box/);
    } },
    { name: 'New run without git: picking a project asks for no branch list', run: async () => {
      const { window, doc, calls } = await bootApp({ git: false });
      window.location.hash = 'new'; for (let i = 0; i < 6; i++) await tick();
      const sel = doc.querySelector('#projectSelect');                   // a fresh boot selects nothing: pick the project
      sel.value = '/data/alpha'; sel.dispatchEvent(new window.Event('change', { bubbles: true }));
      for (let i = 0; i < 6; i++) await tick();
      assert.ok(!calls.some((u) => u.startsWith('/api/branches')));
    } },
    { name: 'Start without git sends none of the branch choices still in the form; with git the same form sends them', run: async () => {
      // A workspace of Git projects: the one target whose form keeps its branch fields while git is missing.
      const started = async (git) => {
        const { window, doc } = await bootApp({ git });
        const bodies = []; const base = window.fetch;
        const fake = (url, opts = {}) => {
          const u = String(url); const j = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });
          if (u === '/api/run') { bodies.push(JSON.parse(opts.body)); return j({ runId: 'run-1' }); }
          if (u.startsWith('/api/workspaces')) return j({ workspaces: [{ id: 'wks-shop-00000001', name: 'Shop', vcs: ['git', 'git'],
            projectPaths: ['/data/alpha', '/data/beta'], projectKeys: ['alpha-00000001', 'beta-00000002'], exists: [true, true] }] });
          return base(url, opts);
        };
        window.fetch = fake; globalThis.fetch = fake;
        window.location.hash = 'new'; for (let i = 0; i < 6; i++) await tick();
        doc.querySelector('#target-seg button[data-target="workspace"]').dispatchEvent(new window.Event('click', { bubbles: true }));
        for (let i = 0; i < 6; i++) await tick();
        const ws = doc.querySelector('#workspaceSelect');
        ws.value = 'wks-shop-00000001'; ws.dispatchEvent(new window.Event('change', { bubbles: true }));
        for (let i = 0; i < 6; i++) await tick();
        const member = doc.querySelector('#ws-source-branches select.ws-src-select');
        member.append(new window.Option('main', 'main')); member.value = 'main';
        doc.querySelector('#featureBranch').value = 'feat/receipts';
        doc.querySelector('#prompt').value = 'Do the thing';
        doc.querySelector('#run-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
        for (let i = 0; i < 10; i++) await tick();
        assert.equal(bodies.length, 1, `git ${git ? 'on' : 'off'}: one start`);
        return bodies[0];
      };
      const on = await started(true);
      assert.deepEqual([on.workspaceId, on.sourceBranchByKey, on.featureBranch], ['wks-shop-00000001', { 'alpha-00000001': 'main' }, 'feat/receipts']);
      const off = await started(false);
      assert.deepEqual([off.workspaceId, off.prompt], ['wks-shop-00000001', 'Do the thing']);
      assert.deepEqual(Object.keys(off).filter((k) => /branch|sameAsSource|sourceFromPrevious|syncBeforeStart|syncOnDiverged/i.test(k)), []);
    } },
    { name: 'git arrives: the sync read happens without a reload (and not before)', run: async () => {
      const { window, calls, ws } = await bootApp({ git: false });
      window.location.hash = 'projects'; await pastCoalesce();
      assert.ok(!calls.some((u) => u.startsWith('/api/sync/projects')), 'nothing while git is missing');
      ws._msg({ type: 'git', git: { available: true, version: '2.47.0' } });
      await pastCoalesce();
      assert.ok(calls.some((u) => u.startsWith('/api/sync/projects')));
    } },
    { name: 'project page: Actions tab gated; a deep link opens Overview; git going missing moves an open Actions tab', run: async () => {
      const active = (doc) => doc.querySelector('.pd-tab.active')?.dataset.sec;
      const off = await bootApp({ git: false });
      off.window.location.hash = 'projects'; for (let i = 0; i < 6; i++) await tick();
      off.window.location.hash = 'projects/alpha-00000001/actions'; for (let i = 0; i < 10; i++) await tick();
      assert.ok(gated(off.doc.querySelector('#pd-tab-actions')));
      assert.equal(active(off.doc), 'overview');
      const on = await bootApp({ git: true });
      on.window.location.hash = 'projects'; for (let i = 0; i < 6; i++) await tick();
      on.window.location.hash = 'projects/alpha-00000001/actions'; for (let i = 0; i < 10; i++) await tick();
      assert.equal(active(on.doc), 'actions');
      on.ws._msg({ type: 'git', git: { available: false, version: null } }); await tick();
      assert.equal(active(on.doc), 'overview');
    } },
    { name: 'chat card Explain a diff carries the gate; no other card does', run: () => {
      const { document: d } = trackDom(new JSDOM('<!doctype html><html><body></body></html>')).window;
      const block = homeFeatures.createFeatureBlock({ doc: d, deps: { setIntent: () => {} } });
      assert.deepEqual(Object.values(homeFeatures.FEATURE_CARDS).flat().filter((c) => c.needsGit).map((c) => c.id), ['diff']);
      block.select('review');
      const tagged = [...block.el.querySelectorAll('[data-needs-git]')].map((b) => b.querySelector('.chat-feat-card-l').textContent);
      assert.deepEqual(tagged, ['Explain a diff']);
      for (const t of homeFeatures.FEATURE_TABS.filter((x) => x !== 'review')) { block.select(t); assert.equal(block.el.querySelectorAll('[data-needs-git]').length, 0, t); }
    } },
    { name: 'chat PR card buttons carry the gate (the old Shaper\'s Ship box left in plan 08, 08-12a)', run: () => {
      const { window: w } = trackDom(new JSDOM('<!doctype html><html><body></body></html>'));
      const ctx = { doc: w.document, win: w, threadId: () => 'ask_aaaaaaaa', postCard: async () => ({}), announce: () => {} };
      const pr = buildPullRequestCard({ kind: 'card', id: 'card_00000004', state: 'proposed',
        card: { type: 'pull-request', pipelineId: 'aaaa0005', projectKey: 'shop-1a2b3c4d', title: 'Fix login', branch: 'worca/fix-login', base: 'main' } }, ctx).el;
      assert.ok(pr.querySelector('.ask-mcard-actions').closest('[data-needs-git]'));
    } },
    { name: 'schedules view: no Source branch (from main) / Feature branch in an opened row\'s Details while git is off', run: async () => {
      const { window: w } = trackDom(new JSDOM('<!doctype html><body></body>', { url: 'http://localhost:4317/#schedules' }));
      for (const k of ['document', 'location', 'DOMParser']) Object.defineProperty(globalThis, k, { value: w[k], configurable: true, writable: true });
      const at = new Date(Date.now() + 3600_000).toISOString();
      const ticket = { id: 't1', kind: 'once', scheduleId: null, title: 't1', runAt: at, scheduledFor: at, status: 'scheduled', ifMissed: 'run', graceMin: 360,
        summary: { target: 'project', workflowId: 'wf_default', prompt: 'p', source: null, sourceBranch: 'main', featureBranch: 'feat-x', mock: false } };
      const details = async (git) => {
        const prev = globalThis.fetch;
        globalThis.fetch = async (url) => ({ ok: true, status: 200,
          json: async () => (String(url).split('?')[0] === '/api/schedules' ? { schedules: [], tickets: [ticket], counts: {} } : { notifications: [], unread: 0, starts: [] }) });
        const host = w.document.createElement('div');
        w.document.body.replaceChildren(host);
        const view = createSchedulesView({ host, msgEl: w.document.createElement('p'),
          deps: { confirmModal: async () => true, targetLabel: () => 'Project · shop', workflowLabel: () => 'Default', gitOn: () => git } });
        try {
          await view.load();
          host.querySelector('.sx-row[data-key="t:t1"] .sx-row-btn').click();
          return [...host.querySelectorAll('.sx-row[data-key="t:t1"] .sx-kvs .sx-kv')].map((kv) => kv.textContent);
        } finally { view.destroy(); globalThis.fetch = prev; }
      };
      const on = await details(true);
      assert.ok(on.includes('Source branchmain') && on.includes('Feature branchfeat-x'), on.join(', '));
      const off = await details(false);
      assert.ok(off.some((r) => r.startsWith('Task')), 'the Details list is drawn');
      assert.equal(off.some((r) => /Source branch|Feature branch|main|feat-x/.test(r)), false, off.join(', '));
    } },
  ]);
});

// Part 3 — the plugin install sheet while git is off: the server decides (P6 installs GitHub repos over HTTPS
// without git), and its GIT_MISSING refusal stays inside the sheet (U17).
const MKT = { id: 'gh', url: 'https://github.com/acme/m', name: 'GH', builtin: false, warnings: [],
  lastSync: { sha: 'a'.repeat(40), at: '2026-10-01T00:00:00.000Z' }, plugins: [{ name: 'gh-plugin', subdir: 'p', inventory: {} }] };
const sheetOpen = (doc) => { const h = doc.getElementById('mk-sheet-host'); return !!h && !h.hidden && !h.classList.contains('hidden'); };
const sheetFoot = (doc) => [...doc.querySelectorAll('#mk-sheet .mk-sheet-foot [data-act]')].map((b) => b.textContent);
async function installScenario(git, answer) {
  const { window, doc } = await bootApp({ git });
  for (const k of ['Element', 'HTMLElement', 'Node', 'Event', 'CustomEvent']) Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const posts = []; const seq = []; const base = window.fetch;
  const fake = (url, opts = {}) => {
    const u = String(url); seq.push(u);
    const j = (status, body) => Promise.resolve({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
    if (u.startsWith('/api/plugins/install')) { posts.push(JSON.parse(opts.body)); return j(answer.status, answer.body); }
    if (u.startsWith('/api/marketplaces')) return j(200, { ok: true, marketplaces: [MKT] });
    if (u.startsWith('/api/plugins')) return j(200, { plugins: [], orphans: [] });
    if (u.startsWith('/api/chat/status')) return j(200, { channels: [] });
    return base(url, opts);
  };
  window.fetch = fake; globalThis.fetch = fake;
  window.location.hash = '#marketplace'; for (let i = 0; i < 8; i++) await wait(5);
  doc.querySelector('button.mk-tile[data-key="gh/gh-plugin"]').click(); await wait(5);
  const install = doc.querySelector('#mk-sheet .mk-sheet-foot [data-act="install"]');
  install.click(); if (!git) install.click();   // no git: a double click while the request runs must not POST twice
  for (let i = 0; i < 20; i++) await wait(10);
  const chipEl = doc.querySelector('#mk-sheet .mk-src .pl-needs-git');
  return { posts: posts.length, sheetOpen: sheetOpen(doc), chip: chipEl ? chipEl.textContent : null,
    step: doc.querySelector('#mk-sheet .mk-step[aria-current="step"] .mk-step-label')?.textContent ?? null,
    reloaded: seq.slice(seq.indexOf('/api/plugins/install') + 1).some((x) => x.startsWith('/api/plugins')) };
}

test('hide set: the plugin install sheet while git is off', async () => {
  await checkRows([
    { name: 'the server answers GIT_MISSING: the Needs git chip stays in the sheet, one POST', run: async () => {
      const r = await installScenario(false, { status: 409, body: { error: 'git is not installed on this machine', code: 'GIT_MISSING' } });
      assert.deepEqual([r.posts, r.sheetOpen, r.chip], [1, true, 'Needs git']);
    } },
    { name: 'the server installs anyway (P6: a GitHub repo over HTTPS): one POST, the sheet lands on Done, the page reloads', run: async () => {
      const r = await installScenario(false, { status: 200, body: { ok: true } });
      assert.deepEqual([r.posts, r.step, r.reloaded], [1, 'Done', true]);
    } },
    { name: 'git on: the same sheet (one POST, Done, the page reloads)', run: async () => {
      const r = await installScenario(true, { status: 200, body: { ok: true } });
      assert.deepEqual([r.posts, r.step, r.reloaded], [1, 'Done', true]);
    } },
    { name: 'the second click of a double click (detail 2) lands after the 409: no second POST', run: async () => {
      const { window, doc } = await bootApp({ git: false });
      for (const k of ['Element', 'HTMLElement', 'Node', 'Event', 'CustomEvent']) Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true });
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      let posts = 0; const base = window.fetch;
      const fake = (url, opts = {}) => {
        const u = String(url); const j = (status, body) => Promise.resolve({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
        if (u.startsWith('/api/plugins/install')) { posts += 1; return j(409, { error: 'git is not installed on this machine', code: 'GIT_MISSING' }); }
        if (u.startsWith('/api/marketplaces')) return j(200, { ok: true, marketplaces: [MKT] });
        if (u.startsWith('/api/plugins')) return j(200, { plugins: [], orphans: [] });
        if (u.startsWith('/api/chat/status')) return j(200, { channels: [] });
        return base(url, opts);
      };
      window.fetch = fake; globalThis.fetch = fake;
      window.location.hash = '#marketplace'; for (let i = 0; i < 8; i++) await wait(5);
      doc.querySelector('button.mk-tile[data-key="gh/gh-plugin"]').click(); await wait(5);
      const install = doc.querySelector('#mk-sheet .mk-sheet-foot [data-act="install"]');
      install.dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 1 }));
      for (let i = 0; i < 5; i++) await wait(5);
      assert.deepEqual(sheetFoot(doc), ['Cancel'], 'the refusal leaves Cancel only');
      install.dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 2 }));
      for (let i = 0; i < 5; i++) await wait(5);
      assert.equal(posts, 1);
    } },
  ]);
});

// Part 4 — gates the rows above leave unpinned (review cycle 1: each row fails with its gate deleted).
import { makePanel, openChat } from './helpers/ask-panel-harness.mjs';
import { stampFrames } from './helpers/ask-frames.mjs';
import { registerRunProposalCard } from '../ui/public/chat/run-proposal-card.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';
import { styleRules } from './helpers/css-rules.mjs';

test('hide set: chained tickets, a live flip on New run, the workspace Actions link, the branch line of the Ask run proposal card', async () => {
  await checkRows([
    { name: 'schedules view: no "the run before it" Source branch row in an opened after-ticket\'s Details while git is off', run: async () => {
      const { window: w } = trackDom(new JSDOM('<!doctype html><body></body>', { url: 'http://localhost:4317/#schedules' }));
      for (const k of ['document', 'location', 'DOMParser']) Object.defineProperty(globalThis, k, { value: w[k], configurable: true, writable: true });
      const ticket = { id: 't2', kind: 'once', scheduleId: null, title: 't2', runAt: '9999-12-31T00:00:00.000Z', scheduledFor: null, status: 'scheduled',
        ifMissed: 'run', graceMin: 360, after: { kind: 'pipeline', id: 'abcdef12', policy: 'done', title: 'A', status: 'running', pipelineId: 'abcdef12' },
        sourceFromPrevious: true, summary: { target: 'project', workflowId: 'wf_default', prompt: 'p', source: null, mock: false } };
      const text = async (git) => {
        const prev = globalThis.fetch;
        globalThis.fetch = async (url) => ({ ok: true, status: 200,
          json: async () => (String(url).split('?')[0] === '/api/schedules' ? { schedules: [], tickets: [ticket], counts: {} } : { notifications: [], unread: 0, starts: [] }) });
        const host = w.document.createElement('div');
        w.document.body.replaceChildren(host);
        const view = createSchedulesView({ host, msgEl: w.document.createElement('p'),
          deps: { confirmModal: async () => true, targetLabel: () => 'Project · shop', workflowLabel: () => 'Default', gitOn: () => git } });
        try {
          await view.load();
          host.querySelector('.sx-row[data-key="t:t2"] .sx-row-btn').click();
          const row = host.querySelector('.sx-row[data-key="t:t2"]');
          return { meta: row.querySelector('.sx-meta').textContent, details: row.querySelector('.sx-kvs').textContent };
        } finally { view.destroy(); globalThis.fetch = prev; }
      };
      const on = await text(true);
      assert.match(on.details, /Source branch\s*the run before it/, 'git on: the details name it');
      const off = await text(false);
      assert.match(off.details, /After/, 'the Details list is drawn');
      assert.doesNotMatch(off.details, /Source branch|the run before it/);
      assert.equal(off.meta, on.meta, 'the closed row\'s meta names no branch either way');
    } },
    { name: 'git arrives on New run with a project picked: the branch list is asked without a reload (and not before)', run: async () => {
      const { window, doc, calls, ws } = await bootApp({ git: false });
      window.location.hash = 'new'; for (let i = 0; i < 6; i++) await tick();
      const sel = doc.querySelector('#projectSelect');
      sel.value = '/data/alpha'; sel.dispatchEvent(new window.Event('change', { bubbles: true }));
      for (let i = 0; i < 6; i++) await tick();
      assert.ok(!calls.some((u) => u.startsWith('/api/branches')), 'nothing while git is missing');
      ws._msg({ type: 'git', git: { available: true, version: '2.47.0' } });
      for (let i = 0; i < 6; i++) await tick();
      assert.ok(calls.some((u) => u.startsWith('/api/branches?projectDir=%2Fdata%2Falpha')), calls.filter((u) => u.includes('branch')).join(', '));
    } },
    { name: 'workspace page: a deep link to the Actions tab opens Overview while git is off (activateWsTab)', run: async () => {
      const WS = [{ id: 'wks-shop-00000001', name: 'Shop', description: '', projectPaths: ['/data/alpha'], projectKeys: ['alpha-00000001'], exists: [true],
        createdAt: '2026-09-01T10:00:00.000Z', updatedAt: '2026-09-25T10:00:00.000Z' }];
      const open = async (git) => {
        const { window, doc } = await bootApp({ git });
        const base = window.fetch;
        const f = (url, o) => { const u = String(url); return u.endsWith('/api/workspaces') || u.includes('/api/workspaces?')
          ? Promise.resolve({ ok: true, status: 200, json: async () => ({ workspaces: WS }) }) : base(url, o); };
        window.fetch = f; globalThis.fetch = f;
        window.location.hash = 'workspaces'; for (let i = 0; i < 6; i++) await tick();
        window.location.hash = 'workspaces/wks-shop-00000001/actions'; for (let i = 0; i < 10; i++) await tick();
        return doc.querySelector('#ws-detail .pd-tab.active')?.dataset.sec;
      };
      assert.equal(await open(true), 'actions', 'git on: the deep link opens Actions');
      assert.equal(await open(false), 'overview');
    } },
    { name: 'Ask run proposal card (plan 05, 05-2b): no branch line while git is off', run: async () => {
      registerRunProposalCard();
      const TID = 'ask_00000001';
      const card = { target: 'project', projectKey: 'proj-00000001', projectName: 'proj', projectDir: '/repos/proj', workspaceId: null, workspaceName: null,
        members: null, workflowId: 'wf_default', workflowName: 'Default', guardrailsId: 'normal', brief: 'Fix it', title: 'Fix', sourceBranch: 'dev',
        featureBranch: 'worca/fix', sourceBranchByKey: null, note: '', attachments: [] };
      const ok = (body) => ({ ok: true, status: 200, json: async () => body });
      const fetchHandler = (url, opts) => {
        const method = ((opts && opts.method) || 'GET').toUpperCase();
        if (url.startsWith(`/api/ask/threads/${TID}`) && method === 'GET') return ok({ thread: { id: TID, title: 'T', createdAt: 't', updatedAt: 't', model: null,
          effort: null, sessionId: null, context: null, totals: {} }, messages: [], attachments: [], runLinks: [], inFlight: null });
        if (url.startsWith('/api/ask/threads') && method === 'GET') return ok({ threads: [] });
        return ok({});
      };
      const branchLine = async (git) => {
        const ctx = makePanel({ fetchHandler });
        ctx.doc.documentElement.dataset.git = git ? 'on' : 'off';
        ctx.storage.setItem('worca-cc.ask.thread', TID);
        ctx.panel.open();
        for (let i = 0; i < 3; i++) await ctx.tick();
        for (const fr of stampFrames([{ type: 'ask-start', userMessageId: 'askm_u0000001', model: 'm', effort: 'high', startedAt: 't' },
          { type: 'ask-card', block: { kind: 'card', id: 'card_00000001', state: 'proposed', card } }], { threadId: TID, messageId: 'askm_00000001' })) ctx.panel.pushServerFrame(fr);
        ctx.flush(); for (let i = 0; i < 4; i++) await ctx.tick(); ctx.flush();
        try {
          const el = ctx.doc.querySelector('.rpc-card');
          assert.ok(el, 'the four-line card');
          return Boolean(el.querySelector('.rpc-branch'));
        } finally { ctx.panel.destroy(); ctx.window.close(); }
      };
      assert.equal(await branchLine(true), true, 'git on: the branch line shows');
      assert.equal(await branchLine(false), false);
    } },
  ]);
});

// Part 5 — the run pages, New run, Team policy, Schedules and the chat's context popover, driven through the app.
import { ROW, DETAIL, DETAIL_URL, detailHash } from './helpers/history-detail-boot.mjs';
import { bootApp as bootRunPage, helloRun } from './helpers/run-page-boot.mjs';
import { lastToast } from './helpers/feedback.mjs';
import { GIT_MISSING_TEXT } from '../ui/public/git-gate.mjs';

const ticks = async (n = 10) => { for (let i = 0; i < n; i++) await tick(); };
/** Answer some of a booted app's requests: `answers(url, opts)` gives a body (or a promise of one; a body with a `code` is
 *  a 409), undefined leaves the request to the boot's own fetch. Returns the "METHOD url" list asked from here on. */
function answering(window, answers) {
  const asked = []; const base = window.fetch;
  const fake = (url, opts = {}) => {
    const u = String(url); asked.push(`${opts.method || 'GET'} ${u}`);
    const body = answers(u, opts);
    return body === undefined ? base(url, opts) : Promise.resolve(body).then((b) => ({ ok: !b.code, status: b.code ? 409 : 200, json: async () => b }));
  };
  window.fetch = fake; globalThis.fetch = fake;
  return asked;
}
const flipGit = (ws, on) => ws._msg({ type: 'git', git: { available: on, version: on ? '2.47.0' : null } });
const openTab = (doc, host) => doc.querySelector(`${host} [role="tab"][aria-selected="true"]`)?.dataset.sec;

test('hide set: the run pages, New run, Team policy, Schedules and the context popover follow git in the app', async () => {
  await checkRows([
    { name: 'run pages: a link opens no tab the page hides (Diff and Actions without git, Agents at Simple), drawn or still loading; without git More lists neither and Create PR in Chat opens no Ship it', run: async () => {
      const { window, doc, ws } = await bootApp({ git: false });
      // jsdom lays nothing out: every tab is 100px wide in a 320px bar, so most of them go under More.
      Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return this.matches('.rd-tabs, .hd-tabs') ? 320 : 0; } });
      window.HTMLButtonElement.prototype.getBoundingClientRect = () => ({ width: 100 });
      answering(window, (u) => (u.endsWith('/api/history') ? { pipelines: [{ ...ROW, pr: null }], ghAvailable: true } : u.endsWith(DETAIL_URL) ? DETAIL : undefined));
      ws._msg({ type: 'hello', bootId: 'b1', git: { available: false }, runs: [{ runId: 'r1', title: 'Live', projectDir: '/data/alpha', status: 'running', kind: 'run', startedAt: '2026-01-01T00:00:00Z' }] });
      const hostOf = (page) => (page === detailHash ? '#hist-detail' : '#run-detail');
      const opens = async (page, tab) => { window.location.hash = `${page}/details/${tab}`; await ticks(); return openTab(doc, hostOf(page)); };
      const underMore = (page) => {
        doc.querySelector(`${hostOf(page)} .tab-more`).click();
        const labels = [...doc.querySelectorAll('body > .wfv-menu .wfv-menu-l')].map((l) => l.textContent);
        doc.querySelector(`${hostOf(page)} .tab-more`).click();
        return labels;
      };
      const shipIt = async () => {
        let out = null; void window.__np.chatRunControls.openShipIt({ pipelineId: ROW.id, projectKey: ROW.projectKey }).then((r) => { out = r; });
        await ticks(20);
        return { out, open: !doc.getElementById('shipit-modal').classList.contains('hidden') };
      };
      for (const page of [detailHash, 'running/r1']) {
        for (const [level, hidden] of [['simple', ['agents']], ['expert', ['diff', 'actions']]]) {
          doc.documentElement.dataset.level = level;
          window.location.hash = 'projects'; await ticks();                    // the next visit draws the page anew
          assert.equal(await opens(page, hidden[0]), 'overview', `${page}, still loading: ${hidden[0]} stays closed`);
          assert.equal(await opens(page, 'task'), 'task');
          for (const tab of hidden) assert.equal(await opens(page, tab), 'task', `${page}, drawn: ${tab} stays closed`);
        }
        const more = underMore(page);
        assert.ok(more.includes('Workflow') && !more.includes('Diff') && !more.includes('Actions'), `${page}, More: ${more.join(', ')}`);
      }
      assert.deepEqual(await shipIt(), { out: { opened: false, error: 'No PR can be created for this run.' }, open: false });
      flipGit(ws, true);
      for (const page of [detailHash, 'running/r1']) {
        assert.equal(await opens(page, 'diff'), 'diff', `git on, ${page}`);
        assert.ok(underMore(page).includes('Actions'));
        assert.equal(await opens(page, 'actions'), 'actions', `git on, ${page}`);
      }
      flipGit(ws, false); await ticks();
      assert.equal(openTab(doc, '#run-detail'), 'overview', 'git goes missing: the open Actions gives way');
      flipGit(ws, true);
      assert.equal((await shipIt()).open, true, 'git on: Ship it opens');
    } },
    { name: 'a live run\'s link to Diff that waits for the first hello opens Overview while git is off', run: async () => {
      const ctx = await bootRunPage(); const { document: d } = ctx.window;
      d.documentElement.dataset.git = 'off';
      ctx.go('running/r1/details/diff'); await ctx.settle();
      assert.equal(openTab(d, '#run-detail'), undefined, 'no tabs before the hello');
      helloRun(ctx, { runId: 'r1', pipelineId: 'p1' }); await ctx.settle();
      assert.equal(openTab(d, '#run-detail'), 'overview');
    } },
    { name: 'New run after git goes missing: a branch pick asks no sync status, and Schedule… offers no Sync', run: async () => {
      const { window, doc, ws } = await bootApp({ git: true });
      const sync = (base) => ({ base, remote: 'origin', state: 'behind', ahead: 0, behind: 3, settings: { beforeRun: true, onDiverged: 'ask' } });
      const list = { branches: ['main', 'dev'], current: 'main', remote: { name: 'origin', branches: ['main', 'dev'] } };
      const asked = answering(window, (u) => (u.startsWith('/api/branches') ? { ...list, ...(u.includes('fresh=1') ? { sync: sync('main') } : {}) }
        : u.startsWith('/api/sync?') ? { sync: sync('dev') } : undefined));
      const pick = async (id, value) => { const sel = doc.querySelector(id); sel.value = value; sel.dispatchEvent(new window.Event('change', { bubbles: true })); await ticks(); };
      const syncReads = () => asked.filter((c) => c.startsWith('GET /api/sync?')).length;
      const offersSync = async () => {
        doc.querySelector('#start-menu-schedule').click(); await ticks();
        const offered = !!doc.querySelector('#schedule-dialog #sx-ns-sync-auto');
        doc.querySelector('#schedule-dialog .sx-ns-cancel').click(); await ticks();
        return offered;
      };
      window.location.hash = 'new'; await ticks();
      await pick('#projectSelect', '/data/alpha');
      await pick('#sourceBranch', 'dev');
      assert.deepEqual([syncReads(), await offersSync()], [1, true], 'with git');
      flipGit(ws, false);
      await pick('#sourceBranch', 'main');
      assert.deepEqual([syncReads(), await offersSync()], [1, false], 'git gone');
    } },
    { name: 'Team policy\'s Install… while git is off: a GIT_MISSING refusal stays in the dialog, an install the server takes closes it (one POST each)', run: async () => {
      const { window, doc, ws } = await bootApp({ git: false });
      let answer = null;
      const asked = answering(window, (u) => (u === '/api/plugins/install' ? new Promise((r) => { answer = r; })
        : u.startsWith('/api/marketplaces') ? { ok: true, marketplaces: [MKT] } : u.startsWith('/api/plugins') ? { plugins: [], orphans: [] } : undefined));
      window.location.hash = 'marketplace'; await ticks();                     // the dialog reads the marketplaces the page loaded
      const row = Object.assign(doc.createElement('button'), { className: 'pl-policy-install' });
      row.dataset.name = 'gh-plugin';
      doc.querySelector('section[data-view="team-policy"]').append(row);
      const posts = () => asked.filter((c) => c === 'POST /api/plugins/install').length;
      const shown = () => !doc.getElementById('plugin-modal').classList.contains('hidden');
      const install = () => [...doc.querySelectorAll('#plugin-modal-actions button')].find((b) => b.textContent === 'Install');
      const said = () => { const e = doc.querySelector('#plugin-modal-body small.err'); return e.hidden ? '' : e.textContent; };
      row.click(); await ticks();
      for (const [body, words] of [[{ code: 'GIT_MISSING' }, GIT_MISSING_TEXT], [{ code: 'GIT_MISSING', error: 'no git here' }, 'no git here']]) {
        install().click(); await ticks();
        assert.deepEqual([shown(), install().disabled], [true, true], 'the dialog waits for the answer');
        answer(body); await ticks();
        assert.deepEqual([shown(), install().disabled, said()], [true, false, words]);
      }
      install().click(); await ticks(); answer({ ok: true }); await ticks();
      assert.deepEqual([shown(), posts(), lastToast(doc).title], [false, 3, 'Installed gh-plugin.']);
      flipGit(ws, true);
      row.click(); await ticks(); install().click(); await ticks();
      assert.deepEqual([shown(), posts(), lastToast(doc).title], [false, 4, 'Installing gh-plugin…'], 'with git the dialog closes before the answer');
      answer({ ok: true }); await ticks();
    } },
    { name: 'Schedules in the app: an opened row names its branches with git, and none once git is off', run: async () => {
      const { window, doc, ws } = await bootApp({ git: true });
      globalThis.DOMParser = window.DOMParser;                                 // the page's icons
      const at = new Date(Date.now() + 3600_000).toISOString();
      const ticket = { id: 't1', kind: 'once', scheduleId: null, title: 't1', runAt: at, scheduledFor: at, status: 'scheduled', ifMissed: 'run', graceMin: 360,
        summary: { target: 'project', workflowId: 'wf_default', prompt: 'p', source: null, sourceBranch: 'main', featureBranch: 'feat-x', mock: false } };
      answering(window, (u) => (u.split('?')[0] === '/api/schedules' ? { schedules: [], tickets: [ticket], counts: {} } : undefined));
      window.location.hash = 'schedules'; await ticks();
      const row = () => doc.querySelector('.sx-row[data-key="t:t1"]');
      const opened = () => { row().querySelector('.sx-row-btn').click(); return row().querySelector('.sx-kvs')?.textContent; };
      assert.match(opened(), /Source branch\s*main.*Feature branch\s*feat-x/);
      assert.equal(opened(), undefined, 'a second click closes it');
      flipGit(ws, false);
      const off = opened();
      assert.match(off, /Workflow/, 'the Details list is drawn');
      assert.doesNotMatch(off, /Source branch|Feature branch/);
    } },
    { name: 'the chat\'s context popover lists its open worktrees with git, and has no Worktrees section while git is off', run: async () => {
      const TID = 'ask_00000001';
      const worktrees = [{ worktreeId: 'w1', projectKey: 'app', ref: 'dev', commit: 'abcdef123', path: '/w/app', createdAt: null }];
      const ok = (body) => ({ ok: true, status: 200, json: async () => body });
      const fetchHandler = (url) => (url === `/api/ask/threads/${TID}` ? ok({ thread: { id: TID, title: 'T', createdAt: 't', updatedAt: 't', totals: {} },
        messages: [], attachments: [], runLinks: [], worktrees, inFlight: null }) : url.startsWith('/api/ask/threads') ? ok({ threads: [] }) : ok({}));
      const listed = async (git) => {
        const ctx = makePanel({ fetchHandler });
        ctx.doc.documentElement.dataset.git = git ? 'on' : 'off';
        try {
          await openChat(ctx, TID); await ctx.tick();
          ctx.doc.querySelector('[data-ask-ctx-btn]').click();
          assert.ok(ctx.doc.querySelector('.ask-pop-ctx'), 'the popover');
          return [...ctx.doc.querySelectorAll('.ask-pop-ctx .ask-ctx-worktrees .ask-wt-path')].map((p) => p.textContent);
        } finally { ctx.panel.destroy(); ctx.window.close(); }
      };
      assert.deepEqual(await listed(true), ['/w/app']);
      assert.deepEqual(await listed(false), []);
    } },
  ]);
});
