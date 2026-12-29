import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSlackWorker } from '../plugins/slack-chat/channel/worker.mjs';
import { isValidIncoming, isValidFrame } from '../src/core/chat/channel-protocol.mjs';
import { stripBotMention } from '../src/core/chat/conversation-bridge.mjs';

const json = (obj, status = 200, headers = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (k) => headers[k.toLowerCase()] ?? null },
  json: async () => obj,
});

class FakeWebSocket {
  static instances = [];
  constructor(url) {
    this.url = url;
    this.sent = [];
    this.listeners = { message: [], close: [], error: [] };
    FakeWebSocket.instances.push(this);
  }
  addEventListener(type, cb) { this.listeners[type].push(cb); }
  send(data) { this.sent.push(JSON.parse(data)); }
  close() { this.emit('close', {}); }
  emit(type, ev) { for (const cb of this.listeners[type].splice(0)) cb(ev); if (type === 'message') this.listeners.message = this.listeners.message; }
  message(obj) { for (const cb of this.listeners.message) cb({ data: JSON.stringify(obj) }); }
}

function fakeCtx(config) {
  const events = { inbound: [], status: [], logs: [] };
  const ac = new AbortController();
  return {
    ctx: {
      apiVersion: 2, platform: 'slack', mock: false,
      config: { botToken: 'xoxb-1', appToken: 'xapp-1', ...config },
      state: { get: async () => null, set: async () => {} },
      log: (l, m) => events.logs.push(`${l}:${m}`),
      emitMessage: (m) => events.inbound.push(m),
      setStatus: (s, d) => events.status.push({ state: s, detail: d ?? null }),
      shutdownSignal: ac.signal,
    },
    events,
  };
}

const waitFor = async (fn, timeoutMs = 60_000) => {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('waitFor timed out');
};

function routes(overrides = {}) {
  let opens = 0;
  return {
    opens: () => opens,
    fetchFn: async (url) => {
      if (url.endsWith('/auth.test')) return overrides.auth ?? json({ ok: true, user: 'worca', user_id: 'USELF' });
      if (url.endsWith('/apps.connections.open')) {
        opens++;
        return overrides.open ?? json({ ok: true, url: `wss://slack.test/socket/${opens}` });
      }
      if (url.endsWith('/chat.postMessage')) return (overrides.post ?? (() => json({ ok: true })))();
      throw new Error(`unexpected ${url}`);
    },
  };
}

test('socket lifecycle: hello -> connected; envelopes acked BEFORE processing; filters applied', async () => {
  FakeWebSocket.instances = [];
  const { ctx, events } = fakeCtx({ channelAllowlist: 'C1, C2' });
  const r = routes();
  const w = createSlackWorker(ctx, { fetchFn: r.fetchFn, WebSocketImpl: FakeWebSocket, _sleep: async () => {} });
  const info = await w.start();
  assert.equal(info.identity, '@worca');

  const sock = await waitFor(() => FakeWebSocket.instances[0]);
  sock.message({ type: 'hello' });
  await waitFor(() => events.status.some((s) => s.state === 'connected'));

  sock.message({
    type: 'events_api', envelope_id: 'env-1',
    payload: { team_id: 'T1', event: { type: 'message', channel: 'C1', user: 'U9', text: '/status', ts: '1.2' } },
  });
  assert.deepEqual(sock.sent[0], { envelope_id: 'env-1' }, 'ack sent');
  assert.deepEqual(events.inbound[0], {
    chatId: 'C1', userId: 'U9', text: '/status',
    meta: { platform: 'slack', messageId: '1.2', ts: '1.2', threadTs: null, team: 'T1', isGroup: true, mentionsBot: false, botId: 'USELF' },
  });

  for (const ev of [
    { type: 'message', channel: 'C1', user: 'USELF', text: 'me' },
    { type: 'message', channel: 'C1', bot_id: 'B1', user: 'U2', text: 'bot' },
    { type: 'message', channel: 'C1', user: 'U9', subtype: 'message_changed', text: 'edit' },
    { type: 'message', channel: 'C9', user: 'U9', text: 'off-list' },
  ]) {
    sock.message({ type: 'events_api', envelope_id: 'x', payload: { event: ev } });
  }
  assert.equal(events.inbound.length, 1);

  sock.message({ type: 'events_api', envelope_id: 'env-2',
    payload: { event: { type: 'message', channel: 'C1', channel_type: 'im', user: 'U9', text: '/direct x', ts: '1.3' } } });
  assert.equal(events.inbound[1].meta.isGroup, false);
  await w.stop();
});

