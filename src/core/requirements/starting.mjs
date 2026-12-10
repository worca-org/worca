// src/core/requirements/starting.mjs
// Features with a start in flight: between the run handler's call and the stored start row (A2 D6). A leaf module that
// imports nothing, so start.mjs (which marks a start), edits.mjs and interview.mjs (which wait for one) share it without
// an import cycle.

const starting = new Set();

/** What an action that waits for a start in flight answers (BUSY). */
export const STARTING_MESSAGE = 'this feature is starting a run. Try again in a moment.';
export const markStarting = (seq) => { starting.add(Number(seq)); };
export const unmarkStarting = (seq) => { starting.delete(Number(seq)); };
export const isStarting = (seq) => starting.has(Number(seq));

// A6 D13: a feature being exported (between the export's first check and its stored link). Here beside `starting`, so
// start.mjs reads it without importing export.mjs.
const exporting = new Set();
/** What Start answers while the feature is being exported (BUSY). */
export const EXPORTING_MESSAGE = 'Worca is exporting this feature. Try again in a moment.';
export const markExporting = (seq) => { exporting.add(Number(seq)); };
export const unmarkExporting = (seq) => { exporting.delete(Number(seq)); };
export const isExporting = (seq) => exporting.has(Number(seq));

// A pasted ticket an export is about to follow: held from the export's check of the link until its stored link, so no other
// export or import saves a link for the same ticket in between (one ticket follows one feature, and the awaits in between
// leave room for a second feature to pass the same check).
const claimed = new Map();
const ticketId = (conn, key) => `${conn.plugin}\u0000${conn.sourceId}\u0000${conn.profile || ''}\u0000${String(key).toUpperCase()}`;
/** Take the ticket for feature `seq`; false when another feature holds it. */
export function claimTicket(conn, key, seq) {
  const id = ticketId(conn, key);
  const held = claimed.get(id);
  if (held !== undefined && held !== Number(seq)) return false;
  claimed.set(id, Number(seq));
  return true;
}
export function releaseTicket(conn, key, seq) {
  const id = ticketId(conn, key);
  if (claimed.get(id) === Number(seq)) claimed.delete(id);
}
/** The feature that holds the ticket, or null. */
export const ticketClaimedBy = (conn, key) => claimed.get(ticketId(conn, key)) ?? null;
