// test/ui-run-sequence-card.test.mjs — plan 05 (05-5, C15; README S19): the card for several runs in a row. Its four
// lines (the title; the plans with More, which opens the members; the project, the count and the workflow; the source
// and the branches), its chips, Decline and Start <n> runs to plan 04's door (ctx.startSequence), the door's answers,
// and the one line after an answer (the sequence's word, View runs). The last rows go through the real panel ctx.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

import { SEQUENCE_CARD_TYPE, buildRunSequenceCard, registerRunProposalCard } from '../ui/public/chat/run-proposal-card.mjs';
import { chatCardBuilder, _resetChatExtensions } from '../ui/public/chat/extensions.mjs';
import { SOURCE_BRANCH_TEXT } from '../src/shared/chat-source-branch.mjs';
import { makePanel } from './helpers/ask-panel-harness.mjs';
import { stampFrames } from './helpers/ask-frames.mjs';

const TID = 'ask_00000001';
const MID = 'askm_00000001';
const SEQ_ID = 'seq_0123456789ab';
const DEFAULTS = Object.freeze({ engine: 'claude', execEnv: 'local', prOpen: 'draft', guardrails: 'normal',
  chatSourceBranch: { mode: 'current', source: 'default', needs: [] } });
const settle = async (n = 6) => { for (let i = 0; i < n; i += 1) await new Promise((r) => setTimeout(r, 0)); };
const click = (el) => el.dispatchEvent(new el.ownerDocument.defaultView.Event('click', { bubbles: true }));

const planOf = (n, files = []) => ({ from: 'run', run: 'a1b2c3d4', runTitle: 'Plan the team area', path: `plans/${n}.md`, name: `${n}.md`, files });
const SEQ = Object.freeze({
  type: 'run-sequence', title: 'Team invites and billing', projectKey: 'acme-web-00000001', projectName: 'acme-web',
  projectDir: '/repos/acme-web', workflowId: 'wf_build_plan', workflowName: 'Build a plan', steps: ['Implementer', 'Reviewer'],
  sourceBranch: 'dev', pr: { open: null, mode: 'stacked' }, named: ['pr'], fromRun: 'a1b2c3d4',
  members: [
    { position: 1, title: 'Roles and permissions', plan: planOf(1, ['roles.csv']), dependsOn: [] },
    { position: 2, title: 'Invites', plan: planOf(2), dependsOn: [1] },
    { position: 3, title: 'Billing data', plan: planOf(3), dependsOn: [1] },
    { position: 4, title: 'Billing page', plan: planOf(4, ['mock.png', 'copy.md']), dependsOn: [2, 3] },
  ],
});
const block = (card = SEQ, extra = {}) => ({ kind: 'card', id: 'card_00a0c501', state: 'proposed', card: structuredClone(card), ...extra });

function makeCtx(over = {}) {
  const dom = new JSDOM('<!doctype html><html><body><main id="m"></main></body></html>', { url: 'http://localhost/' });
  const doc = dom.window.document;
  const rec = { starts: [], posts: [], announced: [], reads: [], intervals: [], cleared: [], subs: 0, unsubs: 0, branchReads: 0 };
  const listeners = new Set();
  dom.window.setInterval = (fn, ms) => { rec.intervals.push({ fn, ms }); return rec.intervals.length; };
  dom.window.clearInterval = (n) => { rec.cleared.push(n); };
  const ctx = {
    doc, win: dom.window,
    threadId: () => TID,
    announce: (t) => rec.announced.push(t),
    postCard: async (b, body) => { rec.posts.push({ id: b.id, body }); return over.postCard ? over.postCard(body) : { ok: true }; },
    startSequence: async (b, opts) => { rec.starts.push({ id: b.id, opts }); return over.startSequence ? over.startSequence(opts, rec.starts.length) : { ok: true, id: SEQ_ID }; },
    readSequence: async (id) => { rec.reads.push(id); return over.readSequence ? over.readSequence(id) : null; },
    runDefaults: async () => (over.runDefaults ? over.runDefaults() : DEFAULTS),
    branchesOf: async () => { rec.branchReads += 1; return { status: 'ok', branches: ['main', 'dev'], current: 'main' }; },
    revealCard: () => true,
    runStore: { get: () => null, subscribe: (fn) => { rec.subs += 1; listeners.add(fn); return () => { rec.unsubs += 1; listeners.delete(fn); }; } },
  };
  return { ctx, rec, doc, poke: (id, type) => { for (const fn of [...listeners]) fn(id, type); } };
}
async function paint(card = SEQ, over = {}, extra = {}) {
  const t = makeCtx(over);
  const b = block(card, extra);
  const made = buildRunSequenceCard(b, t.ctx);
  t.doc.getElementById('m').appendChild(made.el);
  await settle();
  return { ...t, block: b, made, el: made.el, q: (s) => made.el.querySelector(s), qa: (s) => [...made.el.querySelectorAll(s)] };
}
const metaText = (c) => c.qa('.rpc-meta > span').map((s) => s.textContent).join(' ');
const startLabel = (c) => c.q('.rpc-start-label').textContent;

