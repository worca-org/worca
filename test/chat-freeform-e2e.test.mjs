import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { setCurrentSourceBranch } from './helpers/source-branch-current.mjs';
import { writePluginsLock, pluginCurrentDir } from '../src/core/plugins-lock.mjs';
import { writePluginConfig } from '../src/core/plugin-config.mjs';
import { setMockChannelBehavior, mockInteractionReplies, clearMockInteractionReplies } from '../src/core/chat/channel-host.mjs';
import * as askStore from '../src/core/ask/store.mjs';
import { findConversation } from '../src/core/chat/conversations.mjs';
import { getDb, _resetForTests as closeDbForTests } from '../src/core/db.mjs';
import { tmpDir } from './helpers/tmp.mjs';

process.env.WORCA_MOCK = '1';
useTempHome(after);

const NAME = 'fixture-chat';
const SCHEMA = ['botToken', 'allowedChatIds', 'allowedUserIds', 'freeformChat', 'chatMembers', 'worcaUrl', 'historyOnStart']
  .map((key) => ({ key, type: 'text', label: key, secret: key === 'botToken', required: key === 'botToken' }));
const CFG = { botToken: 'sekret', allowedChatIds: 'C1', freeformChat: 'on', chatMembers: 'U1=ada@example.com', worcaUrl: 'https://worca.example' };

let mod, channelHost, _testing, srv, base, home, projectDir, projectKey;
const origCwd = process.cwd();
let cwdSandbox;

function gitInit(dir) {
  const g = (a) => spawnSync('git', a, { cwd: dir });
  g(['init', '-q', '-b', 'main']); g(['config', 'user.email', 't@t']); g(['config', 'user.name', 't']);
  writeFileSync(join(dir, 'README.md'), '# x\n');
  g(['add', '-A']); g(['commit', '-qm', 'init']); g(['branch', 'dev']);
}

let nextId = 0;
let threadIdFor = () => 'TH1';
let sendHook = null;
const posts = [];
const behavior = {
  send: async (chatId, message, options) => {
    if (sendHook) { const r = await sendHook(chatId, message, options); if (r !== undefined) return r; }
    posts.push({ chatId, message, options: options || null });
    if (options?.thread) return { ok: true, detail: { threadId: threadIdFor(), messageIds: [`M${++nextId}`] } };
    if (options?.edit) return { ok: true, detail: { messageIds: [options.edit.messageId] } };
    return { ok: true, detail: { messageIds: [`M${++nextId}`] } };
  },
  react: async () => {},
  typing: async () => {},
};

before(async () => {
  cwdSandbox = tmpDir('worca-cc-ff-cwd-');
  gitInit(cwdSandbox);
  process.chdir(cwdSandbox);
  home = tmpDir('worca-cc-ff-home-');
  process.env.HOME = home; process.env.USERPROFILE = home;
  const cur = pluginCurrentDir(NAME);
  mkdirSync(join(cur, 'channel'), { recursive: true });
  writeFileSync(join(cur, 'worca-cc-plugin.json'), JSON.stringify({
    name: NAME, engines: { 'worca-cc-api': '>=2 <3' },
    chatChannels: [{ id: 'main', platform: 'discord', module: './channel/worker.mjs', configSchema: SCHEMA,
      capabilities: { inbound: true, outbound: true, interactive: true }, attachmentHosts: ['cdn.discordapp.com', 'media.discordapp.net'] }],
  }));
  writeFileSync(join(cur, 'channel', 'worker.mjs'), 'export function createChannelWorker() { return { start() {}, stop() {}, send() {} }; }');
  const lockRow = { repoUrl: 'https://example.test/f.git', subdir: '', pinnedSha: 'a'.repeat(40), version: null, enabled: true, installedAt: '2026-08-12T00:00:00.000Z' };
  writePluginsLock({ [NAME]: lockRow });
  await writePluginConfig(NAME, SCHEMA, CFG);
  setMockChannelBehavior({ '*': behavior });
  mod = await import('../ui/server.mjs');
  ({ _testing } = mod);
  ({ channelHost } = _testing);
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  channelHost.start();
  projectDir = tmpDir('worca-cc-ff-proj-');
  gitInit(projectDir);
  const { addProject, listProjects } = await import('../src/core/projects.mjs');
  await addProject({ name: 'demo', path: projectDir });
  await setCurrentSourceBranch(projectDir);
  projectKey = (await listProjects()).find((p) => p.path === projectDir).key;
});

