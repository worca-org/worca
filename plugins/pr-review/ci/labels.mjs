// Usage: node labels.mjs event | review --result DIR --number N --head SHA --base-ref REF --author LOGIN --event EVENT
import { smallCount } from '../assemble/voice.mjs';
import { appendFileSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { githubClient, GithubError } from './threads.mjs';
import { commentApprovers } from './approvals.mjs';
import { commandOf } from './commands.mjs';
import { forksOn, isFork } from './forks.mjs';
import { permissionOf } from './fix-decide.mjs';
import { DEFAULT_CRITERIA_DIR, labelsPathOf, MAX_LABELS_BYTES, parseLabelsText } from './labels-config.mjs';
import { matchesAny } from '../gate/glob.mjs';
import { validateCriteria, DEFAULTS_DIR } from '../gate/criteria.mjs';
import { parsePoints } from '../gate/earlier.mjs';

const SHA = /^[0-9a-f]{40}$/;
const BASE_REF = /^[A-Za-z0-9._/-]{1,200}$/;
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}(\[bot\])?$/;
const EVENT = /^[A-Z_]{1,32}$/;
const MAX_RESULT_BYTES = 1024 * 1024;
const ACTIONS = ['opened', 'reopened', 'ready_for_review', 'synchronize', 'labeled', 'edited', 'closed'];
const WAIT_STEP_MS = 30000;
const MERGEABLE_TRIES = 5;
const MERGEABLE_PAUSE_MS = 3000;
const GOOD_CONCLUSIONS = ['success', 'neutral', 'skipped'];
const CHECK_NAME = 'PR review state';
const OWN_CHECKS = ['PR review', CHECK_NAME];
const SEVERE = ['critical', 'major'];
const OWN_WORKFLOWS = ['pr-review.yml', 'pr-review-labels.yml', 'pr-review-reply-signal.yml', 'pr-review-reply.yml', 'pr-review-fix.yml', 'pr-review-command.yml'];
const STAMP = /^<!-- worca:review head=[0-9a-f]{7,40}(?: key=[A-Za-z0-9._:-]{1,80})? -->$/;
const REPLANS = 3;

const lower = (v) => String(v ?? '').toLowerCase();
const has = (list, v) => Array.isArray(list) && list.some((x) => lower(x) === lower(v));

export function setOf(config, { author, role }) {
  return config.sets.find((s) => has(s.logins, author) || (role && has(s.roles, role)) || s.others === true) ?? null;
}

export function needsRole(config, author) {
  for (const s of config.sets) {
    if (has(s.logins, author)) return false;
    if (Array.isArray(s.roles) && s.roles.length > 0) return true;
    if (s.others === true) return false;
  }
  return false;
}

export function stateNames(config) {
  const all = new Set();
  const ready = new Set();
  for (const s of config.sets) {
    for (const [state, name] of Object.entries(s.labels)) {
      all.add(lower(name));
      if (state === 'ready') ready.add(lower(name));
    }
  }
  return { all, ready };
}

export function eventPlan({ action, set, askedOnce, quiet, current, config, headReviewed }) {
  if (set?.from === 'asked' && !askedOnce && action !== 'labeled') return { state: null, dropReady: false };
  const dropReady = action === 'synchronize' || action === 'edited' || (action !== 'closed' && !headReviewed);
  if (!set) return { state: null, dropReady };
  if (action === 'closed') {
    const names = stateNames(config).all;
    return { state: current.some((n) => names.has(lower(n))) ? 'done' : null, dropReady: false };
  }
  return { state: quiet ? null : 'waiting', dropReady };
}

export function labelChange({ config, set, state, current, exists }) {
  const none = { add: null, remove: [], missing: [] };
  if (!state) return none;
  const target = set.labels[state] ?? null;
  const names = stateNames(config).all;
  const remove = current.filter((n) => names.has(lower(n)) && lower(n) !== lower(target));
  if (!target || has(current, target)) return { add: null, remove, missing: [] };
  if (exists(target)) return { add: target, remove, missing: [] };
  return { add: null, remove, missing: [target] };
}

const isBot = (u) => u?.type === 'Bot' || String(u?.login ?? '').endsWith('[bot]');

export function reviewedHead(reviews) {
  const mine = reviews.filter((r) => isBot(r.user) && STAMP.test(String(r.body ?? '').split('\n', 3)[1]?.trim() ?? ''));
  mine.sort((a, b) => String(a.submitted_at).localeCompare(String(b.submitted_at)) || a.id - b.id);
  return mine.at(-1)?.commit_id ?? null;
}

