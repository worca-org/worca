// Remembered Jira choices as the import and export hosts use them (D13): read pruned against the ids the connector just
// listed (in memory only), written best-effort after the operation succeeded. A choice never crosses a connection, a Jira project, a kind, a
// scope or (for a new ticket) an issue type: the key carries all of them (store.mjs, I6).
import { getJiraChoice, putJiraChoice } from './store.mjs';

const message = (e) => String((e && e.message) || e).split('\n')[0];

/** The choice without the ids that are not live: `fields` for an import, the `map` entries whose field is gone otherwise. */
export function pruneChoice(kind, choice, liveIds) {
  const live = new Set(liveIds);
  if (kind === 'import') return { ...choice, fields: (choice.fields || []).filter((id) => live.has(id)) };
  return { ...choice, map: Object.fromEntries(Object.entries(choice.map || {}).filter(([, id]) => live.has(id))) };
}

/** The stored choice, or null when there is none. With `liveIds` (a successful live read that listed some) a stale id is dropped from
 *  what is returned; the stored choice stays as the person left it: a field a Jira issue's read leaves out (its context does not apply
 *  to that issue type) may be live for the next one. With null or an empty list (a failed or empty read) nothing is pruned (I4). */
export function readChoice(kind, key, liveIds) {
  const stored = getJiraChoice({ ...key, kind });
  if (!stored || !Array.isArray(liveIds) || !liveIds.length) return stored;
  return pruneChoice(kind, stored, liveIds);
}

/** Save a choice; a failed write is logged and never fails the operation it follows (I7). `put` is a seam for tests. */
export function rememberChoice(kind, key, choice, by = null, put = putJiraChoice) {
  try { put({ ...key, kind }, choice, by); } catch (e) { console.error('requirements: could not remember a Jira choice:', message(e)); }
}
