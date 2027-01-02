export function bufferWith(events, frame) {
  const isWholeState = frame.type === 'state' && Array.isArray(frame.steps);
  const kept = isWholeState ? events.filter((ev) => ev.type !== 'state') : events;
  kept.push(frame);
  return kept;
}

const isToolLine = (ev) => ev.level === 'debug' && !!ev.executionId && typeof ev.text === 'string' && ev.text.startsWith('→ ');

function newestToolLines(events) {
  const newest = new Map();
  for (const ev of events) if (ev.type === 'log' && isToolLine(ev)) newest.set(JSON.stringify([ev.executionId, ev.sub ? ev.source : null]), ev);
  return new Set(newest.values());
}

export function replayFrames(events, { pendingId = null, snapshots = false, logs = true } = {}) {
  const activity = logs ? null : newestToolLines(events);
  return events.filter((ev) => !(ev.type === 'question' && ev.id !== pendingId)
    && !(ev.type === 'state' && snapshots)
    && !(ev.type === 'log' && activity && !activity.has(ev)));
}

export function logBatchOf(runId, events) {
  if (!events) return { type: 'log-batch', runId, unknown: true, lines: [] };
  return { type: 'log-batch', runId, lines: events.filter((ev) => ev.type === 'log') };
}
