import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanText } from './merge.mjs';
import { SEVERITIES } from './score.mjs';
import { LIMITS } from '../gate/earlier.mjs';
import { plainTitle, plainOf, lower } from './voice.mjs';

const ID = /^[0-9a-f]{12}$/;
const JUDGED = ['fixed', 'partly', 'open', 'withdrawn'];
const UNCLEAR = 'No clear answer from the points check; the point stays as it was.';
const RAISED = 'This review raised the point again, so it stays open.';
const TAIL = /\n*Consequence: [^\n]*\n\n<!-- pr-review:issue [0-9a-f]{12} -->$/;

const line = (v, max) => cleanText(typeof v === 'string' ? v.replace(/\s+/g, ' ') : '').trim().slice(0, max);
const norm = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
const quoted = (p) => `\`${cleanText(p).replace(/[\u0000-\u001f\u007f`]/g, ' ').slice(0, 80)}\``;
const title = (p) => line(p.title, LIMITS.title);

export function readJudged({ dir, cycle }) {
  const file = `pr-points-verdict-cycle${cycle}.json`;
  const none = (warning) => ({ judged: new Map(), warning });
  let v;
  try { v = JSON.parse(readFileSync(join(dir, file), 'utf8')); } catch (err) {
    return none(err?.code === 'ENOENT' ? `${file} is missing; every earlier point stays as it was` : `${file} is not valid JSON; every earlier point stays as it was`);
  }
  if (!v || typeof v !== 'object' || !Array.isArray(v.points)) return none(`${file} has no "points" list; every earlier point stays as it was`);
  const seen = new Map();
  const clash = new Set();
  for (const e of v.points) {
    if (!e || typeof e !== 'object' || typeof e.id !== 'string' || !ID.test(e.id)) continue;
    const entry = { status: String(e.status ?? '').toLowerCase(), why: line(e.why, LIMITS.why) };
    const before = seen.get(e.id);
    if (before && (before.status !== entry.status || before.why !== entry.why)) clash.add(e.id);
    seen.set(e.id, entry);
  }
  const judged = new Map();
  for (const [id, e] of seen) if (!clash.has(id) && JUDGED.includes(e.status) && e.why) judged.set(id, e);
  return { judged, warning: null };
}

export function decidePoints(earlierPoints, judged) {
  return earlierPoints.map((p) => {
    const j = judged.get(p.id);
    const { answers, ...rest } = p;
    return j ? { ...rest, status: j.status, why: j.why } : { ...rest, status: p.status, why: UNCLEAR };
  });
}

const worse = (a, b) => (b && SEVERITIES.indexOf(b) < SEVERITIES.indexOf(a) ? b : a);

export function splitNew(issues, earlierPoints) {
  const ids = new Set(earlierPoints.map((p) => p.id));
  const places = earlierPoints.map((p) => ({ id: p.id, loc: norm(p.location), titles: new Set([norm(p.title), norm(String(p.title).split(' · ').slice(1).join(' · '))].filter(Boolean)) }));
  const fresh = [];
  const dropped = [];
  const again = new Map();
  for (const i of issues) {
    const plain = String(i.title).split(' · ').slice(1).join(' · ');
    const twins = ids.has(i.id) ? [i.id] : places.filter((p) => p.loc === norm(i.location) && (p.titles.has(norm(i.title)) || p.titles.has(norm(plain)))).map((p) => p.id);
    for (const id of twins) again.set(id, worse(i.severity, again.get(id)));
    if (twins.length) dropped.push({ title: i.title, lens: i.lens, location: cleanText(i.location), reason: 'duplicate of an earlier point' });
    else fresh.push(i);
  }
  return { fresh, dropped, again };
}

export function keepRaised(points, again) {
  return points.map((p) => {
    if (!again.has(p.id)) return p;
    const raised = { ...p, severity: worse(p.severity, again.get(p.id)) };
    return ['fixed', 'withdrawn'].includes(p.status) ? { ...raised, status: 'open', why: RAISED } : raised;
  });
}

