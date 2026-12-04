// src/shared/shape/landing.mjs — Shaper s5: where "Ask for changes" lands (runs spec §3.6). Pure: the server
// mints the changes card from it and the tests assert it directly. A plain run's landing is src/shared/run-landing.mjs
// (plan 08, 08-3); this file keeps the feature's.
import { isMerged, roundHead, round, runLanding } from '../run-landing.mjs';

export { isMerged, roundHead };
const NOT_STARTED = new Set(['planned', 'missed']);
const HALTED = new Set(['stopped', 'error', 'failed', 'paused']);   // features.mjs HALTS

/**
 * @param {{run?: {pipelineId: string, title: string, label?: string, finished?: boolean, branch: object|null, pr: object|null, rounds?: number}|null,
 *   feature?: {id: string, title: string, base: string|null, shipPr: object|null,
 *     slices: Array<{index: number, state: string, pipelineId: string|null, title: string, branch: object|null, pr: object|null, rounds?: number}>}|null}} facts
 * @returns {{kind: 'round'|'next-plan'|'extra-run'|'follow-up', title: string, start: string, target: object}|null}
 */
export function landingFor({ run = null, feature = null } = {}) {
  if (feature) {
    const all = feature.slices || [];
    const n = all.length;                                         // numbering counts every row, canceled ones too
    const slices = all.filter((s) => s.state !== 'canceled');
    const last = slices[slices.length - 1] || null;
    if (!last) return null;
    if (slices.some((s) => HALTED.has(s.state))) return null;     // resume or re-plan first (the card's own buttons, s3)
    const allDone = slices.every((s) => s.state === 'done');
    if (allDone && (isMerged(feature.shipPr) || isMerged(last.pr))) {
      return { kind: 'follow-up', title: `Follow-up to ${feature.title} · Run ${n + 1} from ${feature.base || 'the base'}, own PR`,
        start: `Start Run ${n + 1}`, target: { featureId: feature.id, sourceBranch: feature.base || null, index: n + 1 } };
    }
    const next = slices.find((s) => NOT_STARTED.has(s.state));
    if (next) {
      return { kind: 'next-plan', title: `Changes to ${feature.title} · into Run ${next.index}'s plan`,
        start: `Add to Run ${next.index}'s plan`, target: { featureId: feature.id, index: next.index } };
    }
    // 07-3 C14: a last run whose branch was dropped as unchanged has no branch to take a round (the name may be gone or
    // reused by a newer run): one more run after it, which chains from the feature's latest work. A run that worked on
    // its source branch keeps its rounds there (runLanding's rule).
    const dropped = !!(last.branch && last.branch.branchDeleted && !last.branch.sameAsSource);
    if (!allDone || dropped) {
      const going = [...slices].reverse().find((s) => s.state !== 'done') || last;
      return { kind: 'extra-run', title: `Changes to ${feature.title} · as Run ${n + 1} after Run ${going.index}`,
        start: `Add Run ${n + 1}`, target: { featureId: feature.id, index: n + 1 } };
    }
    return round({ origin: last, label: `Run ${last.index}`, rounds: last.rounds, pr: last.pr, before: !feature.shipPr });
  }
  return runLanding(run);
}
