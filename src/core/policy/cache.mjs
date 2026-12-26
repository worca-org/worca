import { prepare, getDb } from '../db.mjs';
import { projectKey } from '../store.mjs';
import { normalizePolicyDoc } from './registry.mjs';
import { fieldsForRun } from './effective.mjs';
import { canonicalMetricsSlug } from '../../shared/team-metrics/slug.mjs';

const parse = (s) => { try { const v = JSON.parse(s); return v && typeof v === 'object' ? v : null; } catch { return null; } };

function homeRows() {
  getDb();
  const rows = prepare(`SELECT pc.project_key, pc.extra, p.key IS NOT NULL AS registered FROM project_config pc
    LEFT JOIN projects p ON p.key = pc.project_key WHERE pc.extra LIKE '%teamPolicy%'`).all();
  const found = [];
  for (const r of rows) {
    const tp = parse(r.extra)?.teamPolicy;
    if (!tp || !tp.present || !tp.docKnown || tp.delegateTo || !tp.slug) continue;
    found.push({ r, tp, slug: canonicalMetricsSlug(String(tp.slug).toLowerCase()), at: typeof tp.checkedAt === 'string' ? tp.checkedAt : '' });
  }
  found.sort((a, b) => (Number(b.r.registered) - Number(a.r.registered)) || (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  const out = new Map();
  for (const { r, tp, slug } of found) {
    if (out.has(slug)) continue;
    // Why: An older Worca may have written this copy, so its shape and limits are checked again on each read.
    const norm = tp.unknownSchema || !tp.doc ? null : normalizePolicyDoc(tp.doc);
    const warnings = [...(Array.isArray(tp.warnings) ? tp.warnings : []), ...(norm ? norm.warnings : [])].filter((w) => typeof w === 'string');
    out.set(slug, { slug, sha: tp.headSha ?? null, doc: norm?.doc ?? null, key: r.project_key, warnings });
  }
  return [...out.values()];
}

export function cachedPolicyHomes() {
  try { return homeRows().filter((h) => h.doc); } catch { return []; }
}

export function unreadablePolicyHomes() {
  try { return new Set(homeRows().filter((h) => !h.doc).map((h) => h.slug)); } catch { return new Set(); }
}

export function cachedPolicyFor(projectDir) {
  if (!projectDir) return null;
  let key;
  try { key = projectKey(projectDir); } catch { return null; }
  return cachedPolicyForKey(key);
}

export function cachedPolicyForKey(key) {
  if (!key || typeof key !== 'string') return null;
  let tp;
  try {
    getDb();
    const row = prepare('SELECT extra FROM project_config WHERE project_key = ?').get(key);
    tp = row ? parse(row.extra)?.teamPolicy : null;
  } catch { return null; }
  if (!tp || !tp.present || !tp.docKnown || tp.unknownSchema) return null;
  if (!tp.delegateTo) {
    const doc = tp.doc ? normalizePolicyDoc(tp.doc).doc : null;
    return doc ? { home: canonicalMetricsSlug(String(tp.slug || '').toLowerCase()), sha: tp.headSha ?? null, doc } : null;
  }
  const want = canonicalMetricsSlug(String(tp.delegateTo).toLowerCase());
  const home = cachedPolicyHomes().find((h) => h.slug === want);
  return home ? { home: home.slug, sha: home.sha, doc: home.doc } : null;
}

export function cachedFieldsFor(projectDir) {
  const p = cachedPolicyFor(projectDir);
  return p ? fieldsForRun(p.doc) : {};
}

export function teamDefault(projectDir, key) {
  const e = cachedFieldsFor(projectDir)[key];
  return e && e.kind === 'default' ? e.value : undefined;
}

export function policyCatalogModels() {
  const out = []; const seen = new Set();
  for (const h of cachedPolicyHomes()) {
    for (const m of h.doc.catalogs?.models || []) {
      const lc = m.id.toLowerCase();
      if (seen.has(lc)) continue;
      seen.add(lc);
      out.push({ ...m, home: h.slug });
    }
  }
  return out;
}

export function policyGuardrailSets() {
  const out = []; const seen = new Set();
  for (const h of cachedPolicyHomes()) {
    for (const s of h.doc.catalogs?.guardrailSets || []) {
      const id = `gp:${s.id}`;
      if (seen.has(id.toLowerCase())) continue;
      seen.add(id.toLowerCase());
      out.push({
        id, name: s.name, origin: `policy:${h.slug}`,
        settings: { honorProjectSettings: s.honorProjectSettings !== false, envScrub: s.envScrub === true,
          envAllowlist: [...s.envAllowlist], protectedPaths: [...s.protectedPaths], deny: [...s.deny] },
        createdAt: '1970-01-01T00:00:00.000Z', updatedAt: '1970-01-01T00:00:00.000Z',
      });
    }
  }
  return out;
}
