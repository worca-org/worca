// src/core/plugin-manifest-read.mjs
// The manifest of an installed plugin, for everything that lists what the plugins bring: agents, scripts, models, chat
// channels and task sources ask for it on every load. So an answer is kept while the file stays as it is. A linked
// plugin is its author's checkout and changes while Worca runs, so what counts is the file itself (its real path,
// modification time, size and inode), not the plugin's name or its lock entry.
//
// Import nothing more here than the lock and the check: an engine adapter loads this file through plugin-models.mjs
// before it has finished loading itself.

import { readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pluginCurrentDir } from './plugins-lock.mjs';
import { normalizeManifest } from './plugin-manifest.mjs';

/** Two saves inside one step of a disk's clock leave the same time, and some disks count in whole seconds. A file
 *  written this recently is read again each time. */
const FRESH_MS = 2_000;
const UNREADABLE = Object.freeze({ raw: undefined, manifest: null });
const kept = new Map();   // the path through current/ → { stamp, answer }

/** Freezes `value` and all it holds. Not recursive: a manifest may nest deeper than the stack is. */
function deepFreeze(value) {
  const todo = [value];
  while (todo.length) {
    const v = todo.pop();
    if (!v || typeof v !== 'object' || Object.isFrozen(v)) continue;
    Object.freeze(v);
    for (const x of Object.values(v)) todo.push(x);
  }
  return value;
}

/** The checked manifest, or null when the check refuses it. */
function checked(raw, dir) {
  try {
    const res = normalizeManifest(raw, { dir });
    return res.ok ? res.manifest : null;
  } catch { return null; }
}

/**
 * An installed plugin's manifest: `raw`, the parsed file as its author wrote it (undefined when it is missing or no
 * JSON), and `manifest`, its checked form (null when the check refuses it). Both are frozen: callers share them.
 * Never throws.
 * @param {string} name
 * @returns {{raw: unknown, manifest: object|null}}
 */
export function pluginManifest(name) {
  try {
    const dir = pluginCurrentDir(name);
    const file = join(dir, 'worca-cc-plugin.json');
    const real = realpathSync(file);
    const st = statSync(real, { bigint: true });   // before the read: an edit in between shows as a new time next time
    const stamp = [real, st.mtimeNs, st.size, st.ino].join('\n');
    const hit = kept.get(file);
    if (hit?.stamp === stamp) return hit.answer;
    const raw = JSON.parse(readFileSync(real, 'utf8'));
    const answer = deepFreeze({ raw, manifest: checked(raw, dir) });
    if (Date.now() - Number(st.mtimeMs) > FRESH_MS) kept.set(file, { stamp, answer });
    return answer;
  } catch { return UNREADABLE; }
}
