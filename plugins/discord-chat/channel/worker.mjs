import { renderSegments, DISCORD_STYLE } from '../lib/segments.mjs';
import { splitText, sendError, withRetryLadder } from '../lib/send-util.mjs';

const refusal = (err) => Object.assign(err, { permanent: true });
import { createGatewayClient } from './gateway.mjs';

const DISCORD_API = 'https://discord.com/api/v10';
const MAX_MESSAGE_CHARS = 2000;
const REACT_TIMEOUT_MS = 10 * 1000;
// Why: Longer waits outlast the 60 s react timeout of the host, and a late call then undoes the next one.
const REACT_MAX_WAIT_MS = 5 * 1000;
const TYPING_REFRESH_MS = 8 * 1000;
const TYPING_MAX_MS = 30 * 60 * 1000;

export function renderToMarkdown(msg) {
  return renderSegments(msg, DISCORD_STYLE);
}

const STYLE = { primary: 1, secondary: 2, success: 3, danger: 4 };
const CUSTOM_ID_PREFIX = 'w:';
const MODAL_BUTTON_PREFIX = 'w:m:';
const TOKEN_TTL_MS = 14 * 60 * 1000;
const THREADS_STATE_KEY = 'freeformThreads';
const THREADS_KEEP = 500;
const REF_RE = /^[A-Za-z0-9_-]{16,64}$/;

const CONTEXT_READ_TIMEOUT_MS = 5 * 1000;
const HISTORY_MAX_WAIT_MS = 2 * 1000;
const HISTORY_MAX = 50;
const HISTORY_FRAME_BUDGET = 900 * 1024;
// Why: Never above the limits of the host: it then drops the quote and every file of the message.
const QUOTE_TEXT_MAX = 4000;
const QUOTE_AUTHOR_MAX = 100;
const ATTACHMENTS_MAX = 10;
const GUILDS_KEEP = 500;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function toAttachmentRef(a) {
  const url = typeof a?.url === 'string' ? a.url : '';
  if (!url.startsWith('https://') || url.length > 2048) return null;
  return { name: String(a.filename || 'file').slice(0, 255) || 'file',
    contentType: typeof a.content_type === 'string' && a.content_type ? a.content_type.slice(0, 128) : null,
    size: Number.isSafeInteger(a.size) && a.size >= 0 ? a.size : 0, url };
}
const refsOf = (list) => (Array.isArray(list) ? list : []).map(toAttachmentRef).filter(Boolean).slice(0, ATTACHMENTS_MAX);

