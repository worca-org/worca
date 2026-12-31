// Usage: node review-command.mjs decide | start, with the event and the settings in the environment. Exit: 0 done or refused, 1 the permission could not be read or the comment could not be posted, 2 usage.
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createApi, findTally, monthOf, monthState, parseUsd } from './budget.mjs';
import { commandOf } from './commands.mjs';
import { MARKER } from './approvals.mjs';
import { isFreshComment, WRITE_ROLES } from './conflict/texts.mjs';
import { forksOn, isFork } from './forks.mjs';
import { gateOf, permissionOf } from './fix-decide.mjs';
import { labelledSince } from './review-decide.mjs';
import { githubClient } from './threads.mjs';

const CANNOT = 'I can\'t start a review';
const REFUSALS = {
  closed: () => `${CANNOT}: this pull request is closed.`,
  draft: () => `${CANNOT}: this pull request is a draft. Mark it ready for review, then comment \`worca review\` again.`,
  fork: () => `${CANNOT}: this pull request comes from a fork, and those are not reviewed here.`,
  'monthly-budget': ({ nowMs }) => `${CANNOT}: the monthly budget for reviews is used up. Reviews start again on ${monthOf(nowMs).nextIso.slice(0, 10)}.`,
  'budget-unread': () => `${CANNOT} right now: I could not check the monthly budget. Please try again later.`,
  unread: () => `${CANNOT} right now: I could not read the pull request. Please try again later.`,
  'no-app': ({ label }) => `${CANNOT} from a comment here, because that needs the reviewer app. Please set the label \`${label}\` instead.`,
  'no-label': ({ label }) => `${CANNOT}: the label \`${label}\` does not exist in this repository.`,
  'not-set': ({ label }) => `I could not set the label \`${label}\`, so no review started. Please set it by hand.`,
};
export const refusalText = (reason, ctx) => `${MARKER}\n${REFUSALS[reason](ctx)}`;

export function blockOf(pr, repo, env) {
  if (pr?.state !== 'open') return 'closed';
  if (isFork(pr, repo) && !forksOn(env)) return 'fork';
  return pr.draft ? 'draft' : '';
}

const lower = (s) => String(s ?? '').toLowerCase();
const oneLine = (e) => String(e?.message ?? e).replace(/[\r\n]+/g, ' ').slice(0, 200);
const say = (s) => process.stdout.write(`review-command: ${s}\n`);

async function budgetBlock({ env, fetch, now }) {
  if (!env.PR_REVIEW_MONTHLY_BUDGET_USD) return '';
  try {
    const budgetUsd = parseUsd(env.PR_REVIEW_MONTHLY_BUDGET_USD, 'PR_REVIEW_MONTHLY_BUDGET_USD');
    const capUsd = parseUsd(env.PR_REVIEW_COST_LIMIT_USD || '5', 'PR_REVIEW_COST_LIMIT_USD');
    const api = createApi({ fetch, base: env.GITHUB_API_URL || 'https://api.github.com', token: env.GH_TOKEN, now });
    const repo = env.GITHUB_REPOSITORY;
    const nowMs = now();
    const tally = await findTally({ api, repo, nowMs });
    const state = await monthState({ api, repo, runId: Number(env.GITHUB_RUN_ID), runAttempt: Number(env.GITHUB_RUN_ATTEMPT || 1), budgetUsd, capUsd, nowMs, tally });
    return state.held ? 'monthly-budget' : '';
  } catch (e) {
    say(`the monthly budget could not be checked: ${oneLine(e)}`);
    return 'budget-unread';
  }
}

async function decide({ env, fetch, now, gate, command }) {
  const write = (go, reason = '') => {
    say(go ? 'the command can go on' : `no review (${reason})`);
    appendFileSync(env.GITHUB_OUTPUT, `command=${command}\ngo=${go}\nreason=${reason}\n`);
    return 0;
  };
  const base = env.GITHUB_API_URL || 'https://api.github.com';
  const repo = env.GITHUB_REPOSITORY;
  let permission;
  try { ({ permission } = await permissionOf({ fetch, base, token: env.GH_TOKEN, repo, login: gate.login })); } catch (e) {
    say(`the permission could not be read: ${oneLine(e)}`);
    return 1;
  }
  if (!WRITE_ROLES.includes(permission)) { say('the person who asked has no write access'); return 0; }
  if (command === 'approve') return write(true);
  let pr;
  try { pr = await githubClient({ fetch, apiUrl: base, token: env.GH_TOKEN }).pullRequest({ repo, number: gate.number }); } catch (e) {
    say(oneLine(e));
    return write(false, 'unread');
  }
  const blocked = blockOf(pr, repo, env) || (env.PR_REVIEW_APP_ID ? '' : 'no-app') || await budgetBlock({ env, fetch, now });
  return write(!blocked, blocked);
}

async function setLabel({ env, fetch, now, event, number, label }) {
  const apiUrl = env.GITHUB_API_URL || 'https://api.github.com';
  const repo = env.GITHUB_REPOSITORY;
  const reader = githubClient({ fetch, apiUrl, token: env.GH_TOKEN });
  const app = githubClient({ fetch, apiUrl, token: env.APP_TOKEN });
  const pr = await reader.pullRequest({ repo, number });
  const blocked = blockOf(pr, repo, env);
  if (blocked) return blocked;
  const sinceMs = Date.parse(event.comment.created_at);
  if (await labelledSince({ api: createApi({ fetch, base: apiUrl, token: env.GH_TOKEN, now }), repo, number, label, sinceMs })) {
    say('the label was set after this comment, so its review is the answer');
    return '';
  }
  if (!(await reader.labelExists({ repo, name: label }))) return 'no-label';
  try {
    if ((pr.labels ?? []).some((l) => lower(l?.name) === lower(label))) await app.removeLabel({ repo, number, name: label });
    await app.addLabels({ repo, number, labels: [label] });
  } catch (e) {
    say(oneLine(e));
    return 'not-set';
  }
  say('the label is set, so the review starts');
  return '';
}

async function start({ env, fetch, now, event, gate }) {
  const { number } = gate;
  const label = env.PR_REVIEW_LABEL || 'worca-review';
  let reason = env.REASON ?? '';
  if (env.GO === 'true') {
    try { reason = env.APP_TOKEN ? await setLabel({ env, fetch, now, event, number, label }) : 'not-set'; } catch (e) {
      say(oneLine(e));
      reason = 'unread';
    }
  }
  if (!Object.hasOwn(REFUSALS, reason)) return 0;
  const client = githubClient({ fetch, apiUrl: env.GITHUB_API_URL || 'https://api.github.com', token: env.APP_TOKEN || env.GH_TOKEN });
  try { await client.addIssueComment({ repo: env.GITHUB_REPOSITORY, number, body: refusalText(reason, { label, nowMs: now() }) }); } catch (e) {
    say(oneLine(e));
    return 1;
  }
  say(`answered (${reason})`);
  return 0;
}

export async function main([mode], env, { fetch = globalThis.fetch, now = Date.now } = {}) {
  if (mode !== 'decide' && mode !== 'start') { process.stderr.write('review-command: decide or start is required\n'); return 2; }
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  const command = commandOf(event?.comment?.body);
  const gate = gateOf(event, { isCommand: () => command === 'review' || (mode === 'decide' && command === 'approve'), isFreshComment });
  if (!gate.ok) { say(`nothing to do (${gate.why})`); return 0; }
  return mode === 'decide' ? decide({ env, fetch, now, gate, command }) : start({ env, fetch, now, event, gate });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2), process.env).then((c) => process.exit(c));
}
