// Usage: node review-decide.mjs, with the event and the settings in the environment (see main). Exit: 0 decided (go may be false), 1 a bad setting, an unreadable GitHub answer, a stored state that was not found among 30 foreign artifacts (a start by label, opening or ready for review goes on without it), or a head, base branch name or author that cannot be used.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createApi, readZipEntry, BudgetReadError } from './budget.mjs';
import { LIMITS, parsePoints, earlierFrom, parseEarlier, isUnread, unreadFrom } from '../gate/earlier.mjs';
import { WITHDRAWN_MARK } from './recheck-post.mjs';
import { pointOf } from '../reply/thread.mjs';
import { githubClient } from './threads.mjs';
import { permissionOf } from './fix-decide.mjs';
import { FORK_NEXT, forkStop, forksOn, isFork } from './forks.mjs';
import { REASONS } from './notify-config.mjs';
import { DEFAULT_CRITERIA_DIR, labelsPathOf, MAX_LABELS_BYTES, parseLabelsText } from './labels-config.mjs';
import { setOf, needsRole, quietOf, quietFacts, isLabelResult } from './labels.mjs';

export const STATE_PREFIX = 'pr-review-state-';
export const MAX_STATE_BYTES = 2 * 1024 * 1024;
export const STATE_RETENTION_DAYS = 45;
export const FIX_TITLE = /^Fix conflicts of PR #([1-9][0-9]{0,9})$/;

const FIX_PATH = '.github/workflows/pr-review-fix.yml';
const OWN_PATH = '.github/workflows/pr-review.yml';
const WHOLE = /^(0|[1-9][0-9]?|100)$/;
const SHA = /^[0-9a-f]{40}$/;
const BASE_REF = /^[A-Za-z0-9._/-]{1,200}$/;
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}(\[bot\])?$/;
const OLD_STATE_KEYS = ['version', 'number', 'head', 'mode', 'inRow', 'total', 'points'];
const STATE_KEYS = [...OLD_STATE_KEYS, 'base', 'unread', 'nextFull'];
const MAX_FOREIGN = 30;
const STATE_PAGES = 10;
const DAY_MS = 86400000;

export function settingsOf(env) {
  const count = (name, fallback) => {
    const raw = env[name];
    if (raw === undefined || raw === '') return fallback;
    return WHOLE.test(raw) ? Number(raw) : null;
  };
  const limit = count('PR_REVIEW_RECHECK_LIMIT', 5);
  if (limit === null) return { ok: false, name: 'PR_REVIEW_RECHECK_LIMIT' };
  const total = count('PR_REVIEW_RECHECK_TOTAL', 15);
  if (total === null) return { ok: false, name: 'PR_REVIEW_RECHECK_TOTAL' };
  return {
    ok: true, label: env.PR_REVIEW_LABEL || 'worca-review', startAll: env.PR_REVIEW_START === 'all', limit, total,
    forks: forksOn(env), ownWorkflow: Boolean(env.PR_REVIEW_WORKFLOW), recheckWorkflow: Boolean(env.PR_REVIEW_RECHECK_WORKFLOW),
  };
}

export function startOf(event, { eventName, repo, label }) {
  if (eventName === 'pull_request_target') {
    const number = event?.pull_request?.number;
    const eventHead = event?.pull_request?.head?.sha ?? null;
    const action = event?.action;
    if (action === 'labeled') return event?.label?.name === label ? { kind: 'full', action, number, eventHead, fix: false } : { skip: 'other-label' };
    if (action === 'opened' || action === 'ready_for_review') return { kind: 'full', action, number, eventHead, fix: false };
    if (action === 'synchronize') return { kind: 'push', action, number, eventHead, fix: false };
    if (action === 'edited') return event?.changes?.base ? { kind: 'push', action, number, eventHead, fix: false } : { skip: 'same-base' };
    return { skip: 'other-action' };
  }
  if (eventName === 'workflow_run') {
    const run = event?.workflow_run;
    if (run?.conclusion !== 'success') return { skip: 'run-failed' };
    if (run.path !== FIX_PATH || run.event !== 'issue_comment' || run.repository?.full_name !== repo || run.head_repository?.full_name !== repo) return { skip: 'not-our-run' };
    const m = FIX_TITLE.exec(String(run.display_title ?? ''));
    if (!m) return { skip: 'run-title' };
    if (!Number.isSafeInteger(run.id)) return { skip: 'not-our-run' };
    return { kind: 'push', action: 'fix', number: Number(m[1]), eventHead: null, fix: true, runId: run.id };
  }
  return { skip: 'other-action' };
}

