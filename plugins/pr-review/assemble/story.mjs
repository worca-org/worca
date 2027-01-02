import { LENS } from '../ci/tryout/format.mjs';
import { areaName } from './merge.mjs';
import { lensesOf } from './score.mjs';
import { orderedLenses } from './template.mjs';
import { LABELS, SCREENSHOTS_MARK, nextOf, oneLine, plainOf, plainTitle, quickLook, quote, sentence, upper } from './voice.mjs';

const MAX_POINTS = 20;
const RANK = ['critical', 'major', 'minor', 'suggestion'];
export const pictureMark = (n) => (Number.isInteger(n) ? `<!-- worca:picture:${n} -->` : '');
export const tried = (evidence) => (evidence?.tryout?.status === 'done' ? evidence.tryout : null);

export const say = (x, max = 240) => {
  const t = upper(oneLine(x, max));
  return /[.!?]["'”’]$/.test(t) ? t : sentence(t);
};

const andList = (list) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0] ?? '');
const bare = (s) => s.replace(/[.\s]+$/, '');

export const sortPoints = (points) => [...points].sort((a, b) => Boolean(b.status) - Boolean(a.status) || RANK.indexOf(a.severity) - RANK.indexOf(b.severity));

export function pointWords(p, { wording = 'simple' } = {}) {
  const text = (wording === 'simple' && plainOf(p)) || sentence(oneLine(plainTitle(p), 300));
  const known = p.status === 'partly' && p.done ? `${say(p.done)} ` : p.status ? 'This one is still open. ' : '';
  return [`${known}${text}`, p.seen?.worse ? say(p.seen.worse) : '', nextOf(p)].filter(Boolean).join(' ');
}

export function storyPoints(sorted, { wording = 'simple', room = Infinity, words = new Map() } = {}) {
  const all = sorted.slice(0, MAX_POINTS).map((p, i) => `${i + 1}. **${LABELS[p.severity] ?? LABELS.minor}:** ${words.get(p.id) ?? pointWords(p, { wording })}${p.location ? ` (${quote(p.location)})` : ''}${p.seen ? pictureMark(p.seen.shot) : ''}`);
  let size = 0;
  const rows = all.filter((r) => (size += r.length + 1) <= room);
  const more = sorted.length - rows.length;
  return [rows.join('\n'), more > 0 ? `And ${more} more on the lines.` : ''].filter(Boolean).join('\n\n');
}

export function howToSee(sorted, { tried = false } = {}) {
  const shown = sorted.slice(0, MAX_POINTS).map((p, i) => ({ p, n: i + 1 }));
  const rows = shown.filter(({ p }) => p.seen).map(({ p, n }) => {
    const steps = (p.seen.how ?? []).map((s) => bare(upper(oneLine(s, 120)))).join(' › ');
    return `- **Point ${n}:** ${[steps ? `${steps}.` : '', say(p.seen.happened), p.seen.expected ? `What I expected: ${say(p.seen.expected)}` : ''].filter(Boolean).join(' ')}`;
  });
  const read = shown.filter(({ p }) => !p.seen && !p.status);
  const one = read.length === 1;
  return [
    rows.length ? ['**How to see it yourself:**', '', ...rows].join('\n') : '',
    tried && read.length ? [`${one ? 'Point' : 'Points'} ${andList(read.map(({ n }) => String(n)))} ${one ? 'comes' : 'come'} from reading the code; I did not see ${one ? 'it' : 'them'} on the screen.`, ...new Set(read.filter(({ p }) => p.missed).map(({ p }) => say(p.missed)))].join(' ') : '',
  ].filter(Boolean).join('\n\n');
}

const DETAILS_ROOM = 9000;

export function detailsOf(parts) {
  let size = 0;
  const lines = parts.filter(Boolean).join('\n\n').split('\n').filter((l) => (size += l.length + 1) <= DETAILS_ROOM);
  return lines.length ? ['<details>', '<summary>Details</summary>', '', lines.join('\n').trim(), '', '</details>'].join('\n') : '';
}

export function quietLine(lenses, points = []) {
  const quiet = orderedLenses(lenses).filter((l) => l !== LENS && !points.some((p) => lensesOf(p).includes(l))).map((l) => areaName(l).toLowerCase());
  return quiet.length ? `Reading the code for ${andList(quiet)} turned up nothing${points.length ? ' else' : ''}.` : '';
}

export function storyEvidence(evidence, { lenses = {}, points = [], before = [], held = [] } = {}) {
  const t = evidence.tryout;
  const of = (kind) => t.problems.filter((p) => p.kind === kind);
  const good = [...t.tried, ...held].map((x) => `- ${say(x.saw)}`);
  const rest = [
    ...[...of('before').map((p) => p.consequence), ...before.map((a) => a.saw)].map((x) => `- ${say(x)} It was there before this pull request too.`),
    ...of('unsure').map((p) => `- ${say(p.consequence)} ${p.times === 'sometimes' ? 'It happened only sometimes.' : 'I could not confirm that this pull request caused it.'}`),
  ];
  return [
    good.length ? ['**What I tried, and it works:**', '', ...good].join('\n') : '',
    rest.length ? ['**What else I saw:**', '', ...rest].join('\n') : '',
    t.notReached.length ? ['**What I could not try:**', '', ...t.notReached.map((x) => `- ${say(x.what)} ${say(x.why)}`)].join('\n') : '',
    t.size === 'server' ? 'No screen changed, so I only tried the step that depends on the change.' : '',
    quickLook(evidence),
    quietLine(lenses, points),
    evidence.screenshots ? SCREENSHOTS_MARK : '',
  ].filter(Boolean).join('\n\n');
}

// Why: a page can be made to look fine, so what the screen shows never takes back a critical or a security point.
const canDrop = (issue) => issue.severity !== 'critical' && !lensesOf(issue).includes('security');

// Why: only what shows every time here and not before may make a point heavier.
const isWorse = (issue, a) => issue.severity === 'minor' && Boolean(a.worse) && a.twice === true && ['works', 'not there'].includes(a.base) && (a.baseSteps ?? []).length > 0;

export function settlePoints(issues, tryout) {
  const answers = new Map((tried({ tryout })?.points ?? []).map((a) => [a.id, a]));
  const kept = [];
  const dropped = [];
  const before = [];
  const held = [];
  for (const i of issues) {
    const a = answers.get(i.id);
    const drop = (reason) => dropped.push({ title: plainTitle(i), lens: i.lens, location: i.location, reason });
    if (a?.answer === 'no' && canDrop(i)) { drop('tried in the browser: it does not happen'); held.push(a); }
    else if (a?.answer === 'yes' && a.base === 'fails' && canDrop(i)) { drop('tried in the browser: it was there before this pull request'); before.push(a); }
    else kept.push(a?.answer === 'yes' ? { ...i, ...(canDrop(i) ? { consequence: a.consequence } : {}), ...(isWorse(i, a) ? { severity: 'major', evidence: `${i.evidence ?? ''} Made heavier after the browser: ${oneLine(a.worse, 200)}`.trim(), seen: a } : { seen: { ...a, worse: '' } }) } : a?.answer === 'not reached' ? { ...i, missed: a.saw } : i);
  }
  return { kept, dropped, before, held };
}
