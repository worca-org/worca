// The cards route, one table over every settings card and the run-stop card (ui/routes/chat/thread-cards.mjs): what is
// refused first, what a card that cannot be applied keeps, and which event the chat reads. Called through the route's own
// handler: over HTTP an agent on this machine never gets as far as a card's own refusal.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WebSocket } from 'ws';

import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { makeOrigin, cloneAs } from './helpers/metrics-git.mjs';
import { _resetForTests as closeDbForTests } from '../src/core/db.mjs';
import { PROPOSAL_KINDS } from '../src/core/ask/proposal-kinds.mjs';
import { CARD_TYPES, PROPOSAL_CARD_TYPES } from '../src/shared/chat-card-types.mjs';
import { MOMENT_CARD_TYPES, NOT_MOMENT_CARD_TYPES } from '../ui/public/chat/moments.mjs';

useTempHome(after);

let home; let osHome; let mod; let store; let askCardRoute; let kinds;
const saved = {};
const KEYS = ['WORCA_HOME', 'HOME', 'USERPROFILE', 'WORCA_MOCK', 'WORCA_AGENT_USER', 'WORCA_AGENT_HOME', 'WORCA_TEST_ALLOW_HOME_FALLBACK'];

before(async () => {
  home = tmpDir('worca-cc-cardorder-');
  osHome = tmpDir('worca-cc-cardorder-os-');   // an Apply that writes settings.json must never reach the real one
  for (const k of KEYS) saved[k] = process.env[k];
  delete process.env.WORCA_AGENT_USER; delete process.env.WORCA_AGENT_HOME;
  Object.assign(process.env, { WORCA_HOME: home, HOME: osHome, USERPROFILE: osHome, WORCA_MOCK: '1', WORCA_TEST_ALLOW_HOME_FALLBACK: '1' });
  mod = await import('../ui/server.mjs');
  store = await import('../src/core/ask/store.mjs');
  ({ askCardRoute } = await import('../ui/routes/chat/thread-cards.mjs'));
  kinds = await import('../ui/server/card-kinds.mjs');
});

const settled = async () => {
  const until = Date.now() + 20_000;
  while ([...mod._testing.askJobs.values()].some((job) => job.status === 'running')) {
    if (Date.now() > until) throw new Error('a chat turn did not end');
    await new Promise((r) => setTimeout(r, 20));
  }
};

after(async () => {
  try { await settled(); } catch { /* reported by its row */ }
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  closeDbForTests();
  for (const d of [home, osHome]) await rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => {});
});

const APPLIED_OR_DECLINED = 'state must be "applied" or "declined"';
const GONE = 'nowhere-0000aaaa';
const TOKEN = `ghp_${'a1B2c3D4e5F6'.repeat(3)}`;
/** No token shape anybody knows: only the MCP card's own rule takes a word like this for a secret. */
const OPAQUE = 'f3a91c0e7b5d42688e0f1a2b3c4d5e6f7a8b9c0d';
/** Per card: a change no store can take, so Apply ends in `failed` and writes nothing, and the keys its result keeps. */
const CARDS = {
  schedule: { card: { action: 'nope', id: 'sch_0000abcd' }, keeps: ['error', 'ok'] },
  model: { card: { kind: 'remove', change: { kind: 'remove', id: 'no-such-model' } }, keeps: ['error', 'ok'] },
  web: { card: { host: 'a.dev', change: { host: 'a.dev' } }, apply: { scope: 'chat' }, keeps: ['error', 'ok'] },
  'script-approval': { card: { kind: 'run', key: 'mark' }, keeps: ['error', 'ok'], agent: 'ACTIONS_AGENT_BLOCKED' },
  workspace: { card: { kind: 'rename', change: { workspaceId: 'wks-gone-0000abcd', name: 'x' } }, keeps: ['code', 'error', 'ok'] },
  actions: { card: { kind: 'project', change: { projectKey: GONE, config: { actions: [{ kind: 'command' }] } } }, keeps: ['code', 'error', 'ok'], agent: 'ACTIONS_AGENT_BLOCKED' },
  mcp: { card: { kind: 'remove', change: { name: OPAQUE } }, keeps: ['code', 'error', 'ok'], agent: 'ACTIONS_AGENT_BLOCKED' },
  proxy: { card: { change: { upstream: 'not a proxy' } }, keeps: ['code', 'error', 'ok'], agent: 'PROXY_AGENT_BLOCKED' },
  environment: { card: { kind: 'spec', projectKey: GONE, change: {} }, keeps: ['code', 'error', 'ok'], agent: 'EXEC_ENV_AGENT_BLOCKED' },
  clone: { card: { change: { url: 'not a url' } }, keeps: ['code', 'error', 'ok'] },
  project: { card: { change: { kind: 'nope' } }, keeps: ['code', 'error', 'ok'] },
  metrics: { card: { kind: 'enable', projectKey: GONE }, keeps: ['code', 'error', 'ok'] },
  policy: { card: { kind: 'enable', projectKey: GONE }, keeps: ['code', 'error', 'ok'] },
  away: { card: { level: 'project', projectKey: GONE, change: {} }, keeps: ['code', 'error', 'ok'] },
  'run-stop': { card: { runId: 'gone', pipelineId: 'aaaa0009', title: 'x', branch: '', status: 'running' }, keeps: ['code', 'error', 'ok'], noTurn: true },
};