export function parseState(text) {
  const raw = String(text ?? '');
  if (Buffer.byteLength(raw) > MAX_STATE_BYTES) return { ok: false, error: 'state.json is larger than 2 MiB' };
  let s;
  try { s = JSON.parse(raw); } catch { return { ok: false, error: 'state.json is not valid JSON' }; }
  const fail = (error) => ({ ok: false, error });
  if (!s || typeof s !== 'object' || Array.isArray(s)) return fail('state.json is not a JSON object');
  const keys = Object.keys(s).filter((k) => !['login', 'label', 'asked'].includes(k));
  if ('login' in s && !(typeof s.login === 'string' && LOGIN.test(s.login))) return fail('state.json: "login" is not a login');
  if ('label' in s && !isLabelResult(s.label)) return fail('state.json: "label" is not what the state label needs');
  if ('asked' in s && !(Array.isArray(s.asked) && s.asked.length <= REASONS.length && s.asked.every((r) => REASONS.includes(r)))) return fail('state.json: "asked" is not a list of reasons');
  if (s.version !== 1 && s.version !== 2) return fail('state.json: "version" must be 1 or 2');
  const wanted = s.version === 1 ? OLD_STATE_KEYS : STATE_KEYS;
  if (keys.length !== wanted.length || !wanted.every((k) => k in s)) return fail(`state.json: the keys are not ${wanted.join(', ')}`);
  if (!Number.isInteger(s.number) || s.number < 1) return fail('state.json: "number" is not a positive integer');
  if (typeof s.head !== 'string' || !SHA.test(s.head)) return fail('state.json: "head" is not a 40-character commit id');
  if (s.mode !== 'full' && s.mode !== 'recheck') return fail('state.json: "mode" is not full or recheck');
  for (const k of ['inRow', 'total']) if (!Number.isInteger(s[k]) || s[k] < 0 || s[k] > 1000) return fail(`state.json: "${k}" is not a number from 0 to 1000`);
  if (s.version === 2) {
    if (s.base !== null && !(typeof s.base === 'string' && BASE_REF.test(s.base))) return fail('state.json: "base" is not null or a branch name');
    if (!isUnread(s.unread)) return fail('state.json: "unread" is not a list of files that were not read');
    if (typeof s.nextFull !== 'boolean') return fail('state.json: "nextFull" is not true or false');
  }
  if (s.points !== null) {
    const p = parsePoints(JSON.stringify(s.points));
    if (!p.ok || s.points.head !== s.head) return fail('state.json: "points" is not a valid points file for this head');
  }
  return { ok: true, state: s.version === 2 ? s : { ...s, base: null, unread: unreadFrom([]), nextFull: true } };
}

const isGone = (e) => !(e instanceof BudgetReadError) || e.status === 404 || e.status === 410;

export class StateSearchError extends Error {}

export async function fixPushed({ api, repo, runId }) {
  const { items } = await api.listAll(`/repos/${repo}/actions/runs/${runId}/jobs?filter=latest&per_page=100`, 'jobs');
  return items.some((j) => j?.name === 'Push' && j.conclusion === 'success');
}

