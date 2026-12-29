import { basename } from 'node:path';
import { HINDSIGHT_WORKFLOW_ID } from '../../shared/hindsight.mjs';
import { isObj } from '../../shared/is.mjs';
import { isNoProjectKey } from '../../shared/no-project.mjs';
import { bodyFollowingPreset } from '../../shared/run-presets.mjs';
import { LIVE, LIVE_SET, PARKED, sqlStatuses } from '../../shared/run-status.mjs';
import { describeRule, formatInstant } from '../../shared/schedule/recurrence.mjs';
import { DEFRAGMENT_GONE_KIND, GONE_STEP_REASON, GONE_STEP_ROW, GONE_STEP_TEXT, goneWorkflowText } from '../../shared/workflow-capabilities.mjs';
import { isDeadOwner } from '../runs/dead-owner.mjs';
import { tableCols } from '../sqlite.mjs';
import { holdsGoneStep, startedWorkflowId } from './gone-step.mjs';

const GONE_ID = 'wf_memory_defrag';
const GONE_TEXT = goneWorkflowText(GONE_ID);
const OPEN_TICKETS = Object.freeze(['scheduled', 'missed', 'firing']);

const parsed = (text) => { try { return JSON.parse(text); } catch { return null; } };
const objectIn = (text) => { const value = parsed(text); return isObj(value) ? value : null; };

