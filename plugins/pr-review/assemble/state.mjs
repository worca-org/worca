import { orderedLenses } from './template.mjs';
import { FIX_MARK, cleanSentence, isUntried, oneLine, quote, smallCount, upper } from './voice.mjs';

export const STATES = ['held', 'changes', 'failed', 'conflict', 'unreviewed', 'unchecked', 'small', 'ready'];
const MARKS = { held: '🔧', changes: '🔧', ready: '✅' };
const LEFT = 'could not check everything';

const some = (n, one, many) => (n === 1 ? `one ${one}` : `${n} ${many}`);
const andList = (list) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0]);
const named = (names) => {
  const list = names.map((n) => oneLine(n, 80)).filter(Boolean);
  return andList(list.length > 3 ? [...list.slice(0, 3), `${list.length - 3} more`] : list);
};

function browserFacts(evidence) {
  const counts = evidence?.counts ?? {};
  const list = (x) => (Array.isArray(x) ? x : []);
  const notCompared = list(evidence?.notCompared);
  const names = list(evidence?.failed).filter((n) => !notCompared.includes(n));
  const failed = evidence?.status !== 'failed' ? 0 : names.length || Math.max((counts.fail ?? 0) - (counts.notCompared ?? 0), notCompared.length ? 0 : 1);
  return { failed, failedNames: named(names) || (failed > 1 ? `${failed} browser checks` : 'a browser check'), notCompared: named(notCompared), covered: named(list(evidence?.covered)), notRun: (counts.notRun ?? 0) > 0 && list(evidence?.notRun).some((n) => !list(evidence?.coveredChecks).includes(n)), status: evidence?.status, tried: evidence?.tryout?.status === 'done' };
}

function conflictFacts(conflict) {
  const base = quote(conflict.base);
  const files = (Array.isArray(conflict.files) ? conflict.files : []).slice(0, 3).map(quote);
  const more = (conflict.count ?? files.length) - files.length;
  const where = files.length ? ` in ${andList(more > 0 ? [...files, `${more} more`] : files)}` : '';
  return { it: `has a conflict with ${base}${where}`, next: `Please merge ${base} into your branch, fix the conflict and push.${FIX_MARK}` };
}

function uncheckedParts(reasons, b, unanswered) {
  const parts = [];
  if (reasons.includes('evidence')) {
    if (b.notCompared) parts.push(`${b.notCompared} failed in the browser, and I can't tell whether this pull request caused it`);
    if (b.covered) parts.push(`a window covered ${b.covered}, so I could not look there`);
    if (b.notRun) parts.push('some browser checks did not run');
    if (!b.notCompared && !b.notRun && !b.covered) parts.push(b.tried ? 'the checks of the main pages did not run' : 'this change needs a browser check and got none');
  }
  if (reasons.includes('diff')) parts.push('part of the diff could not be read');
  if (reasons.includes('challenge')) parts.push(`${some(unanswered, 'possible serious point was', 'possible serious points were')} raised and not checked a second time`);
  if (reasons.includes('result')) parts.push('the result of the checks could not be read');
  return parts.join('; ');
}

export function recheckTitle(key, { heading, failedTitle, toFix, left, blocking, problems, conflictTail }) {
  const tail = {
    conflict: conflictTail ? `, but ${conflictTail}` : '',
    changes: `, ${some(blocking, 'change', 'changes')} needed${problems ? ` and ${toFix}` : ''}`,
    failed: `, but ${failedTitle}`, unchecked: ', but not fully checked', unreviewed: ', but not reviewed again',
    small: `, ${toFix}`, ready: left ? ', nothing blocks the merge' : '',
  }[key] ?? '';
  return `${heading}${tail}`;
}

function worksOf(evidence) {
  const t = evidence?.tryout;
  if (t?.status !== 'done' || !t.tried.length || t.problems.some((p) => ['critical', 'major'].includes(p.severity))) return '';
  return t.notReached.length ? 'What I tried works' : 'It works';
}

