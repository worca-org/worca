import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp, restoreAfter } from './helpers/shared-app-boot.mjs';
import { cardAlertOf } from './helpers/feedback.mjs';
import { checkRows } from './helpers/rows.mjs';
import { ICONS } from '../ui/public/icons.mjs';
import { backdropClick, pressEscape, discardPrompt, keepEditing, discardChanges } from './helpers/popups.mjs';
import {
  PROJECT, settle, go, KEY, WKS_KEY, ROW, row, DETAIL, RESULTS, okBudget, ok, fail, remote, REMOTES,
  historyArms as shipArms, groupsArm, hello,
} from './helpers/history-shipit-fixtures.mjs';

const realMarkdown = async () => ({ marked: (await import('marked')).marked, createDOMPurify: (await import('dompurify')).default });

const app = useSharedApp({ before, beforeEach, after }, {
  hooks: { askMarkdown: realMarkdown },
  fetchHandler: (u) => Promise.resolve(String(u).includes('/api/projects')
    ? { ok: true, status: 200, json: async () => ({ projects: [{ name: 'proj', path: PROJECT, exists: true }] }) }
    : { ok: true, status: 200, json: async () => ({ config: { steps: {}, customModels: [] }, models: [], efforts: [] }) }),
});

async function boot({ fetchHandler, hooks = null } = {}) {
  await app.fresh({ fetchHandler, ...(hooks ? { hooks } : {}) });
  return { window: app.window, calls: app.calls, wsBox: app.wsBox };
}

let DETAIL_URL, WKS_DETAIL_URL, detailHash, wksDetailHash;

const newRun = () => {
  ROW.id = app.uid('fcec04e8-');
  DETAIL.state.id = ROW.id;
  DETAIL_URL = `/api/history/${KEY}/${ROW.id}`;
  WKS_DETAIL_URL = `/api/workspaces/team-a/runs/${ROW.id}`;
  detailHash = `history/${KEY}/${ROW.id}`;
  wksDetailHash = `history/${WKS_KEY}/${ROW.id}`;
  ovHash = `${detailHash}/details/overview`;
};
beforeEach(newRun);

const historyArms = (box) => shipArms(box, () => [DETAIL_URL, WKS_DETAIL_URL]);

async function bootShip({ rows = [row()], detail = DETAIL, gh = true, prHosts = null, arms = null, remotes = REMOTES, hooks = null } = {}) {
  const box = { rows, detail, gh, prHosts, remotes, budget: okBudget() };
  const base = historyArms(box);
  const ctx = await boot({
    fetchHandler: (url, opts) => (arms && arms(url, opts, box)) || base(url, opts),
    hooks,
  });
  ctx.box = box;
  ctx.prTokens = () => ctx.calls
    .filter((c) => c.url.endsWith('/api/history/pr') && c.opts.body)
    .map((c) => JSON.parse(c.opts.body).token);
  ctx.dispatchPr = (msg) => ctx.wsBox.ws.dispatch('message', {
    data: JSON.stringify({ type: 'history-pr', done: true, items: [], ...msg }),
  });
  return ctx;
}

async function openDetail(ctx, hash = detailHash) {
  go(ctx.window, hash);
  await settle(ctx.window);
}

const click = (window, node) => node.dispatchEvent(new window.Event('click', { bubbles: true }));

const modalOf = (w) => w.document.querySelector('#shipit-modal');
const isOpen = (w) => !modalOf(w).classList.contains('hidden');
const hdPr = (w) => w.document.querySelector('#hist-detail .hd-pr');
const hdPrLink = (w) => w.document.querySelector('#hist-detail .hd-pr-link');
const hdMerge = (w) => w.document.querySelector('#hist-detail .hd .hist-merge');
const prPosts = (ctx) => ctx.calls.filter((c) => c.url.endsWith('/api/pr') && c.opts.method === 'POST');

const prArm = (body) => (url, opts) => (
  url.endsWith('/api/pr') && opts.method === 'POST' ? ok(body) : null);
const PR_OK = { ok: true, url: 'https://x/pull/7', mergeable: 'MERGEABLE', existed: false };

const FORK_REMOTES = { ok: true,
  remotes: [remote('origin', 'me'), remote('upstream', 'up')],
  defaults: { pushRemote: 'origin', baseRemote: 'upstream' }, remembered: null,
  chain: ['feat/log-ux'], defaultBase: 'feat/log-ux',
  branches: { origin: ['feat/log-ux', 'main'], upstream: ['feat/log-ux', 'main'] } };
const CHAIN_REMOTES = { ...FORK_REMOTES, chain: ['dev', 'nb1', 'feat/log-ux'], defaultBase: 'dev',
  branches: { origin: ['feat/log-ux', 'main', 'mine'], upstream: ['dev', 'main', 'nb1', 'release'] } };
const baseSelOf = (modal) => modal.querySelector('.shipit-base-branch');
const groupsOf = (sel) => [...sel.children].map((c) => (c.tagName === 'OPTGROUP'
  ? [c.label, [...c.children].map((o) => o.value)] : [null, [c.value]]));
const remotesCalls = (ctx) => ctx.calls.filter((c) => /\/api\/pr\/remotes\?/.test(c.url));
const optionValues = (sel) => [...sel.options].map((o) => o.value);

async function openModal(ctx) {
  await openDetail(ctx);
  const btn = hdPr(ctx.window);
  assert.equal(btn.hidden, false, 'an eligible, resolved run offers Create PR');
  click(ctx.window, btn);
  await settle(ctx.window);
  return modalOf(ctx.window);
}

test('detail Create PR opens the Create PR dialog with the base pick in Into', async () => {
  const ctx = await bootShip({ detail: { ...DETAIL, results: RESULTS } });
  const modal = await openModal(ctx);
  assert.equal(modal.classList.contains('hidden'), false);
  const ok = modal.querySelector('.shipit-ok');
  assert.equal(modal.querySelector('.shipit-title').textContent, 'Create PR');
  assert.equal(ok.textContent, 'Create PR');
  assert.equal(ok.firstElementChild.querySelector('svg').innerHTML, ICONS['pr-create'], 'the pr-create glyph leads');
  assert.equal(modal.querySelector('.shipit-summary'), null, 'the hero summary is gone');
  assert.equal(modal.querySelector('.shipit-sub'), null);
  assert.equal(modal.querySelector('.shipit-base-wrap').hidden, false, 'the base is a pick, in the Into zone');
  assert.equal(baseSelOf(modal).value, 'feat/log-ux');
  assert.equal(modal.querySelector('.shipit-base').textContent, '', 'the plain text gives way to the pick');
  assert.equal(modal.querySelector('#shipit-title-input').value, ROW.title, 'the title field starts from the run title');
});

const postBody = (ctx) => JSON.parse(prPosts(ctx).at(-1).opts.body);

test('Create PR dialog: zones in order, title equals the confirm, footer Try it first left and Cancel + Create PR right', async () => {
  for (const remotes of [REMOTES, CHAIN_REMOTES]) {
    const ctx = await bootShip({ remotes });
    const modal = await openModal(ctx);
    assert.equal(modal.classList.contains('hidden'), false, 'the dialog opened (no write to a removed hero element threw)');
    const zones = [...modal.querySelectorAll('.shipit-zone-label')].filter((z) => !z.closest('[hidden]')).map((z) => z.textContent);
    assert.deepEqual(zones, ['Into', 'Title and description', 'After it opens']);
    assert.equal(modal.querySelector('.shipit-title').textContent, 'Create PR');
    assert.equal(modal.getAttribute('aria-label'), 'Create PR');
    const ok = modal.querySelector('.shipit-ok');
    assert.equal(ok.textContent, 'Create PR');
    assert.ok(ok.firstElementChild.matches('.ic'), 'the PR glyph leads');
    const kids = [...modal.querySelector('.shipit-actions').children].map((b) => b.className);
    assert.deepEqual(kids, ['btn shipit-try-btn', 'shipit-cancel btn', 'btn btn-primary shipit-ok']);
  }
});

test('Into: one remote shows only the branch; two remotes add the remote select and Push remote; both POST the remotes', async () => {
  for (const [remotes, many] of [[REMOTES, false], [FORK_REMOTES, true]]) {
    const ctx = await bootShip({ remotes, arms: prArm(PR_OK) });
    const modal = await openModal(ctx);
    assert.equal(modal.querySelector('.shipit-remotes').hidden, false);
    assert.equal(modal.querySelector('.shipit-base-remote-field').hidden, !many);
    assert.equal(modal.querySelector('.shipit-push-field').hidden, !many);
    assert.equal(modal.querySelector('.shipit-into-row').dataset.cols, many ? '2' : '1');
    click(ctx.window, modal.querySelector('.shipit-ok'));
    await settle(ctx.window, 4);
    const body = postBody(ctx);
    assert.equal(body.pushRemote, remotes.defaults.pushRemote);
    assert.equal(body.baseRemote, remotes.defaults.baseRemote);
  }
});

test('the title field: unchanged sends no title; an edit sends the trimmed title', async () => {
  const ctx = await bootShip({ arms: prArm(PR_OK) });
  let modal = await openModal(ctx);
  click(ctx.window, modal.querySelector('.shipit-ok')); await settle(ctx.window, 4);
  assert.equal('title' in postBody(ctx), false);
  const ctx2 = await bootShip({ arms: prArm(PR_OK) });
  modal = await openModal(ctx2);
  const t = modal.querySelector('#shipit-title-input');
  t.value = '  Fix booking timezone  '; t.dispatchEvent(new ctx2.window.Event('input', { bubbles: true }));
  click(ctx2.window, modal.querySelector('.shipit-ok')); await settle(ctx2.window, 4);
  assert.equal(postBody(ctx2).title, 'Fix booking timezone');
});

test('posting shows "Creating…" with the glyph; a failure puts "Create PR" back on the title and the confirm', async () => {
  let release;
  const ctx = await bootShip({
    arms: (url, opts) => (url.endsWith('/api/pr') && opts.method === 'POST'
      ? new Promise((r) => { release = r; }) : null),
  });
  const modal = await openModal(ctx);
  const ok = modal.querySelector('.shipit-ok');
  click(ctx.window, ok);
  await settle(ctx.window, 2);
  assert.equal(ok.textContent, 'Creating…');
  assert.ok(ok.firstElementChild.matches('.ic'), 'the PR glyph still leads');
  assert.equal(ok.disabled, true);
  release({ ok: false, status: 500, json: async () => ({ error: 'push failed' }) });
  await settle(ctx.window, 6);
  assert.equal(cardAlertOf(modal.querySelector('.shipit-card')).title, 'Not shipped');
  assert.equal(ok.textContent, 'Create PR');
  assert.equal(modal.querySelector('.shipit-title').textContent, 'Create PR');
  assert.equal(modal.getAttribute('aria-label'), 'Create PR');
  assert.equal(ok.disabled, false);
});

const tryModel = (checkout) => ({ enabled: true, finished: true, workspace: false, estimate: { lastSetupMs: 42000 }, stacks: [], stackStates: [], instances: [],
  members: [{ projectKey: 'p-1', projectName: 'p', branch: 'feat/log-ux', checkout, actions: [], builtins: [] }] });

test('Try it first: disabled while the checkout is out, "Not checked out" on failure, then the strip once checked out', async () => {
  let checkedOut = false; let release = null; const checkouts = [];
  const ctx = await bootShip({
    arms: (url, opts) => {
      if (/\/api\/runs\/[^/]+\/actions\?/.test(url) && (opts.method || 'GET') === 'GET') return ok(tryModel(checkedOut ? { dir: '/x' } : null));
      if (/\/api\/runs\/[^/]+\/checkout\?/.test(url) && opts.method === 'POST') {
        checkouts.push(JSON.parse(opts.body));
        return new Promise((r) => { release = r; });
      }
      return null;
    },
  });
  const modal = await openModal(ctx);
  const card = modal.querySelector('.shipit-card');
  const tryBtn = modal.querySelector('.shipit-try-btn');
  assert.equal(tryBtn.hidden, false, 'not checked out: the footer button shows');
  assert.equal(modal.querySelector('.shipit-try').hidden, true, 'and the strip does not');

  tryBtn.focus();
  click(ctx.window, tryBtn); await settle(ctx.window, 2);
  assert.equal(tryBtn.disabled, true, 'disabled while the checkout POST is out');
  modal.querySelector('.shipit-try').__repaint(); await settle(ctx.window, 4);
  assert.equal(tryBtn.disabled, true, 'an actions-changed repaint keeps it disabled while the POST is out');
  assert.deepEqual(checkouts, [{ members: ['p-1'] }]);
  release(fail(500, { error: 'disk full' })); await settle(ctx.window, 4);
  assert.deepEqual(cardAlertOf(card), { title: 'Not checked out', detail: 'disk full' });
  assert.equal(tryBtn.disabled, false);
  assert.equal(tryBtn.hidden, false);
  assert.equal(ctx.window.document.activeElement, tryBtn, 'focus stays on Try it first');

  tryBtn.focus();
  click(ctx.window, tryBtn); await settle(ctx.window, 2);
  checkedOut = true;
  release(ok({ ok: true })); await settle(ctx.window, 4);
  assert.equal(cardAlertOf(card), null, 'a good checkout clears the alert');
  assert.equal(tryBtn.hidden, true, 'checked out: the footer button hides');
  assert.equal(modal.querySelector('.shipit-try').hidden, false, 'and the strip shows');
  assert.equal(modal.querySelector('.shipit-try .act-label').textContent, 'Try it first');
  assert.equal(ctx.window.document.activeElement, modal.querySelector('.shipit-ok'), 'focus moves to Create PR');
  assert.equal(checkouts.length, 2);
});

