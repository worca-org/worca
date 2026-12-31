import { LENS } from '../ci/tryout/format.mjs';
import { areaName } from './merge.mjs';
import { lensesOf } from './score.mjs';
import { orderedLenses } from './template.mjs';
import { LABELS, SCREENSHOTS_MARK, nextOf, oneLine, plainOf, plainTitle, quickLook, quote, sentence, upper } from './voice.mjs';

const MAX_POINTS = 20;
const PROOF_ROOM = 10000;
const RANK = ['critical', 'major', 'minor', 'suggestion'];
export const pictureMark = (n) => (Number.isInteger(n) ? `<!-- worca:picture:${n} -->` : '');
export const tried = (evidence) => (evidence?.tryout?.status === 'done' ? evidence.tryout : null);

export const say = (x, max = 240) => {
  const t = upper(oneLine(x, max));
  return /[.!?]["'”’]$/.test(t) ? t : sentence(t);
};

export function proofLines(seen) {
  if (!seen) return [];
  const row = (label, text) => (text ? `**${label}:** ${text}` : '');
  return [row('To see it', (seen.how ?? []).map((s) => upper(oneLine(s, 120)).replace(/\.$/, '')).join(' › ')), row('Expected', say(seen.expected)), row('Happened', say(seen.happened))].filter(Boolean);
}

const andList = (list) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0] ?? '');

const EARLIER = { open: ', still open', partly: ', partly fixed' };

export function storyPoints(points, { wording = 'simple', tried = true, room = Infinity } = {}) {
  const sorted = [...points].sort((a, b) => Boolean(b.status) - Boolean(a.status) || RANK.indexOf(a.severity) - RANK.indexOf(b.severity));
  let used = 0;
  const all = sorted.slice(0, MAX_POINTS).map((p, i) => {
    const text = (wording === 'simple' && plainOf(p)) || sentence(oneLine(plainTitle(p), 300));
    const proof = used < PROOF_ROOM ? proofLines(p.seen) : [];
    used += proof.join('').length;
    if (proof.length) proof[proof.length - 1] += pictureMark(p.seen.shot);
    return [
      `${i + 1}. **${LABELS[p.severity] ?? LABELS.minor}${EARLIER[p.status] ?? ''}:** ${text}${p.location ? ` (${quote(p.location)})` : ''}`,
      ...(p.status === 'partly' && p.done ? [`   - **Fixed already:** ${say(p.done)}`] : []),
      ...proof.map((l) => `   - ${l}`),
      ...(p.seen?.worse ? [`   - **Why it needs a change first:** ${say(p.seen.worse)}`] : []),
      `   - ${nextOf(p)}${p.seen || p.status || !tried ? '' : ` *Found by reading the code, not seen on the screen.${p.missed ? ` ${say(p.missed)}` : ''}*`}`,
    ].join('\n');
  });
  let size = 0;
  const rows = all.filter((r) => (size += r.length + 1) <= room);
  const more = sorted.length - rows.length;
  return [rows.join('\n'), more > 0 ? `And ${more} more on the lines.` : ''].filter(Boolean).join('\n\n');
}

const KIND_WORDS = { visual: 'how it looks', functional: 'how it works', 'non-functional': 'ease of use', regression: 'what stands next to it', security: 'security', performance: 'speed' };
function lookedAt({ size, kinds = [] }) {
  if (!kinds.length) return '';
  if (size === 'server') return 'No screen changed, so I only checked the step that depends on the change.';
  return `I looked at ${andList(Object.keys(KIND_WORDS).filter((k) => kinds.includes(k)).map((k) => KIND_WORDS[k]))}.`;
}

export function storyEvidence(evidence, { lenses = {}, points = [], before = [], held = [] } = {}) {
  const t = evidence.tryout;
  const of = (kind) => t.problems.filter((p) => p.kind === kind);
  const good = [...t.tried, ...held].map((x) => `- ${say(x.saw)}`);
  const rest = [
    ...[...of('before').map((p) => p.consequence), ...before.map((a) => a.saw)].map((x) => `- **There before this pull request too:** ${say(x)}`),
    ...of('unsure').map((p) => `- **Not sure:** ${say(p.consequence)} ${p.times === 'sometimes' ? 'It happened only sometimes.' : 'I could not confirm that this pull request caused it.'}`),
    ...t.notReached.map((x) => `- **Not reached:** ${say(x.what)} ${say(x.why)}`),
  ];
  const quiet = orderedLenses(lenses).filter((l) => l !== LENS && !points.some((p) => lensesOf(p).includes(l))).map((l) => areaName(l).toLowerCase());
  return [
    good.length ? ['**Tried, and it held up:**', '', ...good].join('\n') : '',
    rest.length ? ['**Also seen in the browser:**', '', ...rest].join('\n') : '',
    lookedAt(t),
    quickLook(evidence),
    quiet.length ? `Reading the code for ${andList(quiet)} turned up nothing${points.length ? ' else' : ''}.` : '',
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