after(async () => {
  for (const [, job] of _testing.askJobs) { try { job.turn?.stop?.(); } catch {} }
  for (const r of mod._testing.ctx.runs.values()) { try { r.orch?.stop?.(); } catch {} }
  mod._testing.ctx.runs.clear();
  await channelHost?.stop();
  await Promise.race([new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); }), new Promise((r) => { const t = setTimeout(r, 500); t.unref?.(); })]);
  process.chdir(origCwd);
  closeDbForTests();
  const reap = (dir) => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => {});
  await reap(cwdSandbox); await reap(home); await reap(projectDir);
  delete process.env.WORCA_MOCK;
});

const settle = (ms = 50) => new Promise((r) => setTimeout(r, ms));
function waitFor(pred, timeoutMs = 60_000) {
  return new Promise((res, rej) => {
    const t0 = Date.now();
    (function tick() {
      let v; try { v = pred(); } catch { v = null; }
      if (v) return res(v);
      if (Date.now() - t0 > timeoutMs) return rej(new Error('waitFor timed out'));
      setTimeout(tick, 15);
    })();
  });
}
const say = (text, { chatId = 'TH1', userId = 'U1', id = `msg${++nextId}`, mention = false } = {}) => {
  channelHost.injectInboundMessage(NAME, 'main', { chatId, userId, text, meta: { platform: 'discord', messageId: id, guildId: 'G1', isGroup: true, mentionsBot: mention, botId: 'BOT1' } });
  return id;
};
const click = (ref, { chatId = 'TH1', userId = 'U1', kind = 'button', values, fields, id = `int${++nextId}` } = {}) => {
  channelHost.injectInteraction(NAME, 'main', { id, chatId, userId, ref, kind, ...(values ? { values } : {}), ...(fields ? { fields } : {}), meta: { platform: 'discord' } });
  return id;
};
const textOf = (p) => (p.message.body || []).map((b) => b.value ?? b.text ?? '').join('\n');
const fromWorcaPosts = (chatId = 'TH1') => posts.filter((p) => p.chatId === chatId && JSON.stringify(p.message.body).includes('(from worca)'));
const refOf = (label) => { for (const p of posts.slice().reverse()) for (const c of p.message.controls || []) if (c.label === label || c.placeholder?.startsWith(label)) return c.ref; return null; };
const replies = () => mockInteractionReplies();
const binding = (chatId = 'TH1') => findConversation({ plugin: NAME, channelId: 'main', chatId });
const ask = async () => import('../src/core/ask/store.mjs');
const idle = (threadId) => waitFor(() => !_testing.askJobs.get(threadId) || _testing.askJobs.get(threadId).status !== 'running');
const writeCfg = (patch) => writePluginConfig(NAME, SCHEMA, { ...CFG, ...patch });

test('a mention starts a chat bound to its person, and the reply comes back to it', async () => {
  _testing.chatBridge.resetRateLimits();
  const mid = say('<@BOT1> what is running?', { chatId: 'C1', mention: true });
  const b = await waitFor(() => binding());
  const first = posts.find((p) => p.options?.thread);
  assert.equal(first.options.thread.fromMessageId, mid);
  assert.equal(b.ownerUserId, 'U1');
  assert.equal(b.worcaIdentity, 'ada@example.com');
  const { getThread, listMessages } = await ask();
  assert.equal(getThread(b.askThreadId).createdBy, 'ada@example.com');
  await waitFor(() => posts.some((p) => p.chatId === 'TH1' && textOf(p).includes('[mock] what is running?')));
  assert.ok(!posts.some((p) => p.chatId === 'TH1' && textOf(p).includes('<@BOT1>')));
  const header = posts.filter((p) => p.options?.edit?.messageId === b.headerMessageId).at(-1);
  assert.equal(header.message.controls.find((c) => c.label === 'Open in worca').url, `https://worca.example/#chat/${b.askThreadId}`);
  assert.deepEqual(fromWorcaPosts(), []);
  const user = listMessages(b.askThreadId).find((m) => m.role === 'user');
  assert.ok(getDb().prepare("SELECT 1 FROM chat_deliveries WHERE ask_message_id = ? AND part = 'chat'").get(user.id));
});

