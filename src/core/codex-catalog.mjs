import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CODEX_BUILTINS } from '../shared/builtin-models.mjs';
import { CODEX_PRICES, CODEX_DEFAULT_MODEL } from './list-prices.mjs';
import { CODEX_EFFORTS, CODEX_DEFAULT_EFFORTS } from './model-env.mjs';
import { deriveCodexRoleDefaults } from './role-defaults.mjs';

const CODEX_EFFORT_SET = new Set(CODEX_EFFORTS);

export const CODEX_CACHE_STALE_MS = 7 * 24 * 60 * 60 * 1000;

let defaultIds = null;
function codexDefaultIds() {
  return (defaultIds ??= new Set([CODEX_DEFAULT_MODEL, ...Object.values(deriveCodexRoleDefaults()).map((p) => p.model)]
    .map((id) => id.toLowerCase())));
}

export function codexModelLabel(id) {
  const s = String(id || '');
  if (!/^gpt-/i.test(s)) return s;
  const [, version = '', ...rest] = s.split('-');
  const word = (w) => (w ? w[0].toUpperCase() + w.slice(1) : w);
  return `GPT-${version}${rest.length ? ` ${rest.map(word).join(' ')}` : ''}`;
}

const CODEX_BUILTIN_EFFORTS = Object.freeze(Object.fromEntries(
  CODEX_BUILTINS.filter((m) => m.efforts).map((m) => [m.id, m.efforts])));

export const CODEX_BUILTIN_MODELS = Object.freeze(Object.keys(CODEX_PRICES).map((id) => Object.freeze({
  id, label: codexModelLabel(id), efforts: Object.freeze([...(CODEX_BUILTIN_EFFORTS[id] || CODEX_DEFAULT_EFFORTS)]),
})));

export function parseCodexModelsCache(raw) {
  let doc = raw;
  if (typeof raw === 'string') {
    try { doc = JSON.parse(raw); } catch { return null; }
  }
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.models)) return null;
  const ranked = [];
  for (let i = 0; i < doc.models.length; i += 1) {
    const m = doc.models[i];
    if (!m || typeof m !== 'object') continue;
    const id = typeof m.slug === 'string' ? m.slug.trim() : '';
    if (!id) continue;
    const hidden = typeof m.visibility === 'string' && m.visibility !== 'list';
    const priority = typeof m.priority === 'number' && Number.isFinite(m.priority) ? m.priority : Number.MAX_SAFE_INTEGER;
    const label = (typeof m.display_name === 'string' && m.display_name.trim()) || codexModelLabel(id);
    const listed = Array.isArray(m.supported_reasoning_levels);
    const rawEfforts = listed
      ? m.supported_reasoning_levels.map((r) => (typeof r === 'string' ? r : r?.effort)).filter((e) => typeof e === 'string' && CODEX_EFFORT_SET.has(e))
      : [];
    const seenEffort = new Set();
    const efforts = [];
    for (const e of rawEfforts) if (!seenEffort.has(e)) { seenEffort.add(e); efforts.push(e); }
    const contextWindow = Number.isInteger(m.context_window) && m.context_window > 0 ? m.context_window : null;
    ranked.push({
      hidden,
      priority,
      order: i,
      row: Object.freeze({
        id,
        label,
        efforts: Object.freeze(listed ? efforts : [...CODEX_DEFAULT_EFFORTS]),
        ...(contextWindow ? { contextWindow } : {}),
        ...(hidden ? { cacheHidden: true } : {}),
      }),
    });
  }
  ranked.sort((a, b) => (a.hidden - b.hidden) || (a.priority - b.priority) || (a.order - b.order));
  const out = [];
  const seen = new Set();
  for (const item of ranked) {
    const lc = item.row.id.toLowerCase();
    if (seen.has(lc)) continue;
    seen.add(lc);
    out.push(item.row);
  }
  return out.some((r) => !r.cacheHidden) ? Object.freeze(out) : null;
}

function resolveCodexHome({ codexHome, env = process.env } = {}) {
  if (typeof codexHome === 'string' && codexHome.trim()) return codexHome.trim();
  if (typeof env?.CODEX_HOME === 'string' && env.CODEX_HOME.trim()) return env.CODEX_HOME.trim();
  // Why: Plain `node --test` keeps the real HOME: no test may read the Codex files of this computer.
  if (env?.NODE_TEST_CONTEXT) return null;
  const home = (typeof env?.HOME === 'string' && env.HOME.trim()) || homedir();
  return home ? join(home, '.codex') : null;
}

let cacheEntry = null;

function readCacheEntry(opts = {}) {
  const dir = resolveCodexHome(opts);
  if (!dir) return null;
  const file = join(dir, 'models_cache.json');
  let st;
  try { st = statSync(file); } catch { return null; }
  if (!st.isFile()) return null;
  const key = `${file}\0${st.mtimeMs}\0${st.size}`;
  if (!cacheEntry || cacheEntry.key !== key) {
    let doc = null;
    try { doc = JSON.parse(readFileSync(file, 'utf8')); } catch { doc = null; }
    const fetched = typeof doc?.fetched_at === 'string' ? Date.parse(doc.fetched_at) : NaN;
    cacheEntry = { key, rows: parseCodexModelsCache(doc), fetchedAt: Number.isFinite(fetched) ? fetched : st.mtimeMs };
  }
  return cacheEntry.rows ? cacheEntry : null;
}

export function readCodexModelsCache(opts = {}) {
  return readCacheEntry(opts)?.rows ?? null;
}

export function codexBuiltinModels(opts = {}) {
  const entry = readCacheEntry(opts);
  if (!entry) return CODEX_BUILTIN_MODELS;
  const fresh = (opts.now ?? Date.now()) - entry.fetchedAt <= CODEX_CACHE_STALE_MS;
  const defaults = codexDefaultIds();
  const shown = (m) => {
    if (!m.cacheHidden || !defaults.has(m.id.toLowerCase())) return m;
    const { cacheHidden: _hidden, ...row } = m;
    return Object.freeze(row);
  };
  const rows = entry.rows.map(shown);
  const seen = new Set(rows.map((m) => m.id.toLowerCase()));
  for (const m of CODEX_BUILTIN_MODELS) {
    if (!seen.has(m.id.toLowerCase())) rows.push(fresh ? shown(Object.freeze({ ...m, cacheHidden: true })) : m);
  }
  return Object.freeze(rows);
}

export function isCodexBuiltinId(id, opts = {}) {
  const lc = typeof id === 'string' ? id.trim().toLowerCase() : '';
  if (!lc) return false;
  if (Object.hasOwn(CODEX_PRICES, lc)) return true;
  return codexBuiltinModels(opts).some((m) => m.id.toLowerCase() === lc);
}

export function _resetCodexCatalogCacheForTests() { cacheEntry = null; }
