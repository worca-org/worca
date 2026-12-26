import { prepare } from '../db.mjs';
import { readTeamPolicyPrefs, writeTeamPolicyPrefs } from '../config.mjs';
import { TEXT_MAX } from './registry.mjs';

const uniq = (arr) => [...new Set((Array.isArray(arr) ? arr : []).filter((x) => typeof x === 'string' && x))];

export function cleanReason(v) {
  if (v == null) return null;
  const s = String(v).replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]+/g, ' ').replace(/ {2,}/g, ' ').trim();
  if (!s) return null;
  const chars = Array.from(s);
  return chars.length > TEXT_MAX ? chars.slice(0, TEXT_MAX).join('') : s;
}

export function readPolicyState(pipelineId) {
  if (!pipelineId) return {};
  try {
    const row = prepare('SELECT policy_state FROM pipelines WHERE id = ?').get(pipelineId);
    if (!row || !row.policy_state) return {};
    const v = JSON.parse(row.policy_state);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}

export function writePolicyState(pipelineId, patch = {}) {
  if (!pipelineId) return {};
  const cur = readPolicyState(pipelineId);
  const next = { ...cur, ...patch };
  // Why: Replaced, not merged, the lists forget that a person let the run pass its cap: it stops again.
  for (const k of ['overrides', 'exceeded', 'deviations']) {
    if (patch[k] !== undefined || cur[k] !== undefined) next[k] = uniq([...(cur[k] || []), ...(patch[k] || [])]);
  }
  if (patch.reason !== undefined) next.reason = cleanReason(patch.reason);
  next.at = new Date().toISOString();
  prepare('UPDATE pipelines SET policy_state = ? WHERE id = ?').run(JSON.stringify(next), pipelineId);
  return next;
}

export function hasPipelineOverride(pipelineId) {
  return (readPolicyState(pipelineId).overrides || []).includes('pipeline');
}

const ackKey = (home, windowStartMs) => `${String(home).toLowerCase()}|${windowStartMs}`;

export function readTotalAck(projectKey, home, windowStartMs) {
  const prefs = readTeamPolicyPrefs(projectKey);
  const acks = prefs?.acks && typeof prefs.acks === 'object' ? prefs.acks : {};
  const v = acks[ackKey(home, windowStartMs)];
  return v && typeof v === 'object' ? v : null;
}

export function setTotalAck(projectKey, home, windowStartMs, { reason = null, by = null } = {}) {
  const prefs = readTeamPolicyPrefs(projectKey);
  const acks = {};
  for (const [k, v] of Object.entries(prefs?.acks && typeof prefs.acks === 'object' ? prefs.acks : {})) {
    const ms = Number(k.split('|')[1]);
    if (Number.isFinite(ms) && ms >= windowStartMs) acks[k] = v;
  }
  acks[ackKey(home, windowStartMs)] = { at: new Date().toISOString(), reason: cleanReason(reason), ...(by ? { by } : {}) };
  writeTeamPolicyPrefs(projectKey, { acks });
  return acks[ackKey(home, windowStartMs)];
}
