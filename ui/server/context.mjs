// Why: Read ctx.x at the moment of use: at the top of a module it is undefined, or stays the old value.
import { EventEmitter } from 'node:events';
import { getThread as askGetThread } from '../../src/core/ask/store.mjs';
import { isSurfaceMode } from '../../src/core/ask/thread-modes.mjs';

export function provide(ctx, members) {
  for (const name of Object.keys(members)) if (Object.hasOwn(ctx, name)) throw new Error(`server context: "${name}" is given twice`);
  Object.defineProperties(ctx, Object.getOwnPropertyDescriptors(members));
  return members;
}

export function createServerContext() {
const runs = new Map();

const sockets = new Set();

const askBus = new EventEmitter(); askBus.setMaxListeners(0);
function broadcast(obj) {
  // Why: A listener that throws must not keep the frame from the open tabs or throw into the running turn.
  if (obj && typeof obj.type === 'string' && obj.type.startsWith('ask-') && typeof obj.threadId === 'string') { try { askBus.emit(obj.threadId, obj); } catch {} }
  const text = JSON.stringify(obj);
  const designOwner = ctx.designBuilds.frameOwner(obj);
  const owner = askFrameOwner(obj) ?? (designOwner || null);
  const askFrame = !!(obj && typeof obj.type === 'string' && obj.type.startsWith('ask-'));
  let composer;
  for (const ws of sockets) {
    if (ws.worcaExtension && !askFrame) continue;
    if (ws.worcaExtension && (composer ??= askFrameComposer(obj))) continue;
    if (designOwner === false && ws.worcaViewer) continue;
    if (owner && ws.worcaViewer && ws.worcaViewer !== owner) continue;
    if (ws.readyState === ws.OPEN) {
      try {
        ws.send(text);
      } catch {}
    }
  }
}

// Why: Sent to every viewer of a shared sign-in, an ask frame shows them another person's chat while it streams.
const ASK_OWNER_CACHE = new Map();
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

const ASK_MODE_CACHE = new Map();
function askFrameComposer(obj) {
  if (!obj || typeof obj.threadId !== 'string') return false;
  if (ASK_MODE_CACHE.has(obj.threadId)) return isSurfaceMode(ASK_MODE_CACHE.get(obj.threadId));
  let mode = null;
  // Why: A mode that cannot be read hides the frame: false would stream a composer chat to the extension.
  try { mode = askGetThread(obj.threadId)?.mode || null; } catch { return true; }
  if (ASK_MODE_CACHE.size > 5000) ASK_MODE_CACHE.clear();
  ASK_MODE_CACHE.set(obj.threadId, mode);
  return isSurfaceMode(mode);
}

function emitChanged(type, action) {
  broadcast({ type, action: action || null });
}

const ctx = { runs, sockets, askBus, broadcast, emitChanged };
return ctx;
}
