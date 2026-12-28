import { getDb, prepare, tx, GUARDRAILS_DEFAULT_META_KEY } from './db.mjs';
import { slugify } from '../shared/slug.mjs';
import { GUARDRAIL_PRESETS, GUARDRAIL_LEVELS, sanitizeGuardrails } from './guardrails.mjs';
import { ReferencedError } from './plugin-workflows.mjs';
import { policyGuardrailSets } from './policy/cache.mjs';

export { ReferencedError };

const EPOCH = '1970-01-01T00:00:00.000Z';

const BUILTIN_META = Object.freeze({ permissive: 'Permissive', normal: 'Normal', secure: 'Strict', confined: 'Confined' });

export const BUILTIN_GUARDRAIL_SET_IDS = Object.freeze(Object.keys(BUILTIN_META));

export function isBuiltinGuardrailSetId(id) {
  return Object.prototype.hasOwnProperty.call(BUILTIN_META, id);
}

function builtinSet(id) {
  return {
    id,
    name: BUILTIN_META[id],
    origin: 'builtin',
    settings: sanitizeGuardrails(GUARDRAIL_PRESETS[id]),
    createdAt: EPOCH,
    updatedAt: EPOCH,
  };
}

export function listBuiltinGuardrailSets() {
  return BUILTIN_GUARDRAIL_SET_IDS.map(builtinSet);
}

export const NEW_INSTALL_GUARDRAIL_SET_ID = 'normal';

export function defaultGuardrailSetId() {
  try {
    const row = prepare('SELECT data FROM store_meta WHERE key = ?').get(GUARDRAILS_DEFAULT_META_KEY);
    const id = row ? JSON.parse(row.data) : null;
    if (typeof id === 'string' && id.trim()) return id.trim();
  } catch {}
  return NEW_INSTALL_GUARDRAIL_SET_ID;
}

const SAFE_SET_ID = /^[A-Za-z0-9_-]+$/;
function isSafeSetId(id) { return typeof id === 'string' && SAFE_SET_ID.test(id); }

function rowToSet(r) {
  let settings;
  try { settings = sanitizeGuardrails(JSON.parse(r.settings)); } catch { settings = sanitizeGuardrails(undefined); }
  return { id: r.id, name: r.name, origin: r.origin || null, settings, createdAt: r.created_at, updatedAt: r.updated_at };
}

function readRaw(id) {
  if (!isSafeSetId(id)) return null;
  getDb();
  const r = prepare(
    'SELECT id, name, settings, origin, created_at, updated_at FROM guardrail_sets WHERE id = ?'
  ).get(id);
  return r ? rowToSet(r) : null;
}

export async function readGuardrailSet(id) {
  if (isBuiltinGuardrailSetId(id)) return builtinSet(id);
  if (isPolicyGuardrailSetId(id)) return policyGuardrailSet(id);
  return readRaw(id);
}

export function isPolicyGuardrailSetId(id) { return typeof id === 'string' && /^gp:[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id); }
function policyGuardrailSet(id) {
  const hit = policyGuardrailSets().find((s) => s.id.toLowerCase() === id.toLowerCase());
  return hit ? { ...hit, settings: sanitizeGuardrails(hit.settings) } : null;
}
export function listPolicyGuardrailSets() {
  return policyGuardrailSets().map((s) => ({ ...s, settings: sanitizeGuardrails(s.settings) }));
}

export async function listGuardrailSets() {
  getDb();
  const rows = prepare(
    'SELECT id, name, settings, origin, created_at, updated_at FROM guardrail_sets ORDER BY created_at DESC, id'
  ).all();
  return rows.filter((r) => !isBuiltinGuardrailSetId(r.id)).map(rowToSet);
}

export async function writeGuardrailSet(set) {
  const now = new Date().toISOString();
  const name = (set && typeof set.name === 'string' && set.name.trim()) || 'Untitled';
  const id = (set && typeof set.id === 'string' && set.id.trim()) || `gr_${slugify(name)}`;
  if (!isSafeSetId(id) || GUARDRAIL_LEVELS.includes(id) || isBuiltinGuardrailSetId(id)) return null;
  const settings = sanitizeGuardrails(set?.settings);

  getDb();
  const existing = prepare('SELECT created_at, origin FROM guardrail_sets WHERE id = ?').get(id);
  const createdAt =
    (set && typeof set.createdAt === 'string' && set.createdAt) ||
    (existing && existing.created_at) ||
    now;

  const stored = { id, name, origin: (existing && existing.origin) || null, settings, createdAt, updatedAt: now };
  tx(() => {
    prepare(`
      INSERT INTO guardrail_sets (id, name, settings, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name, settings = excluded.settings, updated_at = excluded.updated_at
    `).run(id, name, JSON.stringify(settings), createdAt, now);
  });
  return stored;
}

function scanReferences(id) {
  const referencedBy = [];
  for (const p of prepare(
    'SELECT id, resume_point FROM pipelines WHERE resume_point IS NOT NULL AND archived_at IS NULL',
  ).all()) {
    try {
      const rp = JSON.parse(p.resume_point);
      if (rp && rp.guardrailsId === id) referencedBy.push(`pipeline ${p.id}`);
    } catch {}
  }
  return referencedBy.length ? [{ id, referencedBy }] : [];
}

export async function guardrailSetReferences(id) {
  getDb();
  return scanReferences(id);
}

// Why: Scan inside the transaction: a run another process pins in between would resume with no guardrails.
export async function deleteGuardrailSet(id) {
  if (isBuiltinGuardrailSetId(id)) return false;
  if (!isSafeSetId(id)) return false;
  getDb();
  let changed = 0;
  tx(() => {
    const references = scanReferences(id);
    if (references.length) {
      const lines = references.map((r) => `  - ${r.id} (referenced by ${r.referencedBy.join(', ')})`);
      const err = new ReferencedError(
        `cannot delete guardrail set "${id}"; still referenced:\n${lines.join('\n')}`,
        references,
      );
      err.code = 'REFERENCED';
      throw err;
    }
    changed = prepare('DELETE FROM guardrail_sets WHERE id = ?').run(id).changes;
  });
  return changed > 0;
}
