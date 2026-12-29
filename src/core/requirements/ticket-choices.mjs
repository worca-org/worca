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

/** The remembered `values` (the settable fields' picks) without what the read no longer offers: a multi keeps its allowed elements, a
 *  single outside `allowed` goes, an emptied entry goes. An id whose field has `allowedCut` (a partial list) or that is not settable stays. */
export function pruneValues(values, settable) {
  const byId = new Map((settable || []).map((f) => [f.id, f]));
  const out = {};
  let dropped = false;
  for (const [id, value] of Object.entries(values || {})) {
    const f = byId.get(id);
    if (!f || f.allowedCut) { out[id] = value; continue; }
    const allowed = new Set((f.allowed || []).map((a) => (a && typeof a === 'object' ? a.value : a)));
    const kept = Array.isArray(value) ? value.filter((v) => allowed.has(v)) : (allowed.has(value) ? value : null);
    if (kept === null || (Array.isArray(kept) && !kept.length)) { dropped = true; continue; }
    if (Array.isArray(value) && kept.length !== value.length) dropped = true;
    out[id] = kept;
  }
  return { values: out, dropped };
}

/** The tracker project as a choice key carries it: a repository-scoped tracker's name is case-insensitive, so it is lower-cased. */
export function choiceProject(rules, project) {
  const p = String(project || '');
  return rules && rules.repoScoped ? p.toLowerCase() : p;
}

/** The one place the export choice key is built. A new ticket of a repository-scoped tracker has no issue type (D22). */
export function choiceKeyFor(kind, { scope, conn, project, issueType }, rules) {
  const key = { ...scope, ...conn, trackerProject: choiceProject(rules, project) };
  if (kind === 'new') key.issueType = rules && rules.repoScoped ? '' : issueType;
  return key;
}

/** Save a choice; a failed write is logged and never fails the operation it follows (I7). `put` is a seam for tests. */
export function rememberChoice(kind, key, choice, by = null, put = putJiraChoice) {
  try { put({ ...key, kind }, choice, by); } catch (e) { console.error('requirements: could not remember a Jira choice:', message(e)); }
}