export async function findState({ api, repo, number, nowMs, headRepoId }) {
  const name = `${STATE_PREFIX}${number}`;
  let foreign = 0;
  for (let page = 1; page <= STATE_PAGES; page++) {
    let json;
    try {
      json = await api.getJson(`/repos/${repo}/actions/artifacts?name=${name}&per_page=100&page=${page}`, 'listing artifacts');
    } catch (e) {
      if (!isGone(e)) throw e;
      return null;
    }
    if (!json || !Array.isArray(json.artifacts)) throw new BudgetReadError('the answer to listing artifacts had no artifacts', { kind: 'listing artifacts' });
    const candidates = json.artifacts
      .filter((a) => headRepoId == null || a?.workflow_run?.head_repository_id == null || a.workflow_run.head_repository_id === headRepoId)
      .filter((a) => a && a.name === name && a.expired === false && nowMs - Date.parse(a.created_at) <= STATE_RETENTION_DAYS * DAY_MS)
      .sort((a, b) => (Date.parse(b.created_at) - Date.parse(a.created_at)) || (b.id - a.id));
    for (const artifact of candidates) {
      const made = Date.parse(artifact.created_at);
      const runId = artifact.workflow_run?.id;
      let ours = false;
      try {
        if (artifact.size_in_bytes <= MAX_STATE_BYTES && Number.isSafeInteger(runId)) {
          const info = await api.getJson(`/repos/${repo}/actions/runs/${runId}`, 'reading a workflow run');
          if (info?.path === OWN_PATH && ['pull_request_target', 'workflow_run'].includes(info?.event) && info.repository?.full_name === repo) {
            const { items: jobs } = await api.listAll(`/repos/${repo}/actions/runs/${runId}/jobs?filter=all&per_page=100`, 'jobs');
            ours = jobs.some((j) => j.name === 'Post review' && j.started_at && j.completed_at && made >= Date.parse(j.started_at) && made <= Date.parse(j.completed_at));
          }
        }
      } catch (e) {
        if (!isGone(e)) throw e;
      }
      if (!ours) {
        if (++foreign >= MAX_FOREIGN) throw new StateSearchError(`the stored state was not found: the newest ${MAX_FOREIGN} artifacts named ${name} came from elsewhere`);
        continue;
      }
      try {
        const zip = await api.getZip(`/repos/${repo}/actions/artifacts/${artifact.id}/zip`);
        const file = readZipEntry(zip, 'state.json', { maxBytes: MAX_STATE_BYTES });
        const parsed = file ? parseState(file.toString('utf8')) : { ok: false };
        if (!parsed.ok || parsed.state.number !== number) return null;
        Object.defineProperty(parsed.state, 'madeAt', { value: made });
        Object.defineProperty(parsed.state, 'runId', { value: runId });
        return parsed.state;
      } catch (e) {
        if (e instanceof BudgetReadError && !isGone(e)) throw e;
        return null;
      }
    }
    if (json.artifacts.length < 100) return null;
  }
  throw new StateSearchError(`the stored state was not found among the newest ${STATE_PAGES * 100} artifacts named ${name}`);
}

async function eventSince({ api, repo, number, sinceMs, match, over, pages = 5 }) {
  for (let page = 1; page <= pages; page++) {
    const events = await api.getJson(`/repos/${repo}/issues/${number}/events?per_page=100&page=${page}`, 'reading the label events');
    if (!Array.isArray(events)) return over;
    if (events.some((e) => match(e) && Date.parse(e.created_at) > sinceMs)) return true;
    if (events.length < 100) return false;
  }
  return over;
}

const labelledAs = (label) => (e) => e?.event === 'labeled' && e.label?.name === label;

export async function labelledSince({ api, repo, number, label, sinceMs }) {
  return eventSince({ api, repo, number, sinceMs, match: labelledAs(label), over: false });
}

export async function newerReview({ api, repo, pr, settings, state, reviews }) {
  const starts = settings.startAll || (pr.labels ?? []).some((l) => l?.name === settings.label);
  const asked = labelledAs(settings.label);
  const match = (e) => asked(e) || e?.event === 'head_ref_force_pushed' || (starts && e?.event === 'ready_for_review');
  const newer = await eventSince({ api, repo, number: pr.number, sinceMs: state.madeAt, match, over: null, pages: 30 });
  if (newer === null) throw new StateSearchError('the events of the pull request are more than can be read');
  if (newer) return true;
  const own = reviews.filter((r) => r.user?.login?.toLowerCase() === state.login.toLowerCase()).map((r) => ({ at: r.submitted_at, id: r.id, stamp: stampOf(r) }))
    .filter(({ stamp }) => stamp && state.head.startsWith(stamp.head)).sort((x, y) => String(x.at).localeCompare(String(y.at)) || x.id - y.id).at(-1);
  return Boolean(own?.stamp.key) && own.stamp.key !== String(state.runId);
}

export function pauseText({ which, limit, total, label, startAll, labelOn }) {
  const first = which === 'inRow' ? `Paused after ${limit} ${limit === 1 ? 'recheck' : 'rechecks'}.` : `Paused after ${total} ${total === 1 ? 'review' : 'reviews'} started by new commits.`;
  const second = startAll && !labelOn ? `Set the label ${label} for a new review.` : `Take the label ${label} off and set it again for a new review.`;
  return `${first} ${second}`;
}

