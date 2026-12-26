import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { detailOn } from './helpers/history-detail-boot.mjs';
import { checkRows } from './helpers/rows.mjs';
import { ICONS } from '../ui/public/icons.mjs';

const app = useSharedApp({ before, beforeEach: () => {}, after });
const { page: openPage } = detailOn(app);

async function boot({ fetchHandler }) {
  const { window } = await openPage({ fetchHandler });
  return {
    window,
    showRuns: () => app.go('runs'),
    showDetails: (p) => app.go(`history/${p.projectKey}/${p.id}/details`),
    settle: (n = 4) => app.settle(n),
  };
}
const runs = (pipelines, ghAvailable, prHosts = null) => Promise.resolve({ ok: true, status: 200,
  json: async () => ({ pipelines: structuredClone(pipelines), live: [], ghAvailable, ...(prHosts ? { prHosts } : {}) }) });
const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });

const SURVIVED = {
  id: 'p1', title: 'Feat', status: 'stopped', startedAt: '2026-06-02T00:00:00Z',
  branch: 'worca-cc/feat-1', sourceBranch: 'main', survived: true, added: 12, removed: 5,
  projectName: 'Proj', projectKey: 'proj-0000abcd', projectDir: '/x/proj',
};

const detailOf = (p) => ({
  state: {
    id: p.id, title: p.title, status: p.status, startedAt: p.startedAt,
    stepper: null, steps: [], subAgents: [],
    branch: p.branch ? { feature: p.branch, ...(p.sourceBranch ? { source: p.sourceBranch } : {}) } : null,
  },
  results: null, overview: null, clarify: { questions: [], answers: [] },
  reviews: [], stepQuestions: [], artifacts: [], auditMarkdown: '',
});
const armsFor = (rows, ghAvailable = true, prHosts = null) => (url) => {
  if (url.endsWith('/api/history/pr')) return ok({ ok: true });
  for (const p of rows) if (url.endsWith(`/api/history/${p.projectKey}/${p.id}`)) return ok(detailOf(p));
  if (url.endsWith('/api/history')) return runs(rows, ghAvailable, prHosts);
  return null;
};

test('branch row: source -> destination when known, destination only for legacy entries, hidden without a feature branch', async () => {
  await checkRows([
    { name: 'survived entry: source → destination branch line', run: async () => {
      const ctx = await boot({ fetchHandler: armsFor([SURVIVED]) });
      ctx.showDetails(SURVIVED);
      await ctx.settle();
      const doc = ctx.window.document;
      const base = doc.querySelector('#hist-detail .hd-base');
      assert.equal(base.hidden, false);
      assert.equal(base.textContent, 'main →', 'the source branch, then the arrow');
      assert.equal(doc.querySelector('#hist-detail .hd-branch-name').textContent, 'worca-cc/feat-1');
      assert.equal(doc.querySelector('#hist-detail .hd-branch-copy').hidden, false);
    } },
    { name: 'legacy entry without sourceBranch: destination only, no arrow', run: async () => {
      const LEGACY = { ...SURVIVED, id: 'pl', sourceBranch: null };
      const ctx = await boot({ fetchHandler: armsFor([LEGACY]) });
      ctx.showDetails(LEGACY);
      await ctx.settle();
      const doc = ctx.window.document;
      const base = doc.querySelector('#hist-detail .hd-base');
      assert.equal(base.hidden, true);
      assert.equal(base.textContent, '', 'no source, so no arrow either');
      assert.equal(doc.querySelector('#hist-detail .hd-branch-name').textContent, 'worca-cc/feat-1');
      assert.equal(doc.querySelector('#hist-detail .hd-branch-copy').hidden, false);
    } },
    { name: 'entry without a feature branch hides the whole branch row', run: async () => {
      const NOBRANCH = { ...SURVIVED, id: 'pn', branch: null, sourceBranch: null, survived: false };
      const ctx = await boot({ fetchHandler: armsFor([NOBRANCH]) });
      ctx.showDetails(NOBRANCH);
      await ctx.settle();
      const doc = ctx.window.document;
      assert.equal(doc.querySelector('#hist-detail .hd-title').textContent, 'Feat', 'the saved run\'s header painted');
      assert.equal(doc.querySelector('#hist-detail .hd-branch-copy').hidden, true);
      assert.equal(doc.querySelector('#hist-detail .hd-base').hidden, true);
    } },
  ]);
});

