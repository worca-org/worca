import { LIVE } from '../../../src/shared/run-status.mjs';

export const STATE = Object.freeze({
  looking: { label: 'Looking', cls: 'running' },
  thinking: { label: 'Thinking', cls: 'running' },
  your_turn: { label: 'Your turn', cls: 'amber' },
  decide: { label: 'Decide', cls: 'amber' },
  ready: { label: 'Ready', cls: 'green' },
  started: { label: 'Started', cls: '' },
  archived: { label: 'Archived', cls: '' },
});

export const READY_CHECKS = 6;

export const RUN_LIVE = LIVE;

export const readyText = (summary) => (summary && typeof summary.ready === 'number' && Number.isFinite(summary.ready)
  ? `Ready ${summary.ready} of ${READY_CHECKS}` : '—');

export const START_AGAIN_TEXT = ' Press Start again to start another.';

export const liveStart = (starts) => (Array.isArray(starts)
  ? starts.find((s) => s && s.run && RUN_LIVE.includes(s.run.status)) || null : null);
