// test/ui-change-cards.test.mjs — the chat's twelve "apply this change?" cards (ui/public/chat/change-cards.mjs), as the chat
// panel draws them: their markup in every state, what each button sends, when a card is built again, which builder draws
// it, and that every card type the assistant can name has something that draws it.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { makePanel } from './helpers/ask-panel-harness.mjs';
import { stampFrames } from './helpers/ask-frames.mjs';
import { checkRows } from './helpers/rows.mjs';
import { CARD_TYPES, PROPOSAL_CARD_TYPES } from '../src/shared/chat-card-types.mjs';
import { registerChatCard, _resetChatExtensions } from '../ui/public/chat/extensions.mjs';
import { CHANGE_CARD_TYPES } from '../ui/public/chat/change-cards.mjs';
import { registerChatActionCards } from '../ui/public/chat/action-cards.mjs';
import { registerEnvironmentCard } from '../ui/public/chat/environment-card.mjs';
import { registerRunQuestionCard } from '../ui/public/chat/run-question-card.mjs';
import { registerScopeSwitchCard } from '../ui/public/chat/scope-switch-card.mjs';
import { registerDesignChatCards } from '../ui/public/design/chat-cards.mjs';

process.env.TZ = 'UTC';   // a schedule card prints instants in the reader's zone

const TID = 'ask_00000001';
const MID = 'askm_00000001';
const START = { type: 'ask-start', userMessageId: 'askm_u0000001', model: 'm', effort: 'high', startedAt: 't' };
const idOf = (n) => `card_${String(n).padStart(8, '0')}`;
const blockOf = (n, state, card, extra = {}) => ({ kind: 'card', id: idOf(n), state, card, ...extra });

beforeEach(() => _resetChatExtensions());

/** An open chat. `posts` records what its cards send; `answer(body)` is what the server says (a promise holds it). */
async function openChat({ answer = () => ({ status: 200, body: {} }) } = {}) {
  const posts = [];
  const ctx = makePanel({ fetchHandler: async (url, opts) => {
    const post = /\/cards\/(card_\d+)$/.exec(url);
    if (post && opts.method === 'POST') {
      posts.push([post[1], JSON.parse(opts.body)]);
      const { status, body } = await answer(JSON.parse(opts.body));
      return { ok: status < 400, status, json: async () => body };
    }
    const thread = { id: TID, title: 'T', createdAt: 't', updatedAt: 't', model: null, effort: null, sessionId: null, context: null, totals: {} };
    return { ok: true, status: 200, json: async () => (url.startsWith(`/api/ask/threads/${TID}`)
      ? { thread, messages: [], attachments: [], runLinks: [], inFlight: null } : {}) };
  } });
  ctx.storage.setItem('worca-cc.ask.thread', TID);
  ctx.panel.open();
  await ctx.tick(); await ctx.tick(); await ctx.tick();
  ctx.flush();
  let seq = 1;
  const push = (...bare) => {
    for (const f of stampFrames(bare, { threadId: TID, messageId: MID, seqStart: seq })) ctx.panel.pushServerFrame(f);
    seq += bare.length;
    ctx.flush();
  };
  push(START);
  const cards = () => [...ctx.doc.querySelectorAll('.ask-card, .ask-card-stub')];
  return { ...ctx, posts, cards, note: () => push({ type: 'ask-block', block: { kind: 'notice', id: `n_${seq}`, text: 'a note' } }),
    show: (...blocks) => { push(...blocks.map((block) => ({ type: 'ask-card', block }))); return cards(); } };
}

// ---- the markup ----------------------------------------------------------------------------------------------------

const NOTE = '<b>why</b>';
const ROUTE_RESULTS = [{ slug: 'acme/a', result: 'routed' }, { slug: 'acme/b', result: 'skipped', reason: 'already records' },
  { path: '/x/c', result: 'failed', error: 'push rejected', hint: 'exempt worca-metrics' }, {}];
const ACTION_CHANGES = [{ op: 'add', label: 'Dev server', after: 'npm run dev' }, { op: 'change', id: 'test', before: 'npm test', after: 'npm run t' },
  { op: 'remove', label: 'Lint', before: 'npm run lint' }, { label: 'Odd' }, {}];
