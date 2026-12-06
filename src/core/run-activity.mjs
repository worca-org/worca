// src/core/run-activity.mjs — what a step does now (chat flow plan C7). The server's live entry of a run keeps the
// newest tool line per execution (`→ Read src/a.mjs`, the run harness's debug line for a tool call), so a card beside
// the chat can say what an agent is doing for a run this browser tab does not hold. A helper's line (`sub: true`)
// carries its parent's executionId and is skipped, as the run page's live line skips it: the row keeps the agent's
// own last call. A resumed run is a new live entry, so its activity starts empty. Pure: no imports, no clock.

/** The most executions an entry keeps a line for; a new one past it drops the oldest. */
export const ACTIVITY_MAX = 64;

const ARROW = '→ ';

/**
 * Keep one tool line on `entry.activity` (a Map, newest last). Ignored with no executionId, and for a helper's line.
 * @param {object} entry the server's live entry of a run
 * @param {{executionId?:string, text?:string, desc?:string, ts?:*, sub?:boolean}} line
 */
export function noteActivity(entry, { executionId, text, desc = '', ts, sub = false } = {}) {
  if (!entry || typeof entry !== 'object') return;
  if (typeof executionId !== 'string' || !executionId || sub) return;
  const raw = typeof text === 'string' ? text : '';
  const line = raw.startsWith(ARROW) ? raw.slice(ARROW.length) : raw;
  if (!(entry.activity instanceof Map)) entry.activity = new Map();
  const map = entry.activity;
  // Written again, an execution is the newest: the cut drops the one that has been quiet longest.
  map.delete(executionId);
  map.set(executionId, { text: line, desc: typeof desc === 'string' ? desc : '', at: ts ?? null });
  while (map.size > ACTIVITY_MAX) map.delete(map.keys().next().value);
}

/**
 * The entry's activity as plain data, for a route or a snapshot.
 * @param {object} entry
 * @returns {Object<string, {text:string, desc:string, at:*}>}
 */
export function activityOf(entry) {
  const out = {};
  const map = entry && entry.activity instanceof Map ? entry.activity : null;
  if (!map) return out;
  for (const [id, v] of map) out[id] = { text: v.text, desc: v.desc, at: v.at };
  return out;
}