const DONE = { ...SURVIVED, status: 'done' };
const stateOf = (row) => row.dataset.state;
const chipOf = (row) => row.querySelector('.runs-pr-word')?.textContent || '';

test('PR states: OPEN is In review (links to the saved run), MERGED is Merged (even with the branch gone), CLOSED never Merged/In review', async () => {
  const OPEN = { ...DONE, id: 'po', pr: { state: 'OPEN', url: 'https://gh/x/pull/8', number: 8 } };
  const MERGED = { ...DONE, id: 'pm', pr: { state: 'MERGED', url: 'https://gh/x/pull/9', number: 9 } };
  const CLOSED = { ...DONE, id: 'pc', pr: { state: 'CLOSED', url: 'https://gh/x/pull/1', number: 1 } };
  const MERGED_GONE = {
    ...DONE, id: 'pmg', survived: false,
    pr: { state: 'MERGED', url: 'https://gh/x/pull/2', number: 2 },
  };
  const ctx = await boot({ fetchHandler: armsFor([OPEN, MERGED, CLOSED, MERGED_GONE]) });
  ctx.showRuns();
  await new Promise((r) => setTimeout(r, 0));
  const rowFor = (p) => {
    const row = ctx.window.document.querySelector(`#runs-list .runs-row[data-kind="hist"][data-pipeline-id="${p.id}"]`);
    assert.ok(row, 'the finished run is listed');
    return row;
  };
  await checkRows([
    { name: 'open PR: the row is In review and links to the saved run', run: () => {
      const row = rowFor(OPEN);
      assert.equal(stateOf(row), 'in-review');
      assert.equal(chipOf(row), 'Ready', 'the chip says the PR\'s own state');
      assert.equal(row.getAttribute('href'), `#history/${OPEN.projectKey}/po`, 'the row opens the run, not GitHub');
    } },
    { name: 'merged PR: the row is Merged', run: () => {
      assert.equal(stateOf(rowFor(MERGED)), 'merged');
      assert.equal(chipOf(rowFor(MERGED)), 'Merged');
    } },
    { name: 'closed (unmerged) PR: the chip reads "Closed", the row is never Merged or In review', run: () => {
      assert.equal(stateOf(rowFor(CLOSED)), 'ready');
      assert.equal(chipOf(rowFor(CLOSED)), 'Closed');
    } },
    { name: 'merged PR with branch gone (survived=false) is still Merged', run: () => {
      assert.equal(stateOf(rowFor(MERGED_GONE)), 'merged');
    } },
  ]);
});

test('a run with no PR reads "Ready to ship" in the list, with or without a PR host', async () => {
  const READY = { ...DONE, pr: null, checks: 0, files: 3 };
  const wordWith = async (id, ghAvailable, prHosts) => {
    const ctx = await boot({ fetchHandler: armsFor([{ ...READY, id }], ghAvailable, prHosts) });
    ctx.showRuns();
    await ctx.settle();
    const row = ctx.window.document.querySelector(`#runs-list .runs-row[data-kind="hist"][data-pipeline-id="${id}"]`);
    assert.ok(row, 'the finished run is listed');
    return row.querySelector('.runs-row-sub').textContent.split(' · ')[0];
  };
  await checkRows([
    { name: 'gh available', run: async () => assert.equal(await wordWith('pr0', true, null), 'Ready to ship') },
    { name: 'only an Azure DevOps token', run: async () => assert.equal(await wordWith('pr1', false, { github: false, azure: true }), 'Ready to ship') },
    { name: 'no PR host at all', run: async () => assert.equal(await wordWith('pr2', false, { github: false, azure: false }), 'Ready to ship') },
  ]);
});

const SAME_MEMBER = { projectKey: DONE.projectKey, source: 'main', branch: 'worca-cc/feat-ps' };
const SAME_MERGED = { ...DONE, id: 'ps', pr: null, branch: 'worca-cc/feat-ps', survived: false, sameAsSource: true,
  mergeBack: { merged: true, members: [{ ...SAME_MEMBER, merged: true, kind: null, reason: null, sha: 'a'.repeat(40) }] } };
const SAME_NOT = { ...SAME_MERGED, id: 'pn2', survived: true,
  mergeBack: { merged: false, members: [{ ...SAME_MEMBER, merged: false, kind: 'dirty', reason: 'main is checked out in /x/proj with 2 uncommitted change(s)', sha: null }] } };
