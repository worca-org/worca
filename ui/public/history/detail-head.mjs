import { copyFromButton } from '../copy-button.mjs';
import { glanceState } from '../run-glance.mjs';
import { isGitRun, isNoProjectRun } from '../run-kind.mjs';
import { changesCounts } from '../folder-changes.mjs';
import { runHeadlineMs } from '../../../src/shared/run-elapsed.mjs';
import { ENDED_SET, endedByRow } from '../../../src/shared/run-status.mjs';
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
import { isDisplayableArtifact } from '../run-page/open-artifact.mjs';
import {
  paintPageHead, paintResultCard, paintRunKindChip, paintRunPlace, rdCheckoutGroup, resultFiles, stateLineChips, tasksDoneOf,
} from '../run-page/page-parts.mjs';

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

const HIST_STATUS_FAMILY = {
  done: 'done', complete: 'done', completed: 'done',
  stopped: 'stopped', aborted: 'stopped',
  error: 'error', failed: 'error',
  paused: 'paused', pausing: 'paused', interrupted: 'paused',
};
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
    : p && p.resumePending ? 'Resuming…'
    : note ? `Done · ${note.text}`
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
  const archived = !!(data && data.state && data.state.archivedAt);
  const id = record && record.id ? record.id : null;
  const noProject = isNoProjectRun({ ...(record || {}), state: data && data.state });
  btn.hidden = !id || archived || noProject;
  btn.onclick = (id && !archived && !noProject) ? () => { location.hash = `#new/after/${id}`; } : null;
  const status = (record && record.status) || (data && data.state && data.state.status) || '';
  const title = runAfterTitle(String(status).toLowerCase());
  btn.title = title;
  btn.setAttribute('aria-label', title);
}

export function runAfterTitle(status) {
  return RD_TERMINAL.includes(status) ? 'Start a follow-up run' : 'Schedule a run after this';
}

export function splitDateStamp(iso) {
  return { day: whenLabel(iso), clock: '' };
}

function hdDot() {
  const d = document.createElement('span');
  d.className = 'hd-dot';
  d.textContent = '·';
  return d;
}

export function btnLabelEl(btn) { return btn.querySelector('.hd-btn-label') || btn; }

