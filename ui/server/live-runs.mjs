// ui/server/live-runs.mjs — the runs this server is running: the frames of a live orchestrator (wireRun), the lists and
// lookups over them, and the clean-up of an entry whose run has ended.
import { prTargetsOfRun } from '../../src/core/runs/run-history.mjs';
import { findPipelineRowById } from '../../src/core/runs/run-rows.mjs';
import { onDiffCommentsChanged } from '../../src/core/diff-comments.mjs';
import { redactAskText } from '../../src/core/ask/redact.mjs';
import { reevaluateReadiness } from '../../src/core/repo-readiness/projects.mjs';
import { onRunEnded } from '../../src/core/pr-status-read.mjs';
import { noteActivity } from '../../src/core/run-activity.mjs';
import { attachRoleReviews } from '../../src/shared/review/role-review.mjs';
import { readRunLabels } from '../../src/core/run-labels-store.mjs';
import { projectKey } from '../../src/core/store.mjs';
import { scopeKey } from '../../src/core/memory-store.mjs';
import { setTicketPipeline, recordOutcome, dependentsOfRun } from '../../src/core/scheduler.mjs';
import { ENDED_SET } from '../../src/shared/run-status.mjs';

export function createLiveRuns(ctx) {
/** A run ended: its buffered `state` frames go (each is a full deep copy; replayEntry sends a fresh snapshot after
 *  the replay), and beyond FINISHED_RUN_CAP the oldest finished pipeline entries leave the runs Map, as a restart
 *  would: History, the run page and every route read a finished run from its saved row. Paused and interrupted
 *  entries are never evicted (they resume from here), nor is one whose teardown still runs (archive waits on it). */
function settleRunEntry(entry) {
  entry.events = entry.events.filter((ev) => ev.type !== 'state');
  entry.endedAt = Date.now();
  const finished = [...ctx.runs.values()].filter((r) => r.orch && (r.kind == null || r.kind === 'run' || r.kind === 'workspace-run')
    && ENDED_SET.has(r.status) && r.settled).sort((a, b) => (a.endedAt || 0) - (b.endedAt || 0));
  for (const r of finished.slice(0, Math.max(0, finished.length - ctx.FINISHED_RUN_CAP))) ctx.runs.delete(r.id);
}

// Every comment mutation in THIS process (the REST routes) pokes the open
// Diff tabs. A poke carries ids only — no payload, so it is idempotent and has no
// ordering concerns; the client refetches and repaints its CARDS, never the diff.
// MCP-side mutations happen in the stdio CHILD process and cannot reach this
// listener; they arrive through the turn's comment hook instead.
onDiffCommentsChanged(({ storeKey, pipelineId }) => {
  ctx.broadcast({ type: 'diff-comments-changed', storeKey, pipelineId });
});

/** Resolve an 8-hex pipeline id to its History store key and poke the open Diff
 *  tabs. Used for MCP-side writes, which happen in the stdio CHILD process and
 *  cannot reach the listener above. The frame is byte-identical to the REST one,
 *  so the client has ONE code path. findPipelineRowById is key-agnostic and
 *  includes archived rows. Exported through `_testing` — the wiring at the ask
 *  turn is a one-liner precisely so this function is the whole testable surface. */
function emitDiffCommentsChanged(runId) {
  try {
    const row = findPipelineRowById(runId);
    if (!row) return false;
    const storeKey = (row.target === 'workspace' || row.workspace_key)
      ? `workspaces/${row.workspace_key}` : row.project_key;
    ctx.broadcast({ type: 'diff-comments-changed', storeKey, pipelineId: row.id });
    return true;
  } catch { return false; }   // a poke is best effort
}

// Append a tagged event to an entry's ring buffer (runId LAST so the runs-Map key
// always wins over any id the orchestrator stamped). Shared by the live wire
// (record) and out-of-band resolutions (resolvePending) so both honor MAX_BUFFER.
// `seq` numbers the entry's events so a client that reconnects (and is replayed the whole
// buffer) skips what it already applied (ui/public/ws-seq.mjs); BOOT_ID in `hello` tells it
// when a restarted server numbers from 1 again.
function bufferEvent(entry, event) {
  entry.seq = (entry.seq || 0) + 1;
  const tagged = { ...event, runId: entry.id, seq: entry.seq };
  entry.events.push(tagged);
  if (entry.events.length > ctx.MAX_BUFFER) entry.events.splice(0, entry.events.length - ctx.MAX_BUFFER);
  return tagged;
}
const broadcastFor = (entry, frame) => { if (!entry.isTest) ctx.broadcast(frame); };   // D21: a test try's frames reach no tab (app.js upserts a run per runId)

// Clear an entry's active pending question and tell EVERY connected client to drop
// its clarify/gate card — not just the tab that answered. A second tab's post-answer
// `phase` event is gated on its own _answering flag, so without this broadcast it
// keeps showing a stale card (and a false "paused" stepper) until the run ends.
// Buffered (so a later reconnect replays the resolution) AND broadcast live. The
// single chokepoint for clearing entry.pendingQuestion: answer, stop, pause, done,
// error all route here. Idempotent + id-aware: a no-op when nothing is pending, or
// when `id` is given and does not match the active question (a stale/dup ack).
function resolvePending(entry, { id = null, reason = 'resolved', by = null, payload = null } = {}) {
  const pq = entry && entry.pendingQuestion;
  // Why: An answer to an older question must not clear the one that waits now: the run would wait with no card.
  if (!pq || (id && pq.id !== id)) return false;
  entry.pendingQuestion = null;
  broadcastFor(entry, bufferEvent(entry, { type: 'question-resolved', id: pq.id, reason }));   // D21: the runner answers a try's questions
  ctx.runEvents.runQuestionResolved(entry, pq, { reason, by, payload });   // plan 06 (C7): the chat's question card flips
  ctx.syncKeepAwake();
  return true;
}

/** Statuses under which an entry no longer drives its pipeline (the resumeRun double-resume guard's list). */
const SETTLED_RUN = new Set(['done', 'stopped', 'error', 'paused', 'interrupted']);
/** A runs-Map PIPELINE entry by its UUID or by its 8-hex History id (scans / agentgens never match). */
function liveRunEntry(id) {
  if (typeof id !== 'string' || !id) return null;
  const isRun = (r) => r && r.orch && (r.kind === 'run' || r.kind === 'workspace-run' || r.kind == null);
  const direct = ctx.runs.get(id);
  if (isRun(direct)) return direct;
  // Why: An ended entry of the same pipeline can stand first: a stop or a direction would go to the dead one.
  let best = null;
  for (const r of ctx.runs.values()) {
    if (!isRun(r) || r.pipelineId !== id) continue;
    if (!best || !SETTLED_RUN.has(String(r.status || '')) || SETTLED_RUN.has(String(best.status || ''))) best = r;
  }
  return best;
}

/** 'global' | 'projects/<key>' — the store scope key a defragment run works on (memory-store.mjs scopeKey). */
function memoryScopeKey(memoryScope, projectDir) {
  return memoryScope === 'global' ? 'global' : `projects/${projectKey(projectDir)}`;
}
/** The live (i.e. not SETTLED_RUN) defragment run on that scope key, or null. A paused defrag is
 *  NOT live — resumeRun refuses to resume it while another one runs.
 *  Amendment B20: "one live defragment run per scope" is enforced by THIS server process over ITS
 *  runs Map. A CLI-started defragment, or a second `worca ui` process on the same home, is not
 *  registered here; such a collision resolves like any two runs today — last sync wins and the
 *  loser's store copy is in `.history` (spec §5 concurrency). A DB-level check is impossible: the
 *  pipelines row carries no memoryScope. */
function liveDefragRun(scopeKeyStr) {
  for (const e of ctx.runs.values()) {
    if ((e.kind || 'run') !== 'run' || !e.orch?.memoryScope) continue;
    if (SETTLED_RUN.has(String(e.status || ''))) continue;
    if (memoryScopeKey(e.orch.memoryScope, e.projectDir) === scopeKeyStr) return e;
  }
  return null;
}

/** Defragments between their check and their runs entry: scope key → the id the run will have. */
const startingDefrags = new Map();
/** Take a memory scope for a defragment that is about to start or to resume, or say which run has it. Much is awaited
 *  before the run has its entry (the team's cap, the tags, the build of the run), and a second request in that time would
 *  find nobody live. So the scope is held from the check on, with nothing awaited in between.
 *  @returns {{liveId: string} | {release: () => void}} the caller releases it once the run has its entry, or has failed */
function holdDefragScope(scopeKeyStr, runId) {
  const liveId = liveDefragRun(scopeKeyStr)?.id ?? startingDefrags.get(scopeKeyStr);
  if (liveId) return { liveId };
  startingDefrags.set(scopeKeyStr, runId);
  return { release: () => startingDefrags.delete(scopeKeyStr) };
}

function summarizeRuns() {
  // W15: a bench is NOT a run. Its entry shares the runs Map for the WS replay
  // plumbing only — leaving it here puts "bench: <key>" in every hello and the
  // client's liveRuns() (which does NOT filter by kind) raises the rail's
  // Running badge over an empty Running list.
  return [...ctx.runs.values()].filter((r) => r.kind !== 'scriptbench' && r.kind !== 'action' && !r.isTest && !(r.kind === 'agentgen' && r.settled)).map((r) => ({
    runId: r.id,
    stepper: r.orch?.state?.stepper ?? null,
    pipelineId: r.pipelineId || null,
    projectDir: r.projectDir,
    title: r.title,
    status: r.status, settled: !!r.settled,   // settled false while the run is still finishing: no base check is asked yet
    // Why the run is paused, or null — ANY orchestrator pause code rides here
    // (e.g. 'usage_limit'), not just the cost pair. Carried in hello so a
    // reload/reconnect restores the cost banner (the client gates that render on
    // 'cost_pipeline'/'cost_total') instead of showing a plain "Paused" card
    // until the next event.
    pauseReason: r.pauseReason || null,
    // The clipped failure message behind reason 'error', or null — so a
    // reload/reconnect restores the "Paused · error" detail, not a bare card.
    pauseDetail: r.pauseDetail || null,
    // A usage limit's own engine (engine-switch.mjs), and the run's engine: a reload keeps
    // the run page's "Resume on <other engine>" offer.
    limitEngine: r.limitEngine || null,
    limitResetAt: r.limitResetAt || null, modelConfirm: r.orch?.state?.modelConfirm || null, limitScope: r.orch?.state?.limitScope || null, limitModel: r.orch?.state?.limitModel || null,   // #1450
    runEngine: r.orch?.state?.runEngine || null,
    ...(Array.isArray(r.orch?.state?.runEngines) ? { runEngines: r.orch.state.runEngines } : {}),
    // Where the run executes (e2b mode only) and whether it still waits for a sandbox slot.
    ...(r.orch?.state?.execEnv ? { execEnv: r.orch.state.execEnv, execEnvWaiting: !!r.orch.state.execEnvWaiting, ...(r.orch.state.execEnvPreparing ? { execEnvPreparing: r.orch.state.execEnvPreparing } : {}),
      // While a question waits: when the parked sandbox is released (the run page's "Answer by" line).
      ...(r.orch.state.execEnvWaitUntil ? { execEnvWaitUntil: r.orch.state.execEnvWaitUntil } : {}),
      // Files from the sandbox to review before running them here (the run page's banner).
      ...(Array.isArray(r.orch.state.execEnvReview) ? { execEnvReview: r.orch.state.execEnvReview } : {}) } : {}),
    startedAt: r.startedAt,
    startedBy: r.startedBy || null,
    // Who last stopped / paused / resumed it ({ kind, by, at }), or null.
    lastAction: r.lastAction || r.orch?.state?.lastAction || null,
    pendingQuestion: r.pendingQuestion || null,
    // Night mode switches + counters ({optIn, override, decisions, flagged}), so a reconnect paints the run-view switch.
    night: r.orch?.state?.night || null,
    networkWait: r.orch?.state?.networkWait || null,
    // kind discriminator so the client routes runs vs agent generations vs
    // workspace runs without guessing; genId/workspaceId are the matching
    // attribution fields.
    kind: r.kind || 'run',
    genId: r.genId || null,
    workspaceId: r.workspaceId || null,
    projectNames: r.projectNames || null,
    tags: r.tags || [],
    ...(r.orch?.workMode && r.orch.workMode !== 'git' ? { workMode: r.orch.workMode } : {}),   // P1b S1
    labels: liveLabels(r),
  }));
}

// Run labels (slice 1): a live entry reads its stored labels once, the first summary after its pipeline id exists,
// so a run recovered after a restart keeps them; the label routes keep r.labels current after that.
function liveLabels(r) {
  if (!r.pipelineId) return r.labels || [];
  if (!Array.isArray(r.labels)) r.labels = readRunLabels(r.pipelineId);
  return r.labels;
}

// Birth announcement for a freshly-registered run: broadcasts the metadata that
// otherwise only travels in a hello snapshot (projectDir, kind, workspace
// attribution, member names), so tabs that did NOT start the run render its
// child row/card correctly without a reload. Not buffered: late joiners get the
// same fields from summarizeRuns().
function announceRun(entry) {
  ctx.broadcast({
    type: 'run-created',
    runId: entry.id,
    title: entry.title,
    projectDir: entry.projectDir,
    kind: entry.kind || 'run',
    workspaceId: entry.workspaceId || null,
    projectNames: entry.projectNames || null,
    status: entry.status,
    startedAt: entry.startedAt,
    startedBy: entry.startedBy || null,
    lastAction: entry.lastAction || null,
    tags: entry.tags || [],
    ...(entry.orch?.workMode && entry.orch.workMode !== 'git' ? { workMode: entry.orch.workMode } : {}),   // P1b S1
    labels: entry.labels || [],
  });
}

// ---------------------------------------------------------------------------
// Wire a core orchestrator's events onto the WebSocket, tagged with runId.
// ---------------------------------------------------------------------------
function subscribe(orch, name, handler) {
  // Support a Node EventEmitter (`.on`), an `.addListener` alias, or an
  // EventTarget-style (`.addEventListener`) "EventEmitter-like" object.
  if (typeof orch.on === 'function') {
    orch.on(name, handler);
  } else if (typeof orch.addListener === 'function') {
    orch.addListener(name, handler);
  } else if (typeof orch.addEventListener === 'function') {
    orch.addEventListener(name, (ev) => handler(ev && ev.detail !== undefined ? ev.detail : ev));
  }
}

function wireRun(entry) {
  const { id, orch } = entry;

  // Chat notifications ride the same per-run subscription (design §4.5): every
  // creation site that wires a run gets chat fan-out for free. Scans/agent-gens
  // use their own wire* helpers and are deliberately not notified.
  if (((entry.kind || 'run') === 'run' || entry.kind === 'workspace-run') && !entry.isTest) {   // D21: no chat notifications for a test try
    try { ctx.chatNotifier.attach(orch, { runId: id, entry }); }
    catch (err) { console.error(`[worca-ui] chat notifier attach failed: ${err && err.message ? err.message : err}`); }
  }

  const record = (event) => {
    // bufferEvent tags runId LAST so the runs-Map key always wins. The
    // orchestrator's `subagent` delta historically carried its own runId
    // (state.id = pipeline SHORT id, NOT this UUID); tagging the UUID last stops
    // the client spawning a phantom run.
    const tagged = bufferEvent(entry, event);
    if (!entry.isTest) ctx.broadcast(tagged);   // a tab upserts a run for any frame with a runId (app.js handleServerMessage); a try sends none
    return tagged;
  };

  for (const name of ctx.EVENT_NAMES) {
    subscribe(orch, name, (payload) => {
      const event = { type: name, ...(payload && typeof payload === 'object' ? payload : { value: payload }) };

      if (name === 'question') {
        // Slice 4: the Plan step card (D1) and a role-review loop's gate card (D8) read the current pass of role reviews.
        attachRoleReviews(event, orch.state?.roleReviews);
        entry.pendingQuestion = event;
      }
      if (name === 'night-decision') {
        (entry.nightDecisions ||= []).push(payload.record);
        // The harness emits night-decision only AFTER answer() accepted the payload, so the
        // card can go. A guardrail row answered nothing: its pause's `done` frame clears the
        // card, and a refused pause leaves the question open for the user.
        if (!payload.record?.guardrail) resolvePending(entry, { id: payload.id, reason: 'night-mode' });
      }
      if (name === 'recovery-auto') {
        // The harness answered its own recovery prompt (the network came back): clear the card in every tab.
        resolvePending(entry, { id: payload.id, reason: 'network-back' });
      }
      if (name === 'done') {
        entry.status = (payload && payload.status) || 'done';
        // A finished run adds to the project's run history, a readiness signal (used.mjs).
        if (entry.projectDir && !entry.workspaceId) void reevaluateReadiness(projectKey(entry.projectDir));
        // Remember the pause reason for summarizeRuns (hello). Reset on every
        // done so a later reasonless finish cannot leave a stale cost banner.
        entry.pauseReason = (payload && payload.reason) || null;
        // ...and WHAT went wrong for an error-pause, reset alongside it.
        entry.pauseDetail = (payload && payload.detail) || null;
        entry.limitEngine = (payload && payload.limitEngine) || null;
        entry.limitResetAt = (payload && payload.limitResetAt) || null;
        resolvePending(entry, { reason: entry.status });
        // B29: ANY run that mounted memory may have synced into its scopes (P1 syncs the mount back
        // at the run end on done, error, stopped and paused alike) — poke every mounted scope so open
        // Memory views refetch. Never gated on `entry.status`: it is mirrored from the earlier `state`
        // frame and already reads 'done' BEFORE _buildResults()/_stampDefrag() have run, while THIS
        // event fires after both (so a defragment frame always follows its stamp).
        if (orch.memory?.dirs?.length) {
          for (const d of orch.memory.dirs) ctx.emitMemoryChanged(scopeKey(d.scope));
        }
        if (payload?.reason === 'cost_pipeline' || payload?.reason === 'cost_total') {
          ctx.emitChanged('budget-changed');
        }
        // Workspace scan: the run just created or updated its workspace (run-harness
        // _finalizeWorkspaceScan, which ran before this event) — refresh every open list (D13).
        const scanOutcome = orch.state?.workspaceScan?.outcome;
        if (scanOutcome === 'created' || scanOutcome === 'updated') ctx.emitChanged('workspaces-changed', `scan-${scanOutcome}`);
        // An automatic re-scan (afterMembersChanged) tells its workspace page how it ended; one a
        // newer member change superseded says nothing — its successor reports instead.
        if (entry.autoRescan && !entry.superseded) {
          const how = entry.status === 'done' ? (scanOutcome === 'updated' ? 'description' : 'rescan-failed')
            : entry.status === 'stopped' ? 'rescan-stopped' : entry.status === 'paused' ? 'rescan-paused' : 'rescan-failed';
          ctx.broadcast({ type: 'workspaces-changed', action: how, workspaceId: entry.workspaceId, runId: entry.id });
        }
      }
      if (name === 'error') {
        // The launch-error channel (a failure BEFORE the pipeline row exists). A
        // converted in-run failure pauses and emits no 'error'; never let a stray
        // one demote a parked run.
        if (entry.status !== 'paused' && entry.status !== 'pausing') {
          entry.status = 'error';
          entry.error = redactAskText((payload && payload.message) || '').split('\n')[0].slice(0, 200) || null;   // C7: why it failed
          resolvePending(entry, { reason: 'error' });
        }
      }
      // An exec means the run is at work, but never revives a settled or pausing one: a stop's frames are state:stopped …
      // exec:error … state:stopped, and a hello sent between them must not read it as running (#1493, #1659).
      if (name === 'exec' && entry.status !== 'pausing' && !SETTLED_RUN.has(String(entry.status || ''))) {
        entry.status = 'running';
      }
      // C7: what each agent does now, its newest tool line (noteActivity keeps a helper's line beside its agent's own).
      if (name === 'log' && payload && payload.level === 'debug' && payload.executionId && String(payload.text || '').startsWith('→ ')) noteActivity(entry, payload);
      if (name === 'state' && payload && typeof payload === 'object') {
        // Mirror status from the snapshot when present. (Pending questions are
        // cleared explicitly on answer/done/error, not from state snapshots.)
        if (payload.status) entry.status = payload.status;
        // Capture the on-disk pipeline short id the orchestrator stamps onto
        // state.id after createPipeline. Guard so null in pre-createPipeline
        // snapshots cannot overwrite a previously-captured value.
        if (typeof payload.id === 'string' && payload.id) {
          const first = !entry.pipelineId;
          entry.pipelineId = payload.id;
          // Scheduled runs: the ticket learns the pipeline it became (provenance columns).
          if (first && entry.ticketId) {
            try { setTicketPipeline(entry.ticketId, payload.id); } catch (err) { console.error(`[worca-ui] ticket link failed: ${err && err.message ? err.message : err}`); }
            ctx.runSequences.sequenceRunKnown(entry, payload.id);   // a run sequence's member names its run (never throws)
          }
        }
      }
      // Requirements (A2 D9): a run a feature started learns its pipeline id; the feature hears status changes.
      // The entry's pipeline id finds the start of a resumed run (a new UUID, the same pipeline).
      ctx.requirementsRunEvent(id, name, payload, entry.pipelineId || null);   // never throws
      if (entry.ticketId && (name === 'done' || name === 'error') && !entry._outcomeRecorded) {
        // Scheduled runs: report how the fired run ended (feed item, failure streak). 'error' is the launch-error channel.
        entry._outcomeRecorded = true;
        try {
          recordOutcome(entry.ticketId, {
            status: name === 'error' ? 'error' : ((payload && payload.status) || 'done'),
            pipelineId: entry.pipelineId || null,
            reason: (payload && payload.reason) || null,
            detail: (payload && (payload.detail || payload.message)) || null,
            limitEngine: (payload && payload.limitEngine) || null,
          });
          ctx.emitChanged('schedules-changed', 'outcome');
        } catch (err) { console.error(`[worca-ui] schedule outcome failed: ${err && err.message ? err.message : err}`); }
      }
      if ((name === 'done' || name === 'error') && !entry._chainNudged) {
        // Run chains: a dependent waits on this run — open its gate now rather than at the next 30 s tick.
        entry._chainNudged = true;
        try {
          const waiting = [...(entry.ticketId ? dependentsOfRun({ ticketId: entry.ticketId }) : []), ...(entry.pipelineId ? dependentsOfRun({ pipelineId: entry.pipelineId }) : [])];
          if (waiting.length) setTimeout(() => { void ctx.schedulerTick(); }, 0);
        } catch (err) { console.error(`[worca-ui] chain nudge failed: ${err && err.message ? err.message : err}`); }
      }
      // Why: A pause ends with done too: cancelling then would drop the resume a person has just scheduled.
      if (name === 'done' && entry.pipelineId && entry.status !== 'paused') {
        // The stored PR answers predate this end: the next read asks (pr-status-read.mjs).
        try { for (const t of prTargetsOfRun(entry.pipelineId)) void onRunEnded(t); } catch (err) { console.error(`[worca-ui] PR status after run end: ${err?.message || err}`); }
        // Terminal (done/stopped/error) — a pending scheduled resume no longer applies.
        // (A 'paused' done is exactly the state a resume ticket targets; never sweep then.)
        ctx.cancelScheduledResumes(entry.pipelineId, {
          by: entry.lastAction && entry.lastAction.by,
          reason: 'the run was resumed or stopped by hand',
        });
      }
      if (name === 'done' && entry.status === 'paused' && payload && payload.limitResetAt && !entry.isTest) {   // no resume ticket for a try
        entry._limitResumeP = ctx.maybeScheduleLimitResume(entry, payload);   // never rejects
      }
      if (name === 'title' && payload && typeof payload.title === 'string') {
        // Keep the in-memory run fresh so a late-joining client's hello
        // (summarizeRuns reads entry.title) sees the settled title.
        entry.title = payload.title;
      }

      // Shaper s5 (D16): a round reports into its origin's card, which gets none of the round's own frames.
      if (name === 'question' || name === 'state' || name === 'done') {
        try {
          const roundOf = orch.state?.branch?.roundOf;
          if (roundOf && roundOf.pipelineId) {
            const key = `${entry.status}|${entry.pendingQuestion?.kind || ''}`;
            if (key !== entry._roundKey) {
              entry._roundKey = key;
              ctx.broadcast({ type: 'round-changed', origin: roundOf.pipelineId });
            }
          }
        } catch (err) { console.error(`[worca-ui] round frame failed: ${err && err.message ? err.message : err}`); }
      }

      record(event);
      if (name === 'done') settleRunEntry(entry);
      // Only the events that can change status or pendingQuestion; log/token frames are far too
      // frequent for a flag check (it reads settings.json synchronously).
      if (ctx.KEEP_AWAKE_EVENTS.has(name)) ctx.syncKeepAwake();
    });
  }
  ctx.syncKeepAwake();
}

return {
  emitDiffCommentsChanged, bufferEvent, broadcastFor, resolvePending, SETTLED_RUN, liveRunEntry, memoryScopeKey, liveDefragRun, holdDefragScope, summarizeRuns,
  announceRun, subscribe, wireRun,
};
}
