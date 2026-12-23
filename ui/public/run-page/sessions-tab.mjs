// ui/public/run-page/sessions-tab.mjs — the Sessions tab of a run page: one card per session, drawn by
// ../run-sessions-view.mjs from GET /api/runs/:id/sessions. A live run refetches after a sessionHost frame
// (`r.sessionSeq` counts them), at most every 2 s; the saved page gets no frames, so its `seq` stays undefined and every
// open past 2 s asks again.
import { decorFromState, isGraphManifest } from '../graph/run-decor.mjs';
import { paintSessionsTab } from '../run-sessions-view.mjs';
import { copyFromButton } from '../copy-button.mjs';
import { nodeLabelLookup } from './agent-groups.mjs';

const tabArgs = (st, runId, live, logLevel, seq, trays) => ({ runId, state: st, live, engine: st && st.runEngine, logLevel,
  seq, trays, labelOf: st && st.stepper ? nodeLabelLookup(st.stepper) : (id) => id });

/**
 * @param {{ openLog: Function, openDetailsTab: Function, isLive: Function, isOver: Function, traysOf: Function, liveCtx: Function,
 *   currentRecord: Function }} deps `openLog(ctx, executionId, nodeId)` narrows the Logs tab to a step; `openDetailsTab(ctx, key)`
 *   opens another Details tab; `traysOf(run)` is the live run's session trays; `liveCtx(run)` and `currentRecord(fallback)`
 *   name what the page shows now.
 */
export function createSessionsTab({ openLog, openDetailsTab, isLive, isOver, traysOf, liveCtx, currentRecord }) {
  /** The tab's buttons, delegated once per section: copy an id, a step's log, its sub-agent (the Agents tab). */
  function wireClicks(sec, ctxOf) {
    if (sec.__sessionsWired) return;
    sec.__sessionsWired = true;
    sec.addEventListener('click', (e) => {
      const b = e.target.closest && e.target.closest('button[data-copy], button[data-transcript], button[data-log-exec], button[data-subagent]');
      if (!b || !sec.contains(b)) return;
      const ctx = ctxOf();
      if (b.dataset.copy || b.dataset.transcript) {
        copyFromButton(b, b.dataset.copy || b.dataset.transcript);
      } else if (b.dataset.logExec) {
        openLog(ctx, b.dataset.logExec, b.dataset.nodeId || '');
      } else if (b.dataset.subagent) {
        openDetailsTab(ctx, 'agents');
      }
    });
  }

  function buildLive(sec, ctx) {
    const paint = (c) => {
      const r = c.run;
      // No id before the first state frame. The count is 0 before the first sessionHost frame: only a trace record is news,
      // so a page that opened after the run's first frames (or a run without a host) does not poll on every frame.
      // The trays are the run page's own decor (memoised per state frame): a card says what its tray says.
      if (r && r.pipelineId) paintSessionsTab(sec, tabArgs(r, r.pipelineId, isLive(r), 'advanced', r.sessionSeq || 0, traysOf(r)));
    };
    wireClicks(sec, () => liveCtx(ctx.run));
    paint(ctx);
    sec.__update = paint;
  }

  function buildSaved(sec, record, data) {
    wireClicks(sec, () => ({ run: data.state, record: currentRecord(record) }));
    // History's Logs tab is Expert and exists only with a saved log. History gets no live frames: the report is the one
    // fetched when the tab opened (a run still going shows it as live). A failed load un-stamps the tab (as History's Logs
    // tab does, after initDetailTabs' stamp), so reopening the tab asks again, as its message says.
    const logs = Array.isArray(data.artifacts) && data.artifacts.some((a) => a && a.kind === 'live-log');
    const trays = data.state && isGraphManifest(data.state.stepper) ? decorFromState(data.state, { live: false, now: 0 }).sessions : null;   // History's graph decor
    paintSessionsTab(sec, tabArgs(data.state, record.id, !isOver(data.state && data.state.status), logs ? 'expert' : null, undefined, trays))
      .then((report) => { if (!report) sec.dataset.loaded = ''; });
  }

  return { buildLive, buildSaved };
}
