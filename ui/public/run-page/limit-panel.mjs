// ui/public/run-page/limit-panel.mjs — a run that waits for a usage limit: the notice, its countdown, and resuming by itself.
import { failedTitle } from '../action-errors.mjs';
import { jsonFetch } from '../http.mjs';
import { countdownText, limitNotice, resumeTicketOf } from '../limit-notice.mjs';
import { announce, notify } from '../feedback.mjs';
import { engineLabel } from '../../../src/shared/engine-switch.mjs';
import { dueTime } from '../../../src/shared/format.mjs';
import { stopAfter } from '../../../src/shared/text.mjs';
import { whenLabel } from '../runs-list.mjs';
import { isPaused } from '../runs/step-model.mjs';
import { timeEl } from './page-parts.mjs';

/** Call BEFORE a repaint that rebuilds `host`'s notice buttons; call the returned function AFTER it. If a
 *  Resume at / Cancel button held keyboard focus and the rebuild dropped it to <body> (any repaint, not just
 *  the one a click triggered: the `schedules-changed` frame, a run `state` frame, the minute tick), the
 *  same kind of button, else its successor, takes the focus back. */
export function limitFocusKeeper(host) {
  const a = document.activeElement;
  const cls = a && host.contains(a) && a.matches?.('.limit-resume, .limit-cancel')
    ? (a.classList.contains('limit-cancel') ? 'limit-cancel' : 'limit-resume') : null;
  return () => {
    if (!cls || !host.isConnected) return;
    const cur = document.activeElement;
    if (cur && cur !== document.body && cur.isConnected) return;
    (host.querySelector(`.${cls}`) || host.querySelector('.limit-cancel, .limit-resume'))?.focus();
  };
}

/** Run `repaint`, then, if `btn` held keyboard focus (`hadFocus`, captured BEFORE the button was disabled,
 *  since disabling blurs it) and the repaint replaced it, focus its successor (Resume at → Cancel and back)
 *  in the same container, so keyboard focus never falls to <body>. */
function repaintKeepingFocus(btn, hadFocus, repaint) {
  const host = btn.parentElement;
  repaint();
  if (!hadFocus || btn.isConnected || !host?.isConnected) return;
  host.querySelector('.limit-cancel, .limit-resume')?.focus();
}

