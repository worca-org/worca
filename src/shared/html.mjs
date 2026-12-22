// Text into markup. Every place that builds an HTML or SVG string by hand escapes through here, so one that writes a
// single-quoted attribute tomorrow is as safe as one that writes a double-quoted one today.

const ENTITIES = Object.freeze({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' });

/** @param {unknown} s nothing (null, undefined) gives an empty string, never the word "null" */
export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ENTITIES[c]);
}
