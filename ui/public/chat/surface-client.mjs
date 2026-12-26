import { failureText, lostAnswer, UNREACHABLE_DETAIL } from '../action-errors.mjs';
import { createThreadModel } from '../ask-model.mjs';
import { chatEngineOf, engineOfEntry } from '../ask-engine.mjs';
import { safeJson } from '../http.mjs';

export function echoAttachments(stored, files = []) {
  return Array.isArray(stored)
    ? stored.map((a) => ({ id: a.id, name: a.name, bytes: a.bytes, attKind: a.kind ?? 'text', mime: a.mime ?? null }))
    : files.map((f) => ({ name: f.name, bytes: f.bytes, attKind: f.attKind, mime: f.mime }));
}

export function createSurfaceChatClient({ fetch: fetchFn, sendWs = () => {}, onChange = () => {}, initialThreadId = null, isOwn, createThread,
  pickFirst = false, loadError, extraBody = () => ({}), onThread = () => {} }) {
  let threadId = initialThreadId || null;
  let model = null;
  let catalog = null;
  let sending = false;
  let awaiting = null;
  let gen = 0;
  let resyncing = null;

  const threadUrl = (id) => `/api/ask/threads/${encodeURIComponent(id)}`;
  async function post(url, body) {
    let res;
    try { res = await fetchFn(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); }
    catch (cause) { throw new Error(UNREACHABLE_DETAIL, { cause }); }
    return { status: res.status, body: await safeJson(res) };
  }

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
    awaiting = null;
    if (snap.inFlight) sendWs({ type: 'subscribe', threadId: id });
    onChange('structure');
    return true;
  }

  async function defaultPick() {
    if (!catalog) {
      try { const r = await fetchFn('/api/ask/models'); catalog = r.ok ? await safeJson(r) : null; } catch { catalog = null; }
    }
    const engine = model && model.thread() ? model.thread().engine : null;
    const own = engine && catalog && catalog.defaults ? catalog.defaults[engine] : null;
    const d = own || (catalog && catalog.default);
    return d && typeof d.model === 'string' && typeof d.effort === 'string' ? { model: d.model, effort: d.effort } : null;
  }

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
    busy: () => sending || Boolean(awaiting) || Boolean(model && model.live()),
    async open() {
      if (!threadId) return false;
      return model ? true : load(threadId);
    },
    async engine() {
      if (threadId && !model) await load(threadId);
      const pick = await defaultPick();
      if (!pick) return null;
      const t = model && model.thread() ? model.thread() : null;
      const entry = catalog && Array.isArray(catalog.models) ? catalog.models.find((x) => x && x.id === pick.model) || null : null;
      return chatEngineOf(model ? model.messages() : [], pick.model, catalog, t && t.engine) || engineOfEntry(entry);
    },
    async send(text, options = {}) {
      if (sending) return { ok: false, error: 'A message is already on its way.' };
      sending = true;
      onChange('sending');
      const { attachments = [] } = options;
      const noModel = { ok: false, error: 'No model is available for the chat.' };
      try {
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
    async stop() { if (threadId) { try { await post(`${threadUrl(threadId)}/stop`, {}); } catch {} } },
    drop,
    pushFrame(frame) {
      if (frame && frame.type === 'ask-history-cleared') {
        if (threadId && (!Array.isArray(frame.threadIds) || frame.threadIds.includes(threadId))) drop();
        return;
      }
      if (!model || !frame || frame.threadId !== threadId) return;
      const r = model.apply(frame);
      if (awaiting && frame.messageId === awaiting) awaiting = null;
      if (r && r.gap) { if (!resyncing) resyncing = load(threadId).finally(() => { resyncing = null; }); return; }
      onChange('frame');
    },
    onHello() { if (threadId) void load(threadId); },
  };
}