const REMOVE_MEMBER = { type: 'workspace', kind: 'remove_member', workspaceId: 'ws 1', workspaceName: 'team', summary: 'Remove docs from team',
  removed: { name: 'docs', path: '/x/docs', vcs: 'none' }, warnings: ['Its runs stay'] };
const MCP = { type: 'mcp', target: 'files', summary: 'Edit MCP server files', note: NOTE, warnings: ['Runs a command'], effects: ['Off in every set'],
  changes: [{ op: 'add', label: 'Command', after: 'npx files' }, { op: 'change', label: 'Arguments', before: '-a', after: '-b' }, { op: 'remove', label: 'Env', before: 'KEY' }, {}] };
const AT = '2026-09-19T00:00:00.000Z';
const LATER = '2026-09-19T04:00:00.000Z';

/** name → a stored card and the state it is drawn in; `error` is the block's own. No kind, or no field, is an old card. */
const CARDS = {
  'metrics proposed': ['proposed', { type: 'metrics', kind: 'record', projectName: 'proj', note: NOTE, summary: 'Turn "Include my runs" off for proj', effects: ['Stops recording', 'Nothing else'] }],
  'metrics applied': ['applied', { type: 'metrics', kind: 'route_members', workspaceName: 'team', summary: 'Route every member', effects: ['no'], result: { detail: '1 routed', results: ROUTE_RESULTS } }],
  'metrics applied, no result': ['applied', { type: 'metrics', kind: 'enable', summary: 'Enable team metrics' }],
  'metrics failed': ['failed', { type: 'metrics', kind: 'workspace_home', summary: 'Set home', result: { error: 'push rejected', hint: 'exempt worca-metrics' } }],
  'metrics failed, the block says why': ['failed', { type: 'metrics', kind: 'enable', summary: 'Enable', result: { error: 'no' } }, 'offline'],
  'metrics declined': ['declined', { type: 'metrics', summary: 'Enable' }],
  'metrics, enable': ['proposed', { type: 'metrics', kind: 'enable', summary: 'Enable team metrics' }],
  'metrics, home': ['proposed', { type: 'metrics', kind: 'workspace_home' }],
  'metrics, route': ['proposed', { type: 'metrics', kind: 'route_members' }],
  'metrics, old': ['proposed', { type: 'metrics' }],
  'policy proposed': ['proposed', { type: 'policy', kind: 'edit', projectName: 'billing', note: NOTE, summary: 'Edit policy', effects: ['One commit'],
    changes: [{ label: 'Cap', before: '$25', after: '$30' }, { key: 'minimum', before: null, after: 'Normal' }, { before: 'x' }] }],
  'policy applied': ['applied', { type: 'policy', kind: 'edit', summary: 'Edit policy', changes: [{ label: 'Cap', before: '$25', after: '$30' }], result: { detail: 'published' } }],
  'policy failed': ['failed', { type: 'policy', kind: 'route_members', summary: 'Route' }],
  'policy declined': ['declined', { type: 'policy' }],
  'policy, follow': ['proposed', { type: 'policy', kind: 'enable', mode: 'follow', summary: 'Follow' }],
  'policy, set up': ['proposed', { type: 'policy', kind: 'enable', summary: 'Set up', changes: [] }],
  'policy, home': ['proposed', { type: 'policy', kind: 'workspace_home', workspaceName: 'team' }],
  'policy, route': ['proposed', { type: 'policy', kind: 'route_members' }],
  'policy, old': ['proposed', { type: 'policy' }],
  'schedule proposed': ['proposed', { type: 'schedule', action: 'move', targetName: 'shop', note: NOTE, summary: 'Move "Upgrade"', before: { at: AT }, after: { at: LATER } }],
  'schedule applied': ['applied', { type: 'schedule', action: 'run_now', summary: 'Start "Upgrade" now', before: { at: AT }, result: { detail: 'Started' } }],
  'schedule failed': ['failed', { type: 'schedule', action: 'cancel', summary: 'Cancel "Upgrade"' }, 'it started already'],
  'schedule declined': ['declined', { type: 'schedule' }],
  'schedule, run now': ['proposed', { type: 'schedule', action: 'run_now', itemKind: 'recurring', summary: 'Run "Nightly" once now', before: { at: AT } }],
  'schedule, move after a run': ['proposed', { type: 'schedule', action: 'move', summary: 'Move', before: { when: 'after A' }, after: { text: 'After B' } }],
  'schedule, edit': ['proposed', { type: 'schedule', action: 'edit', summary: 'Change', before: { sentence: 'Daily 02:00' }, after: { sentence: 'Daily 03:00', next: [{ at: AT }, { at: LATER }, { at: 'x' }] } }],
  'schedule, edit without a new time': ['proposed', { type: 'schedule', action: 'edit', before: { sentence: 'Daily 02:00' }, after: { sentence: 'Daily 02:00', next: [] } }],
  'schedule, cancel': ['proposed', { type: 'schedule', action: 'cancel', itemKind: 'once', before: { at: AT } }],
  'schedule, delete': ['proposed', { type: 'schedule', action: 'delete', before: {}, after: {} }],
  'schedule, old': ['proposed', { type: 'schedule', action: 'pause' }],
  'model proposed': ['proposed', { type: 'model', kind: 'edit_model', summary: 'Edit qwen', note: NOTE, warnings: ['No limit'], rows: [{ field: 'Efforts', before: null, after: 'low' }, { before: 'x', after: '' }] }],
  'model applied': ['applied', { type: 'model', kind: 'provider', summary: 'Connect Azure', rows: [{ field: 'Key' }], warnings: ['w'], result: { detail: 'Saved' } }],
  'model failed': ['failed', { type: 'model', kind: 'provider', summary: 'Connect Azure', result: { error: 'no key' } }],
  'model declined': ['declined', { type: 'model' }],
  'model, add': ['proposed', { type: 'model', kind: 'add_model', rows: [{ field: 'Id', after: 'qwen' }, { field: 'Env' }], warnings: [] }],
  'model, remove': ['proposed', { type: 'model', kind: 'remove_model', rows: [{ field: 'Id', before: 'qwen' }, { field: 'Env' }] }],
  'model, provider': ['proposed', { type: 'model', kind: 'provider' }],
  'model, import': ['proposed', { type: 'model', kind: 'import_copilot', rows: [] }],
  'model, old': ['failed', { type: 'model', kind: 'other' }],
  'clone proposed': ['proposed', { type: 'clone', summary: 'Clone acme/shop', note: NOTE, url: 'https://github.com/acme/shop', branch: 'dev', dir: '/x/shop', github: 'signed in' }],
  'clone cloning': ['cloning', { type: 'clone', summary: 'Clone acme/shop', url: 'https://dev.azure.com/acme/shop', github: 'a token' }],
  'clone applied': ['applied', { type: 'clone', name: 'shop', summary: 'Clone acme/shop', url: 'https://bitbucket.org/acme/shop', github: 'a password', result: { project: { path: '/x/shop' } } }],
  'clone applied, no project': ['applied', { type: 'clone', summary: 'Clone acme/shop', result: { project: {} } }],
  'clone failed': ['failed', { type: 'clone', result: { error: 'not found' } }],
  'clone declined': ['declined', { type: 'clone' }],
  'project proposed': ['proposed', { type: 'project', kind: 'create', summary: 'Create landing', name: 'landing', path: '/me/landing', displayPath: '~/landing', vcs: 'none', note: NOTE }],
  'project applied': ['applied', { type: 'project', kind: 'create', name: 'landing', vcs: 'git', result: { project: { path: '/me/landing' } } }],
  'project failed': ['failed', { type: 'project', kind: 'create' }],
  'project declined': ['declined', { type: 'project' }],
  'project, add': ['proposed', { type: 'project', kind: 'add', name: 'docs', path: '/x/docs', vcs: 'git' }],
  'project, added': ['applied', { type: 'project', kind: 'add', summary: 'Add docs', result: { project: { name: 'docs', path: '/x/docs', displayPath: '~/docs' } } }],
  'project, not added': ['failed', { type: 'project', kind: 'add' }, 'Part of mono'],
  'project declined, add': ['declined', { type: 'project', kind: 'add' }],
  'workspace proposed': ['proposed', { type: 'workspace', kind: 'create', name: 'team', summary: 'Create team', note: NOTE, warnings: ['Slow'], effects: ['Scans both'],
    members: [{ name: 'a', path: '/x/a' }, { name: 'b', vcs: 'none' }, null, { path: '/x/c' }] }],
  'workspace applied': ['applied', { type: 'workspace', kind: 'add_members', workspaceName: 'team', added: [{ name: 'c' }], warnings: ['w'], result: { workspaceId: 'ws 2', detail: 'Added' } }],
  'workspace failed': ['failed', { type: 'workspace', kind: 'rename', workspaceId: 'ws', workspaceName: 'team', name: 'crew' }, 'taken'],
  'workspace declined': ['declined', { type: 'workspace' }],
  'workspace, remove': ['proposed', { ...REMOVE_MEMBER, rescan: 'full', recommendation: { level: 'partial', reason: 'Two edges go', partialAvailable: true } }],
  'workspace, remove, no partial': ['proposed', { ...REMOVE_MEMBER, rescan: 'partial', recommendation: { level: 'none', partialAvailable: false } }],
  'workspace, remove, no advice': ['proposed', REMOVE_MEMBER],
  'workspace, removed': ['applied', { ...REMOVE_MEMBER, recommendation: { level: 'none' } }],
  'workspace, add': ['proposed', { type: 'workspace', kind: 'add_members', workspaceName: 'team', added: [{ name: 'c' }] }],
  'workspace, rename': ['proposed', { type: 'workspace', kind: 'rename', workspaceName: 'team', name: 'crew' }],
  'workspace, old': ['applied', { type: 'workspace' }],
  'actions proposed': ['proposed', { type: 'actions', kind: 'project', projectKey: 'shop 1', summary: 'Change the actions', note: NOTE, changes: ACTION_CHANGES, warnings: ['Runs as you'], effects: ['Saved only'] }],
  'actions applied': ['applied', { type: 'actions', kind: 'project', projectKey: 'shop 1', changes: ACTION_CHANGES, warnings: ['w'], result: { detail: 'Saved' } }],
  'actions failed': ['failed', { type: 'actions', kind: 'stacks', workspaceId: 'ws', changes: ACTION_CHANGES }],
  'actions declined': ['declined', { type: 'actions' }],
  'actions, stacks': ['applied', { type: 'actions', kind: 'stacks', workspaceId: 'ws 1', summary: 'Add stacks', changes: null }],
  'actions, stacks of no workspace': ['applied', { type: 'actions', kind: 'stacks' }],
  'actions, old': ['applied', { type: 'actions' }],
  'mcp proposed': ['proposed', { ...MCP, kind: 'edit' }],
  'mcp applied': ['applied', { ...MCP, kind: 'edit', alreadyPresent: [{ name: 'x' }], result: { detail: 'Saved' } }],
  'mcp failed': ['failed', { ...MCP, kind: 'add', result: { error: 'the name is taken' } }],
  'mcp declined': ['declined', { type: 'mcp' }],
  'mcp, import': ['proposed', { type: 'mcp', kind: 'import', alreadyPresent: [{ name: 'files', from: 'Cursor' }, {}] }],
  'mcp, remove': ['proposed', { type: 'mcp', kind: 'remove', summary: 'Remove files' }],
  'mcp, add': ['proposed', { type: 'mcp', kind: 'add' }],
  'mcp, old': ['proposed', { type: 'mcp', kind: 'other' }],
  'web proposed': ['proposed', { type: 'web', summary: 'Read docs.acme.test', host: 'docs.acme.test', url: 'https://docs.acme.test/?q=1', reason: NOTE }],
  'web applied': ['applied', { type: 'web', host: 'docs.acme.test', url: 'https://docs.acme.test/', result: { scope: 'always' } }],
  'web applied, this chat': ['applied', { type: 'web', host: 'docs.acme.test', result: { scope: 'chat' } }],
  'web failed': ['failed', { type: 'web' }, 'blocked by policy'],
  'web declined': ['declined', { type: 'web', host: 'docs.acme.test' }],
  'web declined, with a summary': ['declined', { type: 'web', summary: 'Read it' }],
  'away proposed': ['proposed', { type: 'away', level: 'user', summary: 'Which runs: All runs', note: NOTE, changes: [{ label: 'Which runs', before: 'Marked', after: 'All' }, { field: 'x' }, {}],
    before: ['Worca answers on  marked runs.'], after: ['Worca answers on  all runs.', 'New line', ''] }],
  'away applied': ['applied', { type: 'away', level: 'project', projectName: 'Shop', result: { detail: 'It is 15:00.' } }],
  'away applied, no detail': ['applied', { type: 'away', level: 'project', projectKey: 'shop-1', changes: [] }],
  'away failed': ['failed', { type: 'away', level: 'project' }, 'locked'],
  'away declined': ['declined', { type: 'away' }],
  'proxy proposed': ['proposed', { type: 'proxy', kind: 'change', summary: 'Proxy: b', note: NOTE, restartNote: 'Restart to use it.', changes: [{ label: 'Proxy', before: 'a', after: 'b' }] }],
  'proxy applied': ['applied', { type: 'proxy', kind: 'change', changes: [{ label: 'Proxy', before: 'a', after: 'b' }], result: { detail: 'Saved. It works.' } }],
  'proxy applied, no detail': ['applied', { type: 'proxy', kind: 'enable', restartNote: 'Restart to use it.' }],
  'proxy failed': ['failed', { type: 'proxy', kind: 'enable', changes: [] }, 'off'],
  'proxy declined': ['declined', { type: 'proxy' }],
  'proxy, from before it left Labs': ['proposed', { type: 'proxy', kind: 'flag', restartNote: 'Restart.', changes: [{ label: 'no', before: 'x', after: 'y' }] }],
};

