// Usage: node notify.mjs review --result DIR --number N --head SHA --base-ref REF --asked LIST --out FILE | pause --number N --head SHA --base-ref REF --text TEXT, with GH_TOKEN, GITHUB_REPOSITORY and PR_REVIEW_LOGIN in the environment (pause: POST_TOKEN too). Exit: 0, also when GitHub or the setting cannot be read (nobody is tagged then); 2 a bad argument.
import { appendFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { commentApprovers, MARKER, ownReviews } from './approvals.mjs';
import { githubClient } from './threads.mjs';
import { approvalPathsOf, approvalStateOf, canApprove, latestReviews, missingConditions, readConfig, readResultFiles, toolsOf } from './labels.mjs';
import { DEFAULT_CRITERIA_DIR } from './labels-config.mjs';
import { MAX_NOTIFY_BYTES, NOBODY, REASONS, isLogin, notifyPathOf, parseNotifyText } from './notify-config.mjs';
import { readState } from './post-check.mjs';
import { quote } from '../assemble/voice.mjs';

export const askedMark = (asked) => `<!-- worca:asked ${asked.join(' ')} -->`;

const SHA = /^[0-9a-f]{40}$/;
const BASE_REF = /^[A-Za-z0-9._/][A-Za-z0-9._/-]{0,199}$/;
const NUMBER = /^[1-9][0-9]{0,9}$/;
const ASKED = /^<!-- worca:asked ([a-z -]{1,60}) -->$/;
const SEVERE = ['critical', 'major'];
const FAILED = ['failure', 'timed_out'];
const CAN_LABEL = ['admin', 'maintain', 'write', 'triage'];
const SHOWN_FILES = 3;

const lower = (v) => String(v ?? '').toLowerCase();
const same = (a, b) => lower(a) === lower(b);
const one = (v) => String(v ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 300);
const andList = (list) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0] ?? '');
const at = (logins) => logins.map((l) => `@${l}`).join(' ');
const capital = (s) => `${s[0].toUpperCase()}${s.slice(1)}`;
const isBotUser = (u) => u?.type === 'Bot' || lower(u?.login).endsWith('[bot]');

export function workOf({ severe = 0, failedBrowser = false, failedChecks = [], conflict = false, base, bot = false }) {
  const work = [];
  if (severe) work.push(severe === 1 ? 'make the change that is needed before the merge' : `make the ${severe} changes that are needed before the merge`);
  if (failedBrowser) work.push('look at the browser check that failed');
  if (failedChecks.length) work.push(`look at the failed check${failedChecks.length > 1 ? 's' : ''} ${andList(failedChecks.slice(0, SHOWN_FILES).map(quote))}`);
  if (conflict) work.push(`merge ${quote(base)} into ${bot ? 'its' : 'your'} branch, fix the conflict and push`);
  return work;
}

export function planOf({ config, author, bot, work, unnamed = [], state, conflictOnly, approval, before: known = [] }) {
  const before = known ?? [];
  const active = [...(approval.missing || approval.unknown ? ['approval'] : []), ...(bot && work.length ? ['bot-author'] : [])];
  const asked = active.filter((r) => before.includes(r) && !(r === 'approval' && approval.ended));
  const reason = work.length ? (bot ? 'bot-author' : null) : approval.missing ? 'approval' : null;
  if (!work.length && approval.unknown) return { sentence: 'I could not tell whether this pull request needs an approval from a maintainer.', lead: '', left: 'unknown', asked: known && active.filter((r) => before.includes(r)) };
  const turn = reason === 'approval' ? approval.alone : true;
  const tagged = known && reason && turn && config.maintainersFor.includes(reason) && !asked.includes(reason)
    ? config.maintainers.filter((m) => !has(approval.here, m) && (reason !== 'approval' || has(approval.able, m))) : [];
  if (tagged.length) asked.push(reason);
  const out = { sentence: '', lead: '', left: null, asked: known && asked };
  if (reason === 'approval') {
    const more = approval.files.length - SHOWN_FILES;
    const files = andList([...approval.files.slice(0, SHOWN_FILES).map(quote), ...(more > 0 ? [`${more} more`] : [])]);
    const start = tagged.length > 1 ? `${at(tagged)}, this needs an approval from one of you` : tagged.length ? `${at(tagged)}, this needs your approval` : `${approval.why ? `${approval.why} ` : ''}This ${turn ? '' : 'also '}needs an approval from a maintainer`;
    return { ...out, left: 'approval', sentence: `${start}, because it changes ${files}.` };
  }
  if (!work.length) return out;
  const todo = andList(work);
  if (bot) {
    const start = tagged.length ? `${at(tagged)}, the author of this pull request is a bot, so ${tagged.length > 1 ? 'one of you' : 'you'}` : 'The author of this pull request is a bot, so a maintainer';
    return { ...out, left: 'work', sentence: `${start} ${tagged.length === 1 ? 'have' : 'has'} to take over: please ${todo}.` };
  }
  const tag = config.author && isLogin(author);
  const open = tag || state === 'ready' ? todo : andList(unnamed);
  if (!open) return out;
  return { ...out, left: 'work', sentence: tag ? `@${author}, please ${open}.` : `${capital(`please ${open}`)}.`, lead: tag && conflictOnly ? `@${author}, ` : '' };
}

