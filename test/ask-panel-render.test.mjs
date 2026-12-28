import { test } from 'node:test';
import assert from 'node:assert/strict';

import { makePanel, openChat } from './helpers/ask-panel-harness.mjs';
import { checkRows } from './helpers/rows.mjs';
import { waitFor } from './helpers/wait.mjs';
import { registerRunProposalCard } from '../ui/public/chat/run-proposal-card.mjs';

const TID = 'ask_00000001';

function listBody(over = {}) {
  return { threads: [{ id: TID, title: 'My thread', updatedAt: 't', createdAt: 't', model: null, effort: null, sessionId: null, context: null, totals: {}, runLinks: 0, inFlight: false, ...over }] };
}

function snapBody(messages, over = {}) {
  return {
    thread: { id: TID, title: 'My thread', createdAt: 't', updatedAt: 't', model: null, effort: null, sessionId: null, context: null, totals: { costUsd: 0.5, input: 100, output: 200, cacheRead: 0, cacheCreation: 0, turns: 2, agents: 1 } },
    messages,
    attachments: [],
    runLinks: [],
    inFlight: null,
    ...over,
  };
}

function handlerFor(snapshot) {
  return (url) => {
    if (url.startsWith(`/api/ask/threads/${TID}`)) return { ok: true, status: 200, json: async () => snapshot };
    if (url.startsWith('/api/ask/threads')) return { ok: true, status: 200, json: async () => listBody() };
    return { ok: true, status: 200, json: async () => ({}) };
  };
}

async function openThread(ctx) {
  await openChat(ctx, TID);
}

const userRow = (id, seq, text, blocks = []) => ({ id, threadId: TID, seq, role: 'user', text, blocks, status: null, reason: null, model: null, effort: null, usage: null, costUsd: null, durationMs: null, createdAt: 't' });

test('markup in a message or a chat title shows as text and makes no element', async () => {
  const markup = '<img src="x" onerror="alert(1)">';
  const snapshot = snapBody([userRow('askm_u0000001', 1, markup)]);
  snapshot.thread.title = markup;
  const ctx = makePanel({ fetchHandler: (url) => (url.startsWith('/api/ask/threads?')
    ? { ok: true, status: 200, json: async () => listBody({ title: markup }) } : handlerFor(snapshot)(url)) });
  ctx.panel.setHost('dock');
  await openThread(ctx);
  await ctx.tick();
  for (const place of ['.ask-user-bubble', '.ask-title', '.ask-side-recent-t']) assert.equal(ctx.doc.querySelector(place)?.textContent, markup, place);
  assert.equal(ctx.doc.querySelector('[onerror]'), null);
});

const DIR = '/repos/shop';
const RUN_CARD = { target: 'project', projectKey: 'shop-0a1b2c3d', projectName: 'shop', projectDir: DIR, title: 'Dark mode', brief: 'Add dark mode', workflowId: 'wf_own', workflowName: 'Own',
  guardrailsId: 'strict', engine: 'claude', execEnv: 'e2b', tags: ['client:acme'], nodes: { n_plan: { model: 'big', effort: 'low', subagentModel: 'opus' } }, pr: { open: 'draft' },
  featureBranch: 'feat/dark', sourceBranch: 'main', attachments: [{ id: 'att_1', name: 'notes.txt', bytes: 1 }],
  schedule: { kind: 'repeat', rule: { freq: 'daily', interval: 2, time: '03:40', tz: 'UTC', anchor: '2026-12-01', end: { type: 'never' } }, overlap: 'queue', maxFailures: 4 } };
const RUN_BODY = { prompt: 'Add dark mode', title: 'Dark mode', workflowId: 'wf_own', guardrailsId: 'strict', engine: 'claude', execEnv: 'e2b', tags: ['client:acme'], mock: false, pr: { open: 'draft' },
  overlay: { nodes: { n_plan: { model: 'big', effort: 'low', subagentModel: 'opus' } } }, featureBranch: 'feat/dark', sourceBranch: 'main', projectDir: DIR, extras: [{ name: 'notes.txt', dataBase64: 'eA==' }],
  repeat: { rule: RUN_CARD.schedule.rule, overlap: 'queue', maxFailures: 4 } };
