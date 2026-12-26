import { fmtAuxCalls, floorText } from '../../src/shared/cost/breakdown.mjs';

const awayLine = (b) => (b && Array.isArray(b.lines) ? b.lines.find((l) => l.kind === 'away') : null) || null;
const floorValue = (floorUsd, fmtUsd) => (floorUsd == null ? 'not priced' : floorText(floorUsd, fmtUsd));

export function costSummaryText(b, fmtUsd) {
  const away = awayLine(b);
  return away && away.calls > 0 ? `incl. ${fmtUsd(away.usd)} Away mode` : '';
}

export function awayTotalText(b, fmtUsd) {
  const away = awayLine(b);
  if (!away) return '';
  if (away.calls > 0) return fmtUsd(away.usd);
  const floor = floorText(away.floorUsd, fmtUsd);
  return floor ? `${floor} · not in total` : '';
}

export function costBreakdownEl(doc, b, { fmtUsd, agentsUnknown = false }) {
  const box = doc.createElement('div');
  box.className = 'cost-bd';
  const row = (cls, kind, label, value, note) => {
    const r = doc.createElement('div');
    r.className = `cost-bd-row${cls ? ` ${cls}` : ''}`;
    r.dataset.kind = kind;
    const l = doc.createElement('span'); l.className = 'cost-bd-l'; l.textContent = label;
    const v = doc.createElement('span'); v.className = 'cost-bd-v'; v.textContent = value;
    r.append(l, v);
    if (note) { const n = doc.createElement('span'); n.className = 'cost-bd-n'; n.textContent = note; r.appendChild(n); }
    box.appendChild(r);
  };
  row('', 'agents', 'Agents', agentsUnknown ? 'cost unknown' : fmtUsd(b.agents), '');
  for (const l of b.lines) {
    if (!(l.calls > 0 || l.usd > 0)) continue;
    if (l.kind === 'session') row('', l.kind, l.label, agentsUnknown ? '—' : fmtUsd(l.usd), `${fmtAuxCalls(l.kind, l.calls)} · main agent's own share`);
    else row('', l.kind, l.label, fmtUsd(l.usd), fmtAuxCalls(l.kind, l.calls));
  }
  const hr = doc.createElement('hr');
  hr.className = 'cost-bd-hr';
  box.appendChild(hr);
  row('cost-bd-total', 'total', agentsUnknown ? "Total (worca's own calls)" : 'Total', fmtUsd(b.total), '');
  const away = awayLine(b);
  if (away && (away.stopped > 0 || away.floorUsd > 0)) {
    row('cost-bd-floor', 'stopped', 'Stopped reviews', floorValue(away.floorUsd, fmtUsd), `${fmtAuxCalls('away', away.stopped)} · not in total`);
  }
  const cut = b.cut || { turns: 0, floorUsd: null };
  if (cut.turns > 0) {
    row('cost-bd-floor', 'cut', 'Stopped agent turns', floorValue(cut.floorUsd, fmtUsd), `${cut.turns} turn${cut.turns === 1 ? '' : 's'} · not in total`);
  }
  return box;
}
