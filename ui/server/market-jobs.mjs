import path from 'node:path';
import fs from 'node:fs';
import { safeErrorText } from '../../src/core/marketplaces.mjs';
import { pluginCurrentDir } from '../../src/core/plugins-lock.mjs';
import { normalizeManifest } from '../../src/core/plugin-manifest.mjs';
import { errText } from '../../src/shared/error-text.mjs';

export function createMarketJobs(ctx) {
const PLUGIN_NAME_RE = /^[a-z0-9][a-z0-9-]*$/;

const MARKETPLACE_ID_RE = /^[A-Za-z0-9._-]{1,100}$/;

function readInstalledManifest(name) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(pluginCurrentDir(name), 'worca-cc-plugin.json'), 'utf8'));
    const norm = normalizeManifest(raw, { dir: pluginCurrentDir(name) });
    return norm.ok ? norm.manifest : null;
  } catch {
    return null;
  }
}

const MARKET_JOBS = new Map();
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
