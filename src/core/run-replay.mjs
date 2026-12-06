// src/core/run-replay.mjs
// Which of a live run's buffered frames a page is sent (ui/server.mjs bufferEvent / replayEntry / the `logs` ask).
// A page that loads subscribes to every live run, so these choices decide how much it is sent before it can paint.
// Pure: no sockets.

/**
 * The buffer after `frame` is added. A `state` frame is a full deep copy of the run (tens of KB, dozens a run): only
 * the newest stays, since a page only ever applies the newest and replayEntry ends with a fresh one anyway.
 */
export function bufferWith(events, frame) {
  const kept = frame.type === 'state' ? events.filter((ev) => ev.type !== 'state') : events;
  kept.push(frame);
  return kept;
}

/**
 * The buffered frames a subscribing socket is sent, in order.
 * - A `question` only while it is still the pending one (an answered one would raise a zombie card).
 * - No `state` when a fresh snapshot follows (`snapshots`): it is the same run, only older.
 * - No `log` when the page asked without logs (`logs: false`): it shows one run at a time and asks for a run's
 *   lines when it shows that run (logBatchOf).
 * @param {Array<{type: string, id?: string}>} events
 * @param {{ pendingId?: string|null, snapshots?: boolean, logs?: boolean }} opts
 */
export function replayFrames(events, { pendingId = null, snapshots = false, logs = true } = {}) {
  return events.filter((ev) => !(ev.type === 'question' && ev.id !== pendingId)
    && !(ev.type === 'state' && snapshots)
    && !(ev.type === 'log' && !logs));
}

/** Every buffered `log` frame of a run, in order, as ONE frame. The socket is ordered: each later `log` frame is newer. */
export function logBatchOf(runId, events) {
  return { type: 'log-batch', runId, lines: events.filter((ev) => ev.type === 'log') };
}