test('every change card draws its recorded markup in each state', async () => {
  // Recorded from the hand-written builders these cards replaced. A card whose words change on purpose gets its new
  // markup here: the failing row prints it.
  const recorded = JSON.parse(readFileSync(new URL('./fixtures/change-cards.json', import.meta.url), 'utf8'));
  const names = Object.keys(CARDS);
  assert.deepEqual(Object.keys(recorded), names, 'one recorded card per case');
  const chat = await openChat();
  const drawn = chat.show(...names.map((name, i) => { const [state, card, error] = CARDS[name]; return blockOf(i, state, card, error ? { error } : {}); }));
  assert.equal(drawn.length, names.length);
  const box = chat.doc.createElement('div');
  await checkRows(names.map((name, i) => ({ name, run: () => {
    box.innerHTML = recorded[name];
    // Compared as nodes: the order an element got its attributes in is not part of the drawing.
    if (!drawn[i].isEqualNode(box.firstChild)) assert.equal(drawn[i].outerHTML, recorded[name]);
  } })));
  for (const type of CHANGE_CARD_TYPES) {
    const states = new Set(Object.values(CARDS).filter(([, card]) => card.type === type).map(([state]) => state));
    for (const state of ['proposed', 'applied', 'failed', 'declined']) assert.ok(states.has(state), `a recorded ${type} card, ${state}`);
  }
});