export function countedRuns(items, { ownSuites, keep }) {
  const newest = new Map();
  for (const r of items) {
    if (ownSuites.includes(r.suite) && !keep.includes(r.name)) continue;
    const key = `${r.app}|${r.name}`;
    if (!newest.has(key) || r.id > newest.get(key).id) newest.set(key, r);
  }
  return [...newest.values()];
}

export async function quietFacts({ api, repo, number, label }) {
  const reviews = await api.reviews({ repo, number });
  const comments = await api.issueComments({ repo, number });
  const events = (await api.issueEvents({ repo, number })).items;
  const [before, set] = [null, null, ...events.filter((e) => e.event === 'labeled' && lower(e.label) === lower(label))].slice(-2);
  const at = (e) => Date.parse(e?.created_at ?? 0);
  const askers = isBot({ login: set?.actor }) ? comments.filter((c) => commandOf(c.body) === 'review' && at(c) >= at(before) && at(c) <= at(set)).map((c) => c.user.login) : [];
  const people = [...reviews.map((r) => r.user), ...comments.filter((c) => !commandOf(c.body)).map((c) => c.user)].filter((u) => !isBot(u) && !has(askers, u.login)).map((u) => u.login);
  return { people, labelSetter: set?.actor ?? null };
}

export function blockingOf({ event, verdict, points }) {
  const why = [];
  if (event === 'REQUEST_CHANGES') why.push('the review requested changes');
  const issues = Array.isArray(verdict?.issues) ? verdict.issues : [];
  if (issues.some((i) => SEVERE.includes(i?.severity))) why.push('the review found a critical or major issue');
  const list = Array.isArray(points) ? points : [];
  if (list.some((p) => SEVERE.includes(p?.severity) && ['open', 'partly'].includes(p?.status))) why.push('an earlier critical or major point is still open');
  return { blocking: why.length > 0, why };
}

function checkGaps(ready, facts) {
  const out = [];
  const runs = facts.runs.items;
  const statuses = facts.statuses.items;
  for (const name of ready.checks ?? []) {
    const known = runs.some((r) => r.name === name) || statuses.some((s) => s.context === name);
    if (!known) out.push({ key: 'checks', text: `Check «${one(name)}» is not there yet.`, waitable: true });
  }
  for (const r of runs) {
    if (r.status !== 'completed') out.push({ key: 'checks', text: `Check «${one(r.name)}» has not finished.`, waitable: true });
    else if (!GOOD_CONCLUSIONS.includes(r.conclusion)) out.push({ key: 'checks', text: `Check «${one(r.name)}» ended as ${one(r.conclusion)}.`, waitable: false });
  }
  for (const s of statuses) {
    if (s.state === 'pending') out.push({ key: 'checks', text: `Check «${one(s.context)}» has not finished.`, waitable: true });
    else if (s.state !== 'success') out.push({ key: 'checks', text: `Check «${one(s.context)}» ended as failure.`, waitable: false });
  }
  if (facts.suites.items.some((s) => s.conclusion === 'action_required')) out.push({ key: 'checks', text: 'A check suite waits for approval.', waitable: false });
  if (facts.runs.over || facts.statuses.over || facts.suites.over) out.push({ key: 'checks', text: 'More than 1000 check runs.', waitable: false });
  return out;
}

export function missingConditions(config, facts) {
  const ready = config.ready;
  if (!ready) return [{ key: 'ready', text: 'This project gives no conditions for ready.', waitable: false }];
  const out = [];
  if (ready.score !== undefined) {
    if (facts.score === null || facts.score === undefined) out.push({ key: 'score', text: 'The review gave no score.', waitable: false });
    else if (facts.score < ready.score) out.push({ key: 'score', text: `The score is ${facts.score}, below ${ready.score}.`, waitable: false });
  }
  if (facts.checked.notFullyChecked) out.push({ key: 'checked', text: 'The review did not check everything.', waitable: false });
  else if (facts.checked.failedNew === null || facts.checked.failedNew === undefined) out.push({ key: 'checked', text: 'It is not known whether a browser check failed.', waitable: false });
  else if (facts.checked.failedNew > 0) out.push({ key: 'checked', text: 'A browser check failed as new.', waitable: false });
  if (facts.checked.state === 'unreviewed') out.push({ key: 'checked', text: 'No area of this change was reviewed.', waitable: false });
  if (facts.otherChangesRequested.length > 0) out.push({ key: 'requested', text: 'A review by another reviewer requests changes.', waitable: false });
  if (facts.mergeable === false) out.push({ key: 'conflict', text: `The pull request has a conflict${facts.base ? ` with ${one(facts.base)}` : ''}.`, waitable: false, certain: true });
  else if (facts.mergeable !== true) out.push({ key: 'conflict', text: 'GitHub did not say whether the pull request has a conflict.', waitable: false });
  out.push(...checkGaps(ready, facts));
  if (ready.approval) {
    if (facts.files.over) out.push({ key: 'approval', text: 'More than 1000 changed files.', waitable: false });
    else if (facts.reviewsOver) out.push({ key: 'approval', text: 'More than 1000 reviews.', waitable: false });
    else if (facts.sensitive.length > 0 && facts.approvers.length === 0) {
      out.push({ key: 'approval', text: 'A changed file is under the approval paths, and nobody with the approval role has approved this commit.', waitable: false });
    }
  }
  return out;
}

