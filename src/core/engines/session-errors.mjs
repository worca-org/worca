// src/core/engines/session-errors.mjs
// What a resumed session that no longer exists looks like, for every engine. It imports nothing, so the session host,
// the adapters and the design build can all read it without loading each other.

/** A `--resume` whose host transcript is gone: Claude Code's words. */
export const VANISHED_RE = /No conversation found/i;

/**
 * The stderr event an adapter sends when the session it was told to resume is gone and it starts a fresh one on the
 * same prompt. Readers test `sessionGone` (a design build counts that resume as lost), never the words, which are for
 * the person reading the log.
 * @param {string} engine  the adapter's name, as the log line shows it
 * @param {string} id  the gone session's id, shortened to `keep` characters
 * @param {{ noun?: string, keep?: number }} [o]  what the engine calls a session (Cursor: chat)
 */
export function sessionGoneEvent(engine, id, { noun = 'session', keep = 12 } = {}) {
  return { type: 'stderr', stream: 'err', text: `[worca] ${engine}: ${noun} ${String(id).slice(0, keep)}… is gone; starting a fresh one`, sessionGone: true };
}