const userRowCount = (threadId) => askStore.listMessages(threadId).filter((m) => m.role === 'user').length;
const newPostsIn = (chatId = 'TH1') => posts.filter((p) => p.chatId === chatId && !p.options?.edit);
const seen = (id) => waitFor(() => getDb().prepare('SELECT 1 FROM chat_inbound_seen WHERE event_id = ?').get('m:' + id));
const countOf = (table) => getDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
const replyTo = (iid) => waitFor(() => replies().find((r) => r.interactionId === iid));
const controlsOf = (p) => (p?.message?.controls || []).map((c) => c.label || c.placeholder);
const deliveredId = (cardId) => getDb().prepare('SELECT platform_message_id AS id FROM chat_deliveries WHERE part = ?').get(`card:${cardId}`)?.id || null;
const cardRefs = (cardId) => new Set(getDb().prepare('SELECT ref FROM chat_controls WHERE card_id = ?').all(cardId).map((r) => r.ref));
function cardPost(cardId) {
  const refs = cardRefs(cardId); const mid = deliveredId(cardId);
  for (const p of posts.slice().reverse()) {
    if (mid && p.options?.edit?.messageId === mid) return p;
    if ((p.message.controls || []).some((c) => refs.has(c.ref))) return p;
  }
  return null;
}
const refOnPost = (p, label) => (p?.message?.controls || []).find((c) => c.label === label)?.ref || null;
const cardOf = async (tid, cardId) => (await ask()).findCard(tid, cardId)?.block || null;
const postsMatching = (chatId, re) => posts.filter((p) => p.chatId === chatId && re.test(textOf(p)));
function autoAnswerRun(runId) {
  let stopped = false; let last = null;
  const tick = async () => {
    if (stopped) return;
    const pq = mod._testing.ctx.runs.get(runId)?.pendingQuestion;
    if (pq && pq !== last) {
      last = pq;
      const payload = (pq.kind === 'clarify' || pq.kind === 'questions')
        ? { answers: (pq.questions || []).map((q) => ({ id: q.id, choice: (q.options || []).find((o) => o && o.trim()) || 'auto' })) }
        : { decision: 'continue' };
      try { await fetch(`${base}/api/answer`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ runId, id: pq.id, payload }) }); } catch {}
    }
    if (!stopped) { const t = setTimeout(tick, 25); t.unref?.(); }
  };
  const t0 = setTimeout(tick, 25); t0.unref?.();
  return () => { stopped = true; };
}
let seedSeq = 0;
async function seedCard(conv, input) {
  const { validateProposal } = await import('../src/core/ask/proposal.mjs');
  const cardId = `card_${String(++seedSeq).padStart(4, '0')}ab0${seedSeq}`.slice(0, 13);
  const v = await validateProposal(input, { cardId });
  assert.ok(v.ok, JSON.stringify(v));
  (await ask()).appendMessage(conv.askThreadId, { role: 'assistant', status: 'done', text: '', blocks: [{ kind: 'card', id: cardId, state: 'proposed', card: v.card }] });
  await _testing.chatBridge.reconcile(conv);
  return { cardId, v };
}
async function openConversation(threadId) {
  threadIdFor = () => threadId;
  try { say('<@BOT1>', { chatId: 'C1', mention: true }); return await waitFor(() => binding(threadId)); }
  finally { await settle(30); threadIdFor = () => 'TH1'; }
}
let case6StartRef = null;