export async function quietOf({ config, set, author, labelSetter, people, roleOf }) {
  if (!set || set.others !== true || !config.quietAfter) return { quiet: false, by: null };
  const skip = new Set([lower(author), lower(labelSetter)]);
  const logins = [...new Set(people.filter((p) => !skip.has(lower(p))))];
  const byLogin = logins.find((p) => has(config.quietAfter.logins, p));
  if (byLogin) return { quiet: true, by: byLogin };
  if (Array.isArray(config.quietAfter.roles) && config.quietAfter.roles.length > 0) {
    for (const p of logins) {
      if (has(config.quietAfter.roles, await roleOf(p))) return { quiet: true, by: p };
    }
  }
  return { quiet: false, by: null };
}

const TITLES = { ready: 'Ready', waiting: 'Reviewed, not ready to merge yet', changes: 'Changes requested' };
const CONFLICT_TITLE = 'Reviewed, conflict to fix';

export function checkText({ state, head, nowIso, missing, skipped, small = 0 }) {
  const at = `${String(nowIso).slice(0, 10)} ${String(nowIso).slice(11, 16)} UTC`;
  const lines = [`Commit ${head}, checked ${at}.`];
  if (small) lines.push('', `The review found ${smallCount(small, 0)} to fix. ${small === 1 ? 'It does' : 'They do'} not block the merge.`);
  if (missing.length > 0) lines.push('', 'What is missing:', ...missing.map((m) => `- ${m.text}`));
  if (skipped.length > 0) lines.push('', ...skipped.map((n) => `The label «${one(n)}» does not exist in this repository, so it was not set.`));
  return { conclusion: state === 'ready' ? 'success' : 'neutral', title: state === 'changes' && missing.some((m) => m.key === 'conflict') ? CONFLICT_TITLE : TITLES[state] ?? TITLES.waiting, summary: lines.join('\n') };
}

const one = (v, max = 300) => String(v ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, max);

export async function readConfig(api, repo, ref, dir) {
  const file = await api.fileAt({ repo, path: labelsPathOf(dir), ref });
  if (!file) return { kind: 'none' };
  if (file.size > MAX_LABELS_BYTES) return { kind: 'bad', error: 'labels.json: larger than 64 KiB' };
  const parsed = parseLabelsText(file.text);
  return parsed.ok ? { kind: 'ok', config: parsed.value } : { kind: 'bad', error: parsed.error };
}

