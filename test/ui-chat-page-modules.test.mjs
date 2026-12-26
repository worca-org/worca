import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage, LOST } from './helpers/fake-host.mjs';
import { createChatRoute } from '../ui/public/chat/chat-route.mjs';
import { createPageContext } from '../ui/public/chat/page-context.mjs';
import { createOpenLinks } from '../ui/public/chat/open-links.mjs';
import { createPinnedWorkflows } from '../ui/public/chat/pinned-workflows.mjs';
import { createRunControls } from '../ui/public/chat/run-controls.mjs';
import { createRunSnapshots } from '../ui/public/chat/run-snapshots.mjs';
import { createSideColumn } from '../ui/public/chat/side-column.mjs';

const page = usePage({ beforeEach, afterEach });
const toasts = () => [...page.document.querySelectorAll('.toast')].map((t) => t.textContent);
const CHAT = 'ask_0123abcd'; const OTHER = 'ask_89abcdef';

function route({ shown = 'chat', runs = new Map(), side = { askSide: null, askEntryThread: null }, current = null, history = {} } = {}) {
  const said = [];
  const panel = { open: (o) => said.push(['open', o.threadId]), threadId: () => current, unreadThreadId: () => null,
    setQuote: (q) => said.push(['quote', q]), appendToComposer: (t) => said.push(['text', t]) };
  const known = { runs, router: { currentShownView: shown }, historyCache: history, wfvReturn: '', rdHash: (id, mode, tab) => `running/${id}${tab ? `/${mode}/${tab}` : ''}`,
    parseHash: () => { const [view, ...rest] = page.window.location.hash.slice(1).split('/'); return [view, rest.join('/')]; } };
  const { deps, asked } = page.deps(known);
  return { said, asked, known, side, r: createChatRoute({ deps, side, page: { askPanel: panel, get askSide() { return side.askSide; }, chatHome: null },
    latestPipelineRun: (id) => [...runs.values()].find((r) => r.pipelineId === id) || null }) };
}
const hash = () => page.window.location.hash;

test('an address that names no chat is home; coming back from another page opens the chat left there', () => {
  page.window.location.hash = '#chat/ask_typo';
  const a = route();
  a.r.enterChatView('ask_typo', 'chat');
  assert.deepEqual([a.said, hash(), a.known.wfvReturn], [[['open', null]], '#chat', 'chat']);
  const b = route({ current: OTHER });
  b.r.enterChatView('', 'runs');
  assert.deepEqual([b.said, hash()], [[['open', OTHER]], `#chat/${OTHER}`]);
});

test('a browser that refuses to change the address still opens the chat', () => {
  page.window.history.replaceState = () => { throw new Error('SecurityError'); };
  const a = route();
  a.r.enterChatView('ask_typo', 'chat');
  const b = route({ current: OTHER });
  b.r.enterChatView('', 'runs');
  assert.deepEqual([a.said, b.said], [[['open', null]], [['open', OTHER]]]);
});

test('text for a chat waits for its page: it reaches the chat the address opens, once', () => {
  const a = route({ shown: 'runs' });
  a.r.openChat({ threadId: CHAT, text: ' look here ', quote: { text: 'q' } });
  assert.deepEqual([a.said, hash()], [[], `#chat/${CHAT}`]);
  a.r.enterChatView(CHAT, 'runs');
  a.r.enterChatView(CHAT, 'chat');
  assert.deepEqual(a.said, [['open', CHAT], ['quote', { text: 'q' }], ['text', 'look here'], ['open', CHAT]]);
});

test('beside a page the chat opens in the column, and the column forgets which one was asked for', () => {
  const seen = [];
  const side = { askEntryThread: null, askSide: { available: () => true, show: () => { seen.push(side.askEntryThread); throw new Error('no room'); } } };
  const a = route({ shown: 'runs', side });
  assert.throws(() => a.r.openChat({ threadId: CHAT }), /no room/);
  assert.deepEqual([seen, side.askEntryThread, hash()], [[CHAT], null, '']);
});

