import { getDb, tx } from '../db.mjs';
import { rollupMemberPrs } from '../workspace-prs.mjs';
import { actorLabel } from '../identity.mjs';
import { attachWatchPipeline, getWatch, watchActive } from '../pr-watch.mjs';
import { NIGHT_ACTOR } from '../night/config.mjs';
import { readNightDecisions } from '../night/store.mjs';
import { j, s, softWrite, projectDirOfRow, readStoreMeta, resolvePipelineId, rememberDir } from './run-rows.mjs';
import { toPipelineRow } from './run-state.mjs';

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

export function readClarifyRow(pipelineId) {
  const row = getDb().prepare('SELECT questions, answers FROM clarify WHERE pipeline_id = ?').get(pipelineId);
  if (!row) return { questions: null, answers: null };
  return { questions: j(row.questions, null), answers: j(row.answers, null) };
}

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
    const msg = err && err.message ? err.message : String(err);
    if (!/locked|busy/i.test(msg)) console.warn(`[artifacts] step_questions write dropped: ${msg}`);
  }
}

function formAskOf(qWrap, aWrap) {
  if (!qWrap || qWrap.kind !== 'form') return null;
  const values = aWrap && aWrap.kind === 'form' && aWrap.values && typeof aWrap.values === 'object'
    ? aWrap.values
    : null;
  return { ...qWrap, values };
}

function answeredByOf(aWrap) {
  return aWrap && typeof aWrap.answeredBy === 'string' && aWrap.answeredBy ? { answeredBy: aWrap.answeredBy } : {};
}

function nightOf(aWrap) {
  return aWrap && aWrap.night && typeof aWrap.night === 'object' ? { night: aWrap.night } : {};
}

function sourceOf(aWrap) {
  return aWrap && typeof aWrap.source === 'string' && aWrap.source ? { source: aWrap.source } : {};
}

function formFieldsOf(qWrap, aWrap) {
  const ask = formAskOf(qWrap, aWrap);
  return ask ? { ask, formAnswer: formAnswerOf(aWrap) } : {};
}

export function formAnswerOf(aWrap) {
  if (!aWrap || aWrap.kind !== 'form') return null;
  return {
    form: aWrap.form, version: aWrap.version, values: aWrap.values && typeof aWrap.values === 'object' ? aWrap.values : {},
    ...(aWrap.answeredBy === NIGHT_ACTOR ? { answeredBy: 'away' } : {}),
  };
}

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
      ...formFieldsOf(qWrap, aWrap),
      ...answeredByOf(aWrap),
      ...nightOf(aWrap),
      ...sourceOf(aWrap),
    };
  });
}

const REVIEW_KIND = {
  'refine-review': 'refine', 'impl-review': 'impl', 'plan-review': 'plan',
  'ws-review': 'ws', 'webui-review': 'webui',
};
export function reviewKindOf(base) { return REVIEW_KIND[base] || base; }

export async function writeReview(pipelineId, kind, cycle, verdict) {
  if (!pipelineId || !kind) return;
  softWrite('review', pipelineId, () => tx(() => {
    getDb().prepare(`
      INSERT INTO reviews (pipeline_id, kind, cycle, verdict) VALUES (?, ?, ?, ?)
      ON CONFLICT(pipeline_id, kind, cycle) DO UPDATE SET verdict = excluded.verdict
    `).run(pipelineId, kind, cycle, s(verdict));
  }));
}

export function readReviewRow(pipelineId, kind, cycle) {
  const row = getDb().prepare(
    'SELECT verdict FROM reviews WHERE pipeline_id = ? AND kind = ? AND cycle = ?')
    .get(pipelineId, kind, cycle);
  return row ? j(row.verdict, null) : null;
}

