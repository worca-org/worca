import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { projectStorePath, workspaceStorePath } from './store.mjs';
import { readRegularTextSync } from './regular-file.mjs';
import { hasSqliteTable } from './sqlite.mjs';
import { estimateStepHours, proseWords, jsonItems, roundHours } from '../shared/human-estimate.mjs';

const TERMINAL = "('done','error','stopped')";
const SKIP_JSON = new Set(['results.json', 'run.json', 'memory.json']);
const MD_DIR_RE = /^(plans|reviews)\//;
const VERSION_RE = /-v(\d+)\.md$/i;

function readTextSafe(path) { try { return readRegularTextSync(path); } catch { return null; } }

function pipelineDirFor(root, id, cache) {
  if (!cache.has(root)) {
    let names = [];
    try { names = readdirSync(join(root, 'pipelines')); } catch {}
    cache.set(root, names);
  }
  const name = cache.get(root).find((n) => n.endsWith(`-${id}`));
  return name ? join(root, 'pipelines', name) : null;
}

const producer = (over) => ({ nodeKind: 'agent', agent: { runnerType: 'producer' }, cycle: 1, code: null, outputs: [], reads: null, ...over });

function defaultRootFor(row) {
  try {
    return row.target === 'workspace' && row.workspace_key ? workspaceStorePath(row.workspace_key) : projectStorePath(row.project_key);
  } catch { return null; }
}

export function backfillHumanHours(db, { rootFor = defaultRootFor } = {}) {
  if (!hasSqliteTable(db, 'artifacts') || !hasSqliteTable(db, 'reviews')) return { runs: 0, credited: 0 };
  const rows = db.prepare(`SELECT id, project_key, workspace_key, target FROM pipelines
    WHERE status IN ${TERMINAL} AND human_hours = 0`).all();
  const hasStepEstimate = db.prepare('SELECT 1 AS n FROM pipeline_steps WHERE pipeline_id = ? AND human_hours IS NOT NULL LIMIT 1');
  const reviews = db.prepare('SELECT verdict FROM reviews WHERE pipeline_id = ? ORDER BY rowid');
  const artifacts = db.prepare('SELECT kind, rel_path FROM artifacts WHERE pipeline_id = ? ORDER BY rowid');
  const update = db.prepare('UPDATE pipelines SET human_hours = ? WHERE id = ?');
  const dirCache = new Map();
  let credited = 0;
  for (const row of rows) {
    try {
      if (hasStepEstimate.get(row.id)) continue;
      const root = rootFor(row);
      if (!root) continue;
      const pdir = pipelineDirFor(root, row.id, dirCache);
      const pseudo = [];
      let diffLines = 0;
      const results = pdir ? readTextSafe(join(pdir, 'results.json')) : null;
      if (results) {
        try {
          const s = JSON.parse(results)?.summary || {};
          const ins = s.linesAdded | 0; const del = s.linesRemoved | 0;
          diffLines = ins + del;
          pseudo.push(producer({ code: { files: (s.filesNew | 0) + (s.filesChanged | 0), insertions: ins, deletions: del } }));
        } catch {}
      }
      for (const a of artifacts.all(row.id)) {
        const rel = String(a.rel_path || '');
        if (rel.endsWith('.md') && MD_DIR_RE.test(rel)) {
          const text = readTextSafe(join(root, ...rel.split('/')));
          if (text == null) continue;
          const m = VERSION_RE.exec(rel);
          pseudo.push(producer({ cycle: m ? Math.max(1, Number(m[1]) - 1) : 1, outputs: [{ type: 'md', words: proseWords(text), revision: !!m }] }));
        } else if (rel.endsWith('.json') && pdir && !SKIP_JSON.has(rel) && !rel.includes('/')) {
          const text = readTextSafe(join(pdir, rel));
          if (text == null) continue;
          let items = 0; try { items = jsonItems(JSON.parse(text)); } catch {}
          pseudo.push(producer({ outputs: [{ type: 'json', items }] }));
        }
      }
      let verdicts = 0;
      for (const r of reviews.all(row.id)) {
        verdicts += 1;
        let items = 0; try { items = jsonItems(JSON.parse(r.verdict)); } catch {}
        pseudo.push(producer({ outputs: [{ type: 'json', items }] }));
      }
      if (diffLines > 0 && verdicts > 0) pseudo.push(producer({ agent: { runnerType: 'verifier' }, reads: { diffLines, words: 0 } }));
      const hours = roundHours(pseudo.reduce((sum, e) => sum + estimateStepHours(e).hours, 0));
      if (hours > 0) { update.run(hours, row.id); credited += 1; }
    } catch {}
  }
  return { runs: rows.length, credited };
}