test('Try it first: what a closed Create PR dialog still asked never lands in the dialog opened next', async () => {
  const answers = [];
  const ctx = await bootShip({
    arms: (url, opts) => (/\/api\/runs\/[^/]+\/actions\?/.test(url) && (opts.method || 'GET') === 'GET' ? new Promise((r) => { answers.push(r); }) : null),
  });
  await openModal(ctx);
  pressEscape(ctx.window);
  const modal = await openModal(ctx);
  assert.equal(answers.length, 2, 'each dialog asked for its run');
  answers[0](await ok(tryModel(null)));
  await settle(ctx.window, 4);
  assert.equal(modal.querySelector('.shipit-try-btn').hidden, true, 'the closed dialog\'s answer');
  answers[1](await ok(tryModel(null)));
  await settle(ctx.window, 4);
  assert.equal(modal.querySelector('.shipit-try-btn').hidden, false, 'its own answer');
});

test('#620: no PR yet, the stored base check shows for the chosen base and hides for another', async () => {
  const baseCheck = { status: 'conflicts', base: 'feat/log-ux', fileCount: 2, files: ['a.js', 'b.js'], at: new Date().toISOString() };
  const ctx = await bootShip({ detail: { ...DETAIL, state: { ...DETAIL.state, branch: { ...DETAIL.state.branch, baseCheck } } } });
  const modal = await openModal(ctx);
  const line = modal.querySelector('.shipit-basecheck');
  assert.equal(line.hidden, false);
  assert.match(line.textContent, /^Conflicts in 2 files with feat\/log-ux \(checked just now\)\. Resolve them first, or create the PR anyway\.$/);
  assert.ok(line.classList.contains('tone-red'));
  const sel = baseSelOf(modal);
  sel.value = 'main';
  sel.dispatchEvent(new ctx.window.Event('change'));
  assert.equal(line.hidden, true, 'a check against another base says nothing about this one');
  sel.value = 'feat/log-ux';
  sel.dispatchEvent(new ctx.window.Event('change'));
  assert.equal(line.hidden, false);
});

test('#620: an up-to-date check shows nothing in the modal', async () => {
  const baseCheck = { status: 'up-to-date', base: 'feat/log-ux', at: new Date().toISOString() };
  const ctx = await bootShip({ detail: { ...DETAIL, state: { ...DETAIL.state, branch: { ...DETAIL.state.branch, baseCheck } } } });
  const modal = await openModal(ctx);
  assert.equal(modal.querySelector('.shipit-basecheck').hidden, true);
});

test('confirm POSTs /api/pr and swaps the header control to a link + merge pill; existed:true also resolves to View PR', async () => {
  await checkRows([
    { name: 'confirm POSTs /api/pr and swaps the header control to a link + merge pill', run: async () => {
      const ctx = await bootShip({ arms: prArm(PR_OK) });
      const modal = await openModal(ctx);
      click(ctx.window, modal.querySelector('.shipit-ok'));
      await settle(ctx.window, 6);

      const post = prPosts(ctx)[0];
      assert.ok(post, 'the confirm button POSTs /api/pr');
      assert.deepEqual(JSON.parse(post.opts.body),
        { projectDir: '/tmp/proj', projectKey: KEY, id: ROW.id, pushRemote: 'origin', baseRemote: 'origin', baseBranch: 'feat/log-ux' });
      assert.equal(modal.classList.contains('hidden'), true, 'a successful ship closes the modal');
      const link = hdPrLink(ctx.window);
      assert.equal(link.hidden, false);
      assert.equal(link.href, 'https://x/pull/7');
      assert.equal(link.textContent, 'View PR');
      assert.equal(hdPr(ctx.window).hidden, true, 'the button never coexists with the link');
      assert.match(hdMerge(ctx.window).textContent, /can merge/);
    } },
    { name: 'existed:true still resolves to a View PR link', run: async () => {
      const ctx = await bootShip({ arms: prArm({ ...PR_OK, url: 'https://x/pull/11', existed: true }) });
      const modal = await openModal(ctx);
      click(ctx.window, modal.querySelector('.shipit-ok'));
      await settle(ctx.window, 6);
      const link = hdPrLink(ctx.window);
      assert.equal(link.hidden, false);
      assert.equal(link.textContent, 'View PR');
      assert.equal(link.href, 'https://x/pull/11');
    } },
  ]);
});

test('UNKNOWN mergeability schedules exactly one recheck; a later recheck updates the pill or hides it if still UNKNOWN', async (t) => {
  await checkRows([
    { name: 'UNKNOWN mergeability schedules exactly one recheck', run: async () => {
      const ctx = await bootShip({
        arms: (url, opts) => {
          if (url.endsWith('/api/pr/mergeable')) return ok({ ok: true, mergeable: 'CONFLICTING' });
          if (url.endsWith('/api/pr') && opts.method === 'POST') return ok({ ...PR_OK, mergeable: 'UNKNOWN' });
          return null;
        },
      });
      restoreAfter(t, ctx.window, '__prMergeRecheckMs');
      ctx.window.__prMergeRecheckMs = 0;
      const modal = await openModal(ctx);
      click(ctx.window, modal.querySelector('.shipit-ok'));
      await settle(ctx.window, 8);
      assert.equal(ctx.calls.filter((c) => c.url.endsWith('/api/pr/mergeable')).length, 1,
        'exactly one recheck, never a poll loop');
      assert.match(hdMerge(ctx.window).textContent, /conflicts/);
    } },
    { name: 'a delayed re-check updates the stuck "checking…" pill to can-merge', run: async () => {
      let recheckBody = null;
      let releaseRecheck;
      const recheckGate = new Promise((r) => { releaseRecheck = r; });
      const ctx = await bootShip({
        arms: (url, opts) => {
          if (url.endsWith('/api/pr/mergeable') && opts.method === 'POST') {
            recheckBody = JSON.parse(opts.body);
            return recheckGate.then(() => ok({ ok: true, mergeable: 'MERGEABLE' }));
          }
          if (url.endsWith('/api/pr') && opts.method === 'POST') {
            return ok({ ok: true, url: 'https://gh/x/pull/3', mergeable: 'UNKNOWN' });
          }
          return null;
        },
      });
      restoreAfter(t, ctx.window, '__prMergeRecheckMs');
      ctx.window.__prMergeRecheckMs = 0;
      const modal = await openModal(ctx);
      click(ctx.window, modal.querySelector('.shipit-ok'));
      await settle(ctx.window, 4);
      const pill = hdMerge(ctx.window);
      assert.ok(pill.classList.contains('unknown'), 'pill starts as checking…');
      assert.match(pill.textContent, /checking/);
      releaseRecheck();
      await settle(ctx.window, 4);
      assert.equal(recheckBody.id, ROW.id, 're-check posted the same pipeline id');
      assert.ok(pill.classList.contains('ok'), 'pill updated to can-merge after re-check');
      assert.match(pill.textContent, /can merge/);
    } },
    { name: 'a re-check that is still UNKNOWN hides the pill instead of leaving it stuck', run: async () => {
      let releaseRecheck;
      const recheckGate = new Promise((r) => { releaseRecheck = r; });
      const ctx = await bootShip({
        arms: (url, opts) => {
          if (url.endsWith('/api/pr/mergeable') && opts.method === 'POST') return recheckGate.then(() => ok({ ok: true, mergeable: 'UNKNOWN' }));
          if (url.endsWith('/api/pr') && opts.method === 'POST') {
            return ok({ ok: true, url: 'https://gh/x/pull/4', mergeable: 'UNKNOWN' });
          }
          return null;
        },
      });
      restoreAfter(t, ctx.window, '__prMergeRecheckMs');
      ctx.window.__prMergeRecheckMs = 0;
      const modal = await openModal(ctx);
      click(ctx.window, modal.querySelector('.shipit-ok'));
      await settle(ctx.window, 4);
      const pill = hdMerge(ctx.window);
      assert.equal(pill.hidden, false, 'pill shows checking… first');
      releaseRecheck();
      await settle(ctx.window, 4);
      assert.equal(pill.hidden, true, 'still-unknown pill is hidden, not left stuck');
    } },
  ]);
});

test('the merge pill belongs to its run: another run, a merged PR or a late re-check never shows a stale one', async (t) => {
  const MERGED_PR = { state: 'MERGED', url: 'https://x/pull/9', number: 9 };
  const otherUrl = (id) => `/api/history/${KEY}/${id}`;
  const bootTwo = (other, recheck) => bootShip({ rows: [row(), other], arms: (url, opts) => {
    if (url.endsWith(otherUrl(other.id))) return ok({ ...DETAIL, state: { ...DETAIL.state, id: other.id } });
    if (url.endsWith('/api/pr/mergeable') && opts.method === 'POST') return recheck();
    if (url.endsWith('/api/pr') && opts.method === 'POST') return ok({ ...PR_OK, mergeable: recheck.first || 'CONFLICTING' });
    return null;
  } });
  const ship = async (ctx) => {
    restoreAfter(t, ctx.window, '__prMergeRecheckMs');
    ctx.window.__prMergeRecheckMs = 0;
    const modal = await openModal(ctx);
    click(ctx.window, modal.querySelector('.shipit-ok'));
    await settle(ctx.window, 4);
  };
  await checkRows([
    { name: 'a merged run opened after a run that showed "conflicts" shows no pill; reopening the first does not bring it back', run: async () => {
      const merged = row({ id: 'bbbb2222', title: 'Shipped run', pr: MERGED_PR });
      const ctx = await bootTwo(merged, () => ok({ ok: true, mergeable: 'CONFLICTING' }));
      await ship(ctx);
      assert.equal(hdMerge(ctx.window).hidden, false);
      assert.match(hdMerge(ctx.window).textContent, /conflicts/);
      go(ctx.window, `history/${KEY}/${merged.id}`);
      await settle(ctx.window, 6);
      assert.equal(hdMerge(ctx.window).hidden, true, 'the merged run shows no pill');
      assert.equal(hdMerge(ctx.window).textContent, '', 'nothing of the previous run is left in it');
      await openDetail(ctx);
      await settle(ctx.window, 4);
      assert.equal(hdMerge(ctx.window).hidden, true, 'a reopen paints from the data, which has no mergeability');
    } },
    { name: 'a run with its own OPEN PR opened after a run that showed "conflicts" shows no pill of the first', run: async () => {
      const open = row({ id: 'ffff6666', title: 'Open PR run', pr: { state: 'OPEN', url: 'https://x/pull/8', number: 8 } });
      const ctx = await bootTwo(open, () => ok({ ok: true, mergeable: 'CONFLICTING' }));
      await ship(ctx);
      assert.match(hdMerge(ctx.window).textContent, /conflicts/);
      go(ctx.window, `history/${KEY}/${open.id}`);
      await settle(ctx.window, 6);
      assert.equal(hdMerge(ctx.window).hidden, true, 'the pill belongs to the first run, not to every open PR');
      assert.equal(hdMerge(ctx.window).textContent, '');
    } },
    { name: 'the open run\'s PR becoming MERGED hides its pill', run: async () => {
      const ctx = await bootTwo(row({ id: 'cccc3333' }), () => ok({ ok: true, mergeable: 'CONFLICTING' }));
      await ship(ctx);
      assert.match(hdMerge(ctx.window).textContent, /conflicts/);
      ctx.dispatchPr({ token: ctx.prTokens().at(-1), items: [{ projectKey: KEY, id: ROW.id, pr: MERGED_PR }] });
      await settle(ctx.window, 4);
      assert.equal(hdMerge(ctx.window).hidden, true);
    } },
    { name: 'a re-check that answers after the detail moved to another run paints nothing', run: async () => {
      let release; const gate = new Promise((r) => { release = r; });
      const recheck = () => gate.then(() => ok({ ok: true, mergeable: 'CONFLICTING' }));
      recheck.first = 'UNKNOWN';
      const other = row({ id: 'dddd4444', title: 'Another run' });
      const ctx = await bootTwo(other, recheck);
      await ship(ctx);
      assert.match(hdMerge(ctx.window).textContent, /checking/);
      go(ctx.window, `history/${KEY}/${other.id}`);
      await settle(ctx.window, 6);
      assert.equal(hdMerge(ctx.window).hidden, true);
      release();
      await settle(ctx.window, 6);
      assert.equal(ctx.calls.filter((c) => c.url.endsWith('/api/pr/mergeable')).length, 1, 'the re-check did answer');
      assert.equal(hdMerge(ctx.window).hidden, true, 'run A\'s late answer never lands on run B');
    } },
    { name: 'a re-check that answers after the PR merged paints nothing', run: async () => {
      let release; const gate = new Promise((r) => { release = r; });
      const recheck = () => gate.then(() => ok({ ok: true, mergeable: 'CONFLICTING' }));
      recheck.first = 'UNKNOWN';
      const ctx = await bootTwo(row({ id: 'eeee5555' }), recheck);
      await ship(ctx);
      ctx.dispatchPr({ token: ctx.prTokens().at(-1), items: [{ projectKey: KEY, id: ROW.id, pr: MERGED_PR }] });
      await settle(ctx.window, 4);
      release();
      await settle(ctx.window, 6);
      assert.equal(hdMerge(ctx.window).hidden, true);
    } },
  ]);
});

test('PR failure shows the error inside the modal and re-enables confirm, Cancel and Escape', async () => {
  const ctx = await bootShip({
    arms: (url, opts) => (url.endsWith('/api/pr') && opts.method === 'POST'
      ? fail(500, { error: 'push failed' }) : null),
  });
  const modal = await openModal(ctx);
  click(ctx.window, modal.querySelector('.shipit-ok'));
  await settle(ctx.window, 6);
  const alert = cardAlertOf(modal.querySelector('.shipit-card'));
  assert.ok(alert, 'a card alert is shown');
  assert.equal(alert.title, 'Not shipped');
  assert.match(alert.detail, /push failed/);
  const alertEl = modal.querySelector('.shipit-card .card-alert');
  const follows = (a, b) => !!(a.compareDocumentPosition(b) & ctx.window.Node.DOCUMENT_POSITION_FOLLOWING);
  assert.ok(follows(modal.querySelector('.shipit-desc'), alertEl), 'the alert sits below the description box');
  assert.equal(alertEl.nextElementSibling, modal.querySelector('.shipit-actions'), 'just above the buttons');
  assert.equal(modal.querySelector('.shipit-err'), null, 'the old inline slot is gone');
  assert.equal(modal.classList.contains('hidden'), false, 'a failure keeps the modal open');
  assert.equal(modal.querySelector('.shipit-ok').disabled, false, 'confirm is retryable');
  assert.equal(hdPrLink(ctx.window).hidden, true, 'no link for a PR that was never opened');
  assert.equal(modal.querySelector('.shipit-cancel').disabled, false, 'Cancel is live again');
  pressEscape(ctx.window);
  await settle(ctx.window);
  assert.equal(modal.classList.contains('hidden'), true, 'and Escape closes it');
});