const has = (list, v) => list.some((x) => same(x, v));

const storedReasons = (stored) => String(stored ?? '').split(',').filter((r) => REASONS.includes(r));

function markOf(review) {
  const lines = (review?.body ?? '').split('\n', 5).map((l) => l.trim());
  const marked = ASKED.exec(lines[lines[2] === '### Worca review' ? 4 : 2] ?? '')?.[1];
  return marked === undefined ? null : marked.split(' ').filter((r) => REASONS.includes(r));
}

export function askedBefore(stored, own) {
  return markOf(own.at(-1)) ?? (stored ? storedReasons(stored) : own.map(markOf).filter(Boolean).at(-1) ?? []);
}

const configFor = (config, author) => (has(config.maintainers, author) ? NOBODY : config);

async function readNotify({ api, repo, baseRef, warn }) {
  const file = await api.fileAt({ repo, path: notifyPathOf(DEFAULT_CRITERIA_DIR), ref: baseRef });
  if (!file) return NOBODY;
  const parsed = file.size > MAX_NOTIFY_BYTES ? { ok: false, error: 'notify.json: larger than 16 KiB' } : parseNotifyText(file.text);
  if (parsed.ok) return parsed.value;
  warn(`${parsed.error}; nobody is tagged`);
  return NOBODY;
}

async function namedChecks({ api, repo, sha, names }) {
  if (!names.length) return [];
  const { items } = await api.checkRuns({ repo, sha });
  return names.map((n) => items.filter((r) => r.name === n).sort((a, b) => a.id - b.id).at(-1)).filter(Boolean);
}

const failedIn = (checks) => checks.filter((r) => FAILED.includes(r.conclusion)).map((r) => r.name);

const NO_APPROVAL = { missing: false, unknown: false, alone: false, why: '', files: [], here: [], able: [], ended: false };