beforeEach(() => _resetChatExtensions());

test('the type, registered beside the run proposal card', () => {
  assert.equal(SEQUENCE_CARD_TYPE, 'run-sequence');
  registerRunProposalCard();
  assert.equal(chatCardBuilder(SEQUENCE_CARD_TYPE), buildRunSequenceCard);
});

test("line 1 and line 2: the title, then 'Roles and permissions, then Invites, Billing data, Billing page.'", async () => {
  const c = await paint();
  assert.equal(c.el.tagName, 'ARTICLE');
  assert.ok(c.el.classList.contains('rpc-card') && c.el.classList.contains('rpc-seq'));
  assert.equal(c.el.getAttribute('aria-label'), 'Proposal for 4 runs: Team invites and billing');
  assert.equal(c.el.dataset.state, 'proposed');
  assert.equal(c.q('.rpc-title').textContent, 'Team invites and billing');
  assert.equal(c.q('.rpc-seq-plans').textContent, 'Roles and permissions, then Invites, Billing data, Billing page.');
});

test("More: four rows, 'builds on 1', '1 file'; Less closes them", async () => {
  const c = await paint();
  const list = c.q('.rpc-members');
  assert.ok(list.hidden, 'closed at first');
  const more = c.q('.rpc-more');
  assert.equal(more.getAttribute('aria-controls'), list.id);
  assert.equal(more.getAttribute('aria-expanded'), 'false');
  click(more);
  assert.equal(list.hidden, false);
  assert.equal(more.textContent, 'Less');
  assert.equal(more.getAttribute('aria-expanded'), 'true');
  const rows = c.qa('.rpc-member');
  assert.equal(rows.length, 4);
  const cells = rows.map((r) => [...r.children].map((x) => x.textContent));
  assert.deepEqual(cells, [
    ['1', 'Roles and permissions', '1 file'],
    ['2', 'Invites', 'builds on 1'],
    ['3', 'Billing data', 'builds on 1'],
    ['4', 'Billing page', 'builds on 2 and 3 · 2 files'],
  ]);
  click(more);
  assert.ok(list.hidden);
  assert.equal(more.textContent, 'More');
});

test("line 3: 'acme-web · 4 runs · Build a plan', two step dots", async () => {
  const c = await paint();
  assert.equal(metaText(c), 'acme-web · 4 runs · Build a plan');
  assert.equal(c.qa('.rpc-steps i').length, 2);
  assert.equal(c.q('.rpc-steps').title, 'Implementer, Reviewer');
});

test("line 4: 'dev → 4 branches, each on the one before'", async () => {
  const c = await paint();
  const br = c.q('.rpc-branch');
  assert.equal(br.title, 'dev → 4 branches, each on the one before');
  assert.equal(c.q('.rpc-branch-from').textContent, 'dev');
  assert.equal(c.q('.rpc-seq-branches').textContent, '4 branches, each on the one before');
  assert.equal(c.q('.rpc-branch-arrow').getAttribute('aria-hidden'), 'true');
});

