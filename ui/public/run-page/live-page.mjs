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

export function scrollToQuestions(screen) {
  const host = screen && screen.querySelector('.rd-questions');
  if (!host || host.hidden) return;
  const head = host.querySelector('.rd-ask-head');
  const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  (head && head.textContent ? head : host).scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
  const focusable = questionFocusTarget(host);
  if (focusable && typeof focusable.focus === 'function') focusable.focus({ preventScroll: true });
}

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
    submitAnswer, ensureRunLogs,
  } = deps;

  function rdOpenRun() {
    if (!el.runShell || !el.runShell.classList.contains('detail-open')) return null;
    const id = runDetailState && runDetailState.runId;
    if (!id) return null;
    return runs.get(id) || null;
  }

  function repaintRunDetail(r) {
    const m = r && runDetailState && runDetailState.screen ? rdPageModel(r) : undefined;
    paintRunDetail(r, m);
    rdUpdateSections(r);
    paintRdTerminal((runDetailState && runDetailState.screen) || null, r, m);
  }

  function focusQuestionPanel(ctx) {
    const r = ctx && ctx.run;
    const screen = runDetailState.screen;
    const panel = screen && screen.querySelector('.rd-questions');
    if (!panel) return;
    if (screen && screen.dataset.mode === 'details' && screen.contains(panel)) {
      setRdMode(screen, 'glance', '', { focus: false });
      try { window.history.replaceState(null, '', `#${rdHash(runDetailState.runId)}`); } catch {}
    }
    if (screen && screen.contains(panel)) { scrollToQuestions(screen); return; }
    panel.scrollIntoView({ block: 'nearest' });
    const focusable = questionFocusTarget(panel);
    if (focusable && typeof focusable.focus === 'function') focusable.focus();
  }

  let wantQuestionsFor = null;

  function renderRunningView({ skipDetail = false } = {}) {
    if (!skipDetail) scheduleRunsPaint();
    if (!skipDetail && historyDetail.histDetailState && historyDetail.histDetailState.screen && historyDetail.histDetailState.data) {
      paintHdLive(historyDetail.histDetailState.screen, historyDetail.histDetailState.record, historyDetail.histDetailState.data);
    }
    const screen = runDetailState.screen;
    if (!screen) return;
    const r = runs.get(runDetailState.runId);
    if (r) {
      if (!skipDetail) { repaintRunDetail(r); noteLastRun(r); }
      return;
    }
    const [view, param] = parseHash();
    if (runStore.helloSeeded && view === 'running' && runDetailParts(param).runId === runDetailState.runId) bounceUnknownRun(runDetailState.runId);
  }

  let runDetailState = { runId: '', screen: null };

  function replaceRoute(hash) {
    try { window.history.replaceState(null, '', `#${hash}`); } catch { location.hash = hash; return; }
    queueMicrotask(() => { const [view, param] = parseHash(); showView(view, param); });
  }

  function goRunsList() {
    runsUi.skipRestore = true;
    if (location.hash.slice(1) === 'runs') showView('runs');
    else location.hash = 'runs';
  }

  function backToRunsList() {
    forgetLastRun();
    goRunsList();
  }

  function leaveSavedRun() {
    goRunsList();
  }

  function bounceUnknownRun(runId) {
    const m = readLastRun();
    if (m && m.runId === runId) {
      if (m.pipelineId && m.projectKey) {
        const saved = `history/${m.projectKey}/${m.pipelineId}`;
        if (runsUi.restored === `running/${runId}`) runsUi.restored = saved;
        replaceRoute(saved);
        return;
      }
      forgetLastRun();
    }
    fetch(`/api/run-links/${encodeURIComponent(runId)}`)
      .then((r) => (r.ok ? r.json() : null)).catch(() => null)
      .then((t) => {
        if (parseHash()[0] !== 'running' || runDetailParts(parseHash()[1]).runId !== runId) return;
        if (t && t.pipelineId && t.historyKey) { replaceRoute(`history/${t.historyKey}/${t.pipelineId}`); return; }
        runsUi.skipRestore = true;
        replaceRoute('runs');
        notify({ tone: 'info', title: 'That run is no longer open', detail: 'Its link is from an earlier session; find it in the Runs list.' });
      });
  }

  function rdScreenHash(mode = 'glance', tab = '') {
    return rdHash(runDetailState.runId, mode, tab);
  }

  function rdGoDetails(tab = '') {
    location.hash = rdHash(runDetailState.runId, 'details', tab);
  }

  function routeRunDetail(param, { instant = false } = {}) {
    const { runId, mode, tab } = runDetailParts(param);
    if (!runId) { closeRunDetail({ instant }); return; }
    if (rdHandOffToSaved(runs.get(runId), mode, tab)) return;
    retryFailedLogs(runs.get(runId));
    if (runDetailState.screen && runDetailState.runId === runId) { setRdMode(runDetailState.screen, mode, tab); return; }
    if (!runs.has(runId) && runStore.helloSeeded) { bounceUnknownRun(runId); return; }
    openRunDetail(runId, { instant });
    if (runDetailState.screen && runDetailState.runId === runId) setRdMode(runDetailState.screen, mode, tab, { focus: false });
  }

  function retryFailedLogs(r) {
    if (!r?.logsFailed) return;
    r.logsFailed = false;
    r.logsAsked = false;
    ensureRunLogs(r);
  }

  function setRdMode(screen, mode, tab = '', { focus = true } = {}) {
    if (!screen) return;
    if (mode !== 'details' && !tab) tab = 'overview';
    const details = true;
    const changed = screen.dataset.mode !== 'details';
    screen.dataset.mode = 'details';
    screen.querySelector('.rd-details').hidden = false;
    screen.querySelector('.rd-back').hidden = false;
    if (details) {
      const tabs = detailTabsOf(screen);
      if (tabs && tab && tabs.cells.has(tab)) delete screen.dataset.wantTab;
      if (tabs && tab && tabs.cells.has(tab) && levelAtLeast(tabs.cells.get(tab).tab.level || 'simple') && (gitOn() || !tabs.cells.get(tab).tab.needsGit)) tabs.activate(tab);
      else if (tab && !(tabs && tabs.cells.has(tab))) screen.dataset.wantTab = tab;
      const r = rdOpenRun();
      if (r && changed) paintRdGraph(screen, r);
    }
    if (changed && el.runDetail) el.runDetail.scrollTop = 0;
    if (changed && focus) {
      const target = runsLayout() === 'split' ? screen.querySelector('.rd-title') : screen.querySelector('.rd-back');
      if (target && !target.hidden) target.focus({ preventScroll: true });
    }
  }

  const runSlide = createSlideDetail({
    shell: () => el.runShell, host: () => el.runDetail, ...runsSlide, backSel: '.rd-back', isOpen: () => !!runDetailState.screen,
  });

  function openRunDetail(runId, { instant = false } = {}) {
    forgetNoRunChats();
    const host = el.runDetail;
    const shell = el.runShell;
    if (!host || !shell) return;

    destroyActionsIn(host);
    destroyGraphMounts(host);
    host.innerHTML = '';
    host.scrollTop = 0;
    const screen = $('#run-detail-tpl').content.firstElementChild.cloneNode(true);
    host.appendChild(screen);
    runDetailState = { runId, screen };
    barIntoHeader(screen);
    watchPageTitle(screen, 'rd');
    deps.toolPanel?.syncIcons();

    screen.querySelector('.rd-back').addEventListener('click', () => backToRunsList());
    const toDetails = (tab = '') => { rdGoDetails(tab); };
    const toQuestions = () => { if (screen.dataset.glance === 'ask') scrollToQuestions(screen); };
    for (const link of screen.querySelectorAll('.rd-header > .run-state-line')) {
      link.addEventListener('click', toQuestions);
      link.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toQuestions(); }
      });
    }
    screen.querySelector('.rd-sheet').addEventListener('click', (e) => {
      const row = e.target.closest && e.target.closest('[data-rd-tab]');
      if (row) toDetails(row.dataset.rdTab);
    });
    screen.querySelector('.rd-tabs').addEventListener('click', (e) => {
      const btn = e.target.closest && e.target.closest('.rd-tab');
      if (!btn) return;
      delete screen.dataset.wantTab;
      if (screen.dataset.mode !== 'details') return;
      const want = `#${rdScreenHash('details', btn.dataset.sec)}`;
      if (location.hash !== want) { try { window.history.replaceState(null, '', want); } catch {} }
    });
    screen.querySelector('.rd-branch-copy').addEventListener('click', () => {
      const name = screen.querySelector('.rd-branch-name').textContent || '';
      if (name) copyFromButton(screen.querySelector('.rd-branch-copy'), name);
    });
    screen.querySelector('.rd-pause').addEventListener('click', (e) => {
      const btn = e.currentTarget;
      if (btn.disabled) return;
      const runId = runDetailState.runId;
      if (btn.dataset.action === 'resume') { resumeRunFromCard(runId, btn); return; }
      pauseRun(runId, btn).then((reason) => {
        if (reason) notify({ tone: 'err', title: failedTitle(reason, 'Could not pause the run', 'The run may not have been paused'), detail: reason, key: `pause-${runId}` });
      });
    });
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
    screen.querySelector('.rd-stop').addEventListener('click', () => {
      openStopModal({ runId: runDetailState.runId });
    });
    screen.querySelector('.rd-night').addEventListener('change', async (e) => {
      const sel = e.currentTarget;
      const runId = runDetailState.runId;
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
            if (runDetailState.runId === runId) paintRdAwayPill(runDetailState.screen, run);
          }
        }
      } catch (err) {
        failed(failureText(err));
      } finally { sel.disabled = false; }
    });

    screen.querySelector('.rd-after').addEventListener('click', () => {
      const r = runs.get(runId);
      if (r && r.pipelineId) location.hash = `#new/after/${r.pipelineId}`;
    });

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
      toggleMenu({ doc: document, anchor: e.currentTarget, items: runMoreItems(screen, { away }), align: 'end', label: 'More for this run' });
    });
    const rdReport = screen.querySelector('.rd-report');
    rdReport.addEventListener('click', () => { const cur = runs.get(runId); if (cur && cur.pipelineId) openReportModal(cur.pipelineId); });
    const rdArchive = screen.querySelector('.rd-archive');
    rdArchive.addEventListener('click', () => {
      const cur = runs.get(runId);
      void archiveRunFlow({ btn: rdArchive, rec: cur && rdArchiveRecord(cur), run: cur, screen, onGone: () => leaveLiveRun() });
    });

    const r = runs.get(runId);
    if (r) repaintRunDetail(r);
    else {
      screen.querySelector('.rd-title').textContent = runId;
      const pt = screen.querySelector('.rd-page-title');
      if (pt && !pt.textContent) { pt.textContent = runId; pt.title = runId; }
    }
    if (r) loadNightDecisions(r);

    runSlide.open(screen, { instant });
    rememberOpenRun(runId);
  }

  function closeRunDetail({ instant = false } = {}) {
    const shell = el.runShell;
    const host = el.runDetail;
    if (!shell || !host) return;
    if (!shell.classList.contains('detail-open')) { runDetailState = { runId: '', screen: null }; return; }
    closeStopModal();
    destroyActionsIn(host);
    const runId = runDetailState.runId;
    const r = runs.get(runId);
    const back = { runId, pipelineId: (r && r.pipelineId) || '', projectKey: r ? historyKeyForRun(r) : '' };
    runDetailState = { runId: '', screen: null };
    runSlide.close({ instant, focusBack: () => { if (runId) focusRunsRow(back); } });
  }

  function paintRunDetail(r, m) {
    const screen = runDetailState.screen;
    if (!screen || !r) return;
    ensureRunLogs(r);
    ensureRdTabs(screen, r);
    paintRdHeader(screen, r, m);
    paintRdBanners(screen, r, m);
    paintRdGraph(screen, r);
    paintRdQuestions(screen, r);
    paintRdGlance(screen, r, m);
    paintNightDecisions(screen, r);
  }

  function rdOpenPauseBtn() {
    return (runDetailState && runDetailState.screen && runDetailState.screen.querySelector('.rd-pause')) || null;
  }

  function landOnResumedRun(runId, { navigate = true } = {}) {
    if (navigate && router.currentShownView !== 'chat') location.hash = `running/${runId}`;
  }

  function onRdDelegatedClick(e) {
    const r = runs.get(runDetailState.runId);
    if (!r) return;
    const qbtn = e.target.closest && e.target.closest(
      '.qpanel [data-qpanel-submit], .qpanel .gate-continue, .qpanel .gate-another, .qpanel .recovery-retry, .qpanel .recovery-pause, .qpanel .recovery-abort');
    if (!qbtn) return;
    if (qbtn.closest('.qpanel-workflow')) return;
    submitAnswer(r, qbtn.closest('.qpanel'));
  }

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
