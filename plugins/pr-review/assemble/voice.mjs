import { areaName, cleanText } from './merge.mjs';
import { lensesOf } from './score.mjs';

export const VOICE_DEFAULT = { version: 1, signature: 'Worca Reviewer', tone: 'warm', humour: true, wording: 'simple', ideas: true };
export const PLAIN_MAX = 240;
export const LABELS = { critical: "Let's pause here", major: 'Before we merge', minor: 'Small problem', suggestion: 'An idea' };
export const POINTS_MARK = '<!-- worca:points -->';
export const PUSH = "Push the fix whenever you're ready.";
export const FIX_MARK = '<!-- worca:fix-conflicts -->';
export const SCREENSHOTS_MARK = '<!-- worca:screenshots -->';
// Why: comments posted before small problems had a label of their own say "An idea" for them too.
const LABEL_SEVERITY = { [LABELS.critical]: 'critical', [LABELS.major]: 'major', [LABELS.minor]: 'minor', [LABELS.suggestion]: 'minor' };
const FALLBACK_NEXT = { critical: 'Could you fix this before anything else?', major: 'Could you fix this before we merge?', minor: 'Could you fix this?', suggestion: 'Would you like to change this?' };
const CONSEQUENCE_TAIL = /\n*Consequence: [^\n]*\n\n<!-- pr-review:issue [0-9a-f]{12} -->$/;
const SHOWN_NAMES = 3;

export function validateVoice(obj) {
  const errors = [];
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, errors: ['voice.json: must be a JSON object'] };
  if (obj.version !== 1) errors.push('voice.json: "version" must be 1');
  for (const k of Object.keys(obj)) if (!['version', 'signature', 'tone', 'humour', 'wording', 'ideas'].includes(k)) errors.push(`voice.json: unknown key "${k}"; the keys are version, signature, tone, humour, wording, ideas`);
  if (obj.signature !== undefined && (typeof obj.signature !== 'string' || obj.signature.length > 60)) errors.push('voice.json: "signature" must be text of at most 60 characters');
  if (obj.tone !== undefined && obj.tone !== 'warm' && obj.tone !== 'plain') errors.push('voice.json: "tone" must be warm or plain');
  if (obj.humour !== undefined && typeof obj.humour !== 'boolean') errors.push('voice.json: "humour" must be true or false');
  if (obj.wording !== undefined && obj.wording !== 'simple' && obj.wording !== 'technical') errors.push('voice.json: "wording" must be simple or technical');
  if (obj.ideas !== undefined && typeof obj.ideas !== 'boolean') errors.push('voice.json: "ideas" must be true or false');
  if (errors.length) return { ok: false, errors };
  const pick = (k) => obj[k] ?? VOICE_DEFAULT[k];
  return { ok: true, value: { signature: pick('signature'), tone: pick('tone'), humour: pick('humour'), wording: pick('wording'), ideas: pick('ideas') } };
}

