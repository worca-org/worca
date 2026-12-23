// ui/public/history/detail-head.mjs — the top of a saved run's page: its status, its facts and cards, and what it waits for or came after.
import { copyFromButton } from '../copy-button.mjs';
import { glanceState } from '../run-glance.mjs';
import { isGitRun, isNoProjectRun } from '../run-kind.mjs';
import { changesCounts } from '../folder-changes.mjs';
import { runHeadlineMs } from '../../../src/shared/run-elapsed.mjs';
import { ENDED_SET } from '../../../src/shared/run-status.mjs';
import { fmtDuration, fmtUsd } from '../../../src/shared/format.mjs';
import { outcomeNote } from '../run-outcome.mjs';
import { doneStatusWord } from '../../../src/shared/ship-words.mjs';
import { whenLabel } from '../runs-list.mjs';
import { nowModel, paintRovNow, paintRovNums, progressNums } from '../run-overview.mjs';
import { syncFacts } from '../run-page-head.mjs';
import { runModel } from '../../../src/shared/run-model.mjs';
import { execEnvLabel, execEnvTitleWithArticle } from '../exec-envs.mjs';
import { paintSandboxCell, runExecEnvSeg } from '../run-sandbox-note.mjs';
import { ENGINE_NAMES, engineLabel, isBetaEngine, runCostKnown } from '../../../src/shared/engine-switch.mjs';
import { runCostBreakdown } from '../../../src/shared/cost/breakdown.mjs';
import { costSummaryText } from '../cost-breakdown.mjs';
import { scheduleHref } from '../scheduled-runs/schedule-links.mjs';
import { knownPrAuto, loadRunPrAuto } from '../pr-auto-view.mjs';
import { tagLevel } from '../ui-level.mjs';
import { gitOn } from '../git-gate.mjs';
import { paintRerunOf } from '../run-presets/run-to-preset.mjs';
import { costTriggerFocused, glanceCostNote, paintCostBreakdown, runCostText } from './cost-popover.mjs';
import { hdCheckoutFor, hdRetainedFor } from './retained-work.mjs';
import { estTitle, fmtDate } from '../page-util.mjs';
import { isPaused, liveTotalMs, RD_TERMINAL } from '../runs/step-model.mjs';

// Build a <ul class="issues"> from merged check/finding rows (mirrors the gate card's issue list, ask/gate-card.mjs).
export function issueList(rows) {
  const ul = document.createElement('ul'); ul.className = 'issues';
  rows.forEach((c) => {
    const li = document.createElement('li'); li.className = `issue sev-${c.severity}`;
    const head = document.createElement('div'); head.className = 'issue-head';
    const sev = document.createElement('span'); sev.className = 'issue-sev'; sev.textContent = c.severity;
    head.appendChild(sev);
    if (c.origin) {
      const tag = document.createElement('span'); tag.className = `issue-origin origin-${c.origin}`;
      tag.textContent = c.origin === 'agent' ? (c.isNew ? 'agent · new' : 'agent') : 'review';
      head.appendChild(tag);
    }
    const ttl = document.createElement('span'); ttl.className = 'issue-title'; ttl.textContent = c.title;
    head.appendChild(ttl); li.appendChild(head);
    if (c.detail) { const d = document.createElement('div'); d.className = 'issue-detail'; d.textContent = c.detail; li.appendChild(d); }
    if (c.location) { const l = document.createElement('div'); l.className = 'issue-loc'; l.textContent = c.location; li.appendChild(l); }
    ul.appendChild(li);
  });
  return ul;
}

// Status icon + family. Table-driven so the list card and the detail header can
// share one source of truth.
//
// This does NOT mirror the retired status badge — three mappings diverge
// DELIBERATELY:
//   interrupted / pausing / live|running|starting all land in the amber 'paused'
// family, because the icon column answers "can this be resumed?" (interrupted IS
// resumable), not "did it fail?".
const HIST_STATUS_FAMILY = {
  done: 'done', complete: 'done', completed: 'done',
  stopped: 'stopped', aborted: 'stopped',
  error: 'error', failed: 'error',
  paused: 'paused', pausing: 'paused', interrupted: 'paused',
};
/** The project page Runs card's line: "10 done · 2 error · 1 running now", only the counts that are not zero. A run
 *  going now is counted once, by `live` ("running now"): its history row is left out of the status counts, where
 *  histStatusMeta would file it under the amber paused family it shares for its colour. */