// ---- the buttons ---------------------------------------------------------------------------------------------------

const DECLINED = { state: 'declined' };
const APPLIED = { state: 'applied' };
/** card case → its buttons in order: the test hook and what a press sends. */
const BUTTONS = {
  'metrics proposed': [['data-ask-mc-decline', DECLINED], ['data-ask-mc-apply', APPLIED]],
  'policy proposed': [['data-ask-mc-decline', DECLINED], ['data-ask-mc-apply', APPLIED]],
  'schedule proposed': [['data-ask-sc-decline', DECLINED], ['data-ask-sc-apply', APPLIED]],
  'schedule, run now': [['data-ask-sc-decline', DECLINED], ['data-ask-sc-apply', APPLIED]],
  'model proposed': [['data-ask-mod-decline', DECLINED], ['data-ask-mod-apply', APPLIED]],
  'clone proposed': [['data-ask-clone-decline', DECLINED], ['data-ask-clone-apply', APPLIED]],
  'project proposed': [['data-ask-project-decline', DECLINED], ['data-ask-project-apply', APPLIED]],
  'workspace proposed': [['data-ask-ws-decline', DECLINED], ['data-ask-ws-apply', APPLIED]],
  'workspace, remove': [['data-ask-ws-decline', DECLINED], ['data-ask-ws-apply', { state: 'applied', rescan: 'full' }]],
  'workspace, remove, no partial': [['data-ask-ws-decline', DECLINED], ['data-ask-ws-apply', { state: 'applied', rescan: 'none' }]],
  'actions proposed': [['data-ask-act-decline', DECLINED], ['data-ask-act-apply', APPLIED]],
  'mcp proposed': [['data-ask-mcp-decline', DECLINED], ['data-ask-mcp-apply', APPLIED]],
  'web proposed': [['data-ask-web-decline', DECLINED], ['data-ask-web-always', { state: 'applied', scope: 'always' }], ['data-ask-web-chat', { state: 'applied', scope: 'chat' }]],
  'away proposed': [['data-ask-ac-decline', DECLINED], ['data-ask-ac-apply', APPLIED]],
  'proxy proposed': [['data-ask-px-decline', DECLINED], ['data-ask-px-apply', APPLIED]],
};