export function nextSentence({ settings, inRow, total }) {
  const room = settings.limit > 0 && settings.total > 0 && inRow < settings.limit && total < settings.total;
  return room ? "Push the fix whenever you're ready and I'll take another look."
    : `Push the fix whenever you're ready, then set the label \`${settings.label}\` again for another look.`;
}

const STAMP_LINE = /^<!-- worca:review head=([0-9a-f]{7,40})(?: key=([A-Za-z0-9._:-]{1,80}))? -->$/;

function stampOf(review) {
  const [marker, stamp] = String(review.body ?? '').split('\n', 2);
  const m = STAMP_LINE.exec(stamp ?? '');
  return marker === '<!-- worca:automation -->' && m ? { head: m[1], key: m[2] } : null;
}

export async function postedByThisRun({ client, repo, number, head, runId }) {
  const reviews = await client.reviews({ repo, number });
  return reviews.some((r) => {
    const stamp = r.user?.type === 'Bot' ? stampOf(r) : null;
    return Boolean(stamp) && String(head).startsWith(stamp.head) && stamp.key === String(runId);
  });
}

export function precheck({ start, pr, settings, repo }) {
  const stop = (why) => ({ go: false, why });
  const fork = isFork(pr, repo);
  const forkAsked = fork && settings.forks && start.action === 'labeled';
  if (!forkAsked && start.eventHead && start.eventHead !== pr.head?.sha && !(start.kind === 'full' && (settings.limit === 0 || settings.total === 0))) return stop('a newer push has its own run');
  if (pr.state !== 'open' || pr.draft) return stop('the pull request is closed or a draft');
  const labelOn = (pr.labels ?? []).some((l) => l?.name === settings.label);
  if (!labelOn && !settings.startAll) return stop('the pull request has no review label');
  if (start.action === 'opened' && !settings.startAll) return stop('only PR_REVIEW_START=all reviews an opened pull request');
  if (forkAsked) return { pass: true, labelOn, fork };
  if (fork && settings.forks) return stop('a review of a fork starts only when a person asks for it');
  if (start.kind === 'full') {
    return fork ? { go: true, mode: 'full', fork: true, inRow: 0, total: 0, held: '', note: '', why: 'a fork gets the neutral check' } : { pass: true, labelOn, fork };
  }
  if (fork) return stop('new commits on a fork are not reviewed');
  if (settings.limit === 0 || settings.total === 0) return stop('rechecks are turned off');
  return { pass: true, labelOn, fork };
}

export function decide({ start, pr, state, ahead, settings, repo }) {
  const pre = precheck({ start, pr, settings, repo });
  if (!pre.pass) return { held: '', note: '', fork: false, inRow: 0, total: 0, mode: 'full', ...pre };
  const base = { fork: pre.fork, held: '', note: '', earlier: null };
  const noteFor = (inRow, total) => {
    if (!(settings.limit > 0 && settings.total > 0)) return '';
    const text = (which) => pauseText({ which, limit: settings.limit, total: settings.total, label: settings.label, startAll: settings.startAll, labelOn: pre.labelOn });
    if (inRow >= settings.limit) return text('inRow');
    return total >= settings.total ? text('total') : '';
  };
  const judges = !settings.ownWorkflow || settings.recheckWorkflow;
  const handOn = (whole) => {
    if (!state?.points || !judges) return null;
    const earlier = { version: 1, number: state.number, head: state.head, points: earlierFrom(state.points), whole, unread: whole ? unreadFrom([]) : state.unread };
    return (whole && !earlier.points.length) || !parseEarlier(JSON.stringify(earlier)).ok ? null : earlier;
  };
  if (start.kind === 'full') return { ...base, go: true, mode: 'full', inRow: 0, total: 0, earlier: handOn(true), note: pre.fork ? '' : noteFor(0, 0), why: 'a review was asked for' };
  if (start.action === 'edited' && state && state.head === pr.head.sha && state.base === pr.base?.ref) return { ...base, go: false, mode: 'full', inRow: 0, total: 0, why: 'the stored review has this head and this base branch' };
  if (start.fix && state && state.head === pr.head.sha) return { ...base, go: false, mode: 'full', inRow: 0, total: 0, why: 'the fix pushed nothing' };
  const was = state ?? { inRow: 0, total: 0 };
  const which = was.inRow >= settings.limit ? 'inRow' : was.total >= settings.total ? 'total' : null;
  if (which) {
    const held = pauseText({ which, limit: settings.limit, total: settings.total, label: settings.label, startAll: settings.startAll, labelOn: pre.labelOn });
    return { ...base, go: false, mode: 'full', inRow: was.inRow, total: was.total, held, why: 'paused' };
  }
  const total = was.total + 1;
  let reason = 'there is no stored result';
  if (state) {
    if (!judges) reason = 'PR_REVIEW_WORKFLOW is set without PR_REVIEW_RECHECK_WORKFLOW';
    else {
      const earlier = handOn(false);
      if (!earlier || state.nextFull) reason = 'the last review was held, or its stored result does not hold all a recheck needs';
      else if (state.base !== pr.base?.ref) reason = 'the base branch changed';
      else if (ahead !== true) reason = 'the stored review is not an ancestor of the new head (a rebase or a force push)';
      else {
        const inRow = was.inRow + 1;
        return { ...base, go: true, mode: 'recheck', inRow, total, earlier, note: noteFor(inRow, total), why: 'new commits on top of a posted review' };
      }
    }
  }
  return { ...base, go: true, mode: 'full', inRow: 0, total, earlier: handOn(true), note: noteFor(0, total), why: `${start.action === 'edited' ? 'a new base branch' : 'new commits'}, a full review (${reason})` };
}