test('chip A PR per run; No PR only while the default opens one; then the named settings', async () => {
  const c = await paint();
  assert.deepEqual(c.qa('.rpc-chip').map((x) => x.textContent), ['A PR per run']);
  const none = await paint({ ...SEQ, pr: { open: 'none', mode: 'one' } });
  assert.deepEqual(none.qa('.rpc-chip').map((x) => x.textContent), ['No PR']);
  const same = await paint({ ...SEQ, pr: { open: 'none', mode: 'one' } }, { runDefaults: () => ({ ...DEFAULTS, prOpen: 'none' }) });
  assert.equal(same.q('.rpc-chips'), null, 'no PR is the default: no chip');
  const named = await paint({ ...SEQ, named: ['engine', 'tags'], engine: 'codex', tags: ['kind:spike'] });
  assert.deepEqual(named.qa('.rpc-chip').map((x) => x.textContent), ['A PR per run', 'OpenAI Codex', '1 tag']);
});

test('Start posts the two ids, and the picked branch when the card named none', async () => {
  const c = await paint();
  assert.deepEqual(c.qa('.rpc-actions button').map((b) => b.textContent), ['Decline', 'Start 4 runs']);
  click(c.q('.rpc-start'));
  await settle();
  assert.deepEqual(c.rec.starts, [{ id: 'card_00a0c501', opts: {} }], 'a card that names dev sends no branch');
  const gate = { ...DEFAULTS, chatSourceBranch: { mode: 'require', source: 'project', needs: ['acme-web'] } };
  const p = await paint({ ...SEQ, sourceBranch: null }, { runDefaults: () => gate });
  assert.equal(p.q('.rpc-pick-branch').textContent, 'Pick a branch');
  assert.equal(p.q('.rpc-start').getAttribute('aria-disabled'), 'true', 'blocked until a branch is picked');
  click(p.q('.rpc-start'));
  await settle();
  assert.equal(p.rec.starts.length, 0);
  click(p.q('.rpc-pick-branch'));
  await settle();
  const dev = [...p.doc.querySelectorAll('.wfv-menu [role^="menuitem"]')].find((b) => b.textContent.includes('dev'));
  click(dev);
  await settle();
  assert.equal(p.q('.rpc-pick-branch').textContent, 'dev');
  assert.equal(p.q('.rpc-branch').title, 'dev → 4 branches, each on the one before');
  click(p.q('.rpc-start'));
  await settle();
  assert.deepEqual(p.rec.starts, [{ id: 'card_00a0c501', opts: { sourceBranch: 'dev' } }]);
});

test('fixed mode: the card names the Fixed branch, asks nothing, and Start sends no branch (#1820)', async () => {
  const fixed = { ...DEFAULTS, chatSourceBranch: { mode: 'fixed', source: 'project', branch: 'release/x', needs: [] } };
  const p = await paint({ ...SEQ, sourceBranch: null }, { runDefaults: () => fixed });
  assert.equal(p.q('.rpc-branch-from').textContent, 'Fixed branch: release/x');
  assert.equal(p.q('.rpc-pick-branch'), null);
  assert.equal(p.rec.branchReads, 0, 'the checked-out branch is never read');
  assert.equal(p.q('.rpc-branch').title, 'Fixed branch: release/x → 4 branches, each on the one before');
  assert.equal(p.q('.rpc-start').getAttribute('aria-disabled'), null);
  click(p.q('.rpc-start'));
  await settle();
  assert.deepEqual(p.rec.starts, [{ id: 'card_00a0c501', opts: {} }]);
  const failed = await paint({ ...SEQ, sourceBranch: null }, { runDefaults: () => null });
  assert.equal(failed.q('.rpc-pick-branch'), null, 'a failed defaults read asks for nothing');
  assert.equal(failed.q('.rpc-start').getAttribute('aria-disabled'), null);
});

