// src/core/codex-catalog.mjs — Codex built-in model discovery from Codex CLI's local models_cache.json,
// with CODEX_PRICES as the deterministic static fallback.
// Zero-core-cycle leaf: imports only node built-ins, list-prices.mjs and model-env.mjs so config.mjs,
// settings.mjs, engines/codex.mjs and UI routes can all share one live view without circular imports.
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CODEX_PRICES } from './list-prices.mjs';
import { CODEX_EFFORTS, CODEX_DEFAULT_EFFORTS } from './model-env.mjs';

const CODEX_EFFORT_SET = new Set(CODEX_EFFORTS);

/** Human-readable display label for a Codex model id when no display_name is cached. */
export function codexModelLabel(id) {
  const s = String(id || '');
  if (!/^gpt-/i.test(s)) return s;
  const [, version = '', ...rest] = s.split('-');
  const word = (w) => (w ? w[0].toUpperCase() + w.slice(1) : w);
  return `GPT-${version}${rest.length ? ` ${rest.map(word).join(' ')}` : ''}`;
}

// Each built-in's efforts as codex-cli 0.177.1's models_cache.json listed them (2026-12-12, levels outside CODEX_EFFORTS
// left out). A built-in not listed here takes CODEX_DEFAULT_EFFORTS: its support is unknown.
const CODEX_BUILTIN_EFFORTS = Object.freeze({
  'gpt-6.3-astra': ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  'gpt-6.2-sol': ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  'gpt-6.2-astra': ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  'gpt-6.1-terra': ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  'gpt-6.1-sol': ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  'gpt-6-astra': ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  'gpt-6-sol': ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  'gpt-6-luna': ['low', 'medium', 'high', 'xhigh', 'max'],
  'gpt-5.6-sol': ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  'gpt-5.6-terra': ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  'gpt-5.6-luna': ['low', 'medium', 'high', 'xhigh', 'max'],
});

/** Deterministic static Codex built-ins derived from CODEX_PRICES (fallback when models_cache.json is absent). */
export const CODEX_BUILTIN_MODELS = Object.freeze(Object.keys(CODEX_PRICES).map((id) => Object.freeze({
  id, label: codexModelLabel(id), efforts: Object.freeze([...(CODEX_BUILTIN_EFFORTS[id] || CODEX_DEFAULT_EFFORTS)]),
})));

/**
 * Parse Codex CLI's `$CODEX_HOME/models_cache.json` document into visible model rows, sorted by priority.
 * Models with `visibility: "hide"` (or any visibility other than `"list"` when present) are omitted from the
 * visible list. Per-model `supported_reasoning_levels` are narrowed to CODEX_EFFORTS: a list with none of them
 * (`[]`, or only levels such as `none`) gives no efforts (the spawn then sends none); no list at all (support
 * unknown) gives CODEX_DEFAULT_EFFORTS. Pure; never throws.
 * @param {string|object} raw
 * @returns {Array<{id:string, label:string, efforts:readonly string[]}>|null}
 */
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
    if (typeof m.visibility === 'string' && m.visibility !== 'list') continue;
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
      priority,
      order: i,
      row: Object.freeze({
        id,
        label,
        efforts: Object.freeze(listed ? efforts : [...CODEX_DEFAULT_EFFORTS]),
        ...(contextWindow ? { contextWindow } : {}),
      }),
    });
  }
  ranked.sort((a, b) => (a.priority - b.priority) || (a.order - b.order));
  const out = [];
  const seen = new Set();
  for (const item of ranked) {
    const lc = item.row.id.toLowerCase();
    if (seen.has(lc)) continue;
    seen.add(lc);
    out.push(item.row);
  }
  return out.length ? Object.freeze(out) : null;
}

/** Resolve the Codex home to read models_cache.json from. Under `node:test`, skips the real `~/.codex`
 *  unless `CODEX_HOME` (or an explicit `codexHome`) is set, so unit tests never depend on host machine state. */
function resolveCodexHome({ codexHome, env = process.env } = {}) {
  if (typeof codexHome === 'string' && codexHome.trim()) return codexHome.trim();
  if (typeof env?.CODEX_HOME === 'string' && env.CODEX_HOME.trim()) return env.CODEX_HOME.trim();
  if (env?.NODE_TEST_CONTEXT) return null;
  const home = (typeof env?.HOME === 'string' && env.HOME.trim()) || homedir();
  return home ? join(home, '.codex') : null;
}

let cacheEntry = null; // { key, rows }

/** Read and cache `$CODEX_HOME/models_cache.json` keyed by path + mtime + size. Never throws; null when unavailable. */
export function readCodexModelsCache(opts = {}) {
  const dir = resolveCodexHome(opts);
  if (!dir) return null;
  const file = join(dir, 'models_cache.json');
  let st;
  try { st = statSync(file); } catch { return null; }
  if (!st.isFile()) return null;
  const key = `${file}\0${st.mtimeMs}\0${st.size}`;
  if (cacheEntry && cacheEntry.key === key) return cacheEntry.rows;
  let rows = null;
  try { rows = parseCodexModelsCache(readFileSync(file, 'utf8')); } catch { rows = null; }
  cacheEntry = { key, rows };
  return rows;
}

/**
 * Live Codex built-in models: when `$CODEX_HOME/models_cache.json` is present, emits Codex's visible
 * (`visibility: "list"`) models in priority order with their live display labels and per-model efforts,
 * followed by any static CODEX_PRICES rows omitted from the visible list marked `cacheHidden: true`
 * (kept in the catalog so existing pins/runs keep resolving while pickers hide them).
 * Falls back to `CODEX_BUILTIN_MODELS` when no cache file is available.
 */
export function codexBuiltinModels(opts = {}) {
  const cached = readCodexModelsCache(opts);
  if (!cached) return CODEX_BUILTIN_MODELS;
  const seen = new Set(cached.map((m) => m.id.toLowerCase()));
  const hiddenFallbacks = [];
  for (const m of CODEX_BUILTIN_MODELS) {
    if (!seen.has(m.id.toLowerCase())) hiddenFallbacks.push(Object.freeze({ ...m, cacheHidden: true }));
  }
  return Object.freeze([...cached, ...hiddenFallbacks]);
}

/** True when `id` is any known Codex built-in (live models_cache.json or static CODEX_PRICES), case-insensitive. */
export function isCodexBuiltinId(id, opts = {}) {
  const lc = typeof id === 'string' ? id.trim().toLowerCase() : '';
  if (!lc) return false;
  if (Object.hasOwn(CODEX_PRICES, lc)) return true;
  return codexBuiltinModels(opts).some((m) => m.id.toLowerCase() === lc);
}

export function _resetCodexCatalogCacheForTests() { cacheEntry = null; }
