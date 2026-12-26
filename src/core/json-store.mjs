// src/core/json-store.mjs
// The JSON files Worca reads, changes and writes back whole: the settings, the installed plugins, a plugin's saved keys.
// A file that is there but cannot be read must stop the change. Read as empty instead (json-file.mjs, right for a page that
// only shows it), one typing error in it would cost everything the file holds at the next save.
//
// A change starts from readJsonToChange, before it does anything else, so it stops while nothing has happened yet. Not from
// the tolerant reader with a check at the write: a read that fails once (a virus scanner holds the file) would pass the
// check, and the write would still lose everything. rewriteJson checks again at the write, for a value that was read
// earlier or is kept in memory, or that replaces the file whole.

import { lstatSync } from 'node:fs';
import { writeJsonAtomic } from './fs-atomic.mjs';
import { parseJsonOr } from './json-file.mjs';
import { displayPath } from './project-kind.mjs';
import { PASSES, readRegularTextSync } from './regular-file.mjs';

const UNUSABLE = Symbol('not a JSON object');

/** A JSON file that is there and cannot be used, so nothing was written. The message is for a person, on a page or in a
 *  terminal: it says which file and where in it, never what stands there (JSON.parse quotes the text, and a settings file
 *  holds keys). `file` is the full path; `beside` names what belongs to it, which a new one would replace as well.
 *  `passes`: the file may be sound, it cannot be read only for now. */
export class UnreadableJsonError extends Error {
  constructor(file, problem, { beside = '', passes = false } = {}) {
    super(`${displayPath(file)} ${problem}. Worca does not write over it, so nothing in it is lost: ${passes ? 'try again in a moment'
      : `correct the file, or move it ${beside && `and ${beside} `}away to start with a new one`}`);
    this.name = 'UnreadableJsonError';
    this.code = 'JSON_UNREADABLE';
    this.status = 409;
    this.expose = true;
    this.file = file;
  }
}

function problemOf(text) {
  const json = text.replace(/^\uFEFF/, '');
  // Why: JSON.parse quotes the file's text in its error, and a settings file holds keys.
  try { JSON.parse(json); } catch (err) {
    const at = / JSON at position (\d+)/.exec(err.message)?.[1];   // not in every message
    const lines = json.slice(0, at).split('\n');
    return `is not valid JSON${at ? ` (line ${lines.length}, column ${lines.at(-1).length + 1})` : ''}`;
  }
  return 'does not hold a JSON object';
}

const isLink = (path) => { try { return lstatSync(path).isSymbolicLink(); } catch { return false; } };

/**
 * The object the JSON file holds, for a caller that goes on to change it; `{}` when there is no file or nothing in it.
 * @param {string} file
 * @param {object} [opts]
 * @param {(value: object) => boolean|string} [opts.holds] whether the object is of the caller's shape: a list under the key
 *   where it keeps a map reads as nothing, and the next write would drop it. A string says what is wrong, for the message
 * @param {boolean} [opts.follow] false for a file in a folder an agent can write in: a link at its name is not followed
 * @param {string} [opts.beside] for the message (UnreadableJsonError)
 * @returns {object}
 * @throws {UnreadableJsonError} it is there and cannot be read, is no JSON, or holds something else than such an object
 */
export function readJsonToChange(file, { holds = () => true, follow = true, beside } = {}) {
  const refused = (problem, passes) => new UnreadableJsonError(file, problem, { beside, passes });
  let text;
  try { text = readRegularTextSync(file, { follow }); } catch (err) {
    if (err?.code === 'EINVAL') throw refused('is not a regular file');
    if (err?.code !== 'ENOENT') throw refused(`cannot be read (${err?.code || 'error'})`, PASSES.has(err?.code));
    if (isLink(file)) throw refused('is a link that leads nowhere');
    return {};
  }
  if (!text.trim()) return {};   // a lone byte-order mark is blank too
  const value = parseJsonOr(text, UNUSABLE, { accept: 'record' });
  if (value === UNUSABLE) throw refused(problemOf(text));
  const held = holds(value);
  if (held !== true) throw refused(held || 'does not hold what Worca keeps in it');
  return value;
}

/** For a caller about to make a NEW file at this path because nothing it knows has that name. What stands there all the
 *  same is a person's file with a mistake in it, which the write would lose. A link there is replaced and never written
 *  through, so what it leads to loses nothing. `beside` as in readJsonToChange. @throws {UnreadableJsonError} */
export function assertNothingAt(file, { beside } = {}) {
  if (!isLink(file)) readJsonToChange(file, { beside, holds: (v) => !Object.keys(v).length || 'is there already and says something Worca cannot use' });
}

/** What is wrong with the JSON file, as the sentence readJsonToChange would throw; null when it can be changed. */
export function jsonFileProblem(file, opts) {
  try { readJsonToChange(file, opts); return null; } catch (err) { return err.message; }
}

/** Writes `value` over the JSON file, unless what is there cannot be read. `holds` and `follow` as in readJsonToChange,
 *  the other options are writeJsonAtomic's. @throws {UnreadableJsonError} */
export function rewriteJson(file, value, { holds, follow, ...opts } = {}) {
  readJsonToChange(file, { holds, follow });
  writeJsonAtomic(file, value, opts);
}
