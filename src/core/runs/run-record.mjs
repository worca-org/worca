// src/core/runs/run-record.mjs — what a run writes down as it goes: its row and steps, the audit trail, questions and answers, reviews,
// and its pull requests.

import { getDb, tx } from '../db.mjs';
import { rollupMemberPrs } from '../workspace-prs.mjs';
import { actorLabel } from '../identity.mjs';
import { attachWatchPipeline, getWatch, watchActive } from '../pr-watch.mjs';
import { readNightDecisions } from '../night/store.mjs';
import { j, s, softWrite, projectDirOfRow, readStoreMeta, resolvePipelineId, rememberDir } from './run-rows.mjs';
import { toPipelineRow } from './run-state.mjs';

/**
 * Upsert the clarify row for a pipeline. Pass { questions } and/or { answers }. A
 * partial call updates only the provided column, preserving the other. JSON-encoded
 * TEXT columns. The agent writes clarify.json as transient run-dir scratch;
 * runPlannerClarify ingests it here, so this row is the AUTHORITATIVE clarify
 * store (questions + answers). The live run keeps its answers in memory, so a
 * failed write is warned about (softWrite) and dropped, never thrown into the
 * run. The pipelines row must exist (FK).
 * @param {string} pipelineId
 * @param {{questions?:object, answers?:object}} payload
 */
export async function writeClarify(pipelineId, { questions, answers } = {}) {
  if (!pipelineId) return;
  softWrite('clarify', pipelineId, () => tx(() => {
    getDb().prepare('INSERT INTO clarify (pipeline_id) VALUES (?) ON CONFLICT(pipeline_id) DO NOTHING')
      .run(pipelineId);
    if (questions !== undefined) {
      getDb().prepare('UPDATE clarify SET questions = ? WHERE pipeline_id = ?')
        .run(s(questions), pipelineId);
    }
    if (answers !== undefined) {
      getDb().prepare('UPDATE clarify SET answers = ? WHERE pipeline_id = ?')
        .run(s(answers), pipelineId);
    }
  }));
}

/**
 * Read the clarify row as { questions, answers } (each parsed JSON or null). When no
 * row exists both are null. The authoritative clarify reader (questions ingested by
 * runPlannerClarify; answers by the orchestrator).
 * @param {string} pipelineId
 * @returns {{questions:object|null, answers:object|null}}
 */
export function readClarifyRow(pipelineId) {
  const row = getDb().prepare('SELECT questions, answers FROM clarify WHERE pipeline_id = ?').get(pipelineId);
  if (!row) return { questions: null, answers: null };
  return { questions: j(row.questions, null), answers: j(row.answers, null) };
}

/**
 * Upsert one round of a node's ask-then-resume Q&A (spec 2026-07-11). Pass
 * { questions } and/or { answers }; a partial call updates only the provided
 * column (writeClarify pattern). stepKey is the step record's stable
 * "<stepIndex>:<nodeId>[#cycle]" key; nodeId is denormalized for per-node
 * re-injection. Best-effort under WAL contention.
 * @param {string} pipelineId
 * @param {string} stepKey
 * @param {number} round 1-based round within one node run
 * @param {{agentKey?:string, nodeId?:string, questions?:object, answers?:object}} payload
 */
export async function writeStepQuestions(pipelineId, stepKey, round, { agentKey, nodeId, questions, answers } = {}) {
  if (!pipelineId || !stepKey || !Number.isFinite(Number(round))) return;
  try {
    tx(() => {
      getDb().prepare(`
        INSERT INTO step_questions (pipeline_id, step_key, round, node_id, agent_key) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(pipeline_id, step_key, round)
        DO UPDATE SET node_id = COALESCE(excluded.node_id, node_id),
                      agent_key = COALESCE(excluded.agent_key, agent_key)
      `).run(pipelineId, stepKey, Number(round), nodeId ?? null, agentKey ?? null);
      if (questions !== undefined) {
        getDb().prepare('UPDATE step_questions SET questions = ? WHERE pipeline_id = ? AND step_key = ? AND round = ?')
          .run(s(questions), pipelineId, stepKey, Number(round));
      }
      if (answers !== undefined) {
        getDb().prepare('UPDATE step_questions SET answers = ? WHERE pipeline_id = ? AND step_key = ? AND round = ?')
          .run(s(answers), pipelineId, stepKey, Number(round));
      }
    });
  } catch (err) {
    // Defensive: mirrors writeClarify — a transient lock must not crash a run.
    // Anything OTHER than lock contention (e.g. schema drift that once left
    // step_questions missing) is silent Q&A loss, so at least say so.
    const msg = err && err.message ? err.message : String(err);
    if (!/locked|busy/i.test(msg)) console.warn(`[artifacts] step_questions write dropped: ${msg}`);
  }
}

