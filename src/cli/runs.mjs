import { basename } from 'node:path';

import { pauseDetailLine } from '../shared/cli-finding.mjs';
import { getDb } from '../core/db.mjs';
import { listAllPipelines } from '../core/runs/run-history.mjs';
import { readPipelineByKey } from '../core/runs/run-lookup.mjs';
import { readStoreMeta } from '../core/runs/run-rows.mjs';
import { rowElapsedMs } from '../core/runs/run-state.mjs';
import { readRunTags } from '../core/run-tags-store.mjs';
import { readUiInstance } from '../core/ui-instance.mjs';
import { fmtDur, pauseReasonWords, executionCount, loopDeliveries, formatResumeHints } from './render.mjs';
import { formatInstant } from '../shared/schedule/recurrence.mjs';
import { runCostLabel, engineLabel } from '../shared/engine-switch.mjs';
import { parseTag, hasTag } from '../shared/run-tags.mjs';
import { runStatusLine } from '../core/run-status.mjs';
import { liveFeature } from '../core/workspace-prs.mjs';
import { reviewReasonShown } from '../shared/reviewer-stop-words.mjs';
import { fmtUsd } from '../shared/format.mjs';

export const RUNS_HELP = `worca runs: list and inspect pipeline runs

Usage:
  worca runs                      All runs across projects, newest first
  worca runs --status <s>         Filter by status: created | running | paused |
                                  stopped | interrupted | done
  worca runs --project <name>     Filter by project name or key
  worca runs --tag <tag>          Filter by tag: client (any value) or client:acme
                                  (exact); repeatable, every one must match
  worca runs <id>                 One run in detail (any unique prefix)
  worca runs show <id>            One run in detail (same as "worca runs <id>")
  worca runs --json               Machine-readable output (list and detail)

Reads come straight from the Worca store; no Worca server needs to be up.
A paused run shows its pause reason next to the status; the detail view adds
the full message.
`;

const STATUSES = ['created', 'running', 'paused', 'stopped', 'interrupted', 'done'];

const STATUS_COLOR = { running: 'cyan', paused: 'yellow', interrupted: 'yellow', done: 'green', stopped: 'red' };

const usd = (n) => fmtUsd(n, { empty: '$0.00', round: 'fixed' });

function ago(iso) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

const oneLine = (s, max = 60) => {
  const line = String(s || '').split('\n').map((l) => l.trim()).find(Boolean) || '';
  return line.length > max ? `${line.slice(0, max)}…` : line;
};

function valueFlag(rest, name) {
  const i = rest.indexOf(`--${name}`);
  const inline = rest.find((a) => a.startsWith(`--${name}=`));
  if (inline !== undefined) return inline.slice(name.length + 3);
  if (i !== -1) {
    const v = rest[i + 1];
    if (v === undefined || v.startsWith('-')) return null;
    return v;
  }
  return null;
}

export function resolveRunRef(ref, fail, { unknownVerb = false } = {}) {
  const q = String(ref || '').trim();
  if (!q) fail('an id is required (see: worca runs list)');
  const hits = getDb().prepare(
    "SELECT id FROM pipelines WHERE id LIKE ? ESCAPE '\\' ORDER BY COALESCE(updated_at, started_at) DESC LIMIT 21",
  ).all(`${q.replace(/[\\%_]/g, '\\$&')}%`);
  if (!hits.length) {
    fail(unknownVerb
      ? `no run matches "${q}", and "${q}" is not a known verb either (see: worca runs help)`
      : `no run matches "${q}" (see: worca runs list)`);
  }
  if (hits.length > 1) fail(`"${q}" matches ${hits.length > 20 ? 'more than 20' : hits.length} runs; use a longer id`);
  return hits[0].id;
}

const storeKeyOf = (row) => (row.target === 'workspace' && row.workspace_key ? row.workspace_key : row.project_key);

function projectLabel(row) {
  const m = readStoreMeta(storeKeyOf(row));
  const name = m && (m.name || m.workspaceName);
  return name ? String(name) : storeKeyOf(row);
}

function uiUrl(row) {
  const inst = readUiInstance();
  if (!inst) return null;
  const host = !inst.host || inst.host === '0.0.0.0' ? 'localhost' : inst.host;
  return `http://${host}:${inst.port}/#history/${encodeURIComponent(storeKeyOf(row))}/${row.id}`;
}

