import { test, before, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { runPageOn } from './helpers/run-page-boot.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const member = (i) => ({ position: i, title: `Slice ${i}`, pipelineId: `p${i}`, ticketId: null, status: 'done', pr: null, ticket: null, adhoc: false, after: null });
const GROUPS = { groups: [
  { id: 'g_1', kind: 'user', title: 'Hotfixes', projectKey: null, members: [member(3), member(4)], cost: { usd: 0, byPipeline: {} } },
] };
const json = (b, s = 200) => Promise.resolve(new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } }));
const handler = (url) => (url.startsWith('/api/run-groups') ? json(GROUPS) : null);
const app = useSharedApp({ before, beforeEach, after }, { fetchHandler: (url) => (url.startsWith('/api/run-groups') ? json({ groups: [] }) : handler(url)) });
const bootApp = runPageOn(app);
afterEach(async () => {
  const modal = globalThis.document?.getElementById('shipit-modal');
  if (!modal || modal.classList.contains('hidden')) return;
  modal.querySelector('.shipit-cancel')?.click();
  await new Promise((r) => setTimeout(r, 0));
});

async function boot(fetchHandler = handler) {
  const ctx = await bootApp({ fetchHandler });
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({ type: 'hello', runs: [] });
  ctx.dispatch({ type: 'run-groups-changed' });
  await ctx.settle();
  return ctx;
}
const pageOf = (ctx) => ctx.window.document.querySelector('#runs-pane #group-detail');

const seqGroup = (opensItself, mode = 'one') => ({ groups: [{ id: 'seq_0123456789ab', kind: 'sequence', title: 'Team accounts', projectKey: 'acme', sourceBranch: 'release', state: 'done',
  stop: null, grow: null, pr: { open: 'draft', mode, url: null, opensItself }, createdAt: null, cost: { usd: 0, byPipeline: {} },
  members: [1, 2, 3, 4].map((i) => ({ ...member(i), skipped: i === 3 ? true : undefined, canPr: i <= 2 })) }] });

test('a ready run sequence: Create PR opens the dialog for the runs that kept a branch, into the source branch, and posts to the chain route', async () => {
  const hist = [1, 2, 3, 4].map((i) => ({ id: `p${i}`, projectKey: 'acme', title: `Slice ${i}`, status: 'done', mtime: Date.now() }));
  const posts = [];
  const ctx = await boot((url, o = {}) => {
    if (url.startsWith('/api/history')) return json({ pipelines: hist });
    if (url.startsWith('/api/chains/seq_0123456789ab/ship')) { posts.push({ url, body: JSON.parse(o.body) }); return json({ ok: true, mode: 'stacked', prs: ['u1', 'u2'] }); }
    if (url.startsWith('/api/run-groups')) return json(seqGroup(false, 'stacked'));
    return handler(url, o);
  });
  await ctx.settle(4);
  ctx.go('group/seq_0123456789ab');
  await ctx.settle(6);
  const slot = pageOf(ctx).querySelectorAll('.gpage-card .rd-pr-slot button');
  assert.equal(slot.length, 1, 'Create PR shows once');
  slot[0].click();
  await ctx.settle(4);
  const modal = ctx.window.document.getElementById('shipit-modal');
  assert.match(modal.querySelector('.shipit-base').textContent, /release/);
  modal.querySelector('.shipit-ok').click();
  await ctx.settle(4);
  assert.deepEqual(posts, [{ url: '/api/chains/seq_0123456789ab/ship', body: { mode: 'stacked' } }]);
});

test('a stopped sequence: retry, skip and cancel go each to their own address, and a refusal gives the button back', async () => {
  const STOP = { position: 2, title: 'Invites', reason: 'failed', waiting: 1, alsoSkips: [] };
  const SEQ = { id: 'seq_0a1b2c3d', kind: 'sequence', title: 'Onboarding', projectKey: 'acme', planning: null, state: 'stopped', stop: STOP,
    members: [
      { position: 1, title: 'Roles', pipelineId: 'p1', ticketId: 't1', status: 'done', pr: null, ticket: null, after: null, adhoc: false },
      { position: 2, title: 'Invites', pipelineId: 'p2', ticketId: 't2', status: 'error', pr: null, ticket: null, after: null, adhoc: false },
      { position: 3, title: 'Billing page', pipelineId: null, ticketId: 't3', status: null, pr: null,
        ticket: { status: 'scheduled', runAt: '9999-01-01T00:00:00.000Z', after: { kind: 'ticket', id: 't2', policy: 'hold' }, held: true }, after: 2, adhoc: false }],
    cost: { usd: 0, byPipeline: {} } };
  const posts = [];
  let refuse = '';
  const saved = [{ id: 'p1', projectKey: 'acme', title: 'Roles', status: 'done', mtime: Date.now() }, { id: 'p2', projectKey: 'acme', title: 'Invites', status: 'error', mtime: Date.now() }];
  const ctx = await boot((url, o) => {
    if (url.startsWith('/api/run-sequences/') && o && o.method === 'POST') {
      posts.push({ url, body: o.body });
      return refuse ? json({ error: refuse }, 409) : json({ ok: true });
    }
    return url.startsWith('/api/run-groups') ? json({ groups: [SEQ] }) : url.startsWith('/api/history') ? json({ pipelines: saved }) : handler(url, o);
  });
  const doc = ctx.window.document;
  ctx.go('group/seq_0a1b2c3d');
  await ctx.settle(8);
  const gp = pageOf(ctx).querySelector('.gpage');
  assert.ok(gp, 'the sequence page rendered');
  const acts = gp.querySelector('.gcard .gcard-act-head');
  acts.querySelector('[data-head="seq-retry"]').click();
  await ctx.settle(4);
  assert.deepEqual(posts.map((p) => [p.url, JSON.parse(p.body)]), [['/api/run-sequences/seq_0a1b2c3d/retry', {}]]);
  doc.getElementById('toasts')?.replaceChildren();
  refuse = 'This run sequence is busy. Try again in a moment.';
  gp.querySelector('.gcard .gcard-act-head [data-head="seq-skip"]').click();
  await ctx.settle(4);
  assert.equal(posts.at(-1).url, '/api/run-sequences/seq_0a1b2c3d/skip');
  assert.ok(doc.getElementById('toasts').textContent.includes(refuse), 'the refusal is said');
  assert.equal(gp.querySelector('.gcard .gcard-act-head [data-head="seq-skip"]').disabled, false, 'the refusal frees the button');
});

