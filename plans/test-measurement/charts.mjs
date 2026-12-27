// The report's graphs: plain HTML, no library. Every bar carries its own name and number.
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const fmt = (n) => Number(n).toLocaleString('en-US');

function difference(a, b) {
  if (!a || b === null) return '';
  const p = Math.round((Math.abs(b - a) / a) * 100);
  return p ? `${p}% ${b < a ? 'less' : 'more'}` : 'No difference';
}

// rows: { name, unit, a, b }; sides: the names of the two bars, such as Before and After.
export function pairGraph(rows, sides) {
  const bar = (name, v, top, cls, unit) => `<div class="side"><span>${name}</span>${v === null ? '<em>not measured</em>' : `<i class="${cls}" style="width:calc((100% - 160px) * ${(top ? v / top : 0).toFixed(4)})"></i><b>${fmt(v)}${unit}</b>`}</div>`;
  return `<div class="pairs">${rows.map((r) => {
    const top = Math.max(r.a ?? 0, r.b ?? 0);
    return `<div class="pair"><div><strong>${r.name}</strong><small>${difference(r.a, r.b)}</small></div><div>${bar(sides[0], r.a, top, 'was', r.unit)}${bar(sides[1], r.b, top, 'now', r.unit)}</div></div>`;
  }).join('')}</div>`;
}

const STATES = { caught: ['ok', '✓', 'Caught'], missed: ['bad', '✕', 'Missed'], accepted: ['', '○', 'Risk accepted'] };
export const stateOf = (b) => STATES[b.now] ?? ['', '–', 'Not run yet'];

export function replayGraph(replay, lists) {
  const tile = (b) => { const [cls, sign, word] = stateOf(b); return `<div class="tile ${cls}" title="${esc(b.what)}"><b>${sign}</b><span>#${b.issue ?? b.pr}</span><small>${b.first === 'missed' && b.now === 'caught' ? 'Caught with a new test' : word}</small></div>`; };
  return Object.entries(lists).map(([list, title]) => `<h3>${title}</h3><div class="tiles">${replay.filter((b) => b.list === list).map(tile).join('')}</div>`).join('');
}

export const chartCss = `:root{--was:#8d9096;--now:#257de0}@media(prefers-color-scheme:dark){:root{--was:#85888e;--now:#338ced}}.was{background:var(--was)}.now{background:var(--now)}h3{font-size:16px;margin:20px 0 8px}
.pair{display:grid;grid-template-columns:190px minmax(0,1fr);gap:16px;padding:14px 0;border-bottom:1px solid var(--line);align-items:center}.pair small{display:block;font-size:14px;font-weight:400}.side{display:flex;align-items:center;height:26px;font-variant-numeric:tabular-nums}.side span{width:76px;flex:none;color:var(--soft);font-size:14px}.side i{height:16px;min-width:3px;border-radius:0 4px 4px 0;flex:none;margin-right:8px}.side b{white-space:nowrap}.side em{color:var(--soft);font-style:normal}
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(116px,1fr));gap:8px}.tile{border:1px solid var(--line);border-radius:4px;padding:8px 10px;display:grid;grid-template-columns:auto 1fr;gap:0 8px;color:var(--fg)}.tile small{grid-column:1/-1}.tile.ok b{color:var(--ok)}.tile.bad{border-color:var(--bad)}.tile.bad b{color:var(--bad)}
@media(max-width:560px){.pair{grid-template-columns:1fr;gap:4px}}`;
