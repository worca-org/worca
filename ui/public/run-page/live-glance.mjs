// ui/public/run-page/live-glance.mjs — the first screen of a live run: the numbers and models derived from the run on each frame, its
// cards, its result and the questions that wait.
import { runElapsedMs } from '../../../src/shared/run-elapsed.mjs';
import { runModel } from '../../../src/shared/run-model.mjs';
import { openQuestion } from '../../../src/shared/run-status.mjs';
import { fmtUsd, fmtDuration } from '../../../src/shared/format.mjs';
import { runCostKnown } from '../../../src/shared/engine-switch.mjs';
import { runCostBreakdown } from '../../../src/shared/cost/breakdown.mjs';
import { hdChecks } from '../history/saved-tabs.mjs';
import { liveTotalMs, isTerminalStatus, RD_TERMINAL } from '../runs/step-model.mjs';
import { memberPrsOf } from '../runs/run-prs.mjs';
import { gitOn } from '../git-gate.mjs';
import { mergeBackFactsOf, modelWorkMode, runPrFor } from '../runs/run-items.mjs';
import { glanceState, preflightOpen, nodeLabel } from '../run-glance.mjs';
import { isFolderRun, workModeOf, isGitRun, isNoProjectRun } from '../run-kind.mjs';
import { syncFacts } from '../run-page-head.mjs';
import { paintRerunOf } from '../run-presets/run-to-preset.mjs';
import { changesCounts } from '../folder-changes.mjs';
import { paintRovNums, progressNums, nowModel, paintRovNow } from '../run-overview.mjs';
import { costSummaryText } from '../cost-breakdown.mjs';
import { glanceCostNote } from '../history/cost-popover.mjs';
import { hdCheckoutFor } from '../history/retained-work.mjs';
import { askKindOf } from '../ask/registry.mjs';
import { AGREEMENT_TITLE } from '../requirements-attach/agreement-card.mjs';
import { gateTitle } from '../ask/gate-card.mjs';
import { recoveryTitle } from '../ask/recovery-card.mjs';
import { ownHead } from '../ask/card-chrome.mjs';
import { prStatusKey } from './pr-status.mjs';
import { isDisplayableArtifact } from './open-artifact.mjs';
import { rdHash, scrollToQuestions } from './live-page.mjs';
import { paintResultCard, tasksDoneOf, resultFiles, rdCheckoutGroup } from './page-parts.mjs';

export function questionCount(pq) {
  if (!pq) return 0;
  if (Array.isArray(pq.questions)) return pq.questions.length;
  if (Array.isArray(pq.issues)) return pq.issues.length;
  return 1;
}

// ── The glance: status line, sheet ──────────────────────────────────────────
// Everything on it is derived from the run model on each frame, so
// it can never disagree with the Details tabs. Only the result sheet reads the saved
// run (rdLoadData), once per status.

function rdChecksCount(r) {
  const d = r._rdData && r._rdData.data;
  if (!d || !d.results) return null;
  return hdChecks(d.results).length;
}

// A finished run seen only through `hello` (a reload after it ended) carries no ledger:
// the server never re-subscribes it. Its saved state has the same fields, so the glance
// reads through to it once rdLoadData lands.
// Run page restyle S15: the copy also takes the facts the status line reads (task counts, loop sends, tokens, the
// notices), keeps the run's `_decorSeq` (the line's cache generation) and no decor cache: a spread would share the
// live run's `_decorCache` and `_progressMemo`, which describe the run before its saved ledger.
export function rdGlanceRun(r) {
  const st = r._rdData && r._rdData.data && r._rdData.data.state;
  if (!st || (Array.isArray(r.steps) && r.steps.length)) return r;
  const copy = {
    ...r,
    steps: Array.isArray(st.steps) ? st.steps : [],
    stepper: r.stepper && r.stepper.graph ? r.stepper : (st.stepper || r.stepper),
    totalCostUsd: r.totalCostUsd || st.totalCostUsd || 0,
    _savedActiveMs: typeof st.totalActiveMs === 'number' ? st.totalActiveMs : null,
    ...(runElapsedMs(r) == null ? { elapsedMs: st.elapsedMs ?? null, elapsedSince: null } : {}),
    progressFacts: st.progressFacts ?? null,
    wireDeliveries: st.wireDeliveries || {},
    tokens: st.tokens || {},
    warnings: Array.isArray(st.warnings) ? st.warnings : [],
    scopeNotices: Array.isArray(st.scopeNotices) ? st.scopeNotices : [],
  };
  delete copy._decorCache;
  delete copy._progressMemo;
  return copy;
}

