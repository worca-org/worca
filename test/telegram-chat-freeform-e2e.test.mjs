import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { setCurrentSourceBranch } from './helpers/source-branch-current.mjs';
import { setProxyEnv } from './helpers/proxy-net.mjs';
import { writePluginsLock, pluginCurrentDir } from '../src/core/plugins-lock.mjs';
import { writePluginConfig } from '../src/core/plugin-config.mjs';
import { findConversation } from '../src/core/chat/conversations.mjs';
import { _resetForTests as closeDbForTests } from '../src/core/db.mjs';
import { tmpDir } from './helpers/tmp.mjs';

process.env.WORCA_MOCK = '1';
useTempHome(after);
after(setProxyEnv({}));

const NAME = 'telegram-chat';
const BOT = { id: 4242, username: 'worca_bot' };
const ADA = { id: 111, first_name: 'Ada', username: 'ada' };
const DM = { id: 111, type: 'private', first_name: 'Ada' };
const GROUP = { id: -200, type: 'group', title: 'devs' };
const FORUM = { id: -1003000, type: 'supergroup', title: 'ops', is_forum: true };
const MANIFEST = JSON.parse(readFileSync(new URL('../plugins/telegram-chat/worca-cc-plugin.json', import.meta.url), 'utf8'));
const SCHEMA = MANIFEST.chatChannels[0].configSchema;
const CFG = { botToken: '4242:test-token', allowedChatIds: `${DM.id},${GROUP.id},${FORUM.id}`, freeformChat: 'on',
  chatMembers: `${ADA.id}=ada@example.com`, worcaUrl: 'https://worca.example' };
const LOCK = { repoUrl: 'https://example.test/telegram.git', subdir: '', pinnedSha: 'b'.repeat(40), version: null, enabled: true, installedAt: '2026-11-03T00:00:00.000Z' };
const WORKER = new URL('../plugins/telegram-chat/channel/worker.mjs', import.meta.url).href;

let mod, channelHost, _testing, srv, home, projectDir;
const origCwd = process.cwd();
let cwdSandbox;

function gitInit(dir) {
  const g = (a) => spawnSync('git', a, { cwd: dir });
  g(['init', '-q', '-b', 'main']); g(['config', 'user.email', 't@t']); g(['config', 'user.name', 't']);
  writeFileSync(join(dir, 'README.md'), '# x\n');
  g(['add', '-A']); g(['commit', '-qm', 'init']); g(['branch', 'dev']);
}

