import { formatInstant, describeRule } from './schedule/recurrence.mjs';
import { rankNodes } from './graph/layout.mjs';
import { clip } from './text.mjs';

const WEEKDAYS = 'mo,tu,we,th,fr';
const DAY_PLURAL = Object.freeze({ mo: 'Mondays', tu: 'Tuesdays', we: 'Wednesdays', th: 'Thursdays', fr: 'Fridays', sa: 'Saturdays', su: 'Sundays' });

function oneTime(rule) {
  if (rule.step) return null;
  if (Array.isArray(rule.times)) return rule.times.length === 1 ? rule.times[0] : null;
  return typeof rule.time === 'string' && rule.time ? rule.time : null;
}

export function scheduleShortText(schedule, tz) {
  const s = schedule && typeof schedule === 'object' ? schedule : {};
  if (s.kind === 'once') return formatInstant(Date.parse(s.runAt), tz);
  if (s.kind === 'after') return `After ‘${clip((s.after && (s.after.title || s.after.id)) || '', 24)}’`;
  if (s.kind !== 'repeat' || !s.rule) return '';
  const rule = s.rule;
  const time = oneTime(rule);
  if (time && (rule.interval || 1) === 1) {
    const days = Array.isArray(rule.weekdays) ? rule.weekdays.join(',') : '';
    if (rule.freq === 'daily') return `Daily ${time}`;
    if (rule.freq === 'weekly' && days === WEEKDAYS) return `Weekdays ${time}`;
    if (rule.freq === 'weekly' && days === 'sa,su') return `Weekends ${time}`;
    if (rule.freq === 'weekly' && rule.weekdays.length === 1 && DAY_PLURAL[days]) return `${DAY_PLURAL[days]} ${time}`;
  }
  return describeRule(rule);
}

function keyWords(key) {
  const words = String(key || '').replace(/[_-]+/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').trim().toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : '';
}

export function workflowStepNames(template) {
  const nodes = (template && Array.isArray(template.nodes) ? template.nodes : [])
    .filter((n) => n && typeof n === 'object' && typeof n.id === 'string' && (n.kind === 'agent' || n.kind === 'script') && n.key);
  if (!nodes.length) return [];
  const loopWireIds = new Set((Array.isArray(template.wires) ? template.wires : [])
    .filter((w) => w && (w.config?.maxCycles !== undefined || (w.from && w.to && w.from.node === w.to.node)))
    .map((w) => w.id));
  const rank = rankNodes(template, { loopWireIds });
  return nodes.map((n, i) => ({ n, i, r: Number.isFinite(rank[n.id]) ? rank[n.id] : 0 }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map(({ n }) => keyWords(n.key));
}

export function splitBranchTail(name) {
  const s = String(name ?? '');
  if (s.length < 12) return [s, ''];
  for (let i = Math.max(1, s.length - 16); i <= s.length - 6; i += 1) {
    if ('-/_.'.includes(s[i])) return [s.slice(0, i), s.slice(i)];
  }
  return [s.slice(0, -10), s.slice(-10)];
}
