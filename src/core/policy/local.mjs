import { createRequire } from 'node:module';
import {
  readSettings, pipelineCostLimitUsd, totalCostLimitUsd, costLimitResetPeriod, humanRateUsdPerHour, askMaxTurns, askMaxBudgetUsd, hideBuiltinModels, askWeb,
  modelRolesSetting,
} from '../settings.mjs';
import { hasProjectSetting, resolveSetting } from '../settings-cascade.mjs';
import { readConfigRow, readTeamMetricsPrefs } from '../config.mjs';
import { projectKey } from '../store.mjs';
import { readPluginsLock } from '../plugins-lock.mjs';
import { readMarketplaces, writeMarketplaces, normalizeMarketplaceUrl, marketplaceId, addMarketplace } from '../marketplaces.mjs';
import { fieldsForRun } from './effective.mjs';
import { semverAtLeast } from './registry.mjs';
import { effectiveNightConfigLocalOnly } from '../night/effective.mjs';
import { NIGHT_FIELDS } from '../night/config.mjs';
import { cachedPolicyHomes } from './cache.mjs';
import { readMcpStore } from '../mcp/store.mjs';
import { loadCatalog } from '../mcp/catalog.mjs';
import { teamRows, teamSkillRows } from '../mcp/team.mjs';
import { hostContext, requiredSkillsOf } from '../mcp/registry.mjs';
import { loadSkillCatalog } from '../skills-registry/catalog.mjs';
import { parseJsonOr } from '../json-file.mjs';

export const WORCA_VERSION = createRequire(import.meta.url)('../../../package.json').version;

export function localSnapshot(projectDir = null) {
  const raw = readSettings();
  const has = (k) => raw[k] !== undefined && raw[k] !== null && raw[k] !== '';
  const proj = (id) => !!projectDir && hasProjectSetting(id, projectDir);
  const web = askWeb(projectDir);
  const pipeCap = pipelineCostLimitUsd(projectDir);
  const rate = humanRateUsdPerHour(projectDir);
  const out = {
    'cost.pipelineLimitUsd': { value: pipeCap, set: pipeCap != null },
    'cost.totalLimitUsd': { value: totalCostLimitUsd(), set: totalCostLimitUsd() != null },
    'cost.resetPeriod': { value: costLimitResetPeriod(), set: has('costLimitResetPeriod') },
    'cost.humanRateUsd': { value: rate, set: rate != null },
    'ask.maxTurns': { value: askMaxTurns(projectDir), set: has('askMaxTurns') || proj('askMaxTurns') },
    'ask.maxBudgetUsd': { value: askMaxBudgetUsd(projectDir), set: raw.askMaxBudgetUsd !== undefined || proj('askMaxBudgetUsd') },
    'ask.webEnabled': { value: web.enabled, set: typeof raw.askWeb?.enabled === 'boolean' || proj('askWeb') },
    'ask.webAllowedDomains': { value: web.allowedDomains, set: web.allowedDomains.length > 0 },
    'models.hideBuiltins': { value: hideBuiltinModels(), set: has('hideBuiltinModels') || raw.hideBuiltinModelsChosen === true },
    'models.roles': { value: modelRolesSetting(), set: Object.keys(modelRolesSetting()).length > 0 },
    'setup.uiLevel': { value: raw.uiLevel ?? null, set: has('uiLevel') },
    'setup.autoPrDescription': { value: raw.autoGeneratePrDescription ?? null, set: typeof raw.autoGeneratePrDescription === 'boolean' },
    'setup.smartNaming': { value: raw.smartNaming ?? null, set: has('smartNaming') },
    'setup.runEngine': { value: raw.runEngine ?? null, set: has('runEngine') },
    'setup.sync': { value: raw.sync ?? null, set: has('sync') },
    'setup.networkWait': { value: raw.networkWait ?? null, set: has('networkWait') },
    'plugins.marketplaces': { value: Object.values(readMarketplaces().marketplaces).map((m) => m.url), set: true },
    'plugins.required': { value: Object.entries(readPluginsLock()).map(([name, e]) => ({ name, version: e?.version ?? null, enabled: e?.enabled !== false })), set: true },
  };
  if (projectDir) {
    const key = projectKey(projectDir);
    const row = readConfigRow(key);
    const active = row && typeof row.active_workflow_id === 'string' ? row.active_workflow_id.trim() : '';
    out['workflows.default'] = { value: active || null, set: !!active };
    out['run.humanInLoop'] = { value: !(row && row.human_in_loop === 0), set: !!row && row.human_in_loop === 0 };
    const steps = row ? parseJsonOr(row.steps, {}, { accept: 'value' }) : {};
    out['models.steps'] = { value: steps && typeof steps === 'object' ? steps : {}, set: !!steps && Object.keys(steps).length > 0 };
    const tm = readTeamMetricsPrefs(key);
    out['metrics.record'] = { value: tm ? tm.record !== false : null, set: !!tm && tm.record === false };
    out['pr.open'] = { value: resolveSetting('pr.open', { projectDir }).layers.project ?? null, set: proj('pr.open') };
  }
  const { config: nc, sources: ns } = effectiveNightConfigLocalOnly(projectDir);
  for (const f of NIGHT_FIELDS) out[`night.${f}`] = { value: nc[f], set: ns[f] === 'project' || ns[f] === 'user' };
  return out;
}