async function slackWorker(config = {}, { state = {}, api = {}, files = null } = {}) {
  FakeWebSocket.instances = [];
  const calls = [];
  let n = 0;
  const fetchFn = async (url, init = {}) => {
    const u = new URL(String(url));
    if (u.hostname !== 'slack.com') {
      calls.push({ method: 'file', url: String(url), auth: init.headers?.Authorization ?? null, redirect: init.redirect ?? null });
      if (!files) throw new Error(`unexpected ${url}`);
      return files(String(url), init);
    }
    const method = u.pathname.slice(u.pathname.lastIndexOf('/') + 1);
    const body = init.body ? JSON.parse(init.body) : (u.search ? Object.fromEntries(u.searchParams) : null);
    calls.push({ method, body });
    if (api[method]) return api[method](body);
    if (method === 'auth.test') return json({ ok: true, user: 'worca', user_id: 'UBOT', bot_id: 'BBOT', url: 'https://acme.slack.com/' });
    if (method === 'apps.connections.open') return json({ ok: true, url: 'wss://slack.test/socket' });
    return json({ ok: true, ts: `200.${++n}` });
  };
  const events = { inbound: [], status: [], logs: [], interactions: [] };
  const ctx = {
    apiVersion: 2, platform: 'slack', mock: false,
    config: { botToken: 'xoxb-1', appToken: 'xapp-1', ...config },
    state: { get: async (k) => (state[k] ?? null), set: async (k, v) => { state[k] = v; } },
    log: (l, m) => events.logs.push(`${l}:${m}`),
    emitMessage: (m) => events.inbound.push(m),
    emitInteraction: (e) => events.interactions.push(e),
    setStatus: (s, d) => events.status.push({ state: s, detail: d ?? null }),
    shutdownSignal: new AbortController().signal,
  };
  const sleeps = [];
  const w = createSlackWorker(ctx, { fetchFn, WebSocketImpl: FakeWebSocket, _sleep: async (ms) => { sleeps.push(ms); } });
  await w.start();
  const sock = await waitFor(() => FakeWebSocket.instances[0]);
  sock.message({ type: 'hello' });
  let envs = 0;
  const event = (ev) => { const id = `ev-${++envs}`; sock.message({ type: 'events_api', envelope_id: id, payload: { team_id: 'T1', event: ev } }); return id; };
  const interactive = (payload) => { const id = `in-${++envs}`; sock.message({ type: 'interactive', envelope_id: id, payload }); return id; };
  return { w, sock, calls, events, state, sleeps, ctx, event, interactive };
}

const fileOf = (name, extra = {}) => ({ id: `F-${name}`, name, mimetype: 'text/markdown', size: 9, url_private: `https://files.slack.com/files-pri/T1-F1/${name}`, ...extra });