test('a person who is no member starts nothing, says nothing into a chat and presses nothing', async () => {
  _testing.chatBridge.resetRateLimits();
  const threads0 = countOf('ask_threads');
  const before = posts.length;
  say('<@BOT1> hi', { chatId: 'C1', userId: 'U9', mention: true });
  await waitFor(() => posts.slice(before).some((p) => p.chatId === 'C1'));
  await settle(50);
  let mine = posts.slice(before).filter((p) => p.chatId === 'C1');
  assert.equal(mine.length, 1);
  assert.equal(countOf('ask_threads'), threads0);
  await seen(say('<@BOT1> hi', { chatId: 'C1', userId: 'U9', mention: true }));
  await settle(50);
  mine = posts.slice(before).filter((p) => p.chatId === 'C1');
  assert.equal(mine.length, 1, 'the second not-member warning was not throttled');
  assert.equal(countOf('ask_threads'), threads0);
  const b = binding();
  await idle(b.askThreadId);
  const u0 = userRowCount(b.askThreadId);
  const before2 = posts.length;
  await seen(say('hi', { userId: 'U9' }));
  await settle(50);
  assert.equal(posts.length, before2);
  assert.equal(userRowCount(b.askThreadId), u0);
  clearMockInteractionReplies();
  click(refOf('Stop'), { userId: 'U9' });
  await waitFor(() => replies().length);
  assert.equal(userRowCount(b.askThreadId), u0);
});

test('the list of allowed persons of a channel applies, silently, and a chat answers only the person it was opened for', async () => {
  _testing.chatBridge.resetRateLimits();
  await writeCfg({ allowedUserIds: 'U7' });
  try {
    const threads0 = countOf('ask_threads');
    const b = binding();
    await idle(b.askThreadId);
    const u0 = userRowCount(b.askThreadId);
    const before = posts.length;
    await seen(say('<@BOT1> hi', { chatId: 'C1', mention: true }));
    await settle(50);
    assert.equal(posts.length, before);
    assert.equal(countOf('ask_threads'), threads0);
    await seen(say('hi'));
    await settle(50);
    assert.equal(posts.length, before);
    assert.equal(userRowCount(b.askThreadId), u0);
    clearMockInteractionReplies();
    click(refOf('Stop'));
    await waitFor(() => replies().length);
  } finally { await writeCfg({ allowedUserIds: null }); }
  await writeCfg({ chatMembers: 'U1=eve@example.com' });
  try {
    const b = binding();
    const u0 = userRowCount(b.askThreadId);
    const before = posts.length;
    await seen(say('what did we say here?'));
    await waitFor(() => posts.length > before);
    await settle(50);
    assert.equal(userRowCount(b.askThreadId), u0, 'the account now stands for another person: the chat of the person before stays closed to it');
  } finally { await writeCfg({}); }
});

test('a chat in a channel: its scope is picked, a run is proposed and started once by its person, and the end is told', async () => {
  _testing.chatBridge.resetRateLimits();
  const b = binding();
  await idle(b.askThreadId);
  const i0 = click(refOf('Scope'), { kind: 'select', values: [`p:${projectKey}`] });
  await replyTo(i0);
  const { getThread, listMessages } = await ask();
  assert.equal(getThread(b.askThreadId).context.projectKey, projectKey);
  say('propose a run to fix the login bug');
  const blk = await waitFor(() => listMessages(b.askThreadId).flatMap((m) => m.blocks || []).find((x) => x && x.kind === 'card' && x.state === 'proposed' && /login bug/.test(x.card?.brief || '')));
  await idle(b.askThreadId);
  assert.equal(blk.card.projectKey, projectKey);
  await waitFor(() => deliveredId(blk.id));
  const cp = cardPost(blk.id);
  case6StartRef = refOf('Start run');
  assert.equal(case6StartRef, refOnPost(cp, 'Start run'));
  const runsBefore = mod._testing.ctx.runs.size;
  const i1 = click(case6StartRef);
  await replyTo(i1);
  const started = await cardOf(b.askThreadId, blk.id);
  assert.equal(started.state, 'started');
  assert.ok(started.runId);
  const pid = await waitFor(() => mod._testing.ctx.runs.get(started.runId)?.pipelineId);
  const pipelineRow = await waitFor(() => getDb().prepare('SELECT started_by FROM pipelines WHERE id = ?').get(pid));
  assert.equal(pipelineRow.started_by, 'ada@example.com');
  assert.equal(mod._testing.ctx.runs.size, runsBefore + 1);
  const mid = deliveredId(blk.id);
  await waitFor(() => posts.some((p) => p.options?.edit?.messageId === mid && !controlsOf(p).includes('Start run')));
  const stop = autoAnswerRun(started.runId);
  try { await waitFor(() => postsMatching('TH1', /Run finished/).length, 30000); } finally { stop(); }
});