export function projectRunsLine(rows, live) {
  const fam = { done: 0, paused: 0, stopped: 0, error: 0 };
  for (const r of rows) {
    const s = String((r && r.status) || '').toLowerCase();
    if (!HIST_STATUS_FAMILY[s] && ((r && r.live) || s === 'running' || s === 'starting')) continue;
    const f = histStatusMeta(r).family;
    if (f in fam) fam[f] += 1;
  }
  const parts = Object.entries(fam).filter(([, n]) => n).map(([f, n]) => `${n} ${f}`);
  if (live) parts.push(`${live} running now`);
  return parts.join(' · ');
}
export function histStatusMeta(p) {
  const s = String((p && p.status) || '').toLowerCase();
  const family = HIST_STATUS_FAMILY[s]
    || ((p && p.live) || s === 'running' || s === 'starting' ? 'paused' : '');
  const note = outcomeNote(p);
  const word = s === 'pausing' ? 'Pausing…'
    : p && p.resumePending ? 'Resuming…'   // a Resume in flight (the browser's flag)
    : note ? `Done · ${note.text}`          // the caveat rides the word
    : s ? s.charAt(0).toUpperCase() + s.slice(1) : 'Unknown';
  return { family: family || 'paused', word };
}
export function paintHistStatusIcon(host, p) {
  if (!host) return;
  const { family, word } = histStatusMeta(p);
  host.className = host.className.replace(/\bst-\w+\b/g, '').replace(/\s+/g, ' ').trim() + ` st-${family}`;
  host.title = word;
  host.setAttribute('aria-label', word);
  for (const svg of host.querySelectorAll('.sic')) {
    svg.toggleAttribute('hidden', !svg.classList.contains(`sic-${family}`));
  }
}

export function paintHdAfter(screen, record, data = null) {
  const btn = screen.querySelector('.hd-after');
  if (!btn) return;
  // An ARCHIVED run is a read-only record: the chain gate deliberately refuses an
  // archived predecessor ("was archived"), so hide the follow-up until the
  // run is restored — hiding beats a late failure in the New-pipeline form.
  const archived = !!(data && data.state && data.state.archivedAt);
  const id = record && record.id ? record.id : null;
  const noProject = isNoProjectRun({ ...(record || {}), state: data && data.state });
  btn.hidden = !id || archived || noProject;
  btn.onclick = (id && !archived && !noProject) ? () => { location.hash = `#new/after/${id}`; } : null;   // never a handler over a null record
  const status = (record && record.status) || (data && data.state && data.state.status) || '';
  const title = runAfterTitle(String(status).toLowerCase());
  btn.title = title;
  btn.setAttribute('aria-label', title);
}

// Run after's words, on both run pages' bars: a finished run is followed up, any other waited for.
export function runAfterTitle(status) {
  return RD_TERMINAL.includes(status) ? 'Start a follow-up run' : 'Schedule a run after this';
}

// --- detail header: meta line, branch copy, Resume, Archive, banners --------

// The Runs list time style as { day, clock: '' } (one label, so no second clock segment).
// whenLabel returns '' for a falsy value, so a record with no timestamp yields empty segments
// and the painter skips them — never "Invalid Date".
export function splitDateStamp(iso) {
  return { day: whenLabel(iso), clock: '' };
}

function hdDot() {
  const d = document.createElement('span');
  d.className = 'hd-dot';
  d.textContent = '·';
  return d;
}

// Busy-label target. Both DETAIL buttons carry an inline SVG, so a bare
// `btn.textContent = 'Resuming…'` DELETES the icon, and the error path restores
// text only — the icon never comes back. Prefer the `.hd-btn-label` span the
// detail template ships; fall back to the button itself for any caller that
// passes a plain, icon-less button.
export function btnLabelEl(btn) { return btn.querySelector('.hd-btn-label') || btn; }