let seq = 0;
/** A card of `type` in a chat of its own. */
function seed(type, state = 'proposed') {
  seq += 1;
  const cardId = `card_${String(seq).padStart(8, '0')}`;
  const thread = store.createThread();
  store.appendMessage(thread.id, { role: 'assistant', status: 'done', blocks: [{ kind: 'card', id: cardId, state, card: { type, summary: `Change ${type}`, ...CARDS[type]?.card } }] });
  return { id: thread.id, cardId };
}
const stateOf = (at) => store.findCard(at.id, at.cardId).block.state;
/** One press on a card → { status, body }. */
async function press(at, body, { headers = {}, ...req } = {}) {
  let out = null;
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(p) { out = { status: this.statusCode, body: p }; return this; } };
  await askCardRoute({ params: { id: at.id, cardId: at.cardId }, body, headers: { host: 'localhost', ...headers }, socket: { remoteAddress: '127.0.0.1' }, ...req }, res);
  return out;
}
const applyBody = (type) => ({ state: 'applied', ...CARDS[type].apply });

test('every settings card refuses in one order: a wrong verb, a wrong body, a settled card, who asks', async () => {
  for (const type of Object.keys(CARDS)) {
    // The verb comes before the card's own state.
    assert.deepEqual(await press(seed(type, 'applied'), { state: 'nope' }), { status: 400, body: { error: APPLIED_OR_DECLINED } }, type);
    if (type === 'web') assert.deepEqual(await press(seed(type, 'applied'), { state: 'applied', scope: 'ever' }), { status: 400, body: { error: 'scope must be "chat" or "always"' } }, 'the body, before the state');
    for (const body of [applyBody(type), { state: 'declined' }]) {
      for (const state of ['applied', 'failed', 'declined']) assert.deepEqual(await press(seed(type, state), body), { status: 409, body: { error: `card is ${state}` } }, `${type}, ${body.state} on ${state}`);
    }
  }
  process.env.WORCA_AGENT_USER = 'worca-agent';
  process.env.WORCA_AGENT_HOME = join(osHome, 'agent');
  try {
    for (const [type, c] of Object.entries(CARDS)) {
      if (!c.agent) continue;
      assert.deepEqual(await press(seed(type, 'applied'), applyBody(type)), { status: 409, body: { error: 'card is applied' } }, `${type}: a settled card says so first`);
      const at = seed(type);
      const r = await press(at, applyBody(type));
      assert.deepEqual([r.status, r.body.code, stateOf(at)], [403, c.agent, 'proposed'], `${type}: an agent on this machine changes nothing`);
      assert.match(r.body.error, /agent isolation/);
    }
  } finally { delete process.env.WORCA_AGENT_USER; delete process.env.WORCA_AGENT_HOME; }
  const at = seed('environment');
  const r = await press(at, applyBody('environment'), { headers: { origin: 'https://elsewhere.test' } });
  assert.deepEqual([r.status, r.body.code, stateOf(at)], [403, 'EXEC_ENV_CROSS_ORIGIN', 'proposed'], 'a page of another site');
});