export function oneLine(text, max) {
  const flat = cleanText(String(text ?? '').replace(/\u200b/g, '')).replace(/\s+/g, ' ').trim()
    .replace(/^([#>\-+*=|])/, '\\$1').replace(/^(\d+)([.)])/, '$1\\$2').replace(/^(`{3,}|~{3,})/, '\\$1');
  const cps = Array.from(flat);
  if (cps.length <= max) return flat;
  let kept = cps.slice(0, max - 1).join('');
  if (kept.split('`').length % 2 === 0) kept = kept.slice(0, kept.lastIndexOf('`'));
  return `${kept.trimEnd()}…`;
}

export const labelSeverity = (label) => LABEL_SEVERITY[label] ?? null;

export const lower = (s) => (s.length > 1 && /[A-Z]/.test(s[0]) && !/[A-Z]/.test(s[1]) ? `${s[0].toLowerCase()}${s.slice(1)}` : s);
export const upper = (s) => (s ? `${s[0].toUpperCase()}${s.slice(1)}` : s);
export const sentence = (s) => (s && !/[.?!]$/.test(s) ? `${s}.` : s);
const AREA_PREFIX = ' · ';

export function plainTitle(issue) {
  const t = String(issue?.title ?? '');
  const at = t.indexOf(AREA_PREFIX);
  return at < 0 ? t : t.slice(at + AREA_PREFIX.length);
}

export function nextOf(issue) {
  const raw = String(issue?.next ?? '').trim();
  const text = oneLine(raw, 400);
  const ok = text && !raw.includes('\n') && text.length <= 200 && text.endsWith('?');
  return ok ? text : FALLBACK_NEXT[issue?.severity] ?? FALLBACK_NEXT.minor;
}

const titleOf = (issue) => sentence(oneLine(plainTitle(issue), 300));
const areaOf = (issue) => lensesOf(issue).map(areaName).join(' + ');

export function plainOf(issue) {
  const raw = String(issue?.consequence ?? '').trim();
  if (!raw || raw.includes('\n') || Array.from(raw).length > PLAIN_MAX) return '';
  return sentence(oneLine(raw, PLAIN_MAX));
}

export const smallCount = (problems, ideas) => [problems ? `${problems} small problem${problems === 1 ? '' : 's'}` : '', ideas ? `${ideas} idea${ideas === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');

export function leftOutLine(issues) {
  if (!issues.length) return '';
  const problems = issues.filter((i) => i.severity === 'minor').length;
  return `${smallCount(problems, issues.length - problems)} ${issues.length === 1 ? 'was' : 'were'} left out, as this project's settings ask.`;
}

export function lineComment(issue, { wording = 'simple' } = {}) {
  const cause = oneLine(String(issue.detail ?? '').replace(CONSEQUENCE_TAIL, ''), 400);
  const plain = wording === 'simple' ? plainOf(issue) : '';
  const head = `**${LABELS[issue.severity] ?? LABELS.minor} · ${areaOf(issue)}**`;
  const next = `**Next step:** ${lower(nextOf(issue))}`;
  const mark = `<!-- pr-review:issue ${issue.id} -->`;
  const body = plain
    ? [`**${plain}**`, `**Detail:** ${titleOf(issue)}${cause ? ` ${cause}` : ''}`]
    : [`**${titleOf(issue)}**${cause ? ` ${cause}` : ''}`];
  return [head, ...body, next, mark].join('\n\n');
}

export const quote = (p) => `\`${cleanText(String(p).replace(/[\u0000-\u001f\u007f`]/g, ' ')).slice(0, 80)}\``;

export function pointLine(issue, { wording = 'simple' } = {}) {
  const label = `**${LABELS[issue.severity] ?? LABELS.minor}:**`;
  const text = (wording === 'simple' && plainOf(issue)) || titleOf(issue);
  return issue.location
    ? `${label} ${quote(issue.location)}: ${lower(text)} ${nextOf(issue)}`
    : `${label} ${text} ${nextOf(issue)}`;
}

export function lightOf({ light, issues = [], rechecking = false, held = false, tone = 'warm', humour = true }) {
  if (rechecking || held || tone === 'plain' || humour === false) return '';
  if (issues.some((i) => i.severity === 'critical' || lensesOf(i).includes('security'))) return '';
  return oneLine(light, 120);
}