test('Start 4 runs reads Starting… and a second press posts nothing', async () => {
  let release;
  const c = await paint(SEQ, { startSequence: () => new Promise((r) => { release = r; }) });
  click(c.q('.rpc-start'));
  await settle();
  assert.equal(startLabel(c), 'Starting…');
  assert.equal(c.el.dataset.state, 'starting');
  assert.ok(c.q('.rpc-start').hasAttribute('data-busy'));
  assert.equal(c.q('.rpc-start').getAttribute('aria-disabled'), 'true');
  click(c.q('.rpc-start'));
  click(c.q('.rpc-decline'));
  await settle();
  assert.equal(c.rec.starts.length, 1);
  assert.equal(c.rec.posts.length, 0, 'Decline waits too');
  assert.equal(startLabel(c), 'Starting…', 'the second press leaves the busy label');
  release({ ok: true, id: SEQ_ID });
  await settle();
  assert.equal(startLabel(c), 'Starting…', 'an accepted start waits for the flip frame');
});

test('a refusal with code source-branch-required shows Pick a branch and the amber line', async () => {
  const c = await paint({ ...SEQ, sourceBranch: null }, {
    startSequence: () => ({ ok: false, status: 400, error: 'Pick a source branch.', code: 'source-branch-required', members: [] }),
  });
  assert.equal(c.q('.rpc-pick-branch'), null, 'the gate answered current: no picker yet');
  click(c.q('.rpc-start'));
  await settle();
  assert.equal(c.q('.rpc-pick-branch').textContent, 'Pick a branch');
  const extra = c.q('.rpc-extra');
  assert.ok(extra.classList.contains('is-warn'));
  assert.equal(extra.textContent, SOURCE_BRANCH_TEXT.pick);
  assert.equal(startLabel(c), 'Start 4 runs');
  assert.equal(c.q('.rpc-start').getAttribute('aria-disabled'), 'true');
});

test("400 'This card already names its branch.' shows on the extra line; the card is proposed again", async () => {
  const c = await paint(SEQ, { startSequence: (_o, n) => (n === 1 ? { ok: false, status: 400, error: 'This card already names its branch.' } : { ok: true, id: SEQ_ID }) });
  click(c.q('.rpc-start'));
  await settle();
  const extra = c.q('.rpc-extra');
  assert.equal(extra.textContent, 'This card already names its branch.');
  assert.equal(extra.getAttribute('role'), 'status');
  assert.equal(c.el.dataset.state, 'proposed');
  assert.equal(startLabel(c), 'Start 4 runs');
  assert.equal(c.q('.rpc-start').getAttribute('aria-disabled'), null);
  click(c.q('.rpc-start'));
  await settle();
  assert.equal(c.rec.starts.length, 2, 'a refused press leaves the card live');
  assert.equal(c.q('.rpc-extra'), null, 'the old refusal goes with the new press');
  const net = await paint(SEQ, { startSequence: () => { throw new TypeError('Failed to fetch'); } });
  click(net.q('.rpc-start'));
  await settle();
  assert.match(net.q('.rpc-extra').textContent, /^Could not start the runs/);
});

test('the open-plans warning is the amber line and Start stays on', async () => {
  const c = await paint({ ...SEQ, warning: '2 plans still have open points: Invites, Billing page.' });
  const extra = c.q('.rpc-extra');
  assert.ok(extra.classList.contains('is-warn'));
  assert.equal(extra.textContent, '2 plans still have open points: Invites, Billing page.');
  assert.equal(c.q('.rpc-start').getAttribute('aria-disabled'), null);
  click(c.q('.rpc-start'));
  await settle();
  assert.equal(c.rec.starts.length, 1);
  const note = await paint({ ...SEQ, note: 'Billing waits on the data run.' });
  assert.ok(note.q('.rpc-extra').classList.contains('is-note'));
});

test('no Advanced', async () => {
  const c = await paint();
  assert.equal(c.q('.rpc-adv'), null);
  assert.ok(!c.qa('button').some((b) => /Advanced/.test(b.textContent)));
});

