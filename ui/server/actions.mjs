// ui/server/actions.mjs — Actions: the services and commands a person starts from a run's checkout, and the setup that goes
// before them.
import { findPipelineRowById } from '../../src/core/runs/run-rows.mjs';
import { bareWorkspaceKey, checkoutRecordsFor } from '../../src/core/runs/run-state.mjs';
import { worcaHome } from '../../src/core/projects.mjs';
import { actionsSettings } from '../../src/core/settings.mjs';
import { ActionRegistry, instanceIdFor, busyRunIdsFromPidFile, actionsPidFile, actionsStateFile } from '../../src/core/actions/registry.mjs';
import { detectBuiltins } from '../../src/core/actions/builtins.mjs';
import { assertNoRawCommand, SETUP_ACTION_ID, ActionConfigError } from '../../src/core/actions/model.mjs';
import { parsePortRange } from '../../src/core/actions/ports.mjs';
import { membersOfRow, setSetupState } from '../../src/core/checkout.mjs';
import { readProjectActions, writeActionsMeta } from '../../src/core/config.mjs';
import { envOptIn } from '../../src/core/model-env.mjs';
import { projectKey } from '../../src/core/store.mjs';
import { sendMapped } from '../routes/http.mjs';

export function createActions(ctx) {
// ---------------------------------------------------------------------------
// Actions (issue #529): check out a finished run, run its setup once, and start the project's
// actions (services and tasks) from Worca. Processes live in an ActionRegistry; each instance gets
// a kind:'action' entry in the shared runs Map for the WS ring buffer and replay (D15).
// ---------------------------------------------------------------------------
const ACTION_ENTRY_CAP = 50;                        // finished action entries kept in `runs`
// Resolved per use, never at import: worcaHome() throws under node:test while WORCA_HOME is unset, and
// several suites import this module without one.
const actionsPidFileNow = () => actionsPidFile(worcaHome());
const actions = new ActionRegistry({ portRange: () => parsePortRange(actionsSettings()) });
Object.defineProperty(actions, 'pidFile', { get: actionsPidFileNow });
Object.defineProperty(actions, 'stateFile', { get: () => actionsStateFile(worcaHome()) });   // Chat reads it (readActionsState)
const stackStates = new Map();                     // `${runId}:${stackId}` -> state reported by runStack (D26)
const stackTokens = new Map();                     // `${runId}:${stackId}` -> token of the live start; deleted by Stop
const setupJobs = new Map();                       // `${runId}:${member}` -> Promise<boolean> (D25)
let builtinsDetected = null;
const builtins = () => (builtinsDetected ??= detectBuiltins({ overrides: actionsSettings() }));
// What detection finds with NO override (Settings › Runs › Actions shows it next to Editor and Terminal).
// PATH does not change under a running server, so once is enough.
let builtinsAuto = null;
const autoDetectedBuiltins = () => {
  const d = (builtinsAuto ??= detectBuiltins({ overrides: {} }));
  return { editor: d.editor?.label || null, terminal: d.terminal?.label || null };
};

/** D4: actions run locally, or on a hosted deployment that opted in. No isInContainer exemption. */
const actionsEnabledHere = (req = null) =>
  !ctx.agentMayBeCaller(req) && (!ctx.REMOTE_MODE || envOptIn('WORCA_ACTIONS_REMOTE'));
function requireActions(req, res) {
  if (ctx.agentMayBeCaller(req)) { refuseAgentCaller(res); return false; }
  if (actionsEnabledHere(req)) return true;
  res.status(403).json({ error: 'Actions are turned off on this hosted deployment. An administrator can enable them with WORCA_ACTIONS_REMOTE=1.', code: 'ACTIONS_DISABLED' });
  return false;
}
const ACTIONS_AGENT_REFUSAL = Object.freeze({ status: 403, body: { error: 'Actions cannot be run or edited from inside the container while agent isolation is on. Open Worca through its published address.', code: 'ACTIONS_AGENT_BLOCKED' } });
function refuseAgentCaller(res) { res.status(403).json(ACTIONS_AGENT_REFUSAL.body); }
function noRawCommand(req, res) {
  try { assertNoRawCommand(req.body); return true; } catch (e) { res.status(400).json({ error: e.message, code: e.code }); return false; }
}
/** D12: live actions of this server plus any other process that shares the pid file. */
const busyActionRunIds = (extra = []) =>
  new Set([...actions.running().map((s) => s.runId), ...busyRunIdsFromPidFile(actionsPidFileNow()),
    // #573: open terminals too. The terminals are made after this; it only runs at request/boot time.
    ...ctx.terminals.busyRunIds(), ...busyRunIdsFromPidFile(ctx.terminalPidFileNow()), ...extra]);

// ── registry → runs Map entry + frames (wireScriptBench's ring buffer, D15) ──────
function actionEntry(instanceId) {
  let e = ctx.runs.get(instanceId);
  if (!e || e.kind !== 'action') {
    e = { id: instanceId, kind: 'action', status: 'starting', events: [], seq: 0, forRun: null, endedAt: null,
      orch: { stop: () => actions.stop(instanceId) } };
    ctx.runs.set(instanceId, e);
    evictFinishedActionEntries();
  }
  return e;
}
function evictFinishedActionEntries() {
  const done = [...ctx.runs.values()].filter((r) => r.kind === 'action' && ['exited', 'failed', 'stopped'].includes(r.status))
    .sort((a, b) => (a.endedAt || 0) - (b.endedAt || 0));
  for (const r of done.slice(0, Math.max(0, done.length - ACTION_ENTRY_CAP))) ctx.runs.delete(r.id);
}
function recordActionFrame(instanceId, frame) {
  const e = actionEntry(instanceId);
  e.seq += 1;
  const tagged = { ...frame, instanceId, seq: e.seq };
  e.events.push(tagged);
  if (e.events.length > ctx.MAX_BUFFER) e.events.splice(0, e.events.length - ctx.MAX_BUFFER);
  ctx.broadcast(tagged);
}
actions.on('line', ({ instanceId, stream, text }) => recordActionFrame(instanceId, { type: 'action-line', stream, text }));
actions.on('status', (snap) => {
  const e = actionEntry(snap.instanceId);
  if (snap.status === 'starting' && e.status !== 'starting') { e.events = []; }   // re-run: fresh buffer, seq keeps rising
  e.status = snap.status; e.forRun = snap.runId; e.endedAt = snap.endedAt;
  recordActionFrame(snap.instanceId, { type: 'action-status', snapshot: snap });
  ctx.emitChanged('actions-changed', snap.status);
});

function runRowForScope(req, res) {
  const scope = ctx.resolveRunScope(req, res);          // query params; answers 400/404 itself
  if (!scope) return null;
  const row = findPipelineRowById(req.params.id);
  const matches = row && (scope.workspaceId ? bareWorkspaceKey(row) === scope.workspaceId : (row.project_key === (scope.projectKey || projectKey(scope.projectDir))));
  if (!matches || row.archived_at) { res.status(404).json({ error: 'pipeline not found' }); return null; }
  return row;
}
const isLiveRun = (id) => ctx.liveRunIds().includes(id);
/**
 * D30: this process is still inside the run's orch.run()/orch.resume() promise. liveRunIds() drops a run
 * the moment its status reads 'done', and that happens BEFORE the harness's finally (teardown + keep
 * policy). `settled` is set by the .finally at each launch site, so a run torn down long ago, or one whose
 * teardown skipped the worktreeRemoved stamp, never reads as finishing. A paused run being stopped
 * (STOPS_IN_FLIGHT) is finishing too: its entry settled long ago, its row and its done frame read
 * stopped, and its teardown is still committing and removing the worktree.
 */
const isFinishingRun = (id) => ctx.STOPS_IN_FLIGHT.has(id) || [...ctx.runs.values()].some((r) => r.kind !== 'action' && r.kind !== 'scriptbench' && r.pipelineId === id && !r.settled);
const memberFor = (row, key) => { const ms = membersOfRow(row); return key ? ms.find((m) => m.projectKey === key) : (ms.length === 1 ? ms[0] : null); };
const checkoutRecOf = (runId, pk) => checkoutRecordsFor(findPipelineRowById(runId))?.members.find((x) => x.projectKey === pk) || null;
async function stopMemberServices(runId, projectKey) {
  for (const k of [...stackTokens.keys()]) if (k.startsWith(`${runId}:`)) stackTokens.delete(k);   // cancel starting stacks first
  // stop() awaits a pending spawn, so a stack step that was mid-launch is caught here too.
  await actions.stopWhere((s) => s.runId === runId && (!projectKey || s.member === projectKey));
  for (const [k, st] of stackStates) if (st.runId === runId) stackStates.delete(k);
  await ctx.terminals.closeWhere((s) => s.runId === runId && (!projectKey || s.member === projectKey), 'system', 'checkout discarded');
}
/** The discardCheckout callback: (projectKey, runId) of the run being discarded, never the caller's run. */
const stopCheckoutServices = (pk, runId) => stopMemberServices(runId, pk);
const activeActionSnaps = (runId) => actions.listFor(runId).filter((s) => ['starting', 'running', 'ready'].includes(s.status));

/**
 * D25: one setup per checked-out member. Concurrent callers share the promise.
 * Resolves true when actions may start (setup ok / none / skipped), false otherwise. Never throws.
 * `enabled` is the D4 gate, computed by the CALLER while it still holds the live request
 * (`actionsEnabledHere(req)`): the job outlives the response, and isInContainer(req) reads req.socket.
 * Taking a value, not `req`, lets the stack loop (which runs after its response) call it too.
 */
function ensureSetup(runId, pk, { enabled, rerun = false }) {
  const key = `${runId}:${pk}`; let settled = false;   // settled: this job wrote a setup state (none / skipped / ok / failed)
  if (setupJobs.has(key)) return setupJobs.get(key);
  const job = (async () => {
    const rec = checkoutRecOf(runId, pk);
    if (!rec) return false;
    const status = rec.setup?.status;
    if (!rerun && ['ok', 'none', 'skipped'].includes(status)) return true;
    if (!rerun && status === 'failed') return false;
    const cfg = readProjectActions(pk);
    if (!cfg.setup) { setSetupState(runId, pk, { status: 'none', at: new Date().toISOString() }); settled = true; return true; }
    if (!enabled) { setSetupState(runId, pk, { status: 'skipped', at: new Date().toISOString() }); settled = true; return true; }
    const t0 = Date.now();
    setSetupState(runId, pk, { status: 'running', at: new Date().toISOString() });
    ctx.emitChanged('pipelines-changed', 'updated');
    let end = null;
    try {
      const snap = await actions.start({ runId, member: pk, worktreeDir: rec.worktreeDir, branch: rec.branch,
        action: { id: SETUP_ACTION_ID, label: 'Setup', kind: 'task', cmd: cfg.setup, cmdWin32: null, cwd: '.', env: [], openUrl: null, ready: { kind: 'immediate' } } });
      end = await actions.waitFor(snap.instanceId, (s) => ['exited', 'failed', 'stopped'].includes(s.status), 3_600_000);
    } catch { /* start failed or timed out → failed below */ }
    const ok = end?.status === 'exited' && end.exitCode === 0;
    const ms = Date.now() - t0;
    setSetupState(runId, pk, { status: ok ? 'ok' : 'failed', exitCode: end?.exitCode ?? null, at: new Date().toISOString(), ms }); settled = true;
    if (ok) writeActionsMeta(pk, { lastSetupMs: ms });
    ctx.emitChanged('pipelines-changed', 'updated');
    return ok;
  })().catch(() => false).finally(() => { setupJobs.delete(key); if (settled) ctx.emitChanged('actions-changed', 'setup-done'); });   // the tab follows actions-changed only: a frame once the job is gone ends "Setting up"
  setupJobs.set(key, job);
  return job;
}

function sendCheckoutError(res, e) {
  const map = { NOT_FOUND: 404, BAD_REQUEST: 400, NOT_FINISHED: 409, RETAINED: 409, BRANCH_MISSING: 409,
    BRANCH_CHECKED_OUT: 409, BRANCH_OUT_OF_REACH: 409, TARGET_EXISTS: 409, SNAPSHOT_FAILED: 409, NOT_AFFECTED: 409, TEST_TRY: 409, GIT_BUSY: 409 };
  sendMapped(res, e, map[e?.code] || 500, { code: e?.code || 'ERROR',
    ...(e?.holder ? { holder: e.holder, projectKey: e.projectKey || null } : {}) });
}

/** Re-running `npm ci` under a live dev server would pull node_modules out from under it. */
const liveActionsOf = (runId, pk) => actions.listFor(runId)
  .some((s) => s.member === pk && s.actionId !== SETUP_ACTION_ID && ['starting', 'running', 'ready'].includes(s.status));
/** A setup command saved after this checkout ran with none (Use this adds one) runs before its next start: never in a
 *  linked folder (the person's own clone runs setup only when asked) and never under a live action of that member. */
const setupLate = (rec, runId, pk) => rec.setup?.status === 'none' && !rec.external && !!readProjectActions(pk).setup
  && !liveActionsOf(runId, pk);

/** Start now, or, while setup is pending/running/interrupted (or added since, `setupLate`), queue behind it (D25). */
async function startOrQueue(req, res, row, m, action, extra = {}) {
  const rec = checkoutRecOf(row.id, m.projectKey);
  if (!rec) return res.status(409).json({ error: 'Check out the run first.', code: 'NOT_CHECKED_OUT' });
  const setup = rec.setup?.status;
  if (setup === 'failed') return res.status(409).json({ error: 'The setup command failed. Fix it and run setup again.', code: 'SETUP_FAILED' });
  const spec = { runId: row.id, member: m.projectKey, worktreeDir: rec.worktreeDir, branch: rec.branch, action };
  const late = setupLate(rec, row.id, m.projectKey);
  if (late || ['pending', 'running', 'interrupted'].includes(setup) || setupJobs.has(`${row.id}:${m.projectKey}`)) {
    const instanceId = instanceIdFor(row.id, m.projectKey, action.id);
    // A queued start that cannot start must say so; nobody is waiting on the HTTP answer any more.
    const report = (text) => {
      recordActionFrame(instanceId, { type: 'action-line', stream: 'sys', text });
      const e = ctx.runs.get(instanceId);                        // never started: mark it finished so the cap can evict it
      if (e && !actions.get(instanceId)) { e.status = 'failed'; e.endedAt = Date.now(); }
      // No registry snapshot exists for a start that never happened: a snapshot-less status frame tells the
      // card to leave "Starts after setup" and carries the reason.
      recordActionFrame(instanceId, { type: 'action-status', snapshot: null, error: text });
      ctx.emitChanged('actions-changed', 'queued-failed');
    };
    ensureSetup(row.id, m.projectKey, { enabled: true, rerun: setup === 'interrupted' || late })   // every caller passed requireActions
      .then((ok) => (ok ? actions.start(spec) : report('Not started: the setup command did not finish successfully.')))
      .catch((e) => report(`Not started: ${e?.message || e}`));
    return res.status(202).json({ ...extra, queued: true, instanceId });
  }
  try {
    res.json({ ...extra, ...(await actions.start(spec)) });
  } catch (e) {
    const status = e?.code === 'PORTS_EXHAUSTED' || e?.code === 'NOT_CHECKED_OUT' ? 409 : e instanceof ActionConfigError ? 400 : 500;
    sendMapped(res, e, status, { code: e.code || 'ERROR' });
  }
}

return {
  actionsPidFileNow, actions, stackStates, stackTokens, setupJobs,
  get builtinsDetected() { return builtinsDetected; }, set builtinsDetected(v) { builtinsDetected = v; }, builtins, autoDetectedBuiltins,
  actionsEnabledHere, requireActions, ACTIONS_AGENT_REFUSAL, refuseAgentCaller, noRawCommand, busyActionRunIds, runRowForScope, isLiveRun,
  isFinishingRun, memberFor, checkoutRecOf, stopMemberServices, stopCheckoutServices, activeActionSnaps, ensureSetup, sendCheckoutError,
  liveActionsOf, setupLate, startOrQueue,
};
}
