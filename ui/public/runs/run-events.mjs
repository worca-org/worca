// ui/public/runs/run-events.mjs — what the server's messages about one run change on that run, and which parts of the page repaint for it.
import { isBrowsableKind } from '../../../src/shared/artifact-kinds.mjs';
import { addNightDecisions } from '../run-page/away-answers.mjs';
import { stepGraphifyFromSteps, stepSkillsFromSteps, execIdOf, execKey } from '../run-page/agent-groups.mjs';
import { BULK_KIND_THRESHOLD } from '../artifacts/render.mjs';
import { closestArtifactIndex } from '../run-page/open-artifact.mjs';
import { costByNode, manifestSig, isPipelineRun, RD_TERMINAL } from './step-model.mjs';

/** " · N requests" when any step went through the model bridge, else ''. Pure. */
export function bridgeRequestsSuffix(steps) {
  const n = (Array.isArray(steps) ? steps : []).reduce((sum, s) => sum + (Number.isFinite(s?.bridgeCalls) ? s.bridgeCalls : 0), 0);
  return n > 0 ? ` · ${n} request${n === 1 ? '' : 's'}` : '';
}

// Night mode decided (or hit a guardrail) on this run: append the record to the run-view list.
// The pending card itself goes away through the server's question-resolved frame.
export function onNightDecision(r, msg) {
  if (!msg || !msg.record || typeof msg.record !== 'object') return;
  addNightDecisions(r, [msg.record]);
  r._decorSeq = (r._decorSeq || 0) + 1;
}

// Every status the server reports lands here. A Pause in flight keeps 'pausing' over a 'running' sent before the
// server took it. A run never goes back to 'starting' (a start or resume mints a new runId): beginRun's late one,
// after a start reply that trails the socket's frames (#1090), never replaces a status the server already sent.
export function applyServerStatus(r, status) {
  if (!status || (r.pausePending && status === 'running') || (status === 'starting' && r.status && r.status !== 'starting')) return;
  r.status = status;
  r.pausePending = false;
}

// Per-run sub-agent lifecycle delta. Upsert into r.subAgents by `id`: a spawn
// inserts/updates the record; a finish updates status + finishedAt + telemetry.
// The decor bump lets the frame hook's repaint (renderRunningView) show the change
// immediately. The authoritative full set still arrives on the `state` snapshot (see onState).
export function onSubagent(r, msg) {
  if (!msg || !msg.id) return;
  let rec = r.subAgents.find((s) => s.id === msg.id);
  if (!rec) {
    rec = { id: msg.id };
    r.subAgents.push(rec);
  }
  // Merge only DEFINED fields (a finish frame may omit spawn-time fields like
  // label/nodeId/stepKey; never overwrite a known value with undefined).
  for (const k of ['label', 'nodeId', 'uiPhase', 'stepIndex', 'cycle', 'stepKey', 'status', 'startedAt', 'durationMs', 'tokens', 'costUsd', 'skills', 'subagentType', 'graphifyCount', 'runModel']) {
    if (msg[k] !== undefined) rec[k] = msg[k];
  }
  if (msg.transition === 'finish') {
    if (msg.status === undefined) rec.status = rec.status === 'running' || rec.status == null ? 'finished' : rec.status;
    rec.finishedAt = msg.finishedAt !== undefined ? msg.finishedAt
      : (msg.ts != null ? new Date(msg.ts).toISOString() : new Date().toISOString());
  }
  r._decorSeq = (r._decorSeq || 0) + 1;   // the footer fan strip reads sub-agents
}

// Per-step MAIN-agent skill delta, keyed by the same nodeId|cycle composite the
// dropdown groups by. The `state` snapshot stays authoritative (rebuilds the map).
// The delta carries the full cumulative superset, so a plain replace is correct.
export function onStepSkills(r, msg) {
  if (!msg || msg.nodeId == null) return;
  if (!r.stepSkills) r.stepSkills = {};
  r.stepSkills[execKey(msg.nodeId, execIdOf(msg), msg.cycle)] = Array.isArray(msg.skills) ? msg.skills : [];
}

// Per-step MAIN-agent graphify-count delta, keyed by the same nodeId|cycle composite
// the dropdown groups by. The delta carries the cumulative running total, so a plain
// replace is correct; the `state` snapshot stays authoritative (rebuilds the map).
export function onStepGraphify(r, msg) {
  if (!msg || msg.nodeId == null) return;
  if (!r.stepGraphify) r.stepGraphify = {};
  r.stepGraphify[execKey(msg.nodeId, execIdOf(msg), msg.cycle)] = Number(msg.graphifyCount) || 0;
}