test('a declined card answers with the chat\'s turn, and the event names the card\'s own kind', async () => {
  for (const [type, c] of Object.entries(CARDS)) {
    const at = seed(type);
    store.updateCardBlock(at.id, at.cardId, { card: { summary: `Change ${type} with ${TOKEN}` } });
    const r = await press(at, { state: 'declined' });
    assert.deepEqual([r.status, r.body.block.state, stateOf(at)], [200, 'declined', 'declined'], type);
    if (c.noTurn) { assert.equal('turn' in r.body, false, `${type}: the run's own frames say it`); continue; }
    assert.match(r.body.turn.assistantMessageId, /^askm_/, type);
    const event = store.listMessages(at.id).find((m) => m.role === 'user');
    assert.ok(event.text.startsWith(`[worca event] ${type === 'script-approval' ? 'script' : type} card ${at.cardId} declined`), `${type}: ${event.text}`);
    assert.match(event.blocks[0].text, new RegExp(`^Declined: Change ${type} with `));
    assert.ok(!event.text.includes(TOKEN) && !event.blocks[0].text.includes(TOKEN), `${type}: no secret reaches the model or the row above`);
    await settled();   // the server runs only a few chat turns at once
  }
});

test('a change that cannot be made fails its card, keeps what the kind keeps, and a second press meanwhile is refused', async () => {
  for (const [type, c] of Object.entries(CARDS)) {
    const at = seed(type);
    const [first, second] = await Promise.all([press(at, applyBody(type)), press(at, applyBody(type))]);
    assert.deepEqual([second.status, second.body.error], [409, 'card is being applied'], type);
    assert.deepEqual([first.status, first.body.block.state], [200, 'failed'], `${type}: ${JSON.stringify(first.body)}`);
    const { result } = first.body.block.card;
    assert.deepEqual(Object.keys(result).sort(), c.keeps, `${type}: ${JSON.stringify(result)}`);
    assert.equal(result.ok, false);
    assert.equal(first.body.block.error, result.error, type);
    assert.ok(result.error, type);
    if (type === 'actions') assert.match(result.error, / \([^()]+\)$/, 'the field that is wrong is named');
    if (type === 'mcp') assert.ok(result.error.includes('no Manual MCP server') && !result.error.includes(OPAQUE), `the store quotes a name, never a secret: ${result.error}`);
    assert.equal('turn' in first.body, !c.noTurn, type);
    await settled();
  }
});

test('a team branch the host refuses: the card keeps the hint and git\'s words, with no credential in them', { skip: process.platform === 'win32' && 'a hook needs a shell' }, async () => {
  const root = tmpDir('worca-cc-cardorder-git-');
  const bare = makeOrigin(root, 'gateway');
  const LOGIN = 'https://bot:q0pwq0pw@git.example.test/rules';
  writeFileSync(join(bare, 'hooks', 'pre-receive'), `#!/bin/sh\necho 'remote: error: GH006: Protected branch update failed, see ${LOGIN} and ${TOKEN}' >&2\necho '${'long '.repeat(600)}' >&2\nexit 1\n`, { mode: 0o755 });
  const { addProject } = await import('../src/core/projects.mjs');
  const [project] = await addProject({ name: 'gateway', path: cloneAs(root, 'one', bare, 'gateway') });
  for (const type of ['metrics', 'policy']) {
    const at = seed(type);
    const cardOf = () => store.findCard(at.id, at.cardId).block.card;
    store.updateCardBlock(at.id, at.cardId, { card: { projectKey: project.key, mode: 'here' } });
    const r = await press(at, { state: 'applied' });
    assert.deepEqual([r.body.block.state, cardOf().result.code], ['failed', 'PUSH_REJECTED'], `${type}: ${JSON.stringify(r.body)}`);
    assert.deepEqual(Object.keys(cardOf().result).sort(), ['code', 'error', 'hint', 'ok', 'stderr'], type);
    assert.match(cardOf().result.hint, type === 'metrics' ? /branch protection/ : /push rights/);
    assert.match(cardOf().result.stderr, /Protected branch update failed/);
    assert.ok(!JSON.stringify(cardOf()).includes('q0pw') && !JSON.stringify(cardOf()).includes(TOKEN), `${type}: ${cardOf().result.stderr.slice(0, 300)}`);
    assert.ok(cardOf().result.stderr.length <= 2000, 'the card keeps the first line and the end of what git said');
    await settled();
  }
});