export function isoOf(ts) {
  const t = Date.parse(String(ts || '').replace(/(\.\d{3})\d+/, '$1'));
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

export function messageLink(channelId, messageId, guildId) {
  return `https://discord.com/channels/${guildId || '@me'}/${channelId}/${messageId}`;
}

export function toQuoted(m, { selfId = null, guildId = null } = {}) {
  const at = isoOf(m?.timestamp);
  if (!m || !m.id || !m.channel_id || !at) return null;
  const a = m.author || {};
  const own = selfId != null && String(a.id) === String(selfId);
  const name = String(m.member?.nick || a.global_name || a.username || 'unknown').slice(0, QUOTE_AUTHOR_MAX - 11);
  const attachments = refsOf(m.attachments);
  return { author: `${name}${own ? ' (this bot)' : a.bot ? ' (bot)' : ''}`, text: String(m.content ?? '').slice(0, QUOTE_TEXT_MAX), at,
    link: messageLink(String(m.channel_id), String(m.id), guildId ?? m.guild_id ?? null), ...(attachments.length ? { attachments } : {}) };
}

export function parseCustomId(cid) {
  const s = String(cid || '');
  if (s.startsWith(MODAL_BUTTON_PREFIX)) { const ref = s.slice(MODAL_BUTTON_PREFIX.length); return REF_RE.test(ref) ? { ref, opensModal: true } : null; }
  if (s.startsWith(CUSTOM_ID_PREFIX)) { const ref = s.slice(CUSTOM_ID_PREFIX.length); return REF_RE.test(ref) ? { ref, opensModal: false } : null; }
  return null;
}

export function fallbackModal(raw, cid) {
  let label = '';
  for (const row of raw?.message?.components || []) for (const c of row?.components || []) if (c?.custom_id === cid && typeof c.label === 'string') label = c.label;
  return { title: (label || 'Answer').slice(0, 45), fields: [{ id: 'text', label: 'Your answer', style: 'paragraph', required: true, maxLength: 2000 }] };
}

export function renderComponents(controls) {
  if (!Array.isArray(controls) || !controls.length) return [];
  const rows = [];
  let buttons = [];
  const flush = () => { if (buttons.length) { rows.push({ type: 1, components: buttons }); buttons = []; } };
  for (const c of controls) {
    if (c.kind === 'select') {
      flush();
      rows.push({ type: 1, components: [{ type: 3, custom_id: CUSTOM_ID_PREFIX + c.ref, ...(c.placeholder ? { placeholder: c.placeholder } : {}),
        min_values: 1, max_values: 1,
        options: c.options.map((o) => ({ value: o.value, label: o.label, ...(o.description ? { description: o.description } : {}) })) }] });
      continue;
    }
    buttons.push(c.kind === 'link'
      ? { type: 2, style: 5, label: c.label, url: c.url }
      : { type: 2, style: STYLE[c.style] || 2, label: c.label, custom_id: (c.modal ? MODAL_BUTTON_PREFIX : CUSTOM_ID_PREFIX) + c.ref });
    if (buttons.length === 5) flush();
  }
  flush();
  return rows.slice(0, 5);
}

export function renderModal(ref, modal) {
  return { custom_id: CUSTOM_ID_PREFIX + ref, title: modal.title,
    components: modal.fields.map((f) => ({ type: 1, components: [{ type: 4, custom_id: f.id, label: f.label,
      style: f.style === 'paragraph' ? 2 : 1, required: f.required, max_length: f.maxLength }] })) };
}

export function toInteraction(i) {
  if (!i || (i.type !== 3 && i.type !== 5)) return null;
  const parsed = parseCustomId(i.data?.custom_id);
  if (!parsed) return null;
  const user = i.member?.user || i.user || {};
  const base = { id: String(i.id), chatId: String(i.channel_id || ''), userId: String(user.id || ''), ref: parsed.ref,
    meta: { platform: 'discord', guildId: i.guild_id ?? null, messageId: i.message?.id ?? null, username: user.username ?? null } };
  if (i.type === 5) {
    const fields = {};
    for (const top of i.data?.components || []) for (const c of (top?.component ? [top.component] : top?.components || [])) if (typeof c?.custom_id === 'string') fields[c.custom_id] = String(c.value ?? '');
    return { ...base, kind: 'modal', fields };
  }
  if (i.data?.component_type === 3) return { ...base, kind: 'select', values: (i.data.values || []).map(String) };
  return { ...base, kind: 'button' };
}

export function createDiscordWorker(ctx, {
  fetchFn = globalThis.fetch,
  WebSocketImpl = globalThis.WebSocket,
  _sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  _timers = { setInterval: (fn, ms) => setInterval(fn, ms), clearInterval: (id) => clearInterval(id) },
  _now = () => Date.now(),
} = {}) {
  const token = String(ctx.config.botToken || '');
  const channelFilter = String(ctx.config.channelAllowlist || '').split(',').map((s) => s.trim()).filter(Boolean);
  const authHeaders = { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' };
  let gateway = null;
  let selfId = null;
  let warnedEmptyContent = false;
  const pendingModals = new Map();
  const tokens = new Map();
  const threads = new Set();
  const admits = (channelId, parentId = '') => !channelFilter.length || channelFilter.includes(channelId)
    || threads.has(channelId) || (parentId !== '' && channelFilter.includes(parentId));
  const guilds = new Map();
  const chains = new Map();
  const typingFor = new Map();
  function stopTyping(ch, entry = typingFor.get(ch)) {
    if (!entry || typingFor.get(ch) !== entry) return;
    typingFor.delete(ch);
    if (entry.timer != null) _timers.clearInterval(entry.timer);
  }
  async function typingBeat(ch, entry) {
    if (typingFor.get(ch) !== entry) return null;
    if (_now() - entry.since > TYPING_MAX_MS) { stopTyping(ch, entry); return null; }
    if (_now() < entry.pauseUntil) return null;
    let res;
    try { res = await fetchFn(`${DISCORD_API}/channels/${ch}/typing`, { method: 'POST', headers: authHeaders, signal: AbortSignal.timeout(REACT_TIMEOUT_MS) }); }
    catch (err) { ctx.log('warn', `typing not shown: ${err?.message || err}`); return null; }
    if (res.status === 429) {
      const d = await res.json().catch(() => ({}));
      entry.pauseUntil = _now() + Math.ceil((d.retry_after ?? 1) * 1000);
      return null;
    }
    if (res.ok || res.status >= 500) return null;
    stopTyping(ch, entry);
    if (res.status === 401) return sendError('auth', 'Discord rejected the bot token');
    return refusal(sendError('plugin', res.status === 403 ? 'missing access: the bot needs Send Messages in this channel to show typing'
      : res.status === 404 ? `channel not found (${ch})` : `typing failed: HTTP ${res.status}`));
  }
  const rememberGuild = (ch, g) => {
    guilds.delete(ch);
    guilds.set(ch, g);
    if (guilds.size > GUILDS_KEEP) guilds.delete(guilds.keys().next().value);
  };
  const mentionsSelf = (m) => Array.isArray(m.mentions) && m.mentions.some((u) => u && String(u.id) === String(selfId));
  const isReply = (m) => {
    const r = m.message_reference;
    return !!r && r.message_id != null && (r.type === undefined || r.type === 0)
      && (r.channel_id == null || String(r.channel_id) === String(m.channel_id));
  };
  const wantsContext = (m) => mentionsSelf(m) || threads.has(String(m.channel_id));

  // Why: A read that fails or times out must not throw here: the person's own message would be lost.
  async function readReferenced(m) {
    const ch = String(m.channel_id);
    const id = String(m.message_reference.message_id);
    if (!ID_RE.test(ch) || !ID_RE.test(id)) return null;
    let res;
    try { res = await fetchFn(`${DISCORD_API}/channels/${ch}/messages/${id}`, { headers: authHeaders, signal: AbortSignal.timeout(CONTEXT_READ_TIMEOUT_MS) }); }
    catch (err) { ctx.log('warn', `replied-to message not read: ${err?.message || err}`); return null; }
    if (!res.ok) {
      ctx.log('warn', `replied-to message not read: HTTP ${res.status}${res.status === 403 ? ' (the bot needs Read Message History)' : ''}`);
      return null;
    }
    const d = await res.json().catch(() => null);
    return d && typeof d === 'object' && !Array.isArray(d) ? d : null;
  }

  function toInbound(m, fetched = null) {
    const ch = String(m.channel_id);
    const guildId = m.guild_id ?? null;
    const ref = fetched || (m.referenced_message && typeof m.referenced_message === 'object' ? m.referenced_message : null);
    const ownInThread = !!ref && threads.has(ch) && selfId != null && String(ref.author?.id) === String(selfId);
    const replyTo = ref && !ownInThread && isReply(m) && wantsContext(m) ? toQuoted({ ...ref, channel_id: ref.channel_id ?? ch }, { selfId, guildId }) : null;
    const attachments = refsOf(m.attachments);
    return {
      chatId: ch,
      userId: String(m.author?.id ?? ''),
      text: m.content ?? '',
      meta: {
        platform: 'discord',
        messageId: m.id ?? null,
        guildId,
        username: m.author?.username ?? null,
        isGroup: m.guild_id != null,
        mentionsBot: mentionsSelf(m),
        botId: selfId == null ? null : String(selfId),
        ...(attachments.length && m.id != null ? { link: messageLink(ch, String(m.id), guildId) } : {}),
      },
      ...(attachments.length ? { attachments } : {}),
      ...(replyTo ? { replyTo } : {}),
    };
  }

  async function rememberThread(id) {
    threads.delete(id); threads.add(id);
    while (threads.size > THREADS_KEEP) threads.delete(threads.values().next().value);
    try { await ctx.state.set(THREADS_STATE_KEY, [...threads]); } catch (err) { ctx.log('warn', `thread list not saved: ${err?.message || err}`); }
  }

  async function callback(i, body) {
    const res = await fetchFn(`${DISCORD_API}/interactions/${i.id}/${i.token}/callback`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) throw sendError(res.status === 429 ? 'rate-limit' : 'plugin', `interaction callback failed: HTTP ${res.status}`);
  }

  async function handleInteraction(raw) {
    const evt = toInteraction(raw);
    if (!evt) return;
    if (raw.member?.user?.bot || raw.user?.bot) return;
    if (!admits(evt.chatId, String(raw.channel?.parent_id || ''))) return;
    const cid = String(raw.data?.custom_id || '');
    const modal = raw.type === 3 && evt.kind === 'button' && parseCustomId(cid)?.opensModal
      ? (pendingModals.get(evt.ref) || fallbackModal(raw, cid)) : null;
    // Why: Until Discord has this answer it refuses our replies, and after 3 seconds the click has failed.
    await callback(raw, modal ? { type: 9, data: renderModal(evt.ref, modal) } : { type: 6 });
    if (modal) return;
    const now = Date.now();
    for (const [k, v] of tokens) if (now - v.at > TOKEN_TTL_MS) tokens.delete(k);
    tokens.set(evt.id, { appId: String(raw.application_id || ''), token: String(raw.token || ''), at: now });
    ctx.emitInteraction(evt);
  }

  return {
    async start() {
      try {
        const saved = await ctx.state.get(THREADS_STATE_KEY);
        if (Array.isArray(saved)) for (const id of saved.slice(-THREADS_KEEP)) if (typeof id === 'string' && id) threads.add(id);
      } catch {}
      let res;
      try {
        res = await fetchFn(`${DISCORD_API}/users/@me`, { headers: authHeaders, signal: ctx.shutdownSignal });
      } catch (err) {
        ctx.setStatus('disconnected', `network error: ${err?.message || err}`);
        throw err;
      }
      if (res.status === 401) {
        ctx.setStatus('disconnected', 'Discord rejected the bot token — check botToken');
        return { identity: null };
      }
      const me = await res.json().catch(() => ({}));
      if (!res.ok) {
        const detail = `GET /users/@me failed: HTTP ${res.status}`;
        ctx.setStatus('disconnected', detail);
        throw Object.assign(new Error(detail), { kind: res.status === 429 ? 'rate-limit' : 'network' });
      }
      selfId = me?.id ?? null;

      const gw = await fetchFn(`${DISCORD_API}/gateway/bot`, { headers: authHeaders, signal: ctx.shutdownSignal });
      const gwData = await gw.json().catch(() => ({}));
      if (!gw.ok || !gwData.url) {
        const detail = `GET /gateway/bot failed: HTTP ${gw.status}`;
        ctx.setStatus('disconnected', detail);
        throw Object.assign(new Error(detail), { kind: gw.status === 429 ? 'rate-limit' : 'network' });
      }
      if (gwData.session_start_limit?.remaining === 0) {
        const detail = `gateway session limit exhausted — resets in ${Math.ceil((gwData.session_start_limit.reset_after || 0) / 60000)}min`;
        ctx.setStatus('disconnected', detail);
        throw Object.assign(new Error(detail), { kind: 'rate-limit' });
      }

      gateway = createGatewayClient({
        token,
        gatewayUrl: gwData.url,
        WebSocketImpl,
        _sleep,
        log: (l, m) => ctx.log(l, m),
        onState: (state, detail) => ctx.setStatus(state, detail ?? null),
        onFatal: (detail, kind) => ctx.setStatus('disconnected', `[${kind}] ${detail}`),
        onInteraction: (raw) => { handleInteraction(raw).catch((err) => ctx.log('warn', `interaction failed: ${err?.message || err}`)); },
        onMessage: (m) => {
          if (!m || m.author?.bot || m.author?.id === selfId) return;
          const ch = String(m.channel_id);
          if (!admits(ch)) return;
          if (m.guild_id != null) rememberGuild(ch, String(m.guild_id));
          if (!m.content && !warnedEmptyContent) {
            warnedEmptyContent = true;
            ctx.log('warn', 'MESSAGE_CREATE with empty content — is the MESSAGE CONTENT INTENT toggle enabled in the Developer Portal?');
          }
          const read = isReply(m) && wantsContext(m) && m.referenced_message === undefined;
          const held = chains.get(ch);
          if (!read && !held) { ctx.emitMessage(toInbound(m)); return; }
          const run = (held || Promise.resolve())
            .then(async () => { ctx.emitMessage(toInbound(m, read ? await readReferenced(m) : null)); })
            .catch((err) => ctx.log('warn', `message not delivered: ${err?.message || err}`));
          chains.set(ch, run);
          run.finally(() => { if (chains.get(ch) === run) chains.delete(ch); });
        },
      });
      gateway.start();
      return { identity: me?.username ? `@${me.username}` : null };
    },

    async stop() {
      gateway?.stop();
      for (const ch of [...typingFor.keys()]) stopTyping(ch);
    },

    async typing(chatId, on) {
      const ch = String(chatId ?? '');
      if (!ID_RE.test(ch)) throw refusal(sendError('plugin', 'typing needs a channel id'));
      stopTyping(ch);
      if (!on) return { ok: true };
      const entry = { since: _now(), pauseUntil: 0, timer: null };
      typingFor.set(ch, entry);
      const refused = await typingBeat(ch, entry);
      if (refused) throw refused;
      if (typingFor.get(ch) === entry) {
        entry.timer = _timers.setInterval(() => {
          typingBeat(ch, entry).then((err) => { if (err) ctx.log('warn', `typing stopped: ${err.message}`); }, () => {});
        }, TYPING_REFRESH_MS);
        entry.timer?.unref?.();
      }
      return { ok: true };
    },

    async send(chatId, msg, options = {}) {
      const components = renderComponents(msg.controls);
      for (const c of msg.controls || []) if (c.kind === 'button' && c.modal) pendingModals.set(c.ref, c.modal);
      const text = renderToMarkdown(msg);
      const post = (url, method, body) => withRetryLadder(async () => {
        let res;
        try { res = await fetchFn(url, { method, headers: authHeaders, body: JSON.stringify(body) }); }
        catch (err) { throw sendError('network', err?.message || String(err)); }
        if (res.status === 429) { const d = await res.json().catch(() => ({})); return { retryAfterMs: Math.ceil((d.retry_after ?? 1) * 1000) }; }
        if (res.status === 401) throw sendError('auth', 'Discord rejected the bot token');
        if (res.status === 403) throw refusal(sendError('plugin', 'missing access: invite the bot with Send Messages, Send Messages in Threads and Create Public Threads in this channel'));
        if (res.status === 404) throw refusal(sendError('plugin', `channel or message not found (${chatId})`));
        if (res.status >= 500) throw sendError('network', `Discord is unavailable (HTTP ${res.status})`);
        if (!res.ok) {
          const d = await res.json().catch(() => ({}));
          const e = sendError('plugin', `send failed: ${d.message || `HTTP ${res.status}`}`);
          throw res.status === 400 ? refusal(e) : e;
        }
        return { data: await res.json().catch(() => ({})) };
      }, _sleep);
      if (options.edit) {
        const out = await post(`${DISCORD_API}/channels/${chatId}/messages/${options.edit.messageId}`, 'PATCH',
          { content: splitText(text, MAX_MESSAGE_CHARS)[0], components, allowed_mentions: { parse: [] } });
        return { ok: true, messageIds: [String(out?.data?.id || options.edit.messageId)] };
      }
      let target = chatId;
      let threadId = null;
      if (options.thread) {
        const t = await post(`${DISCORD_API}/channels/${chatId}/messages/${options.thread.fromMessageId}/threads`, 'POST',
          { name: options.thread.name, auto_archive_duration: 1440 });
        threadId = String(t?.data?.id || '');
        if (!threadId) throw sendError('plugin', 'thread creation returned no id');
        // Why: Save it before the first post: an answer that comes at once in an unknown thread is dropped.
        await rememberThread(threadId);
        target = threadId;
      }
      const chunks = splitText(text, MAX_MESSAGE_CHARS);
      const messageIds = [];
      for (let k = 0; k < chunks.length; k++) {
        const last = k === chunks.length - 1;
        const out = await post(`${DISCORD_API}/channels/${target}/messages`, 'POST',
          { content: chunks[k], ...(last && components.length ? { components } : {}), allowed_mentions: { parse: [] } });
        messageIds.push(String(out?.data?.id || ''));
      }
      return { ok: true, chunks: chunks.length, messageIds, ...(threadId ? { threadId } : {}) };
    },

    async replyInteraction(interactionId, text) {
      const t = tokens.get(interactionId);
      if (!t || Date.now() - t.at > TOKEN_TTL_MS) throw sendError('plugin', 'interaction expired');
      const res = await fetchFn(`${DISCORD_API}/webhooks/${t.appId}/${t.token}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: String(text).slice(0, MAX_MESSAGE_CHARS), flags: 64, allowed_mentions: { parse: [] } }) });
      if (!res.ok) throw sendError(res.status === 429 ? 'rate-limit' : 'plugin', `interaction reply failed: HTTP ${res.status}`);
      return { ok: true };
    },

    async react(chatId, messageId, emoji, on) {
      const url = `${DISCORD_API}/channels/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/reactions/${encodeURIComponent(emoji)}/@me`;
      await withRetryLadder(async () => {
        let res;
        try { res = await fetchFn(url, { method: on ? 'PUT' : 'DELETE', headers: authHeaders, signal: AbortSignal.timeout(REACT_TIMEOUT_MS) }); }
        catch (err) { throw sendError('network', err?.message || String(err)); }
        if (res.status === 429) {
          const d = await res.json().catch(() => ({}));
          const ms = Math.ceil((d.retry_after ?? 1) * 1000);
          if (ms > REACT_MAX_WAIT_MS) throw sendError('rate-limit', `Discord rate limit: retry in ${ms} ms`, ms);
          return { retryAfterMs: ms };
        }
        if (res.status === 401) throw sendError('auth', 'Discord rejected the bot token');
        if (res.status === 403) throw refusal(sendError('plugin', 'missing access: invite the bot with Add Reactions and Read Message History in this channel'));
        if (res.status === 404) throw refusal(sendError('plugin', `message not found (${messageId})`));
        if (res.status >= 500) throw sendError('network', `Discord is unavailable (HTTP ${res.status})`);
        if (!res.ok) {
          const d = await res.json().catch(() => ({}));
          const e = sendError('plugin', `reaction failed: ${d.message || `HTTP ${res.status}`}`);
          throw res.status === 400 ? refusal(e) : e;
        }
        return undefined;
      }, _sleep);
      return { ok: true };
    },

    async history(chatId, before, limit) {
      const ch = String(chatId ?? '');
      const from = String(before ?? '');
      if (!ID_RE.test(ch) || !ID_RE.test(from) || !guilds.has(ch) || !admits(ch)) {
        throw refusal(sendError('plugin', 'history is read only in an allowed server channel'));
      }
      const n = Math.max(1, Math.min(HISTORY_MAX, Math.trunc(Number(limit)) || 1));
      const url = `${DISCORD_API}/channels/${ch}/messages?before=${from}&limit=${n}`;
      const out = await withRetryLadder(async () => {
        let res;
        try { res = await fetchFn(url, { headers: authHeaders, signal: AbortSignal.timeout(CONTEXT_READ_TIMEOUT_MS) }); }
        catch (err) { throw sendError('network', err?.message || String(err)); }
        if (res.status === 429) {
          const d = await res.json().catch(() => ({}));
          const ms = Math.ceil((d.retry_after ?? 1) * 1000);
          if (ms > HISTORY_MAX_WAIT_MS) throw sendError('rate-limit', `Discord rate limit: retry in ${ms} ms`, ms);
          return { retryAfterMs: ms };
        }
        if (res.status === 401) throw sendError('auth', 'Discord rejected the bot token');
        if (res.status === 403) throw refusal(sendError('plugin', 'missing access: the bot needs View Channel and Read Message History in this channel'));
        if (res.status === 404) throw refusal(sendError('plugin', `channel not found (${ch})`));
        if (res.status >= 500) throw sendError('network', `Discord is unavailable (HTTP ${res.status})`);
        if (!res.ok) throw sendError('plugin', `history read failed: HTTP ${res.status}`);
        return { data: await res.json().catch(() => []) };
      }, _sleep);
      const guildId = guilds.get(ch);
      const msgs = [];
      for (const m of (Array.isArray(out?.data) ? out.data : []).slice().reverse()) {
        if (!m || typeof m !== 'object' || (m.type !== 0 && m.type !== 19)) continue;
        if (m.author?.bot && String(m.author?.id) !== String(selfId)) continue;
        const q = toQuoted({ ...m, channel_id: m.channel_id ?? ch }, { selfId, guildId });
        if (q) msgs.push(q);
      }
      while (msgs.length && Buffer.byteLength(JSON.stringify(msgs), 'utf8') > HISTORY_FRAME_BUDGET) msgs.shift();
      return msgs;
    },
  };
}

export function createChannelWorker(ctx) {
  return createDiscordWorker(ctx);
}

export async function validateConfig(config, { fetchFn = globalThis.fetch } = {}) {
  const token = String(config?.botToken || '');
  if (!token) return { ok: false, errors: [{ field: 'botToken', message: 'botToken is required' }] };
  const headers = { Authorization: `Bot ${token}` };
  try {
    const me = await fetchFn(`${DISCORD_API}/users/@me`, { headers });
    if (me.status === 401) return { ok: false, errors: [{ field: 'botToken', message: 'Discord rejected the token (401)' }] };
    const meData = await me.json().catch(() => ({}));
    if (!me.ok) return { ok: false, errors: [{ field: null, message: `GET /users/@me failed: HTTP ${me.status}` }] };
    const gw = await fetchFn(`${DISCORD_API}/gateway/bot`, { headers });
    if (!gw.ok) return { ok: false, errors: [{ field: null, message: `GET /gateway/bot failed: HTTP ${gw.status}` }] };
    return { ok: true, identity: meData.username ? `@${meData.username}` : null };
  } catch (err) {
    return { ok: false, errors: [{ field: null, message: `network error: ${err?.message || err}` }] };
  }
}
