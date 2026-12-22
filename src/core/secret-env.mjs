// src/core/secret-env.mjs — the one way a secret given as an environment variable is read: from the file NAME_FILE names
// (preferred: the value then never sits in the process environment), else from NAME. The broker (src/broker), the egress
// sidecar (src/egress) and Worca's clients of both use it, so a fix to it reaches every secret. Imports node built-ins only.
import { readFileSync } from 'node:fs';

/**
 * The secret `name`, trimmed (files usually end in a newline). A file that is named but empty or unreadable is an
 * error, never a reason to use the variable instead. Never throws; neither set is `{ value: null, error: null }`.
 * @returns {{value: string|null, error: string|null}}
 */
export function readSecretVar(env, name, readFile = readFileSync) {
  const file = String(env[`${name}_FILE`] || '').trim();
  if (file) {
    try {
      const v = String(readFile(file, 'utf8')).trim();
      return v ? { value: v, error: null } : { value: null, error: `${name}_FILE (${file}) is empty` };
    } catch (err) {
      return { value: null, error: `${name}_FILE (${file}) cannot be read: ${err.code || err.message}` };
    }
  }
  const v = typeof env[name] === 'string' ? env[name].trim() : '';
  return { value: v || null, error: null };
}
