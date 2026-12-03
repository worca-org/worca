// ui/public/shape/stop-lead.mjs — the one lead holder the stop cards read for their wording: plain only once a
// plain-register lead is known (the Overview card's rule: no lead or a failed read is technical). The boot read and
// the feature page's own lead read both land here, and a change of wording repaints the open stops once.
import { overviewLeadOf } from './overview-card.mjs';

/** @returns {{plain(): boolean, set(r: {plain: boolean, lead?: string|null}): void, refresh(): Promise<void>}} */
export function createStopLead({ load = overviewLeadOf, onChange = () => {} } = {}) {
  let plain = false;
  const set = (r) => {
    const next = !!(r && r.plain === true);
    if (next === plain) return;
    plain = next;
    onChange();
  };
  return {
    plain: () => plain,
    set,
    refresh: () => Promise.resolve().then(() => load()).then(set, () => {}),
  };
}