async function runsList(rest, { out, c, fail }) {
  for (const name of ['status', 'project']) {
    if (rest.includes(`--${name}`) && valueFlag(rest, name) === null && !rest.some((a) => a.startsWith(`--${name}=`))) {
      fail(`--${name} needs a value (see: worca runs help)`);
    }
  }
  const status = valueFlag(rest, 'status');
  const project = valueFlag(rest, 'project');
  const json = rest.includes('--json');

  const tagQueries = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--tag') {
      const v = rest[i + 1];
      if (v === undefined || v.startsWith('-')) fail('--tag needs a value (see: worca runs help)');
      tagQueries.push(v); i++;
    } else if (rest[i].startsWith('--tag=')) tagQueries.push(rest[i].slice('--tag='.length));
  }
  for (const q of tagQueries) if (parseTag(q).error) fail(`--tag: ${parseTag(q).error}`);
  const unknown = rest.filter((a) => a.startsWith('-')
    && !['--json', '--status', '--project', '--tag'].includes(a)
    && !a.startsWith('--status=') && !a.startsWith('--project=') && !a.startsWith('--tag='));
  if (unknown.length) fail(`unknown option(s): ${unknown.join(' ')}; see: worca runs help`);
  if (status !== null && !STATUSES.includes(String(status).toLowerCase())) {
    fail(`--status must be one of ${STATUSES.join(', ')}, got: ${status}`);
  }

  const entries = (await listAllPipelines({ lite: true })) || [];
  const q = String(project || '').toLowerCase();
  const runs = entries.filter((e) => {
    if (status !== null && String(e.status || '').toLowerCase() !== String(status).toLowerCase()) return false;
    if (q && !`${e.projectName}`.toLowerCase().includes(q) && !`${e.projectKey}`.toLowerCase().includes(q)) return false;
    if (tagQueries.length && !tagQueries.every((t) => hasTag(e.tags, t))) return false;
    return true;
  });

  if (json) { out(JSON.stringify(runs, null, 2)); return 0; }
  if (!runs.length) {
    out(entries.length
      ? 'No runs match the given filters (see: worca runs help).'
      : 'No pipeline runs yet. Start one with: worca --prompt "<task>"');
    return 0;
  }
  const rows = [];
  for (const r of runs) {
    const st = r.pauseReason
      ? `${r.status} (${pauseReasonWords(r.pauseReason)})`
      : String(r.status || 'unknown');
    rows.push({ id: r.id, status: st, color: STATUS_COLOR[r.status] || '', engine: engineLabel(r.runEngine), started: ago(r.startedAt), project: oneLine(r.projectName || r.projectKey || '—', 24), title: oneLine(r.title) });
  }
  const HEADER = ['ID', 'STATUS', 'ENGINE', 'STARTED', 'PROJECT', 'TITLE'];
  const cell = (r) => [r.id, r.status, r.engine, r.started, r.project, r.title];
  const width = (i) => Math.max(HEADER[i].length, ...rows.map((r) => cell(r)[i].length));
  const [wId, wStatus, wEngine, wStarted, wProject] = [width(0), width(1), width(2), width(3), width(4)];
  out(c('bold', `  ${'ID'.padEnd(wId)}  ${'STATUS'.padEnd(wStatus)}  ${'ENGINE'.padEnd(wEngine)}  ${'STARTED'.padEnd(wStarted)}  ${'PROJECT'.padEnd(wProject)}  TITLE`));
  for (const r of rows) {
    const [id, status, engine, started, project, title] = cell(r);
    out(`  ${id.padEnd(wId)}  ${c(r.color, status.padEnd(wStatus))}  ${engine.padEnd(wEngine)}  ${started.padEnd(wStarted)}  ${project.padEnd(wProject)}  ${title}`);
  }
  return 0;
}