/** The card types whose answer is no event of their own: the run's or the design's frames say it, the card continues the
 *  person's message, or the page saves it. */
const NO_EVENT = ['canvas-edit', 'workflow-build', 'agent-draft', 'script-draft', 'receipt', 'run-stop', 'pull-request', 'ship', 'changes', 'route',
  'req-change', 'sequence-stop', 'scope-switch', 'design-round', 'design-questions', 'design-sound', 'run-question'];

test('every card type of the chat has the words for its event, or is known to have none', async () => {
  const { cardEventTexts } = kinds;
  const { _testing: { ctx: { startCardEventTurn } } } = mod;
  const worded = [...CARD_TYPES].filter((type) => !NO_EVENT.includes(type));
  assert.deepEqual(worded.sort(), [...PROPOSAL_CARD_TYPES].sort(), 'the settings cards, all of them');
  assert.deepEqual([...new Set(PROPOSAL_KINDS.map((k) => k.type))].sort(), worded, 'each with a tool that proposes it');
  assert.deepEqual(worded.filter((type) => !kinds.cardStepsOf(type)), ['clone'], 'each with the steps of its Apply; a clone goes on after the press');
  assert.deepEqual(worded.filter((type) => !Object.hasOwn(CARDS, type)), [], 'a new kind is pressed in every row above');
  for (const type of worded) {
    const [prompt, notice] = cardEventTexts(type);
    const said = { cardId: 'card_1', state: 'declined', card: { type, summary: 'Change it' }, result: null };
    assert.match(prompt(said), /^\[worca event\] /, type);
    assert.equal(notice(said), 'Declined: Change it', type);
  }
  // Worded as another kind, the chat would be told of a change nobody made.
  for (const type of [...NO_EVENT, 'toString', undefined]) {
    assert.throws(() => cardEventTexts(type), /has no chat event/, String(type));
    assert.equal(kinds.cardStepsOf(type) === null, type !== 'run-stop', String(type));
    await assert.rejects(() => startCardEventTurn('askt_gone0000', { id: 'card_1', state: 'applied', card: { type } }), /has no chat event/);
  }
});

test('every kind of card says whether a chat platform may answer it; one that says nothing is refused there', () => {
  // Every type the app declares: test/chat-moments.test.mjs keeps these two lists complete.
  const types = [...MOMENT_CARD_TYPES, ...NOT_MOMENT_CARD_TYPES];
  assert.deepEqual(types.filter((type) => !kinds.chatAppMayAnswer(type)).sort(), ['actions', 'design-gate', 'design-sound', 'script-approval']);
  assert.equal(kinds.chatAppMayAnswer(undefined), true, 'a run card has no type');
  for (const type of ['a-new-kind', 'toString', '__proto__']) assert.equal(kinds.chatAppMayAnswer(type), false, type);
});

test('a chat platform cannot answer a script or an Actions card; the other cards it can', async () => {
  for (const type of Object.keys(CARDS)) {
    for (const body of [applyBody(type), { state: 'declined' }]) {
      const at = seed(type);
      const r = await mod._testing.invokeAskCard({ threadId: at.id, cardId: at.cardId, body, actor: 'ada@example.com' });
      if (type === 'script-approval' || type === 'actions') assert.deepEqual([r.status, r.body.code, stateOf(at)], [403, 'CHAT_REMOTE_REFUSED', 'proposed'], `${type}, ${body.state}`);
      else assert.notEqual(r.body.code, 'CHAT_REMOTE_REFUSED', `${type}, ${body.state}`);
      await settled();
    }
  }
});

