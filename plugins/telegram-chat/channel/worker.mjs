import { createHash } from 'node:crypto';
import { renderSegments, TELEGRAM_HTML_STYLE, escapeHtml } from '../lib/segments.mjs';
import { splitText, sendError, withRetryLadder } from '../lib/send-util.mjs';
import { createFileRefs, readCapped, releaseBody, tooBigError } from '../lib/file-refs.mjs';

const TELEGRAM_API = 'https://api.telegram.org';
const LONG_POLL_TIMEOUT_SEC = 25;
const MAX_MESSAGE_CHARS = 4096;
const STALE_AFTER_MS = (LONG_POLL_TIMEOUT_SEC * 2 + 20) * 1000;
// Why: After a week without updates Telegram picks new ids at random: an old cursor would discard them.
const CURSOR_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
const ALLOWED_UPDATES = encodeURIComponent(JSON.stringify(['message', 'channel_post', 'callback_query']));

const refusal = (err) => Object.assign(err, { permanent: true });

// Why: Telegram flags these senders as bots, but anonymous admins and channel posts come through them.
const STAND_IN_SENDERS = new Set([1087968824, 136817688]);

export const REACTION_FOR = Object.freeze({ '⏳': '👀', '✅': '👌', '❌': '👎', '⏹': '🙈' });
const REACT_TIMEOUT_MS = 10 * 1000;
const REACT_MAX_WAIT_MS = 5 * 1000;
// Why: After 15 s the host gives up and binds nothing: a later success leaves a dead topic.
const START_WAIT_BUDGET_MS = 10 * 1000;
const QUOTE_TEXT_MAX = 4000;
const QUOTE_AUTHOR_MAX = 100;
const ATTACHMENTS_MAX = 10;
const ALBUM_WAIT_MS = 1000;
const ALBUM_KEEP = 50;
const TG_DOWNLOAD_MAX = 20 * 1024 * 1024;
const FILE_PATH_RE = /^[A-Za-z0-9_./-]{1,256}$/;
const TYPING_REFRESH_MS = 4 * 1000;
const TYPING_MAX_MS = 30 * 60 * 1000;
// Why: Every 429 wait of an edit must share this budget: past the host's 15 s the reply is posted twice.
const EDIT_WAIT_BUDGET_MS = 10 * 1000;

export const CALLBACK_ACK_MS = 2000;
const TOAST_MAX = 200;
export const SELECT_PAGE = 8;
// Why: Telegram refuses a button whose callback_data is over 64 bytes.
const INLINE_REF_MAX = 56;
const PROMPT_TTL_MS = 24 * 60 * 60 * 1000;
const STALE_TEXT = 'This control is no longer valid. Use the newest message.';
const MODAL_FIELD_ID_RE = /^[a-z][a-z0-9_]{0,31}$/;
const KEEP = { topics: 500, chains: 2000, prompts: 200, selects: 100, aliases: 500, keyboards: 300, modals: 300, inbound: 500, pending: 500, reactions: 2000 };
const STATE_KEYS = { topics: 'freeformTopics', chains: 'freeformChains', prompts: 'freeformPrompts', selects: 'controlSelects', aliases: 'controlAliases' };

class Recent extends Map {
  constructor(max) { super(); this.max = max; }
  set(key, value) {
    super.delete(key);
    super.set(key, value);
    while (this.size > this.max) super.delete(this.keys().next().value);
    return this;
  }
}

export function renderToHtml(msg) {
  return renderSegments(msg, TELEGRAM_HTML_STYLE);
}

export function htmlToPlain(html) {
  return String(html)
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
}

export const messageKey = (chat, id) => `${chat}:${id}`;
export const topicSurface = (chat, topic) => `${chat}:t${topic}`;
export const chainSurface = (chat, anchor) => `${chat}:r${anchor}`;

export function parseSurface(chatId) {
  const m = /^(-?\d{1,20})(?::([tr])(\d{1,12}))?$/.exec(String(chatId ?? ''));
  if (!m) return null;
  return { chat: m[1], topic: m[2] === 't' ? Number(m[3]) : null, anchor: m[2] === 'r' ? Number(m[3]) : null };
}

export function parseMessageKey(key, chatId = '') {
  const s = String(key ?? '');
  const m = /^(-?\d{1,20}):(\d{1,12})$/.exec(s);
  if (m) return { chat: m[1], id: Number(m[2]) };
  const surface = parseSurface(chatId);
  return /^\d{1,12}$/.test(s) && surface ? { chat: surface.chat, id: Number(s) } : null;
}

const REF_PART_RE = /^(?:[A-Za-z0-9_-]{16,64}|~[A-Za-z0-9_-]{20})$/;
const CALLBACK_KIND = { b: 'button', m: 'modal', s: 'select', p: 'page' };

export function parseCallbackData(data) {
  const m = /^([bmsp]):([^:]{1,64})(?::(\d{1,3}))?$/.exec(String(data ?? ''));
  if (!m || !REF_PART_RE.test(m[2])) return null;
  const kind = CALLBACK_KIND[m[1]];
  const numbered = kind === 'select' || kind === 'page';
  if (numbered !== (m[3] !== undefined)) return null;
  const n = numbered ? Number(m[3]) : null;
  return { kind, ref: m[2], ...(kind === 'select' ? { index: n } : {}), ...(kind === 'page' ? { page: n } : {}) };
}

