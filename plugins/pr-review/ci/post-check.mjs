// Usage: --result <dir> --pr <url> --head <sha> --repo <owner/name> --fork <true|false> [--comment-only true] [--budget <json>] [--note <text>] [--next <text>] [--who <file>] [--outputs <file>] [--key <text>] [--login <name>].
// Usage: --neutral true --head <sha> --repo <owner/name> --title <text> --summary <text> [--login <name>].
// Exit: 0 once the check is published or an earlier failed check is kept, 1 when the check-run call fails or the earlier check cannot be read, 2 on a bad argument, 3 when the check is published and the job is worth a re-run.
import { readFileSync, statSync, mkdtempSync, writeFileSync, appendFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { parseOutcomeText, checkFor, cleanReason } from './outcome.mjs';
import { COMMAND_TEXT } from './conflict/texts.mjs';
import { FIX_MARK, PUSH } from '../assemble/voice.mjs';
import { parseHeld, budgetCheck } from './budget.mjs';

const MAX_OUTCOME_BYTES = 1024;
const MAX_VERDICT_BYTES = 1024 * 1024;

function arg(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

function readOutcome(dir) {
  const file = join(dir, 'outcome.json');
  let text;
  try {
    if (statSync(file).size > MAX_OUTCOME_BYTES) return { invalid: 'the outcome file is larger than 1024 bytes' };
    text = readFileSync(file, 'utf8');
  } catch { return null; }
  const parsed = parseOutcomeText(text);
  return parsed.ok ? parsed.outcome : { invalid: parsed.error };
}

function readVerdictField(dir) {
  const file = join(dir, 'verdict.json');
  try {
    if (statSync(file).size > MAX_VERDICT_BYTES) return undefined;
    const v = JSON.parse(readFileSync(file, 'utf8'))?.verdict;
    return typeof v === 'string' && /^[a-z_]{1,32}$/.test(v) ? v : undefined;
  } catch { return undefined; }
}

export function readState(dir) {
  try {
    const file = join(dir, 'checked.json');
    if (statSync(file).size > MAX_VERDICT_BYTES) return undefined;
    const v = JSON.parse(readFileSync(file, 'utf8'));
    const state = typeof v?.state === 'string' ? v.state : v?.notFullyChecked === true ? 'unchecked' : undefined;
    return { state, small: Number.isInteger(v?.small) && v.small > 0 ? v.small : 0 };
  } catch { return {}; }
}

const MAX_NOTE = 1000;
const MAX_SUMMARY = 20000;
const DISMISS_LINE = 'To merge before a new review, a maintainer dismisses this review: ⋯ on the review › Dismiss review.';

const CLOSING_MARK = '<!-- worca:closing -->';
const PICTURE_RE = /<!-- worca:picture:([1-9]\d?) -->/g;
const SCREENSHOTS_RE = /(\n\n| )?<!-- worca:screenshots -->/;
const FIX_TEXT = ` Someone with write access can also comment \`${COMMAND_TEXT}\`, and I'll try to fix it.`;
const MAX_NEXT = 300;
const SERVER_RE = /^https:\/\/[A-Za-z0-9.-]+(:\d+)?$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const RUN_RE = /^[1-9][0-9]{0,19}$/;

export function runUrlOf(env) {
  return SERVER_RE.test(env.GITHUB_SERVER_URL ?? '') && REPO_RE.test(env.GITHUB_REPOSITORY ?? '') && RUN_RE.test(env.GITHUB_RUN_ID ?? '')
    ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}` : null;
}

export function picturesUrlOf(env) {
  const run = runUrlOf(env);
  return run && RUN_RE.test(env.PR_REVIEW_PICTURES ?? '') ? `${run}/artifacts/${env.PR_REVIEW_PICTURES}` : null;
}

export function placeText(summary, { tail = '', next = '', runUrl = null, picturesUrl = null, fixes = false } = {}) {
  const lines = String(summary).replace(FIX_MARK, fixes ? FIX_TEXT : '').replace(PICTURE_RE, (_, n) => (picturesUrl ? ` [Screenshot](${picturesUrl}#p${n})` : '')).replace(SCREENSHOTS_RE, (_, gap = '') => (picturesUrl ? `${gap}[See the screenshots](${picturesUrl})` : runUrl ? `${gap}[Download the screenshots](${runUrl}) (at the bottom of the page, under Artifacts)` : '')).split('\n');
  const at = lines.findIndex((l) => l === CLOSING_MARK || l.endsWith(` ${CLOSING_MARK}`));
  if (at < 0) return lines.join('\n');
  const rest = lines[at].replace(CLOSING_MARK, '').trim();
  const has = rest === PUSH || rest.endsWith(` ${PUSH}`);
  const before = has ? rest.slice(0, rest.length - PUSH.length).trim() : rest;
  const text = [before, tail || (has ? next || PUSH : '')].filter(Boolean).join(' ');
  if (text) lines[at] = text;
  else lines.splice(at, lines[at + 1] === '' ? 2 : 1);
  return lines.join('\n');
}

const CONFLICT_RE = /Please (merge `[^`\n]{1,90}` into your branch, fix the conflict and push\.)/;
const LEFT = { approval: ['⏳', 'but needs an approval'], work: ['⚠️', 'but not ready to merge'], unknown: ['⚠️', 'but the approval could not be checked'] };
const SMALL_LEFT = { approval: 'and needs an approval', work: 'and not ready to merge', unknown: 'and the approval could not be checked' };
const SMALL_TITLE = /^(#+ ⚠️ [^\n]*\d small problems? to fix(?: \([^)\n]*\))?)$/m;
const SIGNATURE_RE = /\n\nYours,<br>[^\n]*(?:\n\n[^\n]*)?\s*$/;
const ROOM = 2500;

function readWho(file) {
  try {
    const w = JSON.parse(readFileSync(file, 'utf8'));
    return typeof w?.sentence === 'string' && (w.asked === null || Array.isArray(w.asked)) ? w : null;
  } catch { return null; }
}

export function withWho(summary, who, max = MAX_SUMMARY) {
  let text = summary.replace(/<!-- worca:(asked|approved)/g, '<\u200b!-- worca:$1');
  if (!who) return text;
  if (LEFT[who.left]) {
    text = text.replace(/^(#+ )✅ ([^\n]*)/, (_, hash, title) => `${hash}${LEFT[who.left][0]} ${title.replace(/, nothing blocks the merge$/, '')}, ${LEFT[who.left][1]}`)
      .replace(SMALL_TITLE, (title) => `${title}, ${SMALL_LEFT[who.left]}`)
      .replace(/^Nothing blocks the merge/m, 'The code review found nothing that blocks the merge');
  }
  if (who.left === 'work') text = text.replace(/^Nothing is left to change before merge\./m, 'The code review found nothing left to change.');
  if (who.lead && CONFLICT_RE.test(text)) text = text.replace(CONFLICT_RE, (_, rest) => `${who.lead}please ${rest}`);
  else if (who.sentence) {
    const lines = text.split('\n');
    const at = lines.findIndex((l) => l === CLOSING_MARK || l.endsWith(` ${CLOSING_MARK}`));
    const heading = lines.slice(0, 5).findIndex((l) => /^#+ /.test(l));
    if (text.length + lines.length + ROOM > max) lines.splice(heading + 1, 0, '', who.sentence, '');
    else if (at >= 0) lines.splice(at, 0, who.sentence, '');
    const signature = at < 0 ? SIGNATURE_RE.exec(text) : null;
    text = at >= 0 || lines.includes(who.sentence) ? lines.join('\n')
      : signature ? `${text.slice(0, signature.index)}\n\n${who.sentence}${signature[0]}` : `${text}\n\n${who.sentence}`;
  }
  return who.asked ? `<!-- worca:asked ${who.asked.join(' ') || 'none'} -->\n${text}` : text;
}

function postedCopyOf(dir, { commentOnly, note, next, runUrl, picturesUrl, fixes, who }) {
  try {
    const file = join(dir, 'verdict.json');
    if (statSync(file).size > MAX_VERDICT_BYTES) return null;
    const obj = JSON.parse(readFileSync(file, 'utf8'));
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
    const own = obj.ownText === true;
    if (!own && !commentOnly && note === undefined && !who) return null;
    const out = { ...obj };
    if (commentOnly) out.verdict = 'comment';
    const tail = note === undefined ? '' : [note && obj.verdict === 'request_changes' && !commentOnly ? DISMISS_LINE : '', note].filter(Boolean).join('\n');
    if (own) {
      const summary = withWho(String(obj.summary ?? ''), who);
      const placed = placeText(summary, { tail, next, runUrl, picturesUrl, fixes }).slice(0, MAX_SUMMARY);
      out.summary = tail && !summary.includes(CLOSING_MARK)
        ? `${placed.slice(0, Math.max(0, MAX_SUMMARY - tail.length - 2))}\n\n${tail}` : placed;
    } else if (tail) {
      const head = String(obj.summary ?? '').slice(0, Math.max(0, MAX_SUMMARY - tail.length - 2));
      out.summary = `${head}\n\n${tail}`;
    } else if (note === undefined && !who && obj.verdict === 'comment') return null;
    if (!own) {
      const n = Array.isArray(obj.issues) ? obj.issues.length : 0;
      out.summary = withWho(String(out.summary ?? '').trim() || (n ? `${n} finding${n === 1 ? '' : 's'}.` : 'No findings.'), who).slice(0, MAX_SUMMARY);
    }
    const path = join(mkdtempSync(join(tmpdir(), 'pr-review-post-')), 'verdict.json');
    writeFileSync(path, JSON.stringify(out));
    return path;
  } catch { return null; }
}

export function posterSlugs(login) {
  const own = String(login ?? '').toLowerCase().replace(/\[bot\]$/i, '');
  return [...new Set([...(own ? [own] : []), 'github-actions'])];
}

export function earlierDecision(stdout, slugs) {
  let data;
  try { data = JSON.parse(String(stdout ?? '')); } catch { return { ok: false, error: 'the earlier PR review checks are not valid JSON' }; }
  const runs = data?.check_runs;
  if (!Array.isArray(runs)) return { ok: false, error: 'the earlier PR review checks are not a list' };
  if (!(data.total_count <= runs.length)) return { ok: false, error: 'the earlier PR review checks are more than one page' };
  const kept = runs.filter((c) => c?.name === 'PR review' && c.status === 'completed' && c.conclusion && c.conclusion !== 'neutral'
    && slugs.includes(String(c.app?.slug ?? '').toLowerCase()));
  kept.sort((a, b) => String(b.completed_at ?? '').localeCompare(String(a.completed_at ?? '')));
  return { ok: true, conclusion: kept[0]?.conclusion ?? null };
}

function appendSummary(text) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (!file) return;
  try { appendFileSync(file, `${text}\n`); } catch {}
}

export async function main(argv, { spawn = spawnSync } = {}) {
  const login = arg(argv, '--login');
  if (arg(argv, '--neutral') === 'true') {
    const nHead = arg(argv, '--head');
    const nRepo = arg(argv, '--repo');
    const title = arg(argv, '--title');
    const summary = arg(argv, '--summary');
    if (!/^[0-9a-f]{40}$/i.test(nHead ?? '') || !/^[\w.-]+\/[\w.-]+$/.test(nRepo ?? '') || !title || !summary) {
      process.stderr.write('post-check: --neutral needs a 40-hex --head, an owner/name --repo, --title and --summary\n');
      return 2;
    }
    return publish(spawn, nRepo, nHead, { conclusion: 'neutral', title, summary }, { login });
  }
  const result = arg(argv, '--result');
  const pr = arg(argv, '--pr');
  const head = arg(argv, '--head');
  const repo = arg(argv, '--repo');
  const fork = arg(argv, '--fork') === 'true';
  const commentOnly = arg(argv, '--comment-only') === 'true';
  const note = arg(argv, '--note');
  const next = arg(argv, '--next');
  const outputsFile = arg(argv, '--outputs');
  const who = arg(argv, '--who') ? readWho(arg(argv, '--who')) : null;
  if (note !== undefined && (note.length > MAX_NOTE || /\0/.test(note))) {
    process.stderr.write(`post-check: --note is longer than ${MAX_NOTE} characters\n`);
    return 2;
  }
  if (next !== undefined && (next.length > MAX_NEXT || /\0/.test(next))) {
    process.stderr.write(`post-check: --next is longer than ${MAX_NEXT} characters\n`);
    return 2;
  }
  if (!result || !pr || !/^[0-9a-f]{40}$/i.test(head ?? '') || !/^[\w.-]+\/[\w.-]+$/.test(repo ?? '')) {
    process.stderr.write('post-check: --result, --pr, a 40-hex --head and an owner/name --repo are required\n');
    return 2;
  }

  let held = null;
  try { held = parseHeld(arg(argv, '--budget')); } catch {
    process.stderr.write('post-check: --budget is not a valid budget decision\n');
    return 2;
  }

  let outcome = null;
  let outputsFailed = false;
  let post;
  let verdictField;
  if (held && !fork) return publish(spawn, repo, head, { conclusion: 'neutral', ...budgetCheck(held) }, { login });
  if (!fork) {
    outcome = readOutcome(result);
    if (outcome?.outcome === 'verdict') {
      const posted = postedCopyOf(result, { commentOnly, note, next: next ?? '', runUrl: runUrlOf(process.env), picturesUrl: picturesUrlOf(process.env), fixes: process.env.PR_REVIEW_FIX_CONFLICTS === 'true', who }) || join(result, 'verdict.json');
      const key = arg(argv, '--key');
      const r = spawn('worca', ['pr', 'post', '--pr', pr, '--verdict', posted, '--head', head, '--json',
        ...(key ? ['--key', key] : []), ...(login ? ['--as', login] : [])], { encoding: 'utf8' });
      let json = {};
      try { json = JSON.parse(String(r.stdout ?? '')) ?? {}; } catch { json = {}; }
      const exit = r.status ?? 1;
      const err = String(r.stderr ?? '');
      const last = err.split('\n').map((l) => l.trim()).filter(Boolean).at(-1) ?? '';
      const reason = cleanReason(typeof json.error === 'string' && json.error ? json.error : last.replace(/^worca: /, ''));
      if (reason) process.stderr.write(`post-check: worca pr post: ${reason}\n`);
      const event = String(json.event ?? json.postedEvent ?? json.review?.event ?? '');
      if (outputsFile && json.ok && (json.posted || json.alreadyPosted) && /^[A-Z_]{1,32}$/.test(event)) {
        try { appendFileSync(outputsFile, `posted=true\nevent=${event}\nalready=${json.alreadyPosted === true}\n`); } catch (e) {
          outputsFailed = true;
          process.stderr.write(`::error::PR review: the step outputs file could not be written (${cleanReason(e.message)}), so the next steps do not know the review was posted\n`);
        }
      }
      if (outputsFile && json.skipped === 'superseded') {
        try { appendFileSync(outputsFile, 'superseded=true\n'); } catch {}
      }
      post = { exit, json, reason, mismatch: exit === 2 && /Unknown option '--/.test(err) };
      verdictField = readVerdictField(dirname(posted));
    }
  }

  const check = checkFor({ fork, outcome, post, verdictField, ...readState(result) });
  const code = publish(spawn, repo, head, check, { login });
  return code === 0 && (check.retry || outputsFailed) ? 3 : code;
}

function publish(spawn, repo, head, check, { login } = {}) {
  if (check.conclusion === 'neutral' && !check.review) {
    const read = spawn('gh', ['api', `repos/${repo}/commits/${head}/check-runs?check_name=PR%20review&filter=all&per_page=100`], { encoding: 'utf8' });
    const earlier = read.status === 0 ? earlierDecision(read.stdout, posterSlugs(login)) : { ok: false, error: `the check-runs read failed (exit ${read.status ?? 'none'})` };
    if (!earlier.ok) {
      const reason = cleanReason(earlier.error);
      process.stderr.write(`post-check: the earlier PR review check could not be read, so no neutral check was published: ${reason}\n`);
      appendSummary(`PR review: no neutral check was published, because the earlier check could not be read: ${reason}`);
      return 1;
    }
    if (earlier.conclusion === 'failure') {
      const line = `PR review: not published: ${cleanReason(check.title)}. The earlier result stays: this commit already has a failed PR review check.`;
      process.stdout.write(`${line}\n`);
      appendSummary(line);
      return 0;
    }
  }
  const gh = spawn('gh', [
    'api', `repos/${repo}/check-runs`, '-X', 'POST',
    '-f', 'name=PR review',
    '-f', `head_sha=${head}`,
    '-f', 'status=completed',
    '-f', `conclusion=${check.conclusion}`,
    '-f', `output[title]=${check.title}`,
    '-f', `output[summary]=${check.summary}`,
  ], { encoding: 'utf8' });
  if (gh.status !== 0) {
    process.stderr.write(`post-check: the check-run call failed (exit ${gh.status ?? 'none'})\n`);
    return 1;
  }
  process.stdout.write(`PR review: ${check.conclusion}: ${check.title}\n`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then((c) => process.exit(c));
}