const tg = { calls: [], updates: [], waiting: [], nextUpdate: 1, nextMessage: {}, nextTopic: 70, failures: [], files: {}, filePaths: {}, fileGets: [] };
const reply = (res, status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
const flushPolls = () => { for (const go of tg.waiting.splice(0)) go(); };
const nextMessageId = (chat) => { const k = String(chat); tg.nextMessage[k] = (tg.nextMessage[k] || 1000) + 1; return tg.nextMessage[k]; };
const api = http.createServer((req, res) => {
  if ((req.url || '').startsWith('/file/bot')) {
    tg.fileGets.push(req.url);
    const path = decodeURIComponent(req.url.replace(/^\/file\/bot[^/]+\//, ''));
    const body = tg.files[path];
    res.writeHead(body ? 200 : 404, { 'Content-Type': 'application/octet-stream' });
    return res.end(body || '');
  }
  const method = (/^\/bot[^/]+\/(\w+)/.exec(req.url || '') || [])[1] || '';
  let raw = '';
  req.on('data', (d) => { raw += d; });
  req.on('end', () => {
    if (method === 'getMe') return reply(res, 200, { ok: true, result: { ...BOT, is_bot: true } });
    if (method === 'getUpdates') {
      const offset = Number(new URL(req.url, 'http://x').searchParams.get('offset')) || 0;
      tg.updates = tg.updates.filter((u) => u.update_id >= offset);
      const serve = () => reply(res, 200, { ok: true, result: tg.updates.slice() });
      if (tg.updates.length) return serve();
      const go = () => { clearTimeout(t); serve(); };
      const t = setTimeout(() => { tg.waiting = tg.waiting.filter((w) => w !== go); serve(); }, 500);
      tg.waiting.push(go);
      return undefined;
    }
    const body = raw ? JSON.parse(raw) : {};
    const f = tg.failures.find((x) => x.method === method && x.times > 0 && (!x.when || x.when(body)));
    if (f) { f.times -= 1; tg.calls.push({ method, body, failed: f.status }); return reply(res, f.status, f.reply); }
    let result = true;
    if (method === 'sendMessage') result = { message_id: nextMessageId(body.chat_id), chat: { id: Number(body.chat_id) }, text: body.text };
    if (method === 'createForumTopic') result = { message_thread_id: ++tg.nextTopic, name: body.name };
    if (method === 'editMessageText') result = { message_id: body.message_id, chat: { id: Number(body.chat_id) }, text: body.text };
    if (method === 'getFile') result = { file_id: body.file_id, file_unique_id: `u-${body.file_id}`, file_path: tg.filePaths[body.file_id] };
    tg.calls.push({ method, body, result });
    return reply(res, 200, { ok: true, result });
  });
});

const push = (update) => { tg.updates.push({ update_id: tg.nextUpdate++, ...update }); flushPolls(); };
function say(chat, from, text, { topic = null, replyTo = null, edited = false } = {}) {
  const message_id = nextMessageId(chat.id);
  const at = text.indexOf(`@${BOT.username}`);
  const m = { message_id, date: 1, chat, from: { ...from, is_bot: from.is_bot === true }, text,
    ...(at >= 0 ? { entities: [{ type: 'mention', offset: at, length: BOT.username.length + 1 }] } : {}),
    ...(topic != null ? { message_thread_id: topic, is_topic_message: true } : {}),
    ...(replyTo != null ? { reply_to_message: typeof replyTo === 'object' ? replyTo
      : { message_id: replyTo, date: 1, chat, from: { ...BOT, is_bot: true } } } : {}) };
  push(edited ? { edited_message: m } : { message: m });
  return { key: `${chat.id}:${message_id}`, id: message_id };
}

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
const sentCalls = (pred = () => true) => tg.calls.filter((c) => c.method === 'sendMessage' && c.result && pred(c.body));
const postOf = (c) => (c.method === 'sendMessage' ? c
  : tg.calls.find((x) => x.method === 'sendMessage' && x.result?.message_id === c.body.message_id && String(x.body.chat_id) === String(c.body.chat_id)));
const shownCalls = (chat, topic) => tg.calls.filter((c) => (c.method === 'sendMessage' || c.method === 'editMessageText') && c.result
  && String(c.body.chat_id) === String(chat.id) && (topic === undefined || postOf(c)?.body.message_thread_id === topic));
const textsIn = (chat, topic) => shownCalls(chat, topic).map((c) => c.body.text);
const has = (chat, needle, topic) => textsIn(chat, topic).some((t) => t.includes(needle));
const binding = (chatId) => findConversation({ plugin: NAME, channelId: 'main', chatId: String(chatId) });

async function startRealWorker() {
  process.env.WORCA_MOCK = '0';
  try { channelHost.start({ plugin: NAME, channelId: 'main' }); } finally { process.env.WORCA_MOCK = '1'; }
  await waitFor(() => channelHost.status().find((r) => r.plugin === NAME)?.state === 'connected', 20000);
}

before(async () => {
  cwdSandbox = tmpDir('worca-cc-tgff-cwd-');
  gitInit(cwdSandbox);
  process.chdir(cwdSandbox);
  home = tmpDir('worca-cc-tgff-home-');
  process.env.HOME = home; process.env.USERPROFILE = home;
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${api.address().port}`;
  const cur = pluginCurrentDir(NAME);
  mkdirSync(join(cur, 'channel'), { recursive: true });
  writeFileSync(join(cur, 'worca-cc-plugin.json'), JSON.stringify(MANIFEST));
  writeFileSync(join(cur, 'channel', 'worker.mjs'), [
    `import { createTelegramWorker } from ${JSON.stringify(WORKER)};`,
    `const fetchFn = (u, init) => globalThis.fetch(String(u).replace('https://api.telegram.org', ${JSON.stringify(base)}), init);`,
    'const _sleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 50)));',
    'export function createChannelWorker(ctx) { return createTelegramWorker(ctx, { fetchFn, _sleep, callbackAckMs: 5000 }); }',
    '',
  ].join('\n'));
  writePluginsLock({ [NAME]: LOCK });
  await writePluginConfig(NAME, SCHEMA, CFG);
  mod = await import('../ui/server.mjs');
  ({ _testing } = mod);
  ({ channelHost } = _testing);
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  await startRealWorker();
  projectDir = tmpDir('worca-cc-tgff-proj-');
  gitInit(projectDir);
  const { addProject } = await import('../src/core/projects.mjs');
  await addProject({ name: 'demo', path: projectDir });
  await setCurrentSourceBranch(projectDir);
});

after(async () => {
  for (const [, job] of _testing?.askJobs || []) { try { job.turn?.stop?.(); } catch {} }
  for (const r of mod?._testing.ctx.runs?.values() || []) { try { r.orch?.stop?.(); } catch {} }
  mod?._testing.ctx.runs?.clear();
  await channelHost?.stop();
  flushPolls();
  await Promise.race([new Promise((r) => { srv?.close(r); srv?.closeAllConnections?.(); }), new Promise((r) => { const t = setTimeout(r, 500); t.unref?.(); })]);
  await Promise.race([new Promise((r) => { api.close(r); api.closeAllConnections?.(); }), new Promise((r) => { const t = setTimeout(r, 500); t.unref?.(); })]);
  process.chdir(origCwd);
  closeDbForTests();
  const reap = (dir) => (dir ? rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => {}) : null);
  await reap(cwdSandbox); await reap(home); await reap(projectDir);
  delete process.env.WORCA_MOCK;
});

test('the first message in a direct chat opens the conversation there, and the reply comes back', async () => {
  _testing.chatBridge.resetRateLimits();
  const m = say(DM, ADA, 'what is running?');
  const b = await waitFor(() => binding(DM.id));
  assert.equal(b.parentChatId, String(DM.id));
  assert.equal(b.ownerUserId, String(ADA.id));
  assert.equal(b.worcaIdentity, 'ada@example.com');
  const header = sentCalls((x) => String(x.chat_id) === String(DM.id) && /worca chat/.test(x.text))[0];
  assert.equal(header.body.reply_parameters.message_id, m.id);
  assert.equal(b.headerMessageId, `${DM.id}:${header.result.message_id}`);
  await waitFor(() => has(DM, '[mock] what is running?'));
  for (const c of tg.calls) for (const k of (c.body.reply_markup?.inline_keyboard || []).flat()) if (k.callback_data) assert.ok(Buffer.byteLength(k.callback_data) <= 64, k.callback_data);
});