test('Decline posts dismissed; the line reads Declined with Undo', async () => {
  const c = await paint();
  click(c.q('.rpc-decline'));
  await settle();
  assert.deepEqual(c.rec.posts, [{ id: 'card_00a0c501', body: { state: 'dismissed' } }]);
  c.made.handle.blockChanged(block(SEQ, { state: 'dismissed' }));
  assert.equal(c.q('.rpc-line').dataset.line, 'dismissed');
  assert.equal(c.q('.rpc-line-word').textContent, 'Declined');
  assert.equal(c.q('.rpc-line-title').textContent, 'Team invites and billing');
  click(c.q('.rpc-line-act'));
  await settle();
  assert.deepEqual(c.rec.posts.at(-1), { id: 'card_00a0c501', body: { state: 'proposed' } });
  c.made.handle.blockChanged(block(SEQ));
  assert.equal(c.q('.rpc-line'), null);
  assert.equal(c.q('.rpc-full').hidden, false);
  click(c.q('.rpc-start'));
  await settle();
  assert.equal(c.rec.starts.length, 1, 'Undo brings back a live card');
});

test('answered: Working · title · View runs opens #group/seq_…; pokes of a member run read it again', async () => {
  const view = { id: SEQ_ID, title: 'Team invites and billing', state: 'working', members: [{ position: 1, run: 'p_m1' }, { position: 2, run: null }] };
  const c = await paint(SEQ, { readSequence: () => view }, { state: 'started', sequenceId: SEQ_ID });
  assert.deepEqual(c.rec.reads, [SEQ_ID]);
  const line = c.q('.rpc-line');
  assert.equal(line.dataset.line, 'started');
  assert.equal(c.q('.rpc-line-word').textContent, 'Working');
  assert.equal(c.q('.rpc-line-title').textContent, 'Team invites and billing');
  const dot = c.q('.rpc-line .status-dot');
  assert.ok(dot.classList.contains('is-peach'));
  const act = c.q('.rpc-line-act');
  assert.equal(act.textContent, 'View runs');
  assert.equal(act.getAttribute('href'), `#group/${SEQ_ID}`);
  assert.equal(c.rec.intervals.length, 1);
  assert.equal(c.rec.intervals[0].ms, 30_000);
  c.poke('p_other', 'state');
  await settle();
  assert.equal(c.rec.reads.length, 1, "another run's poke reads nothing");
  view.state = 'needs-you';
  c.poke('p_m1', 'state');
  await settle();
  assert.equal(c.rec.reads.length, 2);
  assert.equal(c.q('.rpc-line-word').textContent, 'Needs you');
  view.state = 'done';
  c.rec.intervals[0].fn();
  await settle();
  assert.equal(c.rec.reads.length, 3);
  assert.deepEqual(c.rec.cleared, [1], 'done: no more reads');
});

test('answered done: the green dot, no word, the title; canceled: the dark grey dot and its word', async () => {
  const c = await paint(SEQ, { readSequence: () => ({ id: SEQ_ID, state: 'done', members: [] }) }, { state: 'started', sequenceId: SEQ_ID });
  const dot = c.q('.rpc-line .status-dot');
  assert.ok(dot.classList.contains('is-green'));
  assert.equal(c.q('.rpc-line-word').textContent, '');
  assert.equal(c.q('.rpc-line-title').textContent, 'Team invites and billing');
  assert.equal(c.rec.intervals.length, 0, 'a finished sequence is never read again');
  const x = await paint(SEQ, { readSequence: () => ({ id: SEQ_ID, state: 'canceled', members: [] }) }, { state: 'started', sequenceId: SEQ_ID });
  assert.ok(x.q('.rpc-line .status-dot').classList.contains('is-dark-grey'));
  assert.equal(x.q('.rpc-line-word').textContent, 'Canceled');
  const unread = await paint(SEQ, {}, { state: 'started', sequenceId: SEQ_ID });
  assert.equal(unread.q('.rpc-line-word').textContent, 'Starting', 'before the first read');
  // An answer naming another sequence is not this card's: the line keeps what it had.
  const other = await paint(SEQ, { readSequence: () => ({ id: 'seq_0000beef', state: 'canceled', members: [] }) }, { state: 'started', sequenceId: SEQ_ID });
  assert.equal(other.q('.rpc-line-word').textContent, 'Starting', 'another sequence\'s view is dropped');
});

