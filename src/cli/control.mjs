import { resolve } from 'node:path';
import { sleep } from '../core/async-util.mjs';
import { listProjects } from '../core/projects.mjs';
import { projectKey } from '../core/store.mjs';
import { getDb } from '../core/db.mjs';
import { isDeadOwner } from '../core/runs/run-ownership.mjs';
import { enqueuePipelineCommand, reapPipelineCommands, discardPendingPipelineCommands } from '../core/pipeline-commands.mjs';
import { resolveRunRef } from './runs.mjs';

export const CONTROL_HELP = `worca stop | worca pause: control a run from the terminal

Usage:
  worca stop <id>              Stop a live (a still-pausing one too) or paused run for good (any unique prefix)
  worca pause <id>             Gracefully pause a live run; in-flight nodes are
                               stopped, a resume point is kept; resume with: worca resume <id>
  worca stop --json <id>       Machine-readable output (pause takes it too)

A live run: the command is written to the Worca store and the process that owns the
run picks it up within about a second; no Worca server needs to be up. A paused run
has no owner: stop settles it right here; its work so far is committed onto the run
branch and its worktree is removed; a stopped run cannot be resumed. Stopping an
already-stopped run succeeds (idempotent, for scripts). A stop that cannot confirm because the
run is still finishing its pause exits 1 (still-pausing): run the stop again. An interrupted or finished run
is not controllable; resume an interrupted one with: worca resume <id>.
`;

const SETTLED = new Set(['done', 'stopped', 'paused', 'interrupted']);

const confirmMs = () => {
  const n = Number(process.env.WORCA_CONTROL_CONFIRM_MS);
  return Number.isFinite(n) && n > 0 ? n : 10_000;
};

function refusal(msg) {
  process.stderr.write(`worca: ${msg}\n`);
  return 1;
}

async function cliProjectDirFor(key) {
  for (const p of await listProjects()) if (projectKey(p.path) === key) return p.path;
  return projectKey(resolve(process.cwd())) === key ? process.cwd() : null;
}

function stillPausing(row, { status, commandId, consumed, json, out }) {
  const msg = `run ${row.id} is still finishing its pause; run: worca stop ${row.id} again`;
  if (json) {
    out(JSON.stringify({ id: row.id, title: row.title || row.id, action: 'stop', commandId, outcome: 'still-pausing', status, consumed, error: msg }, null, 2));
    return 1;
  }
  return refusal(msg);
}

function pendingStopOf(id) {
  return getDb().prepare(
    "SELECT id FROM pipeline_commands WHERE pipeline_id = ? AND action = 'stop' AND consumed_at IS NULL ORDER BY id LIMIT 1",
  ).get(id)?.id ?? null;
}

async function stopPaused(row, { json, out, c, commandId = null, consumed = null }) {
  const title = row.title || row.id;
  // Why: The row reads paused before its owner has let go: stopping now would put two processes on one run.
  const readOwner = () => getDb().prepare('SELECT status, owner_pid, owner_host, heartbeat_at FROM pipelines WHERE id = ?').get(row.id);
  const held = (r) => r?.status === 'paused' && r.owner_pid != null && !isDeadOwner(r);
  const release = Date.now() + confirmMs();
  let cur = readOwner();
  while (held(cur) && Date.now() < release) {
    await sleep(250);
    cur = readOwner();
  }
  if (held(cur)) return stillPausing(row, { status: 'paused', commandId, consumed, json, out });
  let interrupts = 0;
  const onSigint = () => {
    interrupts += 1;
    if (interrupts > 1) process.exit(130);
    process.stderr.write("worca: still stopping; the run's work is being committed onto its branch (Ctrl+C again to abandon)\n");
  };
  process.on('SIGINT', onSigint);
  try {
    const { stopPausedRun } = await import('../core/stop-paused.mjs');
    await stopPausedRun(row.id, { by: 'local', projectDirFor: cliProjectDirFor });
  } catch (err) {
    if (err?.code === 'NOT_PAUSED' && getDb().prepare('SELECT status FROM pipelines WHERE id = ?').get(row.id)?.status === 'stopped') {
      if (json) out(JSON.stringify({ id: row.id, action: 'stop', outcome: 'already-stopped', status: 'stopped' }, null, 2));
      else out(`${title} is already stopped.`);
      try { discardPendingPipelineCommands(row.id); } catch {}
      return 0;
    }
    const msg = (err?.message || String(err))
      + (err?.code === 'NO_PROJECT' && /not onboarded/.test(err?.message || '') ? '; register it (worca add --path <project dir>) or run this from the project directory' : '');
    if (json) {
      out(JSON.stringify({ id: row.id, action: 'stop', commandId, outcome: 'refused', status: row.status, consumed, error: msg }, null, 2));
      return 1;
    }
    return refusal(`could not stop run ${row.id}: ${msg}`);
  } finally {
    process.off('SIGINT', onSigint);
  }
  try { discardPendingPipelineCommands(row.id); } catch {}
  try {
    const { cancelResumeTicketsFor } = await import('../core/scheduler.mjs');
    const { byActor } = await import('../core/identity.mjs');
    cancelResumeTicketsFor(row.id, { by: 'local', reason: `the run was stopped${byActor('local')}` });
  } catch {}
  await Promise.all([
    import('../core/metrics/sync.mjs').then((m) => m.drainFlushes({ timeoutMs: 30_000 })).catch(() => {}),
    import('../core/memory-team.mjs').then((m) => m.drainTeamMemoryFlushes({ timeoutMs: 30_000 })).catch(() => {}),
  ]);
  if (json) out(JSON.stringify({ id: row.id, title, action: 'stop', commandId, outcome: 'stop', status: 'stopped', consumed }, null, 2));
  else out(`${c('green', 'Stopped')} ${c('bold', title)}`);
  return 0;
}