test('cancel and Escape close an untouched Ship it without POSTing; a backdrop click never closes it', async () => {
  const ctx = await bootShip({ arms: prArm(PR_OK) });
  const { window } = ctx;
  const modal = await openModal(ctx);
  window.document.getElementById('runs-shell').dataset.layout = 'slide';
  backdropClick(window, modal);
  await settle(window);
  assert.ok(isOpen(window), 'a backdrop click never closes the form');
  const closers = {
    cancel: () => click(window, modal.querySelector('.shipit-cancel')),
    escape: () => pressEscape(window),
  };
  for (const [name, close] of Object.entries(closers)) {
    if (!isOpen(window)) click(window, hdPr(window));
    assert.ok(isOpen(window), `${name}: the modal is open first`);
    close();
    await settle(window);
    assert.equal(isOpen(window), false, `${name} closes the modal`);
    assert.equal(prPosts(ctx).length, 0, `${name} never POSTs /api/pr`);
    assert.ok(window.document.querySelector('#hist-shell').classList.contains('detail-open'),
      `${name} leaves the detail screen open`);
  }
});

test('one confirm click is one POST: a second open or a teardown mid-POST never stacks a second confirm handler', async () => {
  await checkRows([
    { name: 'a second open does not stack a second confirm handler', run: async () => {
      const ctx = await bootShip({ arms: prArm(PR_OK) });
      const modal = await openModal(ctx);
      click(ctx.window, hdPr(ctx.window));
      assert.equal(modal.classList.contains('hidden'), false);
      click(ctx.window, modal.querySelector('.shipit-ok'));
      await settle(ctx.window, 6);
      assert.equal(prPosts(ctx).length, 1, 'one confirm click === one POST');
    } },
    { name: 'a teardown from outside while the POST is in flight cannot stack a second confirm handler', run: async () => {
      let release;
      const hanging = new Promise((r) => { release = r; });
      const ctx = await bootShip({
        arms: (url, opts) => (url.endsWith('/api/pr') && opts.method === 'POST' ? hanging : null),
      });
      const { window } = ctx;
      const modal = await openModal(ctx);
      click(window, modal.querySelector('.shipit-ok'));
      await settle(window);
      assert.equal(modal.querySelector('.shipit-cancel').disabled, true, 'Cancel waits for the answer');
      pressEscape(window);
      assert.ok(isOpen(window), 'so does Escape');
      go(window, 'new');
      await settle(window, 6);
      assert.equal(isOpen(window), false, 'closeHistDetail tears the modal down');
      await openDetail(ctx);
      click(window, hdPr(window));
      assert.ok(isOpen(window), 'the modal re-opens');
      assert.equal(modal.querySelector('.shipit-cancel').disabled, false, 'a fresh open starts with Cancel live');
      release({ ok: true, status: 200, json: async () => PR_OK });
      await settle(window, 6);
      assert.ok(isOpen(window), 'the stale generation must not hide the freshly-opened modal');
      click(window, modal.querySelector('.shipit-ok'));
      await settle(window, 6);
      assert.equal(prPosts(ctx).length, 2, 'two confirm clicks === two POSTs, never three');
    } },
  ]);
});

test('a Create PR that fails after its dialog was left changes nothing in the dialog another run has open by then', async () => {
  const OTHER = row({ id: app.uid('aaaa1111-'), title: 'Another run' });
  const answers = [];
  const ctx = await bootShip({ rows: [row(), OTHER], arms: (url, opts) => {
    if (url.endsWith('/api/pr') && opts.method === 'POST') return new Promise((r) => { answers.push(r); });
    return url.endsWith(`/api/history/${KEY}/${OTHER.id}`) ? ok({ ...DETAIL, state: { ...DETAIL.state, id: OTHER.id } }) : null;
  } });
  const { window } = ctx;
  const modal = await openModal(ctx);
  click(window, modal.querySelector('.shipit-ok'));
  await settle(window);
  await openDetail(ctx, `history/${KEY}/${OTHER.id}`);
  click(window, hdPr(window));
  await settle(window);
  click(window, modal.querySelector('.shipit-ok'));
  await settle(window);
  assert.deepEqual(prPosts(ctx).map((c) => JSON.parse(c.opts.body).id), [ROW.id, OTHER.id], 'both are out');
  answers[0](await fail(500, { error: 'git push failed: denied' }));
  await settle(window, 6);
  assert.deepEqual(['.shipit-ok', '.shipit-cancel'].map((s) => modal.querySelector(s).disabled), [true, true], 'still waiting for its own answer');
  assert.equal(cardAlertOf(modal.querySelector('.shipit-card')), null);
  answers[1](await ok(PR_OK));
  await settle(window, 6);
  assert.equal(isOpen(window), false);
});

test('leaving the detail screen or detail->detail navigation tears the modal down, and Create PR still works after', async () => {
  const OTHER = row({ id: 'aaaa1111', title: 'Another run' });
  const ctx = await bootShip({ rows: [row(), OTHER], arms: prArm(PR_OK) });
  const { window } = ctx;
  await checkRows([
    { name: 'leaving the detail screen closes the modal, and Create PR still works after', run: async () => {
      await openModal(ctx);
      go(window, 'new');
      await settle(window, 6);
      assert.equal(isOpen(window), false, 'navigating away dismisses the overlay');

      await openDetail(ctx);
      click(window, hdPr(window));
      assert.ok(isOpen(window), 'the double-open guard did not leave Create PR permanently dead');
    } },
    { name: 'detail -> detail navigation tears the modal down too', run: async () => {
      await openModal(ctx);
      assert.ok(isOpen(window));

      go(window, `history/${KEY}/${OTHER.id}`);
      await settle(window, 5);
      assert.equal(isOpen(window), false, 'the modal does not outlive the screen it belonged to');
    } },
  ]);
});

test('a successful ship updates the list row, and PR-enrichment hooks repaint the open detail header', async () => {
  await checkRows([
    { name: 'a successful ship updates the LIST row too (no stale Create PR)', run: async () => {
      const OTHER = row({ id: 'aaaa1111', title: 'Another run' });
      const ctx = await bootShip({ rows: [row(), OTHER], arms: prArm(PR_OK) });
      const { window } = ctx;
      const rowSel = `#runs-list .runs-row[data-pipeline-id="${ROW.id}"]`;
      const word = () => window.document.querySelector(`${rowSel} .runs-row-sub`).textContent;
      const modal = await openModal(ctx);
      assert.match(word(), /^Ready to ship\b/, 'no PR yet: the row reads Ready to ship');
      click(window, modal.querySelector('.shipit-ok'));
      await settle(window, 6);

      const listFetches = () => ctx.calls.filter((c) => c.url.endsWith('/api/history')).length;
      const before = listFetches();
      go(window, `history/${KEY}/${OTHER.id}`);
      await settle(window, 6);
      await openDetail(ctx);
      await settle(window, 6);
      assert.equal(listFetches(), before, 'hopping between saved runs does not refetch /api/history');

      assert.ok(window.document.querySelector(rowSel), 'the list row is still there');
      assert.equal(window.document.querySelector(rowSel).dataset.state, 'in-review', 'the row reads the OPEN PR');
      assert.ok(window.document.querySelector(`${rowSel} .runs-pr`), 'its PR chip is on the right');
      assert.equal(hdPr(window).hidden, true, 'the Create-PR button was swapped out');
      assert.equal(hdPrLink(window).hidden, false);
      assert.match(hdPrLink(window).textContent, /View PR/);
    } },
    { name: 'the PR-enrichment hooks repaint the OPEN detail header', run: async () => {
      const prless = row();
      delete prless.pr;
      const ctx = await bootShip({ rows: [prless] });
      const { window } = ctx;
      await openDetail(ctx);
      assert.equal(hdPr(window).hidden, true, 'pr === undefined -> the control stays hidden');

      const token = ctx.prTokens().at(-1);
      assert.ok(token != null, 'the client POSTed a load token');
      ctx.dispatchPr({ token, done: true, items: [] });
      await settle(window);
      assert.equal(hdPr(window).hidden, false, 'the terminal batch reveals Create PR');

      ctx.dispatchPr({
        token,
        items: [{ projectKey: KEY, id: ROW.id, pr: { state: 'MERGED', url: 'https://x/pull/9', number: 9 } }],
      });
      await settle(window);
      assert.equal(hdPr(window).hidden, true);
      assert.equal(hdPrLink(window).textContent, 'View PR');
      assert.equal(hdPrLink(window).querySelector(':scope > .ic svg').innerHTML, ICONS.merge);
    } },
  ]);
});

test('OPEN/MERGED records render links, not the button, even when the merged branch is gone', async () => {
  await checkRows([
    { name: 'OPEN/MERGED records render links, not the button', run: async () => {
      for (const [state, glyph] of [['OPEN', 'pull-request'], ['MERGED', 'merge']]) {
        const ctx = await bootShip({ rows: [row({ pr: { state, url: 'https://x/pull/5' } })] });
        await openDetail(ctx);
        const link = hdPrLink(ctx.window);
        assert.equal(hdPr(ctx.window).hidden, true, `${state}: no Create-PR button`);
        assert.equal(link.hidden, false, `${state}: the link renders`);
        assert.equal(link.textContent, 'View PR');
        assert.ok(link.classList.contains('btn') && !link.classList.contains('btn-primary'), `${state}: ${link.className}`);
        assert.equal(link.querySelector(':scope > .ic svg').innerHTML, ICONS[glyph], state);
        assert.equal(link.querySelector('.ic').style.width, '16px');
        assert.equal(link.classList.contains('merged'), state === 'MERGED');
      }
    } },
    { name: 'a MERGED run whose branch is gone still shows the link', run: async () => {
      const ctx = await bootShip({
        rows: [row({ survived: false, pr: { state: 'MERGED', url: 'https://x/pull/5' } })],
      });
      await openDetail(ctx);
      assert.equal(hdPrLink(ctx.window).hidden, false);
      assert.equal(hdPrLink(ctx.window).textContent, 'View PR');
    } },
  ]);
});

test('Create PR eligibility: never for workspace runs (detail or list, histPrEligible), hidden when gh is unavailable', async () => {
  await checkRows([
    { name: 'a workspace run with no member facts never shows Create PR', run: async () => {
      const ctx = await bootShip({
        rows: [row({ projectKey: WKS_KEY, target: 'workspace' })],
      });
      await openDetail(ctx, wksDetailHash);
      assert.equal(hdPr(ctx.window).hidden, true, 'no Create PR for a workspace run');
      assert.equal(hdPrLink(ctx.window).hidden, true);
    } },
    { name: 'a workspace run cannot reach the ship-it modal from the LIST either', run: async () => {
      const ctx = await bootShip({ rows: [row({ projectKey: WKS_KEY, target: 'workspace' })] });
      go(ctx.window, 'runs');
      await settle(ctx.window);
      const listRow = ctx.window.document.querySelector(
        `#runs-list .runs-row[data-project-key="${WKS_KEY}"][data-pipeline-id="${ROW.id}"]`);
      assert.ok(listRow, 'the workspace row is listed');
      click(ctx.window, listRow);
      await settle(ctx.window, 5);
      assert.equal(ctx.window.location.hash, `#${wksDetailHash}`, 'the row opens its saved page');
      assert.equal(hdPr(ctx.window).hidden, true, 'no Create PR on the workspace run');
      assert.equal(isOpen(ctx.window), false, 'the ship-it modal never opens for a workspace run');
      assert.equal(prPosts(ctx).length, 0, 'and no POST /api/pr is fired');
    } },
    { name: 'histPrEligible: a workspace row is judged by its members, never the primary-only clauses', run: async () => {
      const ctx = await bootShip();
      await openDetail(ctx);
      const { histPrEligible } = ctx.window.__np;
      assert.equal(typeof histPrEligible, 'function', 'the predicate is on the test seam');
      assert.equal(histPrEligible({ survived: true, branch: 'b', sourceBranch: 's' }), true);
      assert.equal(histPrEligible({ survived: true, branch: 'b', sourceBranch: 's', target: 'workspace' }), false);
      assert.equal(histPrEligible({ survived: false, branch: 'b', sourceBranch: 's' }), false);
      assert.equal(histPrEligible({ survived: true, branch: '', sourceBranch: 's' }), false);
      assert.equal(histPrEligible({ survived: true, branch: 'b', sourceBranch: '' }), false);
      assert.equal(histPrEligible(null), false);
    } },
    { name: 'gh unavailable hides Create PR even for an otherwise eligible run', run: async () => {
      const ctx = await bootShip({ gh: false });
      await openDetail(ctx);
      assert.equal(hdPr(ctx.window).hidden, true);
      assert.equal(ctx.window.__np.histPrEligible(ROW), false, 'the predicate reads state.ghAvailable');
    } },
  ]);
});