const ownBy = (login) => (c) => Boolean(login) && c?.user?.type === 'Bot' && c.user.login.toLowerCase() === login.toLowerCase();
const bodyOf = (c) => c.body.replace(/<!--[\s\S]*?-->/g, '').replaceAll('\0', '').trim().slice(0, LIMITS.answer);
const TEAM = ['OWNER', 'MEMBER', 'COLLABORATOR'];

export function saidOf(threads, id, { login, author }) {
  const own = ownBy(login);
  const heard = (c) => c.user?.type !== 'Bot' && (c.user?.login === author || TEAM.includes(c.author_association));
  return threads.filter(({ comments: [root] }) => own(root) && pointOf(root.body) === id)
    .flatMap(({ comments: [, ...rest] }) => rest.filter(heard).map(bodyOf).filter(Boolean)).slice(-LIMITS.answers);
}

export function settledOf(threads, open, { login, author }) {
  const own = ownBy(login);
  const ids = threads.filter(({ comments: [root, ...rest] }) => own(root) && pointOf(root.body) && !open.includes(pointOf(root.body)) && rest.some((c) => own(c) && c.body.includes(WITHDRAWN_MARK(pointOf(root.body)))))
    .map(({ comments: [root] }) => ({ id: pointOf(root.body), point: bodyOf(root) }));
  return [...new Map(ids.map((s) => [s.id, s])).values()].slice(-LIMITS.settled)
    .map((s) => ({ ...s, said: saidOf(threads, s.id, { login, author }), answers: answersOf(threads, s.id, login) }));
}

export function answersOf(threads, id, login) {
  const own = ownBy(login);
  const answers = [];
  for (const { comments: [root, ...rest] } of threads) {
    if (!own(root) || pointOf(root.body) !== id) continue;
    for (const c of rest) {
      if (!own(c)) continue;
      const text = bodyOf(c);
      if (text) answers.push(text);
    }
  }
  return answers.slice(-LIMITS.answers);
}

export const PAUSE_TITLE = 'Review paused';
export const QUIET_TITLE = 'Left to a maintainer';

export async function quietCheck({ client, fetch, base, token, repo, pr, label, dir = DEFAULT_CRITERIA_DIR }) {
  const file = await client.fileAt({ repo, path: labelsPathOf(dir), ref: String(pr.base?.ref ?? '') });
  if (!file) return { quiet: false };
  const parsed = file.size > MAX_LABELS_BYTES ? { ok: false, error: 'labels.json: larger than 64 KiB' } : parseLabelsText(file.text);
  if (!parsed.ok) throw new Error(parsed.error);
  const config = parsed.value;
  if (!config.quietAfter) return { quiet: false };
  const roleOf = async (login) => (await permissionOf({ fetch, base, token, repo, login })).role;
  const author = String(pr.user?.login ?? '');
  const set = setOf(config, { author, role: needsRole(config, author) ? await roleOf(author) : '' });
  if (!set || set.others !== true) return { quiet: false };
  const { people, labelSetter } = await quietFacts({ api: client, repo, number: pr.number, label });
  const { quiet } = await quietOf({ config, set, author, labelSetter, people, roleOf });
  if (!quiet) return { quiet: false };
  return { quiet: true, text: `A maintainer has already reviewed or commented on this pull request, so the review is left to them. Setting the label ${label} again asks for a review, unless another maintainer is already on it.` };
}

