// src/core/shape/feature-history.mjs — Shaper D7: the server side of the feature log's record (pipeline_events.meta):
// who answered, the two lines only the record and the run's timeline read ("stopped to ask", the chat's "Not now"),
// and the reads behind featureView's `history` key. The words and the assembly are pure, in
// src/shared/shape/feature-log.mjs; this module only reads and writes rows. It imports leaf modules only:
// features.mjs imports it, never the reverse.
import { getDb, tx } from '../db.mjs';
import { appendAuditById, readClarifyRow, readStepQuestions } from '../artifacts.mjs';
import { smallRunsOfFeature, originPipelineOfFeature } from './small-runs.mjs';
import { NIGHT_ACTOR } from '../night/config.mjs';
import { NETWORK_ACTOR } from '../network-wait.mjs';
import { logMeta, stoppedToAskText, notNowText, buildFeatureHistory } from '../../shared/shape/feature-log.mjs';
import { noteAnswerHistory } from '../../shared/shape/verifier.mjs';

/** Who answered, as the record says it: Away mode, Worca (the network watch; a nameless answer under --yes) or the
 *  person (any other name, `local` included; a nameless CLI answer). */
export function logBy(actor, { auto = false } = {}) {
  if (actor === NIGHT_ACTOR) return 'away';
  if (actor === NETWORK_ACTOR) return 'worca';
  if (typeof actor === 'string' && actor) return 'you';
  return auto ? 'worca' : 'you';
}

/** A marked run's "Run N: stopped to ask" line, once per question id on that run (a resumed run that raises the same
 *  id again writes nothing). true when it wrote the row. The caller has checked the marker. Never throws. */
export function auditStoppedToAsk(pipelineId, { qid, stop } = {}) {
  if (!pipelineId || typeof qid !== 'string' || !qid || !stop) return false;
  try {
    return tx(() => {
      const seen = getDb().prepare(`SELECT 1 FROM pipeline_events WHERE pipeline_id = ? AND json_extract(meta, '$.source') = 'asked'
        AND json_extract(meta, '$.qid') = ? LIMIT 1`).get(String(pipelineId), qid);
      if (seen) return false;
      // The insert shares the check's tx (tx is not re-entrant, so not through appendAuditById).
      const meta = logMeta({ kind: 'event', by: 'worca', source: 'asked', run: stop.run, qid });
      getDb().prepare('INSERT INTO pipeline_events (pipeline_id, ts, text, meta) VALUES (?, ?, ?, ?)')
        .run(String(pipelineId), new Date().toISOString(), stoppedToAskText(stop), JSON.stringify(meta));
      return true;
    });
  } catch { return false; }
}

/** The chat's "Not now" on a feature's card: one line on the feature's origin run, for a feature started with the
 *  flag only. true when it wrote the row. Never throws. */
export function auditNotNow(featureId, cardType, actor) {
  try {
    const text = notNowText(cardType);
    if (!text || !smallRunsOfFeature(featureId)) return false;
    const origin = originPipelineOfFeature(featureId);
    if (!origin) return false;
    appendAuditById(origin, text, { actor, meta: logMeta({ kind: 'decision', by: logBy(actor), source: 'not-now', facts: { card: cardType } }) });
    return true;
  } catch { return false; }
}

/** featureView's `history`: the audit rows of the origin run (run 1), each later run and each Verifier round, in one
 *  read, plus the requirement changes and note answers the feature row holds, (slice 18) the origin's clarify row and
 *  (slice 20) each run's answered step-question rows.
 *  A DB error gives []. */