test('the modal loads project remotes into both selects with server defaults and confirm POSTs the chosen push/base remotes', async () => {
  const ctx = await bootShip({ remotes: FORK_REMOTES, arms: prArm(PR_OK) });
  const modal = await openModal(ctx);
  await checkRows([
    { name: 'the modal loads the project remotes into both selects with the server defaults', run: async () => {
      assert.equal(modal.querySelector('.shipit-remotes').hidden, false);
      const pushSel = modal.querySelector('.shipit-push-remote');
      const baseSel = modal.querySelector('.shipit-base-remote');
      assert.deepEqual(optionValues(pushSel), ['origin', 'upstream']);
      assert.deepEqual([...baseSel.options].map((o) => o.textContent), ['origin (me/repo)', 'upstream (up/repo)']);
      assert.equal(pushSel.value, 'origin');
      assert.equal(baseSel.value, 'upstream');
      assert.equal(pushSel.disabled, false);
      assert.match(modal.querySelector('.shipit-remotes-hint').textContent, /me:worca-cc\/log-ux-fcec04e8 → up\/repo feat\/log-ux/);
      assert.equal(baseSelOf(modal).value, 'feat/log-ux', 'the summary line offers the run\'s source');
      const req = remotesCalls(ctx)[0];
      assert.ok(req && req.url.includes(`projectKey=${KEY}`) && req.url.includes(`id=${ROW.id}`), 'resolved by key + id');
    } },
    { name: 'confirm POSTs the chosen push/base remotes', run: async () => {
      const baseSel = modal.querySelector('.shipit-base-remote');
      baseSel.value = 'origin';
      baseSel.dispatchEvent(new ctx.window.Event('change'));
      assert.equal(modal.querySelector('.shipit-remotes-hint').textContent, '', 'same repo: no cross-repo hint');
      click(ctx.window, modal.querySelector('.shipit-ok'));
      await settle(ctx.window, 6);
      assert.deepEqual(JSON.parse(prPosts(ctx)[0].opts.body),
        { projectDir: '/tmp/proj', projectKey: KEY, id: ROW.id, pushRemote: 'origin', baseRemote: 'origin', baseBranch: 'feat/log-ux' });
      assert.equal(hdPrLink(ctx.window).hidden, false);
    } },
  ]);
});

test('remotes that cannot load: selectors hidden, POST omits them, the known chain is still offered and the pick unlocks after a failed POST', async () => {
  await checkRows([
    { name: 'when the remotes cannot be loaded the selectors stay hidden and the POST omits them', run: async () => {
      const ctx = await bootShip({ remotes: null, arms: prArm(PR_OK) });
      const modal = await openModal(ctx);
      assert.equal(modal.querySelector('.shipit-remotes').hidden, true);
      assert.equal(modal.querySelector('.shipit-base-wrap').hidden, true, 'no chain known: no pick');
      assert.equal(modal.querySelector('.shipit-base').textContent, 'feat/log-ux', 'the plain source text stays');
      click(ctx.window, modal.querySelector('.shipit-ok'));
      await settle(ctx.window, 6);
      assert.deepEqual(JSON.parse(prPosts(ctx)[0].opts.body), { projectDir: '/tmp/proj', projectKey: KEY, id: ROW.id });
      assert.equal(hdPrLink(ctx.window).hidden, false, 'the ship still succeeds on server defaults');
    } },
    { name: 'remotes that cannot be loaded still offer the known chain, and the pick unlocks after a failed POST', run: async () => {
      const ctx = await bootShip({
        arms: (url, opts) => {
          if (/\/api\/pr\/remotes\?/.test(url)) return fail(500, { error: 'git remote failed: x', chain: ['dev', 'nb1', 'feat/log-ux'], defaultBase: 'dev' });
          if (url.endsWith('/api/pr') && opts.method === 'POST') return fail(500, { error: 'gh pr create failed: no such base' });
          return null;
        },
      });
      const modal = await openModal(ctx);
      assert.equal(modal.querySelector('.shipit-remotes').hidden, true, 'no remotes: the remote selects stay hidden');
      assert.equal(modal.querySelector('.shipit-base-wrap').hidden, false, 'the chain is still offered');
      assert.deepEqual(groupsOf(baseSelOf(modal)), [['This chain', ['dev', 'nb1', 'feat/log-ux']]]);
      assert.equal(baseSelOf(modal).value, 'dev');
      click(ctx.window, modal.querySelector('.shipit-ok'));
      assert.equal(baseSelOf(modal).disabled, true, 'locked while the POST is in flight');
      await settle(ctx.window, 6);
      assert.deepEqual(JSON.parse(prPosts(ctx)[0].opts.body), { projectDir: '/tmp/proj', projectKey: KEY, id: ROW.id, baseBranch: 'dev' });
      assert.match(cardAlertOf(modal.querySelector('.shipit-card')).detail, /no such base/, 'gh\'s error surfaces in the dialog');
      assert.equal(baseSelOf(modal).disabled, false, 'unlocked for a retry with another base');
    } },
  ]);
});

test('remote selects: disabled while the POST is in flight (re-enabled on failure); late remotes never touch a re-opened modal or unlock an in-flight confirm', async () => {
  await checkRows([
    { name: 'a remotes response that lands after cancel does not touch a re-opened modal', run: async () => {
      let release;
      const hanging = new Promise((r) => { release = r; });
      let n = 0;
      const ctx = await bootShip({
        arms: (url) => (/\/api\/pr\/remotes\?/.test(url) && ++n === 1 ? hanging : null),
      });
      const { window } = ctx;
      await openDetail(ctx);
      click(window, hdPr(window));
      click(window, modalOf(window).querySelector('.shipit-cancel'));
      click(window, hdPr(window));
      await settle(window);
      const modal = modalOf(window);
      assert.deepEqual(optionValues(modal.querySelector('.shipit-push-remote')), ['origin']);
      release({ ok: true, status: 200, json: async () => FORK_REMOTES });
      await settle(window, 3);
      assert.deepEqual(optionValues(modal.querySelector('.shipit-push-remote')), ['origin'],
        'the stale generation must not repopulate the new generation');
      assert.equal(remotesCalls(ctx).length, 2);
    } },
    { name: 'selects are disabled while the POST is in flight and re-enabled on failure', run: async () => {
      const ctx = await bootShip({
        arms: (url, opts) => (url.endsWith('/api/pr') && opts.method === 'POST' ? fail(500, { error: 'git push failed: denied' }) : null),
      });
      const modal = await openModal(ctx);
      const sel = modal.querySelector('.shipit-push-remote');
      click(ctx.window, modal.querySelector('.shipit-ok'));
      assert.equal(sel.disabled, true, 'locked while the POST is in flight');
      assert.equal(baseSelOf(modal).disabled, true, 'the base pick is locked with it');
      await settle(ctx.window, 6);
      assert.equal(sel.disabled, false, 'unlocked so the user can pick another remote and retry');
      assert.equal(baseSelOf(modal).disabled, false);
      assert.match(cardAlertOf(modal.querySelector('.shipit-card')).detail, /push failed/);
    } },
    { name: 'remotes that arrive after confirm was pressed stay disabled until that POST settles', run: async () => {
      let releaseRemotes;
      const remotesGate = new Promise((r) => { releaseRemotes = r; });
      let releasePost;
      const postGate = new Promise((r) => { releasePost = r; });
      const ctx = await bootShip({
        arms: (url, opts) => {
          if (/\/api\/pr\/remotes\?/.test(url)) return remotesGate;
          if (url.endsWith('/api/pr') && opts.method === 'POST') return postGate.then(() => fail(500, { error: 'git push failed: denied' }));
          return null;
        },
      });
      await openDetail(ctx);
      click(ctx.window, hdPr(ctx.window));
      const modal = modalOf(ctx.window);
      click(ctx.window, modal.querySelector('.shipit-ok'));
      releaseRemotes({ ok: true, status: 200, json: async () => FORK_REMOTES });
      await settle(ctx.window, 3);
      assert.equal(modal.querySelector('.shipit-remotes').hidden, false, 'the list still paints');
      assert.equal(modal.querySelector('.shipit-push-remote').disabled, true, 'but stays locked under the in-flight POST');
      assert.equal(baseSelOf(modal).disabled, true, 'the base pick too');
      assert.deepEqual(JSON.parse(prPosts(ctx)[0].opts.body), { projectDir: '/tmp/proj', projectKey: KEY, id: ROW.id },
        'that POST went out without the fields (server defaults)');
      releasePost();
      await settle(ctx.window, 6);
      assert.equal(modal.querySelector('.shipit-push-remote').disabled, false, 'unlocked once the POST failed');
    } },
  ]);
});

test('base branch: a chained run preselects and POSTs the chain root; an unchained run offers its source first', async () => {
  await checkRows([
    { name: 'a chained run preselects the chain root and POSTs it as baseBranch', run: async () => {
      const ctx = await bootShip({ remotes: CHAIN_REMOTES, arms: prArm(PR_OK) });
      const modal = await openModal(ctx);
      const sel = baseSelOf(modal);
      assert.equal(modal.querySelector('.shipit-base-wrap').hidden, false);
      assert.deepEqual(groupsOf(sel), [
        ['This chain', ['dev', 'nb1', 'feat/log-ux']],
        ['Branches on upstream', ['main', 'release']],
      ]);
      assert.equal(sel.value, 'dev', 'the chain ROOT, not the direct source');
      assert.equal(sel.disabled, false);
      assert.match(modal.querySelector('.shipit-remotes-hint').textContent, /→ up\/repo dev$/, 'the hint names the chosen base');
      click(ctx.window, modal.querySelector('.shipit-ok'));
      await settle(ctx.window, 6);
      assert.deepEqual(JSON.parse(prPosts(ctx)[0].opts.body),
        { projectDir: '/tmp/proj', projectKey: KEY, id: ROW.id, pushRemote: 'origin', baseRemote: 'upstream', baseBranch: 'dev' });
    } },
    { name: 'a run outside a chain offers its source first, with no "This chain" group', run: async () => {
      const ctx = await bootShip();
      const modal = await openModal(ctx);
      assert.deepEqual(groupsOf(baseSelOf(modal)), [[null, ['feat/log-ux']], ['Branches on origin', ['main']]]);
      assert.equal(baseSelOf(modal).value, 'feat/log-ux');
    } },
  ]);
});

test('switching the base remote re-lists its branches and keeps a pick that still exists', async () => {
  const ctx = await bootShip({ remotes: CHAIN_REMOTES, arms: prArm(PR_OK) });
  const { window } = ctx;
  const modal = await openModal(ctx);
  const sel = baseSelOf(modal);
  const remoteSel = modal.querySelector('.shipit-base-remote');
  const pick = (v) => { sel.value = v; sel.dispatchEvent(new window.Event('change')); };
  const toRemote = (v) => { remoteSel.value = v; remoteSel.dispatchEvent(new window.Event('change')); };

  pick('release');
  assert.match(modal.querySelector('.shipit-remotes-hint').textContent, /→ up\/repo release$/);
  toRemote('origin');
  assert.deepEqual(groupsOf(sel), [['This chain', ['dev', 'nb1', 'feat/log-ux']], ['Branches on origin', ['main', 'mine']]]);
  assert.equal(sel.value, 'dev', 'origin has no release: back to the default');
  pick('main');
  toRemote('upstream');
  assert.equal(sel.value, 'main', 'a pick the new remote still has is kept');
  pick('nb1');
  toRemote('origin');
  assert.equal(sel.value, 'nb1', 'a chain branch is always kept');
  assert.equal(remotesCalls(ctx).length, 1, 'the branches came with the remotes: no refetch');
  click(window, modal.querySelector('.shipit-ok'));
  await settle(window, 6);
  assert.equal(JSON.parse(prPosts(ctx)[0].opts.body).baseBranch, 'nb1');
});

const descOf = (modal) => modal.querySelector('.shipit-desc-input');
const previewOf = (modal) => modal.querySelector('.shipit-desc-preview');
const genBtnOf = (modal) => modal.querySelector('.shipit-generate');
const stopBtnOf = (modal) => modal.querySelector('.shipit-generate-stop');
const descErrOf = (modal) => modal.querySelector('.shipit-desc-err');
const tabOf = (modal, mode) => modal.querySelector(`.shipit-desc-tab[data-mode="${mode}"]`);
const describeCalls = (ctx) => ctx.calls.filter((c) => c.url.endsWith('/api/pr/describe'));
const typeInto = (window, ta, value) => { ta.value = value; ta.dispatchEvent(new window.Event('input', { bubbles: true })); };
const confirmOpen = (w) => !w.document.getElementById('confirm-modal').classList.contains('hidden');
const escape = (w) => w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
function gatedDescribe({ honorAbort = true } = {}) {
  const g = { signals: [], releases: [] };
  g.arm = (url, opts) => {
    if (!url.endsWith('/api/pr/describe')) return null;
    g.signals.push(opts.signal);
    return new Promise((resolve, reject) => {
      g.releases.push((body, status = 200) => resolve({ ok: status < 400, status, json: async () => body }));
      if (honorAbort) opts.signal?.addEventListener('abort', () => { const e = new Error('The operation was aborted.'); e.name = 'AbortError'; reject(e); });
    });
  };
  g.release = (body, status) => g.releases[g.releases.length - 1](body, status);
  return g;
}