const NOW_CARD = { ...RUN_CARD, schedule: null };
const NOW_BODY = { ...RUN_BODY, repeat: undefined };
const TWO = { workspaceId: 'wks-all-1', sourceBranchByKey: { 'shop-0a1b2c3d': 'dev', 'docs-0a1b2c3d': 'main' } };
const SEQUENCE = { type: 'run-sequence', projectKey: 'shop-0a1b2c3d', projectName: 'shop', projectDir: DIR, title: 'Two parts', workflowId: 'wf_own', sourceBranch: 'main', members: [{ title: 'One', position: 1 }, { title: 'Two', position: 2 }] };

test('Start on a card in the chat sends all that the card shows with the branch that the person picked, and a refusal says why on the card', async () => {
  registerRunProposalCard();
  const cards = [
    { name: 'a run on a schedule', card: RUN_CARD, body: RUN_BODY },
    { name: 'a run on another local branch', card: NOW_CARD, pick: ['local', 'dev'], body: { ...NOW_BODY, sourceBranch: 'dev' } },
    { name: 'a run on a branch of the remote', card: NOW_CARD, pick: ['remote', 'next'], body: { ...NOW_BODY, sourceBranch: 'next', syncBeforeStart: true } },
    { name: 'a run on the branch itself', card: { ...NOW_CARD, sameAsSource: true }, pick: ['local', 'dev'], body: { ...NOW_BODY, sourceBranch: 'dev', sameAsSource: true, featureBranch: undefined } },
    { name: 'a run in a workspace', card: { ...NOW_CARD, ...TWO, target: 'workspace', projectDir: null, sourceBranch: null, members: [] }, body: { ...NOW_BODY, ...TWO, projectDir: undefined, sourceBranch: undefined } },
    { name: 'a run without a project', card: { ...NOW_CARD, target: 'none', projectDir: null, projectKey: null }, body: { ...NOW_BODY, noProject: true, projectDir: undefined, sourceBranch: undefined, featureBranch: undefined, pr: undefined } },
    { name: 'a sequence', card: SEQUENCE, path: '/api/run-sequences', body: {} },
    { name: 'a sequence on another branch', card: SEQUENCE, path: '/api/run-sequences', pick: ['local', 'dev'], body: { sourceBranch: 'dev' } },
    { name: 'a sequence on a branch of the remote', card: SEQUENCE, path: '/api/run-sequences', pick: ['remote', 'next'], body: { sourceBranch: 'next', syncBeforeStart: true } },
  ];
  await checkRows(cards.map(({ name, card, path = '/api/run', pick, body }) => ({ name, run: async () => {
    const snapshot = snapBody([{ ...userRow('askm_a0000001', 1, ''), role: 'assistant', status: 'done', blocks: [{ kind: 'card', id: 'card_1', state: 'proposed', card }] }]);
    const answers = { '/api/branches': { branches: ['main', 'dev'], current: 'main', remote: { name: 'origin', branches: ['main', 'next'] } }, '/api/run-defaults': { chatSourceBranch: { needs: [] } } };
    const prefills = [];
    const ctx = makePanel({ openNewPipeline: (p) => prefills.push(p), fetchHandler: (url, opts) => {
      const at = url.split('?')[0];
      if (opts.method === 'POST' && at === path) return { ok: false, status: 409, json: async () => ({ error: 'the team limit is reached' }) };
      if (at.endsWith('/attachments/att_1')) return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode('x').buffer };
      return answers[at] ? { ok: true, status: 200, json: async () => answers[at] } : handlerFor(snapshot)(url);
    } });
    ctx.panel.setHost('dock');
    await openThread(ctx);
    const $ = (sel) => ctx.doc.querySelector(sel);
    const button = (sel) => waitFor(() => { ctx.flush(); const b = $(sel); return b?.getAttribute('aria-disabled') === 'true' ? null : b; });
    if (pick) {
      (await button('.rpc-pick-branch')).click();
      const leaf = await waitFor(() => $(`.rpc-tree-leaf[data-from="${pick[0]}"][data-name="${pick[1]}"]`));
      leaf.click();
    }
    (await button('.rpc-start')).click();
    const sent = await waitFor(() => ctx.fetchCalls.find((c) => c.url === path && c.opts.method === 'POST'));
    assert.deepEqual(JSON.parse(sent.opts.body), JSON.parse(JSON.stringify({ askThreadId: TID, askCardId: 'card_1', ...body })));
    await waitFor(() => /the team limit is reached/.test($('.rpc-extra')?.textContent));
    if (pick && path === '/api/run') {
      (await button('.rpc-adv')).click();
      const [form] = await waitFor(() => prefills.length && prefills);
      assert.equal(form.sourceBranch, pick[1], 'Advanced opens New run on the picked branch');
    }
  } })));
});
