import { decorFromState, isGraphManifest } from '../graph/run-decor.mjs';
import { paintSessionsTab } from '../run-sessions-view.mjs';
import { copyFromButton } from '../copy-button.mjs';
import { nodeLabelLookup } from './agent-groups.mjs';

const tabArgs = (st, runId, live, logLevel, seq, trays) => ({ runId, state: st, live, engine: st && st.runEngine, logLevel,
  seq, trays, labelOf: st && st.stepper ? nodeLabelLookup(st.stepper) : (id) => id });

export function createSessionsTab({ openLog, openDetailsTab, isLive, isOver, traysOf, liveCtx, currentRecord }) {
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
      if (r && r.pipelineId) paintSessionsTab(sec, tabArgs(r, r.pipelineId, isLive(r), 'advanced', r.sessionSeq || 0, traysOf(r)));
    };
    wireClicks(sec, () => liveCtx(ctx.run));
    paint(ctx);
    sec.__update = paint;
  }

  function buildSaved(sec, record, data) {
    wireClicks(sec, () => ({ run: data.state, record: currentRecord(record) }));
    const logs = Array.isArray(data.artifacts) && data.artifacts.some((a) => a && a.kind === 'live-log');
    const trays = data.state && isGraphManifest(data.state.stepper) ? decorFromState(data.state, { live: false, now: 0 }).sessions : null;
    paintSessionsTab(sec, tabArgs(data.state, record.id, !isOver(data.state && data.state.status), logs ? 'expert' : null, undefined, trays))
      .then((report) => { if (!report) sec.dataset.loaded = ''; });
  }

  return { buildLive, buildSaved };
}
