import { flagOn } from './flags.mjs';
import { teamCapPauseWords, POLICY_PAUSE_REASONS } from './team-policy-view.mjs';
import { rowsToCsv } from '../../src/shared/csv.mjs';
import { fmtUsd, fmtUsd4, fmtDuration, clockTime } from '../../src/shared/format.mjs';
import { h, svg as s } from './dom.mjs';

export const BUDGET_WARN_AT = 0.8;

const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const DEFAULT_FMT = {
  usd: (n) => fmtUsd(n, { empty: '$0.00' }),
  usd4: (n) => fmtUsd4(n || 0),
  duration: (ms) => fmtDuration(ms, { empty: '0s', round: 'floor' }),
  hours: (h) => {
    const v = Math.round(((h || 0) + Number.EPSILON) * 10) / 10;
    return `${v.toLocaleString('en-US', { maximumFractionDigits: 1 })} h`;
  },
  estTitle: (n) => `Estimated cost ${fmtUsd4(n || 0)}. Claude Code client-side estimate (total_cost_usd), not authoritative billing`,
};

const icon = (doc, d) => s(doc, 'svg', { class: 'stat-ico', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
  'stroke-width': 1.9, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, s(doc, 'path', { d }));

const ICONS = {
  spent: 'M12 4v16M16 6.8c-.8-1-2.2-1.6-4-1.6-2.2 0-3.8 1-3.8 2.7 0 3.6 7.8 1.7 7.8 5.4 0 1.7-1.7 2.9-4 2.9-1.9 0-3.4-.7-4.2-1.8',
  pipeline: 'M12 3.2 20.5 8 12 12.8 3.5 8 12 3.2ZM3.5 12l8.5 4.8 8.5-4.8M3.5 16l8.5 4.8 8.5-4.8',
  ask: 'M12 19.6l-3.2-2.8H6.4A3.4 3.4 0 0 1 3 13.4V7.8a3.4 3.4 0 0 1 3.4-3.4h11.2A3.4 3.4 0 0 1 21 7.8v5.6a3.4 3.4 0 0 1-3.4 3.4h-2.4L12 19.6Z',
  time: 'M12 8v4l3 2M12 20a8 8 0 1 1 0-16 8 8 0 0 1 0 16Z',
  finished: 'M20 7 9 18l-5-5',
  saved: 'M9.6 4.6h3.8 M9.9 4.6c.3-1.5 2.9-1.5 3.2 0 M9.6 4.6C7.8 6.2 6.8 7.8 6.8 9.4c0 1.6.6 2.9 1.4 3.8h6.6c.8-.9 1.4-2.2 1.4-3.8 0-1.6-1-3.2-2.8-4.8 M8.2 13.2c-.5 0-1 .2-1.3.6L3 17.6 M7 21l1.6-1.4c.3-.4.8-.6 1.4-.6h4c1.1 0 2.1-.4 2.8-1.2l4.6-4.4a2 2 0 0 0-2.75-2.91L14.8 13.2 M2 16.6l6 6',
  requirements: 'M8 4h8l3 3v13H5V4h3M9 11h6M9 15h4M9 4v2h6V4',
  prs: 'M6 8.6v6.8M18 15.4V11a4 4 0 0 0-4-4h-2M6 3.4a2.6 2.6 0 1 1 0 5.2 2.6 2.6 0 0 1 0-5.2ZM6 15.4a2.6 2.6 0 1 1 0 5.2 2.6 2.6 0 0 1 0-5.2ZM18 15.4a2.6 2.6 0 1 1 0 5.2 2.6 2.6 0 0 1 0-5.2Z',
};

export function fmtResetAt(ms) {
  const d = new Date(ms);
  return `${WD[d.getDay()]} ${MO[d.getMonth()]} ${d.getDate()}, ${clockTime(ms)}`;
}

function fmtIn(ms) {
  const days = Math.floor(ms / 86400000);
  const hours = Math.floor((ms % 86400000) / 3600000);
  return days > 0 ? `${days}d ${hours}h` : `${hours}h ${Math.floor((ms % 3600000) / 60000)}m`;
}

export const periodWord = (b) => (b && b.resetPeriod === 'weekly' ? 'week' : 'month');

function deltaChip(doc, cur, prevVal, range) {
  if (range === 'all' || prevVal == null || !(prevVal > 0)) return null;
  const pct = Math.round(((cur - prevVal) / prevVal) * 100);
  const chip = h(doc, 'span', 'stat-delta', `${pct >= 0 ? '↑' : '↓'} ${Math.abs(pct)}%`);
  chip.title = range === 'today' ? 'vs yesterday' : range === 'week' ? 'vs previous week'
    : range === 'lastMonth' ? 'vs the month before' : range === 'custom' ? 'vs the previous period' : 'vs previous month';
  return chip;
}

export function savedMultChip(doc, saved, spent) {
  if (!(saved > 0) || !(spent > 0)) return null;
  const ratio = saved / spent;
  const tenth = Math.round(ratio * 10) / 10;
  const text = tenth >= 10 ? Math.round(ratio).toLocaleString('en-US') : tenth.toFixed(1);
  const chip = h(doc, 'span', 'stat-mult', `${text}× spend`);
  chip.title = 'Saved ÷ spent in this period';
  return chip;
}

const SUB_NUM_RE = /\$[\d,.]+|\d+[a-z]+(?: \d+[a-z]+)*|\d+/g;
function subEl(doc, str) {
  const el = h(doc, 'small', 'stat-sub');
  let last = 0;
  for (const m of str.matchAll(SUB_NUM_RE)) {
    if (m.index > last) el.appendChild(doc.createTextNode(str.slice(last, m.index)));
    el.appendChild(h(doc, 'b', null, m[0]));
    last = m.index + m[0].length;
  }
  if (last < str.length) el.appendChild(doc.createTextNode(str.slice(last)));
  return el;
}

function tile(doc, { iconD, label, href, chip, valueNodes, meter, sub, title }) {
  const card = h(doc, 'section', 'card stat-tile');
  if (title) card.title = title;
  const lab = h(doc, 'div', 'stat-label');
  lab.appendChild(icon(doc, iconD));
  if (href) {
    const a = h(doc, 'a', 'stat-link', label);
    a.href = href;
    lab.appendChild(a);
  } else lab.appendChild(h(doc, 'span', null, label));
  if (chip) lab.appendChild(chip);
  card.appendChild(lab);
  const value = h(doc, 'div', 'stat-value');
  for (const n of valueNodes) value.appendChild(n);
  card.appendChild(value);
  if (meter) card.appendChild(meter);
  if (sub) card.appendChild(subEl(doc, sub));
  return card;
}

function meterEl(doc, cls, pct) {
  const m = h(doc, 'span', cls);
  const fill = h(doc, 'span', `${cls}-fill`);
  fill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
  m.appendChild(fill);
  return m;
}

export function renderKpiRow(model, { doc = globalThis.document, fmt = DEFAULT_FMT, requirementsEnabled } = {}) {
  const reqOn = requirementsEnabled ?? flagOn('requirements', doc);
  const { totals, prev, budget, range } = model;
  const row = h(doc, 'div', 'stat-row');

  const limit = budget ? budget.totalLimitUsd : null;
  const windowRange = budget && budget.resetPeriod === 'weekly' ? 'week' : 'month';
  const limitInRange = limit != null && range === windowRange && !model.filtered;
  const spentMeter = limitInRange
    ? (() => {
        const m = meterEl(doc, 'stat-meter', (totals.spentUsd / limit) * 100);
        m.setAttribute('role', 'img');
        m.setAttribute('aria-label', `${Math.round((totals.spentUsd / limit) * 100)}% of total limit used`);
        return m;
      })()
    : null;
  row.appendChild(tile(doc, {
    iconD: ICONS.spent, label: 'Spent',
    chip: prev ? deltaChip(doc, totals.spentUsd, prev.spentUsd, range) : null,
    valueNodes: [doc.createTextNode(fmt.usd(totals.spentUsd))],
    meter: spentMeter,
    sub: model.filtered ? 'Filtered' : limit == null
      ? 'No total limit set'
      : limitInRange
        ? `of ${fmt.usd(limit)} · resets in ${fmtIn(budget.msUntilReset)}`
        : `this ${windowRange}: ${fmt.usd(budget.windowSpendUsd)} of ${fmt.usd(limit)}`,
    title: fmt.estTitle(totals.spentUsd),
  }));

  const fmtHours = fmt.hours || DEFAULT_FMT.hours;
  const saved = Number(totals.savedUsd || 0);
  const savedTile = tile(doc, {
    iconD: ICONS.saved, label: 'Saved',
    chip: null,
    valueNodes: [doc.createTextNode(`${saved < 0 ? '−' : ''}${fmt.usd(Math.abs(saved))}`)],
    sub: `≈ ${fmtHours(totals.humanHours)} of human work`,
  });
  savedTile.querySelector('.stat-value').classList.toggle('is-neg', saved < 0);
  savedTile.querySelector('.stat-value').classList.toggle('is-pos', saved > 0);
  const mult = savedMultChip(doc, saved, totals.spentUsd);
  if (mult) savedTile.querySelector('.stat-label').appendChild(mult);
  row.appendChild(savedTile);

  const pipeSpend = totals.pipelineSpendUsd ?? totals.spentUsd;
  row.appendChild(tile(doc, {
    iconD: ICONS.pipeline, label: 'Pipeline spend',
    chip: prev ? deltaChip(doc, pipeSpend, prev.pipelineSpendUsd, range) : null,
    valueNodes: [doc.createTextNode(fmt.usd(pipeSpend))],
    sub: totals.spentUsd > 0
      ? `${Math.round((pipeSpend / totals.spentUsd) * 100)}% of spend`
      : 'no spend in this period',
    title: fmt.estTitle(pipeSpend),
  }));

  const ask = totals.ask || { spendUsd: 0, sessions: 0, turns: 0 };
  const chatTile = tile(doc, {
    iconD: ICONS.ask, label: 'Chat',
    chip: prev ? deltaChip(doc, ask.spendUsd, prev.ask?.spendUsd, range) : null,
    valueNodes: [doc.createTextNode(fmt.usd(ask.spendUsd))],
    sub: ask.sessions > 0
      ? `${ask.sessions} session${ask.sessions === 1 ? '' : 's'} · ${fmt.usd(ask.spendUsd / ask.sessions)}/session · ${ask.turns} turn${ask.turns === 1 ? '' : 's'}`
      : 'no sessions in this period',
    title: fmt.estTitle(ask.spendUsd),
  });
  const naming = model.utility?.naming;
  if (naming && naming.usd > 0) {
    const cents = naming.usd < 0.01 ? naming.usd.toFixed(4) : naming.usd.toFixed(2);
    chatTile.appendChild(subEl(doc, `Naming $${cents} · ${naming.count} suggestion${naming.count === 1 ? '' : 's'}`));
  }
  row.appendChild(chatTile);

  if (reqOn && totals.requirements) {
    const rq = totals.requirements;
    row.appendChild(tile(doc, {
      iconD: ICONS.requirements, label: 'Requirements', href: '#requirements',
      chip: prev?.requirements ? deltaChip(doc, rq.spendUsd, prev.requirements.spendUsd, range) : null,
      valueNodes: [doc.createTextNode(fmt.usd(rq.spendUsd))],
      sub: `${rq.features} feature${rq.features === 1 ? '' : 's'}`,
      title: fmt.estTitle(rq.spendUsd),
    }));
  }

  row.appendChild(tile(doc, {
    iconD: ICONS.time, label: 'Time worked',
    chip: prev ? deltaChip(doc, totals.workedMs, prev.workedMs, range) : null,
    valueNodes: [doc.createTextNode(fmt.duration(totals.workedMs))],
    sub: `across ${totals.runs} run${totals.runs === 1 ? '' : 's'}`,
  }));

  const finVal = [doc.createTextNode(`${totals.finished} `), h(doc, 'span', 'stat-frac', `/ ${totals.runs}`)];
  const bits = [];
  if (totals.stopped) bits.push(`${totals.stopped} stopped`);
  if (totals.failed) bits.push(`${totals.failed} failed`);
  if (totals.paused) bits.push(`${totals.paused} paused`);
  if (totals.running) bits.push(`${totals.running} running now`);
  row.appendChild(tile(doc, {
    iconD: ICONS.finished, label: 'Pipelines finished',
    chip: prev ? deltaChip(doc, totals.finished, prev.finished, range) : null,
    valueNodes: finVal,
    sub: bits.length ? bits.join(' · ') : 'no stopped or failed runs',
  }));

  row.appendChild(tile(doc, {
    iconD: ICONS.prs, label: 'PRs merged',
    chip: prev ? deltaChip(doc, totals.prsMerged, prev.prsMerged, range) : null,
    valueNodes: [doc.createTextNode(`${totals.prsMerged} `), h(doc, 'span', 'stat-frac', `/ ${totals.prsOpened}`)],
    sub: 'opened in this period',
  }));

  return row;
}

export function windowSaved(b) {
  return typeof b.windowSavedUsd === 'number' && Number.isFinite(b.windowSavedUsd)
    ? b.windowSavedUsd : null;
}

export const signedUsd = (fmt, n) => `${n < 0 ? '−' : ''}${fmt.usd(Math.abs(n))}`;

export const SAVED_NOTE = 'Saved = estimated human hours × your rate − spent';

export function renderBudgetReadout(budget, { doc = globalThis.document, fmt = DEFAULT_FMT } = {}) {
  const b = budget || {};
  const wrap = h(doc, 'div', 'budget-readout');
  if (b.totalLimitUsd != null) {
    wrap.appendChild(meterEl(doc, 'spend-ind-meter',
      b.blocked ? 100 : (b.windowSpendUsd / b.totalLimitUsd) * 100));
  }
  const line = h(doc, 'div', 'budget-readout-line');
  line.appendChild(doc.createTextNode('Spent '));
  line.appendChild(h(doc, 'b', 'mono', fmt.usd(b.windowSpendUsd)));
  if (b.totalLimitUsd != null) {
    line.appendChild(doc.createTextNode(' of '));
    line.appendChild(h(doc, 'b', 'mono', fmt.usd(b.totalLimitUsd)));
  }
  line.appendChild(doc.createTextNode(
    ` this ${periodWord(b)} · resets in ${fmtIn(b.msUntilReset)} (${fmtResetAt(b.windowEndMs)})`));
  wrap.appendChild(line);
  return wrap;
}

export function costPauseWords(rec, { budget = null, fmt = DEFAULT_FMT } = {}) {
  const r = rec || {};
  if (POLICY_PAUSE_REASONS.includes(r.pauseReason)) return teamCapPauseWords(r, { budget });
  const b = budget || {};
  if (r.pauseReason === 'cost_total') {
    return { title: 'Total budget reached',
      text: `Estimated spend is ${fmt.usd(b.windowSpendUsd || 0)} of the ${fmt.usd(b.totalLimitUsd || 0)} total limit this ${periodWord(b)}. `
        + `Resumes are blocked until the budget resets ${fmtResetAt(b.windowEndMs)}, or until you raise the total limit in Settings.` };
  }
  return { title: 'Pipeline cost limit reached',
    text: `This pipeline's estimated cost hit ${fmt.usd(r.totalCostUsd || 0)} of its ${fmt.usd(b.pipelineLimitUsd || 0)} limit. `
      + 'Raise or clear the limit in Settings, or continue without a cap.' };
}

const CW = 560, CH = 240, L = 44, R = 12, T = 18, B = 26;
const PW = CW - L - R, PH = CH - T - B;

export function niceScale(maxVal, integer = false) {
  const m = maxVal > 0 ? maxVal : 1;
  const raw = m / 3;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const ladder = integer ? [1, 2, 5, 10] : [1, 2, 2.5, 5, 10];
  let step = ladder.map((k) => k * pow).find((k) => k >= raw) || pow * 10;
  if (integer) step = Math.max(1, Math.round(step));
  return { step, top: Math.ceil(m / step) * step };
}

export function roundedTopBar(x, y, w, hgt, r = 4) {
  const rr = Math.max(0, Math.min(r, hgt / 2, w / 2));
  return `M${x},${y + hgt} L${x},${y + rr} Q${x},${y} ${x + rr},${y} L${x + w - rr},${y} ` +
    `Q${x + w},${y} ${x + w},${y + rr} L${x + w},${y + hgt} Z`;
}

function bucketLabel(ms, bucket) {
  const d = new Date(ms);
  if (bucket === 'month') return MO[d.getMonth()];
  if (bucket === 'hour') return `${String(d.getHours()).padStart(2, '0')}:00`;
  return d.getDay() === 1 || d.getDate() === 1 ? `${WD[d.getDay()]} ${d.getDate()}` : String(d.getDate());
}

function tipDate(ms, bucket) {
  const d = new Date(ms);
  if (bucket === 'hour') {
    return `${WD[d.getDay()]} ${MO[d.getMonth()]} ${d.getDate()}, ${String(d.getHours()).padStart(2, '0')}:00`;
  }
  return bucket === 'month'
    ? `${MO[d.getMonth()]} ${d.getFullYear()}`
    : `${WD[d.getDay()]} ${MO[d.getMonth()]} ${d.getDate()}`;
}

function compactUsd(fmt, v) {
  if (v >= 1000) return `$${(v / 1000).toFixed(1)}k`;
  if (v >= 10) return `$${Math.round(v)}`;
  return fmt.usd(v);
}

export { tile as statTile, deltaChip as statDeltaChip, ICONS as STAT_ICONS, bucketLabel, tipDate, compactUsd };

function chartScaffold(doc, spec, { yMax, yFmt, ariaLabel, srHead, srRow, tip, drawBucket, integerScale = false }) {
  const { series, bucket } = spec;
  const fig = h(doc, 'figure', 'chart-fig');
  const svg = s(doc, 'svg', { class: 'chart-svg', viewBox: `0 0 ${CW} ${CH}`, 'aria-label': ariaLabel });
  const { step, top } = niceScale(yMax, integerScale);
  const yOf = (v) => T + PH - (v / top) * PH;
  for (let v = 0; v <= top + 1e-9; v += step) {
    const y = yOf(v);
    svg.appendChild(s(doc, 'line', { x1: L, y1: y, x2: CW - R, y2: y,
      stroke: v === 0 ? 'var(--line-2)' : 'var(--line)', 'stroke-width': 1 }));
    const t = s(doc, 'text', { class: 'ch-ytick', x: L - 6, y: y + 3.5,
      'text-anchor': 'end', 'font-size': 11, fill: 'var(--ink-3)' });
    t.textContent = yFmt(v);
    svg.appendChild(t);
  }
  const bandW = PW / series.length;
  const labelEvery = series.length <= 10 ? 1 : Math.ceil(series.length / 8);
  series.forEach((pt, i) => {
    const bx = L + i * bandW;
    const isCurrent = pt.bucketStartMs === spec.currentBucketStartMs;
    drawBucket({ svg, pt, i, bx, bandW, yOf, isCurrent });
    if (i % labelEvery === 0 || i === series.length - 1) {
      const t = s(doc, 'text', { x: bx + bandW / 2, y: CH - 8, 'text-anchor': 'middle',
        'font-size': 11, fill: 'var(--ink-3)' });
      t.textContent = bucketLabel(pt.bucketStartMs, bucket);
      svg.appendChild(t);
    }
    const hit = s(doc, 'rect', { class: 'ch-hit', x: bx, y: T, width: bandW, height: PH,
      tabindex: 0, role: 'img', 'aria-label': tip(pt).replace(/\n/g, ', ') });
    hit.dataset.tip = `${tipDate(pt.bucketStartMs, bucket)}\n${tip(pt)}`;
    svg.appendChild(hit);
  });
  fig.appendChild(svg);
  const table = h(doc, 'table', 'sr-only');
  const cap = h(doc, 'caption', null, `${ariaLabel}`);
  table.appendChild(cap);
  const thead = h(doc, 'thead');
  const hr = h(doc, 'tr');
  for (const c of srHead) hr.appendChild(h(doc, 'th', null, c));
  thead.appendChild(hr);
  table.appendChild(thead);
  const tbody = h(doc, 'tbody');
  for (const pt of series) {
    const tr = h(doc, 'tr');
    for (const c of srRow(pt)) tr.appendChild(h(doc, 'td', null, c));
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  fig.appendChild(table);
  return fig;
}

function chartCard(doc, title, rangeLabel) {
  const card = h(doc, 'section', 'card chart-card');
  const head = h(doc, 'div', 'card-head');
  head.appendChild(h(doc, 'h2', null, title));
  if (rangeLabel) head.appendChild(h(doc, 'small', 'hint', rangeLabel));
  card.appendChild(head);
  return card;
}

const unitWord = (bucket) => (bucket === 'month' ? 'month' : bucket === 'hour' ? 'hour' : 'day');

export function renderSpendChart(spec, { doc = globalThis.document, fmt = DEFAULT_FMT } = {}) {
  const card = chartCard(doc, `Spend per ${unitWord(spec.bucket)}`, spec.rangeLabel);
  const total = spec.series.reduce((a, p) => a + (p.spentUsd || 0), 0);
  const fig = chartScaffold(doc, spec, {
    yMax: Math.max(...spec.series.map((p) => p.spentUsd || 0), 0),
    yFmt: (v) => compactUsd(fmt, v),
    ariaLabel: `Spend per ${unitWord(spec.bucket)}, ${spec.rangeLabel}, total ${fmt.usd(total)}`,
    srHead: ['Bucket', 'Spend'],
    srRow: (pt) => [tipDate(pt.bucketStartMs, spec.bucket), fmt.usd(pt.spentUsd || 0)],
    tip: (pt) => fmt.usd(pt.spentUsd || 0),
    drawBucket: ({ svg, pt, bx, bandW, yOf }) => {
      const v = pt.spentUsd || 0;
      if (v <= 0) return;
      const w = Math.min(24, bandW - 4);
      const x = bx + (bandW - w) / 2;
      const y = yOf(v);
      svg.appendChild(s(doc, 'path', { d: roundedTopBar(x, y, w, T + PH - y),
        fill: 'var(--blue)' }));
    },
  });
  const legend = h(doc, 'div', 'chart-legend');
  const item = h(doc, 'span', 'lg-item');
  const sw = h(doc, 'span', 'lg-swatch');
  sw.style.background = 'var(--blue)';
  item.append(sw, doc.createTextNode('Spend '), h(doc, 'b', '', fmt.usd(total)));
  legend.appendChild(item);
  card.appendChild(legend);
  card.appendChild(fig);
  return card;
}

const OUTCOMES = [
  { key: 'finished', label: 'Finished', color: 'var(--green-ink)' },
  { key: 'stopped', label: 'Stopped', color: 'var(--amber)' },
  { key: 'failed', label: 'Failed', color: 'var(--red-ink)' },
];

export function renderRunsChart(spec, { doc = globalThis.document, fmt = DEFAULT_FMT } = {}) {
  const card = chartCard(doc, `Runs per ${unitWord(spec.bucket)}`, spec.rangeLabel);
  const sums = Object.fromEntries(OUTCOMES.map((o) => [o.key,
    spec.series.reduce((a, p) => a + (p[o.key] || 0), 0)]));
  const legend = h(doc, 'div', 'chart-legend');
  for (const o of OUTCOMES) {
    const item = h(doc, 'span', 'lg-item');
    const sw = h(doc, 'span', 'lg-swatch');
    sw.style.background = o.color;
    item.appendChild(sw);
    item.appendChild(doc.createTextNode(`${o.label} `));
    item.appendChild(h(doc, 'b', null, String(sums[o.key])));
    legend.appendChild(item);
  }
  card.appendChild(legend);
  const totalRuns = sums.finished + sums.stopped + sums.failed;
  const fig = chartScaffold(doc, spec, {
    yMax: Math.max(...spec.series.map((p) => (p.finished || 0) + (p.stopped || 0) + (p.failed || 0)), 0),
    integerScale: true,
    yFmt: (v) => String(Math.round(v)),
    ariaLabel: `Runs per ${unitWord(spec.bucket)} by outcome, ${spec.rangeLabel}, ${totalRuns} runs`,
    srHead: ['Bucket', 'Finished', 'Stopped', 'Failed'],
    srRow: (pt) => [tipDate(pt.bucketStartMs, spec.bucket),
      String(pt.finished || 0), String(pt.stopped || 0), String(pt.failed || 0)],
    tip: (pt) => `${pt.finished || 0} finished\n${pt.stopped || 0} stopped\n${pt.failed || 0} failed`,
    drawBucket: ({ svg, pt, bx, bandW, yOf, isCurrent }) => {
      if (isCurrent) {
        svg.appendChild(s(doc, 'rect', { class: 'ch-currentband', x: bx, y: T,
          width: bandW, height: PH, fill: 'var(--field)' }));
      }
      const stack = OUTCOMES.map((o) => ({ ...o, v: pt[o.key] || 0 })).filter((o) => o.v > 0);
      if (!stack.length) return;
      const w = Math.min(24, bandW - 4);
      const x = bx + (bandW - w) / 2;
      let yCursor = T + PH;
      stack.forEach((segSpec, idx) => {
        const hPx = T + PH - yOf(segSpec.v);
        const isTop = idx === stack.length - 1;
        const gap = isTop ? 0 : 2;
        const y = yCursor - hPx;
        if (isTop) {
          const p = s(doc, 'path', { class: 'ch-seg',
            d: roundedTopBar(x, y, w, hPx), fill: segSpec.color });
          svg.appendChild(p);
        } else {
          svg.appendChild(s(doc, 'rect', { class: 'ch-seg', x, y: y + gap,
            width: w, height: Math.max(0, hPx - gap), fill: segSpec.color }));
        }
        yCursor = y;
      });
    },
  });
  card.appendChild(fig);
  return card;
}

const SLOT_NAMES = { anthropic: 'Anthropic', openai: 'OpenAI', openrouter: 'OpenRouter', copilot: 'Copilot', local: 'Local' };
const labelCells = (tr, heads) => { tr.cells[0].classList.add('table-main'); for (let i = 1; i < tr.cells.length; i++) tr.cells[i].dataset.label = heads[i]; };

const compactCount = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n));