const sameArms = (rows, pushes) => (url, opts) => {
  if (url.endsWith('/api/push')) { pushes.push(JSON.parse(opts.body)); return ok({ ok: true, remote: 'origin', branch: 'main' }); }
  if (url.includes('/publish?')) return ok({ ok: true, members: [{ memberKey: null, name: null, branch: 'worca-cc/feat-ps', remote: null, state: 'unpublished', published: null }] });
  return armsFor(rows)(url);
};

const pageStateOf = (el) => { const l = el.closest('.rd, .hd').querySelector('.run-state-line');
  return { state: l.dataset.state, word: l.querySelector('.run-state-word').textContent, text: l.dataset.text }; };
test('same-branch, merged back: Push replaces Create PR and posts /api/push; the header arrow points into the source', async () => {
  const pushes = [];
  const ctx = await boot({ fetchHandler: sameArms([SAME_MERGED], pushes) });
  ctx.showDetails(SAME_MERGED);
  await ctx.settle();
  const doc = ctx.window.document;
  assert.equal(doc.querySelector('#hist-detail .hd-pr').hidden, true);
  const push = doc.querySelector('#hist-detail .hd-push');
  assert.equal(push.hidden, false);
  assert.equal(push.textContent, 'Push');
  assert.equal(push.title, 'Push to main');
  assert.equal(doc.querySelector('#hist-detail .hd-base').textContent, 'Merged into main');
  assert.equal(doc.querySelector('#hist-detail .hd-branch-copy').hidden, true);
  assert.equal(doc.querySelector('#hist-detail .hd-publish').hidden, true);
  assert.equal(doc.querySelector('#hist-detail .hd-glance .rd-route .rd-route-name').textContent, 'main', 'the route\'s source row');
  const cta = doc.querySelector('#hist-detail .rd-bar-result .rd-pr-slot [data-rd-cta]');
  assert.ok(cta, 'the card head offers Push');
  assert.equal(cta.textContent, 'Push');
  assert.equal(cta.title, 'Push to main');
  assert.ok(cta.classList.contains('btn-primary'), cta.className);
  for (const b of [push, cta]) assert.equal(b.querySelector(':scope > .ic svg').innerHTML, ICONS['arrow-up'], b.className);
  assert.equal(pageStateOf(doc.querySelector('#hist-detail .hd-glance')).text, 'Ready to ship', 'the tracker\'s Push path says where the work is');
  cta.click();
  await ctx.settle();
  assert.deepEqual(pushes[0], { projectKey: DONE.projectKey, projectDir: DONE.projectDir, id: 'ps' });
  for (const b of [push, cta]) {
    assert.equal(b.textContent.trim(), 'Pushed to origin', b.className);
    assert.equal(b.disabled, true, b.className);
  }
});

test('same-branch, merged back: a failed push keeps the label short, the error in the tooltip and a visible toast; a retry restores the branch', async () => {
  const LONG = 'worca-cc/version-visibility-update-available-check-841-b03553cf';
  const row = { ...SAME_MERGED, id: 'pf', sourceBranch: LONG,
    mergeBack: { merged: true, members: [{ ...SAME_MEMBER, source: LONG, merged: true, kind: null, reason: null, sha: 'b'.repeat(40) }] } };
  let fail = true;
  const handler = (url, opts) => {
    if (url.endsWith('/api/push')) {
      return fail ? Promise.resolve({ ok: false, status: 409, json: async () => ({ error: 'the remote rejected the push (non-fast-forward)' }) })
        : ok({ ok: true, remote: 'origin', branch: LONG });
    }
    return sameArms([row], [])(url, opts);
  };
  const ctx = await boot({ fetchHandler: handler });
  ctx.showDetails(row);
  await ctx.settle();
  const doc = ctx.window.document;
  const push = doc.querySelector('#hist-detail .hd-push');
  const cta = () => doc.querySelector('#hist-detail .rd-bar-result .rd-pr-slot [data-rd-cta]');
  assert.equal(push.textContent, 'Push');
  assert.equal(push.title, `Push to ${LONG}`);
  assert.equal(cta().textContent, 'Push');
  assert.equal(cta().title, `Push to ${LONG}`);
  cta().click();
  await ctx.settle();
  for (const b of [push, cta()]) {
    assert.equal(b.textContent.trim(), 'Push failed', b.className);
    assert.match(b.title, /non-fast-forward/, b.className);
    assert.equal(b.disabled, false, b.className);
  }
  const toast = [...doc.querySelectorAll('.toast.err')].find((t) => /Push failed/.test(t.textContent));
  assert.ok(toast, 'a visible Push failed toast');
  assert.match(toast.textContent, /non-fast-forward/);
  fail = false;
  push.click();
  await ctx.settle();
  assert.equal(push.textContent, 'Pushed to origin');
  assert.equal(push.title, `${LONG} is on origin`, 'a successful retry puts the branch back in the tooltip');
  assert.equal(cta().textContent.trim(), 'Pushed to origin');
  assert.equal(cta().title, `${LONG} is on origin`);
});

