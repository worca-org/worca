import { persistPrBase, readPrState } from './runs/run-record.mjs';
import { prTargetsOfRun } from './runs/run-history.mjs';
import { prBaseOf } from './git-info.mjs';

export const PR_BASE_RETRY_MS = 10 * 60 * 1000;
const waitUntil = new Map();

const merged = (state) => String(state || '').toUpperCase() === 'MERGED';

export function prBaseWanted({ groups = [], chains = [] } = {}) {
  const ids = new Set();
  for (const g of groups || []) {
    if (!g || g.kind !== 'sequence') continue;
    const last = (g.members || []).filter((m) => m && !m.plans).pop();
    if (last && last.pipelineId && last.pr && last.pr.url && merged(last.pr.state) && !last.pr.base) ids.add(String(last.pipelineId));
  }
  for (const c of chains || []) {
    if (!c || !c.source) continue;
    const last = (c.members || [])[(c.members || []).length - 1];
    if (last && last.pipelineId && last.prUrl && merged(last.prState) && !last.prBase) ids.add(String(last.pipelineId));
  }
  return [...ids];
}

export async function fillPrBases(ids, { read = prBaseOf, now = Date.now } = {}) {
  let written = 0;
  for (const id of [...new Set(ids || [])]) {
    if ((waitUntil.get(id) || 0) > now()) continue;
    waitUntil.set(id, Infinity);
    let next = now() + PR_BASE_RETRY_MS;
    try {
      const known = readPrState(id);
      if (!known || !known.url || known.base) { waitUntil.delete(id); continue; }
      const t = prTargetsOfRun(id).find((x) => x.prUrl === known.url) || null;
      const res = await read({ projectDir: t ? t.projectDir : null, prUrl: known.url });
      if (res && res.ok && persistPrBase(id, known.url, res.base)) written++;
      if (res && res.ok) next = 0;
      else if (res && Number.isFinite(res.retryAt)) next = Math.max(next, res.retryAt);
    } catch (err) { console.error(`[worca] PR base of run ${id}: ${err?.message || err}`); }
    if (next) waitUntil.set(id, next); else waitUntil.delete(id);
  }
  return written;
}

export const _testing = { reset() { waitUntil.clear(); } };