test('a run opened from a chat: the going run, then the saved one, and nothing when the page moved on meanwhile', async () => {
  const live = { runId: 'r2', pipelineId: 'p1', status: 'running' };
  const a = route({ runs: new Map([['r2', live]]) });
  a.r.openRun({ runId: 'r1', pipelineId: 'p1' }, { tab: 'clarify' });
  assert.equal(hash(), '#running/r2/details/qa');
  page.answers['GET /api/ask/runs/p9'] = { state: { id: 'p9', projectKey: 'shop' } };
  a.r.openRun({ pipelineId: 'p9' });
  await page.settle();
  assert.equal(hash(), '#history/shop/p9');
  page.answers['GET /api/ask/runs/p9'] = () => { page.window.location.hash = '#stats'; return { state: { id: 'p9', projectKey: 'shop' } }; };
  a.r.openRun({ pipelineId: 'p9' });
  await page.settle();
  assert.equal(hash(), '#stats');
});

test('what the chat is told: its own page names nothing, a run names its folder, a project its key', () => {
  const runs = new Map([['r1', { runId: 'r1', pipelineId: 'p1', projectDir: '/shop', title: 'Fix login', status: 'running' }]]);
  let at = ['chat', ''];
  const { deps } = page.deps({ runs, state: { projects: [], workspaces: [] }, parseHash: () => at, runDetailParts: (p) => ({ runId: p, mode: 'glance' }),
    projectByKey: (k) => (k === 'shop' ? { key: 'shop', name: 'Shop' } : null), selectedProjectPath: () => '/other', runDetailState: null, designStudio: { threadId: CHAT } });
  const c = createPageContext({ deps, page: { askPanel: { threadId: () => CHAT, scope: () => ({ pinned: true, projectKey: 'shop' }) } } });
  assert.deepEqual(c.getPageContext(), { view: 'chat' });
  assert.deepEqual(c.toolPageContext(), { view: 'chat', chatId: CHAT, chatProjectKey: 'shop', chatDesign: true });
  at = ['running', 'r1'];
  assert.deepEqual(c.getPageContext(), { view: 'running', runId: 'r1', pipelineId: 'p1', projectDir: '/shop', runPage: 'glance' });
  assert.equal(c.getPageChips()[0].name, 'Fix login');
  at = ['projects', 'shop'];
  assert.deepEqual(c.getPageContext(), { view: 'project-detail', projectKey: 'shop', pageProjectKey: 'shop' });
  at = ['stats', ''];
  assert.deepEqual(c.getPageContext(), { view: 'stats', projectDir: '/other', projectSource: 'fallback' });
});

test('on a saved run\'s page the chat is told of the picked file only while the Diff tab shows it', () => {
  page.body('<div id="s"><section class="hd-sec" data-sec="diff" hidden><button class="hd-diff-file active" data-path="src/a.js"></button></section></div>');
  const { deps } = page.deps({ runs: new Map(), state: {}, parseHash: () => ['history', 'shop/p1'], historyDetail: { histDetailState: { screen: page.$('#s') } } });
  const c = createPageContext({ deps, page: {} });
  const told = { view: 'history-detail', pipelineId: 'p1', projectKey: 'shop', runPage: 'glance' };
  assert.deepEqual(c.getPageContext(), told);
  page.$('.hd-sec').hidden = false;
  assert.deepEqual(c.getPageContext(), { ...told, diffPath: 'src/a.js' });
});

test('a setting read again repaints the answers only when it changed; a file the server cannot show says so', async () => {
  let painted = 0;
  page.document.documentElement.dataset.flags = 'toolPanel';
  const { deps } = page.deps({ state: {} });
  const chatDeps = {};
  const links = createOpenLinks({ deps, chatDeps, page: { askPanel: { refreshAnswers: () => { painted += 1; } }, askSide: null } });
  assert.deepEqual([links.chatLinksPref, links.previewPortGate], [null, { range: false, low: null, high: null }]);
  links.setChatLinksPref(true); links.setChatLinksPref(true);
  const range = { actionsGate: { previewPortsLocked: true }, actions: { portLow: 3000, portHigh: 3010 } };
  links.setPreviewPortGate(range); links.setPreviewPortGate(range);
  assert.deepEqual([painted, links.previewPortGate], [2, { range: true, low: 3000, high: 3010 }]);
  page.answers[`POST /api/ask/threads/${CHAT}/attachments/att_1/reveal`] = { status: 404, body: { error: 'It is gone.' } };
  await chatDeps.revealFile({ threadId: CHAT, attId: 'att_1', name: 'notes.md' });
  assert.match(toasts().join(), /Could not show notes\.md.*It is gone\./);
});