function readResult(dir, name, { optional }) {
  let size;
  try { size = statSync(join(dir, name)).size; } catch { return optional ? { missing: true } : { bad: `${name} is missing` }; }
  if (size > MAX_RESULT_BYTES) return { bad: `${name} is larger than 1 MiB` };
  try { return { value: JSON.parse(readFileSync(join(dir, name), 'utf8')) }; } catch { return { bad: `${name} is not valid JSON` }; }
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function readResultFiles(dir) {
  const verdict = readResult(dir, 'verdict.json', { optional: false });
  if (verdict.bad) return verdict;
  if (!isObj(verdict.value) || ('issues' in verdict.value && !Array.isArray(verdict.value.issues))) return { bad: 'verdict.json is not a verdict' };
  let points = [];
  const pf = readResult(dir, 'points.json', { optional: true });
  if (pf.bad) return pf;
  if (!pf.missing) {
    const p = parsePoints(JSON.stringify(pf.value));
    if (!p.ok) return { bad: p.error };
    points = p.points;
  }
  let checked = { notFullyChecked: true, reasons: ['result'], failedNew: null };
  const cf = readResult(dir, 'checked.json', { optional: true });
  const c = cf.value;
  if (!cf.bad && !cf.missing && isObj(c) && typeof c.notFullyChecked === 'boolean' && (c.failedNew === null || Number.isInteger(c.failedNew) && c.failedNew >= 0)) {
    checked = { notFullyChecked: c.notFullyChecked, reasons: Array.isArray(c.reasons) ? c.reasons.map(String) : [], failedNew: c.failedNew ?? null, ...(['unreviewed', 'small'].includes(c.state) ? { state: c.state } : {}), ...(c.state === 'small' && Number.isInteger(c.small) && c.small > 0 ? { small: c.small } : {}) };
  }
  return { verdict: verdict.value, points, checked };
}

export function labelResultOf(dir, event) {
  const r = readResultFiles(dir);
  if (r.bad) return r;
  return { why: blockingOf({ event, verdict: r.verdict, points: r.points }).why, score: typeof r.verdict.score === 'number' ? r.verdict.score : null, checked: r.checked };
}

export function isLabelResult(v) {
  return isObj(v) && Array.isArray(v.why) && v.why.length <= 3 && v.why.every((w) => typeof w === 'string' && w.length > 0 && w.length <= 200)
    && (v.score === null || Number.isFinite(v.score)) && isObj(v.checked) && typeof v.checked.notFullyChecked === 'boolean'
    && (v.checked.failedNew === null || Number.isInteger(v.checked.failedNew) && v.checked.failedNew >= 0);
}

export function latestReviews(reviews, { skipLogin } = {}) {
  const byLogin = new Map();
  const sorted = [...reviews].sort((a, b) => String(a.submitted_at).localeCompare(String(b.submitted_at)) || a.id - b.id);
  for (const r of sorted) {
    if (!['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state)) continue;
    if (lower(r.user.login) === lower(skipLogin)) continue;
    byLogin.set(lower(r.user.login), r);
  }
  return [...byLogin.values()];
}

async function sensitiveGlobs({ api, repo, ref, dir }) {
  let globs = null;
  try {
    const file = await api.fileAt({ repo, path: `${dir}/areas.json`, ref });
    if (file && file.text) {
      const v = validateCriteria('areas.json', JSON.parse(file.text));
      if (v.ok) globs = v.value.sensitive;
    }
  } catch (e) {
    if (e instanceof GithubError) throw e;
  }
  if (!globs) {
    const v = validateCriteria('areas.json', JSON.parse(readFileSync(join(DEFAULTS_DIR, 'areas.json'), 'utf8')));
    globs = v.value.sensitive;
  }
  return (globs ?? []).flatMap((s) => s.paths);
}

export function toolsOf({ fetch, env }) {
  const repo = env.GITHUB_REPOSITORY;
  const base = env.GITHUB_API_URL || 'https://api.github.com';
  const token = env.GH_TOKEN;
  const api = githubClient({ fetch, apiUrl: base, token });
  const roleOf = async (login) => (await permissionOf({ fetch, base, token, repo, login })).role;
  return { repo, api, roleOf, forks: forksOn(env), label: env.PR_REVIEW_LABEL || 'worca-review' };
}

function summaryWriter(env, say) {
  return (line) => {
    say(line);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`);
  };
}

async function writeLabels({ api, repo, number, change, dropped }) {
  for (const name of [...change.remove, ...dropped]) await api.removeLabel({ repo, number, name });
  if (change.add) await api.addLabels({ repo, number, labels: [change.add] });
}

async function existsMap({ api, repo, names }) {
  const known = new Map();
  for (const n of names) if (!known.has(n)) known.set(n, await api.labelExists({ repo, name: n }));
  return known;
}

const sameLabels = (a, b) => a.length === b.length && a.every((n) => has(b, n));

async function eventMode({ env, fetch, say }) {
  const { repo, api, roleOf, forks, label } = toolsOf({ fetch, env });
  let event;
  try { event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')); } catch { say('::error::PR review labels: the event could not be read'); return 1; }
  const pr = event?.pull_request;
  const action = event?.action;
  if (!pr || !ACTIONS.includes(action)) return say('PR review labels: nothing to do (other action)'), 0;
  if (action === 'labeled' && lower(event.label?.name) !== lower(label)) return say('PR review labels: nothing to do (other label)'), 0;
  if (action === 'edited' && !event.changes?.base) return say('PR review labels: nothing to do (the base branch is the same)'), 0;
  if ((isFork(pr, repo) && !forks) || pr.draft) return say('PR review labels: nothing to do (a fork or a draft)'), 0;
  const oldBase = action === 'edited' ? String(event.changes.base.ref?.from ?? '') : '';
  const old = BASE_REF.test(oldBase) ? await readConfig(api, repo, oldBase, DEFAULT_CRITERIA_DIR) : { kind: 'none' };
  const oldReady = old.kind === 'ok' ? stateNames(old.config).ready : new Set();
  const loaded = await readConfig(api, repo, String(pr.base?.ref ?? ''), DEFAULT_CRITERIA_DIR);
  if (loaded.kind !== 'ok' && oldReady.size) {
    const live = await api.pullRequest({ repo, number: pr.number });
    const current = (live.labels ?? []).map((l) => l.name);
    const author = String(live.user?.login ?? '');
    const set = setOf(old.config, { author, role: needsRole(old.config, author) ? await roleOf(author) : '' });
    const asked = set?.from !== 'asked' || has(current, label) || (await api.issueEvents({ repo, number: pr.number })).items.some((e) => e.event === 'labeled' && lower(e.label) === lower(label));
    const off = asked ? current.filter((n) => oldReady.has(lower(n))) : [];
    await writeLabels({ api, repo, number: pr.number, change: { add: null, remove: off }, dropped: [] });
    if (off.length) summaryWriter(env, say)(`PR review labels: edited: took off ${off.map((n) => one(n)).join(', ')}`);
  }
  if (loaded.kind === 'none') return say(`PR review labels: no ${labelsPathOf(DEFAULT_CRITERIA_DIR)}, nothing labelled`), 0;
  if (loaded.kind === 'bad') {
    summaryWriter(env, say)(`::error::PR review labels: ${loaded.error}`);
    return 1;
  }
  const { config } = loaded;
  const now = await api.pullRequest({ repo, number: pr.number });
  if (action !== 'closed' && now.head?.sha !== pr.head?.sha) return say('PR review labels: a newer event follows, nothing changed'), 0;
  let headReviewed = false;
  if (action !== 'closed') {
    try { headReviewed = reviewedHead(await api.reviews({ repo, number: pr.number })) === now.head?.sha; } catch (e) {
      if (!(e instanceof GithubError && e.over)) throw e;
    }
  }
  const author = String(now.user?.login ?? '');
  const role = needsRole(config, author) ? (await roleOf(author)) : '';
  const set = setOf(config, { author, role });
  let events = null;
  const eventsOf = async () => (events ??= (await api.issueEvents({ repo, number: pr.number })).items);
  let quiet = false;
  if (set && set.others === true && config.quietAfter) {
    const facts = await quietFacts({ api, repo, number: pr.number, label });
    const q = await quietOf({ config, set, author, labelSetter: facts.labelSetter, people: facts.people, roleOf });
    quiet = q.quiet;
    if (quiet) say(`PR review labels: ${one(q.by)} (quietAfter) reviewed or commented, no state change`);
  }
  const planFor = async (current) => {
    let askedOnce = has(current, label);
    if (!askedOnce && set?.from === 'asked' && action !== 'labeled') askedOnce = (await eventsOf()).some((e) => e.event === 'labeled' && lower(e.label) === lower(label));
    const plan = eventPlan({ action, set, askedOnce, quiet, current, config, headReviewed });
    const wantedName = plan.state && set ? set.labels[plan.state] : null;
    const known = await existsMap({ api, repo, names: wantedName && !has(current, wantedName) ? [wantedName] : [] });
    const change = labelChange({ config, set: set ?? { labels: {} }, state: plan.state, current, exists: (n) => known.get(n) === true });
    const dropped = plan.dropReady ? current.filter((n) => (stateNames(config).ready.has(lower(n)) || oldReady.has(lower(n))) && !change.remove.includes(n) && lower(n) !== lower(change.add)) : [];
    return { plan, change, dropped };
  };
  let basis = (now.labels ?? []).map((l) => l.name);
  for (let replans = 0; ; replans++) {
    const { plan, change, dropped } = await planFor(basis);
    const lacks = change.missing.length ? ` (the label ${change.missing.map((n) => one(n)).join(', ')} does not exist)` : '';
    if (change.remove.length === 0 && dropped.length === 0 && !change.add) {
      summaryWriter(env, say)(`PR review labels: ${action}: nothing to change${lacks}`);
      return 0;
    }
    const again = await api.pullRequest({ repo, number: pr.number });
    if (action !== 'closed' && again.head?.sha !== now.head?.sha) return say('PR review labels: the head moved, nothing changed'), 0;
    const latest = (again.labels ?? []).map((l) => l.name);
    if (sameLabels(latest, basis)) {
      await writeLabels({ api, repo, number: pr.number, change, dropped });
      const off = [...change.remove, ...dropped].map((n) => one(n));
      summaryWriter(env, say)(`PR review labels: ${action}: ${plan.state ?? 'no state'}${change.add ? `, set ${one(change.add)}` : ''}${off.length ? `, took off ${off.join(', ')}` : ''}${lacks}`);
      return 0;
    }
    if (replans >= REPLANS) {
      const ready = plan.dropReady ? latest.filter((n) => stateNames(config).ready.has(lower(n)) || oldReady.has(lower(n))) : [];
      if (ready.length === 0) return say(`PR review labels: ${action}: the labels kept changing, nothing changed`), 0;
      await writeLabels({ api, repo, number: pr.number, change: { add: null, remove: ready, missing: [] }, dropped: [] });
      summaryWriter(env, say)(`PR review labels: ${action}: the labels kept changing; took off ${ready.map((n) => one(n)).join(', ')}`);
      return 0;
    }
    basis = latest;
  }
}

export async function takeOffReady({ tools, env, now, say, pr, text }) {
  const { repo, api } = tools;
  const loaded = await readConfig(api, repo, String(pr.base?.ref ?? ''), DEFAULT_CRITERIA_DIR);
  if (loaded.kind !== 'ok') return;
  const { ready } = stateNames(loaded.config);
  const latest = await api.pullRequest({ repo, number: pr.number });
  const off = (latest.labels ?? []).map((l) => l.name).filter((n) => ready.has(lower(n)));
  if (!off.length) return;
  await writeLabels({ api, repo, number: pr.number, change: { add: null, remove: off }, dropped: [] });
  const check = checkText({ state: 'waiting', head: latest.head.sha, nowIso: new Date(now()).toISOString(), missing: [{ text }], skipped: [] });
  await api.createCheckRun({ repo, head: latest.head.sha, name: CHECK_NAME, conclusion: check.conclusion, title: check.title, summary: check.summary });
  summaryWriter(env, say)(`PR review labels: took off ${off.map((n) => one(n)).join(', ')}: ${text}`);
}

export const canApprove = async ({ approval, roleOf, login }) => has(approval.logins, login) || (Array.isArray(approval.roles) && has(approval.roles, await roleOf(login)));

export async function approvalPathsOf({ api, repo, approval, ref, dir }) {
  if (approval?.paths === 'sensitive') return sensitiveGlobs({ api, repo, ref, dir });
  return Array.isArray(approval?.paths) ? approval.paths : [];
}

export async function approvalStateOf({ roleOf, approval, files, paths, reviews, head, commented }) {
  const matching = approval && paths.length > 0 ? files.items.filter((f) => matchesAny(f, paths)) : [];
  const approvers = [];
  if (matching.length > 0) {
    for (const r of latestReviews(reviews)) {
      if (r.state === 'APPROVED' && r.commit_id === head && await canApprove({ approval, roleOf, login: r.user.login })) approvers.push(r.user.login);
    }
    if (!approvers.length) approvers.push(...await commented());
  }
  return { matching, approvers };
}

async function reviewFacts({ api, repo, roleOf, config, pr, reviews, result, own, jobIds, files, sensitive, claim }) {
  const head = pr.head.sha;
  const keep = config.ready?.checks ?? [];
  const volatile = async () => {
    const [runs, statuses, suites, workflows] = await Promise.all([api.checkRuns({ repo, sha: head }), api.combinedStatus({ repo, sha: head }), api.checkSuites({ repo, sha: head }), api.workflowRuns({ repo, sha: head })]);
    const ownSuites = workflows.items.filter((w) => OWN_WORKFLOWS.includes(String(w.path).split('@')[0].split('/').pop())).map((w) => w.suite).filter((x) => x !== null && x !== undefined);
    const counted = countedRuns(runs.items.filter((r) => !jobIds.includes(r.id) && !OWN_CHECKS.includes(r.name)), { ownSuites, keep });
    return { runs: { over: runs.over || workflows.over, items: counted }, statuses, suites };
  };
  const latest = latestReviews(reviews.items, { skipLogin: own });
  const otherChangesRequested = latest.filter((r) => r.state === 'CHANGES_REQUESTED').map((r) => r.user.login);
  const approval = config.ready?.approval;
  const commented = () => commentApprovers({
    api, repo, pr, head, own, reviews: reviews.items, mayApprove: (login) => canApprove({ approval, roleOf, login }), claim,
  });
  const { matching, approvers } = await approvalStateOf({ roleOf, approval, files, paths: sensitive, reviews: reviews.items, head, commented });
  return { volatile, base: { score: result.score, checked: result.checked, otherChangesRequested, files, approvers, reviewsOver: reviews.over, sensitive: matching } };
}

async function readMergeable({ api, repo, number, first, sleep }) {
  let value = first;
  for (let i = 1; value === null && i < MERGEABLE_TRIES; i++) {
    await sleep(MERGEABLE_PAUSE_MS);
    value = (await api.pullRequest({ repo, number })).mergeable ?? null;
  }
  return value;
}

const readReviews = (api, repo, number) => api.reviews({ repo, number }).then((items) => ({ items, over: false })).catch((e) => { if (e instanceof GithubError && e.over) return { items: [], over: true }; throw e; });

async function reviewMode({ argv, env, fetch, now, sleep, say }) {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: { result: { type: 'string' }, number: { type: 'string' }, head: { type: 'string' }, 'base-ref': { type: 'string' }, author: { type: 'string' }, event: { type: 'string' } }, strict: true }));
  } catch { say('PR review labels: usage: labels.mjs review --result DIR --number N --head SHA --base-ref REF --author LOGIN --event EVENT'); return 2; }
  const number = Number(values.number);
  const ok = values.result && /^[1-9][0-9]{0,9}$/.test(values.number ?? '') && SHA.test(values.head ?? '') && BASE_REF.test(values['base-ref'] ?? '')
    && !String(values['base-ref']).startsWith('-') && LOGIN.test(values.author ?? '') && EVENT.test(values.event ?? '');
  if (!ok) { say('PR review labels: an argument is missing or not valid'); return 2; }
  return setState({
    tools: toolsOf({ fetch, env }), env, now, sleep, say, number, head: values.head, baseRef: values['base-ref'], author: values.author,
    own: env.PR_REVIEW_LOGIN, waits: true, resultOf: () => labelResultOf(values.result, values.event),
  });
}

export async function setState({ tools, env, now, sleep, say, number, head, baseRef, author, own, waits, resultOf, isOld = async () => false, claim = null, dry = false }) {
  const { repo, api, roleOf, forks, label } = tools;
  const write = summaryWriter(env, say);
  const loaded = await readConfig(api, repo, baseRef, DEFAULT_CRITERIA_DIR);
  if (loaded.kind === 'none') return say(`PR review labels: no ${labelsPathOf(DEFAULT_CRITERIA_DIR)}, nothing labelled`), 0;
  if (loaded.kind === 'bad') { write(`::error::PR review labels: ${loaded.error}`); return 1; }
  const { config } = loaded;
  const pr = await api.pullRequest({ repo, number });
  if ((isFork(pr, repo) && !forks) || pr.draft || pr.state !== 'open') return say('PR review labels: nothing to do (a fork, a draft or not open)'), 0;
  if (pr.head.sha !== head) return say('PR review labels: new commits arrived after the review, nothing changed'), 0;
  const isMoved = (p) => p.head?.sha !== head || p.base?.ref !== baseRef;
  if (isMoved(pr)) return say('PR review labels: the base branch changed after the review, nothing changed'), 0;
  const role = needsRole(config, author) ? await roleOf(author) : '';
  const set = setOf(config, { author, role });
  if (!set) return say('PR review labels: no set fits the author, nothing labelled'), 0;
  const current = (pr.labels ?? []).map((l) => l.name);
  if (set.from === 'asked' && !has(current, label) && !(await api.issueEvents({ repo, number })).items.some((e) => e.event === 'labeled' && lower(e.label) === lower(label))) {
    return say('PR review labels: no review was asked for, nothing labelled'), 0;
  }
  const result = resultOf();
  if (result.bad) { write(`::error::PR review labels: the result cannot be used (${result.bad})`); return 1; }
  const gone = (p) => p.draft || p.state !== 'open';
  const goneText = 'PR review labels: the pull request is a draft or no longer open, nothing changed';
  let state = 'changes';
  let missing = result.why.map((text) => ({ key: 'changes', text: `${text[0].toUpperCase()}${text.slice(1)}.`, waitable: false }));
  let facts = null;
  if (result.why.length === 0) {
    const [reviews, files, jobs] = await Promise.all([
      readReviews(api, repo, number),
      config.ready?.approval ? api.pullFiles({ repo, number }) : { items: [], over: false },
      api.runJobs({ repo, runId: env.GITHUB_RUN_ID }),
    ]);
    const sensitive = await approvalPathsOf({ api, repo, approval: config.ready?.approval, ref: baseRef, dir: DEFAULT_CRITERIA_DIR });
    facts = (p, r) => reviewFacts({ api, repo, roleOf, config, pr: p, reviews: r, result, own: own || 'github-actions[bot]', jobIds: jobs.items, files, sensitive, claim });
    let seen = { pr, reviews };
    let mergeable = await readMergeable({ api, repo, number, first: pr.mergeable ?? null, sleep });
    const deadline = now() + (waits ? config.ready?.waitMinutes ?? 0 : 0) * 60000;
    for (;;) {
      const f = await facts(seen.pr, seen.reviews);
      missing = missingConditions(config, { ...f.base, base: baseRef, mergeable, ...(await f.volatile()) });
      if (missing.length === 0) { state = 'ready'; break; }
      state = 'waiting';
      if (missing.some((m) => !m.waitable) || now() >= deadline) break;
      await sleep(WAIT_STEP_MS);
      const moved = await api.pullRequest({ repo, number });
      if (isMoved(moved)) return say('PR review labels: the head or the base branch moved while waiting, nothing changed'), 0;
      if (gone(moved)) return say(goneText), 0;
      mergeable = await readMergeable({ api, repo, number, first: moved.mergeable ?? null, sleep });
      seen = { pr: moved, reviews: await readReviews(api, repo, number) };
    }
  }
  const before = await api.pullRequest({ repo, number });
  if (isMoved(before)) return say('PR review labels: the head or the base branch moved, nothing changed'), 0;
  if (gone(before)) return say(goneText), 0;
  if (state === 'ready' || (facts && missing.some((m) => m.key === 'approval'))) {
    const f = await facts(before, await readReviews(api, repo, number));
    const last = missingConditions(config, { ...f.base, base: baseRef, mergeable: await readMergeable({ api, repo, number, first: before.mergeable ?? null, sleep }), ...(await f.volatile()) });
    state = last.length > 0 ? 'waiting' : 'ready';
    missing = last;
  }
  if (state === 'waiting' && missing.some((m) => m.key === 'conflict' && m.certain)) state = 'changes';
  if (set.others === true && config.quietAfter) {
    const k = await quietFacts({ api, repo, number, label });
    const q = await quietOf({ config, set, author, labelSetter: k.labelSetter, people: k.people, roleOf });
    if (q.quiet) return write(`PR review labels: ${one(q.by)} (quietAfter) reviewed or commented meanwhile, no label changed`), 0;
  }
  if (dry) return { state, missing };
  const latest = await api.pullRequest({ repo, number });
  if (isMoved(latest)) return say('PR review labels: the head or the base branch moved, nothing changed'), 0;
  if (gone(latest)) return say(goneText), 0;
  const target = set.labels[state] ?? null;
  const fresh = (latest.labels ?? []).map((l) => l.name);
  const known = await existsMap({ api, repo, names: target && !has(fresh, target) ? [target] : [] });
  const change = labelChange({ config, set, state, current: fresh, exists: (n) => known.get(n) === true });
  if (await isOld(latest)) return say('PR review labels: a newer review came meanwhile, nothing changed'), 0;
  await writeLabels({ api, repo, number, change, dropped: [] });
  const after = await api.pullRequest({ repo, number });
  if (state === 'ready' && change.add && (isMoved(after) || gone(after) || await isOld(after))) await api.removeLabel({ repo, number, name: change.add });
  const text = checkText({ state, head: head, nowIso: new Date(now()).toISOString(), missing, skipped: change.missing, small: result.checked?.small ?? 0 });
  await api.createCheckRun({ repo, head: head, name: CHECK_NAME, conclusion: text.conclusion, title: text.title, summary: text.summary });
  write(`PR review labels: ${text.title}\n${text.summary}`);
  return 0;
}

export async function main(argv, { fetch = globalThis.fetch, env = process.env, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const say = (s) => process.stdout.write(`${s}\n`);
  const [mode, ...rest] = argv;
  if (mode !== 'event' && mode !== 'review') { say('PR review labels: usage: labels.mjs event | review …'); return 2; }
  try {
    return mode === 'event' ? await eventMode({ env, fetch, say }) : await reviewMode({ argv: rest, env, fetch, now, sleep, say });
  } catch (e) {
    say(`::error::PR review labels: ${one(e?.message ?? e)}`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then((c) => process.exit(c));
}