test('same-branch, merged back: the record\'s push state paints both buttons (pushed, ahead, unpushed, diverged)', async () => {
  const paint = async (push) => {
    const row = { ...SAME_MERGED, id: `pp-${push ? push.state : 'none'}`, ...(push ? { push } : {}) };
    const ctx = await boot({ fetchHandler: sameArms([row], []) });
    ctx.showDetails(row);
    await ctx.settle();
    const doc = ctx.window.document;
    return [doc.querySelector('#hist-detail .hd-push'), doc.querySelector('#hist-detail .rd-bar-result .rd-pr-slot [data-rd-cta]')];
  };
  const same = (btns, { label, title, disabled }) => {
    for (const b of btns) {
      assert.ok(b, 'both Push buttons are painted');
      assert.equal(b.textContent.trim(), label, b.className);
      assert.equal(b.title, title, b.className);
      assert.equal(b.disabled, disabled, b.className);
    }
  };
  await checkRows([
    { name: 'a reload after a push: disabled "Pushed to origin", the branch in the tooltip', run: async () =>
      same(await paint({ remote: 'origin', state: 'pushed' }), { label: 'Pushed to origin', title: 'main is on origin', disabled: true }) },
    { name: 'a new local commit since: Push again', run: async () =>
      same(await paint({ remote: 'origin', state: 'ahead' }), { label: 'Push', title: 'Push to main', disabled: false }) },
    { name: 'no remote branch yet: Push', run: async () =>
      same(await paint({ remote: 'origin', state: 'unpushed' }), { label: 'Push', title: 'Push to main', disabled: false }) },
    { name: 'diverged: disabled, the reason in the tooltip', run: async () => {
      const btns = await paint({ remote: 'origin', state: 'diverged' });
      same(btns, { label: 'Push', title: btns[0].title, disabled: true });
      assert.match(btns[0].title, /main and origin\/main have diverged/);
    } },
  ]);
});

test('a run on its source branch that changed nothing offers no Push', async () => {
  const row = { ...SAME_MERGED, id: 'pnc', nothingChanged: true };
  const ctx = await boot({ fetchHandler: sameArms([row], []) });
  ctx.showDetails(row);
  await ctx.settle();
  const doc = ctx.window.document;
  assert.equal(doc.querySelector('#hist-detail .hd-push').hidden, true);
  assert.equal(doc.querySelector('#hist-detail .rd-bar-result .rd-pr-slot [data-rd-cta]'), null, 'no push cta in the head');
});

test('same-branch, not merged back: no Push; Create PR lands the work from its own branch; How to merge shows the reason and the manual commands', async () => {
  const ctx = await boot({ fetchHandler: sameArms([SAME_NOT], []) });
  ctx.showDetails(SAME_NOT);
  await ctx.settle();
  const doc = ctx.window.document;
  assert.equal(doc.querySelector('#hist-detail .hd-push').hidden, true);
  assert.equal(doc.querySelector('#hist-detail .hd-pr').hidden, false, 'Create PR for a run that did not merge back');
  assert.equal(doc.querySelector('#hist-detail .hd-base').textContent, 'main →', 'the work did not flow into main');
  assert.equal(doc.querySelector('#hist-detail .merge-back-banner'), null);
  const glance = doc.querySelector('#hist-detail .hd-glance');
  assert.equal(pageStateOf(glance).text, 'Needs you · not merged back into main');
  assert.doesNotMatch(glance.querySelector('.rd-sheet-main').textContent, /worktree/i);
  glance.querySelector('.rd-head-acts [data-head="how-to-merge"]').click();
  assert.equal(doc.getElementById('viewer-title').textContent, 'How to merge');
  const text = doc.getElementById('viewer').textContent;
  assert.match(text, /uncommitted change/);
  assert.match(text, new RegExp(`^${DONE.projectName}: `, 'm'), 'the project by its name, not its store key');
  assert.ok(text.split('\n').includes(
    "cd '/x/proj' && git switch 'main' && git merge --ff-only --no-overwrite-ignore 'worca-cc/feat-ps' && git branch -d 'worca-cc/feat-ps'"), text);
  assert.match(text, /Commit or stash your changes/);
});

