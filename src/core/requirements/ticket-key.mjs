// src/core/requirements/ticket-key.mjs
// Tracker-neutral ticket key helpers: a key keeps the case its tracker gave it (GitHub's "Octo/Shop#12"), and is upper-cased only
// when the source's format says so (Jira's "SHOP-124"). Pure: the format is the source's importFormat (trackers.mjs formatOf).
import { RequirementsError } from './spec.mjs';

export const KEY_MAX = 200;
export const PROJECT_MAX = 200;

/** A key in its format's case: upper-cased only when the format says so. */
export const normKey = (fmt, key) => (fmt.upperCase ? key.toUpperCase() : key);

/** A request's ticket key in the format, else BAD_REQUEST before any tracker call. */
export function checkKey(v, fmt) {
  const k = typeof v === 'string' ? v.trim().slice(0, KEY_MAX) : '';
  if (!fmt.re.test(k)) throw new RequirementsError('BAD_REQUEST', `key must be a ticket key such as ${fmt.keyExample}`);
  return normKey(fmt, k);
}

/** The project of a ticket key: "o/r#12" → "o/r" (before the last #), "SHOP-124" → "SHOP" (before the last dash). */
export function projectOfKey(key) {
  const hash = key.lastIndexOf('#');
  return key.slice(0, hash >= 0 ? hash : key.lastIndexOf('-'));
}

/** Two keys name the same ticket, whatever their case. */
export const sameKey = (a, b) => a.toLowerCase() === b.toLowerCase();