export function renderKeyboard(controls, { pages = {}, alias = (r) => r } = {}) {
  if (!Array.isArray(controls) || !controls.length) return [];
  const rows = [];
  let row = [];
  const flush = () => { if (row.length) { rows.push(row); row = []; } };
  const push = (b) => { row.push(b); if (row.length === 2) flush(); };
  for (const c of controls) {
    if (c.kind === 'select') {
      flush();
      const a = alias(c.ref);
      const last = Math.max(0, Math.ceil(c.options.length / SELECT_PAGE) - 1);
      const page = Math.min(Math.max(0, Number(pages[c.ref]) || 0), last);
      c.options.slice(page * SELECT_PAGE, (page + 1) * SELECT_PAGE)
        .forEach((o, k) => push({ text: o.label, callback_data: `s:${a}:${page * SELECT_PAGE + k}` }));
      flush();
      if (last > 0) {
        if (page > 0) push({ text: '◀ Back', callback_data: `p:${a}:${page - 1}` });
        if (page < last) push({ text: 'More ▶', callback_data: `p:${a}:${page + 1}` });
        flush();
      }
      continue;
    }
    if (c.kind === 'link') push({ text: c.label, url: c.url });
    else push({ text: c.label, callback_data: `${c.modal ? 'm' : 'b'}:${alias(c.ref)}` });
  }
  flush();
  return rows;
}

// Why: Telegram refuses a whole keyboard for one address it will not open, such as localhost.
function withoutUrlButtons(rows) {
  return rows.map((r) => r.filter((b) => !b.url)).filter((r) => r.length);
}

export function ownMentions(m, { username, id }) {
  const t = typeof m?.text === 'string' ? m.text : typeof m?.caption === 'string' ? m.caption : '';
  const ents = Array.isArray(m?.entities) ? m.entities : Array.isArray(m?.caption_entities) ? m.caption_entities : [];
  const me = username ? `@${String(username).toLowerCase()}` : null;
  return ents.filter((e) => e && Number.isInteger(e.offset) && Number.isInteger(e.length)
    && ((e.type === 'mention' && me !== null && t.slice(e.offset, e.offset + e.length).toLowerCase() === me)
      || (e.type === 'text_mention' && id != null && String(e.user?.id) === String(id))));
}

export const dateIso = (d) => (Number.isInteger(d) && d > 0 ? new Date(d * 1000).toISOString() : null);

export function messageLink(chat, messageId) {
  if (!chat || !Number.isInteger(messageId) || (chat.type !== 'supergroup' && chat.type !== 'channel')) return null;
  if (typeof chat.username === 'string' && /^[A-Za-z0-9_]{4,32}$/.test(chat.username)) return `https://t.me/${chat.username}/${messageId}`;
  const id = String(chat.id);
  return /^-100\d{1,16}$/.test(id) ? `https://t.me/c/${id.slice(4)}/${messageId}` : null;
}

export function authorOf(from, botId) {
  const name = [from?.first_name, from?.last_name].filter((x) => typeof x === 'string' && x).join(' ')
    || (typeof from?.username === 'string' && from.username ? `@${from.username}` : '') || 'unknown';
  const own = botId != null && from != null && String(from.id) === String(botId);
  return `${name.slice(0, QUOTE_AUTHOR_MAX - 11)}${own ? ' (this bot)' : from?.is_bot === true ? ' (bot)' : ''}`;
}

const cutEntities = (text, ents) => [...ents].sort((a, b) => b.offset - a.offset)
  .reduce((s, e) => s.slice(0, e.offset) + s.slice(e.offset + e.length), text).trim();