export function createDetailHead({ deps }) {
  const {
    paintRerunCarrier, runLiveHere, paintFolderBars, paintWorkflowCard, hdPipelineRun, paintHdActions,
    hdCurrentRecord, hdWorkMode, hdChangesOf, hdCanTry, hdFolderMembers, paintMemberBars, groupHomeOf, paintGroupLine,
    paintRunPlace, rdCheckoutGroup, paintActionsRowValue, paintPageHead, stateLineChips, paintRunKindChip,
    paintHdHead, memoFor, hdModelRun, readyFor, paintLimitItem, paintResumeEngineItems, hdLiveRun, hdResumeReason,
    gateHdResume, hdPauseOf, paintHdResumeSwitch, hdRunEngine, hdLimitPauseOf, repaintRunNeed, hdHash, hdRunOf,
    hdChecks, isDisplayableArtifact, paintResultCard, tasksDoneOf, resultFiles, nowModelLabels, personShown,
    personChip, paintAutoBadge, openRunArtifact,
  } = deps;

  // ── History glance ──────────────────────────────────────────────────────────
  // The Running page's glance over the SAVED run. The run
  // controls sit in the shared bar, as on the Running page; the card's one action, the
  // pull request, mirrors the Details header's control, so there is one wiring and one
  // busy state.
  function paintHdGlance(screen, record, data) {
    const glance = screen && screen.querySelector('.hd-glance');
    if (!glance || !data || !data.state) return;
    const st = data.state;
    const mode = hdWorkMode(record, data); const folder = mode === 'folder'; const changes = folder ? (hdChangesOf(record, data) || { state: 'pending' }) : null;
    screen.dataset.glance = glanceState({ status: st.status });   // the status alone: a saved run asks nothing

    // The bar names the run; its state is the headline below.
    const hdTitle = screen.querySelector('.hd-title');
    const runName = (hdTitle && hdTitle.textContent) || record.title || '';
    screen.querySelector('.hd-bar .rd-bar-title').textContent = runName;
    paintPageHead(glance, runName);
    // The run's kind chip rides in the header state line's chips, after the person's.
    paintRunKindChip(stateLineChips(screen), mode);

    // the one status block and the Group row, as on the live page (no bar: the run is finished).
    // The status block is the card head's (paintHdHead: status line, head buttons, route).
    paintHdHead(screen, record, data);
    const home = groupHomeOf(record.id || '');
    paintGroupLine(glance.querySelector('.rd-kv .rd-group-line'), record.id || '', record.title || '', home);
    paintRunPlace(screen, home);
    // The route's PR stop reads the run's PR policy; a new answer repaints the head while this run is still the one shown.
    const hdPrAuto = JSON.stringify(knownPrAuto(data.state.id));
    void loadRunPrAuto(data.state.id, st.status).then((a) => {
      if (a !== undefined && JSON.stringify(a) !== hdPrAuto && deps.histDetailState && deps.histDetailState.data === data) paintHdHead(screen, hdCurrentRecord(record), data);
    });
    paintRerunOf(glance.querySelector('.rd-kv [data-fact="rerun"]'), st.rerunOf);
    paintRerunCarrier(screen.querySelector('.hd-rerun'), { id: st.id, title: record.title || st.title, status: record.status || st.status, live: runLiveHere(st.id) });
    syncFacts(glance.querySelector('.rd-kv'));

    // The Progress numerals (Time · Cost · Changes once done), then the Cost tags cell, as on the Running page.
    paintHdFacts(screen, record, data);

    // The local copy's way out; the tabs are the tab bar's.
    const host = glance.querySelector('.hd-result');
    const keptRow = host.querySelector('.rd-srow-checkout');
    const keptFocus = keptRow && keptRow.contains(document.activeElement) ? document.activeElement : null;
    host.replaceChildren(rdCheckoutGroup());
    const co = hdCheckoutFor(record);
    const held = hdRetainedFor(record, st);
    const canTry = hdCanTry(record, st, held.retained, held.provisional);
    paintActionsRowValue(screen, co, canTry, () => hdCurrentRecord(record), keptRow);
    if (keptFocus && keptFocus.isConnected) keptFocus.focus();   // detaching the row dropped its focus

    // A workspace run applies per member (its Changes tab), never from a run-level bar.
    const hdFm = hdFolderMembers(record, data);
    paintFolderBars(screen, { pipelineId: record.id, status: st.status, changes: record.target === 'workspace' || st.target === 'workspace' ? null : changes });
    paintMemberBars(screen, { pipelineId: record.id, status: st.status, members: hdFm });
    paintHdActions(screen, record, data);
    // The Live workflow card, from the line the head just painted and the saved graph. The status
    // (read only without a line) is the one the page shows (paintHdCards).
    const base = screen._hdDecor || null;
    paintWorkflowCard(screen, { run: st, stepper: st.stepper, steps: st.steps, decorFor: base ? (mode) => ({ ...base, mode }) : null,
      status: String(hdShownStatus(hdPipelineRun(record), String((record && record.status) || st.status || '').toLowerCase()).status || '').toLowerCase() });
  }
  /** A finished saved run's header word, from the run model the Runs list and hdChip read (Ready to ship, In review,
   *  Merged, Needs you). A PR status never read is the model's own word, never "Ready to ship". */
  function hdDoneWord(record, data) {
    const rec = (deps.historyCache.historyAll || []).find((x) => x.id === record.id) || record;
    const m = runModel(hdModelRun(rec, data), { memo: memoFor(record.id) });
    return m.prUnknown ? m.word : doneStatusWord(m.state);
  }
  // A live run in this tab has the last word (its frames are newer than any row). A parked one only ends, and a stop from
  // another tab or the CLI reaches only the row, so an ended row wins over it. (A resume mints a new, live run.)
  function hdShownStatus(tabRun, savedStatus) {
    if (!tabRun) return { status: savedStatus };
    if (tabRun.resumePending) return { status: tabRun.status, resumePending: true };
    const ended = RD_TERMINAL.includes(savedStatus) && deps.HD_RESUMABLE.has(tabRun.status);
    return { status: ended ? savedStatus : tabRun.status };
  }
  function paintHdLive(screen, record, data) {
    // Three exits (the busy return, the not-resumable return, the end): the model, then the row, has the last word after each.
    try {
      const pauseBtn = screen.querySelector('.hd-pause');
      const stopBtn = screen.querySelector('.hd-stop');
      if (!pauseBtn || !stopBtn) return;
      const live = hdLiveRun(record);
      // No live run but a pipeline run in this tab: its newest run ended (resumed elsewhere, then
      // finished), so the load-time pause is stale and the pipeline is over.
      const over = !live && !!hdPipelineRun(record);
      // The saved run's status: the History row when it has one — `pipelines-changed` refreshes it
      // (refreshHdFromRow), so a stop or resume from another tab, the CLI or chat lands here — else
      // the detail loaded with the page (a deep link's minimal record carries no status).
      const savedStatus = String((record && record.status) || (data.state && data.state.status) || '').toLowerCase();
      // The header's status pip: Pausing… / Resuming… at the click, as the bar does, else whichever of the run in this
      // tab and the saved row is further along (a stop from another tab or the CLI reaches only the row).
      paintHistStatusIcon(screen.querySelector('.hd-sic'), hdShownStatus(hdPipelineRun(record), savedStatus));
      // An archived run is a read-only record: no resume, and the stop refuses it (stopPausedRun).
      const archived = !!(data.state && data.state.archivedAt);
      // A paused saved run no run in this tab stands for is stopped through its row (POST /api/stop
      // {pipelineId}). An interrupted one never is: it stays resumable.
      const pausedSaved = !live && !over && !archived && savedStatus === 'paused';
      // Which buttons show is the run model's (paintHdActions). The model lists Stop for every
      // parked row: where this page cannot stop it, Stop is disabled with the reason.
      const stopWhy = live ? (live.status === 'interrupted' ? 'An interrupted run cannot be stopped' : '')
        : pausedSaved ? '' : 'Only a paused run can be stopped here';
      stopBtn.disabled = !!stopWhy;
      stopBtn.title = stopWhy;
      // pauseRun disables Pause and re-enables it only on failure, and frames keep landing before
      // the run flips to `pausing`: never re-enable mid-request. Only a new live run (a
      // resume mints a fresh runId) re-arms it.
      const runId = live ? live.runId : '';
      if (pauseBtn.dataset.runId !== runId) { pauseBtn.dataset.runId = runId; pauseBtn.disabled = false; }
      if (live && live.status === 'pausing') pauseBtn.disabled = true;
      // A refused Pause (pauseRun's CANNOT_PAUSE) has no request in flight: the first status past pausing re-arms it.
      else if (pauseBtn.dataset.awaitStatus) { delete pauseBtn.dataset.awaitStatus; pauseBtn.disabled = false; }

      const split = screen.querySelector('.hd-resume-split');
      const resumeBtn = screen.querySelector('.hd-resume');
      if (!split || !resumeBtn || resumeBtn.dataset.resumeState === 'busy') return;
      const st = data.state;
      // An ARCHIVED run has no run dir to resume from (archive reclaimed it); a restored one
      // keeps its resume_point but the detail read has already dropped st.resumable for the
      // same reason — hide the split either way instead of failing deep in the engine.
      const resumable = !archived && (live ? isPaused(live)
        : !over && deps.HD_RESUMABLE.has(savedStatus) && st.resumable !== false);
      resumeBtn.dataset.resumable = resumable ? '1' : '';   // paintHdActions owns the split's and the button's visibility
      // The callback re-reads the CURRENT record and data (refreshHdFromRow replaces histDetailState.record), and a run
      // that is not resumable never asks.
      const ready = resumable ? readyFor(hdPauseOf(live, screen, data, record), () => {
        if (deps.histDetailState?.screen === screen) paintHdLive(screen, deps.histDetailState.record, deps.histDetailState.data);
      }) : null;
      paintHdResumeSwitch(screen, record, data, live, resumable, ready);
      const resumeMore = screen.querySelector('.hd-resume-more');
      const resumeMenu = screen.querySelector('.hd-resume-menu');
      if (!resumable) {
        if (resumeMenu) resumeMenu.hidden = true;
        if (resumeMore) resumeMore.setAttribute('aria-expanded', 'false');
        return;
      }
      const gate = hdResumeReason(screen, live);
      gateHdResume(resumeBtn, gate);
      // Scheduled resume ("Resume at…" in the split's menu): every resumable pause; cap pauses
      // KEEP the arrow but DISABLE the item (clarify: caps are live decisions).
      paintResumeEngineItems(resumeMenu, hdRunEngine(record, data), hdPauseOf(live, screen, data, record));
      const resumeAtItem = screen.querySelector('.hd-resume-at-item');
      if (resumeAtItem) {
        const refused = deps.SCHEDULE_REFUSED_PAUSE.has(gate.reason);
        resumeAtItem.disabled = refused;
        resumeAtItem.title = refused
          ? 'This run paused on a cost cap. Continuing past it is a live decision and cannot be scheduled.'
          : '';
      }
      const pause = hdPauseOf(live, screen, data, record);
      paintLimitItem(screen.querySelector('.hd-resume-limit-item'),
        pause.reason === 'usage_limit' ? hdLimitPauseOf(screen, data, record, pause) : null);
    } finally {
      paintHdActions(screen, record, data);
      // The row reads .hd-resume[data-resumable], set above, and the tab's run: every exit repaints it.
      repaintRunNeed(screen);
    }
  }

  // The finished page's Progress numerals (the tag line paints beside the state line: paintRunTagLine).
  function paintHdFacts(screen, record, data) {
    const glance = screen && screen.querySelector('.hd-glance');
    if (!glance || !data || !data.state) return;
    const st = data.state;
    paintHdCards(screen, record, data);
    // Where its agents ran: the Details strip's Sandbox cell, from the saved state's execution environment.
    paintSandboxCell(glance.querySelector('.rd-kv [data-fact="sandbox"]'),
      runExecEnvSeg({ execEnv: st.execEnv }, { label: execEnvLabel, titleWithArticle: execEnvTitleWithArticle }));
  }
  /** The saved page's Progress numerals, from the saved state (the page never re-reads its
   *  detail). Time is the saved elapsed clock (an old run: its summed time). Changes only once the
   *  run finished its work (status done): new and changed files, to the Diff tab; a Folder run counts its copy's
   *  changes (the History row's first), to the Changes tab. */
  function paintHdCards(screen, record, data) {
    const st = data.state;
    const rec = { projectKey: record.projectKey, id: record.id };
    let changes = null;
    if (st.status === 'done') {
      if (hdWorkMode(record, data) === 'folder') {
        const fc = changesCounts(hdChangesOf(record, data) || { state: 'pending' });
        changes = fc ? { files: fc.total, href: `#${hdHash(rec, 'details', 'changes')}` } : null;
      } else {
        const s = data.results?.summary;
        changes = s ? { files: (s.filesNew || 0) + (s.filesChanged || 0), href: `#${hdHash(rec, 'details', 'diff')}` } : null;
      }
    }
    paintRovNums(screen.querySelector('.hd-glance .rov-lead'), progressNums({
      activeMs: runHeadlineMs(st) ?? liveTotalMs(st.steps, 0),
      cost: runCostKnown(st.runEngine, st.runEngines) !== 'none' ? (st.totalCostUsd || 0) : null,
      costNote: glanceCostNote(st, costSummaryText(runCostBreakdown(st.steps, st.totalCostUsd), fmtUsd)),
      changes,
    }, { duration: fmtDuration, usd: fmtUsd }));
    // The Now card reads the run the head reads. The pipeline's run in this tab, when it has rows (as
    // paintHdHead's line: a run seen through hello alone keeps the saved rows), else the saved state; its status is the one
    // the page shows (hdShownStatus: an ended row beats a parked run in this tab), and a waiting question is the live
    // run's (a saved state has none). A saved run's role reviews are in the Workflow tab. The status always reaches
    // nowModel, which reads it before the page model's state.
    const tabRun = hdPipelineRun(record);
    const src = tabRun && Array.isArray(tabRun.steps) && tabRun.steps.length ? tabRun : st;
    const shown = String(hdShownStatus(tabRun, String((record && record.status) || st.status || '').toLowerCase()).status || '').toLowerCase();
    const asking = hdLiveRun(record);
    paintRovNow(screen.querySelector('.hd-glance .rov-pair > .rov-now'), nowModel(
      { steps: src.steps, stepper: src.stepper || st.stepper, active: src.active, pendingQuestion: asking ? asking.pendingQuestion : null, status: shown },
      { state: '', models: nowModelLabels(src.stepper || st.stepper, src.runEngine || st.runEngine, src.steps), now: Date.now(), roles: null,
        setup: { workMode: hdWorkMode(record, data) } }), { duration: fmtDuration });
    // Result, from the saved results (the verdict the Overview's box said), the ledger and the artifacts.
    const results = data.results || null;
    const fcS = hdWorkMode(record, data) === 'folder' ? changesCounts(hdChangesOf(record, data) || { state: 'pending' }) : null;
    paintResultCard(screen.querySelector('.hd-glance .rov-pair > .rov-result'), {
      done: shown === 'done', checks: results ? hdChecks(results).length : null, tasksDone: tasksDoneOf(src.steps),
      files: gitOn() && isGitRun(hdRunOf(record, data)) ? resultFiles(results, hdFolderMembers(record, data)) : null,
      folderFiles: fcS ? fcS.total : null,
      artifacts: Array.isArray(data.artifacts) ? data.artifacts.filter(isDisplayableArtifact).length : 0,
      artifactsLevel: isNoProjectRun({ ...(record || {}), state: st }) ? '' : 'advanced',
    });
  }
  function paintHdHeaderMeta(screen, record, data) {
    const st = data.state;
    paintAutoBadge(screen.querySelector('.hd-row1 .auto-badge'), st && st.stepper);
    const meta = screen.querySelector('.hd-meta');
    const costFocus = costTriggerFocused(meta);
    meta.innerHTML = '';
    const { family, word } = histStatusMeta({ status: st.status });
    const doneWord = st.status !== 'done' ? '' : record.mock ? 'Mock run' : hdDoneWord(record, data);
    const w = document.createElement('span');
    w.className = `hd-status-word st-${family}`;
    w.textContent = doneWord || word;
    meta.appendChild(w);
    // The run's caveat (open issues left by a forced loop, or End not reached) as a chip.
    const note = outcomeNote(st);
    if (note) {
      const chip = document.createElement('span');
      chip.className = 'hd-outcome-note';
      chip.textContent = note.text;
      chip.title = note.title;
      meta.appendChild(hdDot());
      meta.appendChild(chip);
    }
    // The engine that runs the agents (a resume on another engine shows the new one): every run names it.
    const engine = ENGINE_NAMES.includes(st.runEngine) ? st.runEngine : 'claude';
    meta.appendChild(hdDot());
    const eng = document.createElement('span');
    eng.className = 'hd-engine';
    // A run whose steps used several harnesses names the default one and the others.
    const others = Array.isArray(st.runEngines) ? st.runEngines.filter((e) => e !== engine) : [];
    if (others.length) {
      eng.textContent = [engine, ...others].map(engineLabel).join(' + ');
      eng.title = `Default harness: ${engineLabel(engine)}. Other steps run on ${others.map(engineLabel).join(', ')}.`;
    } else {
      eng.textContent = engineLabel(engine);
      eng.title = `Engine: ${engineLabel(engine)}${isBetaEngine(engine) ? ' (beta)' : ''} runs this run's agents`;
    }
    meta.appendChild(eng);
    if (st.execEnv && st.execEnv !== 'local') {
      meta.appendChild(hdDot());
      const x = document.createElement('span'); x.className = 'hd-exec-env';
      x.textContent = execEnvLabel(st.execEnv);
      x.title = `Agents and scripts of this run executed in an ${execEnvLabel(st.execEnv)}; commits stayed local`;
      meta.appendChild(x);
    }
    const { day, clock } = splitDateStamp(st.startedAt || record.startedAt || record.mtime);
    const hdCost = runCostText(st, st.totalCostUsd, '');
    for (const [cls, text, strong] of [
      ['hd-day', day, false],
      ['hd-clock', clock, false],
      ['hd-dur', runHeadlineMs(st) != null ? fmtDuration(runHeadlineMs(st)) : '', true],
      ['hd-cost', hdCost.text, true],
    ]) {
      if (!text) continue;
      meta.appendChild(hdDot());
      const seg = document.createElement('span');
      seg.className = cls + (strong ? ' strong' : '');
      seg.textContent = text;
      if (cls === 'hd-cost') seg.title = hdCost.title || estTitle(st.totalCostUsd);
      if (cls === 'hd-day') seg.title = fmtDate(st.startedAt || record.startedAt || record.mtime);
      meta.appendChild(seg);
    }
    paintCostBreakdown(screen.querySelector('.hd-header'), meta.querySelector('.hd-cost'), runCostBreakdown(st.steps, st.totalCostUsd), costFocus,
      { agentsUnknown: runCostKnown(st.runEngine, st.runEngines) !== 'all' });
    // Scheduled runs: say HOW this run started — "by schedule" links to the Schedules view.
    if (st.scheduledFor) {
      meta.appendChild(hdDot());
      const a = document.createElement('a');
      a.className = 'hd-sched';
      a.href = st.scheduleId ? scheduleHref({ scheduleId: st.scheduleId }) : '#schedules';
      a.textContent = st.scheduleId ? 'Started by a repeating schedule' : 'Started by schedule';
      a.title = `Scheduled for ${fmtDate(st.scheduledFor)}`;
      meta.appendChild(a);
    }
    // Who started it (shared deployments only): the person chip, the full name (never "you"); for a scheduled run, who
    // scheduled it. It leads the header state line's chips, prepended, so paintHdGlance's
    // kind chip stays after it whichever painter runs last (a PR landing repaints this one alone).
    const chips = stateLineChips(screen);
    chips?.querySelector(':scope > .person-chip')?.remove();
    const by = personShown(st.startedBy) || personShown(record && record.startedBy);
    if (by && chips) chips.prepend(personChip(by, st.scheduledFor ? 'Scheduled by' : 'Started by'));
    // The End card's result chip, repeated in the header meta. A path links through GET /api/runs/:id/artifact.
    if (st.endReached === true && st.result) {
      meta.appendChild(hdDot());
      const seg = document.createElement('span');
      seg.className = 'hd-result';
      if (st.result.path) {
        const a = document.createElement('a');
        a.href = '#';
        a.textContent = String(st.result.path).split('/').filter(Boolean).pop();
        a.title = st.result.path;
        a.addEventListener('click', (e) => {
          e.preventDefault();
          openRunArtifact({ run: st, runId: st.id || record.id }, st.result.path);
        });
        seg.appendChild(a);
      } else {
        seg.textContent = 'completed';
      }
      meta.appendChild(seg);
    }
    // +A −R: persisted results first (done runs), else the live list counts.
    const sums = data.results && data.results.summary;
    const added = sums ? sums.linesAdded : (record.survived ? record.added : null);
    const removed = sums ? sums.linesRemoved : (record.survived ? record.removed : null);
    if (added != null && removed != null) {
      meta.appendChild(hdDot());
      // One wrapper, NOT `meta.append(a, ' ', r)`: a bare text node inside a
      // `display:flex;gap:8px` container becomes its own anonymous flex item and
      // buys an extra 8px gap between the two counts.
      const counts = document.createElement('span');
      counts.className = 'hd-diffcounts';
      const a = document.createElement('span'); a.className = 'diff-add'; a.textContent = `+${added}`;
      const r = document.createElement('span'); r.className = 'diff-del'; r.textContent = `−${removed}`; // U+2212
      counts.append(a, r);
      meta.appendChild(counts);
    }
    // readRunLedger returns {state:'not-enabled'}, but older payloads / fixtures may omit the field.
    const tm = (data && data.teamMetrics) || { state: 'not-enabled' };
    const terminal = ENDED_SET.has(st.status);
    if (terminal) {
      const TM_TEXT = {
        recorded: ['recorded to team metrics', 'st-ok'],
        pending: ['team metrics · pending push', 'st-warn'],
        skipped: [`team metrics · not recorded${tm.reason ? ` (${tm.reason.replace(/-/g, ' ')})` : ''}`, 'st-err'],
        'not-enabled': ['team metrics · not enabled', 'st-muted'],
      };
      const [text, cls] = TM_TEXT[tm.state] || TM_TEXT['not-enabled'];
      meta.append(tagLevel(hdDot(), 'expert'), Object.assign(tagLevel(document.createElement('span'), 'expert'), { className: `hd-tm ${cls}`, textContent: text, title: tm.slug ? `worca-metrics branch of ${tm.slug}` : '' }));
    }
    // Team policy: the home the run's policy came from and what the
    // developer did about it. Omitted when the run saw no policy.
    const pol = data && data.policy && typeof data.policy === 'object' && data.policy.home ? data.policy : null;
    if (pol) {
      const overrides = (Array.isArray(pol.overrides) ? pol.overrides.length : 0) + (Array.isArray(pol.exceeded) ? pol.exceeded.length : 0);
      const off = Array.isArray(pol.deviations) ? pol.deviations.length : 0;
      const parts = ['policy'];
      if (overrides) parts.push(`${overrides} override${overrides === 1 ? '' : 's'}`);
      if (off) parts.push(`${off} off-policy`);
      if (!overrides && !off) parts.push('on policy');
      meta.append(hdDot(), Object.assign(document.createElement('span'), {
        className: 'hd-policy st-info', textContent: parts.join(' · '),
        title: `policy ${pol.home}${pol.sha ? ` @ ${String(pol.sha).slice(0, 7)}` : ''}${pol.reason ? ` · ${pol.reason}` : ''}`,
      }));
    }
    // Branch row.
    if (!(gitOn() && isGitRun(hdRunOf(record, data)))) { screen.querySelector('.hd-base').hidden = true; screen.querySelector('.hd-branch-copy').hidden = true; return; }
    const base = screen.querySelector('.hd-base');
    const copyBtn = screen.querySelector('.hd-branch-copy');
    const br = st.branch && typeof st.branch === 'object' ? st.branch : {};
    const feature = br.feature || (typeof st.branch === 'string' ? st.branch : '') || record.branch || '';
    const source = br.source || record.sourceBranch || '';
    // A workspace member this run never changed has its branch dropped at teardown
    // (run-harness _dropUnchangedMemberBranch): never offer a name that no longer exists.
    const dropped = !!br.branchDeleted;
    // ← : the run's branch flows INTO the source — unless the merge back was refused (its work stays on its branch: →).
    const same = (br.sameAsSource === true || record.sameAsSource === true) && (br.mergeBack || record.mergeBack)?.merged !== false;
    // Merged back: the hidden branch was fast-forwarded into the source and deleted, so never offer its name.
    const mergedBack = same && (br.mergeBack || record.mergeBack)?.merged === true;
    base.textContent = dropped ? 'No branch: no changes in this project'
      : (source ? (mergedBack ? `Merged into ${source}` : `${source} ${same ? '←' : '→'}`) : '');
    base.hidden = !dropped && !source;
    copyBtn.hidden = dropped || mergedBack || !feature;
    if (feature && !dropped && !mergedBack) {
      screen.querySelector('.hd-branch-name').textContent = feature;
      if (copyBtn.dataset.bound !== '1') {              // paintHdHeaderMeta re-runs (refreshHdFromRow)
        copyBtn.dataset.bound = '1';
        // Read the CURRENTLY PAINTED name at click time, never the load-time
        // `feature` string. This binder is bound once while paintHdHeaderMeta
        // re-runs and rewrites `.hd-branch-name` (deep link: the first paint takes
        // st.branch.feature, the later row supplies record.branch) — closing over
        // `feature` is the same stale-capture class hdCurrentRecord exists to kill,
        // applied to a string instead of a record.
        copyBtn.addEventListener('click', () => {
          const name = screen.querySelector('.hd-branch-name').textContent || '';
          if (name) copyFromButton(copyBtn, name);
        });
      }
    }
  }

  return {
    paintHdGlance, hdShownStatus, paintHdLive, paintHdHeaderMeta,
  };
}
