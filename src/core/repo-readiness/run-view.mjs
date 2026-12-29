import { evaluateReadiness } from './evaluate.mjs';
import { usageInputs } from './cache.mjs';
import { usedEngines } from './used.mjs';
import { buildReport } from './report.mjs';
import { DECLARED_ENGINES, engineSources } from './engines.mjs';
import { engineLabel } from '../../shared/engine-switch.mjs';
import { DEFAULT_CONTEXT_MAX_BYTES_PER_FILE, DEFAULT_CONTEXT_MAX_BYTES_TOTAL } from '../settings.mjs';
import { MEMORY_RULES_REL } from '../mount-folder.mjs';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { copyRegularFile } from '../regular-file.mjs';
import { join } from 'node:path';
import { readWorkspace, readWorkspaceMap } from '../workspaces.mjs';
import { workspaceStorePath } from '../store.mjs';
import { effectiveEdges } from '../../shared/workspace-map/overrides.mjs';
import { NIGHT_ACTOR } from '../night/config.mjs';
import { AUTO_ACTOR } from '../identity.mjs';
import { NETWORK_ACTOR } from '../network-wait.mjs';

export const RUN_VIEW_TIMEOUT_MS = 30_000;
export const DEFAULT_RUN_EXCLUDES = Object.freeze([MEMORY_RULES_REL, '.claude/skills/readiness-rubric', '.agents/skills/readiness-rubric']);

function staticFields() {
  const engines = [...DECLARED_ENGINES];
  return {
    engines,
    labels: Object.fromEntries(engines.map((e) => [e, engineLabel(e)])),
    sources: Object.fromEntries(engines.map((e) => {
      const { files, globs, firstNonEmpty } = engineSources(e);
      return [e, { files: [...files], globs: [...globs], firstNonEmpty: firstNonEmpty === true }];
    })),
    limits: { perFile: DEFAULT_CONTEXT_MAX_BYTES_PER_FILE, total: DEFAULT_CONTEXT_MAX_BYTES_TOTAL },
  };
}

export async function readinessForRun({ dir, projectKey, projectDir, runEngine = 'claude', folder = false, ignore = [],
  exclude = DEFAULT_RUN_EXCLUDES, timeoutMs = RUN_VIEW_TIMEOUT_MS } = {}) {
  const fixed = staticFields();
  try {
    const base = await evaluateReadiness({ dir, projectKey, ignore, folder, timeoutMs, committed: folder ? null : { exclude } });
    const usage = usageInputs({ projectKey, projectDir: projectDir || dir, runEngine });
    const used = usedEngines({ engines: Object.keys(base.engines || {}), files: base.files || {}, ...usage });
    const report = buildReport(base, used);
    const judged = Object.entries(used).filter(([, u]) => u.used).map(([name]) => name);
    if (base.partial) return { ...fixed, judged, report, error: 'the chip\'s facts could not be collected (git timed out or failed)' };
    return { ...fixed, judged, report };
  } catch (err) {
    return { ...fixed, judged: [runEngine], report: null, error: String(err?.message || err) };
  }
}

const RUN_GRAPH_FILE = 'readiness-workspace-graph.json';
const STANDING = new Set(['auto', 'confirmed', 'manual']);
const oneLine = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');

export async function workspaceMapForRun(id, { pipelineDir } = {}) {
  if (!id || typeof id !== 'string') return null;
  const stored = await readWorkspaceMap(id);
  if (!stored || !stored.map) return null;
  const edges = effectiveEdges(stored.map, stored.overrides)
    .filter((e) => STANDING.has(e.state))
    .map((e) => {
      const display = oneLine(e.display) || e.kind;
      const detail = oneLine(e.detail);
      return { from: e.from, to: e.to, kind: e.kind, how: detail ? `${display} (${detail})` : display,
        confidence: e.state === 'manual' ? 'manual' : (typeof e.confidence === 'string' && e.confidence ? e.confidence : 'inferred') };
    });
  const graph = join(workspaceStorePath(id), 'workspace-graph.json');
  const ws = await readWorkspace(id);
  let graphPath = existsSync(graph) ? graph : null;
  if (graphPath && pipelineDir) {
    const copy = join(pipelineDir, RUN_GRAPH_FILE);
    if (!existsSync(copy)) {
      const ok = await mkdir(pipelineDir, { recursive: true }).then(() => copyRegularFile(graph, copy)).then(() => true, () => false);
      graphPath = ok ? copy : null;
    } else graphPath = copy;
  }
  return { edges, description: typeof ws?.description === 'string' ? ws.description : '', graphPath };
}

export const CARD_A_FORM = 'readiness-confirm';

export function cardAOf(rows) {
  let by = null;
  for (const r of Array.isArray(rows) ? rows : []) {
    if (r?.ask?.form !== CARD_A_FORM || !r.formAnswer) continue;
    const actor = typeof r.answeredBy === 'string' ? r.answeredBy.trim() : '';
    if (actor === NIGHT_ACTOR || r.formAnswer.answeredBy === 'away') by = 'away';
    else if (!actor || actor === AUTO_ACTOR || actor === NETWORK_ACTOR) by = null;
    else by = 'user';
  }
  return { by };
}
