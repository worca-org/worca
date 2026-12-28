import { readFileSync } from 'node:fs';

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