test('description: Preview renders markdown, Write restores raw text; confirm reads it at click time and sends body only when non-empty', async () => {
  let n = 0;
  const ctx = await bootShip({
    hooks: { askMarkdown: realMarkdown },
    arms: (url, opts) => (url.endsWith('/api/pr') && opts.method === 'POST'
      ? (++n === 1 ? fail(500, { error: 'git push failed: denied' }) : ok(PR_OK)) : null),
  });
  const modal = await openModal(ctx);
  await checkRows([
    { name: 'Preview renders the draft as markdown, Write brings the raw text back', run: async () => {
      typeInto(ctx.window, descOf(modal), '## Summary\n\nRetries **twice**.');
      click(ctx.window, tabOf(modal, 'preview'));
      await settle(ctx.window, 6);
      assert.equal(tabOf(modal, 'preview').getAttribute('aria-selected'), 'true');
      assert.equal(descOf(modal).hidden, true);
      assert.equal(previewOf(modal).hidden, false);
      assert.equal(previewOf(modal).querySelector('h2')?.textContent, 'Summary', 'rendered through the page markdown pipeline');
      assert.equal(previewOf(modal).querySelector('strong')?.textContent, 'twice');
      click(ctx.window, tabOf(modal, 'text'));
      assert.equal(descOf(modal).hidden, false);
      assert.equal(previewOf(modal).hidden, true);
      assert.equal(descOf(modal).value, '## Summary\n\nRetries **twice**.', 'Write loses nothing');
    } },
    { name: 'confirm reads the description at click time and sends `body` only when it is non-empty', run: async () => {
      typeInto(ctx.window, descOf(modal), '  \n ');
      click(ctx.window, modal.querySelector('.shipit-ok'));
      await settle(ctx.window, 6);
      assert.ok(!('body' in JSON.parse(prPosts(ctx)[0].opts.body)), 'a blank description sends no body: today\'s PR');
      typeInto(ctx.window, descOf(modal), '## Summary\nShips it.');
      click(ctx.window, modal.querySelector('.shipit-ok'));
      await settle(ctx.window, 6);
      assert.deepEqual(JSON.parse(prPosts(ctx)[1].opts.body),
        { projectDir: '/tmp/proj', projectKey: KEY, id: ROW.id, pushRemote: 'origin', baseRemote: 'origin', baseBranch: 'feat/log-ux', body: '## Summary\nShips it.' });
      assert.equal(isOpen(ctx.window), false);
    } },
  ]);
});

test('Generate with AI posts the run + base branch, reads "Generating…" while in flight, then fills the description', async () => {
  const g = gatedDescribe();
  const ctx = await bootShip({ arms: g.arm });
  const modal = await openModal(ctx);
  click(ctx.window, genBtnOf(modal));
  await settle(ctx.window);
  assert.equal(describeCalls(ctx).length, 1);
  assert.deepEqual(JSON.parse(describeCalls(ctx)[0].opts.body),
    { projectDir: '/tmp/proj', projectKey: KEY, id: ROW.id, baseBranch: 'feat/log-ux', baseRemote: 'origin' });
  assert.equal(genBtnOf(modal).disabled, true);
  assert.equal(genBtnOf(modal).textContent, 'Generating…');
  assert.equal(stopBtnOf(modal).hidden, false, 'a generation in flight can be stopped');
  click(ctx.window, genBtnOf(modal));
  assert.equal(describeCalls(ctx).length, 1, 'a second click while in flight sends nothing');
  g.release({ ok: true, body: '## Summary\nRetries fetch.' });
  await settle(ctx.window, 6);
  assert.equal(descOf(modal).value, '## Summary\nRetries fetch.');
  assert.equal(genBtnOf(modal).disabled, false);
  assert.equal(genBtnOf(modal).textContent, 'Generate');
  assert.equal(stopBtnOf(modal).hidden, true);
  assert.equal(isOpen(ctx.window), true, 'nothing is submitted: the text waits for the user');
  assert.equal(prPosts(ctx).length, 0);
});

test('Generate with AI locks the description while in flight and unlocks on landing and on Stop', async () => {
  const g = gatedDescribe();
  const ctx = await bootShip({ arms: g.arm });
  const modal = await openModal(ctx);
  assert.equal(descOf(modal).readOnly, false);
  click(ctx.window, genBtnOf(modal)); await settle(ctx.window);
  assert.equal(descOf(modal).readOnly, true);
  g.release({ ok: true, body: 'Drafted.' }); await settle(ctx.window, 6);
  assert.equal(descOf(modal).readOnly, false);
  click(ctx.window, genBtnOf(modal)); await settle(ctx.window);
  click(ctx.window, ctx.window.document.getElementById('confirm-ok')); await settle(ctx.window);
  assert.equal(descOf(modal).readOnly, true, 'locked again for the second draft');
  click(ctx.window, stopBtnOf(modal)); await settle(ctx.window, 6);
  assert.equal(descOf(modal).readOnly, false, 'Stop lifts the lock');
});

test('Generate over a draft asks first: Escape on that confirm keeps the draft AND the modal; Replace overwrites it', async () => {
  const g = gatedDescribe();
  const ctx = await bootShip({ arms: g.arm });
  const modal = await openModal(ctx);
  typeInto(ctx.window, descOf(modal), 'my own words');
  click(ctx.window, genBtnOf(modal));
  await settle(ctx.window);
  assert.equal(confirmOpen(ctx.window), true, 'a draft is never replaced without asking');
  assert.equal(describeCalls(ctx).length, 0, 'nothing generated before the answer');
  escape(ctx.window);
  await settle(ctx.window);
  assert.equal(confirmOpen(ctx.window), false);
  assert.equal(isOpen(ctx.window), true, 'Escape closes the confirm only, not the ship-it modal under it');
  assert.equal(describeCalls(ctx).length, 0);
  assert.equal(descOf(modal).value, 'my own words');

  click(ctx.window, genBtnOf(modal));
  await settle(ctx.window);
  click(ctx.window, ctx.window.document.getElementById('confirm-ok'));
  await settle(ctx.window);
  assert.equal(describeCalls(ctx).length, 1);
  g.release({ ok: true, body: 'Generated.' });
  await settle(ctx.window, 6);
  assert.equal(descOf(modal).value, 'Generated.');
});

test('Stop or closing the modal aborts an in-flight generation; a late response never writes into a re-opened modal', async () => {
  await checkRows([
    { name: 'Stop aborts an in-flight generation: the button resets, no error, the description is untouched', run: async () => {
      const g = gatedDescribe();
      const ctx = await bootShip({ arms: g.arm });
      const modal = await openModal(ctx);
      click(ctx.window, genBtnOf(modal));
      await settle(ctx.window);
      assert.equal(g.signals[0].aborted, false);
      click(ctx.window, stopBtnOf(modal));
      await settle(ctx.window, 6);
      assert.equal(g.signals[0].aborted, true, 'the request is cancelled (AbortController)');
      assert.equal(genBtnOf(modal).disabled, false);
      assert.equal(genBtnOf(modal).textContent, 'Generate');
      assert.equal(stopBtnOf(modal).hidden, true);
      assert.equal(descErrOf(modal).hidden, true, 'a stop is not an error');
      assert.equal(descOf(modal).value, '');
      assert.equal(isOpen(ctx.window), true);
    } },
    { name: 'closing the modal aborts the generation, and a late response never writes into a re-opened modal', run: async () => {
      const g = gatedDescribe({ honorAbort: false });
      const ctx = await bootShip({ arms: g.arm });
      const { window } = ctx;
      const modal = await openModal(ctx);
      click(window, genBtnOf(modal));
      await settle(window);
      click(window, modal.querySelector('.shipit-cancel'));
      assert.equal(g.signals[0].aborted, true, 'closing the modal cancels the request');
      click(window, hdPr(window));
      await settle(window);
      assert.equal(genBtnOf(modal).textContent, 'Generate', 'the new open starts idle');
      g.release({ ok: true, body: 'stale text' });
      await settle(window, 6);
      assert.equal(descOf(modal).value, '', 'the stale response must not fill the new modal');
      assert.equal(genBtnOf(modal).disabled, false);
      assert.equal(descErrOf(modal).hidden, true);
      click(window, genBtnOf(modal));
      await settle(window);
      escape(window);
      click(window, hdPr(window));
      await settle(window);
      g.release({ error: 'boom' }, 500);
      await settle(window, 6);
      assert.equal(descErrOf(modal).hidden, true, 'a stale failure paints nothing either');
      assert.equal(genBtnOf(modal).textContent, 'Generate');
    } },
  ]);
});

const pickBase = (window, modal, v) => { const sel = baseSelOf(modal); sel.value = v; sel.dispatchEvent(new window.Event('change')); };
const lastDescribe = (ctx) => JSON.parse(describeCalls(ctx).at(-1).opts.body);

test('another target re-drafts a draft nobody edited: the new base and remote, no confirm, the text replaced', async () => {
  const g = gatedDescribe();
  const ctx = await bootShip({ remotes: CHAIN_REMOTES, arms: g.arm });
  const { window } = ctx;
  const modal = await openModal(ctx);
  click(window, genBtnOf(modal)); await settle(window);
  assert.deepEqual([lastDescribe(ctx).baseBranch, lastDescribe(ctx).baseRemote], ['dev', 'upstream']);
  g.release({ ok: true, body: 'Into dev.' }); await settle(window, 6);

  pickBase(window, modal, 'release'); await settle(window);
  assert.equal(describeCalls(ctx).length, 2, 'the draft was for dev');
  assert.equal(lastDescribe(ctx).baseBranch, 'release');
  assert.equal(confirmOpen(window), false, 'its own draft is replaced without asking');
  assert.equal(genBtnOf(modal).textContent, 'Generating…');
  g.release({ ok: true, body: 'Into release.' }); await settle(window, 6);
  assert.equal(descOf(modal).value, 'Into release.');

  const remoteSel = modal.querySelector('.shipit-base-remote');
  remoteSel.value = 'origin'; remoteSel.dispatchEvent(new window.Event('change')); await settle(window);
  assert.equal(describeCalls(ctx).length, 3, 'another remote is another target');
  assert.deepEqual([lastDescribe(ctx).baseBranch, lastDescribe(ctx).baseRemote], ['dev', 'origin'], 'the branch the pick landed on');
  g.release({ ok: true, body: 'Into origin dev.' }); await settle(window, 6);
  assert.equal(descOf(modal).value, 'Into origin dev.');
});

test('another target leaves the description alone when the user wrote it, edited the draft, or there is none', async () => {
  await checkRows([
    { name: 'no draft: nothing is generated', run: async () => {
      const g = gatedDescribe();
      const ctx = await bootShip({ remotes: CHAIN_REMOTES, arms: g.arm });
      const modal = await openModal(ctx);
      pickBase(ctx.window, modal, 'release'); await settle(ctx.window);
      assert.equal(describeCalls(ctx).length, 0);
      assert.equal(descOf(modal).value, '');
    } },
    { name: 'the user\'s own words: kept', run: async () => {
      const g = gatedDescribe();
      const ctx = await bootShip({ remotes: CHAIN_REMOTES, arms: g.arm });
      const modal = await openModal(ctx);
      typeInto(ctx.window, descOf(modal), 'my own words');
      pickBase(ctx.window, modal, 'release'); await settle(ctx.window);
      assert.equal(describeCalls(ctx).length, 0);
      assert.equal(descOf(modal).value, 'my own words');
    } },
    { name: 'a draft the user edited: kept', run: async () => {
      const g = gatedDescribe();
      const ctx = await bootShip({ remotes: CHAIN_REMOTES, arms: g.arm });
      const modal = await openModal(ctx);
      click(ctx.window, genBtnOf(modal)); await settle(ctx.window);
      g.release({ ok: true, body: 'Into dev.' }); await settle(ctx.window, 6);
      typeInto(ctx.window, descOf(modal), 'Into dev. Plus my note.');
      pickBase(ctx.window, modal, 'release'); await settle(ctx.window);
      assert.equal(describeCalls(ctx).length, 1);
      assert.equal(descOf(modal).value, 'Into dev. Plus my note.');
      assert.equal(confirmOpen(ctx.window), false);
    } },
    { name: 'the same target picked again: nothing is generated', run: async () => {
      const g = gatedDescribe();
      const ctx = await bootShip({ remotes: CHAIN_REMOTES, arms: g.arm });
      const modal = await openModal(ctx);
      click(ctx.window, genBtnOf(modal)); await settle(ctx.window);
      g.release({ ok: true, body: 'Into dev.' }); await settle(ctx.window, 6);
      pickBase(ctx.window, modal, 'dev'); await settle(ctx.window);
      assert.equal(describeCalls(ctx).length, 1);
    } },
  ]);
});

test('another target while a draft is in flight: that request is dropped and the draft starts again for the new one', async () => {
  const g = gatedDescribe({ honorAbort: false });
  const ctx = await bootShip({ remotes: CHAIN_REMOTES, arms: g.arm });
  const { window } = ctx;
  const modal = await openModal(ctx);
  click(window, genBtnOf(modal)); await settle(window);
  pickBase(window, modal, 'release'); await settle(window);
  assert.equal(g.signals[0].aborted, true, 'the dev draft is abandoned');
  assert.equal(describeCalls(ctx).length, 2);
  assert.equal(lastDescribe(ctx).baseBranch, 'release');
  assert.equal(genBtnOf(modal).textContent, 'Generating…');
  g.releases[0]({ ok: true, body: 'Into dev, late.' }); await settle(window, 6);
  assert.equal(descOf(modal).value, '', 'the answer for the old target writes nothing');
  g.release({ ok: true, body: 'Into release.' }); await settle(window, 6);
  assert.equal(descOf(modal).value, 'Into release.');
  assert.equal(genBtnOf(modal).textContent, 'Generate');
});

const appSettingsArm = (settings) => (url) => (url.endsWith('/api/settings') ? ok(settings) : null);
const withArms = (...arms) => (url, opts, box) => arms.reduce((r, a) => r || a(url, opts, box), null);

test('autoGeneratePrDescription on: opening drafts once with the chosen base, no confirm; the draft alone is not a change', async () => {
  const g = gatedDescribe();
  const ctx = await bootShip({ arms: withArms(appSettingsArm({ autoGeneratePrDescription: true }), g.arm) });
  const { window } = ctx;
  const modal = await openModal(ctx);
  await settle(window, 6);
  assert.equal(describeCalls(ctx).length, 1, 'one draft per open');
  assert.deepEqual(JSON.parse(describeCalls(ctx)[0].opts.body),
    { projectDir: '/tmp/proj', projectKey: KEY, id: ROW.id, baseBranch: 'feat/log-ux', baseRemote: 'origin' });
  assert.equal(confirmOpen(window), false, 'an empty description is never asked about');
  assert.equal(genBtnOf(modal).textContent, 'Generating…');
  assert.equal(stopBtnOf(modal).hidden, false, 'the automatic draft can be stopped');
  g.release({ ok: true, body: '## Summary\nDrafted.' });
  await settle(window, 6);
  assert.equal(descOf(modal).value, '## Summary\nDrafted.');
  assert.equal(genBtnOf(modal).disabled, false, 'Generate is offered again');
  assert.equal(describeCalls(ctx).length, 1);
  pressEscape(window);
  await settle(window);
  assert.equal(discardPrompt(window.document), null, 'the automatic draft is not a user edit');
  assert.equal(isOpen(window), false);
});

