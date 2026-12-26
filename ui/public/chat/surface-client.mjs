// ui/public/chat/surface-client.mjs — the chat of a page that is not the Chat page (the Workflows dock, a Design): ONE
// thread at a time over the Ask panel's reducer (ask-model.mjs), with the send path, Stop, and the frames app.js fans out to
// it. What is the page's own comes in as options: which thread it is, how a new one is made, what a message carries. Its
// card answers stay with the page. No DOM.
import { failureText, lostAnswer, UNREACHABLE_DETAIL } from '../action-errors.mjs';
import { createThreadModel } from '../ask-model.mjs';
import { chatEngineOf, engineOfEntry } from '../ask-engine.mjs';
import { safeJson } from '../http.mjs';

/**
 * The files of a message just sent, as its bubble reads them. The server's rows carry the ids an image thumbnail is served
 * by; the files that went up stand in when the answer has no such list (an older server).
 */
export function echoAttachments(stored, files = []) {
  return Array.isArray(stored)
    ? stored.map((a) => ({ id: a.id, name: a.name, bytes: a.bytes, attKind: a.kind ?? 'text', mime: a.mime ?? null }))
    : files.map((f) => ({ name: f.name, bytes: f.bytes, attKind: f.attKind, mime: f.mime }));
}

/**
 * @param {{fetch: Function, sendWs?: Function, onChange?: (kind: 'structure'|'sending'|'frame') => void,
 *   initialThreadId?: string|null, isOwn: (thread: object) => boolean,
 *   createThread: (post: Function) => Promise<{thread: object}|{threadId: string}|{error: string}>,
 *   pickFirst?: boolean, loadError: string, extraBody?: (options: object) => object,
 *   onThread?: (id: string|null) => void}} o
 *   `isOwn` says whether a loaded thread is this page's: one that is not is dropped, as a deleted one. `createThread` makes
 *   the thread of a first message (`post(url, body)` gives `{ status, body }` and throws when the connection drops); a
 *   `threadId` is one that exists already, and is loaded. `pickFirst`: with no model to pick, no thread is made either.
 *   `loadError` is what a send says when the stored chat could not be read. `extraBody` gets `send`'s options and gives what
 *   a message carries beside its words, pick and files. `onThread` hears of each thread taken or dropped, before `onChange`.
 */