test('a change that lands tells the open pages, and the live runs of a new Away mode; one that finds no card left says what is still true', async (t) => {
  const settings = await import('../src/core/settings.mjs');
  const scripts = await import('../src/core/script-store.mjs');
  const { scriptApprovalCard } = await import('../src/core/ask/script-approval.mjs');
  const { createWorkspace } = await import('../src/core/workspaces.mjs');
  const { server, _testing: { ctx: { runs } } } = mod;
  await settings.setAskWeb({ enabled: true, allowedDomains: ['a.dev'], search: null });
  const META = { metaVersion: 2, displayName: 'Frames', description: 'Says ok.', runtime: 'node', inputs: [], outputs: [{ id: 'log', type: 'md', when: 'always', filename: 'frames-{cycle}.md' }] };
  await scripts.createScript({ meta: { key: 'framesOne', ...META }, source: 'export default async function () { return { summary: "one" }; }\n', by: 'ui' });
  const workspace = await createWorkspace({ name: 'Frames', projectPaths: [gitDir('frames-a'), gitDir('frames-b')] });

  let heard = 0;
  runs.set('frames-run', { orch: { nightConfigChanged: () => { heard += 1; } } });
  runs.set('frames-run-broken', { orch: { nightConfigChanged: () => { throw new Error('no'); } } });
  t.after(() => { runs.delete('frames-run'); runs.delete('frames-run-broken'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}/ws`, { headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' } });
  t.after(async () => { ws.terminate(); server.closeAllConnections?.(); await new Promise((r) => server.close(r)); });
  const frames = [];
  ws.on('message', (d) => { const f = JSON.parse(String(d)); if (/^(settings|scripts|workspaces|team-policy)-changed$/.test(f.type)) frames.push(f.action ? `${f.type} ${f.action}` : f.type); });
  await new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject); });
  /** The change frames sent up to now: a pong follows every frame sent before the ping. */
  const sent = async () => { const pong = new Promise((r) => { ws.once('pong', r); }); ws.ping(); await pong; return frames.splice(0); };
  await sent();

  let n = 0;
  const next = () => { n += 1; return n; };
  const REAL = {
    model: () => ({ card: { kind: 'add_model', change: { model: { id: `frames-${next()}`, label: 'Frames' } } }, frames: ['settings-changed'], gone: ['settings-changed'] }),
    web: () => { const host = `frames${next()}.dev`; return { card: { host, change: { host } }, body: { scope: 'always' }, frames: ['settings-changed'], gone: ['settings-changed'] }; },
    'script-approval': () => {
      const source = `export default async function () { return { summary: "${next()}" }; }\n`;
      return { card: scriptApprovalCard('save_script', { key: 'framesOne', meta: { description: 'Again.' }, source }, { pin: null }).card, frames: ['scripts-changed updated'], gone: ['scripts-changed updated'] };
    },
    workspace: () => ({ card: { kind: 'rename', change: { workspaceId: workspace.id, name: `Frames ${next()}` } }, frames: ['workspaces-changed renamed'], gone: ['workspaces-changed renamed'] }),
    proxy: () => ({ card: { kind: 'settings', patch: { upstream: `proxy${next()}.acme.test:3128` } }, frames: ['settings-changed'], gone: [] }),
    away: () => ({ card: { level: 'user', set: { graceMinutes: 10 + next() }, unset: [] }, frames: ['settings-changed'], gone: [], runs: 1 }),
  };
  for (const [type, make] of Object.entries(REAL)) {
    for (const vanishes of [false, true]) {
      const real = make();
      const at = seed(type);
      store.updateCardBlock(at.id, at.cardId, { card: real.card });
      heard = 0;
      const pressed = press(at, { state: 'applied', ...real.body });
      if (vanishes) store.deleteThread(at.id);
      const r = await pressed;
      assert.deepEqual([r.status, r.body.error ?? r.body.block.state], vanishes ? [409, 'card vanished'] : [200, 'applied'], `${type}: ${JSON.stringify(r.body)}`);
      assert.deepEqual(await sent(), vanishes ? real.gone : real.frames, `${type}${vanishes ? ', its chat deleted meanwhile' : ''}`);
      assert.equal(heard, vanishes ? 0 : real.runs ?? 0, `${type}: the live runs`);
      await settled();
    }
  }
});