/**
 * Spec §9: a form ask persists into the SAME schemaless JSON TEXT columns as the
 * legacy Q&A — the `questions` half holds the full resolved ask, the `answers`
 * half `{kind:'form', form, version, values}`. This merges the two into the one
 * object History renders, or null for a legacy row. The legacy arrays are read
 * separately and stay empty for a form row, so no existing reader changes.
 * @param {object|null} qWrap parsed `questions` column
 * @param {object|null} aWrap parsed `answers` column
 */
function formAskOf(qWrap, aWrap) {
  if (!qWrap || qWrap.kind !== 'form') return null;
  const values = aWrap && aWrap.kind === 'form' && aWrap.values && typeof aWrap.values === 'object'
    ? aWrap.values
    : null;
  return { ...qWrap, values };
}

/** `{answeredBy}` when the answer row names who answered (identity.mjs actor), else {} —
 *  additive, so a row answered before attribution keeps its exact wire shape. */
function answeredByOf(aWrap) {
  return aWrap && typeof aWrap.answeredBy === 'string' && aWrap.answeredBy ? { answeredBy: aWrap.answeredBy } : {};
}

/** `{night}` when night mode answered the round (src/core/night/*), else {} — additive like answeredBy. */
function nightOf(aWrap) {
  return aWrap && aWrap.night && typeof aWrap.night === 'object' ? { night: aWrap.night } : {};
}

/** The two form fields a reader row carries — `{}` for a legacy row, so no legacy
 *  payload gains a key (test/step-questions-db.test.mjs pins the exact row shape). */
function formFieldsOf(qWrap, aWrap) {
  const ask = formAskOf(qWrap, aWrap);
  return ask ? { ask, formAnswer: formAnswerOf(aWrap) } : {};
}

/** The `{form, version, values}` payload the agent was resumed with, or null. */
function formAnswerOf(aWrap) {
  if (!aWrap || aWrap.kind !== 'form') return null;
  return { form: aWrap.form, version: aWrap.version, values: aWrap.values && typeof aWrap.values === 'object' ? aWrap.values : {} };
}

/**
 * All ask-then-resume rounds of a pipeline, unwrapped to plain arrays, in
 * chronological insert order (rowid — lexicographic step_key would mis-order
 * '10:' before '2:' on big workflows). Always returns an array.
 * @param {string} pipelineId
 * @returns {Array<{stepKey:string, round:number, nodeId:string, agentKey:string, questions:Array, answers:Array}>}
 */
export function readStepQuestions(pipelineId) {
  const rows = getDb().prepare(
    'SELECT step_key, round, node_id, agent_key, questions, answers FROM step_questions WHERE pipeline_id = ? ORDER BY rowid'
  ).all(pipelineId);
  return rows.map((r) => {
    const qWrap = j(r.questions, null);
    const aWrap = j(r.answers, null);
    return {
      stepKey: r.step_key,
      round: r.round,
      nodeId: r.node_id || '',
      agentKey: r.agent_key || '',
      questions: Array.isArray(qWrap?.questions) ? qWrap.questions : [],
      answers: Array.isArray(aWrap?.answers) ? aWrap.answers : [],
      // Ask forms (spec §9): `ask` + `formAnswer` on a FORM row only. A legacy row
      // gains no key at all, so its wire shape (History, get_run_progress) stays
      // byte-identical; consumers test `row.ask`, never `'ask' in row`.
      ...formFieldsOf(qWrap, aWrap),
      ...answeredByOf(aWrap),
      ...nightOf(aWrap),
    };
  });
}

/**
 * Map a channels.allocate() review base name to the reviews-table `kind`. A2: the
 * kind is a 5-value OPEN set {refine, impl, plan, ws, webui} derived by stripping the
 * "-review-cycleN.json" suffix from the legacy filename; treat it as free text (an
 * unknown base passes through unchanged so the mapping is lossless).
 * @param {string} base e.g. 'impl-review' | 'plan-review' | 'refine-review' | 'ws-review' | 'webui-review'
 * @returns {string}
 */
const REVIEW_KIND = {
  'refine-review': 'refine', 'impl-review': 'impl', 'plan-review': 'plan',
  'ws-review': 'ws', 'webui-review': 'webui',
};
export function reviewKindOf(base) { return REVIEW_KIND[base] || base; }