function tablesOf(db) {
  const known = new Map();
  const columns = (table) => {
    if (!known.has(table)) known.set(table, tableCols(db, table));
    return known.get(table);
  };
  const has = (table, ...names) => columns(table).size > 0 && names.every((name) => columns(table).has(name));
  const setsOf = (table, values) => Object.keys(values).filter((name) => has(table, name));
  const rows = (table, where = '1', ...args) => (has(table) ? db.prepare(`SELECT * FROM ${table} WHERE ${where}`).all(...args) : []);
  return {
    has,
    rows,
    one: (table, column, value) => (has(table, column) ? rows(table, `${column} = ?`, value)[0] ?? null : null),
    write(table, id, values) {
      const names = setsOf(table, values);
      db.prepare(`UPDATE ${table} SET ${names.map((name) => `${name} = ?`).join(', ')} WHERE id = ?`).run(...names.map((name) => values[name]), id);
    },
    add(table, values) {
      const names = setsOf(table, values);
      if (names.length) db.prepare(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(...names.map((name) => values[name]));
    },
    drop(table, column, value) {
      if (has(table, column)) db.prepare(`DELETE FROM ${table} WHERE ${column} = ?`).run(value);
    },
  };
}

const idIn = (column, path) => `CASE WHEN json_valid(${column}) THEN json_extract(${column}, '${path}') END`;

function goneRuns(db, tables, where, ...args) {
  if (!tables.has('pipelines', 'resume_point', 'stepper')) return [];
  const wanted = ['id', 'status', 'updated_at', 'started_at', 'elapsed_ms', 'elapsed_since', 'heartbeat_at', 'owner_pid', 'owner_host', 'archived_at', 'deleted_at', 'branch'];
  return db.prepare(`SELECT ${wanted.filter((name) => tables.has('pipelines', name)).join(', ')} FROM pipelines
    WHERE ${where} AND (${idIn('resume_point', '$.workflowId')} = '${GONE_ID}' OR ${idIn('stepper', '$.template.id')} = '${GONE_ID}')`).all(...args);
}

const resumeTargetOf = (ticket) => ticket.resume_pipeline_id || objectIn(ticket.request)?.internal?.resumePipelineId || null;

function presetOf(tables, row) {
  const preset = row.preset_id ? tables.one('run_presets', 'id', row.preset_id) : null;
  const setup = objectIn(preset?.setup);
  return setup && { id: preset.id, setup, scope: { kind: preset.scope_kind } };
}

function bodyWithPreset(request, preset) {
  const own = request ?? {};
  if (!preset) return own;
  const keep = Array.isArray(own.internal?.presetOverrides) ? own.internal.presetOverrides : [];
  const { presetId, ...body } = bodyFollowingPreset(own, preset, { keep });
  return body;
}

function branchesIn(body) {
  return Object.fromEntries(['sourceBranch', 'sourceBranchByKey'].filter((name) => body[name]).map((name) => [name, body[name]]));
}

function newWaitOf(tables, row, gone) {
  let next = { kind: row.after_kind, id: row.after_id };
  let fromPrevious = row.source_from_previous === 1;
  let branches = null;
  let startedBy = null;
  const takeBranches = (found) => {
    if (fromPrevious) branches = found();
    fromPrevious = false;
  };
  const branchesOfTicket = (ticket) => branchesIn(bodyWithPreset(objectIn(ticket.request), presetOf(tables, ticket)));
  const passed = new Set();
  for (;;) {
    if (next.kind === 'pipeline') {
      const run = gone.closing.get(next.id);
      if (!run) break;
      takeBranches(() => (startedBy ? branchesOfTicket(startedBy) : branchesIn({ sourceBranch: objectIn(run.branch)?.source })));
      return { runAt: gone.at, branches };
    }
    const ticket = tables.one('scheduled_runs', 'id', next.id);
    if (!ticket || !gone.isTicket(ticket) || passed.has(ticket.id)) break;
    if (!ticket.pipeline_id && !OPEN_TICKETS.includes(ticket.status)) break;
    passed.add(ticket.id);
    const resumed = ticket.status === 'missed' ? null : resumeTargetOf(ticket);
    if (ticket.pipeline_id || resumed) {
      startedBy = resumed ? null : ticket;
      next = { kind: 'pipeline', id: ticket.pipeline_id || resumed };
      continue;
    }
    const waits = !!ticket.after_kind && !!ticket.after_id;
    if (!waits || ticket.source_from_previous !== 1) takeBranches(() => branchesOfTicket(ticket));
    if (!waits) return { runAt: ticket.run_at, branches };
    next = { kind: ticket.after_kind, id: ticket.after_id };
  }
  return { after: next, fromPrevious, branches };
}

function moveWaits(tables, gone) {
  const moved = new Map();
  for (const row of tables.rows('scheduled_runs', "status = 'scheduled'")) {
    if (!row.after_kind || !row.after_id || gone.isTicket(row)) continue;
    const { runAt = null, after = null, fromPrevious, branches } = newWaitOf(tables, row, gone);
    if (after?.kind === row.after_kind && after.id === row.after_id) continue;
    const request = objectIn(row.request);
    if (branches && request) {
      delete request.sourceBranch;
      delete request.sourceBranchByKey;
    }
    tables.write('scheduled_runs', row.id, {
      updated_at: gone.at,
      ...(branches && request ? { request: JSON.stringify({ ...request, ...branches }) } : {}),
      ...(after ? { after_kind: after.kind, after_id: after.id, source_from_previous: fromPrevious ? 1 : 0 }
        : { run_at: runAt, after_kind: null, after_id: null, after_policy: 'done', source_from_previous: 0, attempts: 0, queued: 0, retry_at: null, fail_reason: null }),
    });
    const target = after && tables.one(after.kind === 'ticket' ? 'scheduled_runs' : 'pipelines', 'id', after.id);
    moved.set(row.id, after ? { after: { ...after, title: target?.title ?? null }, status: target?.status ?? null, fromPrevious } : { runAt });
  }
  return moved;
}

function freeFromPresets(tables, gone) {
  const presets = tables.rows('run_presets').filter((row) => objectIn(row.setup)?.workflowId === GONE_ID);
  const going = new Set(presets.map((row) => row.id));
  const rows = [...tables.rows('schedules').map((row) => ['schedules', row]),
    ...tables.rows('scheduled_runs', `status IN (${sqlStatuses(OPEN_TICKETS)})`).map((row) => ['scheduled_runs', row])];
  for (const [table, row] of rows) {
    const request = going.has(row.preset_id) && objectIn(row.request);
    if (!request) continue;
    const { workflowId, ...setup } = presetOf(tables, row).setup;
    const body = bodyWithPreset(request, { ...presetOf(tables, row), setup });
    // Why: Security: a run planned from the chat is refused when its preset has no guardrails; without the preset nothing would refuse it.
    if (row.ask_card_id && body.guardrailsId === 'permissive') delete body.guardrailsId;
    const { presetName, presetOwner, presetOverrides, ...internal } = body.internal ?? {};
    tables.write(table, row.id, { request: JSON.stringify({ ...body, internal }), preset_id: null, updated_at: gone.at });
  }
  for (const id of going) tables.drop('run_presets', 'id', id);
}

function closeRun(tables, run, at) {
  const seen = [run.heartbeat_at, run.updated_at].map((text) => Date.parse(text ?? '')).find(Number.isFinite);
  const running = run.elapsed_since == null || seen === undefined ? 0 : Math.max(0, seen - Number(run.elapsed_since));
  tables.write('pipelines', run.id, {
    ...(run.elapsed_since == null ? {} : { elapsed_ms: (Number(run.elapsed_ms) || 0) + running, elapsed_since: null }),
    status: 'stopped', updated_at: at, resume_point: null, owner_pid: null, owner_host: null, heartbeat_at: null,
  });
  tables.add('pipeline_events', { pipeline_id: run.id, ts: at, text: GONE_TEXT });
}

function scheduleInCard(schedule, move, at) {
  if (schedule?.kind !== 'after') return schedule;
  if (move.after) {
    return { ...schedule, after: { ...move.after, status: move.status }, sourceFromPrevious: move.fromPrevious,
      text: `After ‘${move.after.title || move.after.id.slice(0, 8)}’ finishes` };
  }
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const runAt = Date.parse(move.runAt);
  return Number.isFinite(runAt) ? { kind: 'once', runAt: move.runAt, timeZone,
    when: formatInstant(runAt, timeZone, { withYear: move.runAt.slice(0, 4) !== at.slice(0, 4) }) } : schedule;
}

function newCard(block, { gone, moved, deleted }) {
  const card = isObj(block) && block.kind === 'card' && isObj(block.card) ? block.card : null;
  if (!card || !['proposed', 'scheduled'].includes(block.state)) return block;
  const forIt = card.type ? card.type === 'schedule' && deleted.has(card.id) : card.workflowId === GONE_ID;
  if (forIt) {
    const { runId, scheduleId, scheduledFor, after, starting, held, ...rest } = block;
    return { ...rest, state: 'failed', error: GONE_TEXT };
  }
  const move = block.state === 'scheduled' && moved.get(block.runId);
  if (!move) return block;
  return { ...block, scheduledFor: move.runAt ?? null, after: move.after ?? null,
    ...(card.schedule ? { card: { ...card, schedule: scheduleInCard(card.schedule, move, gone.at) } } : {}) };
}

function bringCardsInLine(db, tables, change) {
  if (!tables.has('ask_messages', 'blocks')) return;
  const named = [GONE_ID, ...change.moved.keys(), ...change.deleted];
  const messages = db.prepare('SELECT id, blocks FROM ask_messages WHERE EXISTS (SELECT 1 FROM json_each(?) AS named WHERE instr(ask_messages.blocks, named.value) > 0)');
  for (const { id, blocks: text } of messages.all(JSON.stringify(named))) {
    const blocks = parsed(text);
    if (!Array.isArray(blocks)) continue;
    const next = blocks.map((block) => newCard(block, change));
    if (next.some((block, i) => block !== blocks[i])) tables.write('ask_messages', id, { blocks: JSON.stringify(next), suggestion: null });
  }
}

function resolveMessages(db, tables, at, where, ...ids) {
  if (!tables.has('notifications', 'ticket_id', 'schedule_id', 'resolved_at')) return;
  db.prepare(`UPDATE notifications SET resolved_at = ?, read_at = COALESCE(read_at, ?) WHERE severity = 'problem' AND resolved_at IS NULL AND (${where})`)
    .run(at, at, ...ids);
}

function deletePlannedStarts(db, tables, gone) {
  for (const { id } of gone.schedules) {
    resolveMessages(db, tables, gone.at, 'schedule_id = ? OR ticket_id IN (SELECT id FROM scheduled_runs WHERE schedule_id = ?)', id, id);
    tables.drop('scheduled_runs', 'schedule_id', id);
    tables.drop('schedules', 'id', id);
  }
  for (const { id } of gone.tickets) {
    resolveMessages(db, tables, gone.at, 'ticket_id = ?', id);
    tables.drop('scheduled_runs', 'id', id);
  }
}

function placeOf(tables, row) {
  if (row.workspace_id) return tables.one('workspaces', 'id', row.workspace_id)?.name || row.workspace_id;
  if (isNoProjectKey(row.project_key)) return '';
  return (row.project_key && tables.one('projects', 'key', row.project_key)?.name) || basename(row.project_dir || '');
}

function rhythmOf(row) {
  const { end, ...rule } = objectIn(row.rule) ?? {};
  let words = '';
  try { words = rule.freq ? describeRule(rule) : ''; } catch {}
  return words ? words[0].toLowerCase() + words.slice(1) : 'on a schedule';
}

function tellOnce(tables, schedules, at) {
  if (!schedules.length) return;
  const parts = schedules.map((row) => { const place = placeOf(tables, row); return `${rhythmOf(row)}${place ? ` for ${place}` : ''}`; });
  const ran = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}`;
  tables.add('notifications', {
    scope: 'schedule', kind: DEFRAGMENT_GONE_KIND, severity: 'problem', project_dir: schedules.length === 1 ? schedules[0].project_dir : null,
    title: `Memory defragment is gone, and so ${schedules.length === 1 ? 'is its schedule' : 'are its schedules'}`,
    message: `It ran ${ran}. Hindsight now looks after the memory, once a week.`, created_at: at,
  });
}

function projectsOf(schedules) {
  const found = new Map();
  for (const row of schedules) {
    if (!row.project_key || isNoProjectKey(row.project_key) || found.has(row.project_key)) continue;
    const { startedBy = null, startedBySource = null } = objectIn(row.request)?.internal ?? {};
    found.set(row.project_key, { key: row.project_key, dir: row.project_dir ?? null, createdBy: row.created_by ?? null, startedBy, startedBySource });
  }
  return [...found.values()];
}

function pauseSchedulesWithGoneStep(db, tables, at) {
  for (const row of tables.rows('schedules', "status = 'active'")) {
    if (!holdsGoneStep(db, startedWorkflowId(db, { request: row.request, presetId: row.preset_id }))) continue;
    tables.write('schedules', row.id, { status: 'paused', pause_reason: GONE_STEP_REASON, next_run_at: null, updated_at: at });
    db.prepare("DELETE FROM scheduled_runs WHERE schedule_id = ? AND status = 'scheduled' AND owner_pid IS NULL").run(row.id);
    tables.add('notifications', { scope: 'schedule', kind: 'paused', severity: 'problem', schedule_id: row.id, project_dir: row.project_dir,
      title: row.title, message: `${GONE_STEP_ROW}. ${GONE_STEP_TEXT}`, created_at: at });
  }
}

export function closeDefragmentWork(db, { now = new Date() } = {}) {
  const tables = tablesOf(db);
  const at = now.toISOString();
  const isRun = (id) => goneRuns(db, tables, 'id = ?', id).length > 0;
  const starts = (row) => startedWorkflowId(db, { request: row.request, presetId: row.preset_id }) === GONE_ID;
  const isTicket = (row) => { const resumed = resumeTargetOf(row); return resumed ? isRun(resumed) : starts(row); };

  const runs = goneRuns(db, tables, `status IN (${sqlStatuses([...PARKED, ...LIVE])})`)
    .filter((run) => !run.archived_at && !run.deleted_at && (!LIVE_SET.has(run.status) || isDeadOwner(run, { now: now.getTime() })));
  const schedules = tables.rows('schedules').filter(starts);
  const tickets = tables.rows('scheduled_runs', `status IN (${sqlStatuses(OPEN_TICKETS)})`).filter(isTicket);
  const gone = { at, isTicket, schedules, tickets, closing: new Map(runs.map((run) => [run.id, run])) };
  const deleted = new Set([...schedules, ...tickets].map((row) => row.id));

  const moved = moveWaits(tables, gone);
  deletePlannedStarts(db, tables, gone);
  freeFromPresets(tables, gone);
  tables.drop('automation_rules', 'workflow_id', GONE_ID);
  for (const table of ['config_workflow_nodes', 'config_workflow_wires', 'config_workflow_feedbacks']) tables.drop(table, 'workflow_id', GONE_ID);
  if (tables.has('project_config', 'active_workflow_id')) db.prepare('UPDATE project_config SET active_workflow_id = NULL WHERE active_workflow_id = ?').run(GONE_ID);
  for (const run of runs) closeRun(tables, run, at);
  bringCardsInLine(db, tables, { gone, moved, deleted });
  const switchedOn = schedules.filter((row) => row.status !== 'ended');
  tellOnce(tables, switchedOn, at);
  pauseSchedulesWithGoneStep(db, tables, at);
  return { ids: [...deleted], projects: projectsOf(switchedOn) };
}

const ID_COLUMNS = Object.freeze({
  workflows: 'id', project_config: 'active_workflow_id',
  ...Object.fromEntries(['workflow_revisions', 'config_workflow_nodes', 'config_workflow_wires', 'config_workflow_feedbacks', 'automation_rules', 'req_starts',
    'wf_test_examples', 'wf_test_runs', 'wf_test_tries', 'wf_test_judgements', 'wf_test_checker_rounds', 'wf_test_judge_ledger'].map((table) => [table, 'workflow_id'])),
});
const JSON_COLUMNS = Object.freeze([['schedules', 'request'], ['scheduled_runs', 'request'], ['run_sequence_members', 'request'], ['run_sequences', 'grow'],
  ['run_presets', 'setup'], ['pipelines', 'resume_point'], ['pipelines', 'stepper'], ['pipelines', 'run_setup'], ['ask_messages', 'blocks'],
  ['ask_threads', 'composer'], ['ask_threads', 'widgets']]);

export function renameOwnHindsight(db) {
  const tables = tablesOf(db);
  const columns = Object.entries(ID_COLUMNS).filter(([table, column]) => tables.has(table, column));
  const texts = JSON_COLUMNS.filter(([table, column]) => tables.has(table, column));
  const held = (id) => columns.some(([table, column]) => db.prepare(`SELECT 1 FROM ${table} WHERE ${column} = ? LIMIT 1`).get(id))
    || texts.some(([table, column]) => db.prepare(`SELECT 1 FROM ${table} WHERE instr(${column}, ?) > 0 LIMIT 1`).get(`"${id}"`));
  if (!held(HINDSIGHT_WORKFLOW_ID)) return null;
  let n = 2;
  while (held(`${HINDSIGHT_WORKFLOW_ID}-${n}`)) n += 1;
  const id = `${HINDSIGHT_WORKFLOW_ID}-${n}`;
  for (const [table, column] of columns) db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${column} = ?`).run(id, HINDSIGHT_WORKFLOW_ID);
  const [from, to] = [`"${HINDSIGHT_WORKFLOW_ID}"`, `"${id}"`];
  for (const [table, column] of texts) db.prepare(`UPDATE ${table} SET ${column} = replace(${column}, ?, ?) WHERE instr(${column}, ?) > 0`).run(from, to, from);
  return id;
}