export function createTelegramWorker(ctx, {
  fetchFn = globalThis.fetch,
  _sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
  setTimer = (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; },
  clearTimer = (t) => clearTimeout(t),
  callbackAckMs = CALLBACK_ACK_MS,
  _timers = { setInterval: (fn, ms) => setInterval(fn, ms), clearInterval: (t) => clearInterval(t) },
} = {}) {
  const token = String(ctx.config.botToken || '');
  const endpoint = (method) => `${TELEGRAM_API}/bot${token}/${method}`;
  let running = false;
  let botUsername = null;
  let botId = null;
  let lastPollOk = null;
  let staleTimer = null;
  let announced = 'connecting';
  let announcedDetail = null;

  const topics = new Recent(KEEP.topics);
  const chains = new Recent(KEEP.chains);
  const prompts = new Recent(KEEP.prompts);
  const selects = new Recent(KEEP.selects);
  const aliases = new Recent(KEEP.aliases);
  const stores = { topics, chains, prompts, selects, aliases };
  const dirty = new Set();
  const tails = new Map();
  const keyboards = new Recent(KEEP.keyboards);
  const modals = new Recent(KEEP.modals);
  const inbound = new Recent(KEEP.inbound);
  const pending = new Recent(KEEP.pending);
  const reactions = new Recent(KEEP.reactions);

  const fileRefs = createFileRefs({ now });
  const typingFor = new Map();
  const albums = new Map();

  function filesOf(m) {
    const out = [];
    const photo = Array.isArray(m?.photo) ? m.photo.filter((p) => p && typeof p.file_id === 'string') : [];
    if (photo.length) {
      const sizes = photo.map((p) => ({ fileId: p.file_id, size: Number.isSafeInteger(p.file_size) ? p.file_size : 0 })).sort((a, b) => a.size - b.size);
      const shown = sizes.filter((s) => s.size <= TG_DOWNLOAD_MAX).at(-1) ?? sizes[0];
      out.push({ name: `photo-${m.message_id}.jpg`, contentType: 'image/jpeg', size: shown.size, ref: fileRefs.put({ sizes }) });
    }
    const d = m?.document;
    if (d && typeof d.file_id === 'string') {
      const name = String(d.file_name || `file-${m.message_id}`).slice(0, 255) || 'file';
      const size = Number.isSafeInteger(d.file_size) && d.file_size >= 0 ? d.file_size : 0;
      const contentType = typeof d.mime_type === 'string' && d.mime_type ? d.mime_type.slice(0, 128) : null;
      out.push(size > TG_DOWNLOAD_MAX
        ? { name, contentType, size, unavailable: 'over the 20 MB the Telegram Bot API lets a bot download' }
        : { name, contentType, size, ref: fileRefs.put({ sizes: [{ fileId: d.file_id, size }] }) });
    }
    return out.slice(0, ATTACHMENTS_MAX);
  }

  function quotedReply(m, surface, isPrivate) {
    const r = m.reply_to_message;
    if (!r || typeof r !== 'object' || !Number.isInteger(r.message_id)) return null;
    if (r.forum_topic_created || (m.is_topic_message === true && r.message_id === m.message_thread_id)) return null;
    const own = botId != null && String(r.from?.id) === String(botId);
    if (own && (isPrivate || surface !== String(m.chat.id))) return null;
    const at = dateIso(r.date);
    if (!at) return null;
    const text = typeof r.text === 'string' ? r.text : typeof r.caption === 'string' ? r.caption : '';
    const attachments = filesOf(r);
    return { author: authorOf(r.from, botId), text: text.slice(0, QUOTE_TEXT_MAX), at,
      link: messageLink(r.chat ?? m.chat, r.message_id), ...(attachments.length ? { attachments } : {}) };
  }

  function stopTyping(s, entry = typingFor.get(s)) {
    if (!entry || typingFor.get(s) !== entry) return;
    typingFor.delete(s);
    if (entry.timer != null) _timers.clearInterval(entry.timer);
  }

  async function typingBeat(s, entry) {
    if (typingFor.get(s) !== entry) return null;
    if (now() - entry.since > TYPING_MAX_MS) { stopTyping(s, entry); return null; }
    if (now() < entry.pauseUntil) return null;
    const p = parseSurface(s);
    try {
      await call('sendChatAction', { chat_id: p.chat, action: 'typing', ...(p.topic != null ? { message_thread_id: p.topic } : {}) },
        { maxWaitMs: 0, timeoutMs: REACT_TIMEOUT_MS });
      return null;
    } catch (err) {
      if (err.kind === 'rate-limit') { entry.pauseUntil = now() + (Number.isFinite(err.retryAfterMs) ? err.retryAfterMs : 1000); return null; }
      if (err.kind === 'auth') { stopTyping(s, entry); return err; }
      if ([400, 403, 404].includes(err.status)) { stopTyping(s, entry); return refusal(sendError('plugin', `typing refused: ${err.description}`)); }
      return null;
    }
  }

  const setStatus = (state, detail) => {
    const d = detail ?? null;
    if (announced === state && announcedDetail === d) return;
    announced = state;
    announcedDetail = d;
    ctx.setStatus(state, d);
  };

  async function loadState() {
    for (const [name, map] of Object.entries(stores)) {
      try {
        const saved = await ctx.state.get(STATE_KEYS[name]);
        if (Array.isArray(saved)) for (const e of saved) if (Array.isArray(e) && e.length === 2 && typeof e[0] === 'string') map.set(e[0], e[1]);
      } catch {}
    }
  }
  async function flushState() {
    for (const name of [...dirty]) {
      dirty.delete(name);
      try { await ctx.state.set(STATE_KEYS[name], [...stores[name]]); }
      catch (err) { ctx.log('warn', `${STATE_KEYS[name]} not saved: ${err?.message || err}`); }
    }
  }
  const mark = (name) => dirty.add(name);

  function aliasFor(ref) {
    if (ref.length <= INLINE_REF_MAX) return ref;
    const a = `~${createHash('sha256').update(ref).digest('base64url').slice(0, 20)}`;
    if (aliases.get(a) !== ref) { aliases.set(a, ref); mark('aliases'); }
    return a;
  }
  const resolveRef = (r) => (r.startsWith('~') ? (aliases.get(r) ?? null) : r);

  async function call(method, body, { maxWaitMs = Infinity, timeoutMs = 0, budget = null } = {}) {
    const out = await withRetryLadder(async () => {
      let res;
      try {
        res = await fetchFn(endpoint(method), {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
          ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
        });
      } catch (err) {
        throw sendError('network', err?.message || String(err));
      }
      const data = await res.json().catch(() => ({}));
      if (res.status === 429) {
        const ms = Math.ceil((data.parameters?.retry_after ?? 1) * 1000);
        if (ms > maxWaitMs || (budget && ms > budget.left)) throw sendError('rate-limit', `Telegram rate limit: retry in ${ms} ms`, ms);
        if (budget) budget.left -= ms;
        return { retryAfterMs: ms };
      }
      if (res.status === 401) throw sendError('auth', 'auth failed — check botToken');
      if (res.status >= 500) throw sendError('network', `Telegram is unavailable (HTTP ${res.status})`);
      if (!res.ok || data.ok === false) {
        const description = String(data.description || `HTTP ${res.status}`);
        throw Object.assign(sendError('plugin', `${method} failed: ${description}`), { status: res.status, description });
      }
      return { result: data.result };
    }, _sleep);
    return out.result;
  }

  async function deliver(method, body, { budget = null } = {}) {
    let b = body;
    for (let fixes = 0; ; fixes++) {
      try {
        return await call(method, b, { budget });
      } catch (err) {
        if (![400, 403, 404].includes(err.status)) throw err;
        const why = String(err.description || '');
        const kb = b.reply_markup?.inline_keyboard;
        if (fixes < 2 && b.parse_mode && /can't parse entities/i.test(why)) {
          const { parse_mode: _html, ...rest } = b;
          b = { ...rest, text: htmlToPlain(b.text) };
          continue;
        }
        if (fixes < 2 && Array.isArray(kb) && kb.some((r) => r.some((x) => x.url)) && /BUTTON_URL_INVALID|wrong http url/i.test(why)) {
          ctx.log('warn', 'Telegram refused the Open in worca buttons (is "Worca address for links" an address Telegram opens?): sent without them');
          const rows = withoutUrlButtons(kb);
          const { reply_markup: _kb, ...rest } = b;
          b = rows.length || method !== 'sendMessage' ? { ...rest, reply_markup: { inline_keyboard: rows } } : rest;
          continue;
        }
        if (err.status === 403 && method === 'sendMessage') throw refusal(sendError('plugin', 'bot is blocked by this chat or was never started — open the chat and /start it'));
        throw refusal(err);
      }
    }
  }

  async function answerCallback(id, text = '') {
    try {
      await call('answerCallbackQuery', { callback_query_id: id, ...(text ? { text: text.slice(0, TOAST_MAX) } : {}) },
        { maxWaitMs: REACT_MAX_WAIT_MS, timeoutMs: REACT_TIMEOUT_MS });
      return true;
    } catch (err) {
      ctx.log('warn', `answerCallbackQuery failed: ${err?.message || err}`);
      return false;
    }
  }

  function render(msg) {
    const controls = Array.isArray(msg.controls) ? msg.controls : [];
    for (const c of controls) {
      if (c.kind === 'select') { selects.set(c.ref, c.options.map((o) => o.value)); mark('selects'); }
      if (c.kind === 'button' && c.modal) modals.set(c.ref, c.modal);
    }
    const keyboard = renderKeyboard(controls, { alias: aliasFor });
    const hint = controls.find((c) => c.kind === 'select' && c.placeholder)?.placeholder;
    return { html: renderToHtml(msg) + (hint ? `\n\n<i>${escapeHtml(hint)}</i>` : ''), keyboard, controls };
  }

  async function post(surfaceId, msg, { replyTo = null, budget = null } = {}) {
    const { html, keyboard, controls } = render(msg);
    return postChunks(surfaceId, splitText(html, MAX_MESSAGE_CHARS), { keyboard, controls, replyTo, budget });
  }

  async function postChunks(surfaceId, chunks, { keyboard, controls, replyTo = null, budget = null }) {
    const s = parseSurface(surfaceId);
    if (!s) throw refusal(sendError('plugin', `not a Telegram chat id: ${surfaceId}`));
    const messageIds = [];
    for (let k = 0; k < chunks.length; k++) {
      const last = k === chunks.length - 1;
      const to = replyTo ?? (s.anchor != null ? (tails.get(surfaceId) ?? s.anchor) : null);
      const r = await deliver('sendMessage', {
        chat_id: s.chat, text: chunks[k], parse_mode: 'HTML',
        ...(s.topic != null ? { message_thread_id: s.topic } : {}),
        ...(to != null ? { reply_parameters: { message_id: to, allow_sending_without_reply: true } } : {}),
        ...(last && keyboard.length ? { reply_markup: { inline_keyboard: keyboard } } : {}),
      }, { budget });
      const id = r?.message_id;
      const key = Number.isInteger(id) ? messageKey(s.chat, id) : '';
      messageIds.push(key);
      if (key && s.anchor != null) { chains.set(key, surfaceId); tails.set(surfaceId, id); mark('chains'); }
      if (key && last && controls.length) keyboards.set(key, { controls, pages: {} });
    }
    return { ok: true, chunks: chunks.length, messageIds };
  }

  async function edit(chatId, messageId, msg) {
    const k = parseMessageKey(messageId, chatId);
    if (!k) throw refusal(sendError('plugin', `message not found (${messageId})`));
    const key = messageKey(k.chat, k.id);
    const { html, keyboard, controls } = render(msg);
    const chunks = splitText(html, MAX_MESSAGE_CHARS);
    const single = chunks.length === 1;
    const budget = { left: EDIT_WAIT_BUDGET_MS };
    try {
      await deliver('editMessageText', { chat_id: k.chat, message_id: k.id, text: chunks[0],
        parse_mode: 'HTML', reply_markup: { inline_keyboard: single ? keyboard : [] } }, { budget });
    } catch (err) {
      const why = String(err.description || err.message || '');
      if (/message to edit not found|message not found|MESSAGE_ID_INVALID/i.test(why)) throw refusal(sendError('plugin', `message not found (${messageId})`));
      if (!/message is not modified/i.test(why)) throw err;
    }
    if (single && controls.length) keyboards.set(key, { controls, pages: {} }); else keyboards.delete(key);
    if (single) return { ok: true, messageIds: [key] };
    const rest = await postChunks(chatId, chunks.slice(1), { keyboard, controls, budget });
    return { ok: true, messageIds: [key, ...rest.messageIds] };
  }

  async function openSurface(chatId, msg, thread) {
    const s = parseSurface(chatId);
    const from = parseMessageKey(thread.fromMessageId, chatId);
    if (!s || s.topic != null || s.anchor != null || !from || from.chat !== s.chat) {
      throw refusal(sendError('plugin', `cannot start a conversation from ${thread.fromMessageId} in ${chatId}`));
    }
    const budget = { left: START_WAIT_BUDGET_MS };
    if (!s.chat.startsWith('-')) {
      const r = await post(s.chat, msg, { replyTo: from.id, budget });
      return { ...r, threadId: s.chat };
    }
    const origin = inbound.get(messageKey(s.chat, from.id));
    if (!origin) throw refusal(sendError('plugin', 'the plugin restarted and no longer knows where this conversation starts: mention the bot again'));
    if (origin.forum) {
      let topic = origin.topic;
      const created = topic == null;
      if (created) {
        let t;
        try {
          t = await call('createForumTopic', { chat_id: s.chat, name: String(thread.name).slice(0, 128) }, { budget });
        } catch (err) {
          if ([400, 403].includes(err.status)) throw refusal(sendError('plugin', `cannot open a topic: make the bot an admin with the Manage topics right (${err.description})`));
          throw err;
        }
        topic = t?.message_thread_id;
        if (!Number.isInteger(topic)) throw sendError('plugin', 'createForumTopic returned no topic');
      }
      const surface = topicSurface(s.chat, topic);
      const wasBound = topics.has(surface);
      // Why: Bind before the first post: an answer can come at once and would miss the conversation.
      topics.set(surface, 1);
      mark('topics');
      await flushState();
      let r;
      try {
        r = await post(surface, msg, created ? { budget } : { replyTo: from.id, budget });
      } catch (err) {
        if (!wasBound) { topics.delete(surface); mark('topics'); await flushState(); }
        throw err;
      }
      if (created) await pointToTopic(s.chat, from.id, topic, thread.name, budget);
      return { ...r, threadId: surface };
    }
    const r = await post(s.chat, msg, { replyTo: from.id, budget });
    const keys = r.messageIds.filter(Boolean);
    const head = keys.length ? parseMessageKey(keys[0]) : null;
    if (!head) throw sendError('plugin', 'sendMessage returned no message id');
    const surface = chainSurface(s.chat, head.id);
    for (const key of [messageKey(s.chat, from.id), ...keys]) chains.set(key, surface);
    tails.set(surface, parseMessageKey(keys.at(-1)).id);
    mark('chains');
    return { ...r, threadId: surface };
  }

  async function pointToTopic(chat, replyTo, topic, name, budget) {
    const link = /^-100\d+$/.test(chat) ? `https://t.me/c/${chat.slice(4)}/${topic}` : null;
    const label = escapeHtml(String(name).slice(0, 128));
    try {
      await deliver('sendMessage', { chat_id: chat, parse_mode: 'HTML',
        text: `Continuing in the topic ${link ? `<a href="${link}">${label}</a>` : `<b>${label}</b>`}.`,
        reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } }, { budget });
    } catch (err) {
      ctx.log('warn', `topic pointer not sent: ${err?.message || err}`);
    }
  }

  function surfaceOf(m) {
    const chat = String(m.chat.id);
    if (m.chat.type === 'private' || m.chat.type === 'channel') return chat;
    if (m.chat.is_forum === true) {
      const t = m.is_topic_message === true && Number.isInteger(m.message_thread_id) ? topicSurface(chat, m.message_thread_id) : null;
      return t && topics.has(t) ? t : chat;
    }
    const r = m.reply_to_message?.message_id;
    const chain = Number.isInteger(r) ? chains.get(messageKey(chat, r)) : undefined;
    if (!chain) return chat;
    if (Number.isInteger(m.message_id) && m.message_id > 0) {
      chains.set(messageKey(chat, m.message_id), chain);
      tails.set(chain, m.message_id);
      mark('chains');
    }
    return chain;
  }

  function surfaceOfOwn(msg) {
    const chat = String(msg.chat.id);
    if (msg.chat.type === 'private') return chat;
    const t = msg.is_topic_message === true && Number.isInteger(msg.message_thread_id) ? topicSurface(chat, msg.message_thread_id) : null;
    if (t && topics.has(t)) return t;
    return chains.get(messageKey(chat, msg.message_id)) || chat;
  }

  function takePromptAnswer(m, chat, text, userId) {
    const r = m.reply_to_message?.message_id;
    if (!Number.isInteger(r) || !text.trim() || text.startsWith('/')) return false;
    const key = messageKey(chat, r);
    const p = prompts.get(key);
    if (!p || p.userId !== userId) return false;
    prompts.delete(key);
    mark('prompts');
    if (now() - p.at > PROMPT_TTL_MS) return false;
    const id = `r${chat}_${m.message_id}`;
    pending.set(id, { cq: null, answered: true, timer: null, surface: p.surface, replyTo: m.message_id });
    ctx.emitInteraction({ id, chatId: p.surface, userId, ref: p.ref, kind: 'modal', fields: { [p.field]: text.slice(0, 4000) },
      meta: { platform: 'telegram', messageId: messageKey(chat, m.message_id), username: m.from?.username ?? null } });
    return true;
  }

  async function handleMessage(m) {
    if (m.from?.is_bot === true && !STAND_IN_SENDERS.has(m.from.id)) return;
    const chat = String(m.chat.id);
    const raw = typeof m.text === 'string' ? m.text : typeof m.caption === 'string' ? m.caption : '';
    const userId = String(m.from?.id ?? m.chat.id);
    if (takePromptAnswer(m, chat, raw, userId)) return;
    let text = raw;
    const cmdAt = /^(\/[A-Za-z0-9_-]+)@(\S+)([\s\S]*)$/.exec(raw);
    const mine = cmdAt ? [] : ownMentions(m, { username: botUsername, id: botId });
    if (cmdAt) {
      if (botUsername && cmdAt[2].toLowerCase() !== botUsername.toLowerCase()) return;
      text = cmdAt[1] + cmdAt[3];
    } else if (mine.length) {
      text = cutEntities(raw, mine);
    }
    const isPrivate = m.chat.type === 'private';
    const mentionsBot = m.chat.type !== 'channel' && (isPrivate || mine.length > 0);
    const id = Number.isInteger(m.message_id) && m.message_id > 0 ? messageKey(chat, m.message_id) : null;
    const surface = surfaceOf(m);
    if (id && mentionsBot && !isPrivate) {
      inbound.set(id, { forum: m.chat.is_forum === true,
        topic: m.is_topic_message === true && Number.isInteger(m.message_thread_id) ? m.message_thread_id : null });
    }
    const attachments = filesOf(m);
    const replyTo = quotedReply(m, surface, isPrivate);
    const link = attachments.length ? messageLink(m.chat, m.message_id) : null;
    const out = {
      chatId: surface,
      userId,
      text,
      meta: {
        platform: 'telegram',
        messageId: id,
        chatType: m.chat.type,
        chatTitle: m.chat.title ?? null,
        username: m.from?.username ?? null,
        isGroup: !isPrivate,
        mentionsBot,
        botId: botId == null ? null : String(botId),
        ...(link ? { link } : {}),
      },
      ...(attachments.length ? { attachments } : {}),
      ...(replyTo ? { replyTo } : {}),
    };
    const group = typeof m.media_group_id === 'string' && attachments.length ? `${chat}:${m.media_group_id}` : null;
    // Why: A waiting album must go out before this message, or the host sees them in the wrong order.
    for (const [key, a] of [...albums]) if (a.chat === chat && key !== group) flushAlbum(key);
    if (!group) { ctx.emitMessage(out); return; }
    holdAlbum(group, chat, out, raw.trim() !== '');
  }

  function holdAlbum(group, chat, out, captioned) {
    let a = albums.get(group);
    if (!a) {
      if (albums.size >= ALBUM_KEEP) flushAlbum(albums.keys().next().value);
      a = { chat, items: [], timer: null };
      albums.set(group, a);
    }
    a.items.push({ out, captioned });
    if (a.timer) clearTimer(a.timer);
    a.timer = null;
    if (a.items.length >= ATTACHMENTS_MAX) { flushAlbum(group); return; }
    a.timer = setTimer(() => flushAlbum(group), ALBUM_WAIT_MS);
  }

  function flushAlbum(group) {
    const a = albums.get(group);
    if (!a) return;
    albums.delete(group);
    if (a.timer) clearTimer(a.timer);
    const lead = (a.items.find((i) => i.captioned) ?? a.items[0]).out;
    const replyTo = lead.replyTo ?? a.items.find((i) => i.out.replyTo)?.out.replyTo;
    ctx.emitMessage({ ...lead, attachments: a.items.flatMap((i) => i.out.attachments || []).slice(0, ATTACHMENTS_MAX),
      ...(replyTo ? { replyTo } : {}) });
  }

  async function handleCallback(cq) {
    const id = String(cq.id || '');
    const parsed = parseCallbackData(cq.data);
    const msg = cq.message;
    if (!parsed || !msg?.chat || cq.from?.is_bot === true) { await answerCallback(id); return; }
    const ref = resolveRef(parsed.ref);
    if (!ref) { await answerCallback(id, STALE_TEXT); return; }
    const chat = String(msg.chat.id);
    const key = messageKey(chat, msg.message_id);
    if (parsed.kind === 'page') { await turnPage(id, chat, msg.message_id, key, ref, parsed.page); return; }
    const surface = surfaceOfOwn(msg);
    if (parsed.kind === 'modal') {
      await answerCallback(id);
      await askForText({ surface, ref, from: cq.from, replyTo: msg.message_id });
      return;
    }
    let values;
    if (parsed.kind === 'select') {
      const v = selects.get(ref)?.[parsed.index];
      if (typeof v !== 'string') { await answerCallback(id, STALE_TEXT); return; }
      values = [v];
    }
    const p = { cq: id, answered: false, timer: null, surface, replyTo: msg.message_id };
    p.timer = setTimer(() => { if (!p.answered) { p.answered = true; answerCallback(id); } }, callbackAckMs);
    pending.set(id, p);
    ctx.emitInteraction({ id, chatId: surface, userId: String(cq.from?.id ?? ''), ref, kind: parsed.kind, ...(values ? { values } : {}),
      meta: { platform: 'telegram', messageId: key, username: cq.from?.username ?? null } });
  }

  async function turnPage(id, chat, messageId, key, ref, page) {
    const kb = keyboards.get(key);
    if (!kb || !kb.controls.some((c) => c.kind === 'select' && c.ref === ref)) { await answerCallback(id, STALE_TEXT); return; }
    const pages = { ...kb.pages, [ref]: page };
    try {
      await deliver('editMessageReplyMarkup', { chat_id: chat, message_id: messageId,
        reply_markup: { inline_keyboard: renderKeyboard(kb.controls, { pages, alias: aliasFor }) } });
      keyboards.set(key, { controls: kb.controls, pages });
    } catch (err) {
      if (!/message is not modified/i.test(String(err?.description || err?.message || ''))) ctx.log('warn', `page turn failed: ${err?.message || err}`);
    }
    await answerCallback(id);
  }

  async function askForText({ surface, ref, from, replyTo }) {
    const s = parseSurface(surface);
    if (!s) return;
    const spec = modals.get(ref);
    const field = Array.isArray(spec?.fields) ? spec.fields[0] : null;
    const fieldId = typeof field?.id === 'string' && MODAL_FIELD_ID_RE.test(field.id) ? field.id : 'text';
    const label = String(field?.label || 'Your answer');
    const who = `<a href="tg://user?id=${encodeURIComponent(String(from?.id ?? ''))}">${escapeHtml(String(from?.first_name || from?.username || 'You'))}</a>`;
    const title = spec?.title ? `<b>${escapeHtml(String(spec.title))}</b>\n` : '';
    try {
      const r = await deliver('sendMessage', {
        chat_id: s.chat, parse_mode: 'HTML',
        text: `${title}${who}, reply to this message with your answer (${escapeHtml(label)}).`,
        ...(s.topic != null ? { message_thread_id: s.topic } : {}),
        reply_parameters: { message_id: replyTo, allow_sending_without_reply: true },
        reply_markup: { force_reply: true, selective: true, input_field_placeholder: label.slice(0, 64) },
      });
      if (!Number.isInteger(r?.message_id)) return;
      const key = messageKey(s.chat, r.message_id);
      prompts.set(key, { ref, userId: String(from?.id ?? ''), surface, field: fieldId, at: now() });
      mark('prompts');
      if (s.anchor != null) { chains.set(key, surface); tails.set(surface, r.message_id); mark('chains'); }
    } catch (err) {
      ctx.log('warn', `answer prompt not sent: ${err?.message || err}`);
    }
  }

  async function handleUpdate(update) {
    if (update.callback_query) { await handleCallback(update.callback_query); return; }
    const m = update.message ?? update.channel_post;
    if (m && m.chat) await handleMessage(m);
  }

  async function pollLoop() {
    let cursor = Number(await ctx.state.get('cursor')) || 0;
    let lastSeen = Number(await ctx.state.get('lastUpdateId')) || 0;
    const storedBot = await ctx.state.get('botId');
    let cursorAt = Number(await ctx.state.get('cursorAt')) || 0;
    const resetCursor = async (reason) => {
      ctx.log('info', `telegram cursor reset (${reason})`);
      cursor = 0;
      lastSeen = 0;
      await ctx.state.set('cursor', 0);
      await ctx.state.set('lastUpdateId', 0);
    };
    if (botId != null && storedBot != null && String(storedBot) !== String(botId)) {
      await resetCursor('bot token changed');
    }
    if (botId != null && String(storedBot) !== String(botId)) await ctx.state.set('botId', botId);
    let firstPoll = true;
    while (running) {
      try {
        if (cursor > 0 && cursorAt > 0 && now() - cursorAt > CURSOR_MAX_AGE_MS) {
          await resetCursor('idle for more than 7 days');
        }
        const pollTimeout = firstPoll ? 0 : LONG_POLL_TIMEOUT_SEC;
        const res = await fetchFn(`${endpoint('getUpdates')}?offset=${cursor}&timeout=${pollTimeout}&allowed_updates=${ALLOWED_UPDATES}`, {
          signal: ctx.shutdownSignal,
        });
        firstPoll = false;
        if (res.status === 429) {
          const data = await res.json().catch(() => ({}));
          await _sleep((data.parameters?.retry_after ?? 1) * 1000);
          continue;
        }
        if (res.status === 401 || res.status === 403) {
          setStatus('disconnected', `auth failed (HTTP ${res.status}) — check botToken`);
          return;
        }
        if (res.status === 409) {
          // Why: Never call deleteWebhook here: the webhook can belong to another installation that uses this bot.
          const data = await res.json().catch(() => ({}));
          setStatus('disconnected', `HTTP 409 — another client or a webhook is using this bot token; replies will not arrive until it stops${data.description ? ` (${data.description})` : ''}`);
          if (running) await _sleep(5000);
          continue;
        }
        if (!res.ok) {
          setStatus('disconnected', `HTTP ${res.status}`);
          if (running) await _sleep(5000);
          continue;
        }
        lastPollOk = now();
        setStatus('connected');
        const data = await res.json();
        if (data.ok && Array.isArray(data.result) && data.result.length > 0) {
          for (const update of data.result) {
            cursor = update.update_id + 1;
            if (update.update_id <= lastSeen) continue;
            lastSeen = update.update_id;
            try { await handleUpdate(update); }
            catch (err) { ctx.log('warn', `update ${update.update_id} not handled: ${err?.message || err}`); }
          }
          await flushState();
          await ctx.state.set('cursor', cursor);
          await ctx.state.set('lastUpdateId', lastSeen);
          cursorAt = now();
          await ctx.state.set('cursorAt', cursorAt);
        }
      } catch (err) {
        if (!running || ctx.shutdownSignal.aborted) return;
        setStatus('disconnected', err?.message || String(err));
        await _sleep(1000);
      }
    }
  }

  return {
    async start() {
      running = true;
      await loadState();
      const res = await fetchFn(endpoint('getMe'), { signal: ctx.shutdownSignal });
      if (res.status === 401) {
        setStatus('disconnected', 'auth failed — check botToken');
        return { identity: null };
      }
      const me = await res.json().catch(() => ({}));
      botUsername = me?.result?.username ?? null;
      botId = me?.result?.id ?? null;
      pollLoop().catch((err) => ctx.log('error', `poll loop died: ${err?.message || err}`));
      staleTimer = setInterval(() => {
        if (announced === 'connected' && lastPollOk && now() - lastPollOk > STALE_AFTER_MS) {
          setStatus('degraded', 'connection stale — no poll response');
        }
      }, 15000);
      return { identity: botUsername ? `@${botUsername}` : null };
    },

    async stop() {
      running = false;
      clearInterval(staleTimer);
      for (const p of pending.values()) if (p.timer) clearTimer(p.timer);
      for (const s of [...typingFor.keys()]) stopTyping(s);
      // Why: Flush, do not only clear the timers: the cursor is saved, so Telegram never sends these again.
      for (const key of [...albums.keys()]) flushAlbum(key);
    },

    async send(chatId, msg, options = {}) {
      const o = options || {};
      const r = o.edit ? await edit(chatId, o.edit.messageId, msg)
        : o.thread ? await openSurface(chatId, msg, o.thread)
          : await post(chatId, msg);
      await flushState();
      return r;
    },

    async replyInteraction(interactionId, text) {
      const p = pending.get(interactionId);
      if (!p) throw sendError('plugin', 'interaction expired');
      const t = String(text ?? '');
      if (!p.answered) {
        p.answered = true;
        clearTimer(p.timer);
        if (t.length <= TOAST_MAX && await answerCallback(p.cq, t)) return { ok: true };
        if (t.length > TOAST_MAX) await answerCallback(p.cq);
      }
      await post(p.surface, { title: null, severity: 'info', body: [{ kind: 'text', value: t }] }, { replyTo: p.replyTo });
      await flushState();
      return { ok: true };
    },

    async react(chatId, messageId, emoji, on) {
      const k = parseMessageKey(messageId, chatId);
      if (!k) throw refusal(sendError('plugin', `message not found (${messageId})`));
      const shown = REACTION_FOR[String(emoji).replace(/️/g, '')] ?? String(emoji);
      const key = messageKey(k.chat, k.id);
      if (!on && reactions.has(key) && reactions.get(key) !== shown) return { ok: true };
      try {
        await call('setMessageReaction', { chat_id: k.chat, message_id: k.id, reaction: on ? [{ type: 'emoji', emoji: shown }] : [] },
          { maxWaitMs: REACT_MAX_WAIT_MS, timeoutMs: REACT_TIMEOUT_MS });
      } catch (err) {
        if ([400, 403, 404].includes(err.status)) throw refusal(sendError('plugin', `reaction refused: ${err.description}`));
        throw err;
      }
      if (on) reactions.set(key, shown); else reactions.delete(key);
      return { ok: true };
    },

    async typing(chatId, on) {
      const s = String(chatId ?? '');
      if (!parseSurface(s)) throw refusal(sendError('plugin', `not a Telegram chat id: ${s}`));
      stopTyping(s);
      if (!on) return { ok: true };
      const entry = { since: now(), pauseUntil: 0, timer: null };
      typingFor.set(s, entry);
      const refused = await typingBeat(s, entry);
      if (refused) throw refused;
      if (typingFor.get(s) === entry) {
        entry.timer = _timers.setInterval(() => {
          typingBeat(s, entry).then((err) => { if (err) ctx.log('warn', `typing stopped: ${err.message}`); }, () => {});
        }, TYPING_REFRESH_MS);
        entry.timer?.unref?.();
      }
      return { ok: true };
    },

    // Why: The file URL holds the bot token: never put it, or a fetch error with it, in a message or log.
    async fetchFile(ref, { maxBytes, signal } = {}) {
      const e = fileRefs.get(ref);
      if (!e) throw refusal(sendError('plugin', 'file reference expired: send the file again'));
      const cap = Math.min(Number(maxBytes) || 0, TG_DOWNLOAD_MAX);
      const pick = e.sizes.filter((x) => x.size <= cap).at(-1);
      if (!pick) throw tooBigError(cap);
      let file;
      try { file = await call('getFile', { file_id: pick.fileId }, { maxWaitMs: 2000, timeoutMs: 10_000 }); }
      catch (err) {
        if (/file is too big/i.test(String(err.description || ''))) throw tooBigError(cap);
        if ([400, 403, 404].includes(err.status)) throw refusal(sendError('plugin', `file not available: ${err.description}`));
        throw err;
      }
      const path = String(file?.file_path || '');
      if (!FILE_PATH_RE.test(path) || path.split('/').includes('..')) throw refusal(sendError('plugin', 'Telegram answered no file path'));
      let res;
      try { res = await fetchFn(`${TELEGRAM_API}/file/bot${token}/${path}`, { redirect: 'error', ...(signal ? { signal } : {}) }); }
      catch { throw sendError('network', 'file download failed'); }
      if (res.status === 404) { releaseBody(res); throw refusal(sendError('plugin', 'file not found on Telegram')); }
      if (!res.ok) { releaseBody(res); throw sendError(res.status >= 500 ? 'network' : 'plugin', `file download failed (HTTP ${res.status})`); }
      const got = await readCapped(res, cap);
      if (got.tooBig) throw tooBigError(cap);
      return { data: got.buf, contentType: null };
    },
  };
}

export function createChannelWorker(ctx) {
  return createTelegramWorker(ctx);
}

export async function validateConfig(config, { fetchFn = globalThis.fetch } = {}) {
  const token = String(config?.botToken || '');
  if (!token) return { ok: false, errors: [{ field: 'botToken', message: 'botToken is required' }] };
  let res;
  try {
    res = await fetchFn(`${TELEGRAM_API}/bot${token}/getMe`);
  } catch (err) {
    return { ok: false, errors: [{ field: null, message: `network error: ${err?.message || err}` }] };
  }
  if (res.status === 401) return { ok: false, errors: [{ field: 'botToken', message: 'Telegram rejected the token (401)' }] };
  const me = await res.json().catch(() => ({}));
  if (!res.ok || !me.ok) return { ok: false, errors: [{ field: null, message: `getMe failed: HTTP ${res.status}` }] };
  return { ok: true, identity: me.result?.username ? `@${me.result.username}` : null };
}