async function approvalFacts({ api, repo, roleOf, ready, number, baseRef, head, reviews, last, config, own, result, checks, author }) {
  const { approval } = ready;
  if (!approval) return NO_APPROVAL;
  const paths = await approvalPathsOf({ api, repo, approval, ref: baseRef, dir: DEFAULT_CRITERIA_DIR });
  const files = await api.pullFiles({ repo, number });
  const byComment = (sha, wasHead) => commentApprovers({ api, repo, number, head: sha, author, own, reviews, ref: baseRef, mayApprove: (login) => canApprove({ approval, roleOf, login }), wasHead });
  const s = await approvalStateOf({ roleOf, approval, files, paths, reviews, head, commented: () => byComment(head, false) });
  const missing = s.matching.length > 0 && s.approvers.length === 0;
  if (!missing && files.over && !s.matching.length) return { ...NO_APPROVAL, unknown: true };
  const others = latestReviews(reviews, { skipLogin: own }).filter((r) => r.state === 'CHANGES_REQUESTED');
  const gaps = missingConditions({ ready }, {
    score: typeof result.verdict.score === 'number' ? result.verdict.score : null, checked: result.checked, otherChangesRequested: others, mergeable: true,
    runs: { items: checks, over: false }, statuses: { items: [], over: false }, suites: { items: [], over: false }, files, reviewsOver: false, approvers: s.approvers, sensitive: s.matching,
  });
  const rest = gaps.filter((g) => g.key !== 'approval' && !g.waitable);
  const why = others.length ? 'Another reviewer asked for changes.' : rest.find((g) => g.key !== 'checked' || result.verdict.ownText !== true)?.text ?? '';
  const able = [];
  if (missing) for (const m of config.maintainers) if (await canApprove({ approval, roleOf, login: m }).catch(() => false)) able.push(m);
  const later = missing && last ? reviews.filter((r) => ['APPROVED', 'DISMISSED'].includes(r.state) && !isBotUser(r.user) && String(r.submitted_at) > String(last.submitted_at)) : [];
  const taken = later.some((r) => r.state === 'DISMISSED') ? (await api.issueEvents({ repo, number }).catch(() => ({ items: [] }))).items.filter((e) => e.dismissed?.state === 'approved').map((e) => e.dismissed.id) : [];
  const since = later.filter((r) => r.state === 'APPROVED' || taken.includes(r.id));
  let ended = false;
  for (const r of since) if (!ended && await canApprove({ approval, roleOf, login: r.user.login }).catch(() => false)) ended = true;
  if (missing && last && !ended) ended = (await byComment(last.commit_id, last.commit_id !== head).catch(() => [])).length > 0;
  return { missing, unknown: false, alone: rest.length === 0, why, files: [...new Set(s.matching)], here: reviews.filter((r) => r.state === 'APPROVED' && r.commit_id === head).map((r) => r.user.login), able, ended };
}

async function reviewMode({ values, env, fetch, warn, say, keep }) {
  const { repo, api, roleOf } = toolsOf({ fetch, env });
  const { number, head, 'base-ref': baseRef } = values;
  const result = readResultFiles(values.result);
  if (result.bad) return say(`PR review: nobody is tagged: ${result.bad}`);
  const pr = await api.pullRequest({ repo, number });
  if (pr.head?.sha !== head || pr.state !== 'open' || pr.head?.repo?.full_name !== repo) return say('PR review: nobody is tagged: the pull request moved on, is closed or comes from a fork');
  const read = (what, promise) => promise.catch((e) => {
    warn(`${what} could not be read (${one(e?.message ?? e)})`);
    return null;
  });
  const config = configFor(await read('notify.json', readNotify({ api, repo, baseRef, warn })) ?? NOBODY, pr.user?.login);
  const labels = await read('labels.json', readConfig(api, repo, baseRef, DEFAULT_CRITERIA_DIR).then((r) => { if (r.kind === 'bad') throw new Error(r.error); return r; }));
  const ready = labels?.config?.ready ?? {};
  const reviews = await read('the reviews', api.reviews({ repo, number }));
  const own = ownReviews(reviews ?? [], env.PR_REVIEW_LOGIN);
  const state = readState(values.result);
  const open = result.points.length ? result.points.filter((p) => ['new', 'open', 'partly'].includes(p.status)) : result.verdict.issues ?? [];
  const severe = open.filter((p) => SEVERE.includes(p?.severity)).length || (state === 'held' ? 1 : 0);
  const failedBrowser = state === 'failed' || (result.checked.failedNew ?? 0) > 0;
  const checks = await read('the checks', namedChecks({ api, repo, sha: head, names: ready.checks ?? [] })) ?? [];
  const failedHere = failedIn(checks);
  const failedThere = failedHere.length ? failedIn(await read('the checks of the base', namedChecks({ api, repo, sha: pr.base.sha, names: failedHere })) ?? checks) : [];
  const failedChecks = failedHere.filter((n) => !failedThere.includes(n));
  const conflict = pr.mergeable === false || state === 'conflict';
  const facts = labels && (reviews || !ready.approval)
    ? await read('the approval state', approvalFacts({ api, repo, roleOf, ready, number, baseRef, head, reviews, last: own.at(-1), config, own: env.PR_REVIEW_LOGIN, result, checks, author: pr.user?.login })) : null;
  const approval = facts ?? { ...NO_APPROVAL, unknown: true };
  const plan = planOf({
    config, author: pr.user?.login ?? '', bot: isBotUser(pr.user), state,
    work: workOf({ severe, failedBrowser, failedChecks, conflict, base: baseRef, bot: isBotUser(pr.user) }), conflictOnly: conflict && !severe && !failedBrowser && !failedChecks.length,
    unnamed: workOf({ failedChecks, conflict: conflict && !String(result.verdict.summary ?? '').includes('fix the conflict and push.'), base: baseRef }),
    approval,
    before: reviews ? askedBefore(values.asked, own) : values.asked ? storedReasons(values.asked) : null,
  });
  keep(plan, plan.asked && (plan.asked.join(',') || 'none'));
  say(`PR review: next: ${plan.left ?? 'nothing to add'}`);
}

