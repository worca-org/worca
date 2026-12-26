import { effectiveEdges } from './overrides.mjs';

export function mapSummary(map, overrides) {
  if (!map || typeof map !== 'object') return null;
  const members = Array.isArray(map.members) ? map.members : [];
  const eff = effectiveEdges(map, overrides);
  const count = (state) => eff.filter((e) => e.state === state).length;
  const live = eff.filter((e) => e.state !== 'rejected' && e.state !== 'missing' && e.state !== 'stale');
  const kinds = new Map();
  for (const e of live) kinds.set(e.kind, (kinds.get(e.kind) || 0) + 1);
  return {
    scannedAt: typeof map.scannedAt === 'string' ? map.scannedAt : null,
    members: members.length,
    edges: live.length,
    gaps: members.filter((m) => m?.coverage?.level === 'none' || m?.coverage?.usageStatus === 'failed').length,
    confirmed: count('confirmed'),
    rejected: count('rejected'),
    manual: count('manual'),
    missing: count('missing'),
    stale: count('stale'),
    byKind: Object.fromEntries(kinds),
  };
}