test('autoGeneratePrDescription off or unset: opening sends no draft request', async () => {
  await checkRows([false, undefined].map((on) => ({ name: `setting ${on}`, run: async () => {
    const g = gatedDescribe();
    const ctx = await bootShip({ arms: withArms(appSettingsArm(on === undefined ? {} : { autoGeneratePrDescription: on }), g.arm) });
    const modal = await openModal(ctx);
    await settle(ctx.window, 6);
    assert.equal(describeCalls(ctx).length, 0);
    assert.equal(genBtnOf(modal).textContent, 'Generate');
  } })));
});

test('autoGeneratePrDescription: closing mid-draft aborts it cleanly; words typed before the remotes load skip it', async () => {
  await checkRows([
    { name: 'Cancel while the automatic draft is in flight aborts the request', run: async () => {
      const g = gatedDescribe({ honorAbort: false });
      const ctx = await bootShip({ arms: withArms(appSettingsArm({ autoGeneratePrDescription: true }), g.arm) });
      const { window } = ctx;
      const modal = await openModal(ctx);
      await settle(window, 6);
      assert.equal(describeCalls(ctx).length, 1);
      click(window, modal.querySelector('.shipit-cancel'));
      assert.equal(isOpen(window), false);
      assert.equal(g.signals[0].aborted, true, 'closing the dialog cancels the draft');
      g.release({ ok: true, body: 'late text' });
      await settle(window, 6);
      assert.equal(descOf(modal).value, '', 'a late answer writes nothing');
      assert.equal(descErrOf(modal).hidden, true);
    } },
    { name: 'a dialog closed before the setting was read asks for no draft; opened again it asks for one', run: async () => {
      const g = gatedDescribe();
      const reads = [];
      const held = (url) => (url.endsWith('/api/settings') ? new Promise((r) => { reads.push(async () => r(await ok({ autoGeneratePrDescription: true }))); }) : null);
      const ctx = await bootShip({ arms: withArms(held, g.arm) });
      const { window } = ctx;
      const land = async () => { for (const read of reads.splice(0)) await read(); await settle(window, 6); };
      const modal = await openModal(ctx);
      click(window, modal.querySelector('.shipit-cancel'));
      await land();
      assert.deepEqual([describeCalls(ctx).length, descOf(modal).readOnly], [0, false], 'closed: nobody waits for a draft');
      for (const last of [false, true]) {
        click(window, hdPr(window));
        await settle(window);
        if (!last) click(window, modal.querySelector('.shipit-cancel'));
      }
      await land();
      assert.equal(describeCalls(ctx).length, 1, 'only the dialog on screen asks');
    } },
    { name: 'a description typed before the remotes answer is kept: no draft, no confirm', run: async () => {
      const g = gatedDescribe();
      let releaseRemotes;
      const held = (url) => (/\/api\/pr\/remotes\?/.test(url)
        ? new Promise((r) => { releaseRemotes = () => r({ ok: true, status: 200, json: async () => REMOTES }); }) : null);
      const ctx = await bootShip({ arms: withArms(held, appSettingsArm({ autoGeneratePrDescription: true }), g.arm) });
      const { window } = ctx;
      const modal = await openModal(ctx);
      typeInto(window, descOf(modal), 'my own words');
      releaseRemotes();
      await settle(window, 8);
      assert.equal(describeCalls(ctx).length, 0);
      assert.equal(confirmOpen(window), false);
      assert.equal(descOf(modal).value, 'my own words');
    } },
  ]);
});

test('Ship it: a written description is a change — Escape asks (Keep editing keeps the words, Discard closes); Cancel closes at once', async () => {
  const ctx = await bootShip({ arms: prArm(PR_OK) });
  const { window } = ctx;
  const doc = window.document;
  const modal = await openModal(ctx);
  typeInto(window, descOf(modal), 'my own words');
  pressEscape(window);
  assert.ok(discardPrompt(doc), 'asks first');
  keepEditing(doc);
  await settle(window);
  assert.ok(isOpen(window));
  assert.equal(descOf(modal).value, 'my own words');
  pressEscape(window);
  discardChanges(doc);
  await settle(window);
  assert.equal(isOpen(window), false);
  assert.equal(prPosts(ctx).length, 0);
  click(window, hdPr(window));
  typeInto(window, descOf(modal), 'again');
  click(window, modal.querySelector('.shipit-cancel'));
  assert.equal(isOpen(window), false, 'Cancel never asks');
  assert.equal(discardPrompt(doc), null);
});

test('Ship it: the remotes it filled in after opening are not a change — a backdrop click, a select or a tab then Escape closes; a changed pick asks', async () => {
  const shipIt = async () => {
    const ctx = await bootShip({ remotes: FORK_REMOTES, arms: prArm(PR_OK) });
    const modal = await openModal(ctx);
    assert.equal(modal.querySelector('.shipit-remotes').hidden, false, 'the remotes landed after the dialog opened');
    return { window: ctx.window, modal };
  };
  await checkRows([
    ...[
      ['a backdrop click', (w, m) => backdropClick(w, m)],
      ['a click on the push-remote select that picks nothing', (w, m) => click(w, m.querySelector('.shipit-push-remote'))],
      ['a press of the Preview tab', (w, m) => click(w, tabOf(m, 'preview'))],
    ].map(([what, act]) => ({ name: `${what}, then Escape: closes without asking`, run: async () => {
      const { window, modal } = await shipIt();
      act(window, modal);
      await settle(window);
      pressEscape(window);
      assert.equal(discardPrompt(window.document), null, 'nothing the user changed');
      assert.equal(isOpen(window), false);
    } })),
    { name: 'a changed pick asks', run: async () => {
      const { window, modal } = await shipIt();
      const sel = modal.querySelector('.shipit-base-remote');
      sel.value = 'origin';
      sel.dispatchEvent(new window.Event('change', { bubbles: true }));
      pressEscape(window);
      assert.ok(discardPrompt(window.document), 'asks first');
      assert.ok(isOpen(window));
    } },
    { name: 'words typed before the remotes landed still ask, and not once they are gone again', run: async () => {
      let release;
      const remotesGate = new Promise((r) => { release = r; });
      const ctx = await bootShip({ arms: (url) => (/\/api\/pr\/remotes\?/.test(url) ? remotesGate : null) });
      const { window } = ctx;
      await openDetail(ctx);
      click(window, hdPr(window));
      click(window, tabOf(modalOf(window), 'preview'));
      click(window, tabOf(modalOf(window), 'text'));
      typeInto(window, descOf(modalOf(window)), 'my own words');
      release({ ok: true, status: 200, json: async () => FORK_REMOTES });
      await settle(window);
      assert.equal(modalOf(window).querySelector('.shipit-remotes').hidden, false, 'the remotes landed after the typing');
      pressEscape(window);
      assert.ok(discardPrompt(window.document), 'the late fill never hides what was typed');
      keepEditing(window.document);
      await settle(window);
      typeInto(window, descOf(modalOf(window)), '');
      pressEscape(window);
      assert.deepEqual([discardPrompt(window.document), isOpen(window)], [null, false], 'nothing is changed any more');
    } },
  ]);
});

test('Create PR: a draft the person asked for is their change whatever loads meanwhile; one a setting made is not', async () => {
  const held = (match, body) => {
    let release;
    const gate = new Promise((r) => { release = r; });
    return { arm: (url) => (match(url) ? gate.then(() => ok(body)) : null), release };
  };
  const isRemotes = (url) => /\/api\/pr\/remotes\?/.test(url);
  const isSettings = (url) => url.endsWith(`/api/projects/${KEY}/settings`);
  const WATCH_ON = { effective: { watchNewPrs: { value: true, source: 'project' } } };
  const open = async (o) => {
    const ctx = await bootShip(o);
    await openDetail(ctx);
    click(ctx.window, hdPr(ctx.window));
    await settle(ctx.window);
    return { window: ctx.window, modal: modalOf(ctx.window) };
  };
  await checkRows([
    { name: 'Generate, then the remotes come', run: async () => {
      const g = gatedDescribe({ honorAbort: false });
      const remotes = held(isRemotes, FORK_REMOTES);
      const { window, modal } = await open({ arms: withArms(remotes.arm, g.arm) });
      click(window, genBtnOf(modal));
      remotes.release(); await settle(window, 6);
      g.release({ ok: true, body: 'Drafted.' }); await settle(window, 6);
      assert.equal(descOf(modal).value, 'Drafted.');
      pressEscape(window);
      assert.ok(discardPrompt(window.document) && isOpen(window));
    } },
    { name: 'Generate, then the project\'s Watch setting comes', run: async () => {
      const g = gatedDescribe();
      const settings = held(isSettings, WATCH_ON);
      const { window, modal } = await open({ arms: withArms(settings.arm, g.arm) });
      click(window, genBtnOf(modal));
      settings.release(); await settle(window, 4);
      assert.equal(watchBox(modal).checked, true);
      g.release({ ok: true, body: 'Drafted.' }); await settle(window, 6);
      pressEscape(window);
      assert.ok(discardPrompt(window.document) && isOpen(window));
    } },
    { name: 'Generate, then the base branch changed and changed back', run: async () => {
      const g = gatedDescribe({ honorAbort: false });
      const { window, modal } = await open({ remotes: CHAIN_REMOTES, arms: g.arm });
      const start = baseSelOf(modal).value;
      click(window, genBtnOf(modal)); await settle(window);
      pickBase(window, modal, 'release'); await settle(window);
      pickBase(window, modal, start); await settle(window);
      g.release({ ok: true, body: 'Drafted.' }); await settle(window, 6);
      assert.equal(descOf(modal).value, 'Drafted.');
      pressEscape(window);
      assert.ok(discardPrompt(window.document) && isOpen(window));
    } },
    { name: 'a tab pressed, then the automatic draft comes: nothing to ask about', run: async () => {
      const g = gatedDescribe();
      const { window, modal } = await open({ arms: withArms(appSettingsArm({ autoGeneratePrDescription: true }), g.arm) });
      await settle(window, 6);
      for (const mode of ['preview', 'text']) click(window, tabOf(modal, mode));
      g.release({ ok: true, body: 'Drafted.' }); await settle(window, 6);
      assert.equal(descOf(modal).value, 'Drafted.');
      pressEscape(window);
      assert.deepEqual([discardPrompt(window.document), isOpen(window)], [null, false]);
    } },
    { name: 'a tab pressed, then the project\'s Watch setting comes: nothing to ask about', run: async () => {
      const settings = held(isSettings, WATCH_ON);
      const { window, modal } = await open({ arms: settings.arm });
      for (const mode of ['preview', 'text']) click(window, tabOf(modal, mode));
      settings.release(); await settle(window, 4);
      assert.equal(watchBox(modal).checked, true);
      pressEscape(window);
      assert.deepEqual([discardPrompt(window.document), isOpen(window)], [null, false]);
    } },
    ...[false, true].map((early) => ({ name: `a release version confirmed ${early ? 'before' : 'after'} the remotes come`, run: async () => {
      const remotes = held(isRemotes, FORK_REMOTES);
      const { window, modal } = await open({ arms: remotes.arm });
      if (!early) { remotes.release(); await settle(window, 6); }
      click(window, modal.querySelector('.release-row-add'));
      const version = modal.querySelector('.release-row-input');
      version.value = 'v2.0.0';
      version.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      assert.match(modal.querySelector('.release-row-text').textContent, /v2\.0\.0/);
      if (early) { remotes.release(); await settle(window, 6); }
      pressEscape(window);
      assert.ok(discardPrompt(window.document) && isOpen(window));
    } })),
  ]);
});

test('every open starts fresh: default base pick, empty description on the Write tab', async () => {
  const ctx = await bootShip({
    remotes: CHAIN_REMOTES,
    arms: (url) => (url.endsWith('/api/pr/describe') ? fail(500, { error: 'boom' }) : null),
  });
  const { window } = ctx;
  const modal = await openModal(ctx);
  await checkRows([
    { name: 'a re-open starts from the fresh default, not the previous pick', run: async () => {
      baseSelOf(modal).value = 'nb1';
      click(window, modal.querySelector('.shipit-cancel'));
      click(window, hdPr(window));
      await settle(window);
      assert.equal(baseSelOf(modal).value, 'dev');
    } },
    { name: 'every open starts from an empty description on the Write tab', run: async () => {
      typeInto(window, descOf(modal), 'left over');
      click(window, tabOf(modal, 'preview'));
      await settle(window);
      typeInto(window, descOf(modal), '');
      click(window, genBtnOf(modal));
      await settle(window, 6);
      assert.equal(descErrOf(modal).hidden, false);
      descOf(modal).value = 'left over';
      click(window, modal.querySelector('.shipit-cancel'));
      click(window, hdPr(window));
      await settle(window);
      assert.equal(descOf(modal).value, '');
      assert.equal(tabOf(modal, 'text').getAttribute('aria-selected'), 'true');
      assert.equal(descOf(modal).hidden, false);
      assert.equal(previewOf(modal).hidden, true);
      assert.equal(descErrOf(modal).hidden, true);
    } },
  ]);
});