// The summed step time: the run time of a run saved before the clock. From the live ledger, or the
// saved total when the ledger is gone.
function rdSummedMs(r, now = Date.now()) {
  return liveTotalMs(r.steps, now) || (typeof r._savedActiveMs === 'number' ? r._savedActiveMs : 0);
}

// The run time every headline shows: the engine's run clock (1 s per real second, parallel work
// counted once), ticking only while the run works. A run without the figure reads its summed time.
export function rdElapsedMs(r, now = Date.now()) {
  const live = (r.status === 'running' || r.status === 'starting') && r.pendingQuestion == null;
  const ms = runElapsedMs(r, { now, live });
  return ms != null ? ms : rdSummedMs(r, now);
}

// The heading over a waiting question on the glance: what is asked, by which step. It
// replaces the panel's own header row (title + count badge).
export function askHeading(r, pq) {
  const who = pq.nodeId ? nodeLabel(r.stepper, pq.nodeId) : '';
  // A card with its own head (the agreement, the gate, the recovery) says its title there too (shaper-cards D16).
  if (ownHead(pq)) {
    const k = askKindOf(pq);
    return k === 'gate' ? gateTitle(who) : k === 'recovery' ? recoveryTitle(who) : AGREEMENT_TITLE;
  }
  const n = Array.isArray(pq.questions) ? pq.questions.length : (Array.isArray(pq.issues) ? pq.issues.length : 1);
  switch (pq.kind) {
    case 'workflow': return 'Review the workflow';
    case 'form': return pq.title ? String(pq.title) : (who ? `${who} needs your input` : 'Your input is needed');
    default:
      if (!who) return n > 1 ? `${n} questions` : 'A question';
      return n > 1 ? `${n} questions from ${who}` : `A question from ${who}`;
  }
}

// Live twin of hdRetainedFor. A run model has no authoritative `retainedWork`
// field — that one is minted by /api/history from an existsSync gate — so derive
// it from the state snapshot's branch.commitFailed stamp, which is exactly the
// fallback History uses on a deep link.
export function rdRetainedFor(r) {
  // Discarded from this screen. The endpoint clears commitFailed in the DB only
  // (pipeline-delete.mjs), and `r.branch` is replaced wholesale by every later
  // `state` frame from an orchestrator that still carries the stamp — so the
  // clear has to live on the run, outside `branch`, or the banner comes back
  // claiming work is retained for a worktree that is gone.
  if (r._retainedDiscarded || r._retainedApplied) return null;   // cleared here: Discard worktree / Apply to branch
  const br = r.branch && typeof r.branch === 'object' ? r.branch : {};
  if (!br.commitFailed || !br.worktreeDir || br.worktreeRemoved === true) return null;
  return {
    reason: br.commitFailed.code || 'unknown',
    members: [{
      projectKey: null,
      worktreeDir: br.worktreeDir,
      branch: br.feature || null,
      code: br.commitFailed.code || null,
      step: br.commitFailed.step || null,
      message: br.commitFailed.message || '',
      at: br.commitFailed.at || null,
    }],
  };
}