export function featureHistory(f, slices) {
  try {
    const db = getDb();
    // Slice 4: every try of a run counts. A slice's earlier tries (an old ticket whose request names the feature, the
    // query of run-groups.mjs featurePipelineIds) are read just before its current pipeline, oldest first.
    const current = [{ id: f.origin_pipeline_id, index: 1 },
      ...slices.filter((s) => s.index > 1 && s.pipelineId).map((s) => ({ id: s.pipelineId, index: s.index }))];
    const currentIds = new Set(current.map((g) => String(g.id)));
    const tries = new Map();
    for (const r of db.prepare(`SELECT pipeline_id AS id, json_extract(request, '$.shape.slice.index') AS idx FROM scheduled_runs
      WHERE pipeline_id IS NOT NULL AND json_valid(request) AND json_extract(request, '$.shape.slice.feature') = ?
      ORDER BY created_at, id`).all(String(f.id))) {
      const index = Number(r.idx);
      if (!Number.isInteger(index) || currentIds.has(String(r.id))) continue;
      tries.set(index, [...(tries.get(index) || []), { id: r.id, index }]);
    }
    const indexes = [...new Set([...current.map((g) => g.index), ...tries.keys()])].sort((a, b) => a - b);
    const groups = [
      ...indexes.flatMap((i) => [...(tries.get(i) || []), ...current.filter((g) => g.index === i)]),
      ...db.prepare(`SELECT pipeline_id AS id FROM scheduled_runs WHERE pipeline_id IS NOT NULL AND json_valid(request)
        AND json_extract(request, '$.shape.verify.featureId') = ? ORDER BY created_at, id`).all(String(f.id)).map((r) => ({ id: r.id, index: null }))]
      .filter((g) => g.id);
    const ids = [...new Set(groups.map((g) => String(g.id)))];
    const byPipeline = new Map(ids.map((id) => [id, []]));
    if (ids.length) {
      const rows = db.prepare(`SELECT id, pipeline_id, ts, text, actor, meta FROM pipeline_events WHERE pipeline_id IN (${ids.map(() => '?').join(', ')})
        ORDER BY id`).all(...ids);
      for (const r of rows) byPipeline.get(r.pipeline_id).push({ id: r.id, ts: r.ts, text: r.text, actor: r.actor, meta: r.meta });
    }
    const seen = new Set();
    const runs = groups.filter((g) => !seen.has(String(g.id)) && seen.add(String(g.id)))
      .map((g) => ({ index: g.index, rows: byPipeline.get(String(g.id)),
        // Slice 20 (D6): the run's answered question rounds; a form row (`ask`) has no question text.
        asks: readStepQuestions(String(g.id)).filter((q) => !q.ask && q.answers.length > 0).map((q) => ({ round: q.round, answers: q.answers })) }));
    const outline = f.outline || {};
    // Slice 18 (D8): the origin's Clarify answers, shaped as features.mjs clarifyOf, plus the stored Away marks.
    const c = readClarifyRow(f.origin_pipeline_id);
    const clarify = { questions: Array.isArray(c.questions?.questions) ? c.questions.questions : [],
      answers: Array.isArray(c.answers?.answers) ? c.answers.answers : [], answeredBy: c.answers?.answeredBy ?? null, night: c.answers?.night ?? null };
    return buildFeatureHistory({ runs, changes: Array.isArray(outline.changes) ? outline.changes : [],
      notes: noteAnswerHistory(outline.verify || null, { accept: true }), clarify });
  } catch { return []; }
}

/** Slice 5 (E2): featureView's `logFacts`, the stored times behind the Log tab's run, round and check lines. `runs`: the
 *  origin as run 1 and each later slice's current pipeline whose row exists; `rounds`: each later round with its start;
 *  `checks`: each Verifier check with a result, timed by its run's finish. Times are the raw `started_at` / `finished_at`,
 *  null when not stored. One pipelines read; a DB error gives three empty lists. */
export function featureLogFacts(f, slices) {
  try {
    const list = Array.isArray(slices) ? slices : [];
    const current = [{ id: f.origin_pipeline_id, run: 1 },
      ...list.filter((s) => s.index > 1 && s.pipelineId).map((s) => ({ id: s.pipelineId, run: s.index }))].filter((g) => g.id);
    const rounds = list.flatMap((s) => (Array.isArray(s.rounds) ? s.rounds : []).map((r) => ({ ...r, run: s.index })));
    const verify = f.outline && f.outline.verify;
    const checks = (verify && Array.isArray(verify.checks) ? verify.checks : [])
      .filter((c) => c && c.result && ['clean', 'gaps', 'accepted'].includes(c.state));
    const ids = [...new Set([...current.map((g) => g.id), ...rounds.map((r) => r.pipelineId), ...checks.map((c) => c.pipelineId)]
      .filter(Boolean).map(String))];
    const rows = new Map(ids.length ? getDb().prepare(`SELECT id, started_at, finished_at FROM pipelines WHERE id IN (${ids.map(() => '?').join(', ')})`)
      .all(...ids).map((r) => [String(r.id), r]) : []);
    const row = (id) => (id ? rows.get(String(id)) || null : null);
    return {
      runs: current.filter((g) => row(g.id)).map((g) => ({ run: g.run, startedAt: row(g.id).started_at ?? null, finishedAt: row(g.id).finished_at ?? null })),
      rounds: rounds.map((r) => ({ run: r.run, round: r.round, request: String(r.request ?? ''), startedAt: row(r.pipelineId)?.started_at ?? null })),
      checks: checks.map((c) => {
        const held = Array.isArray(c.result.held) ? c.result.held.length : 0;
        const gaps = Array.isArray(c.result.gaps) ? c.result.gaps.length : 0;
        return { round: c.round, state: c.state, held, total: held + gaps, gaps, added: Array.isArray(c.gapRuns) ? c.gapRuns : [],
          at: row(c.pipelineId)?.finished_at ?? null };
      }),
    };
  } catch { return { runs: [], rounds: [], checks: [] }; }
}