test('base warning: shown when baseStatus.movedSinceRun > 0 on the chosen base remote, hidden for another remote, a base change or null', async () => {
  await checkRows([
    { name: 'baseStatus.movedSinceRun > 0 on the chosen base shows the warning; a base change hides it', run: async () => {
      const ctx = await bootShip({ remotes: { ...REMOTES, baseStatus: { base: 'feat/log-ux', remote: 'origin', movedSinceRun: 3, fetchedAt: null, stale: false } } });
      const modal = await openModal(ctx);
      const warn = modal.querySelector('#shipit-base-warn');
      assert.equal(warn.hidden, false);
      assert.equal(warn.textContent, 'origin/feat/log-ux has 3 new commits since this run started. The PR may need an update.');
      const sel = baseSelOf(modal);
      sel.value = 'main';
      sel.dispatchEvent(new ctx.window.Event('change', { bubbles: true }));
      assert.equal(warn.hidden, true, 'another base: the warning no longer applies');
    } },
    { name: 'the base warning is about baseStatus.remote: a PR into another remote\'s same-named branch hides it (#527)', run: async () => {
      const ctx = await bootShip({ remotes: { ...FORK_REMOTES, baseStatus: { base: 'feat/log-ux', remote: 'origin', movedSinceRun: 2, fetchedAt: null, stale: false } } });
      const modal = await openModal(ctx);
      const warn = modal.querySelector('#shipit-base-warn');
      const remoteSel = modal.querySelector('.shipit-base-remote');
      assert.equal(remoteSel.value, 'upstream');
      assert.equal(baseSelOf(modal).value, 'feat/log-ux');
      assert.equal(warn.hidden, true, 'upstream/feat/log-ux is not the branch that moved');
      remoteSel.value = 'origin';
      remoteSel.dispatchEvent(new ctx.window.Event('change', { bubbles: true }));
      baseSelOf(modal).value = 'feat/log-ux';
      baseSelOf(modal).dispatchEvent(new ctx.window.Event('change', { bubbles: true }));
      assert.equal(warn.hidden, false);
      assert.match(warn.textContent, /^origin\/feat\/log-ux has 2 new commits/);
    } },
    { name: 'baseStatus.movedSinceRun null keeps the warning hidden', run: async () => {
      const ctx = await bootShip({ remotes: { ...REMOTES, baseStatus: { base: 'feat/log-ux', remote: 'origin', movedSinceRun: null, fetchedAt: null, stale: false } } });
      const modal = await openModal(ctx);
      assert.equal(modal.querySelector('#shipit-base-warn').hidden, true);
    } },
  ]);
});

const AZ_BASE = { name: 'origin', slug: 'dev.azure.com/acme/Shop/api', owner: 'acme/Shop', forge: 'azure', prHost: 'Azure DevOps', prSupported: true };
const AZ_FORK = { name: 'fork', slug: 'dev.azure.com/acme/Shop/api-fork', owner: 'acme/Shop', forge: 'azure', prHost: 'Azure DevOps', prSupported: true };
const BB_BASE = { name: 'origin', slug: 'bitbucket.org/acme/api', owner: 'acme', forge: 'bitbucket', prHost: 'Bitbucket', prSupported: true };
const BB_FORK = { name: 'fork', slug: 'bitbucket.org/me/api', owner: 'me', forge: 'bitbucket', prHost: 'Bitbucket', prSupported: true };
const azRemotes = (list, defaults = { pushRemote: 'origin', baseRemote: 'origin' }) => ({ ...REMOTES, remotes: list, defaults });
const baseLabelOf = (modal) => modal.querySelector('#shipit-into-label').textContent;
const hintOf = (modal) => modal.querySelector('.shipit-remotes-hint').textContent;

test('(e) Create PR eligibility reads any PR host: an Azure DevOps token alone offers it, no host hides it', async () => {
  await checkRows([
    { name: 'gh missing, Azure configured', run: async () => {
      const ctx = await bootShip({ gh: false, prHosts: { github: false, azure: true } });
      await openDetail(ctx);
      assert.equal(hdPr(ctx.window).hidden, false);
      assert.equal(ctx.window.__np.histPrEligible(ROW), true);
    } },
    { name: 'gh missing, Bitbucket configured', run: async () => {
      const ctx = await bootShip({ gh: false, prHosts: { github: false, azure: false, bitbucket: true } });
      await openDetail(ctx);
      assert.equal(hdPr(ctx.window).hidden, false);
      assert.equal(ctx.window.__np.histPrEligible(ROW), true);
    } },
    { name: 'gh missing, Bitbucket Server configured', run: async () => {
      const ctx = await bootShip({ gh: false, prHosts: { github: false, azure: false, 'bitbucket-server': true } });
      await openDetail(ctx);
      assert.equal(hdPr(ctx.window).hidden, false);
      assert.equal(ctx.window.__np.histPrEligible(ROW), true);
    } },
    { name: 'neither host', run: async () => {
      const ctx = await bootShip({ gh: false, prHosts: { github: false, azure: false } });
      await openDetail(ctx);
      assert.equal(hdPr(ctx.window).hidden, true);
      assert.equal(ctx.window.__np.histPrEligible(ROW), false);
    } },
  ]);
});

test('(a)(b)(c)(g) the Ship-it modal names the base remote\'s PR host and says why an Azure PR cannot open', async () => {
  await checkRows([
    { name: '(a) the base label names Azure DevOps', run: async () => {
      const modal = await openModal(await bootShip({ remotes: azRemotes([AZ_BASE]) }));
      assert.equal(baseLabelOf(modal), 'Into (Azure DevOps)');
      assert.equal(hintOf(modal), '');
    } },
    { name: '(b) a fork push into an Azure base says forks are not supported, not Cross-repo', run: async () => {
      const modal = await openModal(await bootShip({ remotes: azRemotes([AZ_BASE, AZ_FORK], { pushRemote: 'fork', baseRemote: 'origin' }) }));
      assert.equal(hintOf(modal), 'Azure DevOps pull requests between repositories (forks) are not supported yet. Push to origin.');
    } },
    { name: '(b) a fork push into a Bitbucket base says forks are not supported; the label names Bitbucket', run: async () => {
      const modal = await openModal(await bootShip({ remotes: azRemotes([BB_BASE, BB_FORK], { pushRemote: 'fork', baseRemote: 'origin' }) }));
      assert.equal(baseLabelOf(modal), 'Into (Bitbucket)');
      assert.equal(hintOf(modal), 'Bitbucket pull requests between repositories (forks) are not supported yet. Push to origin.');
    } },
    { name: '(c) a missing credential shows the server\'s reason', run: async () => {
      const prReason = 'Azure DevOps is not configured: set WORCA_ADO_TOKEN (a PAT with Code: Read & Write) where worca runs';
      const modal = await openModal(await bootShip({ remotes: azRemotes([{ ...AZ_BASE, prSupported: false, prReason }]) }));
      assert.equal(hintOf(modal), prReason);
    } },
    { name: '(g) a remote with no known PR host keeps the plain label', run: async () => {
      const modal = await openModal(await bootShip({
        remotes: azRemotes([{ name: 'origin', slug: 'gitlab.com/g/api', owner: 'g', forge: null, prHost: null, prSupported: true }]),
      }));
      assert.equal(baseLabelOf(modal), 'Into');
    } },
  ]);
});

test('(d) Generate with AI sends forge:azure for an Azure base remote, and no forge for GitHub', async () => {
  const describeBody = async (remotes) => {
    const bodies = [];
    const ctx = await bootShip({
      remotes,
      arms: (url, opts) => (url.endsWith('/api/pr/describe') ? (bodies.push(JSON.parse(opts.body)), ok({ body: 'drafted' })) : null),
    });
    const modal = await openModal(ctx);
    click(ctx.window, genBtnOf(modal));
    await settle(ctx.window, 6);
    assert.equal(bodies.length, 1);
    return bodies[0];
  };
  await checkRows([
    { name: 'Azure base remote', run: async () => assert.equal((await describeBody(azRemotes([AZ_BASE]))).forge, 'azure') },
    { name: 'Bitbucket base remote', run: async () => assert.equal((await describeBody(azRemotes([BB_BASE]))).forge, 'bitbucket') },
    { name: 'GitHub base remote', run: async () => assert.equal('forge' in (await describeBody(REMOTES)), false) },
  ]);
});

test('(f) the Azure PR-host flag survives the history cache', async () => {
  const ctx = await bootShip({ gh: false, prHosts: { github: false, azure: true } });
  go(ctx.window, 'runs');
  await settle(ctx.window, 6);
  const blob = JSON.parse(ctx.window.localStorage.getItem('worca-cc.history.cache.v1'));
  assert.equal(blob.adoAvailable, true);
  assert.equal(blob.ghAvailable, false);
});

const ISSUE_REMOTES = { ...REMOTES, issue: { slug: 'up/repo', number: 42 } };
const draftBox = (modal) => modal.querySelector('.shipit-draft-input');
const closesLine = (modal) => modal.querySelector('.shipit-closes');

test('Open as draft: unchecked on every open; ticked sends draft:true, unticked sends no draft field', async () => {
  const ctx = await bootShip({ remotes: ISSUE_REMOTES, arms: prArm(PR_OK) });
  let modal = await openModal(ctx);
  await checkRows([
    { name: 'the checkbox exists, labelled, and starts unchecked', run: () => {
      const box = draftBox(modal);
      assert.ok(box, 'checkbox present');
      assert.equal(box.type, 'checkbox');
      assert.equal(box.checked, false);
      assert.match(box.closest('label').textContent, /Draft/);
    } },
    { name: 'ticked and cancelled: unchecked again on the next open (D1)', run: async () => {
      draftBox(modal).checked = true;
      click(ctx.window, modal.querySelector('.shipit-cancel'));
      await settle(ctx.window);
      modal = await openModal(ctx);
      assert.equal(draftBox(modal).checked, false);
    } },
    { name: 'ticked: the POST carries draft:true', run: async () => {
      draftBox(modal).checked = true;
      click(ctx.window, modal.querySelector('.shipit-ok'));
      await settle(ctx.window, 6);
      assert.equal(JSON.parse(prPosts(ctx)[0].opts.body).draft, true);
    } },
  ]);
});

test('Open as draft left unticked: the POST has no draft field (today\'s request)', async () => {
  const ctx = await bootShip({ arms: prArm(PR_OK) });
  const modal = await openModal(ctx);
  click(ctx.window, modal.querySelector('.shipit-ok'));
  await settle(ctx.window, 6);
  assert.ok(!('draft' in JSON.parse(prPosts(ctx)[0].opts.body)));
});

test('"Will close owner/repo#N" shows only for an issue-sourced run', async () => {
  await checkRows([
    { name: 'issue source -> one muted line', run: async () => {
      const ctx = await bootShip({ remotes: ISSUE_REMOTES, arms: prArm(PR_OK) });
      const modal = await openModal(ctx);
      assert.equal(closesLine(modal).hidden, false);
      assert.equal(closesLine(modal).textContent, 'Will close up/repo#42');
      assert.ok(closesLine(modal).classList.contains('hint'));
    } },
    { name: 'no issue source (issue:null or absent) -> nothing', run: async () => {
      for (const remotes of [REMOTES, { ...REMOTES, issue: null }]) {
        const ctx = await bootShip({ remotes, arms: prArm(PR_OK) });
        const modal = await openModal(ctx);
        assert.equal(closesLine(modal).hidden, true);
        assert.equal(closesLine(modal).textContent, '');
      }
    } },
  ]);
});

const watchBox = (modal) => modal.querySelector('.shipit-watch-input');
const GH_PR = 'https://github.com/me/repo/pull/7';
const openRow = () => row({ pr: { state: 'OPEN', url: GH_PR } });
const watchPosts = (ctx) => ctx.calls.filter((c) => c.url.endsWith('/api/pr/watch') && c.opts.method === 'POST');
const WATCH = (over = {}) => ({ watching: true, status: 'watching', reason: null, activePipelineId: null, ...over });

test('Watch PR: unchecked on every open; ticked sends watch:true, unticked sends no watch field', async () => {
  let ctx = await bootShip({ arms: prArm(PR_OK) });
  let modal = await openModal(ctx);
  assert.equal(watchBox(modal).checked, false);
  assert.match(watchBox(modal).closest('label').textContent, /Watch PR/);
  watchBox(modal).checked = true;
  click(ctx.window, modal.querySelector('.shipit-cancel')); await settle(ctx.window);
  modal = await openModal(ctx);
  assert.equal(watchBox(modal).checked, false, 'reset on the next open');
  watchBox(modal).checked = true;
  click(ctx.window, modal.querySelector('.shipit-ok')); await settle(ctx.window, 6);
  assert.equal(JSON.parse(prPosts(ctx)[0].opts.body).watch, true);

  ctx = await bootShip({ arms: prArm(PR_OK) });
  modal = await openModal(ctx);
  click(ctx.window, modal.querySelector('.shipit-ok')); await settle(ctx.window, 6);
  assert.ok(!('watch' in JSON.parse(prPosts(ctx)[0].opts.body)));
});

const settingsArm = (value) => (url) => (url.endsWith(`/api/projects/${KEY}/settings`)
  ? ok({ own: value === undefined ? {} : { watchNewPrs: value }, effective: value === undefined ? {} : { watchNewPrs: { value, source: 'project' } }, layers: {}, roles: [] })
  : null);
const anyArm = (...arms) => (url, opts, box) => { for (const a of arms) { const r = a(url, opts, box); if (r) return r; } return null; };

test('s4 (c): with the project setting on, Ship it opens with Watch PR checked on every open; off or absent, unchecked', async () => {
  let ctx = await bootShip({ arms: anyArm(settingsArm(true), prArm(PR_OK)) });
  let modal = await openModal(ctx);
  await settle(ctx.window, 4);
  assert.equal(watchBox(modal).checked, true, 'setting on');
  watchBox(modal).checked = false;
  watchBox(modal).dispatchEvent(new ctx.window.Event('change', { bubbles: true }));
  click(ctx.window, modal.querySelector('.shipit-cancel')); await settle(ctx.window);
  modal = await openModal(ctx);
  await settle(ctx.window, 4);
  assert.equal(watchBox(modal).checked, true, 'a pick changed in one open does not carry to the next');
  click(ctx.window, modal.querySelector('.shipit-ok')); await settle(ctx.window, 6);
  assert.equal(JSON.parse(prPosts(ctx)[0].opts.body).watch, true);
  for (const value of [false, undefined]) {
    ctx = await bootShip({ arms: anyArm(settingsArm(value), prArm(PR_OK)) });
    modal = await openModal(ctx);
    await settle(ctx.window, 4);
    assert.equal(watchBox(modal).checked, false, `setting ${value}`);
    click(ctx.window, modal.querySelector('.shipit-ok')); await settle(ctx.window, 6);
    assert.ok(!('watch' in JSON.parse(prPosts(ctx)[0].opts.body)), 'off sends no watch field');
  }
});

