import { parseJsonOr } from '../json-file.mjs';
import { tableCols } from '../sqlite.mjs';

const BRANCH = 'CASE WHEN json_valid(branch) THEN branch END';
const ROUND_OF = `json_extract(${BRANCH}, '$.roundOf.pipelineId')`;

const validRound = (r) => !!r && typeof r.pipelineId === 'string' && Number.isInteger(r.round) && r.round >= 2;

function requestOf(title, branch) {
  const named = /^Resolve conflicts with ([^:]{1,120}):/.exec(String(title ?? ''))?.[1];
  const ref = named ?? (typeof branch?.mergeIn?.ref === 'string' ? branch.mergeIn.ref : null);
  return (ref ? `Resolve conflicts with ${ref}` : 'Resolve conflicts').slice(0, 200);
}

export function backfillResolveRounds(db) {
  const cols = tableCols(db, 'pipelines');
  if (!['branch', 'started_at', 'title'].every((c) => cols.has(c))) return;
  try {
    const old = db.prepare(`SELECT id, title, branch FROM pipelines WHERE json_extract(${BRANCH}, '$.resolves.runId') IS NOT NULL
      AND json_type(${BRANCH}, '$.roundOf') IS NULL ORDER BY started_at, id`).all();
    const branchOf = db.prepare('SELECT branch FROM pipelines WHERE id = ?');
    const roundsOf = db.prepare(`SELECT branch FROM pipelines WHERE ${ROUND_OF} = ?`);
    const mark = db.prepare(`UPDATE pipelines SET branch = json_set(branch, '$.roundOf', json(?))
      WHERE id = ? AND json_type(${BRANCH}, '$.roundOf') IS NULL AND json_valid(${BRANCH})`);
    for (const run of old) {
      try {
        const branch = parseJsonOr(run.branch, null);
        const fixed = String(branch?.resolves?.runId);
        const row = fixed === run.id ? null : branchOf.get(fixed);
        if (!row) continue;
        const itsRound = parseJsonOr(row.branch, null)?.roundOf;
        const origin = validRound(itsRound) ? itsRound.pipelineId : fixed;
        const numbers = roundsOf.all(origin).map((r) => parseJsonOr(r.branch, null)?.roundOf?.round).filter(Number.isInteger);
        const round = numbers.reduce((max, n) => Math.max(max, n), 1) + 1;
        mark.run(JSON.stringify({ pipelineId: origin, round, request: requestOf(run.title, branch), by: 'resolve' }), run.id);
      } catch {}
    }
  // Why: A throw here would stop the schema upgrade, so Worca would not start because of old rounds.
  } catch {}
}