test('each button sends its answer once: it is held while the request is out, and a refusal is said on the card', async () => {
  assert.deepEqual(CHANGE_CARD_TYPES.filter((type) => !Object.keys(BUTTONS).some((name) => CARDS[name][1].type === type)), [], 'a type whose buttons are not pressed here');
  await checkRows(Object.entries(BUTTONS).map(([name, buttons]) => ({ name, run: async () => {
    let refuse = null;
    const chat = await openChat({ answer: () => new Promise((res) => { refuse = () => res({ status: 409, body: { error: 'card is gone' } }); }) });
    const [el] = chat.show(blockOf(1, ...CARDS[name]));
    const shown = [...el.querySelectorAll('.ask-mcard-actions button')];
    assert.deepEqual(shown.map((b) => b.getAttributeNames().find((a) => a.startsWith('data-ask-'))), buttons.map(([hook]) => hook));
    for (const [i, [, sent]] of buttons.entries()) {
      const b = shown[i];
      chat.posts.length = 0;
      b.click();
      assert.equal(b.disabled, true, 'held');
      assert.equal(b.dataset.posting, '1');
      assert.equal(el.querySelector('.ask-card-err').textContent, '', 'an earlier refusal goes with the next press');
      b.click();
      await chat.tick();
      assert.deepEqual(chat.posts, [[idOf(1), sent]], 'one press, one request');
      refuse();
      await chat.tick(); await chat.tick();
      assert.equal(el.querySelector('.ask-card-err').textContent, 'card is gone');
      assert.equal(b.disabled, false, 'free again');
      assert.equal(b.hasAttribute('data-posting'), false);
    }
  } })));
});