test('a pin is never written over a list that could not be read', async () => {
  const pins = createPinnedWorkflows();
  for (const [answer, said] of [[LOST, 1], [{ status: 500, body: { error: 'down' } }, 2]]) {
    page.answers['GET /api/chat-home/pins'] = answer;
    await pins.toggleHomePin({ id: 'wf_a', name: 'A' });
    assert.deepEqual([page.sent('PUT'), toasts().length], [[], said]);
  }
  page.answers['GET /api/chat-home/pins'] = { pins: ['wf_b'] };
  page.answers['PUT /api/chat-home/pins'] = ({ body }) => ({ pins: body.pins });
  await pins.toggleHomePin({ id: 'wf_a', name: 'A' });
  assert.deepEqual(page.sent('PUT'), [['/api/chat-home/pins', { pins: ['wf_b', 'wf_a'] }]]);
  assert.deepEqual([pins.homePinned('wf_a'), pins.homePinned('wf_c')], [true, false]);
});

test('of a pipeline\'s runs the live one is current; one listener that fails does not stop the others', () => {
  const run = (runId, status, orderKey, more) => ({ runId, pipelineId: 'p1', status, orderKey, kind: 'run', ...more });
  const runs = new Map([['a', run('a', 'paused', 3, { _finished: true })], ['b', run('b', 'running', 1, { staleBoot: true })]]);
  const { deps } = page.deps({ runs });
  const s = createRunSnapshots({ deps });
  assert.deepEqual([s.latestPipelineRun('p1').runId, s.latestPipelineRun('p1', { currentBoot: true }).runId, s.latestPipelineRun('p2')], ['b', 'a', null]);
  const told = [];
  s.askRunStore.subscribe(() => { throw new Error('a card failed'); });
  const off = s.askRunStore.subscribe((id, type) => told.push([id, type]));
  s.pokeAskRuns('b', 'state'); off(); s.pokeAskRuns('b', 'done');
  assert.deepEqual(told, [['b', 'state']]);
});

test('an unread reply lights the menu row and the header button, and reading it puts both out', () => {
  page.body('<nav class="nav"><button data-nav="chat"></button></nav><i id="nav-chat-unread" hidden></i><button id="topnav-ask"><i id="topnav-ask-dot" hidden></i></button>');
  const side = createSideColumn({ deps: page.deps().deps, page: { askPanel: null } });
  const state = () => [page.$('#nav-chat-unread').hidden, page.$('#topnav-ask-dot').hidden, page.$('#topnav-ask').getAttribute('aria-label'), page.$('.nav button').getAttribute('aria-label')];
  side.paintChatUnread(true);
  assert.deepEqual(state(), [false, false, 'Ask worca, new reply', 'Chat, new reply']);
  side.paintChatUnread(false);
  assert.deepEqual(state(), [true, true, 'Ask worca', null]);
});

test('a card that names the run from before a resume shows and answers the question of the run that goes on', async () => {
  const old = { runId: 'r1', pipelineId: 'p1', status: 'paused' };
  const going = { runId: 'r2', pipelineId: 'p1', status: 'running', pendingQuestion: { id: 'q1', kind: 'questions', questions: [{ q: 'Which one?' }] } };
  const { deps, asked } = page.deps({ runs: new Map([['r1', old], ['r2', going]]), CHAT_QPANELS: new Map(), stepPost: async (r) => r.runId });
  const { chatRunControls: controls } = createRunControls({ deps, chatDeps: {}, latestPipelineRun: (id) => (id === 'p1' ? going : null), pokeAskRuns: () => {} });
  page.body('<div id="card"><div class="qpanel"></div></div>');
  const ref = { runId: 'r1', pipelineId: 'p1' };
  assert.equal(controls.paintQuestion(ref, page.$('#card'))?.id, 'q1');
  assert.deepEqual(asked.filter((a) => a[0] === 'renderQpanel').map((a) => a[1].runId), ['r2']);
  assert.equal(await controls.answer(ref, 'q1', { answers: ['this'] }), 'r2');
});
