// src/core/results.mjs
// Layer 1 (mechanical) results view: pure deterministic assembler + git-backed
// builder + persistence/read accessors. No model call in this path — rebuilding
// assembleResults on the same patch + reviews yields byte-identical JSON.
import { join } from 'node:path';
import { recordArtifact } from './runs/artifact-index.mjs';
import { resolvePipelineId } from './runs/run-rows.mjs';
import { readPipelineExtras } from './runs/run-record.mjs';
import { latestChecklist, checklistTally } from '../shared/review/checklist.mjs';
import { CHANGES_PATCH_FILE } from './project-kind.mjs';
import { writeFileAtomic } from './fs-atomic.mjs';
import { readRegularText } from './regular-file.mjs';

const NEW_STATUS = new Set(['A', 'C']);

export const RESULTS_FILE = 'results.json';
export const DIFF_PATCH_FILE = 'diff-patch.patch';
export const OVERVIEW_FILE = 'overview.json';

/** Canonical retained-work patch filename; a null/empty key yields the bare name. */
export function retainedWorkPatchName(projectKey = null) {
  const suffix = projectKey ? `-${String(projectKey).replace(/[^a-zA-Z0-9._-]+/g, '-')}` : '';
  return `retained-work${suffix}.patch`;
}

/** Bucket name-status rows into new/changed and sum line counts from numstat. */
export function bucketFiles(nameStatus, numstat) {
  const newFiles = [];
  const changedFiles = [];
  let linesAdded = 0, linesRemoved = 0, filesDeleted = 0;
  for (const row of nameStatus) {
    const n = numstat.get(row.path) || { added: 0, removed: 0, binary: false };
    linesAdded += n.added; linesRemoved += n.removed;
    if (row.status === 'D') filesDeleted += 1;
    const base = { path: row.path, status: row.status };
    if (!n.binary) { base.added = n.added; base.removed = n.removed; } else base.binary = true;
    if (NEW_STATUS.has(row.status)) {
      newFiles.push(base);
    } else {
      if (row.from) base.from = row.from;
      base.issues = [];
      changedFiles.push(base);
    }
  }
  newFiles.sort((a, b) => a.path.localeCompare(b.path));
  changedFiles.sort((a, b) => a.path.localeCompare(b.path));
  return {
    newFiles,
    changedFiles,
    counts: {
      filesNew: newFiles.length,
      filesChanged: changedFiles.length,
      filesDeleted,
      linesAdded,
      linesRemoved,
    },
  };
}

/** Keep only the highest-cycle review row per kind. */
function latestPerKind(reviews) {
  const byKind = new Map();
  for (const r of reviews) {
    const cur = byKind.get(r.kind);
    if (!cur || r.cycle > cur.cycle) byKind.set(r.kind, r);
  }
  return [...byKind.values()];
}

const SEV_RANK = { critical: 0, major: 1 };

/** Critical+major issues, latest cycle per kind, deduped by severity|title, sorted. */
export function selectKeyChecks(reviews) {
  const latest = latestPerKind(reviews);
  const seen = new Map(); // key -> check
  let seq = 0;
  for (const row of latest) {
    for (const iss of row.issues || []) {
      if (iss.severity !== 'critical' && iss.severity !== 'major') continue;
      const key = `${iss.severity}|${(iss.title || '').toLowerCase()}`;
      const existing = seen.get(key);
      if (existing) {
        if (!existing.kind.split(',').includes(row.kind)) existing.kind += `,${row.kind}`;
        continue;
      }
      seen.set(key, {
        id: `check-${seq++}`,
        severity: iss.severity,
        title: iss.title,
        detail: iss.detail,
        location: iss.location,
        kind: row.kind,
        cycle: row.cycle,
      });
    }
  }
  return [...seen.values()].sort((a, b) =>
    (SEV_RANK[a.severity] - SEV_RANK[b.severity]) ||
    (Number(a.id.slice(6)) - Number(b.id.slice(6))));
}

/** Minor+suggestion issues from the latest cycle per kind. */
export function splitNitpicks(reviews) {
  const out = [];
  for (const row of latestPerKind(reviews)) {
    for (const iss of row.issues || []) {
      if (iss.severity === 'minor' || iss.severity === 'suggestion') {
        out.push({ severity: iss.severity, title: iss.title, kind: row.kind });
      }
    }
  }
  return out;
}

function basename(p) { const i = p.lastIndexOf('/'); return i < 0 ? p : p.slice(i + 1); }

/** Best-effort substring link of checks to changed/new files. Mutates both. */
export function linkIssues(checks, files) {
  const all = [...files.changedFiles, ...files.newFiles];
  for (const c of checks) {
    if (!c.location) continue;
    const hit = all.find((f) => c.location.includes(f.path) || c.location.includes(basename(f.path)));
    if (hit) {
      c.file = hit.path;
      if (Array.isArray(hit.issues)) hit.issues.push(c.id);
    }
  }
}

