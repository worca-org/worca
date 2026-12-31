import { smallCount } from '../assemble/voice.mjs';

export const OUTCOME_VERSION = 1;
const MAX_OUTCOME_BYTES = 1024;
const OUTCOMES = ['verdict', 'none', 'stopped'];
const SKIPS = {
  docsOnly: 'No review needed: only documentation changed',
  paths: 'No review needed: only files the project leaves out changed',
  maxChangedLines: 'No review: the change is too large',
  empty: 'No review needed: nothing changed against the base branch',
};
export const SKIP_RULES = Object.keys(SKIPS);
const REASONS = [null, 'paused', 'failed', ...SKIP_RULES];
const KEYS = ['version', 'outcome', 'reason', 'runExit'];

export function outcomeOfRun({ exitCode, pipelineDir, verdicts, skipRule = null }) {
  const valid = Number.isInteger(exitCode) && exitCode >= 0 && exitCode <= 255;
  const runExit = valid ? exitCode : 255;
  const make = (outcome, reason) => ({ version: OUTCOME_VERSION, outcome, reason, runExit });
  if (!valid || !pipelineDir) return make('stopped', 'failed');
  if (runExit === 3) return make('stopped', 'paused');
  if (runExit !== 0) return make('stopped', 'failed');
  return (verdicts?.length ?? 0) > 0 ? make('verdict', null) : make('none', SKIP_RULES.includes(skipRule) ? skipRule : null);
}

export function pipelineDirOf(logText) {
  const lines = String(logText ?? '').split(/\r?\n/);
  let found = null;
  for (const line of lines) {
    const m = /^Pipeline directory: (.+)$/.exec(line);
    if (m) found = m[1];
  }
  return found;
}

export function parseOutcomeText(text) {
  const raw = String(text ?? '');
  if (Buffer.byteLength(raw, 'utf8') > MAX_OUTCOME_BYTES) return { ok: false, error: 'the outcome file is larger than 1024 bytes' };
  let obj;
  try { obj = JSON.parse(raw); } catch { return { ok: false, error: 'the outcome file is not valid JSON' }; }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, error: 'the outcome must be a JSON object' };
  if (obj.version !== OUTCOME_VERSION) return { ok: false, error: 'the outcome version is not 1' };
  if (!OUTCOMES.includes(obj.outcome)) return { ok: false, error: 'the outcome is not verdict, none or stopped' };
  if (!REASONS.includes(obj.reason)) return { ok: false, error: 'the reason is not a known one' };
  if (!Number.isInteger(obj.runExit) || obj.runExit < 0 || obj.runExit > 255) return { ok: false, error: 'the run exit is not a number from 0 to 255' };
  const extra = Object.keys(obj).find((k) => !KEYS.includes(k));
  if (extra !== undefined) return { ok: false, error: `the outcome has an unknown key: ${extra.slice(0, 40)}` };
  return { ok: true, outcome: { version: obj.version, outcome: obj.outcome, reason: obj.reason, runExit: obj.runExit } };
}

const CONTROL = /[\u0000-\u001F\u007F-\u009F]/g;
export const cleanReason = (text) => String(text ?? '').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);

const REVIEWED = {
  changes: 'Reviewed: a change is needed before merge',
  held: 'Not reviewed yet: a change is needed first',
  failed: 'Reviewed: a browser check failed',
  conflict: 'Reviewed: conflict with the base branch',
  unchecked: 'Reviewed: not fully checked',
  unreviewed: 'No area of this change was reviewed',
  small: 'Reviewed: small problems to fix',
};

const LOOK_FIRST = ['failed', 'conflict', 'unchecked', 'unreviewed'];

const POSTED = 'The review is posted on the pull request.';

export function checkFor({ fork, outcome, post, verdictField, state, small }) {
  const why = post?.reason ? ` Reason: ${cleanReason(post.reason)}` : '';
  const res = (conclusion, title, summary, extra = {}) => ({ conclusion, title, summary, ...extra });
  const reviewed = (summary) => res(LOOK_FIRST.includes(state) ? 'neutral' : 'success', state === 'small' && small ? `Reviewed: ${smallCount(small, 0)} to fix` : Object.hasOwn(REVIEWED, state ?? '') ? REVIEWED[state] : 'Reviewed', summary, { review: true });
  if (fork) return res('neutral', 'Not reviewed: pull requests from forks are not reviewed', 'Pull requests from forks are not reviewed.');
  if (!outcome) return res('neutral', 'Review not available', 'The review run left no result.');
  if (outcome.invalid !== undefined) return res('failure', 'The review result did not validate', 'The review run left a result that did not validate, so nothing was posted.');
  if (outcome.outcome === 'stopped') {
    if (outcome.reason === 'paused') return res('neutral', 'Review stopped: the cost limit or an error paused it', 'The review run was paused before it finished.');
    return res('neutral', 'Review not available', 'The review run did not finish.');
  }
  if (outcome.outcome === 'none') {
    const skip = SKIPS[outcome.reason];
    if (skip) return res('neutral', skip, 'What is skipped is set in `gate.json`, under `skip`. No reviewer was started.');
    return res('neutral', 'No review: the run wrote none', 'The run wrote no review for this pull request.');
  }
  if (post?.mismatch) return res('failure', 'Not posted: the Worca image and the plugin do not match', `\`worca pr post\` refused an option it does not know: the image and the plugin come from different Worca versions. Set PR_REVIEW_IMAGE to a newer image.${why}`);
  if (post?.exit === 1 && post.json?.unread) return res('neutral', 'Review not posted: the pull request could not be read', `The review could not be posted because the pull request could not be read.${why}`, { retry: true });
  if (post?.exit === 2) return res('failure', 'The review result did not validate', `The review did not validate, so nothing was posted.${why}`);
  if (post?.exit === 3 && post.json?.skipped === 'superseded') return res('neutral', 'Superseded: the pull request has moved on', `The pull request has a newer head, so this review was not posted.${why}`);
  if (post?.exit === 3 && post.json?.skipped === 'closed') return res('neutral', 'Closed: the pull request is closed or merged', `The pull request is closed or merged, so this review was not posted.${why}`);
  if (post?.exit !== 0) return res('neutral', 'Review not posted', `The review could not be posted.${why}`);
  const json = post.json;
  if (json?.alreadyPosted === true) {
    const stays = 'A review of this head is already on the pull request; the earlier review stays.';
    if (json.event === 'REQUEST_CHANGES') return res('failure', 'Changes requested', `The review asks for changes. ${stays}`);
    if (json.event === 'COMMENT') return reviewed(`The pull request was reviewed. ${stays}`);
    return res('neutral', 'Reviewed earlier', stays);
  }
  if (json?.event === 'REQUEST_CHANGES' || verdictField === 'request_changes') return res('failure', 'Changes requested', `The review asks for changes. ${POSTED}`);
  return reviewed(`The review run finished. ${POSTED}`);
}
