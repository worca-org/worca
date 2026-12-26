import { isBrowsableKind } from '../../shared/artifact-kinds.mjs';
import { ENDED_SET } from '../../shared/run-status.mjs';

export const RUN_CARD_TOP_FILES = 4;
export const RUN_CARD_ARTIFACTS = 6;
export const RUN_CARD_FINISHED = ENDED_SET;

export function runCardResults(raw, { top = RUN_CARD_TOP_FILES } = {}) {
  if (!raw || typeof raw !== 'object' || !raw.summary || typeof raw.summary !== 'object') return null;
  const s = raw.summary;
  const rows = [];
  let checks = 0;
  const take = (r, projectKey) => {
    if (!r || typeof r !== 'object') return;
    for (const list of [r.newFiles, r.changedFiles]) {
      for (const f of Array.isArray(list) ? list : []) if (f && typeof f.path === 'string' && f.path) rows.push({ f, projectKey });
    }
    if (Array.isArray(r.keyThingsToCheck)) checks += r.keyThingsToCheck.length;
  };
  if (raw.perProject && typeof raw.perProject === 'object') {
    for (const [key, r] of Object.entries(raw.perProject)) take(r, key);
  } else {
    take(raw, null);
  }
  const churn = (x) => (Number(x.f.added) || 0) + (Number(x.f.removed) || 0);
  const topFiles = rows
    .sort((a, b) => churn(b) - churn(a) || (a.f.path < b.f.path ? -1 : a.f.path > b.f.path ? 1 : 0))
    .slice(0, Math.max(0, top))
    .map(({ f, projectKey }) => ({
      path: f.path, additions: Number(f.added) || 0, deletions: Number(f.removed) || 0, status: String(f.status || ''),
      ...(f.binary ? { binary: true } : {}), ...(projectKey ? { projectKey } : {}),
    }));
  return {
    // Why: Deleted files are in filesChanged already: adding filesDeleted counts them twice.
    filesChanged: (Number(s.filesNew) || 0) + (Number(s.filesChanged) || 0),
    additions: Number(s.linesAdded) || 0,
    deletions: Number(s.linesRemoved) || 0,
    checks,
    topFiles,
  };
}

export function lastArtifactsWindow(rows, n = RUN_CARD_ARTIFACTS) {
  const total = (Array.isArray(rows) ? rows : []).filter((a) => a && isBrowsableKind(a.kind)).length;
  return { total, offset: Math.max(0, total - Math.max(0, n)) };
}