const one = (v, max = 1000) => String(v ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, max);

export async function main(env, { fetch = globalThis.fetch, now = Date.now } = {}) {
  const say = (s) => process.stdout.write(`${s}\n`);
  const out = {};
  const flush = () => {
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, Object.entries(out).map(([k, v]) => `${k}=${v}\n`).join(''));
  };
  const stop = (code, why) => {
    out.go = 'false';
    flush();
    if (why) say(why);
    return code;
  };
  const settings = settingsOf(env);
  if (!settings.ok) return stop(1, `::error::PR review: ${settings.name} must be a whole number from 0 to 100`);
  const repo = env.GITHUB_REPOSITORY;
  let event;
  try { event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')); } catch { return stop(1, '::error::PR review: the event could not be read'); }
  const start = startOf(event, { eventName: env.GITHUB_EVENT_NAME, repo, label: settings.label });
  if (start.skip) return stop(0, `PR review: nothing to review (${start.skip})`);
  const api = createApi({ fetch, base: env.GITHUB_API_URL || 'https://api.github.com', token: env.GH_TOKEN, now });
  let pr;
  let state = null;
  let ahead = null;
  let forkReview = false;
  try {
    if (start.fix && !(await fixPushed({ api, repo, runId: start.runId }))) return stop(0, 'PR review: no review: the fix pushed nothing');
    pr = await api.getJson(`/repos/${repo}/pulls/${start.number}`, 'reading the pull request');
    const pre = precheck({ start, pr, settings, repo });
    forkReview = Boolean(pre.pass && pre.fork);
    if (forkReview) {
      const base = env.GITHUB_API_URL || 'https://api.github.com';
      const why = await forkStop({
        client: githubClient({ fetch, apiUrl: base, graphqlUrl: env.GITHUB_GRAPHQL_URL, token: env.GH_TOKEN }), repo, pr, label: settings.label, event,
        permissionOf: async (login) => (await permissionOf({ fetch, base, token: env.GH_TOKEN, repo, login })).permission,
      });
      if (why) {
        if (SHA.test(pr.head?.sha)) Object.assign(out, { 'fork-stop': why, number: String(start.number), head: pr.head.sha });
        return stop(0, `PR review: no review of the fork (${why})`);
      }
    }
    const attempt = env.GITHUB_RUN_ATTEMPT ?? '';
    const rerun = /^[1-9][0-9]*$/.test(attempt) && Number(attempt) > 1;
    const push = pre.pass && start.kind === 'push';
    if (pre.pass) {
      try { state = await findState({ api, repo, number: start.number, nowMs: now(), headRepoId: pr.head?.repo?.id }); } catch (e) {
        if (!(e instanceof StateSearchError) || push) throw e;
        say(`::warning::PR review: ${e.message}; this review starts without the earlier points`);
      }
      if (rerun && state?.runId === Number(env.GITHUB_RUN_ID) && state.head === pr.head?.sha) return stop(0, 'PR review: no review: this run already posted its review');
    }
    if (rerun && pre.pass) {
      let posted;
      try {
        posted = await postedByThisRun({ client: githubClient({ fetch, apiUrl: env.GITHUB_API_URL || 'https://api.github.com', token: env.GH_TOKEN }),
          repo, number: start.number, head: pr.head?.sha, runId: env.GITHUB_RUN_ID });
      } catch { return stop(1, '::error::PR review: the reviews of the pull request could not be read'); }
      if (posted) return stop(0, 'PR review: no review: this run already posted its review');
    }
    if (push) {
      const atLimit = state && (state.inRow >= settings.limit || state.total >= settings.total);
      if (atLimit && await labelledSince({ api, repo, number: start.number, label: settings.label, sinceMs: state.madeAt })) {
        state = { ...state, inRow: 0, total: 0, madeAt: state.madeAt };
      }
      if (state && state.head !== pr.head.sha) {
        try {
          const cmp = await api.getJson(`/repos/${repo}/compare/${state.head}...${pr.head.sha}?per_page=1`, 'comparing the heads');
          ahead = cmp?.status === 'ahead';
        } catch (e) {
          if (e.kind === 'limit' || e.status !== 404) throw e;
          ahead = false;
        }
      }
    }
  } catch (e) {
    if (e instanceof StateSearchError) return stop(1, `::error::PR review: ${e.message}`);
    if (e instanceof BudgetReadError && e.kind === 'limit') return stop(1, '::error::PR review: GitHub API rate limit reached while deciding');
    return stop(1, `::error::PR review: the pull request could not be read (${one(e?.message ?? e, 200)})`);
  }
  const d = decide({ start, pr, state, ahead, settings, repo });
  let quiet = { quiet: false };
  if (d.go && (!d.fork || forkReview)) {
    try {
      const base = env.GITHUB_API_URL || 'https://api.github.com';
      quiet = await quietCheck({ client: githubClient({ fetch, apiUrl: base, token: env.GH_TOKEN }), fetch, base, token: env.GH_TOKEN, repo, pr, label: settings.label });
    } catch (e) {
      say(`::warning::PR review: the state label settings could not be read (${one(e?.message ?? e, 200)})`);
    }
  }
  if (d.go && d.earlier && state?.login && !quiet.quiet) {
    try {
      const threads = await githubClient({ fetch, apiUrl: env.GITHUB_API_URL || 'https://api.github.com', graphqlUrl: env.GITHUB_GRAPHQL_URL, token: env.GH_TOKEN })
        .reviewThreads({ repo, number: start.number });
      const who = { login: state.login, author: pr.user?.login };
      for (const p of d.earlier.points) Object.assign(p, { answers: answersOf(threads, p.id, state.login), said: saidOf(threads, p.id, who) });
      d.earlier.settled = settledOf(threads, d.earlier.points.map((p) => p.id), who);
    } catch (e) {
      say(`::warning::PR review: the answers in the review threads could not be read (${one(e?.message ?? e, 200)})`);
    }
  }
  const head = String(pr.head?.sha ?? '');
  const baseRef = String(pr.base?.ref ?? '');
  const author = String(pr.user?.login ?? '');
  const valid = SHA.test(head) && BASE_REF.test(baseRef) && !baseRef.startsWith('-') && LOGIN.test(author);
  const go = d.go && valid && !quiet.quiet;
  Object.assign(out, {
    go: String(go), mode: d.mode, judge: String(d.earlier?.whole === true), number: String(pr.number ?? ''), url: one(pr.html_url), head: SHA.test(head) ? head : '',
    'base-ref': BASE_REF.test(baseRef) && !baseRef.startsWith('-') ? baseRef : '', title: one(pr.title, 300), author: LOGIN.test(author) ? author : '',
    fork: String(Boolean(d.fork)), 'fork-review': String(go && forkReview), held: one(quiet.quiet ? quiet.text : d.held), 'held-title': quiet.quiet ? QUIET_TITLE : d.held ? PAUSE_TITLE : '', note: one(d.note), next: forkReview ? FORK_NEXT : one(nextSentence({ settings, inRow: d.inRow, total: d.total })), 'in-row': String(d.inRow), total: String(d.total), asked: state?.asked ? state.asked.join(',') || 'none' : '',
  });
  if (go && env.PR_REVIEW_DECIDE_DIR) {
    mkdirSync(join(env.PR_REVIEW_DECIDE_DIR, 'earlier'), { recursive: true });
    writeFileSync(join(env.PR_REVIEW_DECIDE_DIR, 'pr.json'), JSON.stringify({
      pull_request: {
        number: pr.number, title: pr.title, body: pr.body, html_url: pr.html_url, draft: pr.draft, user: { login: pr.user?.login },
        head: { sha: head, repo: { full_name: pr.head?.repo?.full_name } }, base: { ref: baseRef, repo: { full_name: pr.base?.repo?.full_name } },
      },
    }));
    if (d.earlier) writeFileSync(join(env.PR_REVIEW_DECIDE_DIR, 'earlier', 'earlier.json'), JSON.stringify(d.earlier));
  }
  if ((d.go || d.held) && !valid) {
    const bad = !SHA.test(head) ? ['head commit id', head] : !(BASE_REF.test(baseRef) && !baseRef.startsWith('-')) ? ['base branch name', baseRef] : ['author', author];
    return stop(1, `::error::PR review: the ${bad[0]} "${one(bad[1], 200)}" cannot be used`);
  }
  flush();
  say(`PR review: ${go ? `${d.mode} review` : 'no review'}: ${d.why}`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.env).then((c) => process.exit(c));
}
