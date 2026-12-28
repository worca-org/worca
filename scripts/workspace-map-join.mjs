import { joinMap, synthBrief } from '../src/core/workspace-map/join.mjs';
import { outPath, readJsonInput, writeJson, writeText, workspaceOf, isObj, checkerFor, briefHead } from './workspace-map-io.mjs';
import { dirname, join } from 'node:path';
import { workspaceGraphEnricher } from '../src/core/workspace-map/graph.mjs';

const emptyCatalog = (name) => ({
  version: 1, workspace: { name }, members: {}, entries: [], aliasIndex: {}, ambiguousAliases: {}, 'consumes': {}, candidates: {},
  rejected: [], briefs: {}, errors: [],
});

export default async function ({ inputs, outputs, ctx, log }) {
  const mapPath = outPath(outputs, 'map');
  const briefPath = outPath(outputs, 'brief');
  const checker = checkerFor('synthesis', mapPath);
  const runId = typeof ctx?.runId === 'string' && ctx.runId ? ctx.runId : null;
  const ws = workspaceOf(ctx);
  const degrade = async (why, level = 'warn') => {
    log(level, why);
    await writeJson(mapPath, {
      version: 1, workspace: { name: ws?.name || 'Workspace' }, scannedAt: new Date().toISOString(), runId,
      members: [], edges: [], order: [], cycles: [], graph: { mode: 'none', file: null, nodes: 0, bridges: 0 },
      stats: { edges: 0, byKind: {}, byConfidence: {}, candidates: 0, candidatesConfirmed: 0, factsRejected: 0, testFacts: 0 },
      errors: [why],
    });
    await writeText(briefPath, `${briefHead('Workspace synthesis brief', 'map', mapPath, checker)}\nThe map could not be built: ${why}\n`);
    return { summary: `join degraded — ${why}` };
  };
  if (!ws) return degrade('this run spans no workspace (ctx.workspace is null)');
  try {
    const notes = [];
    let catalog = await readJsonInput(inputs?.catalog);
    if (!isObj(catalog)) {
      notes.push('catalog.json is missing or unreadable');
      catalog = emptyCatalog(ws.name || 'Workspace');
    }
    const usage = await readJsonInput(inputs?.usage);
    if (usage === null) notes.push('usage.json is missing or unreadable (static and candidate edges only)');
    for (const note of notes) log('warn', note);
    const enrich = workspaceGraphEnricher({
      members: ws.members.map((m) => ({ key: m.key, dir: m.dir, ...(m.workMode === 'folder' ? { workMode: 'folder' } : {}) })),
      outPath: join(dirname(mapPath), 'workspace-graph.json'),
    });
    const overrides = ctx?.workspace?.overrides ?? null;
    const map = await joinMap({ catalog, usage, runId, enrich, overrides });
    await writeJson(mapPath, map);
    await writeText(briefPath, synthBrief(map, { mapPath, checkerCmd: checker, overrides }));
    const members = Array.isArray(map?.members) ? map.members.length : 0;
    const edges = Array.isArray(map?.edges) ? map.edges.length : 0;
    return { summary: `map: ${members} members, ${edges} edges${notes.length ? ` — ${notes.join('; ')}` : ''}` };
  } catch (err) {
    return degrade(`workspaceMapJoin failed: ${err?.message || err}`, 'error');
  }
}