test('freeform threads: a top-level mention starts one; replies in the bot\'s thread get its chat id, also after a restart; a mention in another thread is flagged; DMs start nothing', async () => {
  const first = await slackWorker({ channelAllowlist: 'C1' });
  first.event({ type: 'message', channel: 'C1', channel_type: 'channel', user: 'U1', text: '<@UBOT> plan the release', ts: '100.1' });
  first.event({ type: 'app_mention', channel: 'C1', user: 'U1', text: '<@UBOT> plan the release', ts: '100.1' });
  assert.equal(first.events.inbound.length, 1, 'the app_mention twin of a message is emitted once');
  const m = first.events.inbound[0];
  assert.deepEqual([m.chatId, m.meta.messageId, m.meta.mentionsBot, m.meta.botId], ['C1', '100.1', true, 'UBOT']);
  assert.equal(isValidIncoming(m), true);
  assert.equal(stripBotMention(m.text, m.meta.botId), 'plan the release', 'the host strips the Slack mention token');

  const header = await first.w.send('C1', { title: null, severity: 'info', body: [{ kind: 'markdown', value: '**worca chat**' }] },
    { thread: { fromMessageId: '100.1', name: 'worca: plan the release' } });
  assert.deepEqual(header, { ok: true, chunks: 1, messageIds: ['200.1'], threadId: 'C1:100.1' });
  assert.deepEqual(first.calls.at(-1), { method: 'chat.postMessage', body: { channel: 'C1', text: '*worca chat*', thread_ts: '100.1' } });
  assert.deepEqual(first.state.freeformThreads, ['C1:100.1']);
  assert.equal(isValidFrame({ type: 'send', id: 's1', chatId: 'C1', message: { title: null, severity: 'info', body: [] }, options: { thread: { fromMessageId: '100.1', name: 'x' } } }), true);

  first.event({ type: 'message', channel: 'C1', user: 'U1', text: 'and the changelog', ts: '100.2', thread_ts: '100.1' });
  first.event({ type: 'message', channel: 'C1', user: 'U1', text: 'and the changelog', ts: '100.2', thread_ts: '100.1' });
  assert.equal(first.events.inbound.length, 2, 'a redelivered event is emitted once');
  assert.deepEqual([first.events.inbound[1].chatId, first.events.inbound[1].meta.mentionsBot], ['C1:100.1', false]);
  await first.w.send('C1:100.1', { title: null, severity: 'info', body: [{ kind: 'markdown', value: 'reply' }] });
  assert.deepEqual(first.calls.at(-1).body, { channel: 'C1', text: 'reply', thread_ts: '100.1' });
  first.event({ type: 'message', channel: 'C1', user: 'U1', subtype: 'message_changed', ts: '100.3', thread_ts: '100.1', text: 'edit' });
  assert.equal(first.events.inbound.length, 2, 'edits are ignored');
  await first.w.stop();

  const second = await slackWorker({ channelAllowlist: 'C2' }, { state: { freeformThreads: ['C1:100.1'] } });
  second.event({ type: 'message', channel: 'C1', user: 'U1', text: 'still here', ts: '100.4', thread_ts: '100.1' });
  assert.equal(second.events.inbound[0]?.chatId, 'C1:100.1', 'the bot\'s own thread passes the listen filter and keeps its chat id');
  second.event({ type: 'message', channel: 'C1', user: 'U1', text: 'off-list', ts: '100.5' });
  assert.equal(second.events.inbound.length, 1, 'the rest of an off-list channel stays filtered');
  second.event({ type: 'message', channel: 'C2', user: 'U1', text: '<@UBOT> hi', ts: '300.2', thread_ts: '300.1' });
  assert.deepEqual([second.events.inbound[1].chatId, second.events.inbound[1].meta.mentionsBot], ['C2', true], 'a mention inside a thread the bot did not open is flagged with the plain channel id (the start binds THAT thread)');
  second.event({ type: 'message', channel: 'C2', user: 'U1', channel_type: 'im', text: '<@UBOT> hi', ts: '300.3' });
  assert.equal(second.events.inbound[2].meta.mentionsBot, false, 'DMs are not supported for freeform chat');
  second.event({ type: 'message', channel: 'C2', user: 'U1', subtype: 'thread_broadcast', text: 'also to channel', ts: '300.4', thread_ts: '300.1' });
  assert.equal(second.events.inbound.length, 4, 'a reply also sent to the channel is still a message');
  await second.w.stop();
});

test('fetchFile: the bot token goes only to Slack\'s file host, with no redirects; sign-in page, 403 and expired refs are permanent; over the cap is tooBig; no token in any error', async () => {
  let mode = 'ok';
  const { w, calls, event, events } = await slackWorker({}, { files: () => {
    if (mode === 'html') return new Response('<html>sign in</html>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
    if (mode === '403') return new Response('', { status: 403 });
    if (mode === 'boom') throw new TypeError('fetch failed');
    return new Response('# plan ok\n', { status: 200, headers: { 'content-type': 'text/markdown' } });
  } });
  event({ type: 'message', subtype: 'file_share', channel: 'C1', channel_type: 'channel', user: 'U9', text: 'see file', ts: '1700000000.000100',
    files: [fileOf('plan.md'), fileOf('evil.md', { url_private: 'https://evil.example.com/plan.md' })] });
  const m = await waitFor(() => events.inbound[0]);
  assert.equal(m.meta.link, 'https://acme.slack.com/archives/C1/p1700000000000100');
  const [ok, evil] = m.attachments;
  assert.equal(evil.unavailable, 'Slack does not offer this file for download here');
  const got = await w.fetchFile(ok.ref, { maxBytes: 100, signal: AbortSignal.timeout(2000) });
  assert.equal(String(got.data), '# plan ok\n');
  assert.deepEqual(calls.filter((c) => c.method === 'file'), [{ method: 'file', url: 'https://files.slack.com/files-pri/T1-F1/plan.md', auth: 'Bearer xoxb-1', redirect: 'error' }]);
  await assert.rejects(w.fetchFile(ok.ref, { maxBytes: 3, signal: AbortSignal.timeout(2000) }), (e) => e.tooBig === true);
  for (const [m2, re] of [['html', /files:read/], ['403', /files:read/], ['boom', /download failed/]]) {
    mode = m2;
    await assert.rejects(w.fetchFile(ok.ref, { maxBytes: 100, signal: AbortSignal.timeout(2000) }),
      (e) => re.test(e.message) && !e.message.includes('xoxb-1') && !e.message.includes('files.slack.com') && (m2 === 'boom' ? e.permanent !== true : e.permanent === true), m2);
  }
  await assert.rejects(w.fetchFile('Z'.repeat(24), { maxBytes: 100 }), (e) => e.permanent === true && /expired/.test(e.message));
});