export function readReviewVerdict(pipelineId, kinds) {
  if (!Array.isArray(kinds) || !kinds.length) return null;
  const row = getDb().prepare(
    `SELECT verdict FROM reviews WHERE pipeline_id = ? AND kind IN (${kinds.map(() => '?').join(',')}) ORDER BY cycle DESC, rowid DESC LIMIT 1`)
    .get(pipelineId, ...kinds);
  return row ? j(row.verdict, null) : null;
}

export function readPipelineExtras(pipelineId) {
  const c = getDb().prepare('SELECT questions, answers FROM clarify WHERE pipeline_id = ?').get(pipelineId);
  const qWrap = c ? j(c.questions, null) : null;
  const aWrap = c ? j(c.answers, null) : null;
  const clarify = {
    questions: Array.isArray(qWrap?.questions) ? qWrap.questions : [],
    answers: Array.isArray(aWrap?.answers) ? aWrap.answers : [],
    ...formFieldsOf(qWrap, aWrap),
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
      ...(v.verdict === 'comment' || v.verdict === 'request_changes' ? { verdict: v.verdict } : {}),
      ...(Number.isFinite(v.score) ? { score: v.score } : {}),
      ...(Number.isInteger(v.openBefore) && v.openBefore >= 0 ? { openBefore: v.openBefore } : {}),
      ...(v.ownText === true ? { ownText: true } : {}),
    };
  });
  const awayAnswers = readNightDecisions(pipelineId);
  return { clarify, reviews, stepQuestions: readStepQuestions(pipelineId), ...(awayAnswers.length ? { awayAnswers } : {}) };
}

export async function appendAudit(pipelineDir, markdownLine, { actor = null } = {}) {
  appendAuditById(resolvePipelineId(pipelineDir), markdownLine, { actor });
}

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

export const PIPELINE_COLUMNS = {
  insertOnly: [
    'id', 'project_key', 'workspace_key', 'target', 'title', 'prompt', 'started_at', 'source_type', 'source_ref', 'guardrails_id',
    'started_by', 'started_by_source', 'run_setup', 'pr_auto', 'rerun_of', 'plan_ref', 'extras_names', 'is_test',
  ],
  live: [
    'status', 'phase', 'cycle', 'updated_at', 'total_cost_usd', 'total_active_ms', 'human_hours', 'branch', 'workspace_meta',
    'stepper', 'tools', 'resume_point', 'outcome',
  ],
  keptWhenNull: ['base_name', 'date_prefix', 'review_stats'],
  clock: {
    elapsed_ms: {
      insert: 'COALESCE(@elapsed_ms, 0)',
      update: 'COALESCE(@elapsed_ms, elapsed_ms)',
    },
    elapsed_since: {
      insert: '@elapsed_since',
      update: 'CASE WHEN @elapsed_ms IS NULL THEN elapsed_since ELSE excluded.elapsed_since END',
    },
    finished_at: {
      insert: "CASE WHEN @status = 'done' THEN @updated_at END",
      update: "CASE WHEN excluded.status = 'done' THEN COALESCE(pipelines.finished_at, excluded.updated_at) ELSE pipelines.finished_at END",
    },
  },
};

function pipelineUpsertSql({ insertOnly, live, keptWhenNull, clock }) {
  const insert = [
    ...[...insertOnly, ...live, ...keptWhenNull].map((c) => [c, `@${c}`]),
    ...Object.entries(clock).map(([c, sql]) => [c, sql.insert]),
  ];
  const update = [
    ...live.map((c) => [c, `excluded.${c}`]),
    ...keptWhenNull.map((c) => [c, `COALESCE(excluded.${c}, ${c})`]),
    ...Object.entries(clock).map(([c, sql]) => [c, sql.update]),
  ];
  return `INSERT INTO pipelines (${insert.map(([c]) => c).join(', ')})
    VALUES (${insert.map(([, value]) => value).join(', ')})
    ON CONFLICT(id) DO UPDATE SET ${update.map(([c, value]) => `${c} = ${value}`).join(', ')}`;
}
const PIPELINE_UPSERT = pipelineUpsertSql(PIPELINE_COLUMNS);