test('an old, a forged, a foreign and a repeated button press change nothing', async () => {
  _testing.chatBridge.resetRateLimits();
  const n = mod._testing.ctx.runs.size;
  const i1 = click(case6StartRef);
  await replyTo(i1);
  await settle();
  assert.equal(mod._testing.ctx.runs.size, n);
  const i2 = click('Q'.repeat(24));
  await replyTo(i2);
  const b2 = await openConversation('TH2');
  assert.notEqual(b2.askThreadId, binding().askThreadId);
  const { cardId } = await seedCard(binding(), { projectKey, workflowId: 'wf_default', guardrailsId: 'normal', brief: 'Fresh card' });
  const cp = cardPost(cardId);
  const i3 = click(refOnPost(cp, 'Not now'), { chatId: 'TH2' });
  await replyTo(i3);
  await settle();
  assert.equal((await cardOf(binding().askThreadId, cardId)).state, 'proposed');
  const dup = `dup${++nextId}`;
  click(refOnPost(cp, 'Not now'), { id: dup });
  click(refOnPost(cp, 'Not now'), { id: dup });
  await replyTo(dup);
  await settle(150);
  assert.equal(replies().filter((r) => r.interactionId === dup).length, 1);
  assert.equal((await cardOf(binding().askThreadId, cardId)).state, 'dismissed');
});

test('a chat started in a busy channel is told the messages right before the question', async () => {
  _testing.chatBridge.resetRateLimits();
  await writeCfg({ historyOnStart: '2' });
  behavior.history = async () => ['oldest', 'middle', 'newest'].map((text, i) => ({ author: 'Ben', text: `${text} line`, at: new Date(Date.UTC(2026, 7, 12, 9, i)).toISOString() }));
  threadIdFor = () => 'TH9';
  try {
    say('<@BOT1> what did they decide?', { chatId: 'C1', mention: true });
    const prompt = await waitFor(() => _testing.askJobs.get(binding('TH9')?.askThreadId)?.turn?.prompt);
    assert.deepEqual(['oldest line', 'middle line', 'newest line'].map((x) => prompt.includes(x)), [false, true, true], 'the messages right before the question are told, not older ones');
    await idle(binding('TH9').askThreadId);
    await waitFor(() => posts.some((p) => p.chatId === 'TH9' && textOf(p).includes('[mock] what did they decide?')));
  } finally { threadIdFor = () => 'TH1'; delete behavior.history; await writeCfg({ historyOnStart: null }); }
});

test('a chat in a channel runs no commands and cannot approve a script', async () => {
  _testing.chatBridge.resetRateLimits();
  const b = binding();
  await idle(b.askThreadId);
  assert.equal(_testing.chatAgentModeFor(b.askThreadId), false);
  const free = askStore.createThread({ createdBy: 'local' });
  assert.equal(_testing.chatAgentModeFor(free.id), true, 'fixture: commands are on here, so false above is the binding');
  const cardId = 'card_0000cc16';
  askStore.appendMessage(b.askThreadId, { role: 'assistant', status: 'done', text: '', blocks: [{ kind: 'card', id: cardId, state: 'proposed', card: { type: 'script-approval', note: 'run ./x.sh' } }] });
  await _testing.chatBridge.reconcile(binding());
  const p = newPostsIn().slice().reverse().find((x) => textOf(x).includes('script-approval card'));
  assert.ok(p, 'script card posted');
  assert.ok((p.message.controls || []).every((c) => !c.ref), 'nothing to press but the link');
  const r = await _testing.invokeAskCard({ threadId: b.askThreadId, cardId, body: { state: 'applied' }, actor: 'ada@example.com' });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'CHAT_REMOTE_REFUSED');
});