test('a workspace card sends the re-scan the person picked', async () => {
  const chat = await openChat();
  const [el] = chat.show(blockOf(1, ...CARDS['workspace, remove']));
  el.querySelector('input[value="none"]').click();
  el.querySelector('[data-ask-ws-apply]').click();
  await chat.tick();
  assert.deepEqual(chat.posts, [[idOf(1), { state: 'applied', rescan: 'none' }]]);
});

// ---- when a card is built again, and by whom -------------------------------------------------------------------------

test('a change card keeps its element and what was picked on it while its state holds, whatever else arrives', async () => {
  await checkRows(CHANGE_CARD_TYPES.map((type) => ({ name: type, run: async () => {
    const chat = await openChat();
    const card = Object.values(CARDS).find(([state, c]) => state === 'proposed' && c.type === type)[1];
    const [el] = chat.show(blockOf(1, 'proposed', card));
    chat.note();
    assert.equal(chat.cards()[0], el, 'after another part of the reply');
    chat.show(blockOf(1, 'proposed', { ...card, summary: 'Reworded', note: 'Reworded' }));
    chat.note();
    assert.equal(chat.cards()[0], el, 'after a new payload in the same state');
    const [next] = chat.show(blockOf(1, 'applied', card));
    assert.notEqual(next, el, 'a new state is a new card');
    assert.equal(next.querySelector('button'), null);
    chat.note();
    assert.equal(chat.cards()[0], next, 'an ended card stays too');
  } })));
  const chat = await openChat();
  const [el] = chat.show(blockOf(1, ...CARDS['workspace, remove']));
  el.querySelector('input[value="none"]').click();
  chat.show(blockOf(1, 'proposed', { ...CARDS['workspace, remove'][1], note: 'Reworded' }));
  chat.note();
  assert.equal(chat.cards()[0].querySelector('input:checked').value, 'none', 'the picked re-scan stays');
});