/**
 * Upsert a per-cycle review verdict. `kind` ∈ refine|impl|plan|ws|webui (free text,
 * A2); `cycle` is the run cycle; `verdict` is the normalized { issues:[...], summary }
 * object protocol.readReview returns. The AUTHORITATIVE per-cycle verdict store. The
 * agent writes *-review-cycleN.json as transient scratch; the runner parses it once
 * and returns the verdict, which the orchestrator persists here (awaited). The live
 * loop gates on that returned verdict in-memory. Re-running a cycle REPLACES its
 * verdict (ON CONFLICT). Nothing reads the row back during the run, so a failed
 * write costs the History, PR-description and run-report record only: it is warned
 * about (softWrite) and dropped. The pipelines row must exist (FK).
 * @param {string} pipelineId
 * @param {string} kind
 * @param {number} cycle
 * @param {object} verdict
 */
export async function writeReview(pipelineId, kind, cycle, verdict) {
  if (!pipelineId || !kind) return;
  softWrite('review', pipelineId, () => tx(() => {
    getDb().prepare(`
      INSERT INTO reviews (pipeline_id, kind, cycle, verdict) VALUES (?, ?, ?, ?)
      ON CONFLICT(pipeline_id, kind, cycle) DO UPDATE SET verdict = excluded.verdict
    `).run(pipelineId, kind, cycle, s(verdict));
  }));
}

/**
 * Read a single per-cycle verdict (the parsed JSON object), or null when absent.
 * @param {string} pipelineId
 * @param {string} kind
 * @param {number} cycle
 * @returns {object|null}
 */
export function readReviewRow(pipelineId, kind, cycle) {
  const row = getDb().prepare(
    'SELECT verdict FROM reviews WHERE pipeline_id = ? AND kind = ? AND cycle = ?')
    .get(pipelineId, kind, cycle);
  return row ? j(row.verdict, null) : null;
}

/**
 * Enumerate the History-side "extras" for a pipeline: the clarify Q&A and EVERY
 * per-cycle review verdict. The single-row readers (readClarifyRow/readReviewRow)
 * need a key/cycle up front; History has neither, so this lists them. clarify
 * halves are UNWRAPPED to plain arrays (the columns store {questions:[…]} /
 * {answers:[…]} — see writeClarify); a missing clarify row yields empty arrays.
 * reviews is a flat, deterministically ordered (kind, cycle) list, each entry the
 * parsed verdict spread with its {kind,cycle} so the UI can group/label without a
 * second lookup. stepQuestions is the per-step ask-then-resume Q&A rounds
 * (readStepQuestions, chronological insert order). Always returns arrays (never
 * null) so callers render unconditionally.
 * @param {string} pipelineId
 * @returns {{clarify:{questions:Array, answers:Array}, reviews:Array<{kind:string,cycle:number,issues:Array,summary:string,fixed?:Array,checklist?:Array}>, stepQuestions:Array<{stepKey:string,round:number,nodeId:string,agentKey:string,questions:Array,answers:Array}>}}
 */
export function readPipelineExtras(pipelineId) {
  const c = getDb().prepare('SELECT questions, answers FROM clarify WHERE pipeline_id = ?').get(pipelineId);
  const qWrap = c ? j(c.questions, null) : null;
  const aWrap = c ? j(c.answers, null) : null;
  const clarify = {
    questions: Array.isArray(qWrap?.questions) ? qWrap.questions : [],
    answers: Array.isArray(aWrap?.answers) ? aWrap.answers : [],
    ...formFieldsOf(qWrap, aWrap),   // spec §9: `ask` + `formAnswer` on a form row only
    ...answeredByOf(aWrap),
    ...nightOf(aWrap),
  };
  const reviews = getDb().prepare(
    'SELECT kind, cycle, verdict FROM reviews WHERE pipeline_id = ? ORDER BY kind, cycle'
  ).all(pipelineId).map((r) => {
    const v = j(r.verdict, {}) || {};
    return {
      kind: r.kind,
      cycle: r.cycle,
      issues: Array.isArray(v.issues) ? v.issues : [],
      summary: typeof v.summary === 'string' ? v.summary : '',
      ...(Array.isArray(v.fixed) && v.fixed.length ? { fixed: v.fixed } : {}),
      ...(Array.isArray(v.checklist) ? { checklist: v.checklist } : {}),
    };
  });
  // Away mode's stored answers, for the Q&A tab (only when it gave any: the shape stays as it was otherwise).
  const awayAnswers = readNightDecisions(pipelineId);
  return { clarify, reviews, stepQuestions: readStepQuestions(pipelineId), ...(awayAnswers.length ? { awayAnswers } : {}) };
}

