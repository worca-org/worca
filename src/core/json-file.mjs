import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';

const isObject = (v) => v !== null && typeof v === 'object';
const ACCEPTS = {
  any: () => true,
  value: (v) => v !== null,
  object: isObject,
  record: (v) => isObject(v) && !Array.isArray(v),
};

export function parseJsonOr(text, fallback, { accept = 'any' } = {}) {
  if (typeof text !== 'string' || !text) return fallback;
  try {
    const value = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    return ACCEPTS[accept](value) ? value : fallback;
  } catch {
    return fallback;
  }
}

// Why: These readers follow links and wait on pipes: in a folder an agent can write
// in, a planted link or pipe leaks a file or hangs Worca.
export async function readJsonFile(path, fallback, opts = {}) {
  let text;
  try { text = await readFile(path, 'utf8'); } catch { return fallback; }
  return parseJsonOr(text, fallback, opts);
}

export function readJsonFileSync(path, fallback, opts = {}) {
  let text;
  try { text = readFileSync(path, 'utf8'); } catch { return fallback; }
  return parseJsonOr(text, fallback, opts);
}