test('s4: a Watch PR pick made before the project setting answers is kept', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const late = (url) => (url.endsWith(`/api/projects/${KEY}/settings`)
    ? gate.then(() => ok({ effective: { watchNewPrs: { value: true, source: 'project' } } })) : null);
  const ctx = await bootShip({ arms: late });
  const modal = await openModal(ctx);
  assert.equal(watchBox(modal).checked, false, 'off until the setting answers');
  for (const v of [true, false]) {
    watchBox(modal).checked = v;
    watchBox(modal).dispatchEvent(new ctx.window.Event('change', { bubbles: true }));
  }
  release(); await settle(ctx.window, 4);
  assert.equal(watchBox(modal).checked, false, 'the user\'s pick wins');
});

test('s4: Ship it shows the Watch PR help line, named by the switch', async () => {
  const ctx = await bootShip();
  const modal = await openModal(ctx);
  const help = modal.querySelector('#shipit-watch-help');
  assert.equal(help.textContent, 'Follows checks and reviews');
  assert.equal(help.hidden, false);
  assert.equal(watchBox(modal).getAttribute('aria-describedby'), 'shipit-watch-help');
});

let ovHash;
const ovPr = (w) => w.document.querySelector('#hist-detail .hd-ov-pr');
const prRoute = (w) => w.document.querySelector('#hist-detail .rd-route .rd-route-row.is-review');
const prMenu = (w) => w.document.querySelector('#hist-detail .rd-pr-menu');
const openPrMenu = async (ctx) => {
  if (!prMenu(ctx.window)) click(ctx.window, ctx.window.document.querySelector('#hist-detail .rd-bar-result .rd-pr-split .rd-pr-more'));
  await settle(ctx.window, 6);
  return prMenu(ctx.window);
};
const menuSwitch = (w) => prMenu(w)?.querySelector('[role="menuitemcheckbox"]');
const checksGets = (ctx) => ctx.calls.filter((c) => /\/api\/pr\/checks\?/.test(c.url));
const CHECKS = (over = {}) => ({ checks: { state: 'passing', total: 12, failed: 0, pending: 0, skipped: 0 }, mergeable: 'MERGEABLE',
  status: { tone: 'ok', label: 'Ready to merge', detail: 'All 12 checks passed' }, watch: WATCH(), ...over });
const bootAdvanced = async (opts) => {
  const ctx = await bootShip(opts);
  ctx.window.document.documentElement.dataset.level = 'advanced';
  return ctx;
};

const stateOf = (el) => { const l = el.closest('.rd, .hd').querySelector('.run-state-line');
  return { state: l.dataset.state, word: l.querySelector('.run-state-word').textContent, text: l.dataset.text }; };
test('an open PR: no Overview row; the head words GitHub\'s verdict, the route the watch, the ▾ the switch', async () => {
  for (const [state, label, pressed] of [
    [WATCH(), 'Watching', 'true'],
    [WATCH({ status: 'fixing', activePipelineId: 'f1' }), 'Fixing', 'true'],
    [WATCH({ status: 'fixing', activePipelineId: 'f1', mergingBase: 'dev' }), 'Merging dev in', 'true'],
    [WATCH({ status: 'fixing', activePipelineId: 'f1', resolving: true }), 'Resolving conflicts', 'true'],
    [WATCH({ watching: false, status: 'publishing' }), 'Disabled (finishing)', 'false'],
    [WATCH({ status: 'needs-person', reason: 'cap' }), 'Watch stopped', 'true'],
    [WATCH({ watching: false, status: null }), '', 'false'],
  ]) {
    newRun();
    const ctx = await bootAdvanced({ rows: [openRow()], arms: (url) => (/\/api\/pr\/checks\?/.test(url) ? ok(CHECKS({ watch: state })) : null) });
    await openDetail(ctx, ovHash); await settle(ctx.window, 6);
    assert.equal(ovPr(ctx.window), null, 'no PR row on the Overview');
    assert.equal(stateOf(ctx.window.document.querySelector('#hist-detail .hd')).text, state.status === 'needs-person' ? 'Needs you' : 'In review · ready to merge');
    const prRow = state.status === 'needs-person' ? ctx.window.document.querySelector('#hist-detail .rd-route .rd-route-row.is-problem') : prRoute(ctx.window);
    const route = prRow.querySelector('.rd-route-second').textContent;
    assert.match(route, /All 12 checks passed/);
    if (label) assert.ok(route.includes(label), label);
    else assert.doesNotMatch(route, /Watch|Fixing|Disabled/);
    await openPrMenu(ctx);
    assert.equal(menuSwitch(ctx.window).getAttribute('aria-checked'), pressed);
    assert.equal(ctx.window.document.querySelector('#hist-detail .hd-pr-watch'), null, 'the Watch switch left the header');
    const q = new URL(checksGets(ctx)[0].url, 'http://x').searchParams;
    assert.deepEqual([q.get('id'), q.get('projectKey'), q.get('memberKey')], [ROW.id, KEY, null]);
  }
});

test('saved: the route\'s Watching opens the View PR ▾ menu inside the header group\'s split', async () => {
  const ctx = await bootAdvanced({ rows: [openRow()], arms: (url) => (/\/api\/pr\/checks\?/.test(url) ? ok(CHECKS()) : null) });
  await openDetail(ctx, ovHash); await settle(ctx.window, 6);
  const watching = prRoute(ctx.window).querySelector('button.rd-fact-watch');
  assert.equal(watching.textContent, 'Watching');
  assert.equal(watching.closest('.hd-glance') !== null, true, 'the route is the glance\'s');
  click(ctx.window, watching);
  await settle(ctx.window, 6);
  const menu = prMenu(ctx.window);
  assert.ok(menu, 'the menu opens');
  assert.ok(menu.closest('.hd-header .rd-bar-result .rd-pr-split'), 'in the header group\'s split');
  assert.equal(menuSwitch(ctx.window).getAttribute('aria-checked'), 'true');
});

test('a PR GitHub cannot answer for (another host, older server): the ▾ says Watch unavailable', async () => {
  const ctx = await bootAdvanced({ rows: [openRow()], arms: (url) => (/\/api\/pr\/checks\?/.test(url) ? fail(400, { error: 'an open github.com pull request is required' }) : null) });
  await openDetail(ctx, ovHash); await settle(ctx.window, 6);
  const menu = await openPrMenu(ctx);
  assert.equal(menuSwitch(ctx.window), null, 'no Watch switch');
  const na = [...menu.querySelectorAll('[role^="menuitem"]')].find((b) => /Watch unavailable/.test(b.textContent));
  assert.ok(na, 'Watch unavailable');
  assert.equal(na.getAttribute('aria-disabled'), 'true');
});

test('the ▾ Watch switch POSTs the flip and repaints; a failure keeps the shown state and says why', async () => {
  let failPost = false;
  const arms = (url, opts) => {
    if (/\/api\/pr\/checks\?/.test(url)) return ok(CHECKS({ watch: WATCH({ watching: false, status: null }) }));
    if (url.endsWith('/api/pr/watch') && opts.method === 'POST') {
      return failPost ? fail(500, { error: 'disk full' }) : ok(WATCH({ watching: JSON.parse(opts.body).watch }));
    }
    return null;
  };
  const ctx = await bootAdvanced({ rows: [openRow()], arms });
  await openDetail(ctx, ovHash); await settle(ctx.window, 6);
  await openPrMenu(ctx);
  click(ctx.window, menuSwitch(ctx.window)); await settle(ctx.window);
  assert.deepEqual(JSON.parse(watchPosts(ctx)[0].opts.body), { id: ROW.id, projectKey: KEY, watch: true });
  assert.equal(menuSwitch(ctx.window).getAttribute('aria-checked'), 'true');
  failPost = true;
  click(ctx.window, menuSwitch(ctx.window)); await settle(ctx.window);
  assert.equal(JSON.parse(watchPosts(ctx)[1].opts.body).watch, false);
  assert.equal(menuSwitch(ctx.window).getAttribute('aria-checked'), 'true', 'a failed toggle keeps the shown state');
  assert.match(menuSwitch(ctx.window).title, /Could not change Watch: disk full/);
});

test('the head: a change announced while a read is in flight reads again, so the older answer never sticks', async () => {
  const pending = [];
  const arms = (url) => (/\/api\/pr\/checks\?/.test(url) ? new Promise((resolve) => pending.push(resolve)) : null);
  const ctx = await bootAdvanced({ rows: [openRow()], arms });
  await openDetail(ctx, ovHash); await settle(ctx.window);
  assert.equal(pending.length, 1);
  ctx.wsBox.ws.dispatch('message', { data: JSON.stringify({ type: 'pr-watch-changed', projectKey: KEY, pipelineId: ROW.id, memberKey: null }) });
  await settle(ctx.window);
  assert.equal(pending.length, 1, 'no second read while the first is in flight');
  pending[0]({ ok: true, status: 200, json: async () => CHECKS() });
  await settle(ctx.window);
  assert.equal(pending.length, 2, 'the announced change is read once the first answer lands');
  pending[1]({ ok: true, status: 200, json: async () => CHECKS({ watch: WATCH({ status: 'fixing' }) }) });
  await settle(ctx.window, 6);
  assert.match(prRoute(ctx.window).querySelector('.rd-route-second').textContent, /Fixing/);
});

test('Overview: pr-watch-changed rereads only the exact PR', async () => {
  const ctx = await bootShip({ rows: [openRow()], arms: (url) => (/\/api\/pr\/checks\?/.test(url) ? ok(CHECKS()) : null) });
  await openDetail(ctx, ovHash); await settle(ctx.window);
  const before = checksGets(ctx).length;
  const send = (msg) => ctx.wsBox.ws.dispatch('message', { data: JSON.stringify({ type: 'pr-watch-changed', memberKey: null, ...msg }) });
  send({ projectKey: 'proj-other-00000000', pipelineId: ROW.id });
  send({ projectKey: KEY, pipelineId: 'deadbeef' });
  send({ projectKey: KEY, pipelineId: ROW.id, memberKey: 'api-00000001' });
  await settle(ctx.window);
  assert.equal(checksGets(ctx).length, before);
  send({ projectKey: KEY, pipelineId: ROW.id });
  await settle(ctx.window);
  assert.equal(checksGets(ctx).length, before + 1);
});

test('a plain run (in no group) shows no group link; at Expert its Group cell reads None and offers Add', async () => {
  const ctx = await bootShip({ arms: groupsArm({ groups: [] }) });
  hello(ctx);
  await openDetail(ctx);
  await settle(ctx.window, 4);
  const line = ctx.window.document.querySelector('#hist-detail .hd-glance .rd-kv [data-fact="group"]');
  assert.equal(line.querySelector('.rd-group-link'), null);
  assert.equal(line.querySelector('.rd-kv-none').textContent, 'None');
  assert.equal(line.querySelector('.rd-group-add').textContent, 'Add');
  assert.equal(line.querySelector('.rd-group-add').getAttribute('aria-label'), 'Add to group');
});

const RELEASE_REMOTES = { ...REMOTES, release: { version: 'v1.12.0', from: 'tag', lastTag: 'v1.11.0', packageVersion: null } };

test('the release row: collapsed it sends nothing; expanded with the remotes hint OK posts release.version', async () => {
  const ctx = await bootShip({ remotes: RELEASE_REMOTES, arms: prArm(PR_OK) });
  const modal = await openModal(ctx);
  const row = modal.querySelector('.shipit-release [data-release-row]');
  assert.ok(row, 'the dialog carries the release row');
  assert.equal(row.querySelector('.release-row-add').textContent, 'Add a release');
  assert.ok(row.querySelector('.release-row-add').matches('.btn.btn-sm.btn-quiet'));
  click(ctx.window, row.querySelector('.release-row-add'));
  assert.equal(row.querySelector('.release-row-text').textContent + row.querySelector('.release-row-edit').textContent,
    'Release v1.12.0 · draft after merge · Edit');
  assert.equal(row.querySelector('.release-row-source').textContent, 'Last tag v1.11.0 + minor');
  click(ctx.window, modal.querySelector('.shipit-ok'));
  await settle(ctx.window, 6);
  assert.deepEqual(JSON.parse(prPosts(ctx)[0].opts.body),
    { projectDir: '/tmp/proj', projectKey: KEY, id: ROW.id, pushRemote: 'origin', baseRemote: 'origin', baseBranch: 'feat/log-ux',
      release: { version: 'v1.12.0' } });
});

test('the release row: an invalid typed version posts nothing and leaves OK and the remote picks enabled', async () => {
  const ctx = await bootShip({ remotes: REMOTES, arms: prArm(PR_OK) });
  const modal = await openModal(ctx);
  const row = modal.querySelector('.shipit-release [data-release-row]');
  click(ctx.window, row.querySelector('.release-row-add'));
  assert.equal(row.querySelector('.release-row-source').textContent, 'No tag or package.json version: type one');
  row.querySelector('.release-row-input').value = 'later';
  click(ctx.window, modal.querySelector('.shipit-ok'));
  await settle(ctx.window, 4);
  assert.equal(prPosts(ctx).length, 0);
  assert.equal(row.querySelector('.release-row-err').textContent, 'Use a version like v1.12.0');
  assert.equal(modal.querySelector('.shipit-ok').disabled, false);
  assert.equal(modal.querySelector('.shipit-push-remote').disabled, false);
  assert.equal(modal.querySelector('.shipit-base-remote').disabled, false);
});