/**
 * Append a timeline entry to the pipeline's audit trail (was a markdown line in
 * pipeline.md). Now inserts a pipeline_events row {ts, text}. The pipeline id is
 * resolved from the dir: a dir->id cache fast path (seeded by createPipeline/
 * writeState), falling back to parsing the trailing 8-hex id from the dir basename
 * (createPipeline names dirs "<DD-MM-YY>-<slug>-<id>", id = 8 lowercase hex). When
 * no id can be resolved the call is a safe no-op (audit is best-effort, exactly as
 * the old appendFile could fail silently). Signature + async-ness unchanged so the
 * ~20 orchestrator call sites need no edit (A4). Never rejects: a failed insert is
 * warned about inside appendAuditById, so callers need no `.catch` of their own.
 * @param {string} pipelineDir
 * @param {string} markdownLine
 * @param {{actor?: string|null}} [opts] who acted
 * @returns {Promise<void>}
 */
export async function appendAudit(pipelineDir, markdownLine, { actor = null } = {}) {
  appendAuditById(resolvePipelineId(pipelineDir), markdownLine, { actor });
}

/**
 * appendAudit by pipeline id (the server's human actions: PRs, archive, cap overrides).
 * `actor` = who did it (identity.mjs; 'local' allowed), stored in its own column always;
 * the line's text names the person only when they are not 'local' (byActor), so the
 * History view and the markdown export read "Paused by ada@example.com." Best-effort.
 */
export function appendAuditById(id, markdownLine, { actor = null } = {}) {
  if (!id) return;
  const ts = new Date().toISOString();
  const text = String(markdownLine ?? '').trim();
  const who = typeof actor === 'string' && actor ? actor.slice(0, 200) : null;
  softWrite('audit', id, () => {
    tx(() => {
      if (who) {
        getDb().prepare('INSERT INTO pipeline_events (pipeline_id, ts, text, actor) VALUES (?, ?, ?, ?)')
          .run(id, ts, text, who);
      } else {
        getDb().prepare('INSERT INTO pipeline_events (pipeline_id, ts, text) VALUES (?, ?, ?)')
          .run(id, ts, text);
      }
    });
  });
}

/**
 * Persist the full state object: UPSERT its pipelines row and REPLACE its
 * pipeline_steps rows, in one transaction. The id is resolved from stateObj.id.
 * `pipelineDir` is retained for signature stability + to seed the dir->id cache
 * (appendAudit fast path). Returns the object actually persisted (updatedAt
 * stamped), matching the legacy contract. node:sqlite is synchronous; the function
 * stays async so every existing `await writeState(...)` call site is unchanged.
 *
 * A11(a): the ON CONFLICT(id) DO UPDATE clause SETs ONLY the columns that
 * legitimately mutate during a run. It deliberately does NOT touch the
 * creation-immutable identity columns (project_key, prompt, target, title,
 * workspace_key, started_at, source_type, source_ref, guardrails_id) — the
 * orchestrator's this.state omits several of them (the RunHarness constructor in run-harness.mjs), so
 * a blanket "SET <every column>=excluded.<column>" would null them on the first
 * post-create persist (and _persist's catch{} would hide the loss). The INSERT
 * arm still writes every column; only the UPDATE arm is curated.
 *
 * 3.5 fix: base_name/date_prefix are the one exception that must still be in the
 * UPDATE arm — createPipeline's INSERT leaves them NULL (state has neither field,
 * §0.2) and the orchestrator sets this.state.baseName/datePrefix only at
 * run-harness.mjs `_run()`, just before the first _persist(). If they were
 * EXCLUDED from UPDATE (as the literal A11a list said) they would persist as
 * permanent NULL and Task 3.7's reader + the Task 3.13 delete (keyed on
 * <datePrefix>-<base>) would fail to find the shared plans/reviews markdown. So
 * they are updated with a COALESCE guard: COALESCE(excluded.col, col) fills
 * NULL->value once and NEVER clobbers a set value back to NULL — preserving the
 * A11a anti-clobber guarantee (a NULL excluded never overwrites a set value)
 * while closing the dead-NULL bug.
 * @param {string} pipelineDir
 * @param {object} stateObj
 * @returns {Promise<object>}
 */
