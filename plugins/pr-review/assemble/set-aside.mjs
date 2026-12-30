import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { cleanText } from './merge.mjs';
import { SEVERITIES } from './lenses.mjs';
import { plainTitle } from './voice.mjs';

const SERIOUS = ['critical', 'major'];
const MAX_BYTES = 1024 * 1024;
const REVIEW_FILE = /(?:^|[^a-z])pr-(?:(?:security|core|tests|design)-review|points-verdict)-cycle(\d+)\.json$/;
const READS_EVERY_PART = /(?:^|[^a-z])pr-(?:core-review|points-verdict)-cycle(\d+)\.json$/;
const DUPLICATE = /^duplicate of (.+)$/i;
const EARLIER = /^an earlier point\b/i;
const NO_ANSWER = 'The challenge gave no answer on this point.';

const line = (v, max) => cleanText(typeof v === 'string' ? v.replace(/\s+/g, ' ') : '').trim().slice(0, max);
const key = (s) => String(s ?? '').toLowerCase().replace(/[`"'“”‘’\u200b]/g, '').replace(/\s+/g, ' ').trim().replace(/\.$/, '');
export const isSerious = (i) => SERIOUS.includes(i.severity);

export function reviewsIn(dir, cycle, files = REVIEW_FILE) {
  return readdirSync(dir).sort().filter((name) => files.exec(name)?.[1] === String(cycle)).map((name) => {
    try { return statSync(join(dir, name)).size <= MAX_BYTES ? JSON.parse(readFileSync(join(dir, name), 'utf8')) : null; } catch { return null; }
  });
}

const listOf = (reviews, name) => reviews.flatMap((r) => (Array.isArray(r?.[name]) ? r[name] : []));

export function raisedIn(reviews) {
  return listOf(reviews, 'issues').map((i) => ({ severity: String(i?.severity ?? '').toLowerCase(), title: line(i?.title, 300) || '(no title)', lens: line(i?.lens, 80), location: line(i?.location, 300) }))
    .filter((i) => SEVERITIES.includes(i.severity));
}

export function partsNotRead(diffParts, dir, cycle) {
  const readers = reviewsIn(dir, cycle, READS_EVERY_PART);
  const read = new Set(listOf(readers.length ? readers : reviewsIn(dir, cycle), 'parts').map((p) => String(p).split('/').pop()));
  return [...new Set((Array.isArray(diffParts) ? diffParts : []).filter((p) => !read.has(p.file)).flatMap((p) => p.paths.filter((x) => !p.cut?.includes(x))))];
}

const place = (x) => key(x.location);
const sameTitle = (a, b) => key(a.title) === key(b.title);
const samePlace = (a, b) => place(a) !== '' && place(a) === place(b);

function answersOf(raised, given) {
  const answers = new Map();
  const free = new Set(given);
  const pair = (fits, { loose = false } = {}) => {
    const open = raised.filter((r) => !answers.has(r));
    const short = (r) => loose && isSerious(r) && open.filter((o) => fits(r, o)).length > given.filter((g) => free.has(g) && fits(r, g)).length;
    const unclear = new Set(open.filter(short));
    for (const r of open) {
      if (unclear.has(r)) continue;
      const hit = [...free].find((g) => fits(r, g));
      if (hit) { answers.set(r, hit); free.delete(hit); }
    }
  };
  pair((r, g) => sameTitle(r, g) && samePlace(r, g) && key(r.lens) === key(g.lens));
  pair((r, g) => sameTitle(r, g) && samePlace(r, g));
  pair(sameTitle, { loose: true });
  pair(samePlace, { loose: true });
  return answers;
}

function titleIn(text, points) {
  const t = key(text);
  return points.filter((p) => key(p.title) && t.startsWith(key(p.title)) && !/^[\p{L}\p{N}]/u.test(t.slice(key(p.title).length).trimStart()))
    .sort((a, b) => key(b.title).length - key(a.title).length)[0];
}

export function setAsideOf(raised, { kept, dropped, openEarlier = false }) {
  const inReview = kept.map((k) => ({ title: plainTitle(k), lens: k.lens, location: k.location, kept: true }));
  const answers = answersOf(raised, [...inReview, ...dropped]);
  const fateOf = (r) => {
    const answer = answers.get(r);
    if (answer?.kept || inReview.some((k) => sameTitle(r, k) && samePlace(r, k))) return { kept: true };
    const reason = answer?.reason ?? '';
    const twin = DUPLICATE.exec(reason)?.[1];
    if (!twin) return { reason, clear: reason !== '' };
    if (EARLIER.test(twin)) return { reason, kept: openEarlier };
    if (titleIn(twin, inReview)) return { kept: true };
    const other = titleIn(twin, raised.filter((o) => o !== r));
    return { reason, twin: other, clear: Boolean(titleIn(twin, dropped.filter((d) => d !== answer))) };
  };
  const fates = new Map(raised.map((r) => [r, fateOf(r)]));
  const inCircle = (r) => {
    const seen = new Set([r]);
    for (let at = fates.get(r).twin; at; at = fates.get(at).twin) {
      if (seen.has(at)) return true;
      seen.add(at);
    }
    return false;
  };
  return raised.filter(isSerious).map((r) => ({ r, ...fates.get(r), circle: inCircle(r) }))
    .filter((f) => !f.kept && (!f.twin || f.circle || !isSerious(f.twin)))
    .map(({ r, reason, circle, clear }) => ({ ...r, answered: clear === true && !circle, reason: reason || NO_ANSWER }));
}

export function setAsideLine(n) {
  if (!n) return '';
  return n === 1 ? '1 possible serious point was set aside and is not listed here.' : `${n} possible serious points were set aside and are not listed here.`;
}