export function createLimitPanel({ deps }) {
  const { postResumeTicket, paintHdLive, repaintRunNeed } = deps;

  /** The notice's state for a run or saved-run row: the resume ticket (once the schedules are loaded) and the reset time. */
  function limitModelOf(p) {
    const ticket = resumeTicketOf(deps.schedulesView.isLoaded() ? deps.schedulesView.tickets() : [], p.pipelineId);
    return limitNotice({ pauseDetail: p.pauseDetail, whose: p.limitEngine ? `${engineLabel(p.limitEngine)}'s ` : '',
      limitResetAt: p.limitResetAt, ticket });
  }

  /** The Runs-list / glance note on a usage-limit pause: "resets 18:00" (B; "resets Fri 18:00" on another day) while that is to
   *  come, "resumes 18:05" (C), else ''. */
  function limitRowNote(x) {
    if (x.pauseReason !== 'usage_limit') return '';
    const model = limitModelOf({ pipelineId: x.pipelineId || x.id, pauseDetail: x.pauseDetail, limitEngine: x.limitEngine, limitResetAt: x.limitResetAt });
    if (model.state === 'B') return model.timeAt > Date.now() ? `resets ${dueTime(model.timeAt)}` : '';
    return model.state === 'C' ? `resumes ${dueTime(model.timeAt)}` : '';
  }

  /** Paint the usage-limit notice for `p` = { pipelineId, pauseDetail, limitEngine, limitResetAt } into
   *  `copyEl` (the copy span) and `actionsEl` (where the button / Cancel go). Returns the model; state A
   *  returns without touching copyEl so the caller's existing text stands. */
  function paintLimitNotice(copyEl, actionsEl, p, repaint) {
    const model = limitModelOf(p);
    const restoreFocus = limitFocusKeeper(actionsEl);
    try {
      return paintLimitNoticeInto(copyEl, actionsEl, p, repaint, model);
    } finally {
      restoreFocus();
    }
  }

  function paintLimitNoticeInto(copyEl, actionsEl, p, repaint, model) {
    actionsEl.querySelectorAll('.limit-resume, .limit-cancel').forEach((n) => n.remove());
    delete copyEl.dataset.limitRepaint;
    if (model.state === 'A') return model;
    copyEl.replaceChildren(model.lead);
    if (model.sentence) {
      const [before, after] = model.sentence.split('{t}');
      const time = timeEl(model.timeAt, model.timeAt > Date.now() ? dueTime : whenLabel);   // a reset or a missed resume that is over: with its date
      copyEl.append(' ', before, time, (after || '').replace(/^\./, stopAfter(time.textContent)));
      if (model.countdownTo) {
        const cd = document.createElement('span');
        cd.className = 'limit-countdown';
        cd.dataset.to = String(model.countdownTo);
        cd.textContent = countdownText(model.countdownTo);
        copyEl.append(', ', cd);
      }
      copyEl.append(stopAfter(copyEl.textContent));
    }
    if (model.repaintAt) copyEl.dataset.limitRepaint = String(model.repaintAt);
    if (model.action?.kind === 'schedule') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-sm limit-resume';
      btn.textContent = `Resume at ${dueTime(model.action.at)}`;
      btn.setAttribute('aria-label', `Resume at ${dueTime(model.action.at)}, when the usage limit resets`);
      btn.addEventListener('click', () => scheduleLimitResume(p.pipelineId, model.action.at, btn, repaint));
      actionsEl.append(btn);
    } else if (model.action?.kind === 'cancel') {
      const c = document.createElement('button');
      c.type = 'button';
      c.className = 'link-btn limit-cancel';
      c.textContent = 'Cancel';
      c.addEventListener('click', () => cancelLimitResume(model.action.ticketId, c, repaint));
      actionsEl.append(c);
    }
    return model;
  }

  async function scheduleLimitResume(pipelineId, at, btn, repaint) {
    const hadFocus = document.activeElement === btn;
    btn.disabled = true;
    const { data, failed } = await postResumeTicket({ pipelineId, scheduledFor: new Date(at).toISOString(), ifMissed: 'run', graceMin: 360, afterUsageLimit: true });
    if (failed) {
      btn.disabled = false;
      if (hadFocus && btn.isConnected) btn.focus();
      notify({ ...failed, key: `limit-resume-${pipelineId}` });
      return;
    }
    deps.schedulesView.noteTicket({ id: data.runId, runAt: data.scheduledFor, status: 'scheduled', resumePipelineId: pipelineId, scheduleId: null });
    announce(`Resume scheduled for ${dueTime(at)}`);
    repaintKeepingFocus(btn, hadFocus, repaint);
  }

  async function cancelLimitResume(ticketId, btn, repaint) {
    const hadFocus = document.activeElement === btn;
    btn.disabled = true;
    try {
      await jsonFetch('DELETE', `/api/schedules/${encodeURIComponent(ticketId)}`);
      deps.schedulesView.forgetTicket(ticketId);
      announce('Scheduled resume cancelled');
      repaintKeepingFocus(btn, hadFocus, repaint);
    } catch (err) {
      btn.disabled = false;
      if (hadFocus && btn.isConnected) btn.focus();
      notify({ tone: 'err', title: failedTitle(err, 'Could not cancel the scheduled resume', 'The scheduled resume may not have been cancelled'), detail: err.message, key: `limit-cancel-${ticketId}` });
    }
  }

  // One shared minute tick for every painted notice: rewrites countdowns and repaints when a notice's
  // state is due to change; stops when no notice needs it.
  let limitTick = null;
  function ensureLimitTick() {
    const need = document.querySelector('[data-limit-repaint]');
    if (need && !limitTick) {
      limitTick = setInterval(() => {
        const now = Date.now();
        for (const cd of document.querySelectorAll('.limit-countdown[data-to]')) cd.textContent = countdownText(Number(cd.dataset.to), now);
        const due = [...document.querySelectorAll('[data-limit-repaint]')].some((el) => Number(el.dataset.limitRepaint) <= now);
        if (due) repaintLimitNotices();
        ensureLimitTick();
      }, 60_000);
    } else if (!need && limitTick) {
      clearInterval(limitTick);
      limitTick = null;
    }
  }

  /** Repaint the usage-limit notices (a ticket arrived or left, or a minute boundary passed): the row that needs you on the
   *  open run screen when it holds the notice, and the Resume menu's Resume at item, which shows whether or not a row
   *  does; the open History detail through paintHdLive (its menu item, then its row). */
  function repaintLimitNotices() {
    // The open run screen on the Runs page.
    const screen = deps.runDetailState.screen?.isConnected ? deps.runDetailState.screen : document.querySelector('#run-detail');
    const r = screen && deps.runs.get(deps.runDetailState.runId);
    if (r) {
      if (screen.querySelector('.rov-need[data-need="usage-limit"]')) repaintRunNeed(screen);
      paintRdLimitItem(screen, r);
    }
    if (deps.histDetailState?.data && deps.histDetailState.screen?.isConnected) paintHdLive(deps.histDetailState.screen, deps.histDetailState.record, deps.histDetailState.data);
  }

  /** The Resume menu's "Resume at HH:MM": shown only while the notice is in state B (a one-click time ahead). */
  function paintLimitItem(item, p) {
    if (!item) return;
    const model = p ? limitModelOf(p) : null;
    const at = model && model.state === 'B' && model.action ? model.action.at : null;
    item.hidden = !at;
    item.disabled = false;
    if (at) {
      item.dataset.at = String(at);
      item.querySelector('b').textContent = `Resume at ${dueTime(at)}`;
    } else {
      delete item.dataset.at;
    }
  }
  function paintRdLimitItem(screen, r) {
    paintLimitItem(screen.querySelector('.rd-resume-limit'),
      isPaused(r) && r.pipelineId && r.pauseReason === 'usage_limit' ? r : null);
  }

  return {
    limitModelOf, limitRowNote, paintLimitNotice, scheduleLimitResume, ensureLimitTick, repaintLimitNotices,
    paintLimitItem, paintRdLimitItem,
  };
}
