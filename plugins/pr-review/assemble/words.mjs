import { nextOf, oneLine, plainOf, plainTitle, isUntried } from './voice.mjs';

export const WORD_LIMITS = { status: 700, point: 600, thread: 500 };
const WORDED = ['changes', 'small', 'ready'];
const NUMBERS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const COUNTED = new RegExp(`\\b(\\d+|${NUMBERS.join('|')}) (?:[a-z]+ ){0,2}(?:problems?|points?|changes?|ideas?|things?|fixes|issues?)\\b`, 'gi');
const NOT_BLOCKING = /(?:\b(?:nothing|none|neither|not|no|never)\b|n't\b)[^.!?]{0,60}\b(?:block|hold|stop)/i;
const FIRST = /\bbefore (?:the |this |it |we |you )?(?:can |is |gets |goes )?(?:merg\w*|in\b)/i;
const MUST = /\b(?:must|has to|have to|needs? to|blocks)\b/i;
const NOT_MINE = /\bapprov|\bready to merge\b|\b(?:can|may) (?:now )?(?:be merged|go in|merge|land)\b|\bgood to (?:go|merge)\b|(?:^|[.!?] )merge (?:it|this)\b|\blgtm\b/i;
const HUMAN = /\bI(?:'m| am) (?:a |an )?(?:human|person|developer|colleague|maintainer)\b/i;
const MARKUP = /[<>@]|https?:|\]\(|\bwww\./i;
const SCREEN = /\bI (?:\w+ )?(?:tried|clicked|opened|saw|hovered|typed|pressed|scrolled)\b|\bon (?:the|my) screen\b|\bin the browser\b/i;
const ALL_DONE = /\b(?:all|everything|every)\b[^.!?]{0,40}\b(?:fixed|done|solved|settled)\b|\bnothing (?:is |else is )?left\b/i;
const NOT_DONE = /\bstill\b|\bnot (?:yet )?(?:fixed|solved)|n't (?:yet )?(?:fixed|solved)/i;
const TAKES_BACK = /\btake (?:it|this|that|the point) back\b|\bfixed now\b|\ball good\b|\bresolved\b/i;

const isBlocking = (p) => p.severity === 'critical' || p.severity === 'major';
const claimsScreen = (text) => text.split(/(?<=[.!?])\s+/).some((s) => SCREEN.test(s) && !/\b(?:not|never|only read)\b|n't\b/i.test(s));

export function factsOf({ state, title, points, closed = [], story = null, evidence = null, opening = '', recheck = false, reasons = [], conflict = false, wording = 'simple' }) {
  const count = (list, ...sev) => list.filter((p) => sev.includes(p.severity)).length;
  const fixed = closed.filter((p) => p.status === 'fixed').length;
  return {
    state: state.key, title,
    statusWanted: WORDED.includes(state.key) && !reasons.length && !conflict && evidence?.status !== 'failed',
    wording, recheck, tried: Boolean(story), changeTried: !isUntried(evidence),
    counts: {
      blocking: count(points, 'critical', 'major'), problems: count(points, 'minor'), ideas: count(points, 'suggestion'), open: points.length,
      ...(recheck ? { fixed, takenBack: closed.length - fixed, partly: points.filter((p) => p.status === 'partly').length, new: points.filter((p) => !p.status).length, before: closed.length + points.filter((p) => p.status).length } : {}),
    },
    about: story?.summary ?? opening,
    worked: (story?.tried ?? []).map((t) => t.saw),
    notTried: (story?.notReached ?? []).map((t) => `${t.what} ${t.why}`),
    points: points.map((p, i) => ({
      number: i + 1, id: p.id, severity: p.severity, blocks: isBlocking(p), before: p.status ?? 'new', problem: plainOf(p) || plainTitle(p), cause: oneLine(p.detail, 500), suggestion: nextOf(p),
      ...(p.done ? { fixedAlready: p.done } : {}), seen: p.seen ? { steps: p.seen.how ?? [], expected: p.seen.expected, happened: p.seen.happened, ...(p.seen.worse ? { whyFirst: p.seen.worse } : {}) } : null, ...(p.missed ? { couldNotTry: p.missed } : {}),
    })),
    closed: closed.map((p) => ({ id: p.id, result: p.status, problem: p.consequence || plainTitle(p), reason: p.why })),
  };
}

function plain(value, max) {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
  return !text || text.length > max || MARKUP.test(text) || HUMAN.test(text) || NOT_MINE.test(text) ? null : text;
}

function countsAgree(text, counts) {
  const known = new Set(Object.values(counts));
  known.add(counts.problems + counts.ideas).add(counts.blocking + counts.problems);
  return [...text.matchAll(COUNTED)].every(([, n]) => known.has(/^\d/.test(n) ? Number(n) : NUMBERS.indexOf(n.toLowerCase())));
}

function statusOf(value, facts) {
  const text = facts.statusWanted ? plain(value, WORD_LIMITS.status) : null;
  if (!text || !countsAgree(text, facts.counts)) return '';
  if (facts.state === 'changes' ? !FIRST.test(text) || NOT_BLOCKING.test(text) : !NOT_BLOCKING.test(text)) return '';
  if (facts.state !== 'changes' && text.split(/(?<=[.!?])\s+/).some((s) => FIRST.test(s) && MUST.test(s) && !NOT_BLOCKING.test(s))) return '';
  if (facts.counts.open && ALL_DONE.test(text)) return '';
  return claimsScreen(text) && !(facts.tried && facts.changeTried) ? '' : text;
}

function pointText(value, p) {
  const text = plain(value, WORD_LIMITS.point);
  if (!text || (p.blocks ? NOT_BLOCKING.test(text) : FIRST.test(text) && MUST.test(text))) return '';
  return !p.seen && claimsScreen(text) ? '' : text;
}

export function threadText(value, result) {
  const text = plain(value, WORD_LIMITS.thread);
  if (!text || (['fixed', 'withdrawn'].includes(result) ? NOT_DONE : TAKES_BACK).test(text)) return '';
  return text;
}

const listOf = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);

// Why: the model only words the result; a sentence that contradicts it is left out and the text made from code stands there.
export function checkWords(answer, facts) {
  const refused = [];
  const take = (name, wanted, check) => {
    const out = new Map();
    for (const x of listOf(answer?.[name])) {
      const fact = wanted.find((w) => w.id === x.id);
      if (!fact || out.has(x.id)) continue;
      const text = check(x.text, fact);
      if (text) out.set(x.id, oneLine(text, 700));
      else refused.push(`${name} ${x.id}`);
    }
    return out;
  };
  const status = statusOf(answer?.status, facts);
  if (!status && facts.statusWanted && answer?.status) refused.push('status');
  const threads = [...facts.closed, ...facts.points.filter((p) => p.before !== 'new').map((p) => ({ id: p.id, result: p.before }))];
  return { status: status ? oneLine(status, 800) : '', points: take('points', facts.points, pointText), threads: take('threads', threads, (t, f) => threadText(t, f.result)), refused };
}
