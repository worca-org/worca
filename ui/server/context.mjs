// Why: Read ctx.x at the moment of use: at the top of a module it is undefined, or stays the old value.
import { EventEmitter } from 'node:events';
import { getThread as askGetThread } from '../../src/core/ask/store.mjs';
import { isSurfaceMode } from '../../src/core/ask/thread-modes.mjs';

/** Put `members` on `ctx` and give them back. Getters and setters stay what they are, so a value that is swapped later is
 *  read as it is then. A name the context already has is refused: two parts would silently use each other's. */
export function provide(ctx, members) {
  for (const name of Object.keys(members)) if (Object.hasOwn(ctx, name)) throw new Error(`server context: "${name}" is given twice`);
  Object.defineProperties(ctx, Object.getOwnPropertyDescriptors(members));
  return members;
}

/** The live runs, the open sockets, and the two ways to tell them something. The rest is given by its owner (provide). */
export function createServerContext() {
// ---------------------------------------------------------------------------
// Run registry. Each entry holds the live orchestrator + a ring buffer of the
// events emitted so far so that a WebSocket which connects late can replay.
// ---------------------------------------------------------------------------
/**
 * @type {Map<string, {
 *   id: string,                 // runs-Map key = randomUUID()
 *   pipelineId?: string,        // short id from src/core/runs/run-create.mjs#shortId, set after createPipeline
 *   orch: import('events').EventEmitter,
 *   projectDir: string,
 *   title: string,
 *   status: string,
 *   startedAt: string,
 *   events: any[],
 *   pendingQuestion: any
 * }>}
 */
const runs = new Map();

/** All currently connected sockets. */
const sockets = new Set();

const askBus = new EventEmitter(); askBus.setMaxListeners(0);
/** Broadcast an already-tagged event object to every open socket. */
function broadcast(obj) {
  // Why: A listener that throws must not keep the frame from the open tabs or throw into the running turn.
  if (obj && typeof obj.type === 'string' && obj.type.startsWith('ask-') && typeof obj.threadId === 'string') { try { askBus.emit(obj.threadId, obj); } catch { /* listener bug never breaks broadcast */ } }
  const text = JSON.stringify(obj);
  const designOwner = ctx.designBuilds.frameOwner(obj);                // undefined: no design frame; false: no such design
  const owner = askFrameOwner(obj) ?? (designOwner || null);
  const askFrame = !!(obj && typeof obj.type === 'string' && obj.type.startsWith('ask-'));
  let composer;                                                        // computed lazily, only if an extension socket is open
  for (const ws of sockets) {
    if (ws.worcaExtension && !askFrame) continue;                       // an extension sees its chat, nothing else
    if (ws.worcaExtension && (composer ??= askFrameComposer(obj))) continue;   // never a composer or design thread's frames
    if (designOwner === false && ws.worcaViewer) continue;              // a missing or unreadable design: no viewer (L8.21)
    if (owner && ws.worcaViewer && ws.worcaViewer !== owner) continue;   // someone else's Ask thread or design
    if (ws.readyState === ws.OPEN) {
      try {
        ws.send(text);
      } catch {
        /* ignore */
      }
    }
  }
}

// Why: Sent to every viewer of a shared sign-in, an ask frame shows them another person's chat while it streams.
const ASK_OWNER_CACHE = new Map();   // threadId -> createdBy | null
function askFrameOwner(obj) {
  if (!obj || typeof obj.threadId !== 'string' || typeof obj.type !== 'string' || !obj.type.startsWith('ask-')) return null;
  let anyViewer = false;
  for (const ws of sockets) if (ws.worcaViewer) { anyViewer = true; break; }
  if (!anyViewer) return null;
  if (ASK_OWNER_CACHE.has(obj.threadId)) return ASK_OWNER_CACHE.get(obj.threadId);
  let owner = null;
  try { owner = askGetThread(obj.threadId)?.createdBy || null; } catch { return null; }
  if (ASK_OWNER_CACHE.size > 5000) ASK_OWNER_CACHE.clear();
  ASK_OWNER_CACHE.set(obj.threadId, owner);
  return owner;
}

// Browser extension: a surface thread's frames (thread-modes.mjs: a composer or a design chat) never reach an extension
// socket — they would leak its id and streamed text. A mode is fixed at creation and ids are random: never a stale cache.
const ASK_MODE_CACHE = new Map();   // threadId -> the thread's raw mode ('composer') | null
function askFrameComposer(obj) {
  if (!obj || typeof obj.threadId !== 'string') return false;
  if (ASK_MODE_CACHE.has(obj.threadId)) return isSurfaceMode(ASK_MODE_CACHE.get(obj.threadId));
  let mode = null;
  // Why: A mode that cannot be read hides the frame: false would stream a composer chat to the extension.
  try { mode = askGetThread(obj.threadId)?.mode || null; } catch { return true; }   // unreadable = do not leak
  if (ASK_MODE_CACHE.size > 5000) ASK_MODE_CACHE.clear();
  ASK_MODE_CACHE.set(obj.threadId, mode);
  return isSurfaceMode(mode);
}

// Fire-and-forget "this entity set changed — refetch your counts" signal. Bare +
// unbuffered + global, exactly like the history-pr broadcast: every connected tab
// (including the one that triggered the mutation) gets it and re-reads /api/counts.
// Because the client always SETS counts to an absolute value (never +1/-1), a tab
// receiving its own echo is idempotent. A tab disconnected at mutation time recovers
// on its next view switch / reload (the agreed product behavior).
function emitChanged(type, action) {
  broadcast({ type, action: action || null });
}

const ctx = { runs, sockets, askBus, broadcast, emitChanged };
return ctx;
}
