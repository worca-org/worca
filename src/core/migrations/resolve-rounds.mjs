// src/core/migrations/resolve-rounds.mjs
// Runs started by Resolve before rounds existed: schema step 119 marks each as a round of the run it fixes, so the Runs
// list folds it under that run. It works on the `db` it is given, inside the ladder's transaction, and never imports
// db.mjs, which imports it.

import { parseJsonOr } from '../json-file.mjs';
import { tableCols } from '../sqlite.mjs';

const BRANCH = 'CASE WHEN json_valid(branch) THEN branch END';   // a branch that is no JSON reads as none
// Written as db.mjs writes ROUND_OF_EXPR, so idx_pipelines_round_of answers it.
const ROUND_OF = `json_extract(${BRANCH}, '$.roundOf.pipelineId')`;

const validRound = (r) => !!r && typeof r.pipelineId === 'string' && Number.isInteger(r.round) && r.round >= 2;

/** What the round was asked for, as a Resolve start words it: from the title, else the branch it merged in. */
function requestOf(title, branch) {
  const named = /^Resolve conflicts with ([^:]{1,120}):/.exec(String(title ?? ''))?.[1];
  const ref = named ?? (typeof branch?.mergeIn?.ref === 'string' ? branch.mergeIn.ref : null);
  return (ref ? `Resolve conflicts with ${ref}` : 'Resolve conflicts').slice(0, 200);
}

/**
 * An old conflict-resolve run (branch.resolves.runId, no branch.roundOf) becomes a by:'resolve' round of the run it fixes
 * (the origin: one hop, as roundOrigin). Numbers continue after the origin's highest round, in start order. A row that has
 * any roundOf, valid or not, is never touched, so a second call finds nothing. Never throws: a table or column that is not
 * there makes it a no-op, and a row that fails is skipped while the rest are still marked (the ladder stamps 119 once, so
 * there is no retry).
 * @param {DatabaseSync} db
 */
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
        const itsRound = parseJsonOr(row.branch, null)?.roundOf;   // the run it fixes may itself be a round, marked just now
        const origin = validRound(itsRound) ? itsRound.pipelineId : fixed;
        const numbers = roundsOf.all(origin).map((r) => parseJsonOr(r.branch, null)?.roundOf?.round).filter(Number.isInteger);
        const round = numbers.reduce((max, n) => Math.max(max, n), 1) + 1;
        mark.run(JSON.stringify({ pipelineId: origin, round, request: requestOf(run.title, branch), by: 'resolve' }), run.id);
      } catch { /* this row stays as it is */ }
    }
  // Why: A throw here would stop the schema upgrade, so Worca would not start because of old rounds.
  } catch { /* never fail the ladder on the backfill */ }
}