export function renderPeopleCard(byPerson, rangeLabel, { doc = globalThis.document, fmt = DEFAULT_FMT } = {}) {
  const card = chartCard(doc, 'By person', rangeLabel);
  card.classList.add('people-card');
  if (byPerson?.error) {
    card.appendChild(h(doc, 'p', 'hint err', `The credential broker didn't answer: ${byPerson.error}`));
    return card;
  }
  const people = byPerson?.people || [];
  if (!people.length) {
    card.appendChild(h(doc, 'p', 'chart-empty hint', 'No model calls in this period.'));
    return card;
  }
  const top = Math.max(...people.map((p) => p.usd), 0);
  const total = people.reduce((a, p) => a + p.usd, 0);
  const table = h(doc, 'table', 'table people-table');
  const head = h(doc, 'tr', null);
  const heads = ['Person', 'Spend', 'Requests', 'Tokens in / out', 'Providers'];
  for (const t of heads) head.appendChild(h(doc, 'th', null, t));
  const thead = h(doc, 'thead', null); thead.appendChild(head); table.appendChild(thead);
  const tbody = h(doc, 'tbody', null);
  for (const p of people) {
    const tr = h(doc, 'tr', null);
    tr.appendChild(h(doc, 'td', 'people-name', p.person === 'local' ? 'No signed-in person' : p.person));
    const spend = h(doc, 'td', 'people-spend');
    const bar = h(doc, 'span', 'people-bar');
    const fill = h(doc, 'span', 'people-bar-fill');
    fill.style.width = `${top > 0 ? Math.max(2, Math.round((p.usd / top) * 100)) : 0}%`;
    bar.appendChild(fill);
    spend.appendChild(h(doc, 'span', 'people-usd', fmt.usd(p.usd)));
    spend.appendChild(bar);
    tr.appendChild(spend);
    tr.appendChild(h(doc, 'td', 'num', compactCount(p.requests)));
    tr.appendChild(h(doc, 'td', 'num', `${compactCount(p.inputTokens + (p.cacheReadTokens || 0))} / ${compactCount(p.outputTokens)}`));
    tr.appendChild(h(doc, 'td', 'people-slots', [...new Set(p.slots.map((s) => `${SLOT_NAMES[s.slot] || s.slot}${s.plan === 'subscription' ? ' (subscription)' : ''}`))].join(', ')));
    labelCells(tr, heads);
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  const wrap = h(doc, 'div', 'table-wrap');
  wrap.appendChild(table);
  card.appendChild(wrap);
  card.appendChild(h(doc, 'small', 'hint', `${fmt.usd(total)} in total, metered by the credential broker. Each call is charged to the person whose action caused it.`));
  return card;
}

export function statsQuery({ range, from = '', to = '', tags = [], person = '', groupBy = '', byTag = false, tagKeys = [], report = false }) {
  const q = new URLSearchParams({ range });
  if (range === 'custom') { q.set('from', from); q.set('to', to); }
  for (const t of tags) q.append('tag', t);
  if (person) q.set('person', person);
  if (groupBy) q.set('groupBy', groupBy);
  if (byTag) { q.set('byTag', '1'); for (const k of tagKeys) q.append('tagKey', k); }
  if (report) q.set('report', '1');
  return q.toString();
}

const GROUP_CSV_COLS = ['spendUsd', 'runs', 'finished', 'stopped', 'failed', 'running', 'paused', 'prsOpened', 'prsMerged'];

export function groupsToCsv(groups) {
  return rowsToCsv([groups.label, ...GROUP_CSV_COLS], groups.rows.map((r) => [
    r.label, r.spentUsd, r.runs, r.finished, r.stopped, r.failed, r.running, r.paused, r.prsOpened, r.prsMerged,
  ]));
}

export function renderGroupsCard(groups, rangeLabel, { doc = globalThis.document, fmt = DEFAULT_FMT, totalUsd = 0, totalRuns = 0 } = {}) {
  const card = chartCard(doc, `By ${groups.label}`, rangeLabel);
  card.classList.add('groups-card');
  const exp = h(doc, 'button', 'btn btn-sm stats-export', 'Export CSV');
  exp.type = 'button';
  exp.disabled = !groups.rows.length;
  card.querySelector('.card-head').appendChild(exp);
  if (!groups.rows.length) {
    card.appendChild(h(doc, 'p', 'chart-empty hint', 'Nothing spent and no runs in this period.'));
    return card;
  }
  const top = Math.max(...groups.rows.map((r) => r.spentUsd), 0);
  const table = h(doc, 'table', 'table people-table groups-table');
  const head = h(doc, 'tr', null);
  const label = groups.label === 'person' ? 'Person' : groups.label;
  const heads = [label, 'Spend', 'Share', 'Runs', 'Finished', 'Stopped', 'Failed', 'PRs merged'];
  for (const t of heads) head.appendChild(h(doc, 'th', null, t));
  const thead = h(doc, 'thead', null); thead.appendChild(head); table.appendChild(thead);
  const tbody = h(doc, 'tbody', null);
  for (const r of groups.rows) {
    const noRuns = r.kind === 'ask' || r.kind === 'requirements' || r.kind === 'design';
    const tr = h(doc, 'tr', r.kind === 'none' ? 'groups-row-none' : noRuns ? `groups-row-${r.kind}` : null);
    tr.appendChild(h(doc, 'td', 'people-name', r.label));
    const spend = h(doc, 'td', 'people-spend');
    const bar = h(doc, 'span', 'people-bar');
    const fill = h(doc, 'span', 'people-bar-fill');
    fill.style.width = `${top > 0 ? Math.max(2, Math.round((r.spentUsd / top) * 100)) : 0}%`;
    bar.appendChild(fill);
    spend.appendChild(h(doc, 'span', 'people-usd', fmt.usd(r.spentUsd)));
    spend.appendChild(bar);
    tr.appendChild(spend);
    tr.appendChild(h(doc, 'td', 'num', totalUsd > 0 ? `${Math.round((r.spentUsd / totalUsd) * 100)}%` : '—'));
    for (const c of ['runs', 'finished', 'stopped', 'failed', 'prsMerged']) {
      tr.appendChild(h(doc, 'td', 'num', noRuns ? '—' : String(r[c])));
    }
    labelCells(tr, heads);
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  const tfoot = h(doc, 'tfoot', null);
  const ft = h(doc, 'tr', null);
  ft.appendChild(h(doc, 'td', 'table-main', 'Total'));
  ft.appendChild(h(doc, 'td', 'people-usd', fmt.usd(totalUsd))).dataset.label = heads[1];
  ft.appendChild(h(doc, 'td', 'num', ''));
  ft.appendChild(h(doc, 'td', 'num', String(totalRuns))).dataset.label = heads[3];
  for (let i = 0; i < 4; i++) ft.appendChild(h(doc, 'td', 'num', ''));
  tfoot.appendChild(ft); table.appendChild(tfoot);
  const wrap = h(doc, 'div', 'table-wrap');
  wrap.appendChild(table);
  card.appendChild(wrap);
  card.appendChild(h(doc, 'small', 'hint', 'Runs are counted in the period they started; spend is counted when it happened, so a row can show spend with 0 runs.'));
  return card;
}

export function statsRangeLabel(model) {
  return model.range === 'all'
    ? 'last 12 months'
    : model.range === 'today'
      ? tipDate(model.windowStartMs, 'day')
      : `${tipDate(model.windowStartMs, 'day')} – ${tipDate(model.windowEndMs - 1, 'day')}`;
}

export function renderStatsView(model, view, opts = {}) {
  const { doc = globalThis.document } = opts;
  const rangeLabel = statsRangeLabel(model);
  const g = h(doc, 'div', 'charts-grid people-grid');
  g.appendChild(renderGroupsCard(model.groups || { label: 'person', rows: [] }, rangeLabel,
    { ...opts, totalUsd: model.totals.spentUsd, totalRuns: model.totals.runs }));
  return g;
}

export function renderStatsBody(model, opts = {}) {
  const { doc = globalThis.document } = opts;
  const wrap = h(doc, 'div', null);
  wrap.appendChild(renderKpiRow(model, opts));
  const grid = h(doc, 'div', 'charts-grid');
  const rangeLabel = statsRangeLabel(model);
  const currentBucketStartMs = model.series.length
    ? model.series[model.series.length - 1].bucketStartMs : 0;
  if (!model.totals.runs && !model.series.some((p) => p.spentUsd > 0)) {
    const emptyText = model.filtered ? 'No runs match these filters in this period.' : model.range === 'all'
      ? 'No pipelines yet. Run one from New run.'
      : 'No runs in this period.';
    for (const title of ['Spend', 'Runs']) {
      const card = chartCard(doc, `${title} per ${unitWord(model.bucket)}`, rangeLabel);
      card.appendChild(h(doc, 'div', 'chart-empty hint', emptyText));
      grid.appendChild(card);
    }
  } else {
    grid.appendChild(renderSpendChart({ series: model.series, bucket: model.bucket,
      currentBucketStartMs, rangeLabel }, opts));
    grid.appendChild(renderRunsChart({ series: model.series, bucket: model.bucket,
      currentBucketStartMs, rangeLabel }, opts));
  }
  wrap.appendChild(grid);
  if (model.groups) {
    const g = h(doc, 'div', 'charts-grid people-grid');
    g.appendChild(renderGroupsCard(model.groups, rangeLabel, { ...opts, totalUsd: model.totals.spentUsd, totalRuns: model.totals.runs }));
    wrap.appendChild(g);
  }
  if (model.byPerson) {
    const people = h(doc, 'div', 'charts-grid people-grid');
    people.appendChild(renderPeopleCard(model.byPerson, rangeLabel, opts));
    wrap.appendChild(people);
  }
  return wrap;
}