async function runsShow(argv, { out, c, fail, unknownVerb = false }) {
  const json = argv.includes('--json');
  const unknown = argv.filter((a) => a.startsWith('-') && a !== '--json');
  if (unknown.length) fail(`unknown option(s): ${unknown.join(' ')}; see: worca runs help`);
  const ref = argv.find((a) => !a.startsWith('-'));
  const id = resolveRunRef(ref, fail, { unknownVerb });

  const row = getDb().prepare(`
    SELECT id, project_key, workspace_key, target, title, status, phase, cycle,
           started_at, updated_at, total_cost_usd, total_active_ms, elapsed_ms, elapsed_since, heartbeat_at, started_by, prompt, branch,
           json_extract(CASE WHEN json_valid(resume_point) THEN resume_point END, '$.pauseReason') AS pause_reason,
           json_extract(CASE WHEN json_valid(resume_point) THEN resume_point END, '$.pauseDetail') AS pause_detail
    FROM pipelines WHERE id = ?
  `).get(id);
  if (!row) fail(`no run matches "${ref}" (see: worca runs list)`);

  const full = await readPipelineByKey(storeKeyOf(row), id).catch(() => null);
  const sums = full && full.results && full.results.summary ? full.results.summary : null;
  const added = sums ? sums.linesAdded : null;
  const removed = sums ? sums.linesRemoved : null;
  const st = (full && full.state) || {};
  const resultPath = st.endReached === true && st.result && st.result.path ? String(st.result.path) : null;
  const completed = st.endReached === true;
  const startedBy = typeof row.started_by === 'string' && row.started_by && row.started_by !== 'local' ? row.started_by : null;
  const executions = executionCount(st);
  const loops = loopDeliveries(st);
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const startedClock = Number.isFinite(Date.parse(row.started_at))
    ? formatInstant(Date.parse(row.started_at), tz)
    : null;

  const branch = (() => {
    try { const b = JSON.parse(row.branch); return b && typeof b === 'object' ? { ...b, feature: liveFeature(b) } : null; } catch { return null; }
  })();
  const link = uiUrl(row);
  const statusLine = runStatusLine(row.id);

  if (json) {
    out(JSON.stringify({
      id: row.id,
      title: row.title ?? row.id,
      project: { key: storeKeyOf(row), name: projectLabel(row) },
      status: row.status,
      statusLine,
      phase: row.phase,
      cycle: row.cycle,
      pauseReason: row.pause_reason ?? null,
      pauseDetail: row.pause_detail ?? null,
      engine: st.runEngine || 'claude',
      reviewStop: st.reviewStop ?? null,
      limitEngine: st.limitEngine ?? null,
      startedAt: row.started_at ?? null,
      updatedAt: row.updated_at ?? null,
      costUsd: Number(row.total_cost_usd) || 0,
      activeMs: Number(row.total_active_ms) || 0,
      executions,
      loopDeliveries: loops,
      sourceBranch: (branch && branch.source) || null,
      featureBranch: (branch && branch.feature) || null,
      linesAdded: added,
      linesRemoved: removed,
      resultPath,
      startedBy,
      tags: readRunTags(row.id),
      uiUrl: link,
    }, null, 2));
    return 0;
  }

  out(c('bold', row.title || row.id));
  out(`  id       ${row.id}`);
  out(`  project  ${projectLabel(row)}${row.target === 'workspace' ? `  (${basename(String(row.workspace_key || ''))})` : ''}`);
  const where = row.pause_detail ? `: ${pauseDetailLine(row.pause_detail)}` : '';
  out(`  status   ${row.status}${row.pause_reason ? ` (${pauseReasonWords(row.pause_reason)})${where}` : ''}`);
  if (statusLine) out(`  state    ${statusLine}`);
  if (row.status === 'stopped' && st.reviewStop) out(`  reason   stopped by the reviewer: ${reviewReasonShown(st.reviewStop.reason)}`);
  out(`  phase    ${row.phase || '—'}`);
  out(`  engine   ${engineLabel(st.runEngine)}`);
  out(`  started  ${ago(row.started_at)}${startedClock ? ` (${startedClock})` : ''}`);
  const updatedClock = Number.isFinite(Date.parse(row.updated_at))
    ? formatInstant(Date.parse(row.updated_at), tz)
    : null;
  if (row.updated_at) out(`  updated  ${ago(row.updated_at)}${updatedClock ? ` (${updatedClock})` : ''}`);
  const counts = [];
  if (executions != null) counts.push(`${executions} execution${executions === 1 ? '' : 's'}`);
  if (loops != null) counts.push(`${loops} loop deliver${loops === 1 ? 'y' : 'ies'}`);
  out(`  duration ${fmtDur(rowElapsedMs(row) ?? row.total_active_ms)}${counts.length ? ` · ${counts.join(' · ')}` : ''}`);
  const steps = Array.isArray(st.steps) ? st.steps : [];
  out(`  cost     ${runCostLabel(st.runEngine, row.total_cost_usd, usd, st.runEngines)}${steps.length ? ` · across ${steps.length} step${steps.length === 1 ? '' : 's'}` : ''}`);
  if (branch && (branch.feature || branch.source)) {
    const b = branch.source && branch.feature
      ? `${branch.source} → ${branch.feature}`
      : (branch.feature || `from ${branch.source}`);
    out(`  branch   ${b}`);
  }
  if (added != null && removed != null) out(`  changes  +${added} -${removed}`);
  if (resultPath) out(`  result   ${resultPath}`);
  else if (completed) out('  result   completed');
  if (startedBy) out(`  by       ${startedBy}`);
  const task = oneLine(row.prompt, 100);
  if (task) out(`  task     ${task}`);
  if (link) out(c('gray', `  open     ${link}`));
  if (row.status === 'paused' || row.status === 'interrupted') {
    for (const l of formatResumeHints({ reason: row.pause_reason, limitEngine: st.limitEngine }, row.id, { color: c })) out(`  ${l}`);
  }
  return 0;
}

export async function cmdRuns(argv, { out, c, fail }) {
  const verb = argv[0];
  const rest = argv.slice(1);
  if (verb === 'help' || verb === '--help' || verb === '-h') { process.stdout.write(RUNS_HELP); return 0; }
  if (verb === 'list') return runsList(rest, { out, c, fail });
  if (verb === 'show') return runsShow(rest, { out, c, fail });
  if (!verb || verb.startsWith('-')) return runsList(argv, { out, c, fail });
  return runsShow(argv, { out, c, fail, unknownVerb: true });
}
