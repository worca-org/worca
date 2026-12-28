import { randomUUID } from 'node:crypto';

export const UNDO_TTL_MS = 10 * 60_000;
const MAX = 200;
const tokens = new Map();

function prune(now) {
  for (const [id, t] of tokens) if (now - t.at > UNDO_TTL_MS) tokens.delete(id);
  while (tokens.size >= MAX) tokens.delete(tokens.keys().next().value);
}

export function rememberUndo(run, { scope, by = null, now = Date.now() }) {
  prune(now);
  const id = `undo_${randomUUID().replace(/-/g, '')}`;
  tokens.set(id, { run, scope, by: by || null, at: now });
  return id;
}

export function takeUndo(id, { scope, by = null, now = Date.now() }) {
  const t = tokens.get(String(id || ''));
  if (!t || t.scope !== scope || t.by !== (by || null) || now - t.at > UNDO_TTL_MS) return null;
  tokens.delete(id);
  return t.run;
}