export function createDetailHead({ deps }) {
  const {
    paintRerunCarrier, runLiveHere, paintFolderBars, hdPipelineRun, paintHdActions,
    hdCurrentRecord, hdWorkMode, hdChangesOf, hdCanTry, hdFolderMembers, paintMemberBars, groupHomeOf, paintGroupLine,
    paintActionsRowValue, paintHdHead, memoFor, hdModelRun, readyFor, paintLimitItem, paintResumeEngineItems, hdLiveRun, hdResumeReason,
    gateHdResume, hdPauseOf, paintHdResumeSwitch, hdRunEngine, hdLimitPauseOf, repaintRunNeed, hdHash, hdRunOf,
    hdChecks, nowModelLabels, personShown,
    personChip, paintAutoBadge, openRunArtifact,
  } = deps;

  function paintHdGlance(screen, record, data) {
    const glance = screen && screen.querySelector('.hd-glance');
    if (!glance || !data || !data.state) return;
    const st = data.state;
    const mode = hdWorkMode(record, data); const folder = mode === 'folder'; const changes = folder ? (hdChangesOf(record, data) || { state: 'pending' }) : null;
    screen.dataset.glance = glanceState({ status: st.status });

    const hdTitle = screen.querySelector('.hd-title');
    const runName = (hdTitle && hdTitle.textContent) || record.title || '';
    screen.querySelector('.hd-bar .rd-bar-title').textContent = runName;
    paintPageHead(glance, runName);
    paintRunKindChip(stateLineChips(screen), mode);

    paintHdHead(screen, record, data);
    const home = groupHomeOf(record.id || '');
    paintGroupLine(glance.querySelector('.rd-kv .rd-group-line'), record.id || '', record.title || '', home);
    paintRunPlace(screen, home);
    const hdPrAuto = JSON.stringify(knownPrAuto(data.state.id));
    void loadRunPrAuto(data.state.id, st.status).then((a) => {
      if (a !== undefined && JSON.stringify(a) !== hdPrAuto && deps.histDetailState && deps.histDetailState.data === data) paintHdHead(screen, hdCurrentRecord(record), data);
    });
    paintRerunOf(glance.querySelector('.rd-kv [data-fact="rerun"]'), st.rerunOf);
    paintRerunCarrier(screen.querySelector('.hd-rerun'), { id: st.id, title: record.title || st.title, status: record.status || st.status, live: runLiveHere(st.id) });
    syncFacts(glance.querySelector('.rd-kv'));

    paintHdFacts(screen, record, data);

    const host = glance.querySelector('.hd-result');
    const keptRow = host.querySelector('.rd-srow-checkout');
    const keptFocus = keptRow && keptRow.contains(document.activeElement) ? document.activeElement : null;
    host.replaceChildren(rdCheckoutGroup());
    const co = hdCheckoutFor(record);
    const held = hdRetainedFor(record, st);
    const canTry = hdCanTry(record, st, held.retained, held.provisional);
    paintActionsRowValue(screen, co, canTry, () => hdCurrentRecord(record), keptRow);
    if (keptFocus && keptFocus.isConnected) keptFocus.focus();

    const hdFm = hdFolderMembers(record, data);
    paintFolderBars(screen, { pipelineId: record.id, status: st.status, changes: record.target === 'workspace' || st.target === 'workspace' ? null : changes });
    paintMemberBars(screen, { pipelineId: record.id, status: st.status, members: hdFm });
    paintHdActions(screen, record, data);
  }
  function hdDoneWord(record, data) {
    const rec = (deps.historyCache.historyAll || []).find((x) => x.id === record.id) || record;
    const m = runModel(hdModelRun(rec, data), { memo: memoFor(record.id) });
    if (m.state === 'ready' && m.word === 'Done') return 'Done';
    return m.prUnknown ? m.word : doneStatusWord(m.state);
  }
  function hdShownStatus(tabRun, savedStatus) {
    if (!tabRun) return { status: savedStatus };
    if (tabRun.resumePending) return { status: tabRun.status, resumePending: true };
    return { status: endedByRow(tabRun.status, savedStatus) || tabRun.status };
  }
  function paintHdLive(screen, record, data) {
    try {
      const pauseBtn = screen.querySelector('.hd-pause');
      const stopBtn = screen.querySelector('.hd-stop');
      if (!pauseBtn || !stopBtn) return;
      const live = hdLiveRun(record);
      const over = !live && !!hdPipelineRun(record);
      const savedStatus = String((record && record.status) || (data.state && data.state.status) || '').toLowerCase();
      paintHistStatusIcon(screen.querySelector('.hd-sic'), hdShownStatus(hdPipelineRun(record), savedStatus));
      const archived = !!(data.state && data.state.archivedAt);
      const pausedSaved = !live && !over && !archived && savedStatus === 'paused';
      const stopWhy = live ? (live.status === 'interrupted' ? 'An interrupted run cannot be stopped' : '')
        : pausedSaved ? '' : 'Only a paused run can be stopped here';
      stopBtn.disabled = !!stopWhy;
      stopBtn.title = stopWhy;
      const runId = live ? live.runId : '';
      if (pauseBtn.dataset.runId !== runId) { pauseBtn.dataset.runId = runId; pauseBtn.disabled = false; }
      if (live && live.status === 'pausing') pauseBtn.disabled = true;
      // Why: With no pause request in flight the next status must re-arm Pause, or it stays disabled for good.
      else if (pauseBtn.dataset.awaitStatus) { delete pauseBtn.dataset.awaitStatus; pauseBtn.disabled = false; }

      const split = screen.querySelector('.hd-resume-split');
      const resumeBtn = screen.querySelector('.hd-resume');
      if (!split || !resumeBtn || resumeBtn.dataset.resumeState === 'busy') return;
      const st = data.state;
      const resumable = !archived && (live ? isPaused(live)
        : !over && deps.HD_RESUMABLE.has(savedStatus) && st.resumable !== false);
      resumeBtn.dataset.resumable = resumable ? '1' : '';
      // Why: A row refresh can replace the record before this answer comes: paint from the current one.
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
      repaintRunNeed(screen);
    }
  }

  function paintHdFacts(screen, record, data) {
    const glance = screen && screen.querySelector('.hd-glance');
    if (!glance || !data || !data.state) return;
    const st = data.state;
    paintHdCards(screen, record, data);
    paintSandboxCell(glance.querySelector('.rd-kv [data-fact="sandbox"]'),
      runExecEnvSeg({ execEnv: st.execEnv }, { label: execEnvLabel, titleWithArticle: execEnvTitleWithArticle }));
  }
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
    const tabRun = hdPipelineRun(record);
    const src = tabRun && Array.isArray(tabRun.steps) && tabRun.steps.length ? tabRun : st;
    const shown = String(hdShownStatus(tabRun, String((record && record.status) || st.status || '').toLowerCase()).status || '').toLowerCase();
    const asking = hdLiveRun(record);
    paintRovNow(screen.querySelector('.hd-glance .rov-pair > .rov-now'), nowModel(
      { steps: src.steps, stepper: src.stepper || st.stepper, active: src.active, pendingQuestion: asking ? asking.pendingQuestion : null, status: shown },
      { state: '', models: nowModelLabels(src.stepper || st.stepper, src.runEngine || st.runEngine, src.steps), now: Date.now(), roles: null,
        setup: { workMode: hdWorkMode(record, data) } }), { duration: fmtDuration });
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
    const note = outcomeNote(st);
    if (note) {
      const chip = document.createElement('span');
      chip.className = 'hd-outcome-note';
      chip.textContent = note.text;
      chip.title = note.title;
      meta.appendChild(hdDot());
      meta.appendChild(chip);
    }
    const engine = ENGINE_NAMES.includes(st.runEngine) ? st.runEngine : 'claude';
    meta.appendChild(hdDot());
    const eng = document.createElement('span');
    eng.className = 'hd-engine';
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
    if (st.scheduledFor) {
      meta.appendChild(hdDot());
      const a = document.createElement('a');
      a.className = 'hd-sched';
      a.href = st.scheduleId ? scheduleHref({ scheduleId: st.scheduleId }) : '#schedules';
      a.textContent = st.scheduleId ? 'Started by a repeating schedule' : 'Started by schedule';
      a.title = `Scheduled for ${fmtDate(st.scheduledFor)}`;
      meta.appendChild(a);
    }
    const chips = stateLineChips(screen);
    chips?.querySelector(':scope > .person-chip')?.remove();
    const by = personShown(st.startedBy) || personShown(record && record.startedBy);
    if (by && chips) chips.prepend(personChip(by, st.scheduledFor ? 'Scheduled by' : 'Started by'));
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
    const sums = data.results && data.results.summary;
    const added = sums ? sums.linesAdded : (record.survived ? record.added : null);
    const removed = sums ? sums.linesRemoved : (record.survived ? record.removed : null);
    if (added != null && removed != null) {
      meta.appendChild(hdDot());
      const counts = document.createElement('span');
      counts.className = 'hd-diffcounts';
      const a = document.createElement('span'); a.className = 'diff-add'; a.textContent = `+${added}`;
      const r = document.createElement('span'); r.className = 'diff-del'; r.textContent = `−${removed}`;
      counts.append(a, r);
      meta.appendChild(counts);
    }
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
    if (!(gitOn() && isGitRun(hdRunOf(record, data)))) { screen.querySelector('.hd-base').hidden = true; screen.querySelector('.hd-branch-copy').hidden = true; return; }
    const base = screen.querySelector('.hd-base');
    const copyBtn = screen.querySelector('.hd-branch-copy');
    const br = st.branch && typeof st.branch === 'object' ? st.branch : {};
    const feature = br.feature || (typeof st.branch === 'string' ? st.branch : '') || record.branch || '';
    const source = br.source || record.sourceBranch || '';
    const dropped = !!br.branchDeleted;
    const same = (br.sameAsSource === true || record.sameAsSource === true) && (br.mergeBack || record.mergeBack)?.merged !== false;
    const mergedBack = same && (br.mergeBack || record.mergeBack)?.merged === true;
    const nothing = st.nothingChanged === true || record.nothingChanged === true;
    base.textContent = nothing ? '' : dropped ? 'No branch: no changes in this project'
      : (source ? (mergedBack ? `Merged into ${source}` : `${source} ${same ? '←' : '→'}`) : '');
    base.hidden = nothing || (!dropped && !source);
    copyBtn.hidden = dropped || nothing || mergedBack || !feature;
    if (feature && !dropped && !nothing && !mergedBack) {
      screen.querySelector('.hd-branch-name').textContent = feature;
      if (copyBtn.dataset.bound !== '1') {
        copyBtn.dataset.bound = '1';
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
