import { getDb, prepare } from './db.mjs';

const TOMBSTONE = '';

const SCOPES = new Set(['project', 'workspace']);

function checkScope(scopeType) {
  if (!SCOPES.has(scopeType)) throw new Error(`invalid binding scope "${scopeType}"`);
  return scopeType;
}

const key = (o = {}) => ({
  scopeType: checkScope(o.scopeType),
  scopeKey: String(o.scopeKey || ''),
  plugin: String(o.plugin || ''),
  sourceId: String(o.sourceId || ''),
});

function rawBinding(ref) {
  const k = key(ref);
  if (!k.scopeKey || !k.plugin || !k.sourceId) return null;
  getDb();
  const row = prepare(
    'SELECT profile FROM source_bindings WHERE scope_type = ? AND scope_key = ? AND plugin = ? AND source_id = ?'
  ).get(k.scopeType, k.scopeKey, k.plugin, k.sourceId);
  return row ? String(row.profile) : null;
}

export function getBinding(ref) {
  const p = rawBinding(ref);
  return p === TOMBSTONE ? null : p;
}

export function setBinding(ref, profile) {
  const k = key(ref);
  const p = String(profile || '').trim();
  if (!k.scopeKey || !k.plugin || !k.sourceId) throw new Error('binding needs scopeKey, plugin and sourceId');
  if (!p) throw new Error('binding needs a profile');
  getDb();
  prepare(`
    INSERT INTO source_bindings (scope_type, scope_key, plugin, source_id, profile, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (scope_type, scope_key, plugin, source_id)
    DO UPDATE SET profile = excluded.profile, updated_at = excluded.updated_at
  `).run(k.scopeType, k.scopeKey, k.plugin, k.sourceId, p, new Date().toISOString());
  return p;
}

export function clearBinding(ref) {
  const k = key(ref);
  getDb();
  prepare(
    'DELETE FROM source_bindings WHERE scope_type = ? AND scope_key = ? AND plugin = ? AND source_id = ?'
  ).run(k.scopeType, k.scopeKey, k.plugin, k.sourceId);
  return { ok: true };
}

export function listBindingsForScope(scopeType, scopeKey) {
  getDb();
  return prepare(
    "SELECT plugin, source_id, profile FROM source_bindings WHERE scope_type = ? AND scope_key = ? AND profile != '' ORDER BY plugin, source_id"
  ).all(checkScope(scopeType), String(scopeKey || ''))
    .map((r) => ({ plugin: r.plugin, sourceId: r.source_id, profile: r.profile }));
}

export function clearBindingsForProfile(plugin, profile) {
  getDb();
  const p = String(profile || '');
  if (!p) return 0;
  const r = prepare(
    'UPDATE source_bindings SET profile = ?, updated_at = ? WHERE plugin = ? AND profile = ?'
  ).run(TOMBSTONE, new Date().toISOString(), String(plugin || ''), p);
  return Number(r?.changes ?? 0);
}

export function clearBindingsForPlugin(plugin) {
  getDb();
  prepare('DELETE FROM source_bindings WHERE plugin = ?').run(String(plugin || ''));
  return { ok: true };
}

export function resolveProfile(ref = {}) {
  const available = Array.isArray(ref.available) ? ref.available.map(String) : null;
  const known = (p) => !!p && (!available || available.includes(p));

  const own = rawBinding(ref);
  if (known(own)) return { profile: own, via: 'binding' };
  let hadBinding = own !== null;

  if (ref.scopeType === 'workspace' && Array.isArray(ref.memberKeys) && ref.memberKeys.length) {
    const found = new Set();
    for (const k of ref.memberKeys) {
      const p = rawBinding({ scopeType: 'project', scopeKey: k, plugin: ref.plugin, sourceId: ref.sourceId });
      if (known(p)) found.add(p);
      // Why: A member whose profile was deleted must be asked again: the only one left can be the wrong tracker.
      else if (p !== null) hadBinding = true;
    }
    if (found.size === 1) return { profile: [...found][0], via: 'members' };
    if (found.size > 1) return { profile: null, via: 'conflict', candidates: [...found] };
  }

  if (!hadBinding && available && available.length === 1) return { profile: available[0], via: 'only' };
  return { profile: null, via: 'none' };
}