// Why: The mark, the title and the first sentence come from one key, so they cannot disagree.
export function stateOf({ scored, config, issues, shown = issues, evidence = null, reasons = [], held = false, recheck = null, conflict = null, unanswered = 0 }) {
  const count = (list, ...sev) => list.filter((i) => sev.includes(i.severity)).length;
  const critical = count(issues, 'critical');
  const blocking = critical + count(issues, 'major');
  const small = count(issues, 'minor', 'suggestion');
  const problems = count(issues, 'minor');
  const ideas = count(shown, 'suggestion');
  const b = browserFacts(evidence);
  const gaps = uncheckedParts(reasons, b, unanswered);
  const clash = conflict?.status === 'conflict' ? conflictFacts(conflict) : null;
  const key = held ? 'held' : blocking ? 'changes' : b.failed ? 'failed' : clash ? 'conflict' : scored.score === null && !recheck ? 'unreviewed'
    : reasons.length ? 'unchecked' : problems || (scored.score !== null && scored.score < config.bands[0].min) ? 'small' : 'ready';
  const failedTitle = b.failed > 1 ? `${b.failed} browser checks failed` : 'a browser check failed';
  const untried = isUntried(evidence) ? ' (changed part not tried in the browser)' : '';
  const toFix = problems ? `${smallCount(problems, 0)} to fix` : `${some(small, 'small point', 'small points')} to look at`;
  const band = {
    held: scored.band, changes: `${scored.band}${reasons.length ? ' (not fully checked)' : ''}`, unreviewed: scored.band, ready: `${scored.band}${untried}`,
    conflict: `Needs a look: conflict with ${oneLine(conflict?.base, 60)}`,
    failed: `Needs a look: ${failedTitle}`, unchecked: 'Needs a look: not fully checked', small: `${toFix}${untried}`,
  }[key];
  const clashToo = clash ? ` The pull request also ${clash.it}. ${clash.next}` : '';
  const also = `${clashToo}${gaps ? ` I also ${LEFT}: ${gaps}.` : ''}`;
  const them = b.failed > 1 ? 'them' : 'it';
  const found = scored.score === null && !recheck ? 'No area of this change was reviewed, and' : small ? 'The code review found nothing that blocks the merge, but' : `The code review found nothing ${recheck ? 'more ' : ''}to change, but`;
  const still = recheck && !recheck.fresh ? 'still ' : '';
  const list = smallCount(problems, ideas);
  const noBlock = `${problems + ideas === 1 ? 'It does not block' : 'None of them blocks'} the merge.`;
  const works = worksOf(evidence);
  const foundSmall = recheck ? `${list} ${problems + ideas === 1 ? 'is' : 'are'} open` : `I found ${list}`;
  const sentence = {
    held: `${scored.closing}${clashToo}`,
    changes: `${critical
      ? `Let's pause here: ${some(critical, 'critical problem needs', 'critical problems need')} fixing first.`
      : `${blocking === 1 ? 'One change is' : `${blocking} changes are`} ${still}needed before merge.`}${recheck && list ? ` ${upper(foundSmall)} too.` : ''}${b.failed ? ` In the browser, ${b.failedNames} failed too.` : ''}${also}`,
    failed: `${found} ${b.failedNames} failed in the browser. Can you check ${them} before merging?${also}`,
    conflict: clash && `This can't be merged yet: it ${clash.it}. ${clash.next} ${scored.score === null && !recheck ? 'No area of this change was reviewed.'
      : small ? 'The code review found nothing else that blocks the merge.' : `The code review found nothing ${recheck ? 'more ' : ''}to change.`}${gaps ? ` I also ${LEFT}: ${gaps}.` : ''}`,
    unreviewed: scored.closing,
    unchecked: `I ${LEFT}: ${gaps}. ${problems ? `In the part I checked, ${foundSmall}. ${noBlock}` : small ? 'Nothing in the part I checked blocks the merge.' : 'The part I checked needs no change.'} Can you look at the rest before merging?`,
    small: problems ? `${works ? `${works}, but ` : ''}${foundSmall}. ${noBlock}` : `Nothing blocks the merge, but ${some(small, 'small point is', 'small points are')} worth a look first.`,
    ready: ideas ? `Nothing blocks the merge. There ${ideas === 1 ? 'is one small idea' : `are ${ideas} small ideas`} to consider.`
      : small ? 'Nothing blocks the merge.'
        : recheck ? 'Nothing is left to change before merge.'
          : cleanSentence(orderedLenses(scored.lenses), evidence),
  }[key];
  const withScore = scored.score !== null && ['changes', 'small', 'ready'].includes(key);
  const title = recheck && !held ? recheckTitle(key, { ...recheck, failedTitle, toFix, left: small, blocking, problems, conflictTail: `conflict with ${oneLine(conflict?.base, 60)}` }) : `${withScore ? `${scored.score}/100 · ` : ''}${band}`;
  return { key, mark: MARKS[key] ?? '⚠️', title, band, sentence, problems };
}
