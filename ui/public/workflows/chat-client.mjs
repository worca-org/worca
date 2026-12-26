// ui/public/workflows/chat-client.mjs
// The Workflows chat's link to Ask Worca: the shared surface client over ONE composer thread at a time
// (ask_threads.mode = 'composer'), kept in the browser's storage, and the card route. No DOM.
import { createSurfaceChatClient } from '../chat/surface-client.mjs';
import { jsonResult } from '../http.mjs';

/** The dock's current thread (never the Ask panel's `worca-cc.ask.thread`). */
export const THREAD_KEY = 'worca-cc.composer.thread';

export function createComposerChatClient({ fetch: fetchFn, sendWs, storage = null, onChange } = {}) {
  const read = (k) => { try { return storage ? storage.getItem(k) : null; } catch { return null; } };
  // Why: setItem throws when browser storage is full: the first message of a chat would then not be sent.
  const write = (k, v) => { try { if (!storage) return; if (v == null) storage.removeItem(k); else storage.setItem(k, v); } catch { /* private mode */ } };
  const { open, drop, ...client } = createSurfaceChatClient({
    fetch: fetchFn, sendWs, onChange,
    initialThreadId: read(THREAD_KEY),
    onThread: (id) => write(THREAD_KEY, id),
    isOwn: (thread) => thread.mode === 'composer',
    async createThread(post) {
      const { status, body } = await post('/api/ask/threads', { mode: 'composer' });
      return status === 201 && body.thread ? { thread: body.thread } : { error: body.error || `HTTP ${status}` };
    },
    pickFirst: true,
    loadError: 'This chat could not be loaded. Start a New chat.',
    // Every message carries the canvas, never only the first: it changes between messages.
    extraBody: ({ context = {}, composer = null }) => ({ context, composer }),
  });
  return {
    ...client,
    async open() { await open(); },
    newChat: drop,
    async postCard(cardId, body) {
      const threadId = client.threadId();
      if (!threadId) return { ok: false, status: 0, body: {} };
      const url = `/api/ask/threads/${encodeURIComponent(threadId)}/cards/${encodeURIComponent(cardId)}`;
      const { ok, status, data } = await jsonResult('POST', url, body || {}, { fetch: fetchFn });
      return { ok, status, body: data };
    },
  };
}