test('a reply that was cut off is sent once, and the rest after a restart', async () => {
  _testing.chatBridge.resetRateLimits();
  const { validateQuestion } = await import('../src/core/ask/question-card.mjs');
  const store = await ask();
  const b = binding();
  await idle(b.askThreadId);
  await settle(50);
  const q = validateQuestion({ answer: 'choice', question: 'Which branch seventeen?', options: [{ id: 'main', label: 'main' }, { id: 'dev', label: 'dev' }] });
  assert.ok(q.ok);
  const cardId = 'card_00001701';
  const block = { kind: 'card', id: cardId, state: 'proposed', card: q.card };
  const m = store.appendMessage(b.askThreadId, { role: 'assistant', status: 'done', text: 'Seeded reply seventeen', blocks: [block] });
  let thrown = 0;
  sendHook = async (chatId, message) => {
    if (chatId === 'TH1' && thrown === 0 && JSON.stringify(message.body).includes('Which branch seventeen?')) { thrown += 1; throw { kind: 'network' }; }
    return undefined;
  };
  const before = posts.length;
  let settled;
  try {
    settled = await Promise.allSettled([_testing.chatBridge.reconcile(b), _testing.chatBridge.reconcile(b)]);
  } finally { sendHook = null; }
  assert.equal(thrown, 1);
  assert.deepEqual(settled.map((s) => s.status), ['rejected', 'fulfilled']);
  const mine = posts.slice(before);
  assert.equal(mine.filter((p) => textOf(p).includes('Seeded reply seventeen')).length, 1, 'text part');
  assert.equal(mine.filter((p) => textOf(p).includes('Which branch seventeen?')).length, 1, 'card part');
  getDb().prepare('DELETE FROM chat_deliveries WHERE ask_message_id = ? AND part = ?').run(m.id, `card:${cardId}`);
  const b2 = posts.length;
  await _testing.chatBridge.reconcile(b);
  assert.equal(posts.length, b2 + 1);
  assert.equal(posts.at(-1).options, null);
  assert.match(textOf(posts.at(-1)), /Which branch seventeen\?/);
  const row = getDb().prepare('SELECT platform_message_id FROM chat_deliveries WHERE ask_message_id = ? AND part = ?').get(m.id, `card:${cardId}`);
  store.setMessageBlocks(m.id, [{ ...block, state: 'answered', card: { ...q.card, choice: 'dev' } }]);
  const b3 = posts.length;
  await _testing.chatBridge.reconcile(b);
  assert.equal(posts.length, b3 + 1);
  assert.equal(posts.at(-1).options?.edit?.messageId, row.platform_message_id);
  assert.match(textOf(posts.at(-1)), /Answered: dev/);
  getDb().prepare('DELETE FROM chat_deliveries WHERE ask_message_id = ? AND part = ?').run(m.id, 'text:0');
  const b4 = posts.length;
  await channelHost.reloadPlugin(NAME);
  await waitFor(() => posts.slice(b4).some((p) => textOf(p).includes('Seeded reply seventeen')));
  await settle(50);
  assert.equal(posts.slice(b4).length, 1);
});