export function pointOfIssue(i) {
  return {
    id: i.id, severity: i.severity, lens: i.lens, title: i.title, location: i.location, consequence: i.consequence,
    detail: i.detail.replace(TAIL, '').slice(0, LIMITS.detail), status: 'new', why: '',
  };
}

export function recheckHeading(points) {
  const base = points.filter((p) => p.status !== 'new');
  const y = base.filter((p) => p.status !== 'withdrawn').length;
  if (y > 0) return `${base.filter((p) => p.status === 'fixed').length} of ${y} point${y === 1 ? '' : 's'} fixed`;
  const n = points.filter((p) => p.status === 'new').length;
  return n === 0 ? 'No open points' : `${n} new point${n === 1 ? '' : 's'}`;
}

const TITLE_SHOWN = 160;
const cutTitle = (p) => {
  const cps = Array.from(cleanText(p.title).replace(/\s+/g, ' ').trim());
  return cps.length > TITLE_SHOWN ? `${cps.slice(0, TITLE_SHOWN).join('')}…` : cps.join('');
};

export function capNew(issues, open) {
  const room = Math.max(0, LIMITS.points - open);
  if (issues.length <= room) return { fresh: issues, dropped: [] };
  const rank = (i) => SEVERITIES.indexOf(i.severity);
  const keep = new Set(issues.map((i, n) => ({ i, n })).sort((a, b) => rank(a.i) - rank(b.i) || a.n - b.n).slice(0, room).map((x) => x.n));
  const fresh = [];
  const dropped = [];
  issues.forEach((i, n) => {
    if (keep.has(n)) fresh.push(i);
    else dropped.push({ title: i.title, lens: i.lens, location: cleanText(i.location), reason: `over the limit of ${LIMITS.points} points` });
  });
  return { fresh, dropped };
}

export function recheckLines(points, { room = Infinity, wording = 'simple', fresh = true } = {}) {
  const of = (s) => points.filter((p) => p.status === s);
  const twice = (p) => points.filter((x) => x.location === p.location).length > 1;
  const plain = (p) => { const t = cutTitle({ title: (wording === 'simple' && plainOf(p)) || plainTitle(p) }); return /[.?!…]$/.test(t) ? t : `${t}.`; };
  const withTitle = (p) => (p.location ? `${quoted(p.location)} — ${lower(plain(p))}` : plain(p));
  const list = (items, f) => (items.length === 0 ? 'none' : items.length === 1 ? f(items[0]) : `\n${items.map((p) => `  - ${f(p)}`).join('\n')}`);
  const row = (label, text) => `- **${label}:**${text.startsWith('\n') ? '' : ' '}${text}`;
  const where = (p) => (p.location ? quoted(p.location) : cutTitle(p));
  const fixed = of('fixed');
  const rows = [fixed.some(twice) ? row('Fixed', list(fixed, withTitle)) : `- **Fixed:** ${fixed.length ? fixed.map(where).join(', ') : 'none'}`];
  if (of('partly').length) rows.push(row('Partly fixed', list(of('partly'), withTitle)));
  rows.push(row('Still open', list(of('open'), withTitle)));
  if (of('withdrawn').length) rows.push(row('Taken back', list(of('withdrawn'), withTitle)));
  if (fresh) rows.push(row('New', list(of('new'), withTitle)));
  const full = rows.join('\n');
  if (full.length <= room) return full;
  const labelled = [['Fixed', 'fixed', where], ['Partly fixed', 'partly', withTitle], ['Still open', 'open', withTitle], ['Taken back', 'withdrawn', withTitle], ['New', 'new', withTitle]];
  const items = labelled.flatMap(([label, status, f]) => of(status).map((p) => `- **${label}:** ${f(p)}`));
  const tail = (n) => `- and ${n} more`;
  const out = [];
  let used = 0;
  for (const [n, row] of items.entries()) {
    const reserve = tail(items.length - n).length;
    const last = n === items.length - 1;
    if (used + row.length + 1 + (last ? 0 : reserve) > room) break;
    out.push(row);
    used += row.length + 1;
  }
  const hidden = items.length - out.length;
  if (hidden > 0) out.push(tail(hidden));
  return out.join('\n');
}