test('How to merge: each refusal gets its own recipe (in-use runs in that worktree, diverged needs a real merge, missing re-creates the source, commit-failed has none)', async () => {
  let n = 0;
  const recipe = async (mb) => {
    const row = { ...SAME_NOT, id: `pk${++n}`, mergeBack: { merged: false, members: [{ ...SAME_MEMBER, merged: false, sha: null, reason: 'r', paths: [], ...mb }] } };
    const ctx = await boot({ fetchHandler: sameArms([row], []) });
    ctx.showDetails(row);
    await ctx.settle();
    const doc = ctx.window.document;
    doc.querySelector('#hist-detail .hd-glance .rd-head-acts [data-head="how-to-merge"]').click();
    const text = doc.getElementById('viewer').textContent;
    const lines = text.split('\n');
    return { code: lines.find((l) => /^cd |^git /.test(l)) ?? null, text };
  };
  await checkRows([
    { name: 'in-use with the worktree', run: async () => assert.equal((await recipe({ kind: 'in-use', paths: ['/x/other wt'] })).code,
      "cd '/x/other wt' && git merge --ff-only --no-overwrite-ignore 'worca-cc/feat-ps' && git branch -d 'worca-cc/feat-ps'") },
    { name: 'in-use without one (rebase/bisect)', run: async () => assert.match((await recipe({ kind: 'in-use' })).text, /Finish or abort/) },
    { name: 'diverged', run: async () => assert.equal((await recipe({ kind: 'diverged' })).code,
      "cd '/x/proj' && git switch 'main' && git merge 'worca-cc/feat-ps' && git branch -d 'worca-cc/feat-ps'") },
    { name: 'missing', run: async () => assert.equal((await recipe({ kind: 'missing' })).code,
      "cd '/x/proj' && git branch 'main' 'worca-cc/feat-ps' && git branch -d 'worca-cc/feat-ps'") },
    { name: 'commit-failed', run: async () => {
      const r = await recipe({ kind: 'commit-failed' });
      assert.equal(r.code, null);
      assert.match(r.text, /Recover them first with Apply to branch\./);
    } },
    { name: 'dirty in the local copy that holds the source: commit there, merge there', run: async () => {
      const r = await recipe({ kind: 'dirty', paths: ['/x/copy'] });
      assert.equal(r.code, "cd '/x/copy' && git merge --ff-only --no-overwrite-ignore 'worca-cc/feat-ps' && git branch -d 'worca-cc/feat-ps'");
      assert.match(r.text, /Commit or stash the changes in \/x\/copy first/);
    } },
  ]);
});

test("not merged back because an earlier run's local copy holds the source: the route and How to merge name that run", async () => {
  const copy = '/home/me/.worca-cc/runs/r1/repos/proj';
  const holder = { ...DONE, id: 'r1', title: 'Workspace scan: any engine', pr: null,
    checkout: { members: [{ projectKey: DONE.projectKey, worktreeDir: copy, branch: 'main', at: '2026-11-27T20:46:21Z', policy: 'on-demand', setup: { status: 'ok' } }] } };
  const row = { ...SAME_NOT, id: 'pn3', mergeBack: { merged: false, members: [{ ...SAME_MEMBER, merged: false, sha: null,
    kind: 'in-use', reason: `main is checked out in ${copy}`, paths: [copy] }] } };
  const ctx = await boot({ fetchHandler: sameArms([row, holder], []) });
  ctx.showDetails(row);
  await ctx.settle();
  const doc = ctx.window.document;
  const glance = doc.querySelector('#hist-detail .hd-glance');
  assert.match(glance.textContent, /Not merged back: the local copy of “Workspace scan: any engine” has it checked out · How to merge from the button above/);
  glance.querySelector('.rd-head-acts [data-head="how-to-merge"]').click();
  const text = doc.getElementById('viewer').textContent;
  assert.match(text, /main is checked out in the local copy of “Workspace scan: any engine”\. Merge it there:/);
  assert.ok(text.split('\n').includes(`cd '${copy}' && git merge --ff-only --no-overwrite-ignore 'worca-cc/feat-ps' && git branch -d 'worca-cc/feat-ps'`), text);
});
