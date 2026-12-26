import { lstatSync } from 'node:fs';
import { writeJsonAtomic } from './fs-atomic.mjs';
import { parseJsonOr } from './json-file.mjs';
import { displayPath } from './project-kind.mjs';
import { PASSES, readRegularTextSync } from './regular-file.mjs';

const UNUSABLE = Symbol('not a JSON object');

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
    const at = / JSON at position (\d+)/.exec(err.message)?.[1];
    const lines = json.slice(0, at).split('\n');
    return `is not valid JSON${at ? ` (line ${lines.length}, column ${lines.at(-1).length + 1})` : ''}`;
  }
  return 'does not hold a JSON object';
}

const isLink = (path) => { try { return lstatSync(path).isSymbolicLink(); } catch { return false; } };

export function readJsonToChange(file, { holds = () => true, follow = true, beside } = {}) {
  const refused = (problem, passes) => new UnreadableJsonError(file, problem, { beside, passes });
  let text;
  try { text = readRegularTextSync(file, { follow }); } catch (err) {
    if (err?.code === 'EINVAL') throw refused('is not a regular file');
    if (err?.code !== 'ENOENT') throw refused(`cannot be read (${err?.code || 'error'})`, PASSES.has(err?.code));
    if (isLink(file)) throw refused('is a link that leads nowhere');
    return {};
  }
  if (!text.trim()) return {};
  const value = parseJsonOr(text, UNUSABLE, { accept: 'record' });
  if (value === UNUSABLE) throw refused(problemOf(text));
  const held = holds(value);
  if (held !== true) throw refused(held || 'does not hold what Worca keeps in it');
  return value;
}

export function assertNothingAt(file, { beside } = {}) {
  if (!isLink(file)) readJsonToChange(file, { beside, holds: (v) => !Object.keys(v).length || 'is there already and says something Worca cannot use' });
}

export function jsonFileProblem(file, opts) {
  try { readJsonToChange(file, opts); return null; } catch (err) { return err.message; }
}

export function rewriteJson(file, value, { holds, follow, ...opts } = {}) {
  readJsonToChange(file, { holds, follow });
  writeJsonAtomic(file, value, opts);
}