// ---- the real panel ctx: startSequence and readSequence ----
const THREAD = { id: TID, title: 'T', createdAt: 't', updatedAt: 't', model: null, effort: null, sessionId: null, context: null, totals: {} };
function api(rec) {
  return (url, opts) => {
    const method = (opts.method || 'GET').toUpperCase();
    const path = url.split('?')[0];
    const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
    if (path === '/api/run-defaults') return json({ engine: { value: 'claude' }, execEnv: { value: 'local' }, pr: { open: { value: 'draft' } }, chatSourceBranch: { mode: 'current', needs: [] } });
    if (path === '/api/run-sequences' && method === 'POST') {
      rec.posts.push(JSON.parse(opts.body));
      return rec.answer ? json(rec.answer.body, rec.answer.status) : json({ id: SEQ_ID }, 201);
    }
    if (path.startsWith('/api/run-sequences/')) { rec.gets.push(path); return json({ id: SEQ_ID, state: 'waiting', members: [] }); }
    if (url.startsWith(`/api/ask/threads/${TID}`) && method === 'GET') return json({ thread: THREAD, messages: [], attachments: [], runLinks: [], inFlight: null });
    return json({});
  };
}
async function openWith(card, extra = {}, rec = { posts: [], gets: [] }, { register = true } = {}) {
  if (register) registerRunProposalCard();
  const ctx = makePanel({ fetchHandler: api(rec) });
  ctx.storage.setItem('worca-cc.ask.thread', TID);
  ctx.panel.open();
  await ctx.tick(); await ctx.tick(); await ctx.tick();
  ctx.flush();
  const frames = stampFrames([
    { type: 'ask-start', userMessageId: 'askm_u0000001', model: 'm', effort: 'high', startedAt: 't' },
    { type: 'ask-card', block: { kind: 'card', id: 'card_00000001', state: 'proposed', card, ...extra } },
  ], { threadId: TID, messageId: MID });
  for (const f of frames) ctx.panel.pushServerFrame(f);
  ctx.flush();
  for (let i = 0; i < 6; i += 1) await ctx.tick();
  ctx.flush();
  return { ctx, rec };
}

test('the panel: Start posts { askThreadId, askCardId } to /api/run-sequences; a refusal comes back with its code', async () => {
  const { ctx, rec } = await openWith(SEQ);
  const start = ctx.doc.querySelector('.rpc-seq .rpc-start');
  assert.ok(start, 'the registered builder draws the sequence card');
  click(start);
  for (let i = 0; i < 6; i += 1) await ctx.tick();
  assert.deepEqual(rec.posts, [{ askThreadId: TID, askCardId: 'card_00000001' }]);
  const r2 = { posts: [], gets: [], answer: { status: 400, body: { error: 'Pick a source branch.', code: 'source-branch-required', members: [] } } };
  const two = await openWith({ ...SEQ, sourceBranch: null }, {}, r2);
  click(two.ctx.doc.querySelector('.rpc-seq .rpc-start'));
  for (let i = 0; i < 6; i += 1) await two.ctx.tick();
  assert.equal(two.ctx.doc.querySelector('.rpc-seq .rpc-extra').textContent, SOURCE_BRANCH_TEXT.pick);
  assert.equal(two.ctx.doc.querySelector('.rpc-seq .rpc-pick-branch').textContent, 'Pick a branch');
});

test('the panel: a started card reads GET /api/run-sequences/<id>', async () => {
  const { ctx, rec } = await openWith(SEQ, { state: 'started', sequenceId: SEQ_ID });
  assert.deepEqual(rec.gets, [`/api/run-sequences/${SEQ_ID}`]);
  assert.equal(ctx.doc.querySelector('.rpc-seq .rpc-line-word').textContent, 'Waiting');
  ctx.panel.destroy();   // the card's 30s re-read goes with it
});

test('the panel: a started run-sequence card is never a run progress card, registered or not (isProgressBlock)', async () => {
  const { ctx } = await openWith(SEQ, { state: 'started', sequenceId: SEQ_ID }, { posts: [], gets: [] }, { register: false });
  assert.equal(ctx.doc.querySelector('.ask-rc'), null, 'no progress card for a sequence block');
  ctx.panel.destroy();
});
