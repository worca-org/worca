import { areaName, cleanText } from './merge.mjs';
import { lensesOf } from './score.mjs';

export const VOICE_DEFAULT = { version: 1, signature: 'Worca Reviewer', tone: 'warm' };
export const LABELS = { critical: "Let's pause here", major: 'Before we merge', minor: 'An idea', suggestion: 'An idea' };
export const POINTS_MARK = '<!-- worca:points -->';
export const PUSH = "Push the fix whenever you're ready.";
export const SCREENSHOTS_MARK = '<!-- worca:screenshots -->';
const LABEL_SEVERITY = { [LABELS.critical]: 'critical', [LABELS.major]: 'major', [LABELS.minor]: 'minor' };
const FALLBACK_NEXT = { critical: 'Could you fix this before anything else?', major: 'Could you fix this before we merge?', minor: 'Would you like to change this?', suggestion: 'Would you like to change this?' };
const OPENINGS = {
  critical: "Let's look at this change together before anything else.",
  blocking: "You're close; one change is needed before merge.",
  good: 'This looks good, with a small idea to consider.',
  other: "Here's what the review found.",
};
const CONSEQUENCE_TAIL = /\n*Consequence: [^\n]*\n\n<!-- pr-review:issue [0-9a-f]{12} -->$/;
const SHOWN_NAMES = 3;

export function validateVoice(obj) {
  const errors = [];
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, errors: ['voice.json: must be a JSON object'] };
  if (obj.version !== 1) errors.push('voice.json: "version" must be 1');
  for (const k of Object.keys(obj)) if (!['version', 'signature', 'tone'].includes(k)) errors.push(`voice.json: unknown key "${k}"`);
  if (obj.signature !== undefined && (typeof obj.signature !== 'string' || obj.signature.length > 60)) errors.push('voice.json: "signature" must be text of at most 60 characters');
  if (obj.tone !== undefined && obj.tone !== 'warm' && obj.tone !== 'plain') errors.push('voice.json: "tone" must be warm or plain');
  return errors.length ? { ok: false, errors } : { ok: true, value: { signature: obj.signature ?? VOICE_DEFAULT.signature, tone: obj.tone ?? VOICE_DEFAULT.tone } };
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
const upper = (s) => (s ? `${s[0].toUpperCase()}${s.slice(1)}` : s);
const sentence = (s) => (s && !/[.?!]$/.test(s) ? `${s}.` : s);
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

export function lineComment(issue) {
  const cause = oneLine(String(issue.detail ?? '').replace(CONSEQUENCE_TAIL, ''), 400);
  const effect = sentence(lower(oneLine(issue.consequence, 400)));
  return [
    `**${LABELS[issue.severity] ?? LABELS.minor} · ${areaOf(issue)}**`,
    `**${titleOf(issue)}**${cause ? ` ${cause}` : ''}`,
    ...(effect ? [`**Effect:** ${effect}`] : []),
    `**Next step:** ${lower(nextOf(issue))}`,
    `<!-- pr-review:issue ${issue.id} -->`,
  ].join('\n\n');
}

const quote = (p) => `\`${cleanText(String(p).replace(/[\u0000-\u001f\u007f`]/g, ' ')).slice(0, 80)}\``;

export function pointLine(issue) {
  const label = `**${LABELS[issue.severity] ?? LABELS.minor}:**`;
  return issue.location
    ? `${label} ${quote(issue.location)}: ${lower(titleOf(issue))} ${nextOf(issue)}`
    : `${label} ${titleOf(issue)} ${nextOf(issue)}`;
}

export function openingOf({ opening, state }) {
  return oneLine(opening, 200) || OPENINGS[state] || OPENINGS.other;
}

export function lightOf({ light, issues = [], rechecking = false, held = false, tone = 'warm' }) {
  if (rechecking || held || tone === 'plain') return '';
  if (issues.some((i) => i.severity === 'critical' || lensesOf(i).includes('security'))) return '';
  return oneLine(light, 120);
}

export function signatureLine(voice) {
  const sig = oneLine(voice?.signature, 60).replace(/[*_`\\]/g, '').trim();
  return sig ? `Yours,<br>**${sig}**` : '';
}

const names = (list) => {
  const shown = list.slice(0, SHOWN_NAMES).map((n) => oneLine(n, 80)).join(', ');
  return list.length > SHOWN_NAMES ? `${shown}, and ${list.length - SHOWN_NAMES} more` : shown;
};

export function browserLine(evidence) {
  if (!evidence) return '';
  const { status } = evidence;
  const counts = evidence.counts ?? {};
  if ((status === 'passed' || status === 'failed') && Number.isInteger(evidence.total) && evidence.total > 0) {
    const notCompared = Array.isArray(evidence.notCompared) ? evidence.notCompared : [];
    const failed = (Array.isArray(evidence.failed) ? evidence.failed : []).filter((n) => !notCompared.includes(n));
    const notRun = Array.isArray(evidence.notRun) ? evidence.notRun : [];
    const passed = (counts.pass ?? 0) + (counts.warn ?? 0);
    return [`**Browser:** ${passed} of ${evidence.total} checks passed.${passed > 0 ? " Checked in the pull request's own run." : ''}`,
      failed.length ? `Failed: ${names(failed)}.` : '',
      notCompared.length ? `Failed, not compared with the base: ${names(notCompared)}.` : '',
      notRun.length ? `Not run: ${names(notRun)}.` : '',
      evidence.screenshots ? SCREENSHOTS_MARK : ''].filter(Boolean).join(' ');
  }
  const bare = typeof evidence.line === 'string' ? evidence.line.replace(/^Live check: /, '') : '';
  const reason = bare.replace(/^required(, but |; )/, '');
  const old = oneLine(reason, 600);
  if (!old) return '';
  return reason === bare ? `**Browser:** ${old}` : `**Browser:** not checked. ${sentence(upper(old))}`;
}

export function cleanSentence(lenses, evidence) {
  const words = lenses.map((l) => l.toLowerCase());
  const list = words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0] ?? '';
  const browser = evidence?.status === 'passed' && Number.isInteger(evidence.total) && evidence.total > 0 ? `, and all ${evidence.total} browser checks passed, checked in the pull request's own run` : '';
  return list ? `Nothing to change. ${upper(list)} ${words.length > 1 ? 'are' : 'is'} fine${browser}.` : 'Nothing to change.';
}