test('a registered builder draws a change card first; one that throws or draws nothing leaves it to the built-in one', async () => {
  await checkRows(CHANGE_CARD_TYPES.map((type) => ({ name: type, run: async () => {
    const card = Object.values(CARDS).find(([state, c]) => state === 'proposed' && c.type === type)[1];
    const plain = (await openChat()).show(blockOf(1, 'proposed', card))[0].outerHTML;
    let calls = 0;
    const drawnBy = async (build) => {
      registerChatCard(type, (...args) => { calls += 1; return build(...args); });
      const chat = await openChat();
      const [el] = chat.show(blockOf(1, 'proposed', card));
      chat.note();
      assert.equal(chat.cards()[0], el);
      return el;
    };
    const own = await drawnBy((block, ctx) => { const el = ctx.doc.createElement('div'); el.className = 'ask-card x-own'; return { el }; });
    assert.equal(own.className, 'ask-card x-own');
    assert.equal((await drawnBy(() => { throw new Error('boom'); })).outerHTML, plain);
    assert.equal((await drawnBy(() => null)).outerHTML, plain);
    assert.equal(calls, 3, 'each builder was asked once');
  } })));
});

test('a card type named like an object member is no change card', async () => {
  const chat = await openChat();
  assert.deepEqual(chat.show(blockOf(1, 'proposed', { type: 'constructor', summary: 'Odd' })).map((el) => el.outerHTML), ['<div class="ask-card-stub">Odd</div>']);
});

// ---- every card type is drawn ----------------------------------------------------------------------------------------

/** Card types the Chat page draws nothing for, with who does. */
const NOT_DRAWN = { 'canvas-edit': 'the Workflows chat, where the canvas is' };

test('every card type the assistant can name has something that draws it, or is stated to have nothing', async () => {
  const own = ['environment', 'script-approval'];   // settings cards with a look of their own
  assert.deepEqual([...CHANGE_CARD_TYPES, ...own].sort(), [...PROPOSAL_CARD_TYPES].sort(), 'every kind the chat can propose has its row on the page');
  registerChatActionCards();
  registerScopeSwitchCard();
  registerEnvironmentCard();
  registerRunQuestionCard();
  const chat = await openChat();
  registerDesignChatCards({ doc: chat.doc, studio: () => null });
  const types = [...CARD_TYPES];
  // A card nothing draws reads as one line, its summary.
  const line = (type) => `nothing draws ${type}`;
  const parts = (i) => ({ draft: { key: `k${i}` }, landing: { kind: 'extra-run', title: 'Another run' } });   // what a draft and a changes card cannot be drawn without
  chat.show(...types.map((type, i) => blockOf(i, 'proposed', { type, summary: line(type), ...parts(i) })));
  const lines = chat.cards().filter((el) => el.className === 'ask-card-stub').map((el) => el.textContent);
  assert.deepEqual(types.filter((type) => lines.includes(line(type))), Object.keys(NOT_DRAWN));
});
