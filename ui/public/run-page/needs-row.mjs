import { ledgerRows } from '../../../src/shared/run-steps.mjs';
import { clockTime, fmtUsd, fmtUsd4, fmtDuration, dueTime } from '../../../src/shared/format.mjs';
import { openQuestion } from '../../../src/shared/run-status.mjs';
import { awayAnswerCounts } from '../../../src/shared/away-mode/labels.mjs';
import { engineLabel, usageLimitSwitches, engineSwitchNote } from '../../../src/shared/engine-switch.mjs';
import { nodeLabel } from '../run-glance.mjs';
import { costPauseWords } from '../stats-view.mjs';
import { estTitle } from '../page-util.mjs';
import { askKindOf } from '../ask/registry.mjs';
import { prRef } from '../run-head.mjs';
import { decorFromState, isGraphManifest } from '../graph/run-decor.mjs';
import { execEnvTitle } from '../exec-envs.mjs';
import { hdPauseOf, hdResumeReason, hdLimitPauseOf } from '../history/saved-actions.mjs';
import { isGraphRun, RD_TERMINAL, isPaused } from '../runs/step-model.mjs';
import { runNeed } from '../run-needs.mjs';
import { paintRovNeed } from '../run-overview.mjs';
import { runIcon } from '../icons.mjs';
import { findFollowingThread } from '../chat/home.mjs';
import { CHAT_THREAD_RE } from '../chat/chat-route.mjs';
import { safeJson } from '../http.mjs';
import { renderAskChanges } from '../chat/ask-changes.mjs';
import { scopeDetails } from '../run-scope-line.mjs';
import { askHeading } from './live-glance.mjs';
import { scrollToQuestions, rdHash } from './live-page.mjs';
import { limitFocusKeeper } from './limit-panel.mjs';

const NEED_PARKED = new Set(['paused', 'pausing', 'interrupted']);

function stepperNodeLabel(stepper, id) {
  const nodes = stepper && stepper.graph && Array.isArray(stepper.graph.nodes) ? stepper.graph.nodes : [];
  return id && nodes.some((n) => n && n.id === id) ? nodeLabel(stepper, id) : '';
}

function needEnd(run, { by = '', finishedAtMs = null, reviewStop = '', why = '' } = {}) {
  const rows = Array.isArray(run && run.steps) ? run.steps : [];
  const failed = ledgerRows(run || {}).filter((x) => x && x.status === 'error').pop();
  const step = failed && failed.nodeId ? stepperNodeLabel(run.stepper, failed.nodeId) : '';
  let ms = Number(finishedAtMs) || 0;
  if (!ms) {
    for (const x of rows) {
      const t = x && x.endedAt ? new Date(x.endedAt).getTime() : NaN;
      if (Number.isFinite(t) && t > ms) ms = t;
    }
  }
  return { step, by, reviewStop, why, at: ms ? clockTime(ms) : '' };
}

function needAsk(r, pq) {
  const qs = Array.isArray(pq.questions) ? pq.questions : [];
  return { kind: askKindOf(pq), quote: qs[0] && typeof qs[0].question === 'string' ? qs[0].question : '', heading: askHeading(r, pq),
    who: pq.nodeId ? nodeLabel(r.stepper, pq.nodeId) : '', questions: qs.length, issues: Array.isArray(pq.issues) ? pq.issues.length : 0,
    answerable: !(pq.kind === 'prototype' || pq.stop) };
}

const needKept = (k) => (k ? { provisional: !!k.provisional, notWritten: !!k.notWritten,
  patch: k.recovery && k.recovery.href ? { href: k.recovery.href, download: k.recovery.download || '' } : null } : null);

function needPr(f) {
  if (f.workspace || !f.gitChrome || !f.pr || !f.pr.url) return null;
  const id = f.m && f.m.pr ? f.m.pr.id : '';
  return { ref: prRef(f.pr), url: f.pr.url, base: f.base || '', open: String(f.pr.state || '').toUpperCase() === 'OPEN',
    problem: id === 'conflicts' || id === 'failing' ? id : '' };
}

const needWatch = (f) => (f.prStatus && f.prStatus.watch) || null;

const needWarnings = (decor) => [...new Set((decor && Array.isArray(decor.warnings) ? decor.warnings : []).filter(Boolean).map(String))];