export async function writeState(pipelineDir, stateObj, { prWatchRunId = null, runSetup = null, prAuto = null, isTest = false, rerunOf = null, planRef = null, extrasNames = null } = {}) {
  const obj = { ...stateObj, updatedAt: new Date().toISOString() };
  const id = obj.id;
  if (!id) return obj;
  rememberDir(pipelineDir, id);
  tx(() => {
    getDb().prepare(PIPELINE_UPSERT).run({
      ...toPipelineRow(obj),
      run_setup: typeof runSetup === 'string' ? runSetup : null,
      pr_auto: prAuto ? JSON.stringify(prAuto) : null,
      rerun_of: typeof rerunOf === 'string' ? rerunOf : null,
      plan_ref: planRef ? JSON.stringify(planRef) : null,
      extras_names: Array.isArray(extrasNames) ? JSON.stringify(extrasNames) : null,
      is_test: isTest ? 1 : null,
    });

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
      const hasMeta = st.taskId != null || st.parentExecutionId != null || st.title != null || st.phaseOrdinal != null
        || st.nodeKey != null || st.runtime != null || st.exitCode != null || st.bridgeCalls != null || st.auxCosts != null || st.stoppedTurns != null || st.sessionCosts != null || st.memory != null
        || st.session != null || st.modelUsed != null;
      const meta = hasMeta
        ? s({ taskId: st.taskId ?? null, parentExecutionId: st.parentExecutionId ?? null,
              title: st.title ?? null, phaseOrdinal: st.phaseOrdinal ?? null,
              taskIndex: st.taskIndex ?? null, taskTotal: st.taskTotal ?? null,
              nodeKey: st.nodeKey ?? null, runtime: st.runtime ?? null, exitCode: st.exitCode ?? null,
              ...(st.bridgeCalls != null ? { bridgeCalls: st.bridgeCalls, bridgeContinued: st.bridgeContinued ?? 0 } : {}),
              ...(st.bridgeFreeCalls ? { bridgeFreeCalls: st.bridgeFreeCalls } : {}),
              ...(st.auxCosts ? { auxCosts: st.auxCosts } : {}),
              ...(st.stoppedTurns ? { stoppedTurns: st.stoppedTurns } : {}),
              ...(st.sessionCosts ? { sessionCosts: st.sessionCosts } : {}),
              ...(st.memory ? { memory: st.memory } : {}),
              ...(st.session ? { session: st.session } : {}),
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

export function listInterruptedRuns() {
  return getDb().prepare(`SELECT id, project_key, workspace_key, target, workspace_meta, stepper, resume_point
    FROM pipelines WHERE status = 'interrupted' AND archived_at IS NULL AND deleted_at IS NULL`).all();
}

export function addFixedLines(pipelineId, stepKey, count) {
  tx(() => {
    const row = getDb().prepare('SELECT exec_meta FROM pipeline_steps WHERE pipeline_id = ? AND key = ?').get(pipelineId, stepKey);
    if (!row) return;
    const meta = j(row.exec_meta, {});
    const memory = { ...meta.memory, fixed: (meta.memory?.fixed || 0) + count };
    getDb().prepare('UPDATE pipeline_steps SET exec_meta = ? WHERE pipeline_id = ? AND key = ?').run(s({ ...meta, memory }), pipelineId, stepKey);
  });
}

export function pipelineRowStamp(pipelineId) {
  if (!pipelineId) return null;
  const row = getDb().prepare(`SELECT status,
      json_extract(CASE WHEN json_valid(resume_point) THEN resume_point END, '$.pausedBy') AS paused_by
    FROM pipelines WHERE id = ?`).get(pipelineId);
  return row ? { status: row.status ?? null, pausedBy: row.paused_by ?? null } : null;
}

export function updatePipelineTitle(pipelineId, title) {
  if (!pipelineId || typeof title !== 'string' || !title.trim()) return;
  try {
    tx(() => {
      getDb()
        .prepare('UPDATE pipelines SET title = @title, updated_at = @updated_at WHERE id = @id')
        .run({ id: pipelineId, title: title.trim(), updated_at: new Date().toISOString() });
    });
  } catch {}
}

let prRecordedHook = null;
export function onPrRecorded(fn) { prRecordedHook = typeof fn === 'function' ? fn : null; }
function tellPrRecorded(pipelineId, memberKey) {
  if (prRecordedHook) { try { prRecordedHook(pipelineId, memberKey); } catch {} }
}
export function persistPrState(pipelineId, pr) {
  if (!pipelineId || !pr || !pr.url) return;
  softWrite('pr state', pipelineId, () => {
    let changed = false;
    tx(() => {
      const was = getDb().prepare('SELECT pr_url, pr_state, pr_verdict FROM pipelines WHERE id = ?').get(pipelineId);
      let wasDraft = false;
      let wasChecks = null;
      try {
        const v = was?.pr_verdict ? JSON.parse(was.pr_verdict) : null;
        wasDraft = !!v?.draft;
        wasChecks = v?.checks || null;
      } catch {}
      const sig = (c) => (c ? [c.state, c.total, c.failed, c.pending].join('|') : '');
      changed = !was || was.pr_url !== pr.url || (was.pr_state ?? 'OPEN') !== (pr.state ?? 'OPEN')
        || (!!pr.verdict && !!pr.verdict.draft !== wasDraft)
        || (!!pr.verdict?.checks && sig(pr.verdict.checks) !== sig(wasChecks));
      getDb().prepare(
        `UPDATE pipelines SET pr_base = CASE WHEN pr_url = ? THEN pr_base ELSE NULL END,
           pr_url = ?, pr_number = ?, pr_state = ?, pr_checked_at = ?,
           pr_verdict = COALESCE(?, pr_verdict) WHERE id = ?`,
      ).run(pr.url, pr.url, pr.number ?? null, pr.state ?? 'OPEN', new Date().toISOString(),
        pr.verdict ? JSON.stringify(pr.verdict) : null, pipelineId);
    });
    if (changed) tellPrRecorded(pipelineId, null);
  });
}

export function readPrState(pipelineId) {
  if (!pipelineId) return null;
  try {
    const row = getDb().prepare('SELECT pr_url, pr_number, pr_state, pr_verdict, pr_base FROM pipelines WHERE id = ?').get(pipelineId);
    if (!row || !row.pr_url) return null;
    let v = null;
    try { v = row.pr_verdict ? JSON.parse(row.pr_verdict) : null; } catch { v = null; }
    return { url: row.pr_url, number: row.pr_number ?? null, state: row.pr_state ?? 'OPEN', ...(v || {}),
      ...(row.pr_base ? { base: row.pr_base } : {}),
      ...(watchActive(getWatch(row.pr_url)) ? { fixing: true } : {}) };
  } catch { return null; }
}

export function persistPrBase(pipelineId, prUrl, base) {
  if (!pipelineId || !prUrl || typeof base !== 'string' || !base) return false;
  try {
    return getDb().prepare('UPDATE pipelines SET pr_base = ? WHERE id = ? AND pr_url = ? AND pr_base IS NOT ?')
      .run(base, pipelineId, prUrl, base).changes > 0;
  } catch { return false; }
}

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

export const withFixing = (pr) => (pr && watchActive(getWatch(pr.url)) ? { ...pr, fixing: true } : pr);

export function readMemberPrStates(pipelineId) {
  if (!pipelineId) return {};
  try {
    const rows = getDb().prepare(
      'SELECT member_key, pr_url, pr_number, pr_state FROM pipeline_member_prs WHERE pipeline_id = ? ORDER BY member_key',
    ).all(pipelineId);
    return Object.fromEntries(rows.map((r) => [r.member_key, { url: r.pr_url, number: r.pr_number ?? null, state: r.pr_state || 'OPEN' }]));
  } catch { return {}; }
}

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
