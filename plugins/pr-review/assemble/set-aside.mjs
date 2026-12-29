import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { cleanText } from './merge.mjs';
import { plainTitle } from './voice.mjs';

const SERIOUS = ['critical', 'major'];
const MAX_BYTES = 1024 * 1024;
const REVIEW_FILE = /(?:^|[^a-z])pr-(?:(?:security|core|tests|design)-review|points-verdict)-cycle(\d+)\.json$/;
const DUPLICATE = /^duplicate of (.+)$/i;
const EARLIER = /^an earlier point\b/i;
const NO_ANSWER = 'The challenge gave no answer on this point.';

const line = (v, max) => cleanText(typeof v === 'string' ? v.replace(/\s+/g, ' ') : '').trim().slice(0, max);
const key = (s) => String(s ?? '').toLowerCase().replace(/[`"'“”‘’\u200b]/g, '').replace(/\s+/g, ' ').trim().replace(/\.$/, '');
export const isSerious = (i) => SERIOUS.includes(i.severity);

export function raisedIn(dir, cycle) {
  const raised = [];
  for (const name of readdirSync(dir).sort()) {
    if (REVIEW_FILE.exec(name)?.[1] !== String(cycle)) continue;
    let issues = null;
    try { if (statSync(join(dir, name)).size <= MAX_BYTES) issues = JSON.parse(readFileSync(join(dir, name), 'utf8'))?.issues; } catch {}
    for (const i of Array.isArray(issues) ? issues : []) {
      const severity = String(i?.severity ?? '').toLowerCase();
      if (SERIOUS.includes(severity)) raised.push({ severity, title: line(i.title, 300) || '(no title)', lens: line(i.lens, 80), location: line(i.location, 300) });
    }
  }
  return raised;
}

export function setAsideOf(raised, { kept, dropped, openEarlier = false }) {
  const keptTitles = new Set(kept.map((k) => key(plainTitle(k))));
  const place = (x) => key(x.location);
  const answerOf = (r) => {
    if (keptTitles.has(key(r.title))) return { kept: true };
    const named = dropped.filter((d) => key(d.title) === key(r.title));
    const own = named.find((d) => key(d.lens) === key(r.lens)) ?? named[0];
    if (!own && place(r) && kept.some((k) => place(k) === place(r))) return { kept: true };
    const reason = (own ?? dropped.find((d) => place(r) && place(d) === place(r)))?.reason ?? '';
    const twin = DUPLICATE.exec(reason)?.[1];
    if (!twin) return { reason };
    if (EARLIER.test(twin) ? openEarlier : keptTitles.has(key(twin)) || (place(r) && kept.some((k) => place(k) === place(r)))) return { kept: true };
    const other = raised.find((o) => o !== r && key(o.title) === key(twin));
    return { reason, twin: other, unclear: !other && !dropped.some((d) => key(d.title) === key(twin) && key(d.title) !== key(r.title)) };
  };
  const answers = new Map(raised.map((r) => [r, answerOf(r)]));
  const inCircle = (r) => {
    const seen = new Set([r]);
    for (let at = answers.get(r).twin; at; at = answers.get(at).twin) {
      if (seen.has(at)) return true;
      seen.add(at);
    }
    return false;
  };
  return raised.map((r) => ({ r, ...answers.get(r), circle: inCircle(r) })).filter((a) => !a.kept && (!a.twin || a.circle))
    .map(({ r, reason, circle, unclear }) => ({ ...r, answered: reason !== '' && !circle && !unclear, reason: reason || NO_ANSWER }));
}

export function setAsideLine(n) {
  if (!n) return '';
  return n === 1 ? '1 possible serious point was set aside and is not listed here.' : `${n} possible serious points were set aside and are not listed here.`;
}