export function signatureLine(voice) {
  const sig = oneLine(voice?.signature, 60).replace(/[*_`\\]/g, '').trim();
  return sig ? `Yours,<br>**${sig}**` : '';
}

const names = (list, max = 80, sep = ', ') => {
  const shown = list.slice(0, SHOWN_NAMES).map((n) => oneLine(n, max)).join(sep);
  return list.length > SHOWN_NAMES ? `${shown}${sep}and ${list.length - SHOWN_NAMES} more` : shown;
};
const andList = (list) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0] ?? '');
const CHECKS_CHANGED = 'This pull request changes the browser checks themselves. The checks that ran are the ones on the base branch.';
const COMMAND_CHANGED = "This pull request changes the browser checks themselves. The project's own check command runs from the pull request, so it may have run the changed version.";

export const isUntried = (evidence) => (evidence?.tryout ? evidence.tryout.status === 'stopped'
  : (evidence?.untried?.count ?? 0) > 0 && Number.isInteger(evidence?.total) && evidence.total > 0);

const untriedLine = (evidence) => `**The change itself was not tried in the browser**${evidence.tryout ? `: ${sentence(oneLine(evidence.tryout.why, 240))}` : '.'}`;

export const allPassed = (evidence) => evidence?.status === 'passed' && Number.isInteger(evidence.total) && evidence.total > 0
  && evidence.counts?.pass === evidence.total && evidence.checksChanged !== true && !isUntried(evidence);

export function quickLook(evidence) {
  const { tryout: _, untried: __, screenshots: ___, ...pages } = evidence;
  const counts = pages.counts ?? {};
  const say = pages.status === 'error' || pages.checksChanged === true || pages.warned?.length > 0 || pages.covered?.length > 0 || ['fail', 'notRun', 'notCompared'].some((k) => counts[k] > 0);
  return say ? browserLine({ ...pages, worked: [], before: [] }).replace(/^\*\*(?:Tried in the browser:|Not tried in the browser\.)\*\*/, '**Quick look at the main pages:**') : '';
}

export function browserLine(evidence) {
  if (!evidence) return '';
  const { status, tryout } = evidence;
  if (tryout?.status === 'not-needed') {
    return [`**In the browser:** nothing to try. ${sentence(upper(oneLine(tryout.why, 240)))}`, quickLook(evidence), evidence.screenshots ? SCREENSHOTS_MARK : ''].filter(Boolean).join('\n\n');
  }
  if (status === 'fork') return '**Not tried in the browser.**';
  const counts = evidence.counts ?? {};
  if ((status === 'passed' || status === 'failed') && Number.isInteger(evidence.total) && evidence.total > 0) {
    const notCompared = Array.isArray(evidence.notCompared) ? evidence.notCompared : [];
    const failed = (Array.isArray(evidence.failed) ? evidence.failed : []).filter((n) => !notCompared.includes(n));
    const notRun = (Array.isArray(evidence.notRun) ? evidence.notRun : []).filter((n) => !(evidence.coveredChecks ?? []).includes(n));
    const worked = Array.isArray(evidence.worked) ? evidence.worked : [];
    const warned = Array.isArray(evidence.warned) ? evidence.warned : [];
    const before = Array.isArray(evidence.before) ? evidence.before : [];
    const covered = Array.isArray(evidence.covered) ? evidence.covered : [];
    const warnings = counts.warn ?? 0;
    const row = (label, text) => (text ? `- **${label}:** ${text}` : '');
    const rows = [
      row('Worked', andList(worked.map((n) => oneLine(n, 80)))),
      row(warned.length === 1 ? 'Warning' : 'Warnings', names(warned, 160, '; ')),
      row('There before this pull request too', names(before, 160, '; ')),
      row('Covered by a window, so not looked at', names(covered)),
      row('Failed', names(failed)),
      row('Failed, not compared with the base', names(notCompared)),
      row('Not run', names(notRun)),
    ].filter(Boolean);
    const head = `**Tried in the browser:** ${counts.pass ?? 0} of ${evidence.total} checks passed${warnings ? `, ${warnings} warning${warnings === 1 ? '' : 's'}` : ''}.`;
    return [[head, ...rows].join('\n'), isUntried(evidence) ? untriedLine(evidence) : '', evidence.checksChanged === true ? (evidence.ownCommand === true ? COMMAND_CHANGED : CHECKS_CHANGED) : '', evidence.screenshots ? SCREENSHOTS_MARK : ''].filter(Boolean).join('\n\n');
  }
  const bare = typeof evidence.line === 'string' ? evidence.line.replace(/^Live check: /, '') : '';
  const reason = bare.replace(/^required(, but |; )/, '');
  const old = oneLine(reason, 600);
  if (!old) return '';
  return reason === bare ? `**Tried in the browser:** ${old}` : `**Not tried in the browser.** ${sentence(upper(old))}`;
}

export function cleanSentence(lenses, evidence) {
  if (evidence?.tryout?.status === 'done') return 'Nothing to change before merge.';
  const words = lenses.map((l) => l.toLowerCase());
  const list = andList(words);
  const browser = allPassed(evidence) ? `, and all ${evidence.total} browser checks passed` : '';
  const what = isUntried(evidence) ? 'Nothing to change in the code' : 'Nothing to change';
  return list ? `${what}. ${upper(list)} ${words.length > 1 ? 'are' : 'is'} fine${browser}.` : `${what}.`;
}
