// ui/public/run-page/live-page.mjs — the page of a live run (#running/<runId>): its address, opening and leaving it, its two modes, and
// the repaint of the open page.
import { RUN_SWITCH_OPTIONS } from '../../../src/shared/away-mode/labels.mjs';
import { questionFocusTarget } from '../ask/card-chrome.mjs';
import { notify } from '../feedback.mjs';
import { levelAtLeast } from '../ui-level.mjs';
import { gitOn } from '../git-gate.mjs';
import { createSlideDetail } from '../detail-shell.mjs';
import { copyFromButton } from '../copy-button.mjs';
import { failedTitle, failureText } from '../action-errors.mjs';
import { safeJson } from '../http.mjs';
import { toggleMenu } from '../workflows/menu.mjs';
import { runMoreItems, scheduleResumeAt } from '../history/saved-actions.mjs';
import { $ } from '../page-util.mjs';
import { destroyActionsIn } from './actions-tab.mjs';
import { barIntoHeader } from './page-parts.mjs';

// Bring the waiting question to the top of the view, its heading just under the sticky
// bar (style.css: scroll-margin-top on .rd-ask-head), and put focus in the panel.
export function scrollToQuestions(screen) {
  const host = screen && screen.querySelector('.rd-questions');
  if (!host || host.hidden) return;
  const head = host.querySelector('.rd-ask-head');
  const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  (head && head.textContent ? head : host).scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
  const focusable = questionFocusTarget(host);
  if (focusable && typeof focusable.focus === 'function') focusable.focus({ preventScroll: true });
}

// The Running param is `<runId>` (the glance) or `<runId>/details[/<tab>]`. The
// runId is a server UUID and never contains '/', so the first segment is the id.
export function runDetailParts(param) {
  const segs = String(param || '').split('/');
  const runId = segs[0] || '';
  const mode = segs[1] === 'details' ? 'details' : 'glance';
  const tab = mode === 'details' && segs[2] ? segs[2] : '';
  return { runId, mode, tab };
}

export function rdHash(runId, mode = 'glance', tab = '') {
  if (mode !== 'details') return `running/${runId}`;
  return tab ? `running/${runId}/details/${tab}` : `running/${runId}/details`;
}