export async function writeState(pipelineDir, stateObj, { prWatchRunId = null, runSetup = null, prAuto = null, isTest = false, rerunOf = null, planRef = null, extrasNames = null } = {}) {
  const obj = { ...stateObj, updatedAt: new Date().toISOString() };
  const id = obj.id;
  if (!id) return obj; // pre-id state (constructor default): nothing to persist yet
  rememberDir(pipelineDir, id); // dir->id cache for appendAudit
  tx(() => {
    getDb().prepare(`
      INSERT INTO pipelines (id, project_key, workspace_key, target, title, base_name,
        date_prefix, status, phase, cycle, started_at, updated_at, total_cost_usd,
        total_active_ms, prompt, branch, workspace_meta, stepper, tools, resume_point,
        source_type, source_ref, guardrails_id, outcome, human_hours, started_by, started_by_source, run_setup, review_stats, pr_auto, rerun_of, plan_ref, extras_names, is_test,
        elapsed_ms, elapsed_since, finished_at)
      VALUES (@id,@project_key,@workspace_key,@target,@title,@base_name,@date_prefix,
        @status,@phase,@cycle,@started_at,@updated_at,@total_cost_usd,@total_active_ms,
        @prompt,@branch,@workspace_meta,@stepper,@tools,@resume_point,
        @source_type,@source_ref,@guardrails_id,@outcome,@human_hours,@started_by,@started_by_source,@run_setup,@review_stats,@pr_auto,@rerun_of,@plan_ref,@extras_names,@is_test,
        COALESCE(@elapsed_ms, 0),@elapsed_since,
        CASE WHEN @status = 'done' THEN @updated_at END)
      ON CONFLICT(id) DO UPDATE SET
        status=excluded.status, phase=excluded.phase, cycle=excluded.cycle,
        updated_at=excluded.updated_at, total_cost_usd=excluded.total_cost_usd,
        total_active_ms=excluded.total_active_ms, human_hours=excluded.human_hours,
        elapsed_ms=COALESCE(@elapsed_ms, elapsed_ms),
        elapsed_since=CASE WHEN @elapsed_ms IS NULL THEN elapsed_since ELSE excluded.elapsed_since END,
        branch=excluded.branch,
        workspace_meta=excluded.workspace_meta, stepper=excluded.stepper,
        tools=excluded.tools,
        resume_point=excluded.resume_point,
        outcome=excluded.outcome,
        finished_at=CASE WHEN excluded.status='done' THEN COALESCE(pipelines.finished_at, excluded.updated_at) ELSE pipelines.finished_at END,
        review_stats=COALESCE(excluded.review_stats, review_stats),
        base_name=COALESCE(excluded.base_name, base_name),
        date_prefix=COALESCE(excluded.date_prefix, date_prefix)
    `).run({ ...toPipelineRow(obj), run_setup: typeof runSetup === 'string' ? runSetup : null, pr_auto: prAuto ? JSON.stringify(prAuto) : null,
      rerun_of: typeof rerunOf === 'string' ? rerunOf : null,
      plan_ref: planRef ? JSON.stringify(planRef) : null,   // plan 03 C4: written once, like rerun_of
      extras_names: Array.isArray(extrasNames) ? JSON.stringify(extrasNames) : null, is_test: isTest ? 1 : null });

    // A Watch PR fix run (#619): ownership lands in the same transaction that creates the row.
    if (prWatchRunId) attachWatchPipeline(prWatchRunId, id, obj.updatedAt);

    getDb().prepare('DELETE FROM pipeline_steps WHERE pipeline_id = ?').run(id);
    const ins = getDb().prepare(`
      INSERT INTO pipeline_steps (pipeline_id, key, node_id, phase, step_index, cycle,
        status, started_at, updated_at, active_ms, running_since, cost_usd, session_id,
        skills, graphify_count,
        execution_id, exec_kind, agent_key, ended_at, exec_trigger, exec_result, exec_meta,
        human_hours, human_signals)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);
    for (const st of Array.isArray(obj.steps) ? obj.steps : []) {
      // v2 rows: execution_id === key. v1 rows leave every exec_* column NULL, so
      // the readers below reproduce today's exact shape for a v1 pipeline.
      const hasMeta = st.taskId != null || st.parentExecutionId != null || st.title != null || st.phaseOrdinal != null
        || st.nodeKey != null || st.runtime != null || st.exitCode != null || st.bridgeCalls != null || st.auxCosts != null || st.stoppedTurns != null || st.sessionCosts != null || st.memory != null
        || st.session != null || st.modelUsed != null;
      const meta = hasMeta
        ? s({ taskId: st.taskId ?? null, parentExecutionId: st.parentExecutionId ?? null,
              title: st.title ?? null, phaseOrdinal: st.phaseOrdinal ?? null,
              taskIndex: st.taskIndex ?? null, taskTotal: st.taskTotal ?? null,
              nodeKey: st.nodeKey ?? null, runtime: st.runtime ?? null, exitCode: st.exitCode ?? null,
              // Model bridge (§8.6): requests the node initiated through the bridge.
              ...(st.bridgeCalls != null ? { bridgeCalls: st.bridgeCalls, bridgeContinued: st.bridgeContinued ?? 0 } : {}),
              // OpenRouter `:free` requests the node spent (openrouter-free.mjs).
              ...(st.bridgeFreeCalls ? { bridgeFreeCalls: st.bridgeFreeCalls } : {}),
              // Worca's own AI spend inside the step cost (Away mode, Auto workflow, run title).
              ...(st.auxCosts ? { auxCosts: st.auxCosts } : {}),
              // Agent turns cut before their `result`: a count and a lower bound, never in the cost.
              ...(st.stoppedTurns ? { stoppedTurns: st.stoppedTurns } : {}),
              // The CLI's last session total per session id: a resumed spawn books only what it adds.
              ...(st.sessionCosts ? { sessionCosts: st.sessionCosts } : {}),
              // The memory the step loaded (#943): { mode: 'frozen', set, files, roleNotes? } | { mode: 'off' }.
              ...(st.memory ? { memory: st.memory } : {}),
              // Session groups (C7): the turn, dispatch and host session a member step ran in — only on member rows.
              ...(st.session ? { session: st.session } : {}),
              // The model the step's session ran ([init]): a saved run's Agents tab names it as the live one does.
              ...(st.modelUsed != null ? { modelUsed: st.modelUsed } : {}) })
        : null;
      ins.run(
        id, st.key, st.nodeId ?? null, st.phase ?? null,
        st.stepIndex ?? null, st.cycle ?? null, st.status ?? null,
        st.startedAt ?? null, st.updatedAt ?? null,
        Number.isFinite(st.activeMs) ? st.activeMs : 0,
        st.runningSince == null ? null : String(st.runningSince),
        Number.isFinite(st.costUsd) ? st.costUsd : 0,
        st.sessionId ?? null,
        s(st.skills),
        Number.isFinite(st.graphifyCount) ? st.graphifyCount : null,
        st.executionId ?? null,
        st.kind ?? null,
        st.agentKey ?? null,
        st.endedAt ?? null,
        st.trigger === undefined ? null : s(st.trigger),
        st.result === undefined ? null : s(st.result),
        meta,
        Number.isFinite(st.humanHours) ? st.humanHours : null,
        st.humanSignals && typeof st.humanSignals === 'object' ? s(st.humanSignals) : null,
      );
    }
  });
  return obj;
}

/**
 * The status of a pipeline row and the pause token its resume point carries (`pausedBy`; null
 * when there is no row). A paused run harness compares them with its own token, to tell whether
 * another writer — a resumed run's NEW harness — has taken the row over since it paused.
 * @param {string} pipelineId
 * @returns {{status:string|null, pausedBy:string|null}|null}
 */
export function pipelineRowStamp(pipelineId) {
  if (!pipelineId) return null;
  const row = getDb().prepare(`SELECT status,
      json_extract(CASE WHEN json_valid(resume_point) THEN resume_point END, '$.pausedBy') AS paused_by
    FROM pipelines WHERE id = ?`).get(pipelineId);
  return row ? { status: row.status ?? null, pausedBy: row.paused_by ?? null } : null;
}

/**
 * Mutate ONLY the title of an existing pipeline row. writeState()'s UPSERT treats
 * title as creation-immutable, so this is the single sanctioned post-creation path.
 * Best-effort (mirrors writeReview/recordArtifact): a failure must not crash a run.
 * @param {string} pipelineId
 * @param {string} title
 */
export function updatePipelineTitle(pipelineId, title) {
  if (!pipelineId || typeof title !== 'string' || !title.trim()) return;
  try {
    tx(() => {
      getDb()
        .prepare('UPDATE pipelines SET title = @title, updated_at = @updated_at WHERE id = @id')
        .run({ id: pipelineId, title: title.trim(), updated_at: new Date().toISOString() });
    });
  } catch {
    /* best-effort: the live state event still carries the new title */
  }
}

let prRecordedHook = null;
/** One listener told when a run's recorded PR (or a member's) is new or changes state: `(pipelineId, memberKey|null)`. */
export function onPrRecorded(fn) { prRecordedHook = typeof fn === 'function' ? fn : null; }
function tellPrRecorded(pipelineId, memberKey) {
  if (prRecordedHook) { try { prRecordedHook(pipelineId, memberKey); } catch { /* a listener's own trouble */ } }
}
/**
 * Persist the last observed PR facts on the pipeline row (spec §6.8).
 * Best-effort (PR facts are re-observable); NEVER touches updated_at — the
 * stats layer uses updated_at as the terminal-write proxy.
 * @param {string} pipelineId
 * @param {{ url:string, number?:number|null, state?:string }} pr
 */
export function persistPrState(pipelineId, pr) {
  if (!pipelineId || !pr || !pr.url) return;
  softWrite('pr state', pipelineId, () => {
    let changed = false;
    tx(() => {
      const was = getDb().prepare('SELECT pr_url, pr_state, pr_verdict FROM pipelines WHERE id = ?').get(pipelineId);
      let wasDraft = false;
      try { wasDraft = !!(was?.pr_verdict && JSON.parse(was.pr_verdict).draft); } catch { /* unreadable: not a draft */ }
      changed = !was || was.pr_url !== pr.url || (was.pr_state ?? 'OPEN') !== (pr.state ?? 'OPEN')
        || (!!pr.verdict && !!pr.verdict.draft !== wasDraft);   // Draft to Ready changes the chip too
      // pr_base names the base of the recorded PR: another PR (a new URL) starts without one.
      getDb().prepare(
        `UPDATE pipelines SET pr_base = CASE WHEN pr_url = ? THEN pr_base ELSE NULL END,
           pr_url = ?, pr_number = ?, pr_state = ?, pr_checked_at = ?,
           pr_verdict = COALESCE(?, pr_verdict) WHERE id = ?`,
      ).run(pr.url, pr.url, pr.number ?? null, pr.state ?? 'OPEN', new Date().toISOString(),
        pr.verdict ? JSON.stringify(pr.verdict) : null, pipelineId);   // the verdict is written when the lookup read one, kept otherwise
    });
    if (changed) tellPrRecorded(pipelineId, null);
  });
}

/**
 * Last persisted PR facts for a pipeline (spec §6.8), or null when none were
 * ever observed. Read by the later PR lookups so a cross-repo PR (which lives in
 * the base repo, not the cwd's default) is resolved by URL instead of by branch.
 * The resolved `state` (rowToState) deliberately omits pr_* — use this instead.
 * @param {string} pipelineId
 * The stored CI verdict (pr_verdict: draft / reviewDecision / mergeable / checks) is spread onto the PR, and `fixing`
 * says a Watch PR fix run is live on it right now (runs redesign §2.1a, D31).
 * `base` is the branch the PR merges into, once it was read (pr_base; pr-base.mjs).
 * @returns {{ url:string, number:(number|null), state:string, draft?, reviewDecision?, mergeable?, checks?, fixing?, base? }|null}
 */
export function readPrState(pipelineId) {
  if (!pipelineId) return null;
  try {
    const row = getDb().prepare('SELECT pr_url, pr_number, pr_state, pr_verdict, pr_base FROM pipelines WHERE id = ?').get(pipelineId);
    if (!row || !row.pr_url) return null;
    let v = null;
    try { v = row.pr_verdict ? JSON.parse(row.pr_verdict) : null; } catch { v = null; }
    // `fixing` and `base` only when set, so every caller's existing deepEqual on a PR with no verdict and no fix run holds.
    return { url: row.pr_url, number: row.pr_number ?? null, state: row.pr_state ?? 'OPEN', ...(v || {}),
      ...(row.pr_base ? { base: row.pr_base } : {}),
      ...(watchActive(getWatch(row.pr_url)) ? { fixing: true } : {}) };
  } catch { return null; }
}

/** The base of a run's recorded PR, written once it was read from the host (pr-base.mjs). Only for the PR the row
 *  still names. Never touches updated_at. @returns {boolean} written */
export function persistPrBase(pipelineId, prUrl, base) {
  if (!pipelineId || !prUrl || typeof base !== 'string' || !base) return false;
  try {
    return getDb().prepare('UPDATE pipelines SET pr_base = ? WHERE id = ? AND pr_url = ? AND pr_base IS NOT ?')
      .run(base, pipelineId, prUrl, base).changes > 0;
  } catch { return false; }
}

/**
 * Record one workspace MEMBER's PR and refresh the pipelines row's pr_* rollup in
 * the SAME transaction (rollupMemberPrs: MERGED as soon as any member PR is, else
 * OPEN) — so stats/metrics, which read the row, count the run once. Positive
 * observations only, like persistPrState; never touches updated_at. Best-effort.
 * (tx() does not nest, so the rollup UPDATE is inlined rather than calling persistPrState.)
 * @param {string} pipelineId
 * @param {string} memberKey  the member's projectKey
 * @param {{url:string, number?:number|null, state?:string}} pr
 */
export function persistMemberPrState(pipelineId, memberKey, pr) {
  if (!pipelineId || !memberKey || !pr || !pr.url) return;
  const now = new Date().toISOString();
  softWrite('member pr state', pipelineId, () => {
    let changed = false;
    tx(() => {
      const was = getDb().prepare('SELECT pr_url, pr_state FROM pipeline_member_prs WHERE pipeline_id = ? AND member_key = ?').get(pipelineId, memberKey);
      changed = !was || was.pr_url !== pr.url || was.pr_state !== String(pr.state || 'OPEN').toUpperCase();
      getDb().prepare(`
        INSERT INTO pipeline_member_prs (pipeline_id, member_key, pr_url, pr_number, pr_state, pr_checked_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(pipeline_id, member_key) DO UPDATE SET
          pr_url = excluded.pr_url, pr_number = excluded.pr_number,
          pr_state = excluded.pr_state, pr_checked_at = excluded.pr_checked_at
      `).run(pipelineId, memberKey, pr.url, pr.number ?? null, String(pr.state || 'OPEN').toUpperCase(), now);
      const rollup = rollupMemberPrs(readMemberPrStates(pipelineId));
      if (rollup) {
        getDb().prepare('UPDATE pipelines SET pr_url = ?, pr_number = ?, pr_state = ?, pr_checked_at = ? WHERE id = ?')
          .run(rollup.url, rollup.number, rollup.state, now, pipelineId);
      }
    });
    if (changed) tellPrRecorded(pipelineId, memberKey);
  });
}

/** A workspace member's PR with `fixing` when a Watch PR fix run is live on it right now (D31), as readPrState
 *  marks a single run's. Never persisted. */
export const withFixing = (pr) => (pr && watchActive(getWatch(pr.url)) ? { ...pr, fixing: true } : pr);

/** A workspace run's member PRs as { [memberKey]: { url, number, state } } ({} on none/any failure). */
export function readMemberPrStates(pipelineId) {
  if (!pipelineId) return {};
  try {
    const rows = getDb().prepare(
      'SELECT member_key, pr_url, pr_number, pr_state FROM pipeline_member_prs WHERE pipeline_id = ? ORDER BY member_key',
    ).all(pipelineId);
    return Object.fromEntries(rows.map((r) => [r.member_key, { url: r.pr_url, number: r.pr_number ?? null, state: r.pr_state || 'OPEN' }]));
  } catch { return {}; }
}

/** Every active run's recorded PR facts in two SELECTs: Map<pipelineId, { pr, members }> (empty Map on any error). */
export function listRunPrIndex() {
  const index = new Map();
  try {
    const db = getDb();
    const entry = (id) => { if (!index.has(id)) index.set(id, { pr: null, members: {} }); return index.get(id); };
    for (const r of db.prepare('SELECT id, pr_url, pr_number, pr_state FROM pipelines WHERE pr_url IS NOT NULL AND deleted_at IS NULL').all()) {
      entry(r.id).pr = { url: r.pr_url, number: r.pr_number ?? null, state: r.pr_state ?? 'OPEN' };
    }
    for (const r of db.prepare('SELECT pipeline_id, member_key, pr_url, pr_number, pr_state FROM pipeline_member_prs ORDER BY pipeline_id, member_key').all()) {
      entry(r.pipeline_id).members[r.member_key] = { url: r.pr_url, number: r.pr_number ?? null, state: r.pr_state || 'OPEN' };
    }
    return index;
  } catch { return new Map(); }
}

/**
 * Rebuild the pipeline.md-format audit document from the row + pipeline_events,
 * reproducing createPipeline's header (run-create.mjs) + appendAudit's
 * "- `ts` text" timeline lines (A7), so a History detail view renders identically
 * to today. The header's `## Prompt` body uses the DB prompt column; the `project`
 * line uses the store_meta path.
 * @param {object} row a pipelines row
 * @returns {string}
 */
export function buildAuditMarkdown(row) {
  const events = getDb().prepare(
    'SELECT ts, text FROM pipeline_events WHERE pipeline_id = ? ORDER BY id').all(row.id);
  const header =
    `# Pipeline: ${row.title ?? row.id}\n\n` +
    `- **id**: ${row.id}\n` +
    `- **project**: ${(row.is_test ? projectDirOfRow(row) : readStoreMeta(row.project_key)?.path) ?? ''}\n` +
    `- **started**: ${row.started_at ?? ''}\n` +
    (actorLabel(row.started_by) ? `- **started by**: ${actorLabel(row.started_by)}\n` : '') +
    `- **prompt file**: prompt.md\n\n` +
    `## Prompt\n\n` +
    (row.prompt && row.prompt.trim() ? row.prompt.trim() + '\n' : '_(empty prompt)_\n') +
    `\n## Timeline\n\n`;
  const lines = events.map((e) => `- \`${e.ts}\` ${e.text}\n`).join('');
  return header + lines;
}
