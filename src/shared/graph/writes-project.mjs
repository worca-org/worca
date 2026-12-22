// src/shared/graph/writes-project.mjs — does a run change the project? (07-3, C18.6, README S29)
// An agent declares `"writesProject": false` in its sidecar; the manifest's agent cell carries it (manifest.mjs).
// A run counts as unchanged only when its manifest has a build step (an agent cell with progressStage 'build').
// The question is asked of the run's own manifest, so a resumed run answers as it started. General: nothing here
// reads a workflow's id or name. Pure, no imports.

/** At most this many changed paths are named in the audit sentence; the rest are counted. */
export const NOT_WRITTEN_PATHS_MAX = 20;

/**
 * False only when the graph has at least one agent, every agent cell says `writesProject: false`, and no node is a
 * script (a script may write anything). True otherwise: no manifest, an empty graph, a cell without the key.
 * @param {object|null|undefined} manifest the run's stepper manifest ({ graph: { nodes } })
 * @returns {boolean}
 */
export function writesProjectOf(manifest) {
  const nodes = manifest && manifest.graph && Array.isArray(manifest.graph.nodes) ? manifest.graph.nodes : null;
  if (!nodes) return true;
  const agents = nodes.filter((n) => n && n.kind === 'agent');
  if (!agents.length) return true;
  if (nodes.some((n) => n && n.kind === 'script')) return true;
  return !agents.every((n) => n.writesProject === false);
}

/** One branch record's positive evidence that the run delivered nothing (anything doubtful counts as delivered). */
function recordUnchanged(rec, workMode) {
  if (!rec || typeof rec !== 'object') return false;
  if (workMode === 'folder') {
    const c = rec.changes && rec.changes.counts;
    return !!c && (c.added | 0) + (c.modified | 0) + (c.deleted | 0) === 0;
  }
  if (rec.sameAsSource === true) return !!rec.mergeBack && rec.mergeBack.merged === true && rec.mergeBack.commits === 0;
  return !!rec.branchDeleted && rec.branchDeleted.reason === 'unchanged';
}

/** True when the manifest has an agent cell staged 'build' (unknown or older manifests: false). */
function hasBuildStep(manifest) {
  const nodes = manifest && manifest.graph && Array.isArray(manifest.graph.nodes) ? manifest.graph.nodes : [];
  return nodes.some((n) => n && n.kind === 'agent' && n.progressStage === 'build');
}

/**
 * True when a run whose manifest has a build step (an agent cell with `progressStage: 'build'`) and whose workflow writes the project worked on a repository or folder and every one of its records says
 * it delivered nothing. A workspace scan, a no-project run, no records, or any doubtful record: false.
 * @param {{ manifest: object|null, workMode: string, scan?: boolean, records: object[] }} a
 * @returns {boolean}
 */
export function nothingChangedOf({ manifest, workMode, scan = false, records } = {}) {
  if (scan || (workMode !== 'git' && workMode !== 'folder')) return false;
  if (!writesProjectOf(manifest)) return false;
  if (!hasBuildStep(manifest)) return false;
  const recs = Array.isArray(records) ? records : [];
  return recs.length > 0 && recs.every((r) => recordUnchanged(r, workMode));
}

/**
 * The audit sentence for files changed anyway by a run whose steps do not change the project.
 * @param {string[]} paths the changed paths (a rename's new path only)
 * @returns {string}
 */
export function notWrittenText(paths) {
  const list = Array.isArray(paths) ? paths : [];
  const n = list.length;
  const named = list.slice(0, NOT_WRITTEN_PATHS_MAX).join(', ');
  const rest = n > NOT_WRITTEN_PATHS_MAX ? ` and ${n - NOT_WRITTEN_PATHS_MAX} more` : '';
  const head = n === 1 ? '1 changed file was left uncommitted' : `${n} changed files were left uncommitted`;
  return `This run's steps do not change the project. ${head}: ${named}${rest}`;
}