export function createLivePage({ host: el, deps }) {
  const {
    runs, rdUpdateSections, paintRdTerminal, rdPageModel, parseHash, runStore, scheduleRunsPaint, historyDetail, paintHdLive, noteLastRun, showView,
    runsUi, forgetLastRun, readLastRun, rdHandOffToSaved, runsLayout, detailTabsOf, paintRdGraph, runsSlide, archiveRunFlow, scheduleLimitResume,
    repaintLimitNotices, rememberOpenRun, pickResumeModel, resumeRunOnEngine, onLog, pauseRun, resumeRunFromCard, openStopModal, openReportModal,
    destroyGraphMounts, loadNightDecisions, rdArchiveRecord, leaveLiveRun, watchPageTitle, forgetNoRunChats, paintRdAwayPill, focusRunsRow,
    closeStopModal, historyKeyForRun, ensureRdTabs, paintNightDecisions, paintRdGlance, paintRdQuestions, paintRdBanners, paintRdHeader, router,
    submitAnswer,
  } = deps;

  // ── Live repaint contract (§5.9) ────────────────────────────────────────────

  // The run whose detail screen is OPEN, or null. Two conditions, both load-bearing:
  // `.detail-open` is the class the spec keys the contract on, and
  // runDetailState.runId is the run the mounted screen was built for — it is cleared
  // by closeRunDetail before the slide starts, while the class survives until
  // transitionend empties the host.
  //
  // It deliberately does NOT also require `id === state.selectedRunId`. That flag is
  // written by showView but CLEARED by two paths that leave the detail mounted and
  // open: `resumeRunFromCard` (before the async `location.hash = 'running/<newId>'`
  // lands) and — until Task 9 removes it — `finishRun`. Coupling to it would switch
  // the live-repaint contract off exactly on the terminal frame D8 needs it for, and
  // mid-resume.
  function rdOpenRun() {
    if (!el.runShell || !el.runShell.classList.contains('detail-open')) return null;
    const id = runDetailState && runDetailState.runId;
    if (!id) return null;
    return runs.get(id) || null;
  }

  // The ONE full repaint of an open detail. Everything that changes the run — the
  // open path, every live frame — goes through here so the header/graph/banner half
  // and the tab half can never drift apart.
  function repaintRunDetail(r) {
    const m = r && runDetailState && runDetailState.screen ? rdPageModel(r) : undefined;   // one model for every painter below
    paintRunDetail(r, m);
    rdUpdateSections(r);
    paintRdTerminal((runDetailState && runDetailState.screen) || null, r, m);
  }

  /** Gate pip -> the question panel that owns the answer buttons. */
  function focusQuestionPanel(ctx) {
    const r = ctx && ctx.run;
    const screen = runDetailState.screen;
    const panel = screen && screen.querySelector('.rd-questions');
    if (!panel) return;
    // The question lives on the glance: a gate pip clicked in Details › Workflow goes back to it.
    if (screen && screen.dataset.mode === 'details' && screen.contains(panel)) {
      setRdMode(screen, 'glance', '', { focus: false });
      try { window.history.replaceState(null, '', `#${rdHash(runDetailState.runId)}`); } catch { /* ignore */ }
    }
    if (screen && screen.contains(panel)) { scrollToQuestions(screen); return; }
    panel.scrollIntoView({ block: 'nearest' });
    const focusable = questionFocusTarget(panel);
    if (focusable && typeof focusable.focus === 'function') focusable.focus();
  }

  let wantQuestionsFor = null;   // { runId, at }: set by a Needs-you question row's click, consumed once the run page has its question

  function renderRunningView({ skipDetail = false } = {}) {
    if (!skipDetail) scheduleRunsPaint();   // a log line changes nothing a row shows
    // An open saved run whose pipeline is still live: its bar's Pause / Stop / Resume follow the
    // run. Only once the detail landed: setupHdActions binds them after that fetch.
    if (!skipDetail && historyDetail.histDetailState && historyDetail.histDetailState.screen && historyDetail.histDetailState.data) {
      paintHdLive(historyDetail.histDetailState.screen, historyDetail.histDetailState.record, historyDetail.histDetailState.data);
    }
    const screen = runDetailState.screen;
    if (!screen) return;
    const r = runs.get(runDetailState.runId);
    // `skipDetail` is set only by handleServerMessage's `log` branch: onLog has
    // already mirrored that one line into the open pane, and a full repaint per log
    // line is the jank the incremental append exists to avoid.
    if (r) {
      if (!skipDetail) { repaintRunDetail(r); noteLastRun(r); }
      return;
    }
    // Open on an id the runs Map does not know: before `hello` a deep-link boot mid-flight,
    // after it a genuinely unknown run -> its saved page if remembered, else the list. The hash
    // check keeps a navigation already in flight (resume writes running/<newId>) from being clobbered.
    const [view, param] = parseHash();
    if (runStore.helloSeeded && view === 'running' && runDetailParts(param).runId === runDetailState.runId) bounceUnknownRun(runDetailState.runId);
  }

  // ---------------------------------------------------------------------------
  // Running detail screen (#running/<runId>)
  // ---------------------------------------------------------------------------
  // Twin of the History track (openHistDetail / closeHistDetail). The param is the
  // runId verbatim: the server mints it with randomUUID, so it never contains '/'
  // and parseHash's first-slash split is already unambiguous — no
  // parseHistDetailParam equivalent is needed.
  //
  // State lives HERE rather than in per-painter module globals: the screen element
  // is the identity every painter keys on.
  let runDetailState = { runId: '', screen: null };

  // Route to `hash` by REPLACING the current entry. A bounce off a dead entry must not leave
  // it behind: after a reload onto #runs whose run ended, a pushed bounce would leave
  // #running/<gone> under it, and Back would bounce forward again, forever. replaceState
  // fires no hashchange, so route on a microtask (never nested inside the showView that
  // is bouncing).
  function replaceRoute(hash) {
    try { window.history.replaceState(null, '', `#${hash}`); } catch { location.hash = hash; return; }
    queueMicrotask(() => { const [view, param] = parseHash(); showView(view, param); });
  }

  // The bare list, WITHOUT the D6 restore: the caller asked for the list itself.
  function goRunsList() {
    runsUi.skipRestore = true;
    if (location.hash.slice(1) === 'runs') showView('runs');   // no hashchange would fire
    else location.hash = 'runs';
  }

  // A run page's Back: the list itself, and the run is forgotten, so a later bare #runs (a reload, a return from Chat)
  // shows the list too instead of reopening the run the person just closed.
  function backToRunsList() {
    forgetLastRun();
    goRunsList();
  }

  // After Archive (and a Restore) the saved screen is gone: the Runs list itself.
  function leaveSavedRun() {
    goRunsList();
  }

  // An open #running/<id> the server does not know (after hello): its saved page when the
  // memory knows it, else the list — the list itself, not whatever other run the memory
  // holds (D6). Never loops: the memory is dropped before `#runs`.
  function bounceUnknownRun(runId) {
    const m = readLastRun();
    if (m && m.runId === runId) {
      if (m.pipelineId && m.projectKey) {
        const saved = `history/${m.projectKey}/${m.pipelineId}`;
        if (runsUi.restored === `running/${runId}`) runsUi.restored = saved;   // still the restore's page: History may leave it
        replaceRoute(saved);
        return;
      }
      forgetLastRun();
    }
    // §5a.1: an old link in chat history. The server still knows which saved run a chat-started run became.
    fetch(`/api/run-links/${encodeURIComponent(runId)}`)
      .then((r) => (r.ok ? r.json() : null)).catch(() => null)
      .then((t) => {
        if (parseHash()[0] !== 'running' || runDetailParts(parseHash()[1]).runId !== runId) return;   // the person moved on
        if (t && t.pipelineId && t.historyKey) { replaceRoute(`history/${t.historyKey}/${t.pipelineId}`); return; }
        runsUi.skipRestore = true;
        replaceRoute('runs');
        notify({ tone: 'info', title: 'That run is no longer open', detail: 'Its link is from an earlier session; find it in the Runs list.' });
      });
  }

  // The OPEN live screen's address in `mode`/`tab`: its Runs page route.
  function rdScreenHash(mode = 'glance', tab = '') {
    return rdHash(runDetailState.runId, mode, tab);
  }

  // A Details-tab hop on the open live screen. The page routes it (Back walks glance <-> Details).
  function rdGoDetails(tab = '') {
    location.hash = rdHash(runDetailState.runId, 'details', tab);
  }

  function routeRunDetail(param, { instant = false } = {}) {
    const { runId, mode, tab } = runDetailParts(param);
    if (!runId) { closeRunDetail({ instant }); return; }
    // A finished run opens as its saved run, without mounting the live page first.
    if (rdHandOffToSaved(runs.get(runId), mode, tab)) return;
    // Re-routing to the already-open run only switches the mode (glance <-> details).
    if (runDetailState.screen && runDetailState.runId === runId) { setRdMode(runDetailState.screen, mode, tab); return; }
    if (!runs.has(runId) && runStore.helloSeeded) { bounceUnknownRun(runId); return; }
    openRunDetail(runId, { instant });
    if (runDetailState.screen && runDetailState.runId === runId) setRdMode(runDetailState.screen, mode, tab, { focus: false });
  }

  // Show the glance or the Details screen of the open run. Idempotent: a hashchange echo
  // and a tab click that already matches do nothing. `tab` opens that Details tab when the
  // run's table has it and the interface level shows it (a hidden tab never opens by link).
  function setRdMode(screen, mode, tab = '', { focus = true } = {}) {
    if (!screen) return;
    // One level: the run page IS Details, and the run card is its Overview tab. The glance route opens Overview.
    if (mode !== 'details' && !tab) tab = 'overview';
    const details = true;
    const changed = screen.dataset.mode !== 'details';
    screen.dataset.mode = 'details';
    screen.querySelector('.rd-details').hidden = false;
    screen.querySelector('.rd-back').hidden = false;
    if (details) {
      const tabs = detailTabsOf(screen);
      // P5: a tab the bar has leaves nothing pending, so a later rebuild keeps the person's pick.
      if (tabs && tab && tabs.cells.has(tab)) delete screen.dataset.wantTab;
      if (tabs && tab && tabs.cells.has(tab) && levelAtLeast(tabs.cells.get(tab).tab.level || 'simple') && (gitOn() || !tabs.cells.get(tab).tab.needsGit)) tabs.activate(tab);
      // A deep link that lands before `hello` has no tabs yet, or names a tab the run learns later (P5: a mixed
      // workspace's Changes, from its first state frame): ensureRdTabs opens it when it rebuilds.
      else if (tab && !(tabs && tabs.cells.has(tab))) screen.dataset.wantTab = tab;
      // The graph laid out while its section sat in a hidden subtree measured 0px wide;
      // repaint it now that it is visible.
      const r = rdOpenRun();
      if (r && changed) paintRdGraph(screen, r);
    }
    if (changed && el.runDetail) el.runDetail.scrollTop = 0;
    if (changed && focus) {
      // Side by side the glance's way back to the list is hidden (the list is in view), so
      // coming back from Details lands on the glance's title (tabindex="-1") instead.
      const target = runsLayout() === 'split' ? screen.querySelector('.rd-title') : screen.querySelector('.rd-back');
      if (target && !target.hidden) target.focus({ preventScroll: true });
    }
  }

  const runSlide = createSlideDetail({
    shell: () => el.runShell, host: () => el.runDetail, ...runsSlide, backSel: '.rd-back', isOpen: () => !!runDetailState.screen,
  });

  function openRunDetail(runId, { instant = false } = {}) {
    forgetNoRunChats();                                   // run 07 (D4): ask again whether a chat follows a run
    const host = el.runDetail;
    const shell = el.runShell;
    if (!host || !shell) return;

    destroyActionsIn(host);                   // the old screen's Actions controller stops following frames
    destroyGraphMounts(host);                 // a detail->detail hop never passes closeRunDetail
    host.innerHTML = '';
    host.scrollTop = 0;                       // a prior visit's scroll must not carry over
    const screen = $('#run-detail-tpl').content.firstElementChild.cloneNode(true);
    host.appendChild(screen);
    runDetailState = { runId, screen };
    barIntoHeader(screen);
    watchPageTitle(screen, 'rd');
    deps.toolPanel?.syncIcons();                   // the bar's tool icons (issue 1064)

    screen.querySelector('.rd-back').addEventListener('click', () => backToRunsList());
    // Glance <-> Details are routes, so the browser's own back and forward walk them.
    const toDetails = (tab = '') => { rdGoDetails(tab); };
    // While a question waits, the state line under the title is the way to it (the status block says no reason: run 06).
    const toQuestions = () => { if (screen.dataset.glance === 'ask') scrollToQuestions(screen); };
    for (const link of screen.querySelectorAll('.rd-header > .run-state-line')) {
      link.addEventListener('click', toQuestions);
      link.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toQuestions(); }
      });
    }
    // A Now or Activity row opens its tab.
    screen.querySelector('.rd-sheet').addEventListener('click', (e) => {
      const row = e.target.closest && e.target.closest('[data-rd-tab]');
      if (row) toDetails(row.dataset.rdTab);
    });
    // Keep the address in step with the open tab without adding a history entry per click.
    screen.querySelector('.rd-tabs').addEventListener('click', (e) => {
      const btn = e.target.closest && e.target.closest('.rd-tab');
      if (!btn) return;
      delete screen.dataset.wantTab;   // C9: a deep link kept for a tab a later frame reveals never pulls the person off their pick
      if (screen.dataset.mode !== 'details') return;
      const want = `#${rdScreenHash('details', btn.dataset.sec)}`;
      if (location.hash !== want) { try { window.history.replaceState(null, '', want); } catch { /* ignore */ } }
    });
    screen.querySelector('.rd-branch-copy').addEventListener('click', () => {
      // Read the CURRENTLY PAINTED name at click time — this binder outlives every
      // repaint that rewrites .rd-branch-name (same stale-capture class the History
      // header kills).
      const name = screen.querySelector('.rd-branch-name').textContent || '';
      if (name) copyFromButton(screen.querySelector('.rd-branch-copy'), name);
    });
    screen.querySelector('.rd-pause').addEventListener('click', (e) => {
      const btn = e.currentTarget;
      // A disabled control means a pause/resume request is already in flight (C16).
      // A real browser never delivers a click to a disabled button, so this only
      // has to hold for programmatic dispatch — but the double-POST it prevents is
      // exactly what the disable exists for, so the guard belongs on the handler.
      if (btn.disabled) return;
      const runId = runDetailState.runId;
      if (btn.dataset.action === 'resume') { resumeRunFromCard(runId, btn); return; }
      pauseRun(runId, btn).then((reason) => {
        if (reason) notify({ tone: 'err', title: failedTitle(reason, 'Could not pause the run', 'The run may not have been paused'), detail: reason, key: `pause-${runId}` });
      });
    });
    // Resume split: same menu as the run card's. The run is read at CLICK time (a
    // detail->detail hop must never schedule the run that was open at bind time).
    const rdResumeMore = screen.querySelector('.rd-resume-more');
    const rdResumeMenu = screen.querySelector('.rd-resume-menu');
    const rdResumeAt = screen.querySelector('.rd-resume-at');
    const rdResumeLimit = screen.querySelector('.rd-resume-limit');
    const closeRdResumeMenu = () => {
      if (!rdResumeMenu.hidden) { rdResumeMenu.hidden = true; rdResumeMore.setAttribute('aria-expanded', 'false'); }
    };
    rdResumeMore.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = rdResumeMenu.hidden;
      rdResumeMenu.hidden = !open;
      rdResumeMore.setAttribute('aria-expanded', open ? 'true' : 'false');
      (open ? rdResumeMenu.querySelector('[role="menuitem"]:not([hidden])') || rdResumeAt : rdResumeMore).focus();
    });
    // The engine items (paintResumeEngineItems): the run, its engine and the toggle are read at
    // CLICK time; the toggle carries the busy state, as for a plain Resume. Clones are painted after
    // setup, so one delegated listener on the menu.
    rdResumeMenu.addEventListener('click', (e) => {
      const item = e.target.closest('.resume-on-saved, .resume-on-other:not([data-template]), .resume-with-model, .resume-confirm-model');
      if (!item || !rdResumeMenu.contains(item)) return;
      e.stopPropagation();
      closeRdResumeMenu();
      const r = runs.get(runDetailState.runId);
      const pauseBtn = screen.querySelector('.rd-pause');
      if (!r || !pauseBtn || pauseBtn.disabled) return;
      if (item.classList.contains('resume-confirm-model')) { resumeRunFromCard(r.runId, pauseBtn, { confirmModel: item.dataset.model }); return; }
      if (item.classList.contains('resume-with-model')) {
        pickResumeModel(r.runEngine || 'claude', { reason: r.pauseReason, limitEngine: r.limitEngine, limitScope: r.limitScope, limitModel: r.limitModel })
          .then((model) => { if (model) resumeRunFromCard(r.runId, pauseBtn, { model }); });
        return;
      }
      const engine = item.classList.contains('resume-on-other') ? item.dataset.engine : (r.runEngine || 'claude');
      resumeRunOnEngine(r.runId, pauseBtn, engine, { offer: item.classList.contains('resume-on-other') });
    });
    rdResumeLimit.addEventListener('click', (e) => {
      e.stopPropagation();
      const r = runs.get(runDetailState.runId);
      const at = Number(rdResumeLimit.dataset.at);
      closeRdResumeMenu();
      if (r && r.pipelineId && at) scheduleLimitResume(r.pipelineId, at, rdResumeLimit, repaintLimitNotices);
    });
    rdResumeAt.addEventListener('click', (e) => {
      e.stopPropagation();
      if (rdResumeAt.disabled) return;
      closeRdResumeMenu();
      const r = runs.get(runDetailState.runId);
      if (r && r.pipelineId) scheduleResumeAt({ pipelineId: r.pipelineId, title: r.title, projectDir: r.projectDir || '', workspaceId: r.workspaceId || null,
        runEngine: r.runEngine, pause: { reason: r.pauseReason, limitEngine: r.limitEngine } }, rdResumeAt);
    });
    rdResumeMenu.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); closeRdResumeMenu(); rdResumeMore.focus(); }
    });
    // D5: Stop confirms, from both places. The modal reads the run out of the
    // module state at CLICK time, so a detail->detail hop can never stop the run
    // that was open when the listener was bound.
    screen.querySelector('.rd-stop').addEventListener('click', () => {
      openStopModal({ runId: runDetailState.runId });
    });
    // Away mode on this run (POST /api/run/night). Reads the run at CHANGE time, like Stop; the run id is
    // captured before the POST, since the user may open another run while it is in flight.
    screen.querySelector('.rd-night').addEventListener('change', async (e) => {
      const sel = e.currentTarget;
      const runId = runDetailState.runId;
      // A refused change puts the select back on what the run still has (the state-only rule).
      const failed = (detail) => {
        const run = runs.get(runId);
        if (run) onLog(run, { source: 'ui', level: 'error', text: `Away mode: ${detail}`, ts: Date.now() });
        if (runDetailState.runId === runId) sel.value = (run && run.night && run.night.override) || 'auto';
        notify({ tone: 'err', title: failedTitle(detail, 'Could not change Away mode for this run', 'Away mode may not have changed for this run'), detail: String(detail), key: `away-${runId}` });
      };
      sel.disabled = true;
      try {
        const res = await fetch('/api/run/night', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ runId, mode: sel.value }) });
        if (!res.ok) {
          const err = await safeJson(res);
          failed(err.error || res.status);
        } else {
          const run = runs.get(runId);
          if (run) {
            run.night = { ...(run.night || {}), override: sel.value };
            if (runDetailState.runId === runId) paintRdAwayPill(runDetailState.screen, run);   // still the open run
          }
        }
      } catch (err) {
        failed(failureText(err));
      } finally { sel.disabled = false; }
    });

    // Chain a run after this one (the list card's old schedule-after button): New pipeline, predecessor picked.
    screen.querySelector('.rd-after').addEventListener('click', () => {
      const r = runs.get(runId);
      if (r && r.pipelineId) location.hash = `#new/after/${r.pipelineId}`;
    });

    // D31: the run's ⋯ drives the bar control CSS hides (Away mode's select), and lists the tools on a narrow screen (C5).
    screen.querySelector('.rd-bar-more').addEventListener('click', (e) => {
      const ns = screen.querySelector('.rd-night');
      const away = [];
      if (ns && !ns.closest('.rd-night-wrap').hidden) {
        const pill = screen.querySelector('.rd-night-pill');
        away.push({ header: 'Away mode on this run' });
        for (const o of RUN_SWITCH_OPTIONS) {
          const on = ns.value === o.value;
          away.push({ label: o.label, title: o.tip, checked: on, hint: on && pill ? pill.textContent : '',
            onSelect: () => { if (on) return; ns.value = o.value; ns.dispatchEvent(new Event('change')); } });
        }
      }
      // Run after is the bar's own button on every run (run page restyle 09, D4): ⋯ never carries it.
      toggleMenu({ doc: document, anchor: e.currentTarget, items: runMoreItems(screen, { away }), align: 'end', label: 'More for this run' });
    });
    // Slice 2: the live ⋯'s run-scope carriers (offered and gated by paintRdMenuCarriers on every repaint).
    const rdReport = screen.querySelector('.rd-report');
    rdReport.addEventListener('click', () => { const cur = runs.get(runId); if (cur && cur.pipelineId) openReportModal(cur.pipelineId); });
    const rdArchive = screen.querySelector('.rd-archive');
    rdArchive.addEventListener('click', () => {
      const cur = runs.get(runId);
      void archiveRunFlow({ btn: rdArchive, rec: cur && rdArchiveRecord(cur), run: cur, screen, onGone: () => leaveLiveRun() });
    });

    const r = runs.get(runId);
    if (r) repaintRunDetail(r);
    else {                                                         // deep link before hello
      screen.querySelector('.rd-title').textContent = runId;
      const pt = screen.querySelector('.rd-page-title');
      if (pt && !pt.textContent) { pt.textContent = runId; pt.title = runId; }
    }
    if (r) loadNightDecisions(r);

    runSlide.open(screen, { instant });
    rememberOpenRun(runId);                              // keeps the saved page before `hello`
  }

  function closeRunDetail({ instant = false } = {}) {
    const shell = el.runShell;
    const host = el.runDetail;
    if (!shell || !host) return;
    if (!shell.classList.contains('detail-open')) { runDetailState = { runId: '', screen: null }; return; }
    // Tear the stop modal down: it is a TOP-LEVEL overlay, not a child of the detail
    // screen, so emptying #run-detail would otherwise strand a full-screen overlay
    // (still the pop-up on top, owning Escape) over the list — after which
    // openStopModal's double-open guard makes Stop permanently dead. Below the
    // detail-open guard: with no detail open there is no modal of its to close.
    closeStopModal();
    destroyActionsIn(host);
    const runId = runDetailState.runId;
    // Read before the reset: a finished run was acknowledged when it opened, so its row is its
    // History row now (focusRunsRow's pipeline fallback).
    const r = runs.get(runId);
    const back = { runId, pipelineId: (r && r.pipelineId) || '', projectKey: r ? historyKeyForRun(r) : '' };
    runDetailState = { runId: '', screen: null };
    runSlide.close({ instant, focusBack: () => { if (runId) focusRunsRow(back); } });
  }

  // Full repaint of the open detail screen.
  function paintRunDetail(r, m) {
    const screen = runDetailState.screen;
    if (!screen || !r) return;
    ensureRdTabs(screen, r);   // builds the pill row + lazy panels exactly once
    paintRdHeader(screen, r, m);
    paintRdBanners(screen, r, m);
    paintRdGraph(screen, r);
    paintRdQuestions(screen, r);
    paintRdGlance(screen, r, m);
    paintNightDecisions(screen, r);
  }

  // The open live screen's Pause/Resume toggle — the busy-state carrier.
  function rdOpenPauseBtn() {
    return (runDetailState && runDetailState.screen && runDetailState.screen.querySelector('.rd-pause')) || null;
  }

  // Where a resume lands: `navigate` (P3, default true) hops to the Runs page, except on the Chat view, which never
  // leaves for a resume (a chat run card resumes with navigate:false).
  function landOnResumedRun(runId, { navigate = true } = {}) {
    if (navigate && router.currentShownView !== 'chat') location.hash = `running/${runId}`;
  }

  // Delegated controls on the rebuilt parts of the detail screen. #run-detail is a
  // static node, so one listener survives every repaint. The direct bindings in
  // openRunDetail cover only the template's OWN, never-replaced controls. C8b: ONE
  // delegated listener — app.js binds it on #run-detail.
  function onRdDelegatedClick(e) {
    const r = runs.get(runDetailState.runId);
    if (!r) return;
    const qbtn = e.target.closest && e.target.closest(
      '.qpanel [data-qpanel-submit], .qpanel .gate-continue, .qpanel .gate-another, .qpanel .recovery-retry, .qpanel .recovery-pause, .qpanel .recovery-abort');
    if (!qbtn) return;
    if (qbtn.closest('.qpanel-workflow')) return;            // same guard, early-return shape
    submitAnswer(r, qbtn.closest('.qpanel'));
  }

  // Every mounted surface showing THIS run's live timers: the detail screen, when it
  // happens to be showing the same run (r.el, the old list card, is always null). One walk,
  // one interval — a second timer for the detail would drift against this one and
  // double the per-second work (§11).
  function rdTickHosts(r) {
    const hosts = [];
    if (r.el) hosts.push(r.el);
    const open = rdOpenRun();
    if (open && open.runId === r.runId && runDetailState.screen) hosts.push(runDetailState.screen);
    return hosts;
  }

  return {
    rdOpenRun, repaintRunDetail, focusQuestionPanel, renderRunningView, replaceRoute, goRunsList, backToRunsList, leaveSavedRun, rdScreenHash,
    rdGoDetails, routeRunDetail, setRdMode, closeRunDetail, rdOpenPauseBtn, landOnResumedRun, onRdDelegatedClick, rdTickHosts,
    get wantQuestionsFor() { return wantQuestionsFor; }, set wantQuestionsFor(v) { wantQuestionsFor = v; },
    get runDetailState() { return runDetailState; },
  };
}