export function createLiveGlance({ deps }) {
  const {
    rdOpenRun, paintRdBanners, storedPrOf, memoFor, prStatusCache, paintFolderBars, rdLoadData, loadHistoryView, rdCtx, rdFolderMembers,
    paintMemberBars, rdPaintTabBadges, paintRdStatus, nowModelLabels, prHostAvailable, histPrEligible, historyCache, paintRdMenuCarriers,
    paintActionsRowValue, rdNoticeCarrier, renderQpanel, paintQpanelDeadline, setPanelBusy,
  } = deps;

  // A finished run on the Running page reads its PR from History's rows, and gets no live
  // frames of its own: repaint its glance when those rows (or one row's PR) arrive.
  // `pipelineId` narrows it to that run; omitted, whatever run is open.
  function rdRepaintOpenGlance(pipelineId = null) {
    const r = typeof rdOpenRun === 'function' ? rdOpenRun() : null;
    if (!r || !deps.runDetailState || !deps.runDetailState.screen) return;
    if (pipelineId && r.pipelineId !== pipelineId) return;
    paintRdBanners(deps.runDetailState.screen, r);   // the worktree notice reads these rows too (checkout, retained work)
    paintRdGlance(deps.runDetailState.screen, r);
  }

  /** Runs redesign slice 4: the raw run the run page's model reads. A live run object (makeRun) carries no `pr`: once
   *  the run has ended, take the PR from its History row, so a finished run with an open PR reads In review (as the list
   *  does), not Ready. */
  function rdModelRun(r) {
    if (!r) return r;
    // Projects, any way: the model words a Folder run (its changes), a run without a project, and a git run while git
    // is missing (no git chrome: never Ready to ship).
    const mode = modelWorkMode(r);
    const kind = { ...(mode !== 'git' ? { workMode: mode } : {}), ...(mode === 'folder' ? { changes: (isTerminalStatus(r.status) && rdFolderChanges(r)) || null } : {}),
      ...(gitOn() ? {} : { gitChrome: false }) };
    const base = Object.keys(kind).length ? { ...r, ...kind } : r;
    if (!isTerminalStatus(r.status)) return base;
    const h = rdHistoryRecord(r);
    const pr = runPrFor(h, storedPrOf(r.pipelineId));       // D1: History's PR, else the group member's stored one
    const watch = (h && h.watch) || r.watch || null;       // D24: the Watch PR fact, when the History row carries it
    const memberPrs = memberPrsOf(h);                      // #784: a workspace run's member PRs roll into the chip
    const inBase = (h && h.inBase) || null;                // D8: the work is already in its base (History, local refs)
    const prUnknown = !!(h && h.prUnknown);
    const merge = mergeBackFactsOf(h);                     // a refused merge back reads Needs you here too
    const nothingChanged = !!(h && h.nothingChanged);      // the live run carries no such fact: take History's
    return pr || watch || memberPrs.length || inBase || prUnknown || merge.sameAsSource || nothingChanged
      ? { ...base, ...(pr ? { pr } : {}), ...(watch ? { watch } : {}), ...(memberPrs.length ? { memberPrs } : {}), ...(inBase ? { inBase } : {}),
        ...(prUnknown ? { prUnknown } : {}), ...(nothingChanged ? { nothingChanged } : {}), ...merge } : base;
  }

  const rdModel = (r) => runModel(rdModelRun(r), { memo: memoFor(r.pipelineId || r.runId) });

  /** Run page restyle run 07 (C13): the run PAGE's model. History rows never carry `watch`, so the page reads Needs you
   *  from a stopped watch through the PR status cache, keyed on the History record's scope (as headFactsOf builds it,
   *  never the live run's own projectKey). Page only: rdModelRun, rdModel and histRun feed the Runs list and stay. */
  function withPrWatch(run, scope) {
    if (!run || run.watch || !scope || !scope.id) return run;
    const hit = prStatusCache.get(prStatusKey(scope));
    return hit && hit.watch ? { ...run, watch: hit.watch } : run;
  }

  function rdPageModel(r) {
    const rec = r && r.pipelineId && isTerminalStatus(r.status) ? rdHistoryRecord(r) : null;
    return runModel(withPrWatch(rdModelRun(r), rec ? { id: rec.id, projectKey: rec.projectKey } : null), { memo: memoFor(r.pipelineId || r.runId) });
  }

  function paintRdGlance(screen, r, model) {
    const glance = screen.querySelector('.rd-glance');
    if (!glance) return;
    const terminal = RD_TERMINAL.includes(r.status);
    if (terminal) void rdLoadData(r);
    paintRerunOf(glance.querySelector('.rd-kv [data-fact="rerun"]'), (r._rdData && r._rdData.data && r._rdData.data.state && r._rdData.data.state.rerunOf) || r._rerunOf);
    syncFacts(glance.querySelector('.rd-kv'));
    // The headline reads the PR from History's rows, which reload on `pipelines-changed`
    // only while History is the open view: a run that just ended here has no row yet.
    // Ask for them once (the reload also starts the PR lookup; rdRepaintOpenGlance
    // repaints when either answers).
    if (terminal && r.pipelineId && !r._histAsked && !rdHistoryRecord(r)) {
      r._histAsked = true;
      void loadHistoryView({ force: true });
    }
    const live = r;
    r = terminal ? rdGlanceRun(r) : r;
    const folder = isFolderRun(live); const fchanges = folder ? (rdFolderChanges(live) || { state: 'pending' }) : null;
    screen.dataset.glance = glanceState(r);

    // Runs redesign slice 4 (D19): the card head, the Group row and the model's actions. The run's own bar only: the
    // Group row says where the run sits, so no chain bar and no slice line (Known bug 9).
    const m = paintRdStatus(screen, live, model);
    // Only while a question waits is the header's state line a control (see openRunDetail); the card says the state once,
    // in its headline (D6). A PR-driven Needs you has no question to jump to.
    const asking = m.state === 'needs-you' && !m.prNeeds;
    for (const link of screen.querySelectorAll('.rd-header > .run-state-line')) {
      if (link.classList.contains('is-link') !== asking) {
        link.classList.toggle('is-link', asking);
        if (asking) {
          link.setAttribute('role', 'button');
          link.tabIndex = 0;
        } else {
          link.removeAttribute('role');
          link.removeAttribute('tabindex');
          link.removeAttribute('aria-label');
        }
      }
      // A label replaces what a screen reader reads, so the header line's keeps its state; refreshed on every paint.
      if (asking) link.setAttribute('aria-label', [link.dataset.text, 'Go to the questions'].filter(Boolean).join('. '));
    }

    // The Progress card's numerals and the Now card (run page restyle runs 06, 08).
    paintRdCards(screen, live, m);
    const rdFm = rdFolderMembers(live);   // P5: a workspace run applies per member (its Changes tab)
    paintFolderBars(screen, { pipelineId: live.pipelineId, status: live.status, changes: live.kind === 'workspace-run' ? null : fchanges });
    paintMemberBars(screen, { pipelineId: live.pipelineId, status: live.status, members: rdFm });
    if ((folder || rdFm.length) && terminal) rdPaintTabBadges(screen, rdCtx(live));   // the saved counts land after the tabs were built (P5: a mixed run's Folder members too)

    paintRdResult(screen, r);
  }

  /** Run page restyle run 06 (C2): the live screen's Progress numerals. `r` is the live run; an ended one reads its saved
   *  facts (rdGlanceRun). Time ticks (`.rov-time`, timerTick) only while steps execute. Changes
   *  only once the run finished its work (status done, D8): new and changed files, to the Diff tab (a Folder run's copy, to
   *  its Changes tab); a live run shows no file count (the Diff tab's badge has it).
   *  Run 08 (C6): the Now card, from the same run; `m` is the page model paintRdStatus returned (its state and role rows). */
  function paintRdCards(screen, r, m = null) {
    const g = RD_TERMINAL.includes(r.status) ? rdGlanceRun(r) : r;
    let changes = null;
    if (r.status === 'done') {
      if (isFolderRun(r)) {
        const fc = changesCounts(rdFolderChanges(r) || { state: 'pending' });
        changes = fc ? { files: fc.total, href: `#${rdHash(r.runId, 'details', 'changes')}` } : null;
      } else {
        const s = r._rdData?.data?.results?.summary;
        changes = s ? { files: (s.filesNew || 0) + (s.filesChanged || 0), href: `#${rdHash(r.runId, 'details', 'diff')}` } : null;
      }
    }
    paintRovNums(screen.querySelector('.rov-lead'), progressNums({
      activeMs: rdElapsedMs(g),
      cost: runCostKnown(g.runEngine, g.runEngines) !== 'none' ? (g.totalCostUsd || 0) : null,
      costNote: glanceCostNote(g, costSummaryText(runCostBreakdown(g.steps, g.totalCostUsd), fmtUsd)),
      ticking: (g.status === 'running' || g.status === 'starting') && g.pendingQuestion == null,
      changes,
    }, { duration: fmtDuration, usd: fmtUsd }));
    paintRovNow(screen.querySelector('.rov-pair > .rov-now'), nowModel(
      { steps: g.steps, stepper: g.stepper, active: g.active, pendingQuestion: openQuestion(g), status: g.status },
      { state: m ? m.state : '', models: nowModelLabels(g.stepper, g.runEngine, g.steps), now: Date.now(), roles: m ? m.roles : null,
        setup: { workMode: workModeOf(r), preflight: preflightOpen(g), stage: g.setupStage } }), { duration: fmtDuration });
    // Run 08 (C7): Result, once the run finished its work. A row whose data has not landed is left out: rdLoadData repaints
    // the glance when the saved results arrive.
    const results = r._rdData?.data?.results || null;
    const fcR = isFolderRun(r) ? changesCounts(rdFolderChanges(r) || { state: 'pending' }) : null;
    paintResultCard(screen.querySelector('.rov-pair > .rov-result'), {
      done: r.status === 'done', checks: rdChecksCount(r), tasksDone: tasksDoneOf(g.steps),
      files: gitOn() && isGitRun(r) ? resultFiles(results, rdFolderMembers(r)) : null, folderFiles: fcR ? fcR.total : null,
      artifacts: Array.isArray(r.artifacts) ? r.artifacts.filter(isDisplayableArtifact).length : 0,
      artifactsLevel: isNoProjectRun(r) ? '' : 'advanced',
    });
  }

  // The finished headline's PR input (run-glance.mjs doneHeadline): the PR's own state, or what is known.
  // No row yet, or the lookup answered nothing yet -> PENDING; no PR host, or a run that cannot
  // open one (workspace, branch gone) -> UNAVAILABLE; otherwise NONE.
  function glancePrInput(record) {
    const pr = record && record.pr;
    if (pr && typeof pr === 'object') return String(pr.state || '').toUpperCase() || 'UNAVAILABLE';
    if (!record) return 'PENDING';
    if (record.inBase) return 'IN_BASE';                    // D8: no PR of its own, its work already in its base
    if (record.sameAsSource && record.mergeBack?.merged !== false) return 'UNAVAILABLE';   // on the source (head == base): no PR, no "checking" placeholder
    if (!prHostAvailable()) return 'UNAVAILABLE';
    if (record.prUnknown) return 'UNKNOWN';                 // a PR could exist and was never read
    if (pr === undefined) return 'PENDING';
    return histPrEligible(record) ? 'NONE' : 'UNAVAILABLE';
  }

  // The run's History record (PR state, ship-it eligibility), once History has it.
  function rdHistoryRecord(r) {
    return (historyCache.historyAll || []).find((p) => p && p.id === r.pipelineId) || null;
  }

  // Projects, any way: a Folder run's changes — the History row, else the loaded detail's state.changes, else the live
  // state frame's branch.changes (P1a's folder member record).
  function rdFolderChanges(r) {
    const rec = rdHistoryRecord(r); const d = r._rdData && r._rdData.data; return (rec && rec.changes) || (d && d.state && d.state.changes) || (r.kind !== 'workspace-run' && r.branch && typeof r.branch === 'object' && r.branch.changes) || null;   // P5: a workspace's branch is its first member's mirror
  }

  // Every tab (Activity) always (the card head carries the pull request, paintRdHead; the Progress card carries Time and
  // Cost in every state, and Changes once the run is done).
  // Numbers come from results.json. Rebuilt only when its content changes (a replaced row
  // loses :hover).
  function paintRdResult(screen, r) {
    const host = screen.querySelector('.rd-result');
    if (!host) return;
    paintRdMenuCarriers(screen, r);                        // slice 2: the ⋯ Archive's gate reads this row's checkout facts
    if (!RD_TERMINAL.includes(r.status)) { host.hidden = true; return; }   // a live run has no local copy yet
    host.hidden = false;
    if (!host.querySelector('.rd-slist')) host.replaceChildren(rdCheckoutGroup());
    const rec = r.pipelineId ? rdHistoryRecord(r) : null;
    const kept = !(r._retainedDiscarded || r._retainedApplied) && ((rec && rec.retainedWork) || rdRetainedFor(r));
    paintActionsRowValue(screen, hdCheckoutFor(rec), !!(rec && rec.branch) && !kept, () => rdNoticeCarrier(r));
  }

  function paintRdQuestions(screen, r) {
    const host = screen.querySelector('.rd-questions');
    if (!host) return;
    const panel = host.querySelector('.qpanel');
    const pq = openQuestion(r);
    // REBUILD ONLY WHEN THE QUESTION IDENTITY CHANGES. renderQpanel is destructive
    // (`panel.innerHTML = ''`) and paintRunDetail runs on EVERY ws frame —
    // including `log` lines from OTHER runs, which arrive constantly while this run
    // sits parked on its question (handleServerMessage's tail repaints the open
    // detail regardless of which run the frame belongs to). An unconditional
    // rebuild would therefore wipe, mid-answer: the options the user already picked
    // (`.qopt.sel`), the free text being typed, the per-panel `panel.__answers`
    // slots those clicks wrote into, and setPanelBusy's in-flight disabled state.
    // A panel may be built only on identity change (a new question); this guard gives
    // the detail that property. Same shape as the cost-banner's
    // `dataset.bkey` guard in paintRdBanners (History's twin keys on
    // `dataset.pauseReason` — don't go looking for that field here).
    //
    // The kind + question count ride in the key so two consecutive id-less
    // questions cannot collide on a constant 'pending' and leave the second one
    // unpainted. Every server-minted question carries an id, so this is belt and
    // braces, not a hot path.
    // `form` + `version` ride in the key so a CHANGED form rebuilds and an unchanged
    // one never wipes half-typed input (ask-forms design §6).
    const key = pq
      ? [pq.id || 'pending', pq.kind || '', pq.form || '', pq.version == null ? '' : pq.version,
        Array.isArray(pq.questions) ? pq.questions.length
          : (Array.isArray(pq.issues) ? pq.issues.length : 0)].join('|')
      : '';
    // Un-hide BEFORE the rebuild: index.html ships .rd-questions hidden, and a workflow
    // body measures its graph host the moment it is attached (renderWorkflowBody's
    // handle.relayout()). Inside a hidden host clientWidth is 0, so the flow would lay
    // out at the 702 default and the ResizeObserver would re-lay it a frame later — a
    // visible flash on top of the wr-rise entry. The card path already un-hides first.
    host.hidden = pq == null;                    // drives the wr-rise entry
    const head = host.querySelector('.rd-ask-head');
    // A step card carries its own head (title + chip): the run page's heading stays empty for it (shaper-cards D16).
    if (head) head.textContent = pq && !ownHead(pq) ? askHeading(r, pq) : '';
    if (panel && panel.dataset.qid !== key) {
      renderQpanel(r, host);                     // host contains the .qpanel node
      // Stamp '' rather than deleting: `clearQpanel` already removed the attribute,
      // and `undefined !== ''` would be true on EVERY later frame, re-entering the
      // rebuild for the life of the run and defeating the identity guard. A
      // re-asked question still rebuilds, because `'' !== 'q1'`.
      panel.dataset.qid = key || '';             // the node survives innerHTML replacement
      if (pq && deps.wantQuestionsFor && deps.wantQuestionsFor.runId === r.runId) {
        const fresh = Date.now() - deps.wantQuestionsFor.at < 4000;
        deps.wantQuestionsFor = null;
        if (fresh) requestAnimationFrame(() => scrollToQuestions(screen));   // after the panel's entry layout
      }
      // Busy state lives in the DOM, and setPanelBusy only ever covered the panels
      // mounted at the instant it ran. postAnswer KEEPS pendingQuestion on a 200
      // (resume is confirmed by a later frame), so a detail opened mid-answer lands
      // here and mints a fully enabled panel — whose Submit would hit postAnswer's
      // `if (r._answering) return;` and die silently. Re-apply from the model.
      if (r._answering) setPanelBusy(r, true);
    }
    paintQpanelDeadline(r, host);           // the E2B release time follows state frames, not the rebuild key

  }

  return {
    rdRepaintOpenGlance, rdModelRun, rdModel, withPrWatch, rdPageModel, paintRdGlance, glancePrInput, rdHistoryRecord, rdFolderChanges,
    paintRdQuestions,
  };
}
