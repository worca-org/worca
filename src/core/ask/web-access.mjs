import { askWeb } from '../settings.mjs';
import { cachedPolicyForKey } from '../policy/cache.mjs';
import { fieldsForRun, effectiveWebEnabled, capWebDomains } from '../policy/effective.mjs';
import { ANY_HOST } from '../web-allowlist.mjs';

export const WEB_OFF = Object.freeze({ enabled: false, allowedDomains: Object.freeze([]), search: null });

export function askWebAccess({ projectKey = null, chatHosts = [], readLocal = askWeb, policyFor = cachedPolicyForKey } = {}) {
  const local = readLocal(projectKey ? { projectKey } : undefined);
  let team = {};
  if (projectKey) { const p = policyFor(projectKey); if (p) team = fieldsForRun(p.doc) || {}; }
  const enabled = effectiveWebEnabled({ local: { value: local.enabled }, team: team['ask.webEnabled'] || null });
  if (!enabled) return { enabled: false, allowedDomains: [], search: null };
  const teamCap = Array.isArray(team['ask.webAllowedDomains']?.value) ? team['ask.webAllowedDomains'].value : null;
  const mine = local.anyHost ? [ANY_HOST] : [...local.allowedDomains, ...(Array.isArray(chatHosts) ? chatHosts : [])];
  return { enabled: true, allowedDomains: capWebDomains(mine, teamCap), search: local.search || null, teamCap };
}