async function pauseMode({ values, env, fetch, warn, say }) {
  const { repo, api, roleOf } = toolsOf({ fetch, env });
  const { number, head, 'base-ref': baseRef } = values;
  const notify = await readNotify({ api, repo, baseRef, warn });
  const pr = await api.pullRequest({ repo, number });
  if (pr.head?.sha !== head || pr.state !== 'open') return say('PR review: nobody is tagged: the pull request moved on or is closed');
  const author = pr.user?.login ?? '';
  const config = configFor(notify, author);
  const own = !isBotUser(pr.user) && isLogin(author) && CAN_LABEL.includes(await roleOf(author));
  const people = own ? (config.author ? [author] : []) : config.maintainersFor.includes('held') ? config.maintainers : [];
  if (!people.length) return say('PR review: the pause tags nobody');
  const last = ownReviews(await api.reviews({ repo, number }), env.PR_REVIEW_LOGIN).at(-1);
  const mark = askedMark(['held']);
  const told = (await api.issueComments({ repo, number })).some((c) => isBotUser(c.user) && same(c.user.login, env.PR_REVIEW_LOGIN)
    && c.body.split('\n', 3)[1] === mark && (!last || String(c.created_at) > String(last.submitted_at)));
  if (told) return say('PR review: the pause was already named, nobody is tagged again');
  const poster = githubClient({ fetch, apiUrl: env.GITHUB_API_URL || 'https://api.github.com', token: env.POST_TOKEN });
  await poster.addIssueComment({ repo, number, body: `${MARKER}\n${mark}\n${at(people)}, the new commits are not reviewed yet. ${one(values.text)}` });
  say('PR review: the pause was named in a comment');
}

export async function main(argv, { fetch = globalThis.fetch, env = process.env } = {}) {
  const say = (s) => { process.stdout.write(`${s}\n`); };
  const warn = (s) => {
    say(`::warning::PR review: ${one(s)}`);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `PR review: ${one(s)}\n`);
  };
  const [mode, ...rest] = argv;
  let values;
  try {
    ({ values } = parseArgs({ args: rest, options: Object.fromEntries(['result', 'number', 'head', 'base-ref', 'asked', 'out', 'text'].map((k) => [k, { type: 'string' }])), strict: true }));
  } catch { values = {}; }
  const ok = { review: values.result && values.out, pause: values.text }[mode] && NUMBER.test(values.number ?? '') && SHA.test(values.head ?? '') && BASE_REF.test(values['base-ref'] ?? '');
  if (!ok) { say('::error::PR review: usage: notify.mjs review | pause …'); return 2; }
  let kept = false;
  const keep = (plan, asked) => {
    kept = true;
    writeFileSync(values.out, JSON.stringify(plan));
    if (env.GITHUB_OUTPUT && asked) appendFileSync(env.GITHUB_OUTPUT, `asked=${asked}\n`);
  };
  try {
    await (mode === 'review' ? reviewMode : pauseMode)({ values: { ...values, number: Number(values.number) }, env, fetch, warn, say, keep });
  } catch (e) {
    warn(`who has to act next could not be worked out, so nobody is tagged (${one(e?.message ?? e)})`);
  }
  if (mode === 'review' && !kept) keep({ sentence: '', lead: '', left: null, asked: values.asked ? storedReasons(values.asked) : null }, values.asked);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then((c) => { process.exitCode = c; });
}
