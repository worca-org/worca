// src/shared/actions-ports.mjs
// What a port in an Actions setup may be: the server refuses a save with this text, the form shows it while typing.

/**
 * What is wrong with a port value, or null. Unset, '' and 'auto' let Worca pick a free port. A padded ' auto ' is wrong
 * here: a form that forgives it trims first.
 * @param {unknown} v
 * @returns {string|null}
 */
export function portProblem(v) {
  if (v === 'auto' || v === '' || v == null) return null;
  const s = String(v).trim();
  if (!/^\d+$/.test(s)) return 'a port must be "auto" or a whole number';
  const n = Number(s);
  if (n < 1024 || n > 65535) return 'a port must be between 1024 and 65535';
  return null;
}