/** Build the full single-project results object. Pure + deterministic. */
export function assembleResults({ nameStatus, numstat, reviews }) {
  const files = bucketFiles(nameStatus, numstat);
  const keyThingsToCheck = selectKeyChecks(reviews);
  const nitpicks = splitNitpicks(reviews);
  linkIssues(keyThingsToCheck, files);
  const latest = latestChecklist(reviews);   // spec D7: a shaped run's last checklist, for the Chat tally
  return {
    summary: {
      ...files.counts,
      blockingIssues: keyThingsToCheck.length,
      nitpicks: nitpicks.length,
    },
    newFiles: files.newFiles,
    changedFiles: files.changedFiles,
    keyThingsToCheck,
    nitpicks,
    ...(latest ? { checklist: { ...checklistTally(latest.checklist), cycle: latest.cycle } } : {}),
  };
}

/** Map [{projectKey, results}] -> { <projectKey>: results }. */
export function buildPerProject(members) {
  const out = {};
  for (const m of members) out[m.projectKey] = m.results;
  return out;
}

/** The diff text of a run over several projects: each project's patch below a line with its key. */
export const joinMemberPatches = (parts) => parts.map((p) => `# ${p.key}\n${p.patch}`).join('\n\n');

/** joinMemberPatches the other way: project key -> its patch, the same bytes. No line of a git patch starts with "# ". */
export function splitMemberPatches(text) {
  const heads = [...text.matchAll(/(?<![^\n])# (\S+)\n/g)];
  return new Map(heads.map((h, i) => {
    const start = h.index + h[0].length;
    return [h[1], text.slice(start, i + 1 < heads.length ? Math.max(start, heads[i + 1].index - 2) : undefined)];
  }));
}

/**
 * What an earlier end of this run saved of the projects `keys`: [{ projectKey, results, patch }], patch null for one the
 * diff does not name. The entry says `carriedOver`: it shows work that nothing can measure any more, and that no branch
 * has to hold (run-state.mjs frozenSummary).
 */
export async function savedMemberParts(pipelineDir, keys) {
  if (!keys.length) return [];
  const read = async (file) => { try { return await readRegularText(join(pipelineDir, file)); } catch { return ''; } };
  let saved = null;
  // Why: A missing file reads as '' and does not parse: a throw here loses the results of every project.
  try { saved = JSON.parse(await read(RESULTS_FILE))?.perProject; } catch { /* none, or not readable: nothing to carry */ }
  const patches = splitMemberPatches(await read(DIFF_PATCH_FILE));
  return keys.filter((k) => saved && Object.hasOwn(saved, k) && saved[k]?.summary)
    .map((k) => ({ projectKey: k, results: { ...saved[k], carriedOver: true }, patch: patches.get(k) ?? null }));
}

/** Sum member summaries into one workspace-level summary. */
export function rollupSummary(perProject) {
  const keys = ['filesNew', 'filesChanged', 'filesDeleted', 'linesAdded', 'linesRemoved', 'blockingIssues', 'nitpicks'];
  const s = Object.fromEntries(keys.map((k) => [k, 0]));
  for (const r of Object.values(perProject)) for (const k of keys) s[k] += (r.summary?.[k] || 0);
  return s;
}

/** Write results.json into the pipeline dir and index it (best-effort index). */
export async function persistResults(pipelineDir, results) {
  if (!pipelineDir || !results) return;
  await writeFileAtomic(join(pipelineDir, RESULTS_FILE), JSON.stringify(results, null, 2));
  const id = resolvePipelineId(pipelineDir);
  if (id) recordArtifact(id, 'results', RESULTS_FILE);
}

/** Write the unified diff patch into the pipeline dir and index it. */
export async function persistDiffPatch(pipelineDir, patch) {
  if (!pipelineDir || patch == null) return;
  await writeFileAtomic(join(pipelineDir, DIFF_PATCH_FILE), String(patch));
  const id = resolvePipelineId(pipelineDir);
  if (id) recordArtifact(id, 'diff-patch', DIFF_PATCH_FILE);
}

/**
 * Spec §6 shared context bundle for a finished run — the substrate for the
 * overview agent and a future Q&A agent. `dir` is the absolute pipeline dir.
 */
export async function readRunContextBundle(dir, pipelineId) {
  // the pipeline dir is agent-writable: never read through a link planted there
  const read = async (f) => { try { return await readRegularText(join(dir, f)); } catch { return null; } };
  const resultsTxt = await read(RESULTS_FILE);
  return {
    diffPatch: (await read(DIFF_PATCH_FILE)) ?? (await read(CHANGES_PATCH_FILE)),
    results: resultsTxt ? JSON.parse(resultsTxt) : null,
    reviews: readPipelineExtras(pipelineId).reviews || [],
    audit: null, // audit markdown is rebuilt by buildAuditMarkdown at the API layer
  };
}
