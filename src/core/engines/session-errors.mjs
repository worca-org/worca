export const VANISHED_RE = /No conversation found/i;

export function sessionGoneEvent(engine, id, { noun = 'session', keep = 12 } = {}) {
  return { type: 'stderr', stream: 'err', text: `[worca] ${engine}: ${noun} ${String(id).slice(0, keep)}… is gone; starting a fresh one`, sessionGone: true };
}
