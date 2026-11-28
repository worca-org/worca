// The stat tiles: a row of `div.rd-stats > div > b + span`, the value above its label. Shared by the run page
// (ui/public/app.js, through glanceTiles) and the feature page's Overview card (ui/public/shape/overview-card.mjs).
// Pure DOM over the given `doc`, no globals and no work at import; the run page passes its own formatters.
import { renderCountsNode } from './folder-changes.mjs';
import { showAgentTime } from '../../src/shared/run-elapsed.mjs';

const AGENT_TIP = 'Total time of all agents, parallel work added up';

/** tiles: [{ value: string | Node, label, cls?, title?, href? }] -> div.rd-stats, or null when there is none. */
export function statTiles(doc, tiles) {
  if (!tiles.length) return null;
  const row = doc.createElement('div');
  row.className = 'rd-stats';
  for (const { value, label, cls, title, href } of tiles) {
    const t = doc.createElement('div');
    const b = doc.createElement('b');
    if (cls) b.className = cls;
    if (typeof value === 'string') b.textContent = value; else b.appendChild(value);
    const sm = doc.createElement('span');
    sm.textContent = label;
    if (href) {
      // The tile opens the diff, like the Overview's "Open the diff" (audit F-22).
      const a = doc.createElement('a');
      a.className = 'rd-stat-link';
      a.href = href;
      a.appendChild(b);
      t.append(a, sm);
    } else {
      t.append(b, sm);
    }
    if (title) t.title = title;
    row.append(t);
  }
  row.dataset.n = String(row.childElementCount);
  return row;
}

/** The run page's tiles: time, agent time, cost, then the files changed. fmt = { duration, usd, fileCounts }. */
export function glanceTiles(doc, { summary = null, liveFiles = null, activeMs = null, agentMs = null, cost = null, costNote = '', ticking = false, changes = null, diffHref = '' } = {}, fmt) {
  const specs = [];
  if (activeMs != null) specs.push({ value: fmt.duration(activeMs) || '0s', label: 'time', cls: ticking ? 'run-time' : '' });
  // Agent time: the summed step time, only when parallel work made it larger than the run time.
  if (activeMs != null && showAgentTime(agentMs, activeMs, fmt.duration)) {
    specs.push({ value: fmt.duration(agentMs), label: 'agent time', cls: ticking ? 'run-agent-time' : '', title: AGENT_TIP });
  }
  if (cost != null) specs.push({ value: fmt.usd(cost), label: costNote || 'cost' });
  if (changes) specs.push({ value: renderCountsNode(doc, changes), label: 'files changed', cls: 'fc-tile' });
  else if (summary) {
    const files = (summary.filesNew || 0) + (summary.filesChanged || 0);
    specs.push({
      value: fmt.fileCounts(doc, { added: summary.linesAdded || 0, removed: summary.linesRemoved || 0 }),
      label: `${files} file${files === 1 ? '' : 's'} changed`,
      href: diffHref,
    });
  } else if (liveFiles != null) {
    specs.push({ value: String(liveFiles), label: `file${liveFiles === 1 ? '' : 's'} changed` });
  }
  return statTiles(doc, specs);
}
