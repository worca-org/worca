// Words and small tests the Requirements page shows a feature and its runs with: the displayed state, the readiness text,
// the live-run test and the line under a refused second start.
import { LIVE } from '../../../src/shared/run-status.mjs';

// The displayed state, always the server's `f.state`. `started` is drawn as the latest run's pill elsewhere.
export const STATE = Object.freeze({
  looking: { label: 'Looking', cls: 'running' },
  thinking: { label: 'Thinking', cls: 'running' },
  your_turn: { label: 'Your turn', cls: 'amber' },
  decide: { label: 'Decide', cls: 'amber' },
  ready: { label: 'Ready', cls: 'green' },
  started: { label: 'Started', cls: '' },
  archived: { label: 'Archived', cls: '' },
});

/** The readiness checks a feature is held against (the server's value). */
export const READY_CHECKS = 6;

/** Run statuses that count as live: the list the server waits for (src/core/drain.mjs DRAIN_ACTIVE_STATUSES). */
export const RUN_LIVE = LIVE;

/** "Ready N of 6", or "—" when the summary carries no numeric `ready`. */
export const readyText = (summary) => (summary && typeof summary.ready === 'number' && Number.isFinite(summary.ready)
  ? `Ready ${summary.ready} of ${READY_CHECKS}` : '—');

/** Said after "a run is in progress": the page has remembered the answer, so the next press starts. */
export const START_AGAIN_TEXT = ' Press Start again to start another.';

/** The first start whose run is live, else null. */
export const liveStart = (starts) => (Array.isArray(starts)
  ? starts.find((s) => s && s.run && RUN_LIVE.includes(s.run.status)) || null : null);