export function installedPluginsMap() {
  const out = {};
  for (const [name, e] of Object.entries(readPluginsLock())) out[name] = { version: e?.version ?? null, enabled: e?.enabled !== false, via: e?.via ?? null };
  return out;
}

export function pluginRequirements(homes) {
  const installed = installedPluginsMap();
  const byName = new Map();
  for (const h of homes || []) {
    const f = fieldsForRun(h.doc);
    for (const p of f['plugins.required']?.value || []) {
      const cur = byName.get(p.name) || { name: p.name, marketplace: p.marketplace ?? null, minVersion: null, config: null, homes: [] };
      if (p.minVersion && (!cur.minVersion || semverAtLeast(p.minVersion, cur.minVersion))) cur.minVersion = p.minVersion;
      if (p.config && !cur.config) cur.config = p.config;
      if (!cur.marketplace && p.marketplace) cur.marketplace = p.marketplace;
      if (!cur.homes.includes(h.slug)) cur.homes.push(h.slug);
      byName.set(p.name, cur);
    }
  }
  const out = [];
  for (const req of byName.values()) {
    const have = installed[req.name] || null;
    let state = 'ok';
    if (!have) state = 'missing';
    else if (have.enabled === false) state = 'disabled';
    else if (req.minVersion && have.version && !semverAtLeast(have.version, req.minVersion)) state = 'outdated';
    out.push({ ...req, installed: have, state });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export async function mcpRequirements(homes = cachedPolicyHomes()) {
  const listing = (homes || []).filter((h) => h.doc?.fields?.['mcp.required']?.value?.length);
  if (!listing.length) return [];
  try {
    const snapshot = await readMcpStore();
    const catalog = await loadCatalog(snapshot);
    return listing.flatMap((h) => teamRows({ slug: h.slug, sha: h.sha ?? null, doc: h.doc }, {
      ...hostContext(), catalog, snapshot,
      pluginStates: Object.fromEntries(pluginRequirements([h]).map((r) => [r.name, r.state])),
    }));
  } catch (err) {
    console.warn(`[worca] mcp: team requirements skipped: ${err.message}`);
    return [];
  }
}

export async function skillRequirements(homes = cachedPolicyHomes()) {
  const listing = (homes || []).filter((h) => requiredSkillsOf(h.doc).length);
  if (!listing.length) return [];
  try {
    const snapshot = await readMcpStore();
    const catalog = await loadSkillCatalog();
    return listing.flatMap((h) => teamSkillRows({ slug: h.slug, sha: h.sha ?? null, doc: h.doc }, {
      catalog, snapshot, pluginStates: Object.fromEntries(pluginRequirements([h]).map((r) => [r.name, r.state])),
    }));
  } catch (err) {
    console.warn(`[worca] skills: team requirements skipped: ${err.message}`);
    return [];
  }
}

export async function withMcpLocal(local, home) {
  const rows = await mcpRequirements([home]);
  if (rows.length) local['mcp.required'] = { value: rows.filter((x) => x.working).map((x) => x.running), set: true };
  const skills = await skillRequirements([home]);
  if (skills.length) local['skills.required'] = { value: skills.filter((x) => x.working).map((x) => ({ plugin: x.plugin, skill: x.name })), set: true };
  return local;
}

export function blockedPluginFindings(homes) {
  const installed = installedPluginsMap();
  const out = [];
  for (const h of homes || []) {
    for (const name of fieldsForRun(h.doc)['plugins.blocked']?.value || []) {
      const have = installed[name];
      if (have && have.enabled !== false) out.push({ name, home: h.slug });
    }
  }
  return out;
}

export function marketplaceSeedCandidates(homes, state = readMarketplaces()) {
  const seeded = new Set(Array.isArray(state.policySeeded) ? state.policySeeded : []);
  const present = new Set(Object.values(state.marketplaces).map((m) => m.url));
  const out = new Map();
  for (const h of homes || []) {
    for (const raw of fieldsForRun(h.doc)['plugins.marketplaces']?.value || []) {
      const url = normalizeMarketplaceUrl(raw);
      if (!url || present.has(url) || seeded.has(url)) continue;
      const cur = out.get(url) || { url, homes: [] };
      if (!cur.homes.includes(h.slug)) cur.homes.push(h.slug);
      out.set(url, cur);
    }
  }
  return [...out.values()];
}

export async function seedPolicyMarketplaces(homes, { add = addMarketplace } = {}) {
  if (!homes?.length) return [];
  const results = [];
  for (const c of marketplaceSeedCandidates(homes, readMarketplaces({ toChange: true }))) {
    let entry = null; let error = null;
    try { entry = await add(c.url); }
    catch (err) {
      if (err?.code === 'GIT_MISSING') { results.push({ url: c.url, homes: c.homes, added: false, error: err.message }); continue; }
      if (err?.code === 'EXISTS') entry = readMarketplaces().marketplaces[marketplaceId(c.url)] || null; else error = String(err?.message || err);
    }
    const state = readMarketplaces({ toChange: true });
    const seeded = new Set(Array.isArray(state.policySeeded) ? state.policySeeded : []);
    seeded.add(c.url);
    writeMarketplaces({ ...state, policySeeded: [...seeded] });
    results.push({ url: c.url, homes: c.homes, added: !!entry && !error, error });
  }
  return results;
}