export function createRunEvents({ deps }) {
  const {
    clearQpanel, alertRun, runStartedAts, dropSupersededPaused, historyCache, historyRowsEdited, onLog, rdOpenRun, rdUpdateSections, inRunsView,
    markLingering, scheduleOnboardingRefresh, loadHistoryView, reloadParkedHistory, parkedInHistory, renderRunningView, renderPipelineTabs,
    updateNavCounts, refreshBudget,
  } = deps;

  // ---------------------------------------------------------------------------
  // Per-run event handlers
  // ---------------------------------------------------------------------------
  // A submitted answer is only confirmed resumed when the next phase/state event
  // for this run arrives (the server returns 200 even for a stale id, so HTTP
  // success is not proof). Clear the pending question + panel here.
  function maybeResume(r) {
    if (!r._answering) return;
    dropPendingQuestion(r);
  }

  // Clear a run's pending question and un-freeze any frontier node left at 'pause'
  // solely because of it: the paused state marks 'pause' iff pendingQuestion != null, so
  // once the question is gone every such mark is stale and would otherwise hold the
  // stepper on a false "awaiting input" until the next phase event. Shared by the
  // local post-answer resume (maybeResume) and the server-broadcast resolution
  // (onQuestionResolved). Caller repaints.
  function dropPendingQuestion(r) {
    r._answering = false;
    r.pendingQuestion = null;
    for (const k of Object.keys(r.nodeStatus)) {
      if (r.nodeStatus[k] === 'pause') r.nodeStatus[k] = 'now';
    }
    clearQpanel(r);
  }

  // The server resolved this run's pending question — answered in THIS or ANOTHER
  // tab, or the run was paused/stopped/finished while it was open. Drop the card in
  // every client, independent of the _answering flag that gates maybeResume(), then
  // repaint so the foot chip + stepper leave the false "paused" state. Id-aware so a
  // late or duplicate resolution cannot wipe a NEWER pending question.
  function onQuestionResolved(r, msg) {
    deps.alerts.onResolved(alertRun(r), msg);
    if (!r.pendingQuestion) return;
    if (msg && msg.id && r.pendingQuestion.id !== msg.id) return;
    dropPendingQuestion(r);
    r._decorSeq = (r._decorSeq || 0) + 1;   // isLive(r) reads pendingQuestion
  }

  function onState(r, msg) {
    applyServerStatus(r, msg.status);
    // A row first made by a frame other than run-created has no project yet: the run's own state names it (never rewritten).
    if (!r.projectDir && typeof msg.projectDir === 'string' && msg.projectDir) r.projectDir = msg.projectDir;
    if (msg.startedAt) { r.startedAt = msg.startedAt; runStartedAts.set(r.runId, msg.startedAt); }
    // The harness mirrors startedBy onto its state (creation-immutable), so a live card
    // learns who started the run from the first state snapshot.
    if (typeof msg.startedBy === 'string' && msg.startedBy) r.startedBy = msg.startedBy;
    // Who stopped / paused / resumed it (run-harness _recordAction), on every state snapshot.
    if (msg.lastAction === null || (msg.lastAction && typeof msg.lastAction.by === 'string')) r.lastAction = msg.lastAction;
    // The reviewer ended the run: its reason (null once a state frame says there is none).
    if (msg.reviewStop === null || (msg.reviewStop && typeof msg.reviewStop.reason === 'string')) r.reviewStop = msg.reviewStop;
    // Mirror the on-disk pipeline short id the orchestrator stamps onto state.id
    // after createPipeline. The server captures the same field (ui/server/live-runs.mjs
    // wireRun); without this the run model only ever gets a pipelineId from the
    // hello snapshot, i.e. after a page reload — and /api/resume keys on it.
    // Guard: id-less pre-createPipeline snapshots must not clobber a captured id.
    if (typeof msg.id === 'string' && msg.id) r.pipelineId = msg.id;
    if (msg.rerunOf && typeof msg.rerunOf === 'object') r._rerunOf = msg.rerunOf;   // Rerun: the harness mirrors the source onto its state
    if (msg.planRef && typeof msg.planRef === 'object') r._planRef = msg.planRef;   // plan 03 C4: the plan the run was given (the Task tab)
    dropSupersededPaused(r);
    if (msg && msg.branch && typeof msg.branch === 'object') {
      // Keep the WHOLE branch record, not just .feature: the detail header's
      // `base →` row needs .source, and the retained-work banner needs
      // .worktreeDir / .commitFailed. r.branchFeature/.branchSource stay as the
      // card's fields — a later snapshot that omits a field must not blank them.
      r.branch = msg.branch;
      if (msg.branch.feature) r.branchFeature = msg.branch.feature;
      if (msg.branch.source) r.branchSource = msg.branch.source;
      if (msg.branch.worktreeDir) r.worktreeDir = msg.branch.worktreeDir;
      if (msg.branch.worktreeRemoved !== undefined) r.worktreeRemoved = msg.branch.worktreeRemoved;
    }
    if (msg.workMode === 'git' || msg.workMode === 'folder' || msg.workMode === 'none') r.workMode = msg.workMode;
    // P5: a workspace run's members (a Folder member carries workMode 'folder'): its Changes tab lists them while it runs, and Archive asks their records.
    if (msg.target === 'workspace') { if (Array.isArray(msg.projects)) r.projects = msg.projects; if (msg.branches && typeof msg.branches === 'object') r.branches = msg.branches; }
    // state.prompt is stamped after createPipeline, so the first snapshots have
    // none; keep the last non-empty value.
    if (typeof msg.prompt === 'string' && msg.prompt) r.prompt = msg.prompt;
    // The run's engine (§4.2): the step pills show only what that engine ran.
    if (typeof msg.runEngine === 'string' && msg.runEngine) r.runEngine = msg.runEngine;
    // Every harness its steps use (a mixed run only): a frame without it drops the copy (a resume that moved every step).
    if (Array.isArray(msg.runEngines) && msg.runEngines.every((e) => typeof e === 'string')) r.runEngines = msg.runEngines;
    else delete r.runEngines;
    // Where it executes (e2b only) and whether it still waits for a sandbox slot.
    if (typeof msg.execEnv === 'string') r.execEnv = msg.execEnv;
    r.execEnvWaiting = !!msg.execEnvWaiting;
    r.execEnvPreparing = typeof msg.execEnvPreparing === 'string' ? msg.execEnvPreparing : undefined;
    r.execEnvWaitUntil = typeof msg.execEnvWaitUntil === 'string' ? msg.execEnvWaitUntil : undefined;
    if (Array.isArray(msg.execEnvReview)) r.execEnvReview = msg.execEnvReview;
    // Swap the manifest when it FIRST arrives OR when its node-id signature changes
    // (a decomposed run rewrites the implementer node into per-phase/per-task nodes
    // mid-run). Rebuild the stepper DOM so subsequent paints address the right nodes.
    if (msg.stepper && (r.stepper == null || manifestSig(msg.stepper) !== manifestSig(r.stepper))) {
      r.stepper = msg.stepper;
      // paintGraphFor mounts the graph renderer into the same host on the next
      // paint; there is no separate structural rebuild any more.
    }
    if (Array.isArray(msg.steps)) {
      r.steps = msg.steps;
      r.costByNode = costByNode(msg.steps);
      r.stepSkills = stepSkillsFromSteps(msg.steps);
      r.stepGraphify = stepGraphifyFromSteps(msg.steps);
    }
    if (typeof msg.totalCostUsd === 'number') r.totalCostUsd = msg.totalCostUsd;
    // The run clock: folded ms + the anchor it runs from (null while the run is parked).
    if (typeof msg.elapsedMs === 'number') {
      r.elapsedMs = msg.elapsedMs;
      r.elapsedSince = typeof msg.elapsedSince === 'number' ? msg.elapsedSince : null;
    }
    // What the open preflight is doing (the glance's status line); null once it ends.
    if (msg.setupStage !== undefined) r.setupStage = msg.setupStage;
    // Night mode switches + counters (run-harness _nightSnapshot): the run-view switch paints from them.
    if (msg.night && typeof msg.night === 'object') r.night = msg.night;
    // Waiting for the network (run-harness _publishNetworkWait): the run page's banner.
    if (msg.networkWait !== undefined) r.networkWait = msg.networkWait || null;
    // Sub-agents: the state snapshot is authoritative (covers late-join/replay and
    // any missed `subagent` delta). Replace wholesale when present; a snapshot that
    // omits the field (older runs / partial snapshots) leaves the delta-built array.
    r.subAgents = msg.subAgents || r.subAgents;
    // v2 run-level outcome fields (ignored by v1 runs, which never send them).
    // roleReviews: the role-review rounds runModel's live role rows read (review A12).
    // sessionHosts: each session's summary (session groups), read by the tray decor and the Sessions tab.
    // scopeNotices (E9): the paths each execution touched outside its checkout, the run page's one quiet scope line.
    // memory (run page restyle 11, C7): the run's memory changes, memorySummary() or null, for its Memory tab.
    for (const k of ['active', 'endReached', 'result', 'warnings', 'scopeNotices', 'wireDeliveries', 'tokens', 'gate', 'progressFacts', 'roleReviews', 'sessionHosts', 'memory']) {
      if (msg[k] !== undefined) r[k] = msg[k];
    }
    // Skills registry §6 board 9: the run's set skills (run-harness state.skillMount) for its Overview.
    if (msg.skillMount !== undefined) r.skillMount = msg.skillMount;
    // Every state event is a new decor generation (runDecorFor memoises on it).
    r._decorSeq = (r._decorSeq || 0) + 1;
    if (msg.title && msg.title !== r.title) r.title = msg.title;
    maybeResume(r);
  }

  // Live title replacement: the LLM title landed, replacing the instant provisional.
  // Update the in-memory run model (source of truth for re-renders); the frame hook
  // (renderRunningView) repaints the Runs row, whose signature carries the title.
  function onTitle(r, msg) {
    if (!msg || typeof msg.title !== 'string' || !msg.title) return;
    r.title = msg.title;                          // model is source of truth for re-renders
    r.titleProvisional = !!msg.provisional;       // false once the real title lands
    // If this pipeline also has a History row (e.g. it finished before the title
    // settled), retitle it too. The pipeline id comes from the MESSAGE — the run model
    // has none.
    patchHistoryTitle(msg.pipelineId, r.title);
  }

  // Retitle a History row in the model; the Runs list repaints from it (no paintHistory()).
  // Pipeline ids are globally unique, so id-only selection is sufficient.
  function patchHistoryTitle(pipelineId, title) {
    if (!pipelineId || !title) return;
    const row = (historyCache.historyAll || []).find((p) => p && p.id === pipelineId);
    if (row) { row.title = title; historyRowsEdited(); }
  }

  function onArtifact(r, msg) {
    if (msg && msg.kind) {
      if (!Array.isArray(r.artifacts)) r.artifacts = [];
      const rec = {
        kind: msg.kind,
        path: msg.path || '',
        nodeId: msg.nodeId ?? null,
        stepKey: msg.executionId ?? null,   // stepKey := executionId (WS field name)
        cycle: msg.cycle ?? null,
      };
      // A rewritten file is re-indexed and re-emitted, and hydration may already
      // have seeded the same file from the server — one row per file either way,
      // carrying the newest attribution.
      // rec.path is absolute; an existing entry may be either — and several rows can
      // suffix-match it, so bind to the CLOSEST rather than the first.
      const at = closestArtifactIndex(r.artifacts, rec.path, (a) => a.kind === rec.kind);
      // Attribution is all the event carries, and `bytes` is not attribution — it is
      // a property of the FILE, which only the hydrated server row knows (sizing a
      // row costs a statSync, so the WS event deliberately omits it). Replacing the
      // row wholesale dropped the size chip the moment a file was rewritten, and
      // the Artifacts tab's seeding (../run-page/artifacts-tab.mjs) skips any row a live event already delivered, so it
      // never came back. Carry it: a size from the last index is stale only by the delta of
      // one rewrite, which beats the row claiming no size at all.
      if (at >= 0) r.artifacts[at] = { ...(r.artifacts[at].bytes != null ? { bytes: r.artifacts[at].bytes } : {}), ...rec };
      else r.artifacts.push(rec);
    }
    // A step that indexes a whole FOLDER emits one event per file — a deck audit
    // takes a screenshot per slide, so 43 arrive back to back and bury the run's
    // narrative. Log the first few of such a run and drop the rest; the Artifacts
    // tab above still receives every one of them.
    //
    // Counted, not de-duplicated: suppressing every adjacent same-kind event
    // swallows distinct deliverables, because deckExport emits deck.html,
    // deck.standalone.html and deck.pdf consecutively as one kind from one node.
    // The threshold is the Artifacts tab's own BULK_KIND_THRESHOLD, so what
    // collapses in the list is what goes quiet in the log.
    // Keyed by EXECUTION as well as kind and node: the build/audit loop re-enters
    // the same node on every fix cycle, and a key of kind+node alone stays over the
    // threshold for the rest of the run — so cycle 2 would log none of its 43
    // screenshots instead of its own first few.
    // No log line for a kind nobody can open — a link to the run DIR or to the
    // deleted questions scratch file only ever 404s. The engine skips the same
    // kinds when it persists, so the live pane and History agree.
    if (!isBrowsableKind(msg.kind)) return;
    // ONE slot keyed by the burst reset its count whenever the key
    // changed, so two executions sweeping folders CONCURRENTLY (a workspace fan-out
    // of an extraFiles-declaring agent; _indexExtraFiles awaits between files, so
    // they interleave) flipped the key on every event and nothing was ever
    // suppressed. A Map counts each burst on its own. Bounded by the run's distinct
    // (kind, execution, node) triples, which is what a burst IS.
    const key = `${msg.kind || ''}\u0000${msg.executionId ?? ''}\u0000${msg.nodeId ?? ''}`;
    if (!r._artifactRuns) r._artifactRuns = new Map();
    const seen = (r._artifactRuns.get(key) || 0) + 1;
    r._artifactRuns.set(key, seen);
    if (seen > BULK_KIND_THRESHOLD) return;
    onLog(r, {
      source: 'artifact',
      level: 'artifact',
      text: `${msg.kind || 'file'}: ${msg.path || ''}`,
      ts: Date.now(),
      path: msg.path || '',
      kind: msg.kind || '',
    });
  }

  // The engine pruned index rows for files that are gone — the audit deletes and
  // recreates shots/ every cycle, so a fix cycle that cuts a slide drops one. The
  // client list only ever grew, so the browser kept rendering the pruned row and
  // clicking it 404s from a route that resolves only among indexed rows.
  function onArtifactGone(r, msg) {
    const paths = msg && Array.isArray(msg.paths) ? msg.paths : [];
    if (!paths.length || !Array.isArray(r.artifacts) || !r.artifacts.length) return;
    let removed = 0;
    for (const p of paths) {
      // EVERY row for the file, not just the closest: a re-kind leaves the same path
      // under two kinds (onArtifact's dedupe is kind-scoped), and the engine prunes
      // the superseded one — dropping a single row here left the file listed twice
      // and counted twice in the per-node badge. For the file-is-gone case, removing
      // all of its rows is equally right.
      for (let at = closestArtifactIndex(r.artifacts, p); at >= 0; at = closestArtifactIndex(r.artifacts, p)) {
        r.artifacts.splice(at, 1);
        removed += 1;
      }
    }
    // Repaint NOW rather than waiting for the next state frame: a run that has
    // finished sends no more, so the stale row would stay clickable for the life of
    // the page. rdUpdateSections self-guards on there being an open screen.
    if (removed && rdOpenRun() === r) rdUpdateSections(r);
  }

  // ---------------------------------------------------------------------------
  // Done / error — converge to a single idempotent terminal path.
  //
  // The server fires BOTH `error` and `done` on an error, and a stop emits
  // state(stopped) -> done. finishRun is guarded by r._finished so the second
  // call no-ops. On finish we paint the terminal stepper, drop the card from the
  // live view, refresh History for that project, then client-evict the heavy
  // fields (logLines/el) while keeping the model in the map so a duplicate
  // hello/event won't recreate it fresh.
  // ---------------------------------------------------------------------------
  function finishRun(r, status, frame, { reload = true } = {}) {
    if (r._finished) return;
    r._finished = true;
    r._finishedAs = status;   // onDone re-arms a run that finished as paused (it is stopped later)
    scheduleOnboardingRefresh();
    r._decorSeq = (r._decorSeq || 0) + 1;   // isLive(r) reads _finished/status/pendingQuestion
    applyServerStatus(r, status);
    r.pendingQuestion = null;
    r._answering = false;
    // No `done` frame carries a timestamp (the orchestrator emits {status,
    // pipelineDir} and bufferEvent in ui/server.mjs tags only runId), so the
    // arrival time is the only honest "finished at" the client can show. Read by the
    // detail Overview's terminal copy (§5.7).
    r.finishedAtMs = Date.now();

    // Clear the card's qpanel + attention before it drops out.
    if (r.el) clearQpanel(r);

    // A paused run is parked in Running (resumable), NOT a finished result: it does
    // NOT linger (no green/red "seen me" marker, never acknowledged-to-drop), keeps
    // its card + log for an in-place Resume, and keeps the user on its focus tab.
    const paused = status === 'paused';

    // Orchestration pipeline finishing LIVE → it lingers (greyed) until opened once.
    const willLinger = !paused && isPipelineRun(r);
    if (willLinger) markLingering(r.runId);  // no-op if already acknowledged

    // A run that finishes while its DETAIL page is open keeps the page until History
    // has its finished row; then rdHandOffOpen moves it to the saved run (same tab).
    // Dropping state.selectedRunId here would switch off `acknowledgeRun`'s repaint
    // guard at the wrong moment.
    // Lingering/acknowledgement is untouched: markLingering above still runs, and
    // the lingerer is acknowledged the next time its detail is opened (showView's
    // running branch, which reads state.selectedRunId — on Back that is '' by then,
    // exactly as before D8).

    // The row leaves the live count (liveRuns excludes terminal statuses).
    renderRunningView();   // the Runs list keeps the lingerer / paused run as a live row
    updateNavCounts();
    renderPipelineTabs();
    // History is machine-wide + decoupled from the project picker now; if the user
    // is looking at it, force-refetch so the just-finished pipeline surfaces with no
    // stale-cache flash (and re-triggers Phase-2 PR enrichment). A paused run's History
    // row is deduped behind its live row, so refreshing is still correct.
    if (reload && inRunsView()) loadHistoryView({ force: true });
    // Elsewhere, a paused row of a run that has now ended would count again once its copy goes (#1659).
    else if (reload && status !== 'paused' && parkedInHistory(r.pipelineId)) reloadParkedHistory();

    // Evict heavy fields ONLY for non-lingerers AND non-paused; lingerers + paused
    // keep their logLines so the open page and Resume have the log context.
    if (!willLinger && !paused) { r.logLines = []; r.el = null; }
  }

  function onDone(r, msg) {
    // A cost pause carries the reason code ('cost_pipeline' | 'cost_total') that
    // drives the card banner, the status pill, and the resume gating. Assigned
    // unconditionally so a later reasonless done clears it, matching the server's
    // own entry.pauseReason reset in wireRun.
    r.pauseReason = msg.reason || null;
    // An 'error' pause also carries the cause it parked on; assigned unconditionally
    // for the same reason as the code above — a later reasonless done must clear it.
    r.pauseDetail = msg.detail || null;
    r.limitEngine = msg.limitEngine || null;
    r.limitResetAt = msg.limitResetAt || null;
    r.modelConfirm = msg.modelConfirm || null;
    r.limitScope = msg.limitScope || null;
    r.limitModel = msg.limitModel || null;
    // A paused run already finished once, as paused. Its stop (or a settle from elsewhere) sends a
    // terminal done on the same runId: finish it again, for real. Never on an `error` frame: onError
    // stays guarded, so a stray error after the pause cannot turn the parked run red.
    if (r._finished && r._finishedAs === 'paused' && RD_TERMINAL.includes(msg.status)) {
      r._finished = false;
      deps.alerts.onResolved(alertRun(r));   // the pause no longer waits on anyone
    }
    finishRun(r, msg.status || 'done', msg);
    // After finishRun: the alert's body is the run's list-row status line (§5a.5), which reads the paused status.
    if (msg.status === 'paused') deps.alerts.onPaused(alertRun(r), r.pauseReason);
    // Nothing else picks up the FINAL spend delta: a non-cost `done` broadcasts no
    // budget-changed, and startBudgetTick refetches only while runs are live. Without
    // this the delta — and the `blocked` flip it can cause — waited for a reload, so
    // Start stayed enabled and the click hit the raw 403 instead of the creation gate.
    refreshBudget();
  }

  function onError(r, msg) {
    // Chat flow C7: why it failed, as the server keeps it (the first line, at most 200 characters).
    const why = msg && msg.message != null ? String(msg.message).split('\n')[0].slice(0, 200) : '';
    if (why) r.error = why;
    finishRun(r, 'error');
  }

  return { onQuestionResolved, onState, onTitle, onArtifact, onArtifactGone, finishRun, onDone, onError };
}
