// src/core/json-file.mjs
// JSON that may be missing, broken or of another shape than asked for: a hand-edited settings file, an old database
// column. The reader names what it falls back to and what it accepts. A byte-order mark in front (editors on Windows write
// one) is skipped: read as broken, a settings file would look empty, and the next save would drop everything in it.
//
// The file readers are for folders only Worca writes in. A file of a folder an agent can write in (a run, a checkout) is
// read with regular-file.mjs, which goes through no link and waits on no pipe, and its text goes to parseJsonOr. Only the mock
// engines read a work folder with them: there Worca plays the agent itself.
//
// LEAF MODULE: node builtins only (run-manifest.mjs loads it).

import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';

const isObject = (v) => v !== null && typeof v === 'object';
/** What `accept` lets through. */
const ACCEPTS = {
  any: () => true,
  value: (v) => v !== null,                              // any JSON value but `null`
  object: isObject,                                      // an object or a list
  record: (v) => isObject(v) && !Array.isArray(v),       // an object that is no list
};

/**
 * What the JSON `text` holds, else `fallback`: also for no text at all, and for a value `accept` does not let through.
 * @param {unknown} text
 * @param {any} fallback
 * @param {{ accept?: 'any'|'value'|'object'|'record' }} [opts]
 */
export function parseJsonOr(text, fallback, { accept = 'any' } = {}) {
  if (typeof text !== 'string' || !text) return fallback;
  try {
    const value = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    return ACCEPTS[accept](value) ? value : fallback;
  } catch {
    return fallback;
  }
}

/** parseJsonOr over the file at `path`; a file that is missing or cannot be read answers `fallback` too. Never throws. */
// Why: These readers follow links and wait on pipes: in a folder an agent can write
// in, a planted link or pipe leaks a file or hangs Worca.
export async function readJsonFile(path, fallback, opts = {}) {
  let text;
  try { text = await readFile(path, 'utf8'); } catch { return fallback; }
  return parseJsonOr(text, fallback, opts);
}

/** readJsonFile without a promise. */
export function readJsonFileSync(path, fallback, opts = {}) {
  let text;
  try { text = readFileSync(path, 'utf8'); } catch { return fallback; }
  return parseJsonOr(text, fallback, opts);
}
