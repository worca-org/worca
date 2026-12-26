export const NOT_WRITTEN_PATHS_MAX = 20;

export function writesProjectOf(manifest) {
  const nodes = manifest && manifest.graph && Array.isArray(manifest.graph.nodes) ? manifest.graph.nodes : null;
  if (!nodes) return true;
  const agents = nodes.filter((n) => n && n.kind === 'agent');
  if (!agents.length) return true;
  if (nodes.some((n) => n && n.kind === 'script')) return true;
  return !agents.every((n) => n.writesProject === false);
}

function recordUnchanged(rec, workMode) {
  if (!rec || typeof rec !== 'object') return false;
  if (workMode === 'folder') {
    const c = rec.changes && rec.changes.counts;
    return !!c && (c.added | 0) + (c.modified | 0) + (c.deleted | 0) === 0;
  }
  if (rec.sameAsSource === true) return !!rec.mergeBack && rec.mergeBack.merged === true && rec.mergeBack.commits === 0;
  return !!rec.branchDeleted && rec.branchDeleted.reason === 'unchanged';
}

function hasBuildStep(manifest) {
  const nodes = manifest && manifest.graph && Array.isArray(manifest.graph.nodes) ? manifest.graph.nodes : [];
  return nodes.some((n) => n && n.kind === 'agent' && n.progressStage === 'build');
}

export function nothingChangedOf({ manifest, workMode, scan = false, records } = {}) {
  if (scan || (workMode !== 'git' && workMode !== 'folder')) return false;
  if (!writesProjectOf(manifest)) return false;
  if (!hasBuildStep(manifest)) return false;
  const recs = Array.isArray(records) ? records : [];
  return recs.length > 0 && recs.every((r) => recordUnchanged(r, workMode));
}

export function notWrittenText(paths) {
  const list = Array.isArray(paths) ? paths : [];
  const n = list.length;
  const named = list.slice(0, NOT_WRITTEN_PATHS_MAX).join(', ');
  const rest = n > NOT_WRITTEN_PATHS_MAX ? ` and ${n - NOT_WRITTEN_PATHS_MAX} more` : '';
  const head = n === 1 ? '1 changed file was left uncommitted' : `${n} changed files were left uncommitted`;
  return `This run's steps do not change the project. ${head}: ${named}${rest}`;
}