export function createNeedsRow({ deps }) {
  const {
    personLabel, rdStateCopy, historyDetail, hdPipelineRun, hdLiveRun, hdShownStatus, hdCurrentRecord, runDecorFor, runs, ensureLimitTick, openChat,
    histCostOverride, resumePipeline, hdGoDetails, promptPastTeamCap, confirmPastTeamCap, confirmCostOverride, rdGoDetails, togglePrWatch,
    rdHistoryRecord, limitModelOf, paintLimitNotice, readyFor, pickResumeModel, resumeRunOnEngine, resumeRunFromCard, rdOpenPauseBtn, paintHdLive,
  } = deps;

  const needStopBy = (a) => (a && a.kind === 'stop' ? personLabel(a.by) : '');

  function needPause(src, status, stepper) {
    const reason = String(src.pauseReason || '');
    const mc = src.modelConfirm;
    const step = mc && mc.nodeId ? stepperNodeLabel(stepper, mc.nodeId) : '';
    const line = status === 'interrupted' && !reason ? 'Interrupted mid-step. Resume continues from here.'
      : rdStateCopy({ ...src, status, pendingQuestion: null }, step);
    const words = reason.startsWith('cost_')
      ? costPauseWords({ pauseReason: reason, pauseDetail: src.pauseDetail, pipelineId: src.pipelineId, totalCostUsd: src.totalCostUsd },
        { budget: deps.budgetState.budget || {}, fmt: { usd: fmtUsd, usd4: fmtUsd4, duration: fmtDuration, estTitle } })
      : null;
    return { reason, detail: String(src.pauseDetail || ''), line, ...(words ? { words } : {}) };
  }

  const savedNeedDecor = new WeakMap();

  function savedDecorOf(st) {
    if (!st || typeof st !== 'object' || !isGraphManifest(st.stepper)) return null;
    if (!savedNeedDecor.has(st)) savedNeedDecor.set(st, decorFromState(st, { live: false, now: 0 }));
    return savedNeedDecor.get(st);
  }

  function rovNeedFacts(screen, f, extra = {}) {
    const pid = f.pipelineId || '';
    const watch = needWatch(f);
    const repaint = () => { if (screen.isConnected) repaintRunNeed(screen); };
    const common = {
      state: f.m && f.m.state, round: !!(f.m && f.m.round), kept: needKept(screen._headKept), pr: needPr(f), watch,
      chat: watch && watch.status === 'needs-person' ? runChatFor(pid, repaint) : undefined, level: f.level,
    };
    if (extra.run) {
      const r = extra.run;
      const g = f.run || r;
      const status = String(r.status || '');
      const decor = isGraphRun(g) ? runDecorFor(g, 'monitor') : null;
      const files = Array.isArray(r.execEnvReview) ? r.execEnvReview.filter((x) => x && typeof x.path === 'string') : [];
      const nw = r.networkWait && typeof r.networkWait === 'object' ? r.networkWait : null;
      return { ...common, status,
        ask: openQuestion(r) ? needAsk(r, r.pendingQuestion) : null,
        pause: NEED_PARKED.has(status) ? needPause(r, status, r.stepper) : null,
        end: RD_TERMINAL.includes(status) ? needEnd(g, { by: needStopBy(r.lastAction), finishedAtMs: r.finishedAtMs, reviewStop: (r.reviewStop || g.reviewStop || {}).reason || '', why: r.failReason || '' }) : null,
        base: null,
        review: files.length ? { sandbox: execEnvTitle(r.execEnv), files } : null,
        network: nw ? { host: String(nw.host || ''), until: dueTime(nw.until) } : null,
        away: awayAnswerCounts(Array.isArray(r.nightDecisions) ? r.nightDecisions : []),
        warnings: needWarnings(decor), scope: decor ? decor.scope : null, logsLevel: 'advanced' };
    }
    const rec = hdCurrentRecord(extra.record) || {};
    const data = (historyDetail.histDetailState && historyDetail.histDetailState.screen === screen && historyDetail.histDetailState.data) || extra.data || {};
    const st = data.state || {};
    const t = hdLiveRun(rec);
    const seen = hdPipelineRun(rec);
    const status = String(hdShownStatus(seen, String(rec.status || st.status || '').toLowerCase()).status || '').toLowerCase();
    let pause = null;
    if (NEED_PARKED.has(status)) {
      const why = hdResumeReason(screen, t);
      const p = hdPauseOf(t, screen, data, rec);
      pause = needPause({ pauseReason: why.reason, pauseDetail: why.detail, limitEngine: p.limitEngine, modelConfirm: p.modelConfirm,
        lastAction: t ? t.lastAction : null, pipelineId: rec.id, totalCostUsd: st.totalCostUsd ?? rec.totalCostUsd }, status, (t && t.stepper) || st.stepper);
    }
    const files = Array.isArray(st.execEnvReview) ? st.execEnvReview.filter((x) => x && typeof x.path === 'string') : [];
    const decor = savedDecorOf(st);
    return { ...common, status,
      ask: openQuestion(t) ? needAsk(t, t.pendingQuestion) : null,
      pause,
      end: RD_TERMINAL.includes(status) ? needEnd(st, { by: needStopBy(seen && seen.lastAction), finishedAtMs: seen && seen.finishedAtMs, reviewStop: (st.reviewStop || {}).reason || '' }) : null,
      base: f.baseLine ? { canResolve: !!f.baseLine.canResolve, prOpen: !!f.baseLine.prOpen, fixing: !!f.baseLine.fixing, name: f.base || '' } : null,
      review: files.length ? { sandbox: execEnvTitle(st.execEnv), files } : null,
      network: null,
      away: awayAnswerCounts(Array.isArray(data.awayAnswers) ? data.awayAnswers : []),
      warnings: needWarnings(decor), scope: decor ? decor.scope : null, logsLevel: 'expert' };
  }

  function rovNeedFor(screen, f, h) {
    const need = runNeed(h.needFacts(f));
    if (!need) return null;
    if (screen.classList.contains('hd')) {
      const data = (historyDetail.histDetailState && historyDetail.histDetailState.screen === screen && historyDetail.histDetailState.data) || null;
      const logs = !!data && Array.isArray(data.artifacts) && data.artifacts.some((a) => a && a.kind === 'live-log');
      return logs ? need : { ...need, actions: need.actions.filter((a) => a.id !== 'open-logs') };
    }
    const r = deps.runDetailState.screen === screen ? runs.get(deps.runDetailState.runId) : null;
    if (r && isPaused(r)) return need;
    return { ...need, actions: need.actions.map((a) => (a.id === 'cost-override' || a.id === 'past-team-cap'
      ? { ...a, disabled: true, title: 'Possible once the run has paused' } : a)) };
  }

  function paintRunNeed(root, f, h) {
    const host = root && root.querySelector('.rov-lead > .rov-need');
    if (!host || !h || typeof h.needFacts !== 'function') return;
    const screen = host.closest('.rd, .hd');
    if (!screen) return;
    const need = rovNeedFor(screen, f, h);
    host._rov = { f, h, need };
    paintRovNeed(host, need, h.needHandlers(f));
    rovNeedAfter(host, need, h);
  }

  function repaintRunNeed(screen) {
    const host = screen && screen.querySelector('.rov-lead > .rov-need');
    const s = host && host._rov;
    if (!s) return;
    paintRunNeed(host.closest('.rov-lead').parentNode, s.f, s.h);
  }

  function rovNeedAfter(host, need, h) {
    for (const el of host.querySelectorAll('.rov-need-acts [data-act]')) {
      if ((el.dataset.act === 'fix-conflicts' || el.dataset.act === 'base-pipeline') && !el.querySelector(':scope > .run-ic')) el.prepend(runIcon(document));
    }
    if (!(need && need.custom === 'limit')) {
      const text = host.querySelector('.rov-need-text');
      if (text) delete text.dataset.limitRepaint;
      const acts = host.querySelector('.rov-need-acts');
      if (acts) acts._limitSig = null;
      ensureLimitTick();
    }
    if (!host._rovFixRun) {
      host._rovFixRun = true;
      host.addEventListener('click', (e) => {
        const a = e.target && e.target.closest ? e.target.closest('a[data-act="fix-run"]') : null;
        const s = host._rov;
        if (!a || !host.contains(a) || !s || !s.need) return;
        const act = s.need.actions.find((x) => x.id === 'fix-run');
        if (act && s.h && typeof s.h.onFixRun === 'function') s.h.onFixRun(e, act.arg);
      });
    }
  }

  const RUN_CHATS = new Map();
  const RUN_CHAT_PENDING = Symbol('run-chat-pending');

  function runChatFor(pid, repaint) {
    if (!pid) return null;
    if (!RUN_CHATS.has(pid)) {
      RUN_CHATS.set(pid, RUN_CHAT_PENDING);
      void findFollowingThread((...a) => fetch(...a), { pipelineId: pid }).then((id) => id || null, () => null).then((id) => {
        RUN_CHATS.set(pid, typeof id === 'string' && CHAT_THREAD_RE.test(id) ? id : null);
        if (typeof repaint === 'function') repaint();
      });
    }
    const v = RUN_CHATS.get(pid);
    return v === RUN_CHAT_PENDING ? undefined : v;
  }

  function forgetNoRunChats() {
    for (const [pid, v] of RUN_CHATS) if (v === null) RUN_CHATS.delete(pid);
  }

  function askChangesFlow(pid, threadId, row) {
    const box = row && row.details;
    if (!box || !pid || typeof threadId !== 'string' || !CHAT_THREAD_RE.test(threadId)) return;
    if (!box.hidden && box._askField && box.contains(box._askField.el)) { box._askField.focus(); return; }
    const field = renderAskChanges(document, { onSend: async (text) => {
      const res = await fetch(`/api/ask/threads/${encodeURIComponent(threadId)}/changes`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pipelineId: pid, text }) });
      const body = await safeJson(res);
      if (!res.ok) throw Object.assign(new Error((body && body.error) || `HTTP ${res.status}`), { body });
      openChat({ threadId });
      return body;
    } });
    box._askField = field;
    box.replaceChildren(field.el);
    box.hidden = false;
    field.focus();
  }

  function needAnswer(screen) {
    if (screen.classList.contains('rd')) { scrollToQuestions(screen); return; }
    const rec = hdCurrentRecord(null);
    const t = rec ? hdLiveRun(rec) : null;
    if (!t) return;
    location.hash = rdHash(t.runId);
  }

  function rovNeedHandlers(screen, f, h) {
    const saved = screen.classList.contains('hd');
    const liveRun = () => (saved ? null : runs.get(deps.runDetailState.runId) || null);
    const record = () => (saved ? hdCurrentRecord(null) : null);
    const pid = () => (saved ? (record() || {}).id : (liveRun() || {}).pipelineId) || f.pipelineId || '';
    const goDetails = (tab) => (saved ? hdGoDetails(tab) : rdGoDetails(tab));
    const prScope = () => {
      const r = liveRun();
      const rec = saved ? record() : r && r.pipelineId ? rdHistoryRecord(r) : null;
      return rec && rec.id ? { id: rec.id, projectKey: rec.projectKey } : null;
    };
    const onAct = (id, el, a, row) => {
      switch (id) {
        case 'answer': needAnswer(screen); return;
        case 'discard-kept': case 'apply-kept': case 'fix-conflicts': case 'base-pipeline': case 'base-terminal':
          h.onHead(id, el); return;
        case 'open-settings': location.hash = 'settings/runs'; return;
        case 'open-policy': location.hash = 'team-policy'; return;
        case 'open-logs': goDetails('logs'); return;
        case 'away-answers': goDetails(saved ? 'clarify' : 'qa'); return;
        case 'ask-changes': { const p = pid(); askChangesFlow(p, RUN_CHATS.get(p), row); return; }
        case 'watch': {
          const scope = prScope();
          if (el.getAttribute('aria-disabled') === 'true' || !scope) return;
          void togglePrWatch(el, scope, screen.querySelector('.rd-pr-feed'));
          return;
        }
        case 'cost-override': {
          if (!saved) { const r = liveRun(); if (r) void confirmCostOverride(r.runId, el); return; }
          const rec = record();
          if (rec) void histCostOverride(rec.projectDir || null, rec.id, rec, el);
          return;
        }
        case 'past-team-cap': {
          if (!saved) { const r = liveRun(); if (r) void confirmPastTeamCap(r.runId, el); return; }
          const rec = record();
          if (!rec) return;
          const why = hdResumeReason(screen, hdLiveRun(rec));
          void promptPastTeamCap({ total: why.reason === 'cost_total_policy' }).then((choice) => {
            if (choice) return resumePipeline({ ...rec, id: rec.id }, rec.projectDir || null, el, { pastTeamCap: true, policyReason: choice.reason });
            return undefined;
          });
          return;
        }
        default:
      }
    };
    return {
      onAct,
      custom: (need, textEl, actsEl) => (saved ? hdLimitCustom(screen, need, textEl, actsEl) : rdLimitCustom(screen, need, textEl, actsEl)),
      scopeDetails: (scope) => scopeDetails(document, scope),
      hrefOf: (a) => (a.id === 'fix-run' && a.arg ? h.fixRunHref(a.arg) : ''),
    };
  }

  function limitCustom(need, textEl, actsEl, o) {
    const model = o.p ? limitModelOf(o.p) : null;
    const sig = JSON.stringify([need.text, o.gated, o.switches, o.model, o.busy,
      model && [model.state, model.sentence, model.timeAt, model.countdownTo, model.repaintAt, model.action]]);
    if (actsEl._limitSig === sig) return;
    actsEl._limitSig = sig;
    const giveBack = limitFocusKeeper(actsEl);
    textEl.textContent = need.text;
    for (const n of actsEl.querySelectorAll('.rd-ov-switch, .rd-ov-model')) n.remove();
    if (o.gated) {
      for (const other of o.switches) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-sm rd-ov-switch';
        btn.dataset.engine = other;
        btn.dataset.act = 'resume-on';
        btn.textContent = `Resume on ${engineLabel(other)}`;
        btn.title = o.switchTitle(other);
        btn.addEventListener('click', () => o.onSwitch(other, btn));
        actsEl.append(btn);
      }
      if (o.model) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-sm rd-ov-model';
        btn.dataset.act = 'switch-model';
        btn.textContent = 'Switch model…';
        btn.title = 'Every remaining step runs on the model you pick';
        btn.addEventListener('click', () => o.onModel(btn));
        actsEl.append(btn);
      }
      paintLimitNotice(textEl, actsEl, o.p, o.repaint);
      for (const b of actsEl.querySelectorAll('.limit-resume')) b.dataset.act = 'limit-resume';
      for (const b of actsEl.querySelectorAll('.limit-cancel')) b.dataset.act = 'limit-cancel';
    } else {
      actsEl.querySelectorAll('.limit-resume, .limit-cancel').forEach((n) => n.remove());
      delete textEl.dataset.limitRepaint;
    }
    giveBack();
    ensureLimitTick();
  }

  function rdLimitCustom(screen, need, textEl, actsEl) {
    const r = deps.runDetailState.screen === screen ? runs.get(deps.runDetailState.runId) : null;
    if (!r) return;
    const repaint = () => { if (screen.isConnected) repaintRunNeed(screen); };
    const gated = isPaused(r) && !!r.pipelineId && r.pauseReason === 'usage_limit';
    const pause = { reason: r.pauseReason, limitEngine: r.limitEngine };
    const pauseBtn = rdOpenPauseBtn();
    limitCustom(need, textEl, actsEl, {
      p: gated ? r : null, gated, switches: gated ? usageLimitSwitches(pause, readyFor(pause, repaint)) : [], model: gated,
      busy: !!(pauseBtn && pauseBtn.disabled), repaint,
      switchTitle: (other) => engineSwitchNote(other, { mixed: Array.isArray(r.runEngines) }),
      onSwitch: (other, btn) => {
        const p = rdOpenPauseBtn();
        if (p && p.disabled) return;
        resumeRunOnEngine(r.runId, p || btn, other, { offer: true });
      },
      onModel: async (btn) => {
        const p = rdOpenPauseBtn();
        if (p && p.disabled) return;
        const model = await pickResumeModel(r.runEngine || 'claude', pause);
        if (model) resumeRunFromCard(r.runId, p || btn, { model });
      },
    });
  }

  function hdLimitCustom(screen, need, textEl, actsEl) {
    const hd = historyDetail.histDetailState && historyDetail.histDetailState.screen === screen ? historyDetail.histDetailState : null;
    if (!hd || !hd.data || !hd.record) return;
    const record = hdCurrentRecord(hd.record);
    const live = hdLiveRun(record);
    const resumeBtn = screen.querySelector('.hd-resume');
    const resumable = !!resumeBtn && resumeBtn.dataset.resumable === '1';
    const pause = hdPauseOf(live, screen, hd.data, record);
    const gated = resumable && pause.reason === 'usage_limit';
    limitCustom(need, textEl, actsEl, {
      p: gated ? hdLimitPauseOf(screen, hd.data, record, pause) : null, gated, switches: [], model: false, busy: false,
      repaint: () => { if (historyDetail.histDetailState && historyDetail.histDetailState.screen === screen && historyDetail.histDetailState.data) paintHdLive(screen, historyDetail.histDetailState.record, historyDetail.histDetailState.data); },
    });
  }

  return { rovNeedFacts, paintRunNeed, repaintRunNeed, forgetNoRunChats, rovNeedHandlers };
}