test('a message the channel refuses for good is not tried again, and later replies still arrive', async () => {
  _testing.chatBridge.resetRateLimits();
  const { validateQuestion } = await import('../src/core/ask/question-card.mjs');
  const store = await ask();
  const b = binding();
  await idle(b.askThreadId);
  const q = validateQuestion({ answer: 'choice', question: 'Which branch seventeen-b?', options: [{ id: 'main', label: 'main' }, { id: 'dev', label: 'dev' }] });
  assert.ok(q.ok);
  const block = { kind: 'card', id: 'card_00001702', state: 'proposed', card: q.card };
  const m = store.appendMessage(b.askThreadId, { role: 'assistant', status: 'done', text: 'Seeded reply seventeen-b', blocks: [block] });
  await _testing.chatBridge.reconcile(b);
  const row = getDb().prepare('SELECT platform_message_id FROM chat_deliveries WHERE ask_message_id = ? AND part = ?').get(m.id, 'card:card_00001702');
  assert.ok(row?.platform_message_id);
  const gone = (id) => Object.assign(new Error(`channel or message not found (${id})`), { kind: 'plugin', permanent: true });
  sendHook = async (chatId, message, options) => {
    if (options?.edit?.messageId === row.platform_message_id) throw gone(chatId);
    return undefined;
  };
  try {
    store.setMessageBlocks(m.id, [{ ...block, state: 'answered', card: { ...q.card, choice: 'dev' } }]);
    store.appendMessage(b.askThreadId, { role: 'assistant', status: 'done', text: 'Reply after the deleted card', blocks: [] });
    const before = posts.length;
    await _testing.chatBridge.reconcile(b);
    const mine = posts.slice(before);
    const card = mine.find((p) => textOf(p).includes('Answered: dev'));
    assert.ok(card, 'the card is posted again as a new message');
    assert.equal(card.options, null);
    assert.ok(mine.some((p) => textOf(p).includes('Reply after the deleted card')), 'a later reply still arrives');
    const after = posts.length;
    await _testing.chatBridge.reconcile(b);
    assert.equal(posts.length, after);
  } finally { sendHook = null; }
  store.appendMessage(b.askThreadId, { role: 'assistant', status: 'done', text: 'Forbidden seventeen-b', blocks: [] });
  store.appendMessage(b.askThreadId, { role: 'assistant', status: 'done', text: 'After forbidden seventeen-b', blocks: [] });
  let forbidden = 0;
  sendHook = async (chatId, message) => {
    if (JSON.stringify(message.body).includes('Forbidden seventeen-b')) { forbidden += 1; throw Object.assign(new Error('missing access'), { kind: 'plugin', permanent: true }); }
    return undefined;
  };
  try {
    const before = posts.length;
    await _testing.chatBridge.reconcile(b);
    assert.ok(posts.slice(before).some((p) => textOf(p).includes('After forbidden seventeen-b')));
    await _testing.chatBridge.reconcile(b);
    assert.equal(forbidden, 1, 'the refused part is not retried');
  } finally { sendHook = null; }
  store.appendMessage(b.askThreadId, { role: 'assistant', status: 'done', text: 'Outage seventeen-b', blocks: [] });
  let outage = true;
  sendHook = async (chatId, message) => {
    if (outage && JSON.stringify(message.body).includes('Outage seventeen-b')) throw Object.assign(new Error('Discord is unavailable (HTTP 503)'), { kind: 'network' });
    return undefined;
  };
  try {
    await assert.rejects(_testing.chatBridge.reconcile(b), (e) => e.kind === 'network');
    outage = false;
    const before = posts.length;
    await _testing.chatBridge.reconcile(b);
    assert.ok(posts.slice(before).some((p) => textOf(p).includes('Outage seventeen-b')), 'delivered once the outage ends');
  } finally { sendHook = null; }
  const q2 = validateQuestion({ answer: 'choice', question: 'Which branch seventeen-b2?', options: [{ id: 'main', label: 'main' }, { id: 'dev', label: 'dev' }] });
  assert.ok(q2.ok);
  store.appendMessage(b.askThreadId, { role: 'assistant', status: 'done', text: 'Seeded reply seventeen-b2', blocks: [{ kind: 'card', id: 'card_00001703', state: 'proposed', card: q2.card }] });
  sendHook = async (chatId, message) => {
    if (JSON.stringify(message.body).includes('seventeen-b2')) throw Object.assign(new Error('missing access'), { kind: 'plugin', permanent: true });
    return undefined;
  };
  try {
    await _testing.chatBridge.reconcile(b);
    assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM chat_controls WHERE card_id = ?').get('card_00001703').n > 0, true, 'fixture: refs were minted for the refused post');
    assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM chat_controls WHERE card_id = ? AND used_at IS NULL').get('card_00001703').n, 0, 'no live ref is left for a card that was never shown');
  } finally { sendHook = null; }
});
