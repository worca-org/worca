// Why: Import only the lock and the check here: an engine adapter loads
// this file before it has finished loading itself.

import { readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pluginCurrentDir } from './plugins-lock.mjs';
import { normalizeManifest } from './plugin-manifest.mjs';

const FRESH_MS = 2_000;
const UNREADABLE = Object.freeze({ raw: undefined, manifest: null });
const kept = new Map();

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

function checked(raw, dir) {
  try {
    const res = normalizeManifest(raw, { dir });
    return res.ok ? res.manifest : null;
  } catch { return null; }
}

export function pluginManifest(name) {
  try {
    const dir = pluginCurrentDir(name);
    const file = join(dir, 'worca-cc-plugin.json');
    const real = realpathSync(file);
    const st = statSync(real, { bigint: true });
    const stamp = [real, st.mtimeNs, st.size, st.ino].join('\n');
    const hit = kept.get(file);
    if (hit?.stamp === stamp) return hit.answer;
    const raw = JSON.parse(readFileSync(real, 'utf8'));
    const answer = deepFreeze({ raw, manifest: checked(raw, dir) });
    if (Date.now() - Number(st.mtimeMs) > FRESH_MS) kept.set(file, { stamp, answer });
    return answer;
  } catch { return UNREADABLE; }
}