async function controlRun(argv, action, { out, c, fail }) {
  const json = argv.includes('--json');
  const unknown = argv.filter((a) => a.startsWith('-') && a !== '--json');
  if (unknown.length) fail(`unknown option(s): ${unknown.join(' ')}; see: worca ${action} help`);
  const ref = argv.find((a) => !a.startsWith('-'));
  if (!ref) fail(`a run id is required (see: worca runs list)`);
  const id = resolveRunRef(ref, fail);

  try { reapPipelineCommands(); } catch {}

  const row = getDb().prepare(
    'SELECT id, title, status, owner_pid, owner_host, heartbeat_at, updated_at, started_at, is_test FROM pipelines WHERE id = ?',
  ).get(id);
  if (!row) fail(`no run matches "${ref}" (see: worca runs list)`);
  if (action === 'pause' && row.is_test) {
    const msg = 'A test try cannot be paused: stop its test instead.';
    if (json) { out(JSON.stringify({ id: row.id, action, outcome: 'refused', status: row.status, error: msg }, null, 2)); return 1; }
    return refusal(msg);
  }

  if (!(row.status === 'running' || (action === 'stop' && row.status === 'pausing'))) {
    if (action === 'stop' && row.status === 'paused') return stopPaused(row, { json, out, c });
    if (action === 'stop' && row.status === 'stopped') {
      if (json) out(JSON.stringify({ id: row.id, action, outcome: 'already-stopped', status: row.status }, null, 2));
      else out(`${row.title || row.id} is already stopped.`);
      return 0;
    }
    const resumeHint = row.status === 'paused' || row.status === 'interrupted' ? `; resume it with: worca resume ${row.id}` : '';
    if (json) {
      out(JSON.stringify({ id: row.id, action, outcome: 'refused', status: row.status, error: `run is "${row.status}", not ${action === 'stop' ? 'live or paused' : 'live'}${resumeHint}` }, null, 2));
      return 1;
    }
    return refusal(`run ${row.id} is "${row.status}": ${action} targets a live ${action === 'stop' ? 'or paused ' : ''}run${resumeHint}`);
  }

  if (isDeadOwner(row)) {
    const msg = `no live owner process for run ${row.id} (pid ${row.owner_pid ?? '—'} on ${row.owner_host ?? '—'})`
      + `; the stale sweep will mark it interrupted; resume with: worca resume ${row.id}`;
    if (json) out(JSON.stringify({ id: row.id, action, outcome: 'no-owner', status: row.status, error: msg }, null, 2));
    else refusal(msg);
    return 1;
  }

  const commandId = (action === 'stop' && row.status === 'pausing' ? pendingStopOf(row.id) : null)
    ?? enqueuePipelineCommand(row.id, action, { by: 'local' }).id;

  const target = action === 'stop' ? 'stopped' : 'paused';
  const deadline = Date.now() + confirmMs();
  let status = row.status;
  while (Date.now() < deadline) {
    await sleep(Math.min(500, Math.max(250, deadline - Date.now())));
    const r = getDb().prepare('SELECT status FROM pipelines WHERE id = ?').get(row.id);
    status = (r && r.status) || status;
    if (status === target || SETTLED.has(status)) break;
  }
  const end = getDb().prepare(
    'SELECT p.status, c.consumed_at FROM pipelines p LEFT JOIN pipeline_commands c ON c.id = ? WHERE p.id = ?',
  ).get(commandId, row.id);
  status = (end && end.status) || status;
  const consumed = Boolean(end?.consumed_at);

  if (action === 'stop' && row.status === 'pausing' && status === 'paused') {
    return stopPaused({ ...row, status }, { json, out, c, commandId, consumed });
  }
  if (action === 'stop' && row.status === 'pausing' && !SETTLED.has(status) && !consumed) {
    return stillPausing(row, { status, commandId, consumed, json, out });
  }

  const title = row.title || row.id;
  const outcome = status === target ? action
    : status === 'done' ? 'finished'
    : SETTLED.has(status) ? 'not-applied'
    : consumed ? 'received' : 'enqueued';
  const code = outcome === 'not-applied' ? 1 : 0;
  if (json) {
    out(JSON.stringify({ id: row.id, title, action, commandId, outcome, status, consumed }, null, 2));
    return code;
  }
  const Verb = action === 'stop' ? 'Stop' : 'Pause';
  if (outcome === action) {
    out(`${c('green', action === 'stop' ? 'Stopped' : 'Paused')} ${c('bold', title)}${action === 'pause' ? c('gray', '; resume with: worca resume ' + row.id) : ''}`);
  } else if (outcome === 'finished') {
    out(c('yellow', `The run finished before the ${action} could act (${title}).`));
  } else if (outcome === 'not-applied') {
    const resumeHint = status === 'paused' || status === 'interrupted' ? `; resume it with: worca resume ${row.id}` : '';
    return refusal(`the ${action} did not apply: run ${row.id} is now "${status}"${resumeHint}`);
  } else if (outcome === 'received') {
    out(c('gray', `${Verb} received by the run, which has not reached "${target}" yet (status: ${status}); check: worca runs ${row.id}`));
  } else {
    out(c('gray', `${Verb} command enqueued; the run has not picked it up yet (check: worca runs ${row.id}).`));
  }
  return 0;
}

export async function cmdControl(verb, rest, { out, c, fail }) {
  if (rest[0] === 'help' || rest[0] === '--help' || rest[0] === '-h') { process.stdout.write(CONTROL_HELP); return 0; }
  return controlRun(rest, verb, { out, c, fail });
}