export function createSurfaceChatClient({ fetch: fetchFn, sendWs = () => {}, onChange = () => {}, initialThreadId = null, isOwn, createThread,
  pickFirst = false, loadError, extraBody = () => ({}), onThread = () => {} }) {
  let threadId = initialThreadId || null;
  let model = null;
  let catalog = null;
  let sending = false;
  let awaiting = null;                           // the assistant message a 202 promised, until its first frame lands
  let gen = 0;                                   // a newer load or a drop wins over a slower load
  let resyncing = null;                          // the reload a seq gap started: later frames wait for it

  const threadUrl = (id) => `/api/ask/threads/${encodeURIComponent(id)}`;
  async function post(url, body) {
    let res;
    try { res = await fetchFn(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); }
    catch (cause) { throw new Error(UNREACHABLE_DETAIL, { cause }); }
    return { status: res.status, body: await safeJson(res) };
  }

  /** Forgets the thread (it is gone, not this page's, or the person starts anew): the next send gets another one. */
  function drop() {
    gen += 1;
    threadId = null;
    model = null;
    awaiting = null;
    onThread(null);
    onChange('structure');
  }

  function take(id) {
    threadId = id;
    onThread(id);
  }

  async function load(id) {
    const my = ++gen;
    let res;
    try { res = await fetchFn(threadUrl(id)); } catch { return false; }
    if (my !== gen) return false;
    if (!res.ok) { if (res.status === 404) drop(); return false; }
    const snap = await safeJson(res);
    if (my !== gen) return false;
    if (!snap.thread || !isOwn(snap.thread)) { drop(); return false; }
    model = createThreadModel({ threadId: id });
    model.load(snap);
    // Why: Else a reply that ended while the socket was down leaves busy() true and blocks every send.
    awaiting = null;                             // the snapshot's inFlight speaks for any turn in progress
    if (snap.inFlight) sendWs({ type: 'subscribe', threadId: id });
    onChange('structure');
    return true;
  }

  async function defaultPick() {
    if (!catalog) {
      try { const r = await fetchFn('/api/ask/models'); catalog = r.ok ? await safeJson(r) : null; } catch { catalog = null; }
    }
    // The server locks a chat to the engine of its first reply ("this chat runs on Codex"): an existing thread keeps its
    // engine's default, for after the Ask engine changes, the Ask default would be refused on every message.
    const engine = model && model.thread() ? model.thread().engine : null;
    const own = engine && catalog && catalog.defaults ? catalog.defaults[engine] : null;
    const d = own || (catalog && catalog.default);
    return d && typeof d.model === 'string' && typeof d.effort === 'string' ? { model: d.model, effort: d.effort } : null;
  }

  /** A thread for a first message. Gives '' or why there is none. */
  async function makeThread() {
    const made = await createThread(post);
    if (made.thread) {
      take(made.thread.id);
      model = createThreadModel({ threadId });
      model.load({ thread: made.thread, messages: [], attachments: [], runLinks: [], inFlight: null });
      return '';
    }
    if (made.threadId) {
      take(made.threadId);
      return await load(threadId) ? '' : loadError;
    }
    return made.error;
  }

  return {
    threadId: () => threadId,
    model: () => model,
    // `awaiting` covers the gap between the 202 and the turn's first frame: a second Enter there would get a 409.
    busy: () => sending || Boolean(awaiting) || Boolean(model && model.live()),
    /** True once the thread is loaded; false with none, or when it is gone, unreadable or not this page's. */
    async open() {
      if (!threadId) return false;
      return model ? true : load(threadId);
    },
    /** The engine the next message runs on (Ask's pickerEngine): the chat's lock once it has a reply, else the engine of
     *  the default pick. null while the catalog cannot be read (the server still refuses). A stored chat loads first, as in
     *  send(): a page may start open() without waiting for it. */
    async engine() {
      if (threadId && !model) await load(threadId);
      const pick = await defaultPick();
      if (!pick) return null;
      const t = model && model.thread() ? model.thread() : null;
      const entry = catalog && Array.isArray(catalog.models) ? catalog.models.find((x) => x && x.id === pick.model) || null : null;
      return chatEngineOf(model ? model.messages() : [], pick.model, catalog, t && t.engine) || engineOfEntry(entry);
    },
    /** `options` reach `extraBody`; `attachments` are the pending files ({name, dataBase64, bytes, attKind, mime}), of which
     *  only name and base64 go up. Gives `{ ok: true }` or `{ ok: false, error }`. */
    async send(text, options = {}) {
      if (sending) return { ok: false, error: 'A message is already on its way.' };
      sending = true;
      onChange('sending');
      const { attachments = [] } = options;
      const noModel = { ok: false, error: 'No model is available for the chat.' };
      try {
        // A stored thread whose GET failed (offline at open) has no model yet. When it turns out to be gone, it is dropped
        // here and a new one is made below.
        if (threadId && !model) {
          await load(threadId);
          if (threadId && !model) return { ok: false, error: loadError };
        }
        let pick = pickFirst ? await defaultPick() : null;
        if (pickFirst && !pick) return noModel;
        const refused = threadId ? '' : await makeThread();
        if (refused) return { ok: false, error: refused };
        if (!pick) pick = await defaultPick();
        if (!pick) return noModel;
        const tid = threadId;
        const m = model;
        const files = (Array.isArray(attachments) ? attachments : []).filter((f) => f && typeof f.name === 'string' && typeof f.dataBase64 === 'string');
        const { status, body } = await post(`${threadUrl(tid)}/messages`, { text, model: pick.model, effort: pick.effort, ...extraBody(options),
          ...(files.length ? { attachments: files.map((f) => ({ name: f.name, dataBase64: f.dataBase64 })) } : {}) });
        if (status !== 202) return { ok: false, error: body.error || `HTTP ${status}` };
        // A drop or a reload while the POST was out: the message went to the thread it was sent to, and its rows arrive over
        // the socket. Never write it into the chat now showing.
        if (threadId !== tid || model !== m) return { ok: true };
        m.noteLocalUserMessage({ id: body.userMessageId, text, attachments: echoAttachments(body.attachments, files) });
        awaiting = body.assistantMessageId || null;
        sendWs({ type: 'subscribe', threadId: tid });
        return { ok: true };
      } catch (e) {
        return { ok: false, error: lostAnswer(e) ? `It may not have been sent. ${failureText(e)}` : failureText(e) };
      } finally {
        sending = false;
        onChange('structure');
      }
    },
    async stop() { if (threadId) { try { await post(`${threadUrl(threadId)}/stop`, {}); } catch { /* the turn ends anyway */ } } },
    drop,
    pushFrame(frame) {
      // Settings › "Delete all chat history" deletes these chats too: without the drop, every next message posts to a dead
      // thread and fails. A shared deployment's clear names the threads it removed.
      if (frame && frame.type === 'ask-history-cleared') {
        if (threadId && (!Array.isArray(frame.threadIds) || frame.threadIds.includes(threadId))) drop();
        return;
      }
      if (!model || !frame || frame.threadId !== threadId) return;
      const r = model.apply(frame);
      if (awaiting && frame.messageId === awaiting) awaiting = null;      // the turn is live: live() takes over busy()
      // Every frame after a gap gaps too, until the reload lands: ONE GET, not one per frame.
      if (r && r.gap) { if (!resyncing) resyncing = load(threadId).finally(() => { resyncing = null; }); return; }
      onChange('frame');
    },
    onHello() { if (threadId) void load(threadId); },
  };
}
