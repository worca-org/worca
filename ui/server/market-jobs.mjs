// ui/server/market-jobs.mjs — installing from a marketplace: the jobs, and the plugin names a request may give.
import path from 'node:path';
import fs from 'node:fs';
import { safeErrorText } from '../../src/core/marketplaces.mjs';
import { pluginCurrentDir } from '../../src/core/plugins-lock.mjs';
import { normalizeManifest } from '../../src/core/plugin-manifest.mjs';
import { errText } from '../../src/shared/error-text.mjs';

export function createMarketJobs(ctx) {
// ---------------------------------------------------------------------------
// /api/plugins* -> plugin lifecycle, delegated to src/core/plugin-store.mjs /
// plugin-repo.mjs / plugin-config.mjs (spec §6). Thin wrappers: all policy
// (SHA pinning, symlink swap, uninstall guard, secret routing) lives in core.
// ---------------------------------------------------------------------------
// :name guard for every /api/plugins/:name route. Manifest names are kebab-case
// (normalizeManifest, plugin-manifest.mjs), so a value failing this regex can
// never contain '/' or '..' — pluginDir(name)/pluginCurrentDir(name) cannot
// escape the namespace — and it reads as "not found" (mirrors the AGENT_KEY_RE
// guard on /api/agents/:key). Existence = lockfile membership.
const PLUGIN_NAME_RE = /^[a-z0-9][a-z0-9-]*$/;

// :id guard for every /api/marketplaces/:id route. Real ids come from repoSlug
// (`<readable [A-Za-z0-9._-]>-<8 hex>`), so this regex admits every legitimate
// id and nothing path-like. The null-prototype map from readMarketplaces already
// blocks `__proto__`/`constructor` lookups in add/sync/remove; Object.hasOwn
// here is belt-and-suspenders.
const MARKETPLACE_ID_RE = /^[A-Za-z0-9._-]{1,100}$/;

// Load the installed manifest through the current/ symlink. null = broken
// install (missing/unparseable) — routes answer 409 "run doctor", not a crash.
function readInstalledManifest(name) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(pluginCurrentDir(name), 'worca-cc-plugin.json'), 'utf8'));
    const norm = normalizeManifest(raw, { dir: pluginCurrentDir(name) });
    return norm.ok ? norm.manifest : null;
  } catch {
    return null;
  }
}

// POST /api/marketplaces {url, progress:true} -> 202 {jobId, job} (CONTRACT §2.1–2.2, U3): the add as a job whose
// phases reach every tab as 'marketplace-add-changed'; GET /api/marketplaces/jobs/:id reads it. Refusals known up
// front answer at once, exactly as the blocking add. No abort (L6). A job carries what GET /api/marketplaces shows
// plus the typed url and a short error, URL credentials masked. Finished jobs are kept an hour.
const MARKET_JOBS = new Map();   // jobId -> { job: MarketplaceAddJob, marketId }
const MARKET_JOB_TTL_MS = 3600_000;
function pruneMarketJobs(now = Date.now()) {
  for (const [id, { job }] of MARKET_JOBS) {
    if (job.state !== 'running' && Date.parse(job.endedAt) + MARKET_JOB_TTL_MS <= now) MARKET_JOBS.delete(id);
  }
}
function marketJobFailure(err) {
  if (err?.code === 'EXISTS') return { code: 'EXISTS', error: safeErrorText(err.message), existing: err.existing ?? null };
  if (err?.syncError) return { code: err.syncError.code, error: err.syncError.message };
  return { code: typeof err?.code === 'string' ? err.code : 'ERROR', error: safeErrorText(errText(err)) };
}

return { PLUGIN_NAME_RE, MARKETPLACE_ID_RE, readInstalledManifest, MARKET_JOBS, pruneMarketJobs, marketJobFailure };
}
